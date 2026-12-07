import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildGeneralContactWhatsAppUrl,
  formatGeneralContactWhatsAppText,
  normalizeGeneralContactPayload
} from '../utils/generalContactMessage.js';
import {
  buildAdminGeneralContactEmailPayload,
  clearJmapContextCache,
  sendStalwartAdminGeneralContactNotification
} from './stalwartMail.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

test('normalizeGeneralContactPayload validates inputs and trims values cleanly', () => {
  const invalidEmail = normalizeGeneralContactPayload({
    name: 'Kiran',
    email: 'not-an-email',
    subject: 'Plot Check',
    message: 'Need verification details'
  });
  assert.equal(invalidEmail.valid, false);

  const valid = normalizeGeneralContactPayload({
    name: '  Kiran Kumar  ',
    email: ' KIRAN@EXAMPLE.COM ',
    phone: ' 9848011223 ',
    subject: ' Title Verification Help ',
    message: 'Line 1\nLine 2'
  });
  assert.equal(valid.valid, true);
  assert.equal(valid.payload.name, 'Kiran Kumar');
  assert.equal(valid.payload.email, 'kiran@example.com');
  assert.equal(valid.payload.phone, '9848011223');
});

test('formatGeneralContactWhatsAppText & buildGeneralContactWhatsAppUrl produce clean formatted message targeted to 9777044459', () => {
  const { formattedText, whatsappUrl } = buildGeneralContactWhatsAppUrl({
    inquiryId: 'INQ-884211',
    name: 'Ananya Rao',
    email: 'ananya@example.com',
    phone: '9988776655',
    subject: 'Plot boundary verification',
    message: 'Please share verification timeline.\nThanks.',
    submittedAt: '2026-12-07T07:45:00.000Z'
  });

  assert.match(formattedText, /\*EaseLand Support Inquiry\*/);
  assert.match(formattedText, /Ref: INQ-884211/);
  assert.match(formattedText, /\*From:\* Ananya Rao/);
  assert.match(formattedText, /\*Email:\* ananya@example\.com/);
  assert.match(formattedText, /\*Subject:\* Plot boundary verification/);
  assert.match(formattedText, /\*Message:\*/);
  assert.match(formattedText, /Please share verification timeline\./);
  assert.ok(whatsappUrl.startsWith('https://wa.me/919777044459?text='));
  assert.doesNotMatch(formattedText, /9777044459/);

  const standaloneText = formatGeneralContactWhatsAppText({
    name: 'Suresh',
    email: 's@example.com',
    subject: 'Listing Help',
    message: 'Question here'
  });
  assert.match(standaloneText, /\*From:\* Suresh/);
});

test('buildAdminGeneralContactEmailPayload escapes XSS, aligns Reply-To on easeland.in, keeps mailto CTA, and dispatches via JMAP', async () => {
  const payload = buildAdminGeneralContactEmailPayload({
    accountId: 'acc1',
    draftsMailboxId: 'draft1',
    identityId: 'id1',
    fromEmail: 'admin@easeland.in',
    fromName: 'EaseLand',
    toEmails: ['easeland.in@gmail.com'],
    inquiry: {
      inquiryId: 'INQ-550123',
      name: 'Ravi <script>alert(1)</script>',
      email: 'ravi.buyer@example.com',
      phone: '+91 98480 55443',
      subject: 'Document Audit Question',
      message: 'First paragraph\nSecond paragraph',
      createdAt: '2026-12-07T07:45:00.000Z'
    }
  });

  const emailCreate = payload.methodCalls[0][1].create.m1;
  assert.deepEqual(emailCreate.replyTo, [
    { name: 'EaseLand Support', email: 'support@easeland.in' }
  ]);
  assert.match(emailCreate['header:Message-ID'], /^<[0-9a-f-]+@easeland\.in>$/);
  assert.ok(emailCreate['header:X-Entity-Ref-ID']);
  assert.match(emailCreate.subject, /\[Contact Inquiry INQ-550123\] Document Audit Question/);
  const html = emailCreate.bodyValues.bHtml.value;
  assert.doesNotMatch(html, /<script>alert\(1\)<\/script>/);
  assert.match(html, /First paragraph<br \/>Second paragraph/);
  assert.match(html, /mailto:ravi\.buyer%40example\.com|mailto:ravi\.buyer@example\.com/);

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

  const mailRes = await sendStalwartAdminGeneralContactNotification({
    env: { STALWART_PASS: 'test-pass', ADMIN_NOTIFY_EMAIL: 'easeland.in@gmail.com' },
    recipientEmail: 'leads@easeland.in',
    fetchImpl: mockFetch,
    inquiry: {
      inquiryId: 'INQ-550123',
      name: 'Meena',
      email: 'meena@example.com',
      subject: 'Need Plot Assistance',
      message: 'Please call me back.'
    }
  });
  assert.equal(mailRes.ok, true);
  assert.deepEqual(dispatched[0].to, [
    { email: 'leads@easeland.in' },
    { email: 'easeland.in@gmail.com' }
  ]);
  clearJmapContextCache();
});

test('server.js and App.jsx wire /api/contact to PostgreSQL, CRM, Stalwart Mail, and WhatsApp preview card', () => {
  const rootDir = path.resolve(__dirname, '../..');
  const serverSource = fs.readFileSync(path.join(rootDir, 'server.js'), 'utf8');
  const appSource = fs.readFileSync(path.join(rootDir, 'src/App.jsx'), 'utf8');

  assert.match(serverSource, /CREATE TABLE IF NOT EXISTS contact_inquiries/);
  assert.match(serverSource, /app\.post\('\/api\/contact'/);
  assert.match(serverSource, /sendStalwartAdminGeneralContactNotification/);
  assert.match(serverSource, /buildGeneralContactWhatsAppUrl/);
  assert.match(appSource, /fetch\('\/api\/contact'/);
  assert.match(appSource, /Formatted Inquiry Summary/);
  assert.match(appSource, /Send Formatted Inquiry to WhatsApp/);
  assert.ok(!appSource.includes('9777044459'));
});

