/**
 * Authoritative cross-device User Governance synchronization helpers.
 * Ensures PostgreSQL + Firebase Auth backend (/api/admin/firebase-users) is the
 * single source of truth across all devices/browsers, eliminating localStorage
 * ghost accounts, synthetic property-owner rows, and stale client delete lists.
 */

export function mapPgUserRow(row) {
  if (!row || typeof row !== 'object') return null;
  const raw = (row.raw_data && typeof row.raw_data === 'object') ? row.raw_data : {};
  const uid = String(row.uid || raw.uid || raw.id || '').trim();
  if (!uid) return null;

  const resolvedEmail = (row.email && String(row.email).trim()) || (raw.email && String(raw.email).trim()) || '';
  const resolvedPhone = (row.phone && String(row.phone).trim()) ||
    (raw.phone && String(raw.phone).trim()) ||
    (raw.phoneNumber && String(raw.phoneNumber).trim()) || '';
  const resolvedCity = (row.city && String(row.city).trim()) ||
    (row.location && String(row.location).trim()) ||
    (raw.city && String(raw.city).trim()) ||
    (raw.location && String(raw.location).trim()) || '';
  const resolvedName = (row.display_name && String(row.display_name).trim()) ||
    (raw.displayName && String(raw.displayName).trim()) ||
    (raw.name && String(raw.name).trim()) ||
    (resolvedEmail === 'admin@easeland.in' ? 'EaseLand Admin' : (resolvedEmail ? resolvedEmail.split('@')[0] : 'EaseLand User'));
  const resolvedRole = (row.role && String(row.role).trim()) || (raw.role && String(raw.role).trim()) || (resolvedEmail === 'admin@easeland.in' ? 'ADMIN' : 'USER');
  const resolvedStatus = (row.account_status && String(row.account_status).trim()) ||
    (raw.accountStatus && String(raw.accountStatus).trim()) ||
    (raw.status && String(raw.status).trim()) ||
    'ACTIVE';

  return {
    ...raw,
    id: uid,
    uid,
    displayName: resolvedName,
    name: resolvedName,
    email: resolvedEmail,
    phone: resolvedPhone,
    phoneNumber: resolvedPhone,
    city: resolvedCity,
    location: resolvedCity,
    role: resolvedRole,
    adminRole: Boolean(raw.adminRole || resolvedRole === 'ADMIN' || resolvedEmail === 'admin@easeland.in'),
    status: resolvedStatus,
    accountStatus: resolvedStatus,
    emailVerified: Boolean(row.email_verified ?? raw.emailVerified),
    createdAt: row.created_at || raw.createdAt || null,
    updatedAt: row.updated_at || raw.updatedAt || null
  };
}

export function isSyntheticUserRecord(u) {
  if (!u || typeof u !== 'object') return true;
  const uid = String(u.uid || u.id || '').trim().toLowerCase();
  if (!uid && !String(u.email || '').trim()) return true;
  if (uid.startsWith('owner-')) return true;
  return false;
}

export function isDeletedUserRecord(u, deletedLedgerSet = new Set()) {
  if (!u || typeof u !== 'object') return true;
  const uidLow = String(u.uid || u.id || '').toLowerCase().trim();
  const emLow = String(u.email || '').toLowerCase().trim();
  const statusUp = String(u.accountStatus || u.status || '').toUpperCase().trim();
  if (statusUp === 'REMOVED' || statusUp === 'DELETED' || statusUp === 'ACCOUNT_DELETED') return true;
  if (uidLow && deletedLedgerSet.has(uidLow)) return true;
  if (emLow && deletedLedgerSet.has(emLow)) return true;
  return false;
}

/**
 * Reconciles User Governance records.
 * When serverFetchSucceeded is true, backend users are authoritative and
 * neither client Firestore permission-limited reads nor browser localStorage caches
 * nor synthetic property-owner stubs can pollute or omit registered users.
 */
export function mergeServerAndFallbackUsers({
  serverUsers = [],
  firestoreUsers = [],
  deletedLedgerIds = [],
  serverFetchSucceeded = false,
  deduplicateFn = null
} = {}) {
  const deletedSet = new Set(
    (Array.isArray(deletedLedgerIds) ? deletedLedgerIds : [])
      .map((v) => String(v || '').toLowerCase().trim())
      .filter(Boolean)
  );

  const rawPool = serverFetchSucceeded
    ? (Array.isArray(serverUsers) ? serverUsers : [])
    : (Array.isArray(firestoreUsers) ? firestoreUsers : []);

  const filtered = rawPool.filter(
    (u) => !isSyntheticUserRecord(u) && !isDeletedUserRecord(u, deletedSet)
  );

  if (typeof deduplicateFn === 'function') {
    return deduplicateFn(filtered, (u) => isDeletedUserRecord(u, deletedSet));
  }
  return filtered;
}

/**
 * Synchronizes browser local caches against the authoritative server user directory
 * and removes re-registered active accounts from stale browser-local deleted blacklists.
 */
export function syncBrowserUserCachesFromServer(authoritativeUsers = [], serverDeletedLedger = []) {
  if (typeof window === 'undefined' || typeof localStorage === 'undefined') return;
  try {
    const cleanUsers = (Array.isArray(authoritativeUsers) ? authoritativeUsers : [])
      .filter((u) => u && !isSyntheticUserRecord(u));

    localStorage.setItem('easeland_registered_users', JSON.stringify(cleanUsers));

    const activeIdentifiers = new Set();
    cleanUsers.forEach((u) => {
      const uId = String(u.uid || u.id || '').toLowerCase().trim();
      const uEm = String(u.email || '').toLowerCase().trim();
      if (uId) activeIdentifiers.add(uId);
      if (uEm) activeIdentifiers.add(uEm);
    });

    const rawDel = localStorage.getItem('easeland_deleted_users');
    const localDel = rawDel ? JSON.parse(rawDel) : [];
    const serverDel = Array.isArray(serverDeletedLedger) ? serverDeletedLedger : [];
    const reconciledDeleted = new Set();

    [...(Array.isArray(localDel) ? localDel : []), ...serverDel].forEach((entry) => {
      const tok = String(entry || '').toLowerCase().trim();
      if (tok && !activeIdentifiers.has(tok)) {
        reconciledDeleted.add(tok);
      }
    });

    localStorage.setItem('easeland_deleted_users', JSON.stringify(Array.from(reconciledDeleted)));
  } catch (e) {}
}

