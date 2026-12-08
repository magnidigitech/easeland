/**
 * Authoritative cross-device property synchronization helpers.
 * Ensures PostgreSQL (/api/properties) is the single source of truth across
 * all devices/browsers and prevents device-local localStorage ghosts or deleted
 * listings from inflating Admin Panel counts on one device vs another.
 */

function stripPropPrefix(rawId) {
  return String(rawId || '').toLowerCase().trim().replace(/^(el-prop-|prop-)/i, '').trim();
}

function collectPropMatchTokens(p) {
  if (!p || typeof p !== 'object') {
    const str = String(p || '').toLowerCase().trim();
    const num = stripPropPrefix(str);
    return {
      ids: new Set([str, num].filter(Boolean)),
      normTitle: ''
    };
  }
  const id1 = String(p.id || '').toLowerCase().trim();
  const id2 = String(p.propertyId || '').toLowerCase().trim();
  const id3 = String(p.referenceId || '').toLowerCase().trim();
  const ids = new Set(
    [
      id1,
      id2,
      id3,
      stripPropPrefix(id1),
      stripPropPrefix(id2),
      stripPropPrefix(id3)
    ].filter(Boolean)
  );
  const normTitle = String(p.title || '').toLowerCase().trim();
  return { ids, normTitle };
}

/**
 * Checks whether a candidate property matches any entry in the server's
 * admin-deleted ledger or explicit deleted ID list.
 */
export function isPropertyInDeletedLedger(prop, adminDeletedLedger = [], localDeletedIds = [], { allowTitleMatch = true } = {}) {
  if (!prop || typeof prop !== 'object') return false;
  const st = String(prop.status || prop.listingStatus || '').toUpperCase();
  const lst = String(prop.listingStatus || '').toUpperCase();
  if (
    st === 'DELETED_BY_ADMIN' ||
    lst === 'DELETED_BY_ADMIN' ||
    prop.deletedByAdmin === true ||
    prop.isDeleted === true
  ) {
    return true;
  }

  const target = collectPropMatchTokens(prop);

  const checkEntries = Array.isArray(adminDeletedLedger) ? adminDeletedLedger : [];
  for (const entry of checkEntries) {
    if (!entry) continue;
    const deleted = collectPropMatchTokens(entry);
    for (const idTok of target.ids) {
      if (deleted.ids.has(idTok)) return true;
    }
    if (allowTitleMatch && target.normTitle && deleted.normTitle && target.normTitle === deleted.normTitle) {
      return true;
    }
  }

  const localDel = Array.isArray(localDeletedIds) ? localDeletedIds : [];
  for (const rawDel of localDel) {
    const delTok = String(rawDel || '').toLowerCase().trim();
    const delNum = stripPropPrefix(delTok);
    if ((delTok && target.ids.has(delTok)) || (delNum && target.ids.has(delNum))) {
      return true;
    }
    if (allowTitleMatch && delTok && target.normTitle && delTok === target.normTitle) {
      return true;
    }
  }

  return false;
}

/**
 * Reconciles property lists from PostgreSQL, Firestore, and browser localStorage.
 * When the authoritative server fetch succeeds, browser-local localStorage caches
 * MUST NOT be merged in, preventing device-specific count drift (e.g., 6 vs 2).
 */
export function mergeServerAndFallbackProperties({
  serverProperties = [],
  firestoreProperties = [],
  localProperties = [],
  serverFetchSucceeded = false,
  adminDeletedLedger = [],
  localDeletedIds = [],
  getAliasKeys,
  mergeProperty
}) {
  const queueMap = new Map();
  const aliasToKey = new Map();

  const pgList = Array.isArray(serverProperties) ? serverProperties : [];
  const serverIdsSet = new Set();
  pgList.forEach((p) => {
    const tokens = collectPropMatchTokens(p);
    tokens.ids.forEach((tok) => serverIdsSet.add(tok));
  });

  const isOwnedByServer = (p) => {
    const tokens = collectPropMatchTokens(p);
    for (const idTok of tokens.ids) {
      if (serverIdsSet.has(idTok)) return true;
    }
    return false;
  };

  // Fallback sources: only admit browser-local localStorage if the server failed to respond.
  // When server succeeded, still evaluate Firestore pending docs only if NOT deleted by admin.
  const fallbackPool = serverFetchSucceeded
    ? (Array.isArray(firestoreProperties) ? firestoreProperties : []).filter(
        (p) => p && (isOwnedByServer(p) || !isPropertyInDeletedLedger(p, adminDeletedLedger, localDeletedIds, { allowTitleMatch: true }))
      )
    : [
        ...(Array.isArray(localProperties) ? localProperties : []),
        ...(Array.isArray(firestoreProperties) ? firestoreProperties : [])
      ].filter(
        (p) => p && !isPropertyInDeletedLedger(p, adminDeletedLedger, localDeletedIds, { allowTitleMatch: true })
      );

  fallbackPool.forEach((p) => {
    if (!p || typeof p !== 'object') return;
    const pId = String(p.id || p.propertyId || p.referenceId || '');
    if (!pId) return;
    const aliases = typeof getAliasKeys === 'function' ? getAliasKeys(p) : [pId.toLowerCase()];
    const existingKey = aliases.map((a) => aliasToKey.get(a)).find(Boolean) || pId;
    queueMap.set(existingKey, { ...(queueMap.get(existingKey) || {}), ...p, id: existingKey, propertyId: existingKey });
    aliases.forEach((a) => aliasToKey.set(a, existingKey));
  });

  // Authoritative PostgreSQL overlay
  pgList.forEach((p) => {
    if (!p || typeof p !== 'object') return;
    const pId = String(p.id || p.propertyId || p.referenceId || '');
    if (!pId) return;
    const aliases = typeof getAliasKeys === 'function' ? getAliasKeys(p) : [pId.toLowerCase()];
    const existingKey = aliases.map((a) => aliasToKey.get(a)).find(Boolean) || pId;
    const prev = queueMap.get(existingKey) || {};
    const mergedMedia = [
      ...(Array.isArray(prev.media) ? prev.media : []),
      ...(Array.isArray(p.media) ? p.media : []),
      ...(Array.isArray(p.photos) ? p.photos : [])
    ];
    const mergedDocs = [
      ...(Array.isArray(prev.documents) ? prev.documents : []),
      ...(Array.isArray(p.documents) ? p.documents : []),
      ...(Array.isArray(p.propertyDocuments) ? p.propertyDocuments : [])
    ];

    const overlayPayload = {
      ...p,
      id: existingKey,
      propertyId: existingKey,
      deletedByAdmin: Boolean(p.deletedByAdmin || p.status === 'DELETED_BY_ADMIN' || p.listingStatus === 'DELETED_BY_ADMIN'),
      isDeleted: Boolean(p.isDeleted || p.deletedByAdmin || p.status === 'DELETED_BY_ADMIN'),
      media: (Array.isArray(p.media) && p.media.length > 0) ? p.media : (mergedMedia.length > 0 ? mergedMedia : prev.media || []),
      photos: (Array.isArray(p.photos) && p.photos.length > 0) ? p.photos : (prev.photos || []),
      documents: (Array.isArray(p.documents) && p.documents.length > 0) ? p.documents : (mergedDocs.length > 0 ? mergedDocs : prev.documents || []),
      videoUrl: p.videoUrl || prev.videoUrl || null,
      videoLink: p.videoLink || prev.videoLink || null,
      embeddedVideoUrl: p.embeddedVideoUrl || prev.embeddedVideoUrl || null
    };

    const merged = typeof mergeProperty === 'function'
      ? mergeProperty(prev, overlayPayload)
      : { ...prev, ...overlayPayload };

    queueMap.set(existingKey, merged);
    aliases.forEach((a) => aliasToKey.set(a, existingKey));
  });

  return Array.from(queueMap.values()).filter((p) => {
    if (!p) return false;
    // Authoritative server properties are checked by ID against deleted ledger (title reuse on a fresh server ID stays intact)
    const allowTitle = !isOwnedByServer(p);
    return !isPropertyInDeletedLedger(p, adminDeletedLedger, localDeletedIds, { allowTitleMatch: allowTitle });
  });
}

/**
 * Synchronizes browser localStorage caches with the authoritative server snapshot
 * so stale ghost listings on older devices are permanently cleared.
 */
export function syncBrowserPropertyCachesFromServer(authoritativeProps = [], adminDeletedLedger = null) {
  if (typeof window === 'undefined' || typeof localStorage === 'undefined') return;
  try {
    const cleanProps = Array.isArray(authoritativeProps) ? authoritativeProps : [];
    localStorage.setItem('easeland_admin_cached_properties', JSON.stringify(cleanProps));
    localStorage.setItem('easeland_properties', JSON.stringify(cleanProps));

    if (Array.isArray(adminDeletedLedger)) {
      localStorage.setItem('easeland_admin_deleted_properties', JSON.stringify(adminDeletedLedger));
    }

    const serverIds = new Set();
    cleanProps.forEach((p) => {
      collectPropMatchTokens(p).ids.forEach((tok) => serverIds.add(tok));
    });

    const pruneKey = (storageKey) => {
      const raw = localStorage.getItem(storageKey);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return;
      const pruned = parsed.filter((item) => {
        if (!item || typeof item !== 'object') return false;
        if (Array.isArray(adminDeletedLedger) && isPropertyInDeletedLedger(item, adminDeletedLedger, [])) {
          return false;
        }
        const tokens = collectPropMatchTokens(item);
        for (const idTok of tokens.ids) {
          if (serverIds.has(idTok)) return true;
        }
        const st = String(item.status || item.listingStatus || '').toUpperCase();
        // Evict stale submitted/live/verified local ghosts not present on server; keep only unsubmitted local drafts
        return st === 'DRAFT' && !item.isPublished && !item.isPlatformVerified;
      });
      localStorage.setItem(storageKey, JSON.stringify(pruned));
    };

    pruneKey('easeland_user_properties');
    pruneKey('easeland_owner_properties');
  } catch {}
}

