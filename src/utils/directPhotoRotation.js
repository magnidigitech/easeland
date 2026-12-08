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

