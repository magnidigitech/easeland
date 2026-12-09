import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  resolveTwoFactorConfig,
  resolveAuthenticatorSetupState,
  getPendingTotpStorageKey,
  buildPendingTwoFactorSession,
  extractSixDigitOtp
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

test('Hooks Rules: no React hooks appear after early return null in ProfileSettingsModal or TwoFactorModal', () => {
  for (const file of ['components/ProfileSettingsModal.jsx', 'components/TwoFactorModal.jsx']) {
    const src = readSrc(file);
    const guardIdx = src.indexOf('if (!isOpen) return null;');
    assert.ok(guardIdx !== -1, `${file} must have early isOpen guard`);
    const afterGuard = src.slice(guardIdx);
    const hookMatch = afterGuard.match(/\b(?:React\.)?use(?:State|Effect|LayoutEffect|Memo|Callback|Ref|Context|Reducer)\s*\(/);
    assert.equal(hookMatch, null, `${file} must not call hook after early return: ${hookMatch?.[0]}`);
  }
});

test('extractSixDigitOtp and UI paste/autofill wiring handle spaced and prefixed codes', () => {
  assert.equal(extractSixDigitOtp('873791'), '873791');
  assert.equal(extractSixDigitOtp('8 7 3 7 9 1'), '873791');
  assert.equal(extractSixDigitOtp('Your EaseLand verification code: 873791'), '873791');
  assert.equal(extractSixDigitOtp('abc 123'), '');

  const modal = readSrc('components/TwoFactorModal.jsx');
  const settings = readSrc('components/ProfileSettingsModal.jsx');
  assert.match(modal, /readOtpFromClipboard/);
  assert.match(modal, /one-time-code/);
  assert.match(settings, /readOtpFromClipboard/);
  assert.match(settings, /one-time-code/);
});

test('resolveTwoFactorConfig: ignores savedTotpSecret when disabled or using EMAIL 2FA', () => {
  const disabled = resolveTwoFactorConfig({
    security: {
      enable2FA: false,
      savedTotpSecret: 'JBSWY3DPEHPK3PXP',
    },
  });
  assert.equal(disabled.enabled, false);
  assert.equal(disabled.totpSecret, null);

  const emailWithSavedTotp = resolveTwoFactorConfig({
    security: {
      enable2FA: true,
      twoFactorExplicitlyEnabled: true,
      twoFactorType: 'EMAIL',
      totpSecret: null,
      savedTotpSecret: 'JBSWY3DPEHPK3PXP',
    },
  });
  assert.equal(emailWithSavedTotp.enabled, true);
  assert.equal(emailWithSavedTotp.twoFactorType, 'EMAIL');
  assert.equal(emailWithSavedTotp.totpSecret, null);
});

test('ProfileSettingsModal: preserves savedTotpSecret and offers reuse, reveal, or explicit rotation', () => {
  const settings = readSrc('components/ProfileSettingsModal.jsx');
  assert.match(settings, /savedTotpSecret/);
  assert.match(settings, /isReusingSavedSecret/);
  assert.match(settings, /showSavedQrInReuse/);
  assert.match(settings, /Show Saved QR \/ Key/);
  assert.match(settings, /handleRotateTotpSecret/);
  assert.match(settings, /Existing Authenticator Entry Ready/);
  assert.match(settings, /verifyTotpCode\(setupSecret,\s*setupVerificationCode\.trim\(\),\s*2\)/);
});

test('AuthContext & server.js: merge security preferences so partial updates preserve savedTotpSecret', () => {
  const auth = readSrc('context/AuthContext.jsx');
  const server = readSrc('../server.js');
  assert.match(auth, /const mergedPreferences\s*=\s*\{/);
  assert.match(auth, /updateCommunicationPreferences\(effectiveUid,\s*mergedPreferences\)/);
  assert.match(server, /const mergedSecurity\s*=\s*\{\s*\.\.\.existingPgSecurity,\s*\.\.\.preferences\s*\}/);
  assert.match(server, /const explicitNoNotify\s*=\s*notifySetup === false/);
  assert.match(server, /lookupByEmailSql/);
  assert.match(server, /matchedPgUid/);
});

test('resolveAuthenticatorSetupState handles fresh, pending (unverified scan), reuse, and active scenarios flexibly', () => {
  assert.equal(getPendingTotpStorageKey('User@EaseLand.in '), 'easeland_pending_totp_user@easeland.in');

  // 1. Brand new setup with no saved or pending secret
  const fresh = resolveAuthenticatorSetupState({ security: { enable2FA: false } }, '');
  assert.equal(fresh.mode, 'fresh');
  assert.equal(fresh.secret, '');

  // 2. Scanned QR previously on another session or same browser, cancelled before verifying
  const pendingFromProfile = resolveAuthenticatorSetupState({
    security: {
      enable2FA: false,
      pendingTotpSecret: 'PENDINGKEY123456'
    }
  });
  assert.equal(pendingFromProfile.mode, 'pending');
  assert.equal(pendingFromProfile.secret, 'PENDINGKEY123456');
  assert.equal(pendingFromProfile.canRevertToSaved, false);

  const pendingFromLocal = resolveAuthenticatorSetupState({ security: { enable2FA: false } }, 'LOCALPENDING1234');
  assert.equal(pendingFromLocal.mode, 'pending');
  assert.equal(pendingFromLocal.secret, 'LOCALPENDING1234');

  // 3. Previously verified & later turned off -> reuses savedTotpSecret cleanly
  const reuse = resolveAuthenticatorSetupState({
    security: {
      enable2FA: false,
      totpSecret: null,
      savedTotpSecret: 'SAVEDKEY12345678'
    }
  });
  assert.equal(reuse.mode, 'reuse');
  assert.equal(reuse.secret, 'SAVEDKEY12345678');
  assert.equal(reuse.hasReusableSaved, true);

  // 4. Clicked "Generate New QR / Key" after disabling -> keeps new pending QR + allows reverting to saved entry
  const pendingWithSavedBackup = resolveAuthenticatorSetupState({
    security: {
      enable2FA: false,
      savedTotpSecret: 'SAVEDKEY12345678',
      pendingTotpSecret: 'NEWPENDING123456'
    }
  });
  assert.equal(pendingWithSavedBackup.mode, 'pending');
  assert.equal(pendingWithSavedBackup.secret, 'NEWPENDING123456');
  assert.equal(pendingWithSavedBackup.canRevertToSaved, true);

  // 5. Active Authenticator App ignores pending local state and exposes active secret
  const active = resolveAuthenticatorSetupState({
    security: {
      enable2FA: true,
      twoFactorExplicitlyEnabled: true,
      twoFactorType: 'AUTHENTICATOR_APP',
      totpSecret: 'ACTIVEKEY1234567'
    }
  }, 'STALELOCALPEND');
  assert.equal(active.mode, 'active');
  assert.equal(active.secret, 'ACTIVEKEY1234567');

  // 6. Modal wires pending persistence + revert helper
  const settings = readSrc('components/ProfileSettingsModal.jsx');
  assert.match(settings, /resolveAuthenticatorSetupState/);
  assert.match(settings, /persistPendingTotpSecret/);
  assert.match(settings, /pendingTotpSecret:\s*null/);
  assert.match(settings, /handleUseSavedTotpSecret/);
});


