import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  claimAndSendAdminNewUserNotification,
  detectAdminUserActionMailEvent,
  evaluateAdminNewUserNotification,
  formatUserAccountSummary,
  processAdminNewUserNotification,
  shouldDeferNewUserAdminAlert
} from '../utils/adminNewUserNotification.js';
import {
  buildAdminNewUserEmailPayload,
  buildUserGovernanceActionEmailPayload,
  clearJmapContextCache,
  sendStalwartAdminNewUserNotification,
  sendStalwartUserGovernanceEmail
} from './stalwartMail.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function createMockPgPool(initialRow = null) {
  let storedRow = initialRow ? { ...initialRow, raw_data: { ...(initialRow.raw_data || {}) } } : null;
  const queries = [];

  return {
    queries,
    getRow: () => storedRow,
    async query(sql, params = []) {
      queries.push({ sql, params });
      if (!storedRow || storedRow.uid !== params[0]) {
        return { rows: [] };
      }

      if (sql.includes("jsonb_build_object('adminNewUserNotifiedAt'") && sql.includes("COALESCE(raw_data->>'adminNewUserNotifiedAt', '') = ''")) {
        if (storedRow.raw_data?.adminNewUserNotifiedAt) {
          return { rows: [] };
        }
        const nextRaw = { ...storedRow.raw_data };
        delete nextRaw.adminNewUserNotificationPending;
        nextRaw.adminNewUserNotifiedAt = params[1];
        storedRow = { ...storedRow, raw_data: nextRaw };
        return { rows: [storedRow] };
      }

      if (sql.includes('adminNewUserNotificationPending')) {
        if (storedRow.raw_data?.adminNewUserNotifiedAt) {
          return { rows: [] };
        }
        storedRow = {
          ...storedRow,
          raw_data: { ...storedRow.raw_data, adminNewUserNotificationPending: true }
        };
        return { rows: [storedRow] };
      }

      return { rows: [] };
    }
  };
}

test('formatUserAccountSummary & auth provider inference cover Email, Google, and Mobile OTP signups', () => {
  const emailSummary = formatUserAccountSummary({
    uid: 'usr_101',
    displayName: 'Ananya Rao',
    email: 'ANANYA@EXAMPLE.COM',
    phone: '9876543210',
    city: 'Hyderabad',
    authProvider: 'Email/Password',
    role: 'USER',
    accountStatus: 'ACTIVE',
    emailVerified: false,
    createdAt: '2026-12-07T06:30:00.000Z'
  });

  assert.equal(emailSummary.displayName, 'Ananya Rao');
  assert.equal(emailSummary.email, 'ananya@example.com');
  assert.equal(emailSummary.phone, '9876543210');
  assert.equal(emailSummary.city, 'Hyderabad');
  assert.equal(emailSummary.authProvider, 'Email/Password');
  assert.equal(emailSummary.emailVerifiedLabel, 'Pending Verification');
  assert.match(emailSummary.createdAtLabel, /2026/);

  const mobileSummary = formatUserAccountSummary({
    uid: 'phone_9123456789',
    phone: '+91 9123456789',
    profileCompleted: false
  });
  assert.equal(mobileSummary.authProvider, 'Mobile OTP');
  assert.equal(mobileSummary.displayName, 'EaseLand User');
  assert.equal(mobileSummary.emailVerifiedLabel, 'Not Provided');

  const googleSummary = formatUserAccountSummary({
    uid: 'goog_99',
    displayName: 'Karthik M',
    email: 'karthik@gmail.com',
    emailVerified: true,
    providerId: 'google.com'
  });
  assert.equal(googleSummary.authProvider, 'Google OAuth');
  assert.equal(googleSummary.emailVerifiedLabel, 'Verified');
});

test('evaluateAdminNewUserNotification distinguishes new signup, existing login, repeat saves, and deferred OTP completion', () => {
  assert.equal(
    evaluateAdminNewUserNotification({
      isNewUser: true,
      incomingUser: { uid: 'u1', email: 'a@b.com', displayName: 'Ravi', profileCompleted: undefined }
    }),
    'SEND_NOW'
  );

  // Existing user logging in again must never email admin
  assert.equal(
    evaluateAdminNewUserNotification({
      isNewUser: false,
      incomingUser: { uid: 'u1', email: 'a@b.com', displayName: 'Ravi' },
      existingRawData: {}
    }),
    'NONE'
  );

  // Already notified user must never email admin again
  assert.equal(
    evaluateAdminNewUserNotification({
      isNewUser: true,
      incomingUser: { uid: 'u1', email: 'a@b.com', displayName: 'Ravi' },
      existingRawData: { adminNewUserNotifiedAt: '2026-12-07T06:00:00.000Z' }
    }),
    'NONE'
  );

  // Initial Mobile OTP stub with incomplete profile defers until details arrive or fallback timer runs
  const stub = { uid: 'phone_9999999999', phone: '+91 9999999999', displayName: '', email: '', profileCompleted: false };
  assert.equal(shouldDeferNewUserAdminAlert(stub), true);
  assert.equal(
    evaluateAdminNewUserNotification({ isNewUser: true, incomingUser: stub }),
    'DEFER'
  );

  // When MandatoryProfileModal finishes for the deferred OTP stub, it sends immediately
  assert.equal(
    evaluateAdminNewUserNotification({
      isNewUser: false,
      incomingUser: {
        uid: 'phone_9999999999',
        displayName: 'Suresh Babu',
        email: 'suresh@example.com',
        city: 'Vijayawada',
        profileCompleted: true
      },
      existingRawData: { adminNewUserNotificationPending: true }
    }),
    'SEND_NOW'
  );
});

test('processAdminNewUserNotification enforces atomic single-send across concurrent requests and deferred OTP completion', async () => {
  const emailPool = createMockPgPool({
    uid: 'u_email_1',
    email: 'priya@example.com',
    display_name: 'Priya Sharma',
    phone: '9988776655',
    city: 'Guntur',
    location: 'Guntur',
    role: 'USER',
    account_status: 'ACTIVE',
    email_verified: false,
    raw_data: {},
    created_at: '2026-12-07T06:10:00.000Z'
  });

  const sentPayloads = [];
  const sendFn = async ({ user }) => {
    sentPayloads.push(user);
    return { ok: true };
  };

  // Race two notifications for the same uid in parallel
  const [first, second] = await Promise.all([
    claimAndSendAdminNewUserNotification({
      pgPool: emailPool,
      uid: 'u_email_1',
      fallbackUser: { uid: 'u_email_1', email: 'priya@example.com' },
      sendNotificationFn: sendFn
    }),
    claimAndSendAdminNewUserNotification({
      pgPool: emailPool,
      uid: 'u_email_1',
      fallbackUser: { uid: 'u_email_1', email: 'priya@example.com' },
      sendNotificationFn: sendFn
    })
  ]);

  assert.equal(sentPayloads.length, 1);
  assert.equal(first.triggered || second.triggered, true);
  assert.ok(emailPool.getRow().raw_data.adminNewUserNotifiedAt);

  // Deferred Mobile OTP flow: stub defers, completion sends once with full user details
  const mobilePool = createMockPgPool({
    uid: 'phone_8888888888',
    email: '',
    display_name: 'EaseLand User',
    phone: '+91 8888888888',
    city: '',
    location: '',
    role: 'USER',
    account_status: 'ACTIVE',
    email_verified: false,
    raw_data: {},
    created_at: '2026-12-07T06:15:00.000Z'
  });

  const mobileSent = [];
  const deferResult = await processAdminNewUserNotification({
    pgPool: mobilePool,
    uid: 'phone_8888888888',
    isNewUser: true,
    existingRawData: {},
    mergedUser: { uid: 'phone_8888888888', phone: '+91 8888888888', displayName: '', email: '', profileCompleted: false },
    sendNotificationFn: async ({ user }) => {
      mobileSent.push(user);
      return { ok: true };
    },
    deferFallbackMs: 80
  });
  assert.equal(deferResult.deferred, true);
  assert.equal(mobileSent.length, 0);

  // User completes profile before 80ms timer expires -> mock DB updated with completed fields
  mobilePool.getRow().email = 'mahesh@example.com';
  mobilePool.getRow().display_name = 'Mahesh V';
  mobilePool.getRow().city = 'Visakhapatnam';

  const completeResult = await processAdminNewUserNotification({
    pgPool: mobilePool,
    uid: 'phone_8888888888',
    isNewUser: false,
    existingRawData: mobilePool.getRow().raw_data,
    mergedUser: {
      uid: 'phone_8888888888',
      displayName: 'Mahesh V',
      email: 'mahesh@example.com',
      phone: '+91 8888888888',
      city: 'Visakhapatnam',
      userType: 'SELLER',
      profileCompleted: true
    },
    sendNotificationFn: async ({ user }) => {
      mobileSent.push(user);
      return { ok: true };
    },
    deferFallbackMs: 80
  });
  assert.equal(completeResult.triggered, true);
  assert.equal(completeResult.ok, true);

  // Wait past timer expiry and verify no duplicate dispatch happened
  await new Promise(resolve => setTimeout(resolve, 110));
  assert.equal(mobileSent.length, 1);
  assert.equal(mobileSent[0].email, 'mahesh@example.com');
  assert.equal(mobileSent[0].city, 'Visakhapatnam');
});

test('processAdminNewUserNotification dispatches fallback alert if deferred OTP user abandons profile completion', async () => {
  const abandonedPool = createMockPgPool({
    uid: 'phone_7777777777',
    email: '',
    display_name: 'EaseLand User',
    phone: '+91 7777777777',
    city: '',
    location: '',
    role: 'USER',
    account_status: 'ACTIVE',
    email_verified: false,
    raw_data: {},
    created_at: '2026-12-07T06:20:00.000Z'
  });

  const dispatched = [];
  await processAdminNewUserNotification({
    pgPool: abandonedPool,
    uid: 'phone_7777777777',
    isNewUser: true,
    existingRawData: {},
    mergedUser: { uid: 'phone_7777777777', phone: '+91 7777777777', displayName: '', email: '', profileCompleted: false },
    sendNotificationFn: async ({ user }) => {
      dispatched.push(user);
      return { ok: true };
    },
    deferFallbackMs: 30
  });

  await new Promise(resolve => setTimeout(resolve, 60));
  assert.equal(dispatched.length, 1);
  assert.equal(dispatched[0].phone, '+91 7777777777');
});

test('buildAdminNewUserEmailPayload escapes XSS, renders all details, and dispatches via JMAP to ADMIN_NOTIFY_EMAIL', async () => {
  const payload = buildAdminNewUserEmailPayload({
    accountId: 'acc1',
    draftsMailboxId: 'draft1',
    identityId: 'id1',
    fromEmail: 'admin@easeland.in',
    fromName: 'EaseLand',
    replyTo: 'support@easeland.in',
    toEmails: ['easeland.in@gmail.com', 'ops@easeland.in'],
    appUrl: 'https://easeland.in',
    user: {
      uid: 'usr_<script>alert(1)</script>',
      displayName: 'Vikram <img src=x onerror=alert(1)>',
      email: 'vikram@example.com',
      phone: '+91 9000011111',
      city: 'Bengaluru, Karnataka',
      authProvider: 'Google OAuth',
      role: 'USER',
      userType: 'OWNER',
      accountStatus: 'ACTIVE',
      emailVerified: true,
      createdAt: '2026-12-07T06:30:00.000Z'
    }
  });

  const emailCreate = payload.methodCalls[0][1].create.m1;
  assert.equal(emailCreate.to.length, 2);
  assert.match(emailCreate.subject, /New EaseLand account created/i);
  assert.match(emailCreate.subject, /vikram@example\.com/);

  const html = emailCreate.bodyValues.bHtml.value;
  const text = emailCreate.bodyValues.bText.value;
  assert.doesNotMatch(html, /<script>alert\(1\)<\/script>/);
  assert.doesNotMatch(html, /<img src=x/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(html, /Google OAuth/);
  assert.match(html, /\+91 9000011111/);
  assert.match(html, /Bengaluru, Karnataka/);
  assert.match(html, /https:\/\/easeland\.in\/admin/);
  assert.match(text, /Full Name: Vikram/);
  assert.match(text, /Mobile Number: \+91 9000011111/);

  clearJmapContextCache();
  const capturedBodies = [];
  const mockFetch = async (url, init = {}) => {
    if (init.method === 'GET') {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          apiUrl: 'https://mail.easeland.in/jmap/',
          primaryAccounts: { 'urn:ietf:params:jmap:mail': 'acc1' }
        })
      };
    }
    const parsed = JSON.parse(init.body || '{}');
    capturedBodies.push(parsed);
    const hasLookup = parsed.methodCalls?.some(([m]) => m === 'Mailbox/get');
    if (hasLookup) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          methodResponses: [
            ['Mailbox/get', { list: [{ id: 'mb-drafts', role: 'drafts' }] }, 'mb'],
            ['Identity/get', { list: [{ id: 'id-admin', email: 'admin@easeland.in' }] }, 'id']
          ]
        })
      };
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({
        methodResponses: [
          ['Email/set', { created: { e1: { id: 'msg1' } } }, 'e'],
          ['EmailSubmission/set', { created: { s1: { id: 'sub1' } } }, 's']
        ]
      })
    };
  };

  const res = await sendStalwartAdminNewUserNotification({
    env: {
      STALWART_PASS: 'test-pass',
      ADMIN_NOTIFY_EMAIL: 'easeland.in@gmail.com'
    },
    fetchImpl: mockFetch,
    user: {
      uid: 'usr_909',
      displayName: 'Neha Reddy',
      email: 'neha@example.com',
      phone: '9885511223',
      city: 'Amaravati',
      authProvider: 'Email/Password'
    }
  });

  assert.equal(res.ok, true);
  assert.equal(capturedBodies.length, 2);
  const sentEmail = capturedBodies[1].methodCalls[0][1].create.m1;
  assert.deepEqual(sentEmail.to, [{ email: 'easeland.in@gmail.com' }]);
  clearJmapContextCache();
});

test('Continue with Google new registration sends Admin alert even when concurrent onAuthStateChanged raced, and never duplicates returning Google logins', () => {
  // Concurrent onAuthStateChanged created the DB row moments before loginWithGoogle sent isNewRegistration: true
  assert.equal(
    evaluateAdminNewUserNotification({
      isNewUser: false,
      incomingUser: {
        uid: 'google_u1',
        email: 'newgoogle@gmail.com',
        displayName: 'New Google Member',
        authProvider: 'Google OAuth',
        isNewRegistration: true
      },
      existingRawData: {}
    }),
    'SEND_NOW'
  );

  // Returning Google login has adminNewUserNotifiedAt and isNewUser: false -> skipped cleanly
  assert.equal(
    evaluateAdminNewUserNotification({
      isNewUser: false,
      incomingUser: {
        uid: 'google_u1',
        email: 'newgoogle@gmail.com',
        displayName: 'New Google Member',
        authProvider: 'Google OAuth'
      },
      existingRawData: { adminNewUserNotifiedAt: '2026-12-07T06:30:00.000Z' }
    }),
    'NONE'
  );
});

test('server.js, AuthContext.jsx, userService.js & authService.js wire Google OAuth & atomic new-user Admin email reliably', () => {
  const rootDir = path.resolve(__dirname, '../..');
  const serverSource = fs.readFileSync(path.join(rootDir, 'server.js'), 'utf8');
  const authContextSource = fs.readFileSync(path.join(rootDir, 'src/context/AuthContext.jsx'), 'utf8');
  const authServiceSource = fs.readFileSync(path.join(rootDir, 'src/firebase/authService.js'), 'utf8');
  const userServiceSource = fs.readFileSync(path.join(rootDir, 'src/firebase/userService.js'), 'utf8');

  assert.match(serverSource, /RETURNING \(xmax = 0\) AS is_new_user, raw_data/);
  assert.match(serverSource, /delete fullPayload\.isNewRegistration/);
  assert.match(serverSource, /processAdminNewUserNotification/);
  assert.match(serverSource, /sendStalwartAdminNewUserNotification/);
  assert.match(authContextSource, /setPendingSignupDetails\(/);
  assert.match(authContextSource, /apiRegisterUser\(email, password, cleanDisplayName, cleanPhone\)/);
  assert.match(authContextSource, /providers\.some\(p => p\?\.providerId === 'google\.com'\)/);
  assert.match(authServiceSource, /getAdditionalUserInfo/);
  assert.match(authServiceSource, /getRedirectResult/);
  assert.match(authServiceSource, /isNewRegistration: isNewUser/);
  assert.match(authServiceSource, /export async function registerUser\(email, password, displayName = '', phone = ''\)/);
  assert.match(userServiceSource, /await syncUserToPostgres\(/);
});

test('detectAdminUserActionMailEvent & sendStalwartUserGovernanceEmail cover SUSPENDED, UNSUSPENDED, REMOVED & ROLE_UPDATED', async () => {
  const suspEvt = detectAdminUserActionMailEvent({
    previousUser: { accountStatus: 'ACTIVE', email: 'member@example.com', displayName: 'Arjun' },
    nextUser: {
      accountStatus: 'SUSPENDED',
      email: 'member@example.com',
      displayName: 'Arjun',
      suspension: { days: 7, totalHours: 168, reason: 'Unverified documents', suspendedUntil: '2026-12-14T12:00:00.000Z' }
    },
    incomingPayload: { isAdminAction: true, accountStatus: 'SUSPENDED' }
  });
  assert.equal(suspEvt?.eventType, 'USER_SUSPENDED');
  assert.equal(suspEvt?.actionType, 'SUSPENDED');
  assert.match(suspEvt.metadata.durationLabel, /7 days/);

  const unsuspEvt = detectAdminUserActionMailEvent({
    previousUser: { accountStatus: 'SUSPENDED', email: 'member@example.com', displayName: 'Arjun' },
    nextUser: { accountStatus: 'ACTIVE', email: 'member@example.com', displayName: 'Arjun' },
    incomingPayload: { isAdminAction: true, accountStatus: 'ACTIVE' }
  });
  assert.equal(unsuspEvt?.eventType, 'USER_UNSUSPENDED');

  const nonAdminEdit = detectAdminUserActionMailEvent({
    previousUser: { accountStatus: 'ACTIVE', email: 'member@example.com' },
    nextUser: { accountStatus: 'ACTIVE', email: 'member@example.com', displayName: 'Updated Name' },
    incomingPayload: { displayName: 'Updated Name' }
  });
  assert.equal(nonAdminEdit, null);

  const removedPayload = buildUserGovernanceActionEmailPayload({
    accountId: 'a1',
    draftsMailboxId: 'd1',
    identityId: 'i1',
    fromEmail: 'admin@easeland.in',
    fromName: 'EaseLand',
    replyTo: 'support@easeland.in',
    toEmail: 'member@example.com',
    userName: 'Arjun',
    actionType: 'REMOVED',
    metadata: { reason: 'Duplicate spam account' }
  });
  const remEmail = removedPayload.methodCalls[0][1].create.m1;
  assert.match(remEmail.subject, /account has been removed/i);
  assert.match(remEmail.bodyValues.bHtml.value, /Duplicate spam account/);

  clearJmapContextCache();
  const dispatched = [];
  const mockFetch = async (_url, init = {}) => {
    if (init.method === 'GET') {
      return { ok: true, status: 200, json: async () => ({ apiUrl: 'https://mail.easeland.in/jmap/', primaryAccounts: { 'urn:ietf:params:jmap:mail': 'acc1' } }) };
    }
    const parsed = JSON.parse(init.body || '{}');
    if (parsed.methodCalls?.some(([m]) => m === 'Mailbox/get')) {
      return { ok: true, status: 200, json: async () => ({ methodResponses: [['Mailbox/get', { list: [{ id: 'mb-d', role: 'drafts' }] }, 'mb'], ['Identity/get', { list: [{ id: 'id-1', email: 'admin@easeland.in' }] }, 'id']] }) };
    }
    dispatched.push(parsed.methodCalls[0][1].create.m1);
    return { ok: true, status: 200, json: async () => ({ methodResponses: [['Email/set', { created: { m1: { id: 'e1' } } }, 'e'], ['EmailSubmission/set', { created: { s1: { id: 's1' } } }, 's']] }) };
  };

  const mailRes = await sendStalwartUserGovernanceEmail({
    email: 'member@example.com',
    userName: 'Arjun',
    actionType: 'SUSPENDED',
    metadata: suspEvt.metadata,
    env: { STALWART_PASS: 'test-pass' },
    fetchImpl: mockFetch
  });
  assert.equal(mailRes.ok, true);
  assert.match(dispatched[0].subject, /temporarily suspended/i);
  clearJmapContextCache();
});
