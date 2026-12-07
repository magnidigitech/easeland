import crypto from 'crypto';
import { validateResetPasswordStrength } from './passwordStrength.js';

export { validateResetPasswordStrength };

export function hashActionToken(rawToken = '') {
  return crypto.createHash('sha256').update(String(rawToken || '')).digest('hex');
}

export function generateActionTokenPair() {
  const rawToken = crypto.randomBytes(32).toString('hex');
  return {
    rawToken,
    tokenHash: hashActionToken(rawToken)
  };
}

export function buildFirstPartyAuthActionUrl({
  appUrl = 'https://easeland.in',
  mode = 'resetPassword',
  rawToken = '',
  email = ''
} = {}) {
  const cleanBase = String(appUrl || 'https://easeland.in').replace(/\/+$/, '');
  const params = new URLSearchParams();
  params.set('authAction', mode);
  params.set('token', rawToken);
  if (email) params.set('email', String(email).trim().toLowerCase());
  return `${cleanBase}/?${params.toString()}`;
}

export async function createAuthActionToken({
  pgPool,
  uid = '',
  email = '',
  purpose = 'RESET_PASSWORD',
  ttlMinutes = 30
}) {
  if (!pgPool || !email) {
    throw new Error('pgPool and email are required to create an action token.');
  }
  const { rawToken, tokenHash } = generateActionTokenPair();
  const cleanEmail = String(email).trim().toLowerCase();
  const safeTtl = Math.max(5, Math.min(1440, Number(ttlMinutes) || 30));
  const P = String.fromCharCode(36);

  await pgPool.query(
    `INSERT INTO auth_action_tokens (token_hash, uid, email, purpose, expires_at, created_at)
     VALUES (${P}1, ${P}2, ${P}3, ${P}4, NOW() + (${P}5 || ' minutes')::interval, NOW());`,
    [tokenHash, String(uid || ''), cleanEmail, purpose, String(safeTtl)]
  );

  return { rawToken, tokenHash };
}

export async function consumeAuthActionToken({
  pgPool,
  rawToken = '',
  email = '',
  purpose = 'RESET_PASSWORD'
}) {
  if (!pgPool || !rawToken || !email) {
    return { valid: false, error: 'Invalid or incomplete verification link.' };
  }
  const tokenHash = hashActionToken(rawToken);
  const cleanEmail = String(email).trim().toLowerCase();
  const P = String.fromCharCode(36);

  const res = await pgPool.query(
    `UPDATE auth_action_tokens
     SET used_at = NOW()
     WHERE token_hash = ${P}1
       AND purpose = ${P}2
       AND LOWER(email) = LOWER(${P}3)
       AND used_at IS NULL
       AND expires_at > NOW()
     RETURNING uid, email, purpose;`,
    [tokenHash, purpose, cleanEmail]
  );

  if (!res?.rows?.length) {
    return { valid: false, error: 'This link has expired or has already been used. Please request a new one.' };
  }

  return {
    valid: true,
    uid: res.rows[0].uid || '',
    email: res.rows[0].email || cleanEmail
  };
}
