import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  resolveTwoFactorConfig,
  buildPendingTwoFactorSession
} from '../utils/twoFactorConfig.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function readSrc(relativePath) {
  return fs.readFileSync(path.resolve(__dirname, '..', relativePath), 'utf8');
}

test('resolveTwoFactorConfig: disabled when unconfigured or not explicitly enabled', () => {
  assert.deepEqual(resolveTwoFactorConfig(null), {
    enabled: false,
    twoFactorType: null,
    totpSecret: null
  });

  assert.deepEqual(
    resolveTwoFactorConfig({ security: { enable2FA: true, twoFactorExplicitlyEnabled: false } }),
    { enabled: false, twoFactorType: null, totpSecret: null }
  );
});

test('resolveTwoFactorConfig: EMAIL 2FA clears any stale totpSecret', () => {
  const res = resolveTwoFactorConfig({
    security: {
      enable2FA: true,
      twoFactorExplicitlyEnabled: true,
      twoFactorType: 'EMAIL',
      totpSecret: 'STALESECRET12345'
    }
  });

  assert.deepEqual(res, {
    enabled: true,
    twoFactorType: 'EMAIL',
    totpSecret: null
  });
});

test('resolveTwoFactorConfig: AUTHENTICATOR_APP preserves totpSecret', () => {
  const res = resolveTwoFactorConfig({
    security: {
      enable2FA: true,
      twoFactorExplicitlyEnabled: true,
      twoFactorType: 'AUTHENTICATOR_APP',
      totpSecret: 'JBSWY3DPEHPK3PXP'
    }
  });

  assert.deepEqual(res, {
    enabled: true,
    twoFactorType: 'AUTHENTICATOR_APP',
    totpSecret: 'JBSWY3DPEHPK3PXP'
  });
});

test('buildPendingTwoFactorSession: preserves EMAIL type without forcing TOTP', () => {
  const session = buildPendingTwoFactorSession({
    user: { uid: 'u1', email: 'user@easeland.in' },
    profile: {
      security: {
        enable2FA: true,
        twoFactorExplicitlyEnabled: true,
        twoFactorType: 'EMAIL',
        totpSecret: 'OLDSECRET'
      }
    }
  });

  assert.equal(session.twoFactorType, 'EMAIL');
  assert.equal(session.totpSecret, null);
  assert.equal(session.email, 'user@easeland.in');
});

test('TwoFactorModal: enforces EMAIL mode override, handles dispatch failures loudly, and keeps verify button', () => {
  const modal = readSrc('components/TwoFactorModal.jsx');
  assert.match(modal, /twoFactorType !== 'EMAIL' && Boolean\(totpSecret \|\| twoFactorType === 'AUTHENTICATOR_APP'\)/);
  assert.match(modal, /verify2FAOtp\(identifier, fullCode, isTotp \? totpSecret : null\)/);
  assert.match(modal, /setEmailDispatchStatus\('failed'\)/);
});

test('ProfileSettingsModal: supports verifying and enabling Email OTP 2FA', () => {
  const settings = readSrc('components/ProfileSettingsModal.jsx');
  assert.match(settings, /Email OTP \(Two-Step Verification\)/);
  assert.match(settings, /twoFactorType: 'EMAIL'/);
  assert.match(settings, /send2FAEmailOtp/);
  assert.match(settings, /verify2FAOtp/);
});

test('AuthContext & App: wire resolveTwoFactorConfig and EMAIL guard cleanly', () => {
  const auth = readSrc('context/AuthContext.jsx');
  const app = readSrc('App.jsx');
  assert.match(auth, /buildPendingTwoFactorSession/);
  assert.match(app, /pending2FASession\?\.twoFactorType === 'EMAIL' \? null/);
});

