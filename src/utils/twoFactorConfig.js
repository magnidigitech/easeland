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

