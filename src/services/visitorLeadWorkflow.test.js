import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { shouldBlockVisitorLeadPopup } from '../utils/visitorLeadGuard.js';
import {
  buildAdminVisitorLeadEmailPayload,
  clearJmapContextCache,
  sendStalwartAdminVisitorLeadNotification
} from './stalwartMail.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

test('shouldBlockVisitorLeadPopup suppresses modal during registration, login, 2FA, onboarding, or authenticated sessions', () => {
  // Unauthenticated visitor browsing casually -> allowed
  assert.equal(shouldBlockVisitorLeadPopup({
    currentUser: null,
    isAuthFlowActive: false,
    alreadySubmitted: false,
    alreadyDismissed: false
  }), false);

  // User actively registering / logging in / in 2FA / in MandatoryProfileModal -> MUST be blocked
  assert.equal(shouldBlockVisitorLeadPopup({
    currentUser: null,
    isAuthFlowActive: true
  }), true);

  // Authenticated user (uid or phone) -> blocked
  assert.equal(shouldBlockVisitorLeadPopup({
    currentUser: { uid: 'u_123' },
    isAuthFlowActive: false
  }), true);

  assert.equal(shouldBlockVisitorLeadPopup({
    currentUser: { phone: '+91 9876543210' },
    isAuthFlowActive: false
  }), true);

  // Already submitted or dismissed -> blocked
  assert.equal(shouldBlockVisitorLeadPopup({ alreadySubmitted: true }), true);
  assert.equal(shouldBlockVisitorLeadPopup({ alreadyDismissed: true }), true);
});

test('buildAdminVisitorLeadEmailPayload escapes XSS, renders all form details & CRM IDs, and dispatches via JMAP', async () => {
  const payload = buildAdminVisitorLeadEmailPayload({
    accountId: 'acc1',
    draftsMailboxId: 'draft1',
    identityId: 'id1',
    fromEmail: 'admin@easeland.in',
    fromName: 'EaseLand',
    replyTo: 'support@easeland.in',
    toEmails: ['easeland.in@gmail.com'],
    leadId: 'lead-vis-123',
    dealId: 'deal-vis-123',
    appUrl: 'https://easeland.in',
    visitor: {
      visitorId: 'vis-123',
      name: 'Ramesh <script>alert(1)</script>',
      phone: '9848012345',
      email: 'ramesh@example.com',
      preferredLocation: 'Mangalagiri, Guntur',
      preferredPropertyType: 'Amaravathi LPS layout plots',
      stayDurationSeconds: 195,
      createdAt: '2026-12-07T06:20:00.000Z'
    }
  });

  const emailCreate = payload.methodCalls[0][1].create.m1;
  assert.match(emailCreate.subject, /New VIP Assistance Lead:/);
  assert.match(emailCreate.subject, /9848012345/);

  const html = emailCreate.bodyValues.bHtml.value;
  const text = emailCreate.bodyValues.bText.value;
  assert.doesNotMatch(html, /<script>alert\(1\)<\/script>/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(html, /Mangalagiri, Guntur/);
  assert.match(html, /Amaravathi LPS layout plots/);
  assert.match(html, /lead-vis-123/);
  assert.match(html, /deal-vis-123/);
  assert.match(html, /https:\/\/easeland\.in\/crm/);
  assert.match(text, /CRM Lead ID: lead-vis-123/);
  assert.match(text, /CRM Deal ID: deal-vis-123/);

  clearJmapContextCache();
  const capturedBodies = [];
  const mockFetch = async (_url, init = {}) => {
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
          ['Email/set', { created: { m1: { id: 'msg1' } } }, 'e'],
          ['EmailSubmission/set', { created: { s1: { id: 'sub1' } } }, 's']
        ]
      })
    };
  };

  const mailRes = await sendStalwartAdminVisitorLeadNotification({
    env: {
      STALWART_PASS: 'test-pass',
      ADMIN_NOTIFY_EMAIL: 'easeland.in@gmail.com'
    },
    fetchImpl: mockFetch,
    leadId: 'lead-vis-999',
    dealId: 'deal-vis-999',
    visitor: {
      visitorId: 'vis-999',
      name: 'Sita Devi',
      phone: '9912345678',
      preferredLocation: '',
      preferredPropertyType: 'Open Plot Ventures'
    }
  });

  assert.equal(mailRes.ok, true);
  const sentEmail = capturedBodies[1].methodCalls[0][1].create.m1;
  assert.deepEqual(sentEmail.to, [{ email: 'easeland.in@gmail.com' }]);
  assert.match(sentEmail.bodyValues.bText.value, /Location \/ Address: Not specified/);
  clearJmapContextCache();
});

test('App.jsx, VisitorLeadModal.jsx, EaseLandCRM.jsx, and server.js wire auth suppression, CRM sync (leads + deals), and admin mail', () => {
  const rootDir = path.resolve(__dirname, '../..');
  const appSource = fs.readFileSync(path.join(rootDir, 'src/App.jsx'), 'utf8');
  const modalSource = fs.readFileSync(path.join(rootDir, 'src/components/VisitorLeadModal.jsx'), 'utf8');
  const crmSource = fs.readFileSync(path.join(rootDir, 'src/pages/EaseLandCRM.jsx'), 'utf8');
  const serverSource = fs.readFileSync(path.join(rootDir, 'server.js'), 'utf8');

  assert.match(appSource, /isAuthFlowActive=\{Boolean\(authLoading \|\| isAuthModalOpen \|\| pending2FASession \|\| authActionState \|\| \(authUser && isProfileIncomplete\)\)\}/);
  assert.match(modalSource, /shouldBlockVisitorLeadPopup/);
  assert.match(modalSource, /if \(blocked && isOpen\)/);
  assert.match(crmSource, /easeland-visitor-lead-created/);
  assert.match(serverSource, /INSERT INTO crm_leads/);
  assert.match(serverSource, /INSERT INTO crm_deals/);
  assert.match(serverSource, /broadcastCrmEvent\('LEAD_CREATED'/);
  assert.match(serverSource, /broadcastCrmEvent\('DEAL_CREATED'/);
  assert.match(serverSource, /sendStalwartAdminVisitorLeadNotification/);
});

