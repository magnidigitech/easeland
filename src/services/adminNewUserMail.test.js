import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  claimAndSendAdminNewUserNotification,
  claimAndSendUserWelcomeEmail,
  computeUserProfileDiff,
  detectAdminUserActionMailEvent,
  detectUserProfileUpdatedEvent,
  evaluateAdminNewUserNotification,
  formatUserAccountSummary,
  processAdminNewUserNotification,
  shouldDeferNewUserAdminAlert
} from '../utils/adminNewUserNotification.js';
import {
  buildAdminNewUserEmailPayload,
  buildAdminUserProfileUpdatedEmailPayload,
  buildAdminUserSelfDeletedEmailPayload,
  buildSecuritySetupEmailPayload,
  buildUserGovernanceActionEmailPayload,
  buildUserSelfDeletedConfirmationEmailPayload,
  buildUserWelcomeEmailPayload,
  clearJmapContextCache,
  sendStalwartAdminNewUserNotification,
  sendStalwartAdminUserProfileUpdatedNotification,
  sendStalwartAdminUserSelfDeletedNotification,
  sendStalwartSecuritySetupEmail,
  sendStalwartUserGovernanceEmail,
  sendStalwartUserSelfDeletedConfirmationEmail,
  sendStalwartWelcomeUserEmail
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

      if (sql.includes("jsonb_build_object('welcomeMailSentAt'") && sql.includes("COALESCE(raw_data->>'welcomeMailSentAt', '') = ''")) {
        if (storedRow.raw_data?.welcomeMailSentAt) {
          return { rows: [] };
        }
        storedRow = {
          ...storedRow,
          raw_data: { ...storedRow.raw_data, welcomeMailSentAt: params[1] }
        };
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
      incomingUser: {
        uid: 'u1',
        email: 'a@b.com',
        displayName: 'Ravi',
        phone: '9876543210',
        city: 'Vijayawada',
        profileCompleted: undefined
      }
    }),
    'SEND_NOW'
  );

  // Incomplete new registration stub missing phone/city defers until details are submitted
  assert.equal(
    evaluateAdminNewUserNotification({
      isNewUser: true,
      incomingUser: { uid: 'u1_stub', email: 'a@b.com', displayName: 'Ravi', profileCompleted: undefined }
    }),
    'DEFER'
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
  assert.doesNotMatch(html, /Email Verification/i);
  assert.doesNotMatch(text, /Email Verification/i);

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

test('Continue with Google new registration defers without mobile/location, sends once completed even on concurrent race, and never duplicates returning Google logins', () => {
  // Concurrent onAuthStateChanged without mobile/location must defer until popup details arrive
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
    'DEFER'
  );

  // Once mobile and location are completed (with adminNewUserNotificationPending or isNewRegistration), sends immediately
  assert.equal(
    evaluateAdminNewUserNotification({
      isNewUser: false,
      incomingUser: {
        uid: 'google_u1',
        email: 'newgoogle@gmail.com',
        displayName: 'New Google Member',
        phone: '9909909900',
        city: 'Guntur',
        authProvider: 'Google OAuth',
        profileCompleted: true
      },
      existingRawData: { adminNewUserNotificationPending: true }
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
  assert.match(authContextSource, /apiRegisterUser\(email, password, cleanDisplayName, cleanPhone, cleanLocation\)/);
  assert.match(authContextSource, /providers\.some\(p => p\?\.providerId === 'google\.com'\)/);
  assert.match(authServiceSource, /getAdditionalUserInfo/);
  assert.match(authServiceSource, /getRedirectResult/);
  assert.match(authServiceSource, /isNewRegistration:\s*true/);
  assert.match(authServiceSource, /export async function registerUser\(email, password, displayName = '', phone = '', location = ''\)/);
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

test('Google OAuth signup defers Admin + Welcome mails until mobile and location are submitted, then sends both once', async () => {
  const uid = 'google-user-42';
  const stubGoogleUser = {
    uid,
    displayName: 'Sai Kiran',
    email: 'sai.kiran@gmail.com',
    phone: '',
    city: '',
    authProvider: 'Google OAuth',
    profileCompleted: false
  };

  assert.equal(shouldDeferNewUserAdminAlert(stubGoogleUser), true);
  // Even if profileCompleted is omitted (e.g. from background auth state listeners), missing phone/city still defers
  assert.equal(
    shouldDeferNewUserAdminAlert({
      uid,
      displayName: 'Space',
      email: 'cosmocrack33@gmail.com',
      phone: '',
      city: '',
      authProvider: 'Google OAuth'
    }),
    true
  );

  const pgPool = createMockPgPool({
    uid,
    email: 'sai.kiran@gmail.com',
    display_name: 'Sai Kiran',
    phone: '',
    city: '',
    location: '',
    role: 'USER',
    account_status: 'ACTIVE',
    email_verified: true,
    created_at: new Date('2026-12-09T09:00:00.000Z'),
    raw_data: {
      authProvider: 'Google OAuth',
      profileCompleted: false,
      registrationPending: true
    }
  });

  const adminAlerts = [];
  const welcomeMails = [];

  // Step 1: Initial Google OAuth stub (missing mobile + location) defers Admin alert & Welcome email
  const stubRes = await processAdminNewUserNotification({
    pgPool,
    uid,
    isNewUser: true,
    existingRawData: pgPool.getRow().raw_data,
    mergedUser: {
      ...stubGoogleUser,
      isNewRegistration: true,
      registrationPending: true
    },
    deferFallbackMs: 0,
    sendNotificationFn: async ({ user }) => {
      adminAlerts.push(user);
      return { ok: true };
    }
  });
  assert.equal(stubRes.deferred, true);
  assert.equal(stubRes.triggered, false);

  const stubWelcomeRes = await claimAndSendUserWelcomeEmail({
    pgPool,
    uid,
    mergedUser: stubGoogleUser,
    sendWelcomeFn: async ({ user }) => {
      welcomeMails.push(user);
      return { ok: true };
    }
  });
  assert.equal(stubWelcomeRes.deferred, true);
  assert.equal(adminAlerts.length, 0);
  assert.equal(welcomeMails.length, 0);

  // Step 2: MandatoryProfileModal completes mobile number + location
  const completedUser = {
    ...stubGoogleUser,
    phone: '9848012345',
    city: 'Vijayawada, Andhra Pradesh',
    location: 'Vijayawada, Andhra Pradesh',
    userType: 'BUYER',
    profileCompleted: true
  };
  pgPool.getRow().phone = '9848012345';
  pgPool.getRow().city = 'Vijayawada, Andhra Pradesh';
  pgPool.getRow().location = 'Vijayawada, Andhra Pradesh';
  pgPool.getRow().raw_data = {
    ...pgPool.getRow().raw_data,
    profileCompleted: true,
    userType: 'BUYER'
  };

  assert.equal(shouldDeferNewUserAdminAlert(completedUser), false);

  const completeAdminRes = await processAdminNewUserNotification({
    pgPool,
    uid,
    isNewUser: false,
    existingRawData: pgPool.getRow().raw_data,
    mergedUser: completedUser,
    deferFallbackMs: 0,
    sendNotificationFn: async ({ user }) => {
      adminAlerts.push(user);
      return { ok: true };
    }
  });
  assert.equal(completeAdminRes.triggered, true);
  assert.equal(adminAlerts.length, 1);
  assert.equal(adminAlerts[0].phone, '9848012345');
  assert.equal(adminAlerts[0].city, 'Vijayawada, Andhra Pradesh');

  const completeWelcomeRes = await claimAndSendUserWelcomeEmail({
    pgPool,
    uid,
    mergedUser: completedUser,
    sendWelcomeFn: async ({ user }) => {
      welcomeMails.push(user);
      return { ok: true };
    }
  });
  assert.equal(completeWelcomeRes.triggered, true);
  assert.equal(welcomeMails.length, 1);
  assert.equal(welcomeMails[0].email, 'sai.kiran@gmail.com');

  // Step 3: Duplicate welcome call must not send twice
  const secondWelcomeRes = await claimAndSendUserWelcomeEmail({
    pgPool,
    uid,
    mergedUser: completedUser,
    sendWelcomeFn: async ({ user }) => {
      welcomeMails.push(user);
      return { ok: true };
    }
  });
  assert.equal(secondWelcomeRes.triggered, false);
  assert.equal(secondWelcomeRes.reason, 'already_welcomed');
  assert.equal(welcomeMails.length, 1);
});

test('buildUserWelcomeEmailPayload & sendStalwartWelcomeUserEmail render professional onboarding mail', async () => {
  const payload = buildUserWelcomeEmailPayload({
    accountId: 'a1',
    draftsMailboxId: 'd1',
    identityId: 'i1',
    fromEmail: 'admin@easeland.in',
    fromName: 'EaseLand',
    replyTo: 'support@easeland.in',
    toEmail: 'sai.kiran@gmail.com',
    user: {
      uid: 'u-welcome-1',
      displayName: 'Sai Kiran',
      email: 'sai.kiran@gmail.com',
      phone: '9848012345',
      city: 'Vijayawada, Andhra Pradesh',
      authProvider: 'Google OAuth',
      userType: 'BUYER'
    },
    appUrl: 'https://easeland.in'
  });

  const emailObj = payload.methodCalls[0][1].create.m1;
  assert.match(emailObj.subject, /Welcome to EaseLand/i);
  assert.deepEqual(emailObj.to, [{ email: 'sai.kiran@gmail.com' }]);
  assert.match(emailObj.bodyValues.bHtml.value, /Welcome aboard, Sai Kiran/);
  assert.match(emailObj.bodyValues.bHtml.value, /9848012345/);
  assert.match(emailObj.bodyValues.bHtml.value, /Vijayawada, Andhra Pradesh/);
  assert.match(emailObj.bodyValues.bHtml.value, /Open My EaseLand Dashboard/);
  assert.match(emailObj.bodyValues.bHtml.value, /display:block;width:100%;box-sizing:border-box/);
  assert.match(emailObj.bodyValues.bText.value, /Google OAuth/);

  clearJmapContextCache();
  const sent = [];
  const mockFetch = async (_url, init = {}) => {
    if (init.method === 'GET') {
      return { ok: true, status: 200, json: async () => ({ apiUrl: 'https://mail.easeland.in/jmap/', primaryAccounts: { 'urn:ietf:params:jmap:mail': 'acc1' } }) };
    }
    const parsed = JSON.parse(init.body || '{}');
    if (parsed.methodCalls?.some(([m]) => m === 'Mailbox/get')) {
      return { ok: true, status: 200, json: async () => ({ methodResponses: [['Mailbox/get', { list: [{ id: 'mb-d', role: 'drafts' }] }, 'mb'], ['Identity/get', { list: [{ id: 'id-1', email: 'admin@easeland.in' }] }, 'id']] }) };
    }
    sent.push(parsed.methodCalls[0][1].create.m1);
    return { ok: true, status: 200, json: async () => ({ methodResponses: [['Email/set', { created: { m1: { id: 'e1' } } }, 'e'], ['EmailSubmission/set', { created: { s1: { id: 's1' } } }, 's']] }) };
  };

  const res = await sendStalwartWelcomeUserEmail({
    user: {
      uid: 'u-welcome-1',
      displayName: 'Sai Kiran',
      email: 'sai.kiran@gmail.com',
      phone: '9848012345',
      city: 'Vijayawada, Andhra Pradesh',
      authProvider: 'Google OAuth'
    },
    env: { STALWART_PASS: 'test-pass' },
    fetchImpl: mockFetch
  });
  assert.equal(res.ok, true);
  assert.equal(sent.length, 1);
  assert.match(sent[0].subject, /Welcome to EaseLand/i);
  clearJmapContextCache();

  // Combined Email/Password onboarding email embeds verification button when verificationLink is supplied
  const verifyPayload = buildUserWelcomeEmailPayload({
    accountId: 'a1',
    draftsMailboxId: 'd1',
    identityId: 'i1',
    fromEmail: 'admin@easeland.in',
    fromName: 'EaseLand',
    replyTo: 'support@easeland.in',
    toEmail: 'arjun@example.com',
    user: {
      uid: 'u-email-verify-1',
      displayName: 'Arjun Rao',
      email: 'arjun@example.com',
      phone: '9848011223',
      city: 'Hyderabad, Telangana',
      authProvider: 'Email/Password',
      emailVerified: false
    },
    verificationLink: 'https://easeland.in/auth/action?mode=verifyEmail&token=tok123'
  });
  const verifyEmailObj = verifyPayload.methodCalls[0][1].create.m1;
  assert.match(verifyEmailObj.subject, /Confirm Your Email/i);
  assert.match(verifyEmailObj.bodyValues.bHtml.value, /Verify Email Address/);
  assert.match(verifyEmailObj.bodyValues.bHtml.value, /9848011223/);
  assert.match(verifyEmailObj.bodyValues.bHtml.value, /Hyderabad, Telangana/);
  assert.match(verifyEmailObj.bodyValues.bText.value, /Verify Your Email Address:/);

  // Incomplete Email/Password stub missing phone or location must also defer cleanly
  assert.equal(
    shouldDeferNewUserAdminAlert({
      uid: 'u-email-stub',
      displayName: 'EaseLand User',
      email: 'arjun@example.com',
      phone: '',
      city: '',
      authProvider: 'Email/Password'
    }),
    true
  );
});

test('detectUserProfileUpdatedEvent & sendStalwartAdminUserProfileUpdatedNotification fire on every user profile save', async () => {
  const prev = {
    uid: 'u-edit-1',
    displayName: 'Sai Kiran',
    email: 'sai.kiran@gmail.com',
    phone: '9848012345',
    city: 'Vijayawada, AP',
    emailVerified: false
  };
  const next = {
    uid: 'u-edit-1',
    displayName: 'Sai Kiran Reddy',
    email: 'sai.kiran@gmail.com',
    phone: '9848099999',
    city: 'Guntur, AP',
    authProvider: 'Google OAuth',
    emailVerified: true,
    role: 'USER'
  };

  const diff = computeUserProfileDiff(prev, next);
  assert.equal(diff.length, 4);
  assert.deepEqual(diff.map((d) => d.label), ['Full Name', 'Mobile Number', 'City / Location', 'Email Verification']);

  const evt = detectUserProfileUpdatedEvent({
    previousUser: prev,
    nextUser: next,
    incomingPayload: { isProfileUpdate: true },
    isNewUser: false,
    newUserAdminMailTriggered: false
  });
  assert.equal(evt?.eventType, 'USER_PROFILE_UPDATED');
  assert.equal(evt?.changedFields?.length, 4);

  // Admin actions or brand-new registration requests must not emit duplicate profile-update emails
  assert.equal(
    detectUserProfileUpdatedEvent({
      previousUser: prev,
      nextUser: next,
      incomingPayload: { isProfileUpdate: true, isAdminAction: true }
    }),
    null
  );
  assert.equal(
    detectUserProfileUpdatedEvent({
      previousUser: prev,
      nextUser: next,
      incomingPayload: { isProfileUpdate: true },
      newUserAdminMailTriggered: true
    }),
    null
  );

  const payload = buildAdminUserProfileUpdatedEmailPayload({
    accountId: 'a1',
    draftsMailboxId: 'd1',
    identityId: 'i1',
    fromEmail: 'admin@easeland.in',
    fromName: 'EaseLand',
    replyTo: 'support@easeland.in',
    toEmails: ['admin@easeland.in'],
    user: evt.user,
    changedFields: evt.changedFields,
    appUrl: 'https://easeland.in'
  });

  const emailObj = payload.methodCalls[0][1].create.m1;
  assert.match(emailObj.subject, /EaseLand profile updated: Sai Kiran Reddy/);
  assert.match(emailObj.bodyValues.bHtml.value, /Sai Kiran -&gt; Sai Kiran Reddy/);
  assert.match(emailObj.bodyValues.bHtml.value, /9848012345 -&gt; 9848099999/);
  assert.match(emailObj.bodyValues.bHtml.value, /Guntur, AP/);
  assert.match(emailObj.bodyValues.bHtml.value, /Email Verification/);
  assert.match(emailObj.bodyValues.bHtml.value, /Pending Verification -&gt; Verified/);
  assert.match(emailObj.bodyValues.bText.value, /Email Verification: Verified/);
  assert.match(emailObj.bodyValues.bText.value, /Complete Current Member Profile/);

  clearJmapContextCache();
  const sent = [];
  const mockFetch = async (_url, init = {}) => {
    if (init.method === 'GET') {
      return { ok: true, status: 200, json: async () => ({ apiUrl: 'https://mail.easeland.in/jmap/', primaryAccounts: { 'urn:ietf:params:jmap:mail': 'acc1' } }) };
    }
    const parsed = JSON.parse(init.body || '{}');
    if (parsed.methodCalls?.some(([m]) => m === 'Mailbox/get')) {
      return { ok: true, status: 200, json: async () => ({ methodResponses: [['Mailbox/get', { list: [{ id: 'mb-d', role: 'drafts' }] }, 'mb'], ['Identity/get', { list: [{ id: 'id-1', email: 'admin@easeland.in' }] }, 'id']] }) };
    }
    sent.push(parsed.methodCalls[0][1].create.m1);
    return { ok: true, status: 200, json: async () => ({ methodResponses: [['Email/set', { created: { m1: { id: 'e1' } } }, 'e'], ['EmailSubmission/set', { created: { s1: { id: 's1' } } }, 's']] }) };
  };

  const mailRes = await sendStalwartAdminUserProfileUpdatedNotification({
    user: evt.user,
    changedFields: evt.changedFields,
    env: { STALWART_PASS: 'test-pass', ADMIN_EMAILS: 'admin@easeland.in' },
    fetchImpl: mockFetch
  });
  assert.equal(mailRes.ok, true);
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].to, [{ email: 'admin@easeland.in' }]);
  clearJmapContextCache();
});

test('MandatoryProfileModal, AuthModal, AuthContext, authService, userService & server.js wire Location signup, Google onboarding & update alerts', () => {
  const rootDir = path.resolve(__dirname, '../..');
  const modalSource = fs.readFileSync(path.join(rootDir, 'src/components/MandatoryProfileModal.jsx'), 'utf8');
  const authModalSource = fs.readFileSync(path.join(rootDir, 'src/components/AuthModal.jsx'), 'utf8');
  const authContextSource = fs.readFileSync(path.join(rootDir, 'src/context/AuthContext.jsx'), 'utf8');
  const authServiceSource = fs.readFileSync(path.join(rootDir, 'src/firebase/authService.js'), 'utf8');
  const serverSource = fs.readFileSync(path.join(rootDir, 'server.js'), 'utf8');

  assert.match(modalSource, /checkAccountExists/);
  assert.match(modalSource, /Location \(City & State\)/);
  assert.match(modalSource, /Enter your 10-digit mobile number/);
  assert.match(modalSource, /my-auto/);
  assert.doesNotMatch(modalSource, /Primary Goal on EaseLand/i);
  assert.match(authModalSource, /Location \(City & State\)/);
  assert.match(authModalSource, /formData\.location\.trim\(\)/);
  assert.match(authContextSource, /isProfileUpdate:\s*true/);
  assert.match(authContextSource, /registrationPending:\s*Boolean/);
  assert.match(authContextSource, /hasCompleteLocalProfile/);
  assert.match(authContextSource, /getPendingSignupDetails/);
  assert.match(authContextSource, /isGoogleAuth/);
  assert.match(authServiceSource, /registrationPending:\s*Boolean\(!u\.phoneNumber\)/);
  assert.match(authServiceSource, /background listener ticks never race premature emails/);
  assert.match(serverSource, /claimAndSendUserWelcomeEmail/);
  assert.match(serverSource, /detectUserProfileUpdatedEvent/);
  assert.match(serverSource, /sendStalwartAdminUserProfileUpdatedNotification/);
});

test('User self-deletion sends distinct confirmation mail to user and notification alert to Admin while preserving Admin removal mail', async () => {
  const sampleUser = {
    uid: 'u-self-del-1',
    displayName: 'Karthik Varma',
    email: 'karthik@example.com',
    phone: '9848055443',
    city: 'Guntur, AP',
    authProvider: 'Google OAuth',
    deletedPropertiesCount: 2,
    deletedAtLabel: '09 Dec 2026, 11:40 AM IST'
  };

  const userPayload = buildUserSelfDeletedConfirmationEmailPayload({
    accountId: 'a1',
    draftsMailboxId: 'd1',
    identityId: 'i1',
    fromEmail: 'admin@easeland.in',
    fromName: 'EaseLand',
    replyTo: 'support@easeland.in',
    toEmail: sampleUser.email,
    user: sampleUser,
    appUrl: 'https://easeland.in'
  });
  const userMail = userPayload.methodCalls[0][1].create.m1;
  assert.match(userMail.subject, /successfully deleted/i);
  assert.match(userMail.bodyValues.bHtml.value, /ACCOUNT SUCCESSFULLY DELETED/);
  assert.match(userMail.bodyValues.bHtml.value, /permanently deleted as you requested/i);
  assert.match(userMail.bodyValues.bHtml.value, /2 listing\(s\)/);
  assert.doesNotMatch(userMail.bodyValues.bHtml.value, /Open Admin User Directory/);

  const adminPayload = buildAdminUserSelfDeletedEmailPayload({
    accountId: 'a1',
    draftsMailboxId: 'd1',
    identityId: 'i1',
    fromEmail: 'admin@easeland.in',
    fromName: 'EaseLand',
    replyTo: 'support@easeland.in',
    toEmails: ['admin@easeland.in'],
    user: sampleUser,
    appUrl: 'https://easeland.in'
  });
  const adminMail = adminPayload.methodCalls[0][1].create.m1;
  assert.match(adminMail.subject, /EaseLand account deleted by user: Karthik Varma/);
  assert.match(adminMail.bodyValues.bHtml.value, /USER SELF-DELETED ACCOUNT/);
  assert.match(adminMail.bodyValues.bHtml.value, /Karthik Varma has permanently deleted their own EaseLand account/);
  assert.match(adminMail.bodyValues.bHtml.value, /User \(Self-Deletion\)/);
  assert.match(adminMail.bodyValues.bHtml.value, /Open Admin User Directory/);

  clearJmapContextCache();
  const sent = [];
  const mockFetch = async (_url, init = {}) => {
    if (init.method === 'GET') {
      return { ok: true, status: 200, json: async () => ({ apiUrl: 'https://mail.easeland.in/jmap/', primaryAccounts: { 'urn:ietf:params:jmap:mail': 'acc1' } }) };
    }
    const parsed = JSON.parse(init.body || '{}');
    if (parsed.methodCalls?.some(([m]) => m === 'Mailbox/get')) {
      return { ok: true, status: 200, json: async () => ({ methodResponses: [['Mailbox/get', { list: [{ id: 'mb-d', role: 'drafts' }] }, 'mb'], ['Identity/get', { list: [{ id: 'id-1', email: 'admin@easeland.in' }] }, 'id']] }) };
    }
    sent.push(parsed.methodCalls[0][1].create.m1);
    return { ok: true, status: 200, json: async () => ({ methodResponses: [['Email/set', { created: { m1: { id: 'e1' } } }, 'e'], ['EmailSubmission/set', { created: { s1: { id: 's1' } } }, 's']] }) };
  };

  const userSendRes = await sendStalwartUserSelfDeletedConfirmationEmail({
    user: sampleUser,
    env: { STALWART_PASS: 'test-pass' },
    fetchImpl: mockFetch
  });
  const adminSendRes = await sendStalwartAdminUserSelfDeletedNotification({
    user: sampleUser,
    env: { STALWART_PASS: 'test-pass', ADMIN_EMAILS: 'admin@easeland.in' },
    fetchImpl: mockFetch
  });
  assert.equal(userSendRes.ok, true);
  assert.equal(adminSendRes.ok, true);
  assert.equal(sent.length, 2);
  assert.deepEqual(sent[0].to, [{ email: 'karthik@example.com' }]);
  assert.deepEqual(sent[1].to, [{ email: 'admin@easeland.in' }]);
  clearJmapContextCache();

  const rootDir = path.resolve(__dirname, '../..');
  const userServiceSource = fs.readFileSync(path.join(rootDir, 'src/firebase/userService.js'), 'utf8');
  const authContextSource = fs.readFileSync(path.join(rootDir, 'src/context/AuthContext.jsx'), 'utf8');
  const adminPortalSource = fs.readFileSync(path.join(rootDir, 'src/pages/AdminPortal.jsx'), 'utf8');
  const serverSource = fs.readFileSync(path.join(rootDir, 'server.js'), 'utf8');

  assert.match(authContextSource, /removeUserAccount\(uid, uid, reason, userEmail, \{ isSelfDelete: true \}\)/);
  assert.match(adminPortalSource, /isAdmin: true, skipServerDelete: true/);
  assert.match(userServiceSource, /params\.set\('selfDeleted', 'true'\)/);
  assert.match(serverSource, /const isSelfDeletion = !isAdminRemoval && \(req\.query\.selfDeleted === 'true' \|\| req\.body\?\.selfDeleted === true\)/);
  assert.match(serverSource, /sendStalwartUserSelfDeletedConfirmationEmail/);
  assert.match(serverSource, /sendStalwartAdminUserSelfDeletedNotification/);
});

test('Security setup confirmation emails distinguish Email OTP, Authenticator App, and 4-Digit MPIN cleanly', async () => {
  const emailOtpPayload = buildSecuritySetupEmailPayload({
    accountId: 'a1',
    draftsMailboxId: 'd1',
    identityId: 'i1',
    fromEmail: 'admin@easeland.in',
    fromName: 'EaseLand',
    replyTo: 'support@easeland.in',
    toEmail: 'arjun@example.com',
    userName: 'Arjun',
    setupMethod: 'EMAIL'
  });
  const emailOtpMsg = emailOtpPayload.methodCalls[0][1].create.m1;
  assert.match(emailOtpMsg.subject, /Email OTP 2FA enabled/i);
  assert.match(emailOtpMsg.bodyValues.bHtml.value, /Email OTP Verification \(2FA\)/);
  assert.match(emailOtpMsg.bodyValues.bHtml.value, /2FA ENABLED • EMAIL OTP/);
  assert.match(emailOtpMsg.bodyValues.bHtml.value, /display:block;width:100%;box-sizing:border-box/);

  const totpPayload = buildSecuritySetupEmailPayload({
    accountId: 'a1',
    draftsMailboxId: 'd1',
    identityId: 'i1',
    fromEmail: 'admin@easeland.in',
    fromName: 'EaseLand',
    replyTo: 'support@easeland.in',
    toEmail: 'arjun@example.com',
    userName: 'Arjun',
    setupMethod: 'AUTHENTICATOR_APP'
  });
  const totpMsg = totpPayload.methodCalls[0][1].create.m1;
  assert.match(totpMsg.subject, /Authenticator App 2FA enabled/i);
  assert.match(totpMsg.bodyValues.bHtml.value, /Authenticator App \(TOTP 2FA\)/);
  assert.match(totpMsg.bodyValues.bHtml.value, /2FA ENABLED • AUTHENTICATOR APP/);

  const mpinPayload = buildSecuritySetupEmailPayload({
    accountId: 'a1',
    draftsMailboxId: 'd1',
    identityId: 'i1',
    fromEmail: 'admin@easeland.in',
    fromName: 'EaseLand',
    replyTo: 'support@easeland.in',
    toEmail: 'arjun@example.com',
    userName: 'Arjun',
    setupMethod: 'MPIN',
    actionStatus: 'Updated & Active'
  });
  const mpinMsg = mpinPayload.methodCalls[0][1].create.m1;
  assert.match(mpinMsg.subject, /4-Digit MPIN enabled/i);
  assert.match(mpinMsg.bodyValues.bHtml.value, /4-Digit Quick Unlock MPIN/);
  assert.match(mpinMsg.bodyValues.bHtml.value, /Updated &amp; Active/);

  clearJmapContextCache();
  const sent = [];
  const mockFetch = async (_url, init = {}) => {
    if (init.method === 'GET') {
      return { ok: true, status: 200, json: async () => ({ apiUrl: 'https://mail.easeland.in/jmap/', primaryAccounts: { 'urn:ietf:params:jmap:mail': 'acc1' } }) };
    }
    const parsed = JSON.parse(init.body || '{}');
    if (parsed.methodCalls?.some(([m]) => m === 'Mailbox/get')) {
      return { ok: true, status: 200, json: async () => ({ methodResponses: [['Mailbox/get', { list: [{ id: 'mb-d', role: 'drafts' }] }, 'mb'], ['Identity/get', { list: [{ id: 'id-1', email: 'admin@easeland.in' }] }, 'id']] }) };
    }
    sent.push(parsed.methodCalls[0][1].create.m1);
    return { ok: true, status: 200, json: async () => ({ methodResponses: [['Email/set', { created: { m1: { id: 'e1' } } }, 'e'], ['EmailSubmission/set', { created: { s1: { id: 's1' } } }, 's']] }) };
  };

  const emailOtpRes = await sendStalwartSecuritySetupEmail({
    email: 'arjun@example.com',
    userName: 'Arjun',
    setupMethod: 'EMAIL',
    env: { STALWART_PASS: 'test-pass' },
    fetchImpl: mockFetch
  });
  const dispatchRes = await sendStalwartSecuritySetupEmail({
    email: 'arjun@example.com',
    userName: 'Arjun',
    setupMethod: 'AUTHENTICATOR_APP',
    env: { STALWART_PASS: 'test-pass' },
    fetchImpl: mockFetch
  });
  assert.equal(emailOtpRes.ok, true);
  assert.equal(dispatchRes.ok, true);
  assert.equal(sent.length, 2);
  assert.match(sent[0].subject, /Email OTP 2FA enabled/i);
  assert.deepEqual(sent[0].to, [{ email: 'arjun@example.com' }]);
  assert.deepEqual(sent[1].to, [{ email: 'arjun@example.com' }]);
  clearJmapContextCache();

  const rootDir = path.resolve(__dirname, '../..');
  const authContextSource = fs.readFileSync(path.join(rootDir, 'src/context/AuthContext.jsx'), 'utf8');
  const serverSource = fs.readFileSync(path.join(rootDir, 'server.js'), 'utf8');
  assert.match(authContextSource, /await fetch\('\/api\/auth\/security-setup-notification'/);
  assert.match(authContextSource, /notifySetup:\s*isEnabling2FA \|\| isDisabling2FA/);
  assert.match(authContextSource, /const securityEventType = isDisabling2FA \? 'DISABLED' : \(isEnabling2FA \? 'ENABLED' : ''\)/);
  assert.match(serverSource, /app\.post\('\/api\/auth\/security-setup-notification'/);
  assert.match(serverSource, /sendStalwartSecuritySetupEmail/);
  assert.match(serverSource, /setupMethod:\s*'MPIN'/);
  assert.match(serverSource, /eventType:\s*'DISABLED'/);
});

test('Security disabled warning emails fire for Email OTP, Authenticator App, and 4-Digit MPIN with action guidance', async () => {
  for (const [method, expectedSubject, expectedBadge] of [
    ['EMAIL', /Security warning: Email OTP 2FA disabled/i, /SECURITY WARNING • EMAIL OTP 2FA DISABLED/],
    ['AUTHENTICATOR_APP', /Security warning: Authenticator App 2FA disabled/i, /SECURITY WARNING • AUTHENTICATOR 2FA DISABLED/],
    ['MPIN', /Security warning: 4-Digit MPIN disabled/i, /SECURITY WARNING • 4-DIGIT MPIN REMOVED/]
  ]) {
    const payload = buildSecuritySetupEmailPayload({
      accountId: 'a1',
      draftsMailboxId: 'd1',
      identityId: 'i1',
      fromEmail: 'admin@easeland.in',
      fromName: 'EaseLand',
      replyTo: 'support@easeland.in',
      toEmail: 'arjun@example.com',
      userName: 'Arjun',
      setupMethod: method,
      eventType: 'DISABLED'
    });
    const msg = payload.methodCalls[0][1].create.m1;
    assert.match(msg.subject, expectedSubject);
    assert.match(msg.bodyValues.bHtml.value, expectedBadge);
    assert.match(msg.bodyValues.bHtml.value, /Take Action — Secure My Account/);
    assert.match(msg.bodyValues.bHtml.value, /https:\/\/easeland\.in\/dashboard\?tab=security/);
    assert.match(msg.bodyValues.bHtml.value, /If you did not/i);
    assert.match(msg.bodyValues.bHtml.value, /display:block;width:100%;box-sizing:border-box/);
    assert.match(msg.bodyValues.bText.value, /https:\/\/easeland\.in\/dashboard\?tab=security/);
    assert.match(msg.bodyValues.bText.value, /Take immediate action/i);
  }

  clearJmapContextCache();
  const sent = [];
  const mockFetch = async (_url, init = {}) => {
    if (init.method === 'GET') {
      return { ok: true, status: 200, json: async () => ({ apiUrl: 'https://mail.easeland.in/jmap/', primaryAccounts: { 'urn:ietf:params:jmap:mail': 'acc1' } }) };
    }
    const parsed = JSON.parse(init.body || '{}');
    if (parsed.methodCalls?.some(([m]) => m === 'Mailbox/get')) {
      return { ok: true, status: 200, json: async () => ({ methodResponses: [['Mailbox/get', { list: [{ id: 'mb-d', role: 'drafts' }] }, 'mb'], ['Identity/get', { list: [{ id: 'id-1', email: 'admin@easeland.in' }] }, 'id']] }) };
    }
    sent.push(parsed.methodCalls[0][1].create.m1);
    return { ok: true, status: 200, json: async () => ({ methodResponses: [['Email/set', { created: { m1: { id: 'e1' } } }, 'e'], ['EmailSubmission/set', { created: { s1: { id: 's1' } } }, 's']] }) };
  };

  const disableRes = await sendStalwartSecuritySetupEmail({
    email: 'arjun@example.com',
    userName: 'Arjun',
    setupMethod: 'MPIN',
    eventType: 'DISABLED',
    actionStatus: 'Removed & Disabled',
    env: { STALWART_PASS: 'test-pass' },
    fetchImpl: mockFetch
  });
  assert.equal(disableRes.ok, true);
  assert.equal(sent.length, 1);
  assert.match(sent[0].subject, /Security warning: 4-Digit MPIN disabled/i);
  assert.deepEqual(sent[0].to, [{ email: 'arjun@example.com' }]);
  clearJmapContextCache();

  const rootDir = path.resolve(__dirname, '../..');
  const appSource = fs.readFileSync(path.join(rootDir, 'src/App.jsx'), 'utf8');
  const routeUtilsSource = fs.readFileSync(path.join(rootDir, 'src/utils/routeUtils.js'), 'utf8');
  const dashboardSource = fs.readFileSync(path.join(rootDir, 'src/components/UserDashboard.jsx'), 'utf8');
  const profileModalSource = fs.readFileSync(path.join(rootDir, 'src/components/ProfileSettingsModal.jsx'), 'utf8');
  const authContextSource = fs.readFileSync(path.join(rootDir, 'src/context/AuthContext.jsx'), 'utf8');
  assert.match(appSource, /pendingSecuritySettingsOpen/);
  assert.match(appSource, /openProfileSettings\('security'\)/);
  assert.match(routeUtilsSource, /\/dashboard\/security/);
  assert.match(dashboardSource, /lower === 'security'/);
  assert.match(profileModalSource, /setDisableTargetMethod\('AUTHENTICATOR_APP'\)/);
  assert.match(profileModalSource, /disabledTwoFactorType:\s*activeMethodToDisable/);
  assert.match(authContextSource, /explicitDisabledType/);
});
