import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert';
import {
  build2FAOtpEmailPayload,
  buildActionLinkEmailPayload,
  clearJmapContextCache,
  extractJmapSubmissionError,
  sendStalwart2FAOtp,
  sendStalwartEmailVerification,
  sendStalwartPasswordReset
} from './stalwartMail.js';

describe('Stalwart JMAP Mail Service', () => {
  beforeEach(() => {
    clearJmapContextCache();
  });

  it('returns 503 when STALWART_PASS is missing (no hardcoded fallback)', async () => {
    const res = await sendStalwart2FAOtp({
      email: 'user@gmail.com',
      otpCode: '123456',
      env: { STALWART_USER: 'admin@easeland.in' }
    });
    assert.strictEqual(res.ok, false);
    assert.strictEqual(res.status, 503);
    assert.match(res.error, /STALWART_PASS/);
  });

  it('validates recipient email and otpCode', async () => {
    const badEmail = await sendStalwart2FAOtp({
      email: 'not-an-email',
      otpCode: '123456',
      env: { STALWART_PASS: 'secret' }
    });
    assert.strictEqual(badEmail.ok, false);
    assert.strictEqual(badEmail.status, 400);

    const badOtp = await sendStalwart2FAOtp({
      email: 'user@gmail.com',
      otpCode: '   ',
      env: { STALWART_PASS: 'secret' }
    });
    assert.strictEqual(badOtp.ok, false);
    assert.strictEqual(badOtp.status, 400);
  });

  it('builds multipart text/plain + text/html OTP payload with OTP in subject, select-all code box, and escaped body', () => {
    const payload = build2FAOtpEmailPayload({
      accountId: 'acc1',
      draftsMailboxId: 'mb-drafts',
      identityId: 'id-1',
      fromEmail: 'admin@easeland.in',
      fromName: 'EaseLand',
      replyTo: 'support@easeland.in',
      toEmail: 'buyer@gmail.com',
      otpCode: '654321<script>'
    });

    const emailCreate = payload.methodCalls[0][1].create.m1;
    assert.strictEqual(emailCreate.subject, 'Your EaseLand verification code: 654321');
    assert.ok(!emailCreate.subject.includes('<script>'));
    assert.deepStrictEqual(emailCreate.replyTo, [{ name: 'EaseLand Support', email: 'support@easeland.in' }]);
    assert.strictEqual(emailCreate.textBody[0].type, 'text/plain');
    assert.strictEqual(emailCreate.htmlBody[0].type, 'text/html');
    assert.ok(emailCreate.bodyValues.bText.value.includes('654321'));
    assert.ok(emailCreate.bodyValues.bHtml.value.includes('654321&lt;script&gt;'));
    assert.ok(emailCreate.bodyValues.bHtml.value.includes('user-select:all'));
    assert.ok(emailCreate.bodyValues.bHtml.value.includes('https://easeland.in/easeland_logo.png'));
    assert.ok(emailCreate.bodyValues.bHtml.value.includes('#071026'));
    assert.ok(emailCreate.bodyValues.bHtml.value.includes('<body style="margin:0;padding:0;background-color:#ffffff;'));
    assert.ok(!emailCreate.bodyValues.bHtml.value.includes('padding:28px 16px'));
  });

  it('detects JMAP notCreated and method errors cleanly', () => {
    assert.match(
      extractJmapSubmissionError({
        methodResponses: [
          ['Email/set', { notCreated: { m1: { type: 'invalidProperties', description: 'bad mailbox' } } }, 'c1']
        ]
      }),
      /bad mailbox/
    );

    assert.strictEqual(
      extractJmapSubmissionError({
        methodResponses: [
          ['Email/set', { created: { m1: { id: 'msg1' } } }, 'c1'],
          ['EmailSubmission/set', { created: { s1: { id: 'sub1' } } }, 'c2']
        ]
      }),
      null
    );
  });

  it('resolves JMAP session, mailbox, and identity dynamically and caches across sends', async () => {
    const calls = [];
    const mockFetch = async (url, opts = {}) => {
      calls.push({ url, method: opts.method || 'GET', body: opts.body ? JSON.parse(opts.body) : null });

      if (url.endsWith('/jmap/session')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            apiUrl: 'https://mail.easeland.in/jmap/',
            primaryAccounts: { 'urn:ietf:params:jmap:mail': 'acct-42' }
          })
        };
      }

      const body = JSON.parse(opts.body);
      if (body.methodCalls[0][0] === 'Mailbox/get') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            methodResponses: [
              ['Mailbox/get', { list: [{ id: 'mb-inbox', role: 'inbox' }, { id: 'mb-drafts', role: 'drafts' }] }, 'mb'],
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
            ['Email/set', { created: { m1: { id: 'e1' } } }, 'c1'],
            ['EmailSubmission/set', { created: { s1: { id: 's1' } } }, 'c2']
          ]
        })
      };
    };

    const env = {
      STALWART_JMAP_URL: 'https://mail.easeland.in/jmap/',
      STALWART_USER: 'admin@easeland.in',
      STALWART_PASS: 'test-pass'
    };

    const first = await sendStalwart2FAOtp({ email: 'User@Gmail.com', otpCode: '482910', env, fetchImpl: mockFetch });
    assert.strictEqual(first.ok, true);
    assert.strictEqual(calls.length, 3);
    assert.strictEqual(calls[2].body.methodCalls[0][1].accountId, 'acct-42');
    assert.deepStrictEqual(calls[2].body.methodCalls[0][1].create.m1.mailboxIds, { 'mb-drafts': true });
    assert.strictEqual(calls[2].body.methodCalls[1][1].create.s1.identityId, 'id-admin');

    const second = await sendStalwart2FAOtp({ email: 'user2@gmail.com', otpCode: '991122', env, fetchImpl: mockFetch });
    assert.strictEqual(second.ok, true);
    assert.strictEqual(calls.length, 4);
  });

  it('surfaces HTTP and JMAP failures instead of returning success', async () => {
    const failingFetch = async (url) => {
      if (url.endsWith('/jmap/session')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            apiUrl: 'https://mail.easeland.in/jmap/',
            primaryAccounts: { 'urn:ietf:params:jmap:mail': 'acct-1' }
          })
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          methodResponses: [
            ['Mailbox/get', { list: [{ id: 'd1', role: 'drafts' }] }, 'mb'],
            ['Identity/get', { list: [{ id: 'i1', email: 'admin@easeland.in' }] }, 'id'],
            ['Email/set', { notCreated: { m1: { type: 'forbidden', description: 'Relay denied' } } }, 'c1']
          ]
        })
      };
    };

    const res = await sendStalwart2FAOtp({
      email: 'user@gmail.com',
      otpCode: '123456',
      env: { STALWART_PASS: 'secret' },
      fetchImpl: failingFetch
    });

    assert.strictEqual(res.ok, false);
    assert.strictEqual(res.status, 502);
    assert.match(res.error, /Relay denied/);
  });

  it('builds and validates branded password reset and email verification emails', async () => {
    const badUrl = await sendStalwartPasswordReset({
      email: 'user@gmail.com',
      resetLink: 'javascript:alert(1)',
      env: { STALWART_PASS: 'secret' }
    });
    assert.strictEqual(badUrl.ok, false);
    assert.strictEqual(badUrl.status, 400);

    const actionPayload = buildActionLinkEmailPayload({
      accountId: 'b',
      draftsMailboxId: 'd',
      identityId: 'b',
      fromEmail: 'admin@easeland.in',
      fromName: 'EaseLand',
      replyTo: 'support@easeland.in',
      toEmail: 'user@gmail.com',
      subject: 'Reset your EaseLand password',
      eyebrow: 'Account Recovery',
      heading: 'Reset your password',
      intro: 'Reset link below:',
      ctaLabel: 'Reset Password',
      actionUrl: 'https://easeland-fba04.firebaseapp.com/__/auth/action?mode=resetPassword&oobCode=abc',
      securityNote: 'Single use.'
    });

    const msg = actionPayload.methodCalls[0][1].create.m1;
    assert.strictEqual(msg.subject, 'Reset your EaseLand password');
    assert.ok(msg.bodyValues.bText.value.includes('https://easeland-fba04.firebaseapp.com/__/auth/action'));
    assert.ok(msg.bodyValues.bHtml.value.includes('https://easeland.in/easeland_logo.png'));
    assert.ok(msg.bodyValues.bHtml.value.includes('Reset Password'));

    const missingPass = await sendStalwartEmailVerification({
      email: 'user@gmail.com',
      verificationLink: 'https://easeland-fba04.firebaseapp.com/__/auth/action?mode=verifyEmail',
      env: {}
    });
    assert.strictEqual(missingPass.ok, false);
    assert.strictEqual(missingPass.status, 503);
  });
});

