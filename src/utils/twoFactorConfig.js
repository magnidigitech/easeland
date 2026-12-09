/**
 * Shared 2FA configuration resolution helpers.
 * Keeps method detection (EMAIL vs AUTHENTICATOR_APP) consistent across
 * AuthContext, ProfileSettingsModal, TwoFactorModal, and App.
 */

export function resolveTwoFactorConfig(profile) {
  const sec = profile?.security || {};
  const prefs = profile?.communicationPreferences || {};

  const enable2FA = sec.enable2FA ?? prefs.enable2FA ?? false;
  const explicitlyEnabled = sec.twoFactorExplicitlyEnabled ?? prefs.twoFactorExplicitlyEnabled ?? false;
  const enabled = Boolean(enable2FA === true && explicitlyEnabled === true);

  const rawType = sec.twoFactorType ?? prefs.twoFactorType ?? null;
  const rawSecret = sec.totpSecret ?? prefs.totpSecret ?? null;

  if (!enabled) {
    return {
      enabled: false,
      twoFactorType: rawType,
      totpSecret: rawSecret || null
    };
  }

  if (rawType === 'EMAIL' || (!rawSecret && rawType !== 'AUTHENTICATOR_APP')) {
    return {
      enabled: true,
      twoFactorType: 'EMAIL',
      totpSecret: null
    };
  }

  return {
    enabled: true,
    twoFactorType: 'AUTHENTICATOR_APP',
    totpSecret: rawSecret || null
  };
}

export function buildPendingTwoFactorSession({ user, profile, email, phone } = {}) {
  const config = resolveTwoFactorConfig(profile);
  return {
    user,
    profile,
    email: email || user?.email || profile?.email || '',
    phone: phone || user?.phoneNumber || user?.phone || profile?.phone || '',
    totpSecret: config.totpSecret,
    twoFactorType: config.twoFactorType || 'AUTHENTICATOR_APP'
  };
}

export function extractSixDigitOtp(raw) {
  const compact = String(raw || '').replace(/\s+/g, '');
  const match = compact.match(/\d{6}/);
  return match ? match[0] : '';
}

export function getPendingTotpStorageKey(uidOrEmail) {
  const cleanId = String(uidOrEmail || '').trim().toLowerCase();
  return cleanId ? `easeland_pending_totp_${cleanId}` : '';
}

export function readPendingTotpSecret(uidOrEmail) {
  if (typeof window === 'undefined' || !window.localStorage) return '';
  try {
    const key = getPendingTotpStorageKey(uidOrEmail);
    if (!key) return '';
    return String(window.localStorage.getItem(key) || '').trim();
  } catch (e) {
    return '';
  }
}

export function writePendingTotpSecret(uidOrEmail, secret) {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    const key = getPendingTotpStorageKey(uidOrEmail);
    if (!key) return;
    const cleanSecret = String(secret || '').trim();
    if (cleanSecret) {
      window.localStorage.setItem(key, cleanSecret);
    } else {
      window.localStorage.removeItem(key);
    }
  } catch (e) {}
}

export function resolveAuthenticatorSetupState(profile, localPendingSecret = '') {
  const twoFactorConfig = resolveTwoFactorConfig(profile);
  const isTotpActive = Boolean(
    twoFactorConfig.enabled &&
    twoFactorConfig.twoFactorType === 'AUTHENTICATOR_APP' &&
    twoFactorConfig.totpSecret
  );
  const currentTotpSecret = twoFactorConfig.totpSecret || '';
  const savedTotpSecret =
    currentTotpSecret ||
    profile?.security?.savedTotpSecret ||
    profile?.communicationPreferences?.savedTotpSecret ||
    '';
  const pendingTotpSecret =
    profile?.security?.pendingTotpSecret ||
    profile?.communicationPreferences?.pendingTotpSecret ||
    localPendingSecret ||
    '';

  if (isTotpActive) {
    return {
      mode: 'active',
      secret: currentTotpSecret,
      savedTotpSecret,
      pendingTotpSecret: '',
      hasReusableSaved: Boolean(savedTotpSecret),
      canRevertToSaved: false
    };
  }

  if (pendingTotpSecret) {
    return {
      mode: 'pending',
      secret: pendingTotpSecret,
      savedTotpSecret,
      pendingTotpSecret,
      hasReusableSaved: false,
      canRevertToSaved: Boolean(savedTotpSecret && savedTotpSecret !== pendingTotpSecret)
    };
  }

  if (savedTotpSecret) {
    return {
      mode: 'reuse',
      secret: savedTotpSecret,
      savedTotpSecret,
      pendingTotpSecret: '',
      hasReusableSaved: true,
      canRevertToSaved: false
    };
  }

  return {
    mode: 'fresh',
    secret: '',
    savedTotpSecret: '',
    pendingTotpSecret: '',
    hasReusableSaved: false,
    canRevertToSaved: false
  };
}

export async function readOtpFromClipboard() {
  if (typeof navigator === 'undefined' || !navigator.clipboard || typeof navigator.clipboard.readText !== 'function') {
    return {
      success: false,
      error: 'Clipboard access unavailable in this browser. Click the input box and press Ctrl+V (or Cmd+V).'
    };
  }
  try {
    const text = await navigator.clipboard.readText();
    const code = extractSixDigitOtp(text);
    if (!code) {
      return {
        success: false,
        error: 'No 6-digit verification code found in clipboard.'
      };
    }
    return { success: true, code };
  } catch (err) {
    return {
      success: false,
      error: 'Clipboard permission denied. Click the input box and press Ctrl+V (or Cmd+V).'
    };
  }
}

