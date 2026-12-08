/**
 * Pure property verification workflow email transition helpers.
 * Shared by the Express backend and unit test suites.
 */

const ADMIN_DECISION_STATUSES = ['LIVE', 'APPROVED', 'CHANGES_REQUIRED', 'CHANGES_REQUESTED', 'REJECTED'];

/**
 * Returns true when payload carries an explicit owner action signal.
 * Owner submission/draft flags must always override stale admin attribution keys
 * persisted in legacy property records.
 */
export function isExplicitOwnerPropertySubmission(p = {}) {
  if (!p || typeof p !== 'object') return false;
  return Boolean(
    p.isOwnerSubmission === true ||
    p.isOwnerDraftEdit === true ||
    p.isExplicitVerificationSubmit === true
  );
}

/**
 * Single authoritative classifier deciding whether a property upsert payload
 * originates from an Admin auditor or an Owner submission/draft edit.
 */
export function resolveIsAdminPropertyAction(p = {}) {
  if (!p || typeof p !== 'object') return false;
  if (isExplicitOwnerPropertySubmission(p)) return false;

  const incomingStatusUpper = upper(p.status || p.listing_status || p.listingStatus);
  const isExplicitDeleteByAdmin = Boolean(
    p.deletedByAdmin === true ||
    incomingStatusUpper === 'DELETED_BY_ADMIN'
  );

  return Boolean(
    p.isAdminAction === true ||
    p.isAdminApproval === true ||
    p.adminVerified === true ||
    (p.isAdmin === true && (
      ADMIN_DECISION_STATUSES.includes(incomingStatusUpper) ||
      isExplicitDeleteByAdmin
    )) ||
    (p.verifiedBy && incomingStatusUpper !== 'PENDING_VERIFICATION')
  );
}

function upper(val) {
  return String(val || '').trim().toUpperCase();
}

function normalizeEmailCandidate(email) {
  const clean = String(email || '').trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean) ? clean : '';
}

/**
 * Extracts the best available owner email address from a property record.
 */
export function extractOwnerEmailCandidates(propertyObj) {
  if (!propertyObj || typeof propertyObj !== 'object') return '';
  const candidates = [
    propertyObj.ownerPrivateEmail,
    propertyObj.ownerEmail,
    propertyObj.owner?.email,
    propertyObj.ownerPublicEmail,
    propertyObj.email,
    propertyObj.userEmail
  ];
  for (const candidate of candidates) {
    const valid = normalizeEmailCandidate(candidate);
    if (valid) return valid;
  }
  return '';
}

/**
 * Normalizes property details for transactional admin & owner notification emails.
 */
export function formatPropertyEmailSummary(propertyObj = {}) {
  const p = propertyObj || {};
  const loc = p.location && typeof p.location === 'object' ? p.location : {};
  const parts = [
    p.locality || p.areaName || loc.locality || loc.areaName || '',
    p.city || loc.city || loc.district || '',
    p.state || loc.state || ''
  ]
    .map(v => String(v || '').trim())
    .filter(Boolean);

  const uniqueParts = [];
  for (const part of parts) {
    if (!uniqueParts.some(existing => existing.toLowerCase() === part.toLowerCase())) {
      uniqueParts.push(part);
    }
  }

  const locationLabel =
    uniqueParts.join(', ') ||
    String(p.address || loc.address || loc.formattedAddress || '').trim() ||
    'Not specified';

  const numericPrice = Number(p.price || 0);
  const priceLabel = numericPrice > 0
    ? `INR ${numericPrice.toLocaleString('en-IN')}`
    : 'Not specified';

  const numericArea = Number(p.area || 0);
  const areaUnit = String(p.areaUnit || p.unit || 'Sq.Ft').trim();
  const areaLabel = numericArea > 0
    ? `${numericArea.toLocaleString('en-IN')} ${areaUnit}`
    : 'Not specified';

  const propertyId = String(p.propertyId || p.id || '').trim();
  const referenceId = String(p.referenceId || (propertyId ? `EL-PROP-${propertyId}` : 'EL-PROP')).trim();

  return {
    propertyId,
    referenceId,
    title: String(p.title || 'Untitled Property').trim() || 'Untitled Property',
    propertyType: String(p.propertyType || 'Property').replace(/_/g, ' ').trim(),
    purpose: String(p.purpose || '').replace(/_/g, ' ').trim(),
    locationLabel,
    priceLabel,
    areaLabel,
    ownerId: String(p.ownerId || '').trim(),
    ownerName: String(p.ownerName || p.owner?.displayName || p.owner?.name || '').trim() || 'Property Owner',
    ownerPhone: String(p.ownerPrivatePhone || p.ownerPhone || p.ownerPublicPhone || p.owner?.phone || '').trim(),
    ownerEmail: extractOwnerEmailCandidates(p)
  };
}

/**
 * Detects whether a property upsert transition should trigger an Admin or Owner email.
 * Returns null when no transition notification is warranted (e.g. draft auto-save or duplicate sync).
 */
export function detectVerificationMailEvent({
  previousProperty = {},
  nextProperty = {},
  incomingPayload = {}
} = {}) {
  const prev = previousProperty && typeof previousProperty === 'object' ? previousProperty : {};
  const next = nextProperty && typeof nextProperty === 'object' ? nextProperty : {};
  const incoming = incomingPayload && typeof incomingPayload === 'object' ? incomingPayload : {};

  const prevStatus = upper(prev.listingStatus || prev.listing_status || prev.status);
  const nextStatus = upper(next.listingStatus || next.listing_status || next.status);
  const prevReAudit = upper(prev.reAuditStatus);
  const nextReAudit = upper(next.reAuditStatus);

  if (
    next.deletedByAdmin === true ||
    next.isDeleted === true ||
    nextStatus === 'DELETED_BY_ADMIN'
  ) {
    return null;
  }

  const isAdminAction = resolveIsAdminPropertyAction({
    ...incoming,
    status: next.listingStatus || next.listing_status || next.status || incoming.status,
    listingStatus: next.listingStatus || next.listing_status || next.status || incoming.listingStatus
  });

  const notes = String(
    next.ownerFacingNotes ||
    next.adminFeedback ||
    next.rejectionReason ||
    next.verificationNotes ||
    next.adminNotes ||
    incoming.ownerFacingNotes ||
    incoming.adminFeedback ||
    incoming.rejectionReason ||
    incoming.verificationNotes ||
    incoming.adminNotes ||
    ''
  ).trim();

  const isExplicitVerificationSubmit = incoming.isExplicitVerificationSubmit === true;

  if (!isAdminAction) {
    // 1a. Initial submission or explicit resubmission (even if status was already PENDING_VERIFICATION)
    if (nextStatus === 'PENDING_VERIFICATION' && (prevStatus !== 'PENDING_VERIFICATION' || isExplicitVerificationSubmit)) {
      const isResubmission = (
        prevStatus === 'CHANGES_REQUIRED' ||
        prevStatus === 'CHANGES_REQUESTED' ||
        prevStatus === 'REJECTED' ||
        prevStatus === 'PENDING_VERIFICATION'
      );
      return {
        eventType: 'ADMIN_NEW_SUBMISSION',
        submissionKind: isResubmission ? 'RESUBMISSION' : 'INITIAL',
        isReAudit: false,
        notes: '',
        propertySnapshot: next
      };
    }

    // 1b. Re-audit submission on an already LIVE property (fires on first transition OR explicit re-submit)
    const prevWasPendingReaudit = Boolean(prev.hasPendingEdits) && prevReAudit === 'PENDING_VERIFICATION';
    const nextIsPendingReaudit = nextStatus === 'LIVE' && Boolean(next.hasPendingEdits) && nextReAudit === 'PENDING_VERIFICATION';
    if (nextIsPendingReaudit && (!prevWasPendingReaudit || isExplicitVerificationSubmit)) {
      const pendingProposed = next.pendingReauditData && typeof next.pendingReauditData === 'object'
        ? next.pendingReauditData
        : {};
      return {
        eventType: 'ADMIN_NEW_SUBMISSION',
        submissionKind: 'REAUDIT',
        isReAudit: true,
        notes: '',
        propertySnapshot: {
          ...next,
          ...pendingProposed,
          propertyId: next.propertyId || next.id,
          id: next.id || next.propertyId,
          referenceId: next.referenceId,
          ownerId: next.ownerId
        }
      };
    }

    return null;
  }

  // 2a. Admin rejected proposed edits on a LIVE property (must check before LIVE approval)
  if (nextStatus === 'LIVE' && nextReAudit === 'EDITS_REJECTED' && prevReAudit !== 'EDITS_REJECTED') {
    return {
      eventType: 'OWNER_EDITS_REJECTED',
      isReAudit: true,
      notes,
      propertySnapshot: next
    };
  }

  // 2b. Admin approved property (initial publish, resubmission, or re-audit edits)
  const hadPendingReaudit = Boolean(prev.hasPendingEdits) || prevReAudit === 'PENDING_VERIFICATION' || prevReAudit === 'UNDER_REVIEW';
  if ((nextStatus === 'LIVE' || nextStatus === 'APPROVED') && (prevStatus !== 'LIVE' || hadPendingReaudit)) {
    return {
      eventType: 'OWNER_APPROVED',
      isReAudit: Boolean(prevStatus === 'LIVE' && hadPendingReaudit),
      notes,
      propertySnapshot: next
    };
  }

  // 2c. Admin requested changes
  if ((nextStatus === 'CHANGES_REQUIRED' || nextStatus === 'CHANGES_REQUESTED') && prevStatus !== 'CHANGES_REQUIRED' && prevStatus !== 'CHANGES_REQUESTED') {
    return {
      eventType: 'OWNER_CHANGES_REQUIRED',
      isReAudit: false,
      notes,
      propertySnapshot: next
    };
  }

  // 2d. Admin rejected listing
  if (nextStatus === 'REJECTED' && prevStatus !== 'REJECTED') {
    return {
      eventType: 'OWNER_REJECTED',
      isReAudit: false,
      notes,
      propertySnapshot: next
    };
  }

  return null;
}

