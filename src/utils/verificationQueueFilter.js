/**
 * Shared Verification Queue merge & filtering helpers.
 * Guarantees PostgreSQL authoritative lifecycle states (REJECTED, CHANGES_REQUIRED,
 * EDITS_REJECTED, LIVE, DRAFT, DELETED_BY_ADMIN) always override stale Firestore/localStorage caches.
 */

const CLOSED_OR_TERMINAL_STATUSES = new Set([
  'REJECTED',
  'DELETED',
  'DELETED_BY_ADMIN',
  'REJECTED_CLOSED',
  'CLOSED',
  'ARCHIVED',
  'CHANGES_REQUIRED',
  'CHANGES_REQUESTED',
  'REVISION_REQUESTED',
  'DRAFT',
  'UNAVAILABLE',
  'SOLD',
  'RENTED'
]);

const PENDING_AUDIT_STATUSES = new Set([
  'PENDING_VERIFICATION',
  'UNDER_REVIEW',
  'UNDER_AUDIT',
  'SUBMITTED'
]);

function upper(val) {
  return String(val || '').trim().toUpperCase();
}

/**
 * Returns canonical ID aliases for matching across id / propertyId / referenceId.
 */
export function getPropertyAliasKeys(p = {}) {
  if (!p || typeof p !== 'object') return [];
  const raw = [p.propertyId, p.id, p.referenceId]
    .map(v => String(v || '').trim())
    .filter(Boolean);
  const aliases = new Set();
  for (const val of raw) {
    const low = val.toLowerCase();
    aliases.add(low);
    const stem = low.replace(/^(el-prop-|prop-)/i, '').trim();
    if (stem) aliases.add(stem);
  }
  return Array.from(aliases);
}

/**
 * Merges a stale fallback property record (Firestore / localStorage) with an
 * authoritative PostgreSQL record so admin decisions are never rolled back by stale caches.
 */
export function mergeAuthoritativeProperty(stalePrev = {}, pgProp = {}) {
  const prev = stalePrev && typeof stalePrev === 'object' ? stalePrev : {};
  const p = pgProp && typeof pgProp === 'object' ? pgProp : {};
  const pId = String(p.id || p.propertyId || p.referenceId || prev.id || prev.propertyId || prev.referenceId || '').trim();

  const pgStatus = upper(p.status || p.listingStatus || p.listing_status);
  const pgReAudit = upper(p.reAuditStatus);

  const resolvedHasPendingEdits = 'hasPendingEdits' in p
    ? Boolean(p.hasPendingEdits)
    : (pgStatus === 'LIVE' ? Boolean(prev.hasPendingEdits) : false);

  const resolvedPendingReauditData = 'pendingReauditData' in p
    ? (p.pendingReauditData || null)
    : (resolvedHasPendingEdits ? (prev.pendingReauditData || null) : null);

  const resolvedReAuditStatus = 'reAuditStatus' in p
    ? (p.reAuditStatus || null)
    : (resolvedHasPendingEdits ? (prev.reAuditStatus || null) : null);

  const isLivePg = pgStatus === 'LIVE' || pgStatus === 'APPROVED' || pgStatus === 'APPROVED_LIVE';
  const isActivePending = !isLivePg && (
    PENDING_AUDIT_STATUSES.has(pgStatus) ||
    (resolvedHasPendingEdits && (!resolvedReAuditStatus || PENDING_AUDIT_STATUSES.has(upper(resolvedReAuditStatus)) || upper(resolvedReAuditStatus) === 'PENDING'))
  );

  const resolvedStatus = p.status || p.listingStatus || p.listing_status || prev.status || 'DRAFT';
  const resolvedListingStatus = p.listingStatus || p.listing_status || p.status || prev.listingStatus || resolvedStatus;

  return {
    ...prev,
    ...p,
    id: pId || p.id || prev.id,
    propertyId: pId || p.propertyId || prev.propertyId,
    status: resolvedStatus,
    listingStatus: resolvedListingStatus,
    listing_status: resolvedListingStatus,
    isPublished: isActivePending ? false : Boolean(p.isPublished ?? p.is_published),
    is_published: isActivePending ? false : Boolean(p.is_published ?? p.isPublished),
    isPlatformVerified: isActivePending ? false : Boolean(p.isPlatformVerified),
    hasPendingEdits: resolvedHasPendingEdits,
    pendingReauditData: resolvedPendingReauditData,
    reAuditStatus: pgReAudit ? p.reAuditStatus : resolvedReAuditStatus,
    deletedByAdmin: Boolean(p.deletedByAdmin || pgStatus === 'DELETED_BY_ADMIN'),
    isDeleted: Boolean(p.isDeleted || p.deletedByAdmin || pgStatus === 'DELETED_BY_ADMIN'),
    owner: {
      ...(prev.owner || {}),
      ...(p.owner || {}),
      name: p.ownerPublicName || p.owner?.name || prev.owner?.name,
      phone: p.ownerPrivatePhone || p.ownerPublicPhone || p.owner?.phone || prev.owner?.phone,
      email: p.ownerPrivateEmail || p.owner?.email || prev.owner?.email
    }
  };
}

/**
 * Determines whether a property belongs in the Admin Verification Queue.
 * Closed, Rejected, Changes Required, Draft, Deleted, and Edits-Rejected items
 * are unconditionally excluded even if stale pending metadata lingers.
 */
export function shouldIncludeInVerificationQueue(p, submittedIds = []) {
  if (!p || typeof p !== 'object') return false;

  const pId = String(p.id || p.propertyId || p.referenceId || '');
  const st = upper(p.status || p.listingStatus || p.listing_status);
  const lst = upper(p.listingStatus || p.listing_status);
  const reAudit = upper(p.reAuditStatus);

  if (
    p.deletedByAdmin === true ||
    p.isDeleted === true ||
    p.isDraft === true ||
    CLOSED_OR_TERMINAL_STATUSES.has(st) ||
    CLOSED_OR_TERMINAL_STATUSES.has(lst)
  ) {
    return false;
  }

  const isLive = st === 'LIVE' || st === 'APPROVED_LIVE' || st === 'APPROVED' ||
    lst === 'LIVE' || lst === 'APPROVED_LIVE' || lst === 'APPROVED' ||
    (p.isPlatformVerified === true && p.isPublished === true);

  if (isLive) {
    if (reAudit === 'EDITS_REJECTED' || reAudit === 'DRAFT' || reAudit === 'APPROVED' || reAudit === 'REJECTED') {
      return false;
    }
    const hasActivePendingEdits = Boolean(p.hasPendingEdits === true || p.pendingReauditData);
    return hasActivePendingEdits && (
      !reAudit ||
      reAudit === 'PENDING' ||
      reAudit === 'PENDING_VERIFICATION' ||
      reAudit === 'UNDER_REVIEW'
    );
  }

  const vStatusUpper = upper(p.verificationStatus);
  return Boolean(
    PENDING_AUDIT_STATUSES.has(st) ||
    PENDING_AUDIT_STATUSES.has(lst) ||
    upper(p.auditStatus) === 'PENDING' ||
    vStatusUpper === 'PENDING VERIFICATION' ||
    vStatusUpper === 'UNDER REVIEW' ||
    reAudit === 'PENDING_VERIFICATION' ||
    reAudit === 'UNDER_REVIEW' ||
    reAudit === 'PENDING' ||
    (Array.isArray(submittedIds) && pId && submittedIds.includes(pId))
  );
}

/**
 * Resolves canonical owner-dashboard status & verification display flags.
 * Prevents stale re-audit flags or local/Firestore caches from masking
 * CHANGES_REQUIRED, REJECTED, or DRAFT listings as Under Audit / Re-Audit Pending.
 */
export function resolveOwnerDashboardDisplayState(p = {}) {
  if (!p || typeof p !== 'object') {
    return {
      status: 'DRAFT',
      isAdminDeleted: false,
      isReAuditPending: false,
      isEditsRejected: false,
      isUnderAudit: false,
      isPlatformVerified: false,
      isPublished: false,
      hasPendingEdits: false,
      reAuditStatus: null
    };
  }

  const rawProp = p.rawProperty || p;
  const propSt = upper(p.status || p.listingStatus || p.listing_status);
  const propLst = upper(p.listingStatus || p.listing_status);
  const reAudit = upper(p.reAuditStatus || rawProp.reAuditStatus);

  const isAdminDeleted = Boolean(
    p.deletedByAdmin === true ||
    propSt === 'DELETED_BY_ADMIN' ||
    propLst === 'DELETED_BY_ADMIN'
  );
  if (isAdminDeleted) {
    return {
      status: 'DELETED_BY_ADMIN',
      isAdminDeleted: true,
      isReAuditPending: false,
      isEditsRejected: false,
      isUnderAudit: false,
      isPlatformVerified: false,
      isPublished: false,
      hasPendingEdits: false,
      reAuditStatus: null
    };
  }

  if (
    propSt === 'CHANGES_REQUIRED' ||
    propSt === 'CHANGES_REQUESTED' ||
    propSt === 'REVISION_REQUESTED' ||
    propLst === 'CHANGES_REQUIRED' ||
    propLst === 'CHANGES_REQUESTED' ||
    propLst === 'REVISION_REQUESTED'
  ) {
    return {
      status: 'CHANGES_REQUIRED',
      isAdminDeleted: false,
      isReAuditPending: false,
      isEditsRejected: false,
      isUnderAudit: false,
      isPlatformVerified: false,
      isPublished: false,
      hasPendingEdits: false,
      reAuditStatus: null
    };
  }

  if (propSt === 'REJECTED' || propLst === 'REJECTED') {
    return {
      status: 'REJECTED',
      isAdminDeleted: false,
      isReAuditPending: false,
      isEditsRejected: false,
      isUnderAudit: false,
      isPlatformVerified: false,
      isPublished: false,
      hasPendingEdits: false,
      reAuditStatus: null
    };
  }

  if (propSt === 'DRAFT' || propLst === 'DRAFT') {
    return {
      status: 'DRAFT',
      isAdminDeleted: false,
      isReAuditPending: false,
      isEditsRejected: false,
      isUnderAudit: false,
      isPlatformVerified: false,
      isPublished: false,
      hasPendingEdits: false,
      reAuditStatus: null
    };
  }

  if (['UNAVAILABLE', 'SOLD', 'RENTED', 'ARCHIVED'].includes(propSt)) {
    return {
      status: propSt,
      isAdminDeleted: false,
      isReAuditPending: false,
      isEditsRejected: false,
      isUnderAudit: false,
      isPlatformVerified: Boolean(p.isPlatformVerified),
      isPublished: Boolean(p.isPublished),
      hasPendingEdits: false,
      reAuditStatus: p.reAuditStatus || rawProp.reAuditStatus || null
    };
  }

  const hasPendingFlags = Boolean(
    p.hasPendingEdits === true ||
    rawProp.hasPendingEdits === true ||
    p.pendingReauditData ||
    rawProp.pendingReauditData
  );
  const isPendingReAuditState = hasPendingFlags && (
    reAudit === 'PENDING_VERIFICATION' ||
    reAudit === 'UNDER_REVIEW' ||
    reAudit === 'PENDING'
  );

  const isLiveProp = Boolean(
    propSt === 'LIVE' || propLst === 'LIVE' ||
    propSt === 'APPROVED' || propLst === 'APPROVED' ||
    propSt === 'APPROVED_LIVE' || propLst === 'APPROVED_LIVE' ||
    (p.isPlatformVerified === true && p.isPublished === true)
  );

  if (isLiveProp) {
    return {
      status: 'LIVE',
      isAdminDeleted: false,
      isReAuditPending: isPendingReAuditState,
      isEditsRejected: reAudit === 'EDITS_REJECTED',
      isUnderAudit: false,
      isPlatformVerified: true,
      isPublished: true,
      hasPendingEdits: isPendingReAuditState || (hasPendingFlags && reAudit === 'DRAFT'),
      reAuditStatus: p.reAuditStatus || rawProp.reAuditStatus || null
    };
  }

  const isPendingInitial = Boolean(
    PENDING_AUDIT_STATUSES.has(propSt) ||
    PENDING_AUDIT_STATUSES.has(propLst) ||
    propSt === 'PENDING' ||
    propLst === 'PENDING'
  );

  return {
    status: isPendingInitial ? 'PENDING_VERIFICATION' : (p.status || p.listingStatus || 'DRAFT'),
    isAdminDeleted: false,
    isReAuditPending: false,
    isEditsRejected: false,
    isUnderAudit: isPendingInitial,
    isPlatformVerified: false,
    isPublished: false,
    hasPendingEdits: false,
    reAuditStatus: null
  };
}

