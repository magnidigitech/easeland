/**
 * Pure gating helper controlling when the Free VIP Assistance VisitorLeadModal
 * is permitted to appear. Must remain suppressed whenever a user is authenticated
 * OR actively logging in / registering / completing 2FA or mandatory onboarding.
 */
export function shouldBlockVisitorLeadPopup({
  currentUser = null,
  isAuthFlowActive = false,
  alreadySubmitted = false,
  alreadyDismissed = false
} = {}) {
  const isAuthenticated = Boolean(
    currentUser?.uid ||
    currentUser?.id ||
    (currentUser?.phone && String(currentUser.phone).replace(/\D/g, '').length >= 10)
  );
  return Boolean(isAuthenticated || isAuthFlowActive || alreadySubmitted || alreadyDismissed);
}

