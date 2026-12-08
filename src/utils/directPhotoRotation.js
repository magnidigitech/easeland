/**
 * Pure helpers for in-place direct property photo rotation.
 * Enforces that ONLY an existing photo already attached to a property can be
 * rotated and saved live without re-audit / admin verification.
 */

export function normalizeMediaUrlForMatch(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed, 'https://easeland.in');
    return `${parsed.pathname}`.replace(/\/+/g, '/').toLowerCase();
  } catch {
    return trimmed.split('?')[0].toLowerCase();
  }
}

function getMediaItemUrl(item) {
  if (!item) return '';
  if (typeof item === 'string') return item.trim();
  return String(item.publicUrl || item.url || item.mediaUrl || item.storagePath || '').trim();
}

function doesItemMatchTarget(item, { targetMediaId, normalizedTargetUrl }) {
  if (!item) return false;
  if (typeof item === 'string') {
    return Boolean(normalizedTargetUrl && normalizeMediaUrlForMatch(item) === normalizedTargetUrl);
  }
  const itemId = String(item.mediaId || item.id || '').trim();
  if (targetMediaId && itemId && itemId === String(targetMediaId).trim()) {
    return true;
  }
  const itemNormUrl = normalizeMediaUrlForMatch(getMediaItemUrl(item));
  return Boolean(normalizedTargetUrl && itemNormUrl && itemNormUrl === normalizedTargetUrl);
}

/**
 * Verifies whether the requested photo already exists on the property record.
 * Checks root media, publicApprovedMedia, photos, and pendingReauditData media/photos.
 */
export function findMatchingExistingPhoto(existingProp, { targetMediaId = '', targetUrl = '' } = {}) {
  if (!existingProp || typeof existingProp !== 'object') return null;
  const cleanId = String(targetMediaId || '').trim();
  const normalizedTargetUrl = normalizeMediaUrlForMatch(targetUrl);
  if (!cleanId && !normalizedTargetUrl) return null;

  const pools = [
    existingProp.media,
    existingProp.publicApprovedMedia,
    existingProp.photos,
    existingProp.pendingReauditData?.media,
    existingProp.pendingReauditData?.photos,
    existingProp.pendingEdits?.media,
    existingProp.pendingEdits?.photos
  ];

  for (const list of pools) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (doesItemMatchTarget(item, { targetMediaId: cleanId, normalizedTargetUrl })) {
        const matchedUrl = getMediaItemUrl(item);
        return {
          matchedItem: item,
          matchedUrl
        };
      }
    }
  }

  return null;
}

function replacePhotoInArray(list, { targetMediaId, normalizedTargetUrl, newMediaItem, preserveApprovedStatus }) {
  if (!Array.isArray(list)) return { updated: list, replaced: false };
  let replaced = false;
  const next = list.map((item) => {
    if (!doesItemMatchTarget(item, { targetMediaId, normalizedTargetUrl })) {
      return item;
    }
    replaced = true;
    if (typeof item === 'string') {
      return newMediaItem.publicUrl;
    }
    const existingStatus = String(item.verificationStatus || '').toUpperCase();
    const nextVerificationStatus = preserveApprovedStatus || existingStatus === 'APPROVED'
      ? 'APPROVED'
      : (item.verificationStatus || newMediaItem.verificationStatus || 'APPROVED');
    return {
      ...item,
      mediaId: newMediaItem.mediaId || item.mediaId,
      publicUrl: newMediaItem.publicUrl,
      url: newMediaItem.publicUrl,
      mediaUrl: newMediaItem.publicUrl,
      storagePath: newMediaItem.storagePath || item.storagePath || '',
      fileName: newMediaItem.fileName || item.fileName || 'rotated-photo.jpg',
      contentType: newMediaItem.contentType || item.contentType || 'image/jpeg',
      fileSize: newMediaItem.fileSize || item.fileSize || 0,
      isPrimary: Boolean(item.isPrimary),
      type: item.type || 'PHOTO',
      verificationStatus: nextVerificationStatus,
      rotatedAt: newMediaItem.rotatedAt || new Date().toISOString()
    };
  });
  return { updated: next, replaced };
}

/**
 * Applies an in-place photo rotation to existing property media collections
 * WITHOUT marking hasPendingEdits or triggering verification / re-audit.
 */
export function applyDirectPhotoRotationToProperty(existingProp, {
  targetMediaId = '',
  targetUrl = '',
  newMediaItem
}) {
  if (!existingProp || !newMediaItem?.publicUrl) {
    throw new Error('Existing property and replacement rotated media item are required.');
  }

  const match = findMatchingExistingPhoto(existingProp, { targetMediaId, targetUrl });
  if (!match) {
    throw new Error('Target photo does not exist on this property.');
  }

  const normalizedTargetUrl = normalizeMediaUrlForMatch(targetUrl || match.matchedUrl);
  const cleanTargetId = String(targetMediaId || (typeof match.matchedItem === 'object' ? (match.matchedItem.mediaId || '') : '')).trim();
  const isLive = Boolean(
    existingProp.isPublished ||
    existingProp.isPlatformVerified ||
    ['LIVE', 'APPROVED', 'APPROVED_LIVE'].includes(
      String(existingProp.status || existingProp.listingStatus || existingProp.listing_status || '').toUpperCase()
    )
  );

  const mediaRes = replacePhotoInArray(existingProp.media, {
    targetMediaId: cleanTargetId,
    normalizedTargetUrl,
    newMediaItem,
    preserveApprovedStatus: isLive
  });

  const approvedRes = replacePhotoInArray(existingProp.publicApprovedMedia, {
    targetMediaId: cleanTargetId,
    normalizedTargetUrl,
    newMediaItem,
    preserveApprovedStatus: true
  });

  const photosRes = replacePhotoInArray(existingProp.photos, {
    targetMediaId: cleanTargetId,
    normalizedTargetUrl,
    newMediaItem,
    preserveApprovedStatus: isLive
  });

  const updated = {
    ...existingProp,
    media: mediaRes.updated,
    ...(Array.isArray(approvedRes.updated) ? { publicApprovedMedia: approvedRes.updated } : {}),
    ...(Array.isArray(photosRes.updated) ? { photos: photosRes.updated } : {}),
    updatedAt: new Date().toISOString()
  };

  // Update standalone cover/thumbnail fields if they point to the rotated photo or it is primary
  const isPrimaryMatch = Boolean(typeof match.matchedItem === 'object' && match.matchedItem?.isPrimary);
  for (const field of ['coverImage', 'primaryImage', 'thumbnail', 'imageUrl']) {
    const val = existingProp[field];
    if (
      (typeof val === 'string' && normalizedTargetUrl && normalizeMediaUrlForMatch(val) === normalizedTargetUrl) ||
      (isPrimaryMatch && typeof val === 'string' && val.trim().length > 0)
    ) {
      updated[field] = newMediaItem.publicUrl;
    }
  }

  // If unrelated re-audit draft already exists, keep matching photo inside pendingReauditData synchronized too
  if (existingProp.pendingReauditData && typeof existingProp.pendingReauditData === 'object') {
    const pendingMediaRes = replacePhotoInArray(existingProp.pendingReauditData.media, {
      targetMediaId: cleanTargetId,
      normalizedTargetUrl,
      newMediaItem,
      preserveApprovedStatus: false
    });
    const pendingPhotosRes = replacePhotoInArray(existingProp.pendingReauditData.photos, {
      targetMediaId: cleanTargetId,
      normalizedTargetUrl,
      newMediaItem,
      preserveApprovedStatus: false
    });
    updated.pendingReauditData = {
      ...existingProp.pendingReauditData,
      ...(Array.isArray(pendingMediaRes.updated) ? { media: pendingMediaRes.updated } : {}),
      ...(Array.isArray(pendingPhotosRes.updated) ? { photos: pendingPhotosRes.updated } : {})
    };
  }

  const updatedMediaItem = Array.isArray(updated.media)
    ? updated.media.find((item) => item && item.mediaId === newMediaItem.mediaId)
    : null;

  return {
    updatedProperty: updated,
    replacedMediaItem: updatedMediaItem || {
      ...newMediaItem,
      isPrimary: isPrimaryMatch,
      verificationStatus: isLive ? 'APPROVED' : (match.matchedItem?.verificationStatus || 'PENDING_REVIEW')
    },
    oldUrl: match.matchedUrl
  };
}


function isPhotoMediaItem(item) {
  if (!item) return false;
  if (typeof item === 'string') return true;
  const t = String(item.type || '').toUpperCase();
  return !t || t === 'PHOTO';
}

function getKeyMatchScore(item, candidateKey) {
  if (!item || !candidateKey) return 0;
  const cleanKey = String(candidateKey).trim();
  if (!cleanKey) return 0;
  if (typeof item === 'object') {
    const id = String(item.mediaId || item.id || '').trim();
    if (id && id === cleanKey) return 2;
  }
  const normKey = normalizeMediaUrlForMatch(cleanKey);
  const normItemUrl = normalizeMediaUrlForMatch(getMediaItemUrl(item));
  if (normKey && normItemUrl && normItemUrl === normKey) return 1;
  return 0;
}

function validateKeysAgainstPool(keys, pool) {
  for (const key of keys) {
    const found = pool.some((item) => getKeyMatchScore(item, key) > 0);
    if (!found) {
      throw new Error('Only existing property photos can be reordered or set as cover directly.');
    }
  }
}

function reorderPhotoCollection(collection, { orderedKeys = [], primaryKey = '' }) {
  if (!Array.isArray(collection)) return collection;

  const existingPhotos = collection.filter(isPhotoMediaItem);
  const existingNonPhotos = collection.filter((item) => item && !isPhotoMediaItem(item));

  const remaining = [...existingPhotos];
  const reordered = [];

  for (const key of orderedKeys) {
    const matchIdx = remaining.findIndex((item) => getKeyMatchScore(item, key) > 0);
    if (matchIdx !== -1) {
      reordered.push(remaining.splice(matchIdx, 1)[0]);
    }
  }
  reordered.push(...remaining);

  const normalizedPhotos = reordered.map((item, idx) => {
    if (typeof item === 'string') return item;
    const isPrim = primaryKey
      ? getKeyMatchScore(item, primaryKey) > 0
      : Boolean(item.isPrimary);
    return {
      ...item,
      isPrimary: isPrim,
      displayOrder: idx + 1
    };
  });

  return [...normalizedPhotos, ...existingNonPhotos.map((item, idx) => {
    if (typeof item === 'string') return item;
    return { ...item, displayOrder: normalizedPhotos.length + idx + 1 };
  })];
}

/**
 * Applies direct live photo reordering (sequence change) and cover photo selection
 * across existing property photos WITHOUT requiring Admin verification / re-audit.
 */
export function applyDirectPhotoPresentationToProperty(existingProp, {
  orderedKeys = [],
  primaryKey = ''
} = {}) {
  if (!existingProp || typeof existingProp !== 'object') {
    throw new Error('Existing property record is required.');
  }

  const allExistingPhotos = [
    ...(Array.isArray(existingProp.media) ? existingProp.media.filter(isPhotoMediaItem) : []),
    ...(Array.isArray(existingProp.publicApprovedMedia) ? existingProp.publicApprovedMedia.filter(isPhotoMediaItem) : []),
    ...(Array.isArray(existingProp.photos) ? existingProp.photos.filter(isPhotoMediaItem) : []),
    ...(Array.isArray(existingProp.pendingReauditData?.media) ? existingProp.pendingReauditData.media.filter(isPhotoMediaItem) : [])
  ];

  const cleanOrderedKeys = (Array.isArray(orderedKeys) ? orderedKeys : []).map((k) => String(k || '').trim()).filter(Boolean);
  const cleanPrimaryKey = String(primaryKey || '').trim();

  if (cleanOrderedKeys.length === 0 && !cleanPrimaryKey) {
    throw new Error('Ordered photo list or cover photo identifier is required.');
  }

  if (cleanOrderedKeys.length > 0) {
    validateKeysAgainstPool(cleanOrderedKeys, allExistingPhotos);
  }
  if (cleanPrimaryKey) {
    validateKeysAgainstPool([cleanPrimaryKey], allExistingPhotos);
  }

  const nextMedia = Array.isArray(existingProp.media)
    ? reorderPhotoCollection(existingProp.media, { orderedKeys: cleanOrderedKeys, primaryKey: cleanPrimaryKey })
    : existingProp.media;

  const nextApprovedMedia = Array.isArray(existingProp.publicApprovedMedia)
    ? reorderPhotoCollection(existingProp.publicApprovedMedia, { orderedKeys: cleanOrderedKeys, primaryKey: cleanPrimaryKey })
    : existingProp.publicApprovedMedia;

  // Build ordered photos array matching updated live/approved order when photos[] exists
  let nextPhotos = existingProp.photos;
  const sourcePhotoObjects = Array.isArray(nextApprovedMedia) && nextApprovedMedia.length > 0
    ? nextApprovedMedia.filter(isPhotoMediaItem)
    : (Array.isArray(nextMedia) ? nextMedia.filter(isPhotoMediaItem) : []);

  if (Array.isArray(existingProp.photos)) {
    if (sourcePhotoObjects.length > 0 && existingProp.photos.every((p) => typeof p === 'string')) {
      nextPhotos = sourcePhotoObjects.map((item) => getMediaItemUrl(item)).filter(Boolean);
    } else {
      nextPhotos = reorderPhotoCollection(existingProp.photos, { orderedKeys: cleanOrderedKeys, primaryKey: cleanPrimaryKey });
    }
  }

  const chosenCover = sourcePhotoObjects.find((item) => typeof item === 'object' && item.isPrimary) || sourcePhotoObjects[0] || null;
  const chosenCoverUrl = chosenCover ? getMediaItemUrl(chosenCover) : '';

  const updated = {
    ...existingProp,
    ...(Array.isArray(nextMedia) ? { media: nextMedia } : {}),
    ...(Array.isArray(nextApprovedMedia) ? { publicApprovedMedia: nextApprovedMedia } : {}),
    ...(Array.isArray(nextPhotos) ? { photos: nextPhotos } : {}),
    updatedAt: new Date().toISOString()
  };

  if (chosenCoverUrl) {
    for (const field of ['coverImage', 'primaryImage', 'thumbnail', 'imageUrl']) {
      if (typeof existingProp[field] === 'string' && existingProp[field].trim().length > 0) {
        updated[field] = chosenCoverUrl;
      }
    }
  }

  if (existingProp.pendingReauditData && typeof existingProp.pendingReauditData === 'object') {
    const nextPendingMedia = Array.isArray(existingProp.pendingReauditData.media)
      ? reorderPhotoCollection(existingProp.pendingReauditData.media, { orderedKeys: cleanOrderedKeys, primaryKey: cleanPrimaryKey })
      : existingProp.pendingReauditData.media;
    let nextPendingPhotos = existingProp.pendingReauditData.photos;
    if (Array.isArray(existingProp.pendingReauditData.photos)) {
      if (Array.isArray(nextPendingMedia) && existingProp.pendingReauditData.photos.every((p) => typeof p === 'string')) {
        nextPendingPhotos = nextPendingMedia.filter(isPhotoMediaItem).map(getMediaItemUrl).filter(Boolean);
      } else {
        nextPendingPhotos = reorderPhotoCollection(existingProp.pendingReauditData.photos, { orderedKeys: cleanOrderedKeys, primaryKey: cleanPrimaryKey });
      }
    }
    updated.pendingReauditData = {
      ...existingProp.pendingReauditData,
      ...(Array.isArray(nextPendingMedia) ? { media: nextPendingMedia } : {}),
      ...(Array.isArray(nextPendingPhotos) ? { photos: nextPendingPhotos } : {})
    };
  }

  return {
    updatedProperty: updated
  };
}
