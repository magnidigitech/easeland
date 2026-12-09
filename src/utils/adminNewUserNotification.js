/**
 * Pure helper utilities for formatting newly created EaseLand member profiles
 * and deciding when Admin should receive a "New Account Created" email alert
 * without duplicate dispatches or missing signup details.
 */

export function inferUserAuthProvider(user = {}) {
  const explicit = String(
    user.authProvider ||
    user.provider ||
    user.signUpMethod ||
    ''
  ).trim();
  if (explicit) return explicit;

  const uid = String(user.uid || user.id || '').trim();
  if (uid.startsWith('phone_')) return 'Mobile OTP';

  const providerId = String(
    user.providerId ||
    (Array.isArray(user.providerData) && user.providerData[0]?.providerId) ||
    ''
  ).toLowerCase();

  if (providerId.includes('google')) return 'Google OAuth';
  if (providerId.includes('phone')) return 'Mobile OTP';
  if (user.emailVerified === true && !String(user.phone || user.phoneNumber || '').trim()) {
    return 'Google OAuth / Verified Email';
  }
  return 'Email & Password';
}

export function formatAccountCreatedTimestamp(rawTimestamp) {
  const dateObj = rawTimestamp ? new Date(rawTimestamp) : new Date();
  const validDate = Number.isNaN(dateObj.getTime()) ? new Date() : dateObj;
  try {
    const formatted = validDate.toLocaleString('en-IN', {
      timeZone: 'Asia/Kolkata',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true
    });
    return `${formatted} IST`;
  } catch {
    return validDate.toISOString();
  }
}

export function formatUserAccountSummary(user = {}) {
  const uid = String(user.uid || user.id || '').trim() || 'Unavailable';
  const rawName = String(user.displayName || user.name || '').trim();
  const displayName = rawName || 'EaseLand User';
  const email = String(user.email || '').trim().toLowerCase();
  const phone = String(user.phone || user.phoneNumber || user.mobile || '').trim();
  const city = String(user.city || user.location || '').trim();
  const role = String(user.role || 'USER').trim().toUpperCase();
  const userType = String(user.userType || '').trim().toUpperCase();
  const accountStatus = String(user.accountStatus || user.status || 'ACTIVE').trim().toUpperCase();
  const emailVerified = Boolean(user.emailVerified);
  const authProvider = inferUserAuthProvider(user);
  const createdAtRaw = user.createdAt || user.created_at || user.updatedAt || '';
  const createdAtLabel = formatAccountCreatedTimestamp(createdAtRaw);

  const roleSummaryParts = [role];
  if (userType && userType !== role) roleSummaryParts.push(userType);

  return {
    uid,
    displayName,
    hasCustomName: Boolean(rawName && rawName !== 'EaseLand User'),
    email,
    phone,
    city,
    role,
    userType,
    roleLabel: roleSummaryParts.join(' • '),
    accountStatus,
    emailVerified,
    emailVerifiedLabel: email
      ? (emailVerified ? 'Verified' : 'Pending Verification')
      : 'Not Provided',
    authProvider,
    profileCompleted: user.profileCompleted,
    createdAtRaw,
    createdAtLabel
  };
}

/**
 * Mobile OTP and Google OAuth registrations create an initial account stub with
 * `profileCompleted: false` right before the user fills MandatoryProfileModal
 * (Mobile Number, Email, Location). Deferring briefly on those incomplete stubs
 * allows Admin alert & Onboarding Welcome mail to carry complete user details.
 */
export function shouldDeferNewUserAdminAlert(user = {}) {
  if (!user || typeof user !== 'object') return false;
  if (user.registrationPending === true) return true;

  const summary = formatUserAccountSummary(user);
  const isAdminRole = summary.role === 'ADMIN';
  const isIncompleteMobileStub =
    !isAdminRole &&
    user.profileCompleted === false &&
    !summary.email &&
    !summary.hasCustomName;

  const isIncompleteGoogleStub =
    !isAdminRole &&
    user.profileCompleted !== true &&
    summary.authProvider.toLowerCase().includes('google') &&
    (!summary.phone || !summary.city);

  return isIncompleteMobileStub || isIncompleteGoogleStub;
}

/**
 * Evaluates whether the current user save should trigger an Admin "New Account Created" email
 * immediately (`SEND_NOW`), mark pending (`DEFER`), or skip (`NONE`).
 */
export function evaluateAdminNewUserNotification({
  isNewUser = false,
  incomingUser = {},
  existingRawData = {}
}) {
  if (existingRawData && existingRawData.adminNewUserNotifiedAt) {
    return 'NONE';
  }

  if (isNewUser || incomingUser?.isNewRegistration === true) {
    return shouldDeferNewUserAdminAlert(incomingUser) ? 'DEFER' : 'SEND_NOW';
  }

  if (
    existingRawData &&
    existingRawData.adminNewUserNotificationPending &&
    !shouldDeferNewUserAdminAlert(incomingUser)
  ) {
    return 'SEND_NOW';
  }

  return 'NONE';
}

function hydrateUserFromPgRow(row, fallbackUser = {}) {
  if (!row) return { ...fallbackUser };
  const raw = row.raw_data || {};
  return {
    ...raw,
    ...fallbackUser,
    uid: row.uid || fallbackUser.uid,
    id: row.uid || fallbackUser.id || fallbackUser.uid,
    email: row.email ?? fallbackUser.email ?? raw.email ?? '',
    displayName: row.display_name || fallbackUser.displayName || raw.displayName || raw.name || 'EaseLand User',
    name: row.display_name || fallbackUser.name || raw.name || raw.displayName || 'EaseLand User',
    phone: row.phone || fallbackUser.phone || raw.phone || raw.phoneNumber || '',
    phoneNumber: row.phone || fallbackUser.phoneNumber || raw.phoneNumber || raw.phone || '',
    city: row.city || fallbackUser.city || raw.city || raw.location || '',
    location: row.location || row.city || fallbackUser.location || raw.location || '',
    role: row.role || fallbackUser.role || raw.role || 'USER',
    accountStatus: row.account_status || fallbackUser.accountStatus || raw.accountStatus || 'ACTIVE',
    emailVerified: typeof row.email_verified === 'boolean' ? row.email_verified : Boolean(fallbackUser.emailVerified),
    createdAt: row.created_at || fallbackUser.createdAt || raw.createdAt
  };
}

export async function claimAndSendAdminNewUserNotification({
  pgPool,
  localUsersMap = null,
  saveLocalUser = null,
  uid,
  fallbackUser = {},
  sendNotificationFn,
  nowIso = new Date().toISOString()
}) {
  if (!pgPool || !uid || typeof sendNotificationFn !== 'function') {
    return { triggered: false, ok: false, reason: 'missing_dependencies' };
  }

  const p1 = String.fromCharCode(36) + '1';
  const p2 = String.fromCharCode(36) + '2';

  let claimedRow = null;
  try {
    const claimRes = await pgPool.query(
      "UPDATE users " +
      "SET raw_data = (COALESCE(raw_data, '{}'::jsonb) - 'adminNewUserNotificationPending') || jsonb_build_object('adminNewUserNotifiedAt', " + p2 + "::text), " +
      "    updated_at = NOW() " +
      "WHERE uid = " + p1 + " " +
      "  AND COALESCE(raw_data->>'adminNewUserNotifiedAt', '') = '' " +
      "RETURNING uid, email, display_name, phone, city, location, role, account_status, email_verified, raw_data, created_at;",
      [uid, nowIso]
    );
    claimedRow = claimRes?.rows?.[0] || null;
  } catch (err) {
    return { triggered: false, ok: false, error: err?.message || 'Claim query failed' };
  }

  if (!claimedRow) {
    return { triggered: false, ok: true, reason: 'already_notified' };
  }

  const hydratedUser = hydrateUserFromPgRow(claimedRow, fallbackUser);
  if (localUsersMap && typeof saveLocalUser === 'function') {
    try {
      saveLocalUser({
        ...hydratedUser,
        adminNewUserNotifiedAt: nowIso
      });
    } catch { /* ignore local cache sync errors */ }
  }

  const mailRes = await sendNotificationFn({ user: hydratedUser });
  return {
    triggered: true,
    ok: Boolean(mailRes?.ok),
    error: mailRes?.ok ? null : (mailRes?.error || 'Dispatch failed')
  };
}

/**
 * Coordinates immediate or deferred Admin "New Account Created" email dispatch after `/api/users`
 * commits to PostgreSQL, guaranteeing at-most-once delivery per account creation lifecycle.
 */
export async function processAdminNewUserNotification({
  pgPool,
  localUsersMap = null,
  saveLocalUser = null,
  uid,
  isNewUser = false,
  existingRawData = {},
  mergedUser = {},
  sendNotificationFn,
  deferFallbackMs = 45000
}) {
  const decision = evaluateAdminNewUserNotification({
    isNewUser,
    incomingUser: mergedUser,
    existingRawData
  });

  if (decision === 'NONE') {
    return { triggered: false, decision, ok: true };
  }

  if (decision === 'DEFER') {
    try {
      const p1 = String.fromCharCode(36) + '1';
      await pgPool.query(
        "UPDATE users " +
        "SET raw_data = COALESCE(raw_data, '{}'::jsonb) || jsonb_build_object('adminNewUserNotificationPending', true) " +
        "WHERE uid = " + p1 + " " +
        "  AND COALESCE(raw_data->>'adminNewUserNotifiedAt', '') = '';",
        [uid]
      );
      if (typeof saveLocalUser === 'function') {
        saveLocalUser({ ...mergedUser, adminNewUserNotificationPending: true });
      }
    } catch { /* non-fatal */ }

    if (deferFallbackMs > 0) {
      const timer = setTimeout(() => {
        claimAndSendAdminNewUserNotification({
          pgPool,
          localUsersMap,
          saveLocalUser,
          uid,
          fallbackUser: mergedUser,
          sendNotificationFn
        }).catch(() => {});
      }, deferFallbackMs);
      if (typeof timer?.unref === 'function') {
        timer.unref();
      }
    }

    return { triggered: false, deferred: true, decision, ok: true };
  }

  const sendResult = await claimAndSendAdminNewUserNotification({
    pgPool,
    localUsersMap,
    saveLocalUser,
    uid,
    fallbackUser: mergedUser,
    sendNotificationFn
  });

  return {
    ...sendResult,
    decision
  };
}

/**
 * Detects whether an Admin governance update on `/api/users` warrants notifying the affected user.
 * Covers SUSPENDED, UNSUSPENDED, and ROLE_UPDATED when initiated by an Admin.
 */
export function detectAdminUserActionMailEvent({
  previousUser = {},
  nextUser = {},
  incomingPayload = {}
} = {}) {
  const isAdminAction = Boolean(
    incomingPayload?.isAdminAction === true ||
    incomingPayload?.isAdmin === true
  );
  if (!isAdminAction) return null;

  const prevStatus = String(previousUser.accountStatus || previousUser.status || 'ACTIVE').trim().toUpperCase();
  const nextStatus = String(nextUser.accountStatus || nextUser.status || 'ACTIVE').trim().toUpperCase();
  const prevRole = String(previousUser.role || '').trim().toUpperCase();
  const nextRole = String(nextUser.role || '').trim().toUpperCase();

  const email = String(nextUser.email || previousUser.email || '').trim().toLowerCase();
  if (!email) return null;

  if (nextStatus === 'SUSPENDED' && (prevStatus !== 'SUSPENDED' || incomingPayload.suspension)) {
    const susp = nextUser.suspension || incomingPayload.suspension || {};
    const days = Number(susp.days) || 0;
    const totalHours = Number(susp.totalHours) || 0;
    const durationLabel = days > 0
      ? `${days} day${days === 1 ? '' : 's'}${Number(susp.hours) > 0 ? ` ${susp.hours} hr(s)` : ''}`
      : (totalHours > 0 ? `${totalHours} hour(s)` : 'Temporary');
    return {
      eventType: 'USER_SUSPENDED',
      actionType: 'SUSPENDED',
      email,
      userName: String(nextUser.displayName || nextUser.name || previousUser.displayName || '').trim(),
      metadata: {
        reason: String(susp.reason || incomingPayload.reason || 'Policy or compliance review').trim(),
        durationLabel,
        suspendedUntilLabel: susp.suspendedUntil ? formatAccountCreatedTimestamp(susp.suspendedUntil) : 'Until further review',
        actionedAtLabel: formatAccountCreatedTimestamp(new Date().toISOString())
      }
    };
  }

  if (prevStatus === 'SUSPENDED' && nextStatus === 'ACTIVE') {
    return {
      eventType: 'USER_UNSUSPENDED',
      actionType: 'UNSUSPENDED',
      email,
      userName: String(nextUser.displayName || nextUser.name || previousUser.displayName || '').trim(),
      metadata: {
        reason: 'Your suspension has been lifted by an EaseLand administrator.',
        actionedAtLabel: formatAccountCreatedTimestamp(new Date().toISOString())
      }
    };
  }

  if (incomingPayload.role && prevRole && nextRole && prevRole !== nextRole) {
    return {
      eventType: 'USER_ROLE_UPDATED',
      actionType: 'ROLE_UPDATED',
      email,
      userName: String(nextUser.displayName || nextUser.name || previousUser.displayName || '').trim(),
      metadata: {
        previousRole: prevRole,
        nextRole,
        actionedAtLabel: formatAccountCreatedTimestamp(new Date().toISOString())
      }
    };
  }

  return null;
}

/**
 * Atomically claims `welcomeMailSentAt` and sends the user's onboarding welcome email
 * once onboarding details are available (at-most-once per user account).
 */
export async function claimAndSendUserWelcomeEmail({
  pgPool,
  uid,
  mergedUser = {},
  sendWelcomeFn,
  nowIso = new Date().toISOString()
}) {
  if (!pgPool || !uid || typeof sendWelcomeFn !== 'function') {
    return { triggered: false, ok: false, reason: 'missing_dependencies' };
  }

  if (shouldDeferNewUserAdminAlert(mergedUser)) {
    return { triggered: false, deferred: true, ok: true };
  }

  const candidateEmail = String(mergedUser.email || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(candidateEmail)) {
    return { triggered: false, ok: false, reason: 'no_valid_email' };
  }

  const p1 = String.fromCharCode(36) + '1';
  const p2 = String.fromCharCode(36) + '2';

  let claimedRow = null;
  try {
    const claimRes = await pgPool.query(
      "UPDATE users " +
      "SET raw_data = COALESCE(raw_data, '{}'::jsonb) || jsonb_build_object('welcomeMailSentAt', " + p2 + "::text), " +
      "    updated_at = NOW() " +
      "WHERE uid = " + p1 + " " +
      "  AND COALESCE(raw_data->>'welcomeMailSentAt', '') = '' " +
      "RETURNING uid, email, display_name, phone, city, location, role, account_status, email_verified, raw_data, created_at;",
      [uid, nowIso]
    );
    claimedRow = claimRes?.rows?.[0] || null;
  } catch (err) {
    return { triggered: false, ok: false, error: err?.message || 'Welcome claim query failed' };
  }

  if (!claimedRow) {
    return { triggered: false, ok: true, reason: 'already_welcomed' };
  }

  const hydratedUser = hydrateUserFromPgRow(claimedRow, mergedUser);
  const mailRes = await sendWelcomeFn({ user: hydratedUser });
  return {
    triggered: true,
    ok: Boolean(mailRes?.ok),
    error: mailRes?.ok ? null : (mailRes?.error || 'Welcome mail failed')
  };
}

/**
 * Computes human-readable field changes between previous and updated member profiles.
 */
export function computeUserProfileDiff(previousUser = {}, nextUser = {}) {
  const prevEmail = String(previousUser.email || '').trim().toLowerCase();
  const nextEmail = String(nextUser.email || '').trim().toLowerCase();
  const prevVerifiedLabel = prevEmail
    ? (previousUser.emailVerified ? 'Verified' : 'Pending Verification')
    : 'Not Provided';
  const nextVerifiedLabel = nextEmail
    ? (nextUser.emailVerified ? 'Verified' : 'Pending Verification')
    : 'Not Provided';

  const prevNorm = {
    name: String(previousUser.displayName || previousUser.name || '').trim(),
    email: prevEmail,
    phone: String(previousUser.phone || previousUser.phoneNumber || '').trim(),
    location: String(previousUser.city || previousUser.location || '').trim(),
    userType: String(previousUser.userType || '').trim().toUpperCase(),
    emailVerifiedLabel: prevVerifiedLabel
  };
  const nextNorm = {
    name: String(nextUser.displayName || nextUser.name || '').trim(),
    email: nextEmail,
    phone: String(nextUser.phone || nextUser.phoneNumber || '').trim(),
    location: String(nextUser.city || nextUser.location || '').trim(),
    userType: String(nextUser.userType || '').trim().toUpperCase(),
    emailVerifiedLabel: nextVerifiedLabel
  };

  const fields = [
    { key: 'name', label: 'Full Name' },
    { key: 'email', label: 'Email Address' },
    { key: 'phone', label: 'Mobile Number' },
    { key: 'location', label: 'City / Location' },
    { key: 'userType', label: 'Primary Goal' },
    { key: 'emailVerifiedLabel', label: 'Email Verification' }
  ];

  const changes = [];
  for (const field of fields) {
    const before = prevNorm[field.key];
    const after = nextNorm[field.key];
    if (before !== after && (before || after)) {
      changes.push({
        label: field.label,
        previousValue: before || 'Not set',
        updatedValue: after || 'Not set'
      });
    }
  }
  return changes;
}

/**
 * Evaluates whether a profile save initiated by a member should notify Admin with updated details.
 * Triggers every time a member submits profile updates (except during Admin actions or when a fresh
 * registration alert already fired in the same request).
 */
export function detectUserProfileUpdatedEvent({
  previousUser = {},
  nextUser = {},
  incomingPayload = {},
  isNewUser = false,
  newUserAdminMailTriggered = false
} = {}) {
  if (incomingPayload?.isProfileUpdate !== true) return null;
  if (incomingPayload?.isAdminAction === true || incomingPayload?.isAdmin === true) return null;
  if (isNewUser || newUserAdminMailTriggered) return null;

  const summary = formatUserAccountSummary(nextUser);
  const changedFields = computeUserProfileDiff(previousUser, nextUser);

  return {
    eventType: 'USER_PROFILE_UPDATED',
    user: {
      ...nextUser,
      updatedAtLabel: formatAccountCreatedTimestamp(new Date().toISOString())
    },
    summary,
    changedFields
  };
}


