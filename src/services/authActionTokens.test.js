import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildFirstPartyAuthActionUrl,
  consumeAuthActionToken,
  createAuthActionToken,
  generateActionTokenPair,
  hashActionToken,
  validateResetPasswordStrength
} from '../utils/authActionTokens.js';
import { buildActionLinkEmailPayload } from './stalwartMail.js';

test('generateActionTokenPair creates random SHA-256 hashed tokens and buildFirstPartyAuthActionUrl stays on easeland.in', () => {
  const a = generateActionTokenPair();
  const b = generateActionTokenPair();

  assert.equal(a.rawToken.length, 64);
  assert.equal(a.tokenHash, hashActionToken(a.rawToken));
  assert.notEqual(a.rawToken, b.rawToken);
  assert.notEqual(a.tokenHash, b.tokenHash);

  const resetUrl = buildFirstPartyAuthActionUrl({
    appUrl: 'https://easeland.in/',
    mode: 'resetPassword',
    rawToken: a.rawToken,
    email: 'Praveen.GreatHuman@gmail.com'
  });

  const parsed = new URL(resetUrl);
  assert.equal(parsed.origin, 'https://easeland.in');
  assert.equal(parsed.searchParams.get('authAction'), 'resetPassword');
  assert.equal(parsed.searchParams.get('token'), a.rawToken);
  assert.equal(parsed.searchParams.get('email'), 'praveen.greathuman@gmail.com');
  assert.doesNotMatch(resetUrl, /firebaseapp\.com/i);
});

test('validateResetPasswordStrength enforces length, uppercase, lowercase, and numeric complexity', () => {
  assert.equal(validateResetPasswordStrength('short1A').valid, false);
  assert.equal(validateResetPasswordStrength('alllowercase1').valid, false);
  assert.equal(validateResetPasswordStrength('ALLUPPERCASE1').valid, false);
  assert.equal(validateResetPasswordStrength('NoNumbersHere').valid, false);
  assert.equal(validateResetPasswordStrength('EaseLand2026').valid, true);
});

test('createAuthActionToken and consumeAuthActionToken store hashed tokens and consume atomically once', async () => {
  const rows = [];
  const fakePool = {
    async query(sql, params) {
      if (sql.includes('INSERT INTO auth_action_tokens')) {
        rows.push({
          token_hash: params[0],
          uid: params[1],
          email: params[2],
          purpose: params[3],
          used_at: null,
          expired: false
        });
        return { rows: [] };
      }
      if (sql.includes('UPDATE auth_action_tokens')) {
        const [tokenHash, purpose, email] = params;
        const match = rows.find(
          r =>
            r.token_hash === tokenHash &&
            r.purpose === purpose &&
            r.email.toLowerCase() === String(email).toLowerCase() &&
            !r.used_at &&
            !r.expired
        );
        if (!match) return { rows: [] };
        match.used_at = new Date().toISOString();
        return { rows: [{ uid: match.uid, email: match.email, purpose: match.purpose }] };
      }
      throw new Error('Unexpected SQL');
    }
  };

  const { rawToken, tokenHash } = await createAuthActionToken({
    pgPool: fakePool,
    uid: 'user-123',
    email: 'Buyer.Test@gmail.com',
    purpose: 'RESET_PASSWORD',
    ttlMinutes: 30
  });

  assert.notEqual(rows[0].token_hash, rawToken);
  assert.equal(rows[0].token_hash, tokenHash);

  const firstUse = await consumeAuthActionToken({
    pgPool: fakePool,
    rawToken,
    email: 'buyer.test@gmail.com',
    purpose: 'RESET_PASSWORD'
  });
  assert.deepEqual(firstUse, {
    valid: true,
    uid: 'user-123',
    email: 'buyer.test@gmail.com'
  });

  const replayUse = await consumeAuthActionToken({
    pgPool: fakePool,
    rawToken,
    email: 'buyer.test@gmail.com',
    purpose: 'RESET_PASSWORD'
  });
  assert.equal(replayUse.valid, false);
  assert.match(replayUse.error, /expired or has already been used/i);
});

test('buildActionLinkEmailPayload uses deliverability-safe headers and avoids spam HTML patterns', () => {
  const resetUrl = buildFirstPartyAuthActionUrl({
    mode: 'resetPassword',
    rawToken: 'abc123token',
    email: 'user@example.com'
  });

  const payload = buildActionLinkEmailPayload({
    accountId: 'acc1',
    draftsMailboxId: 'draft1',
    identityId: 'id1',
    fromEmail: 'admin@easeland.in',
    fromName: 'EaseLand',
    replyTo: 'support@easeland.in',
    toEmail: 'user@example.com',
    subject: 'Reset your EaseLand password',
    eyebrow: 'Account Security',
    heading: 'Reset Your Password',
    intro: 'We received a request to reset your password.',
    ctaLabel: 'Reset Password',
    actionUrl: resetUrl,
    securityNote: 'This link expires in 30 minutes.'
  });

  const emailCreate = payload.methodCalls[0][1].create.m1;
  assert.match(emailCreate['header:Message-ID'], /^<[0-9a-f-]+@easeland\.in>$/);
  assert.ok(emailCreate['header:X-Entity-Ref-ID']);
  assert.equal(emailCreate['header:Auto-Submitted'], undefined);
  assert.equal(emailCreate['header:X-Auto-Response-Suppress'], undefined);
  for (const key of Object.keys(emailCreate)) {
    assert.equal(/^header:Content-/i.test(key), false, `Forbidden top-level RFC 8621 header: ${key}`);
  }

  const html = emailCreate.bodyValues.bHtml.value;
  assert.match(html, /<title>Reset Your Password — EaseLand<\/title>/);
  assert.doesNotMatch(html, /linear-gradient\(/i);
  assert.doesNotMatch(html, /word-break:\s*break-all/i);
  assert.doesNotMatch(html, /firebaseapp\.com/i);
  assert.ok(html.includes('https://easeland.in/?authAction=resetPassword'));
});

test('server.js removes fragile Firebase generatePasswordResetLink/generateEmailVerificationLink calls and serves first-party confirm routes', () => {
  const serverSrc = fs.readFileSync(path.resolve(process.cwd(), 'server.js'), 'utf8');
  assert.doesNotMatch(serverSrc, /generatePasswordResetLink\s*\(/);
  assert.doesNotMatch(serverSrc, /generateEmailVerificationLink\s*\(/);
  assert.match(serverSrc, /app\.post\('\/api\/auth\/confirm-password-reset'/);
  assert.match(serverSrc, /app\.post\('\/api\/auth\/confirm-email-verification'/);
  assert.match(serverSrc, /CREATE TABLE IF NOT EXISTS auth_action_tokens/);
});

