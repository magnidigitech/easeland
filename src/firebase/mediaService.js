import { doc, getDoc, updateDoc, setDoc, serverTimestamp } from 'firebase/firestore';
import { ref, uploadBytesResumable, getDownloadURL, deleteObject } from 'firebase/storage';
import { db, storage } from './config.js';
import { MediaStatus, MediaType } from './schema.js';
import { formatFirestoreError } from './userService.js';

/**
 * Helper to parse YouTube and Google Drive video URLs into embed URLs and metadata
 */
export function parseVideoLink(url) {
  if (!url || typeof url !== 'string') return null;

  const cleanUrl = url.trim();

  // YouTube Patterns: watch?v=, youtu.be/, shorts/, embed/
  const ytMatch = cleanUrl.match(/(?:youtube\.com\/(?:watch\?.*v=|shorts\/|embed\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})/i);
  if (ytMatch && ytMatch[1]) {
    const videoId = ytMatch[1];
    return {
      provider: 'youtube',
      videoId,
      publicUrl: cleanUrl,
      embedUrl: `https://www.youtube.com/embed/${videoId}?rel=0`,
      thumbnailUrl: `https://img.youtube.com/vi/${videoId}/hqdefault.jpg`,
      title: 'YouTube Video'
    };
  }

  // Google Drive Patterns: file/d/{id}/view, open?id={id}
  const driveMatch = cleanUrl.match(/drive\.google\.com\/(?:file\/d\/([a-zA-Z0-9_-]+)|open\?id=([a-zA-Z0-9_-]+))/i);
  if (driveMatch) {
    const fileId = driveMatch[1] || driveMatch[2];
    return {
      provider: 'gdrive',
      fileId,
      publicUrl: cleanUrl,
      embedUrl: `https://drive.google.com/file/d/${fileId}/preview`,
      thumbnailUrl: null,
      title: 'Google Drive Video'
    };
  }

  return null;
}

function isPropertyCurrentlyLive(propData) {
  if (!propData) return false;
  const st = String(propData.status || propData.listingStatus || propData.listing_status || '').toUpperCase();
  return Boolean(
    propData.isAlreadyLive === true ||
    st === 'LIVE' ||
    st === 'APPROVED' ||
    st === 'APPROVED_LIVE' ||
    (propData.isPublished && (propData.isPlatformVerified || String(propData.verificationStatus || '').toUpperCase() === 'PLATFORM VERIFIED')) ||
    propData.hasPendingEdits === true ||
    Boolean(propData.reAuditStatus) ||
    Boolean(propData.pendingReauditData)
  );
}

/**
 * Add external YouTube or Google Drive video link to property media
 */
export async function addPropertyVideoLink(
  propertyId,
  ownerId,
  url,
  {
    mediaType = MediaType.WALKTHROUGH_VIDEO,
    caption = ''
  } = {}
) {
  try {
    if (!propertyId || !url) {
      return { success: false, error: 'Property ID and video link URL are required.' };
    }

    const parsed = parseVideoLink(url);
    if (!parsed) {
      return { success: false, error: 'Invalid link. Please enter a valid YouTube or Google Drive URL.' };
    }

    const propRef = doc(db, 'properties', propertyId);
    let masterMedia = [];
    let propData = {};
    try {
      const snap = await getDoc(propRef);
      if (snap.exists()) {
        propData = snap.data() || {};
        masterMedia = sanitizeMediaArray(propData.media);
      }
    } catch (fsReadErr) {
      console.warn('Firestore property read note prior to video link:', fsReadErr.message);
    }

    if (!propData || Object.keys(propData).length === 0) {
      if (typeof window !== 'undefined') {
        try {
          const pRes = await fetch('/api/properties/' + encodeURIComponent(propertyId));
          if (pRes.ok) {
            const json = await pRes.json();
            if (json.success && json.property) {
              propData = json.property;
              if (Array.isArray(propData.media)) masterMedia = sanitizeMediaArray(propData.media);
            }
          }
        } catch (e) {}
      }
      try {
        const { mockApi } = await import('../services/mockApi.js');
        const pObj = mockApi.getPropertyById(propertyId);
        if (pObj) {
          propData = { ...pObj, ...propData };
          if (Array.isArray(pObj.media) && masterMedia.length === 0) masterMedia = sanitizeMediaArray(pObj.media);
        }
      } catch (e) {}
    }

    const isAlreadyLive = isPropertyCurrentlyLive(propData);

    const mediaId = `med-link-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;

    const newMediaObj = {
      mediaId,
      propertyId,
      ownerId: ownerId || 'anonymous-owner',
      type: mediaType,
      provider: parsed.provider,
      storagePath: `external_link:${parsed.provider}:${parsed.videoId || parsed.fileId}`,
      publicUrl: parsed.publicUrl,
      embedUrl: parsed.embedUrl,
      thumbnailUrl: parsed.thumbnailUrl,
      fileName: `${parsed.title} (${parsed.provider === 'youtube' ? 'YouTube' : 'Google Drive'})`,
      contentType: 'video/external-link',
      fileSize: 0,
      displayOrder: masterMedia.length + 1,
      isPrimary: false,
      caption: caption || '',
      verificationStatus: MediaStatus.PENDING_REVIEW,
      uploadedAt: new Date().toISOString()
    };

    const vUrl = parsed.publicUrl || parsed.embedUrl || parsed.url;

    if (isAlreadyLive) {
      const existingPending = propData.pendingReauditData || propData.pendingEdits || {};
      const basePendingMedia = Array.isArray(existingPending.media)
        ? existingPending.media
        : sanitizeMediaArray(masterMedia);
      const updatedPendingMedia = sanitizeMediaArray([...basePendingMedia, newMediaObj]);

      const pendingPayload = {
        ...existingPending,
        media: updatedPendingMedia,
        videoUrl: vUrl,
        videoLink: vUrl,
        embeddedVideoUrl: parsed.embedUrl || vUrl,
        updatedAt: new Date().toISOString()
      };

      try {
        await setDoc(propRef, {
          hasPendingEdits: true,
          reAuditStatus: 'PENDING_VERIFICATION',
          pendingReauditData: pendingPayload,
          updatedAt: serverTimestamp()
        }, { merge: true });
      } catch (fsErr) {
        console.warn('Firestore video link live staging note:', fsErr.message);
      }

      try {
        const { syncPropertyToPostgres } = await import('./propertyService.js');
        syncPropertyToPostgres({
          propertyId,
          id: propertyId,
          isOwnerDraftEdit: true,
          hasPendingEdits: true,
          reAuditStatus: 'PENDING_VERIFICATION',
          pendingReauditData: pendingPayload
        });
      } catch (e) {}

      try {
        const { mockApi } = await import('../services/mockApi.js');
        const pObj = mockApi.getPropertyById(propertyId);
        if (pObj) {
          pObj.hasPendingEdits = true;
          pObj.reAuditStatus = 'PENDING_VERIFICATION';
          pObj.pendingReauditData = pendingPayload;
        }
      } catch (e) {}

      return { success: true, mediaItem: newMediaObj, stagedForReaudit: true };
    }

    masterMedia.push(newMediaObj);
    masterMedia = sanitizeMediaArray(masterMedia);

    const publicApprovedMedia = masterMedia.filter(
      item => item && item.verificationStatus === MediaStatus.APPROVED
    );

    // 1. Update Firestore (non-blocking)
    try {
      await setDoc(propRef, {
        media: masterMedia,
        videoUrl: vUrl,
        videoLink: vUrl,
        embeddedVideoUrl: parsed.embedUrl || vUrl,
        publicApprovedMedia,
        updatedAt: serverTimestamp()
      }, { merge: true });
    } catch (fsErr) {
      console.warn('Firestore video link sync note:', fsErr.message);
    }

    // 2. Direct Sync to PostgreSQL backend (/api/properties)
    try {
      const { syncPropertyToPostgres } = await import('./propertyService.js');
      syncPropertyToPostgres({
        propertyId,
        id: propertyId,
        videoUrl: vUrl,
        videoLink: vUrl,
        embeddedVideoUrl: parsed.embedUrl || vUrl,
        media: masterMedia
      });
    } catch (e) {}

    // 3. Sync to local memory & browser storage
    try {
      const { mockApi } = await import('../services/mockApi.js');
      const pObj = mockApi.getPropertyById(propertyId);
      if (pObj) {
        pObj.videoUrl = vUrl;
        pObj.videoLink = vUrl;
        pObj.embeddedVideoUrl = parsed.embedUrl || vUrl;
        pObj.media = masterMedia;
      }

      if (typeof window !== 'undefined') {
        const stored = localStorage.getItem(`easeland_media_${propertyId}`) || '[]';
        const parsedStored = JSON.parse(stored);
        localStorage.setItem(`easeland_media_${propertyId}`, JSON.stringify([...parsedStored, newMediaObj]));
      }
    } catch (e) {}

    return { success: true, mediaItem: newMediaObj };
  } catch (error) {
    console.warn('Add video link error:', error);
    return { success: false, error: error.message || 'Failed to attach video link.' };
  }
}

/**
 * Sanitizes media array items to ensure no bloated base64 Data URLs are stored in Firestore
 */
export function sanitizeMediaArray(mediaArray) {
  if (!Array.isArray(mediaArray)) return [];
  return mediaArray.map(item => {
    if (!item) return null;
    if (typeof item === 'string') {
      return item.trim().length > 0 ? item : null;
    }
    let publicUrl = item.publicUrl || item.url || item.mediaUrl || item.embedUrl || '';
    let storagePath = item.storagePath || '';
    if (!publicUrl && !storagePath) {
      return null;
    }
    return {
      ...item,
      publicUrl: publicUrl || '',
      url: publicUrl || '',
      mediaUrl: publicUrl || '',
      storagePath
    };
  }).filter(Boolean);
}

/**
 * Client-side image compression helper (downscales & compresses images to ~200KB-800KB)
 */
export async function compressImageFile(file, maxWidth = 1920, maxHeight = 1080, quality = 0.82) {
  if (!file || !file.type.startsWith('image/')) {
    return file;
  }
  // Skip compression for small files (< 400KB)
  if (file.size < 400 * 1024) {
    return file;
  }

  return new Promise((resolve) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      URL.revokeObjectURL(url);
      let width = img.width;
      let height = img.height;

      if (width > maxWidth || height > maxHeight) {
        if (width / height > maxWidth / maxHeight) {
          height = Math.round((height * maxWidth) / width);
          width = maxWidth;
        } else {
          width = Math.round((width * maxHeight) / height);
          height = maxHeight;
        }
      }

      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0, width, height);

      canvas.toBlob(
        (blob) => {
          if (!blob) {
            resolve(file);
            return;
          }
          const compressedFile = new File([blob], file.name.replace(/\.[^/.]+$/, '.jpg'), {
            type: 'image/jpeg',
            lastModified: Date.now()
          });
          resolve(compressedFile);
        },
        'image/jpeg',
        quality
      );
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(file);
    };
    img.src = url;
  });
}

/**
 * File validation helper for property media uploads
 */
export function validateMediaFile(file, mediaType = MediaType.PHOTO) {
  if (!file) {
    return { valid: false, error: 'No file selected.' };
  }

  const isVideo = mediaType === MediaType.WALKTHROUGH_VIDEO || mediaType === MediaType.DRONE_VIDEO;

  if (isVideo) {
    // Video Validation: Max 100MB, mp4/webm/mov
    const maxVideoBytes = 100 * 1024 * 1024;
    const allowedVideoTypes = ['video/mp4', 'video/webm', 'video/quicktime', 'video/x-matroska'];

    if (file.size > maxVideoBytes) {
      return { valid: false, error: 'Video file size exceeds maximum limit of 100MB.' };
    }
    if (!file.type.startsWith('video/') && !allowedVideoTypes.includes(file.type)) {
      return { valid: false, error: 'Invalid video format. Please upload MP4, WebM, or MOV format.' };
    }
  } else {
    // Photo Validation: Max 10MB, jpeg/png/webp
    const maxPhotoBytes = 10 * 1024 * 1024;
    const allowedPhotoTypes = ['image/jpeg', 'image/png', 'image/webp', 'image/heic'];

    if (file.size > maxPhotoBytes) {
      return { valid: false, error: 'Photo file size exceeds maximum limit of 10MB.' };
    }
    if (!file.type.startsWith('image/') && !allowedPhotoTypes.includes(file.type)) {
      return { valid: false, error: 'Invalid image format. Please upload JPEG, PNG, or WebP image.' };
    }
  }

  return { valid: true };
}

/**
 * Upload property media file to Firebase Storage & update Firestore property record
 */
export async function uploadPropertyMediaFile(
  propertyId,
  ownerId,
  file,
  {
    mediaType = MediaType.PHOTO,
    isPrimary = false,
    caption = '',
    onProgress = null
  } = {}
) {
  try {
    if (!propertyId || !file) {
      return { success: false, error: 'Property ID and file object are required.' };
    }

    const validation = validateMediaFile(file, mediaType);
    if (!validation.valid) {
      return { success: false, error: validation.error };
    }

    const propRef = doc(db, 'properties', propertyId);
    let masterMedia = [];
    let propData = {};

    try {
      const snap = await getDoc(propRef);
      if (snap.exists()) {
        propData = snap.data() || {};
        masterMedia = sanitizeMediaArray(propData.media);
      }
    } catch (fsErr) {
      console.warn('Firestore property read note prior to upload:', fsErr.message);
    }

    if (!propData || Object.keys(propData).length === 0) {
      if (typeof window !== 'undefined') {
        try {
          const pRes = await fetch('/api/properties/' + encodeURIComponent(propertyId));
          if (pRes.ok) {
            const json = await pRes.json();
            if (json.success && json.property) {
              propData = json.property;
              if (Array.isArray(propData.media)) masterMedia = sanitizeMediaArray(propData.media);
            }
          }
        } catch (e) {}
      }
      try {
        const { mockApi } = await import('../services/mockApi.js');
        const pObj = mockApi.getPropertyById(propertyId);
        if (pObj) {
          propData = { ...pObj, ...propData };
          if (Array.isArray(pObj.media) && masterMedia.length === 0) masterMedia = sanitizeMediaArray(pObj.media);
        }
      } catch (e) {}
    }

    const isAlreadyLive = isPropertyCurrentlyLive(propData);

    if (masterMedia.length >= 30) {
      return { success: false, error: 'Maximum 30 media items allowed per property.' };
    }

    // Compress photo on client side for fast upload performance
    let uploadFile = file;
    if (mediaType === MediaType.PHOTO) {
      try {
        uploadFile = await compressImageFile(file);
      } catch (compErr) {
        uploadFile = file;
      }
    }

    // Upload file directly to Hostinger Coolify Storage API (/api/upload)
    const formData = new FormData();
    formData.append('file', uploadFile);
    formData.append('propertyId', propertyId);
    formData.append('ownerId', ownerId || auth.currentUser?.uid || 'anonymous');
    formData.append('mediaType', mediaType);

    const uploadResult = await new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', '/api/upload', true);

      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable && onProgress) {
          const pct = Math.round((e.loaded / e.total) * 100);
          onProgress(Math.min(99, pct));
        }
      };

      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300) {
          try {
            const resp = JSON.parse(xhr.responseText);
            if (resp.success) {
              if (onProgress) onProgress(100);
              resolve(resp);
            } else {
              reject(new Error(resp.error || 'Hostinger storage upload failed.'));
            }
          } catch (e) {
            reject(new Error('Invalid response from storage server.'));
          }
        } else {
          reject(new Error(`Storage server returned error code ${xhr.status}`));
        }
      };

      xhr.onerror = () => reject(new Error('Network error uploading file to Hostinger storage server.'));
      xhr.ontimeout = () => reject(new Error('Upload request timed out.'));
      xhr.timeout = 300000; // 5 minute timeout for large 200MB videos

      xhr.send(formData);
    });

    const mediaId = `med-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
    const downloadUrl = uploadResult.publicUrl;
    const storagePath = uploadResult.relativePath;

    // Enforce single primary cover image in masterMedia
    let updatedMasterMedia = masterMedia.map(item => {
      if (isPrimary && item.type === MediaType.PHOTO) {
        return { ...item, isPrimary: false };
      }
      return item;
    });

    const newMediaObj = {
      mediaId,
      propertyId,
      ownerId: ownerId || 'anonymous-owner',
      type: mediaType,
      storagePath,
      publicUrl: downloadUrl,
      fileName: file.name,
      contentType: uploadFile.type,
      fileSize: uploadFile.size,
      displayOrder: updatedMasterMedia.length + 1,
      isPrimary: mediaType === MediaType.PHOTO ? isPrimary : false,
      caption: caption || '',
      verificationStatus: MediaStatus.PENDING_REVIEW,
      uploadedAt: new Date().toISOString()
    };

    if (isAlreadyLive) {
      // LIVE listing undergoing re-audit edit:
      // STRICT ISOLATION: Root live media and photos MUST NOT be modified!
      // All proposed new photos/videos must be staged ONLY in pendingReauditData.
      const existingPending = propData.pendingReauditData || propData.pendingEdits || {};
      const basePendingMedia = Array.isArray(existingPending.media)
        ? existingPending.media
        : sanitizeMediaArray(masterMedia);

      let updatedPendingMedia = basePendingMedia.map(item => {
        if (isPrimary && item.type === MediaType.PHOTO) {
          return { ...item, isPrimary: false };
        }
        return item;
      });
      updatedPendingMedia.push(newMediaObj);
      updatedPendingMedia = sanitizeMediaArray(updatedPendingMedia);

      const basePendingPhotos = Array.isArray(existingPending.photos)
        ? [...existingPending.photos]
        : (Array.isArray(propData.photos) ? [...propData.photos] : []);

      let updatedPendingPhotos = [...basePendingPhotos];
      if (mediaType === MediaType.PHOTO) {
        const hasIt = updatedPendingPhotos.some(p => {
          const u = typeof p === 'string' ? p : (p.publicUrl || p.url || p.storagePath);
          return u === downloadUrl;
        });
        if (!hasIt) {
          updatedPendingPhotos.push(downloadUrl);
        }
      }

      const pendingPayload = {
        ...existingPending,
        media: updatedPendingMedia,
        photos: updatedPendingPhotos,
        updatedAt: new Date().toISOString()
      };

      if (mediaType === MediaType.WALKTHROUGH_VIDEO || mediaType === MediaType.DRONE_VIDEO) {
        pendingPayload.videoUrl = downloadUrl;
        pendingPayload.videoLink = downloadUrl;
        pendingPayload.embeddedVideoUrl = downloadUrl;
      }

      // Update Firestore staging (does NOT touch root media or root photos)
      try {
        await setDoc(propRef, {
          hasPendingEdits: true,
          reAuditStatus: 'PENDING_VERIFICATION',
          pendingReauditData: pendingPayload,
          updatedAt: serverTimestamp()
        }, { merge: true });
      } catch (fsErr) {
        console.warn('Firestore live reaudit media staging note:', fsErr.message);
      }

      // Sync to PostgreSQL backend
      try {
        const { syncPropertyToPostgres } = await import('./propertyService.js');
        syncPropertyToPostgres({
          propertyId,
          id: propertyId,
          isOwnerDraftEdit: true,
          hasPendingEdits: true,
          reAuditStatus: 'PENDING_VERIFICATION',
          pendingReauditData: pendingPayload
        });
      } catch (e) {}

      // Sync to mockApi
      try {
        const { mockApi } = await import('../services/mockApi.js');
        const pObj = mockApi.getPropertyById(propertyId);
        if (pObj) {
          pObj.hasPendingEdits = true;
          pObj.reAuditStatus = 'PENDING_VERIFICATION';
          pObj.pendingReauditData = pendingPayload;
        }
      } catch (e) {}

      return { success: true, mediaItem: newMediaObj, stagedForReaudit: true };
    }

    updatedMasterMedia.push(newMediaObj);
    updatedMasterMedia = sanitizeMediaArray(updatedMasterMedia);

    const publicApprovedMedia = updatedMasterMedia.filter(
      item => item && item.verificationStatus === MediaStatus.APPROVED
    );

    // Update propertyMediaPrivate safely
    const mediaPrivateRef = doc(db, 'propertyMediaPrivate', propertyId);
    try {
      await setDoc(mediaPrivateRef, {
        propertyId,
        ownerId: ownerId || 'anonymous-owner',
        masterMedia: updatedMasterMedia,
        updatedAt: serverTimestamp()
      }, { merge: true });
    } catch (privErr) {
      // Ignore private doc permission errors
    }

    const updatePayload = {
      media: updatedMasterMedia,
      publicApprovedMedia,
      updatedAt: serverTimestamp()
    };

    if (mediaType === MediaType.WALKTHROUGH_VIDEO || mediaType === MediaType.DRONE_VIDEO) {
      updatePayload.videoUrl = downloadUrl;
      updatePayload.videoLink = downloadUrl;
      updatePayload.embeddedVideoUrl = downloadUrl;
    }

    try {
      await setDoc(propRef, updatePayload, { merge: true });
    } catch (fsErr) {
      console.warn('Firestore media sync note:', fsErr.message);
    }

    // Sync to PostgreSQL & mockApi
    try {
      const { syncPropertyToPostgres } = await import('./propertyService.js');
      syncPropertyToPostgres({
        propertyId,
        id: propertyId,
        media: updatedMasterMedia,
        videoUrl: updatePayload.videoUrl,
        videoLink: updatePayload.videoLink,
        embeddedVideoUrl: updatePayload.embeddedVideoUrl
      });
    } catch (e) {}

    // Instant local backup
    try {
      if (typeof window !== 'undefined') {
        const stored = localStorage.getItem(`easeland_media_${propertyId}`) || '[]';
        const parsed = JSON.parse(stored);
        localStorage.setItem(`easeland_media_${propertyId}`, JSON.stringify([...parsed, newMediaObj]));
      }
    } catch (e) {}

    return { success: true, mediaItem: newMediaObj };
  } catch (error) {
    console.warn('Media upload fallback note:', error);
    return { success: false, error: error.message || 'Upload error' };
  }
}

async function syncUpdatedPropertyClientState(propertyId, updatedProp) {
  if (!updatedProp) return;
  const pIdStr = String(updatedProp.propertyId || updatedProp.id || propertyId);

  try {
    const { mockApi } = await import('../services/mockApi.js');
    mockApi.addProperty(updatedProp, false);
  } catch {}

  if (typeof window !== 'undefined') {
    try {
      if (Array.isArray(updatedProp.media)) {
        localStorage.setItem(`easeland_media_${pIdStr}`, JSON.stringify(updatedProp.media));
      }

      const updateStorageList = (storageKey) => {
        const raw = localStorage.getItem(storageKey);
        if (!raw) return;
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) return;
        const next = parsed.map((p) => {
          if (!p) return p;
          const idMatch = String(p.id || p.propertyId || '') === pIdStr;
          return idMatch ? { ...p, ...updatedProp } : p;
        });
        localStorage.setItem(storageKey, JSON.stringify(next));
      };

      updateStorageList('easeland_properties');
      updateStorageList('easeland_user_properties');

      const rawEditing = sessionStorage.getItem('easeland_editing_property');
      if (rawEditing) {
        const parsedEdit = JSON.parse(rawEditing);
        const editId = String(parsedEdit?.propertyId || parsedEdit?.id || '');
        if (editId === pIdStr) {
          sessionStorage.setItem('easeland_editing_property', JSON.stringify({
            ...parsedEdit,
            ...updatedProp
          }));
        }
      }

      window.dispatchEvent(new CustomEvent('easeland-property-updated', { detail: updatedProp }));
    } catch {}
  }

  try {
    const propRef = doc(db, 'properties', pIdStr);
    await setDoc(propRef, {
      media: updatedProp.media || [],
      ...(Array.isArray(updatedProp.publicApprovedMedia) ? { publicApprovedMedia: updatedProp.publicApprovedMedia } : {}),
      ...(Array.isArray(updatedProp.photos) ? { photos: updatedProp.photos } : {}),
      ...(updatedProp.coverImage ? { coverImage: updatedProp.coverImage } : {}),
      updatedAt: serverTimestamp()
    }, { merge: true });
  } catch {}
}

/**
 * Rotate an EXISTING property photo in-place and publish live directly without needing re-audit verification.
 */
export async function rotatePropertyPhotoDirect(
  propertyId,
  ownerId,
  targetPhoto,
  rotatedFile
) {
  try {
    const targetMediaId = String(targetPhoto?.mediaId || '').trim();
    const targetUrl = String(targetPhoto?.publicUrl || targetPhoto?.url || targetPhoto?.mediaUrl || '').trim();
    if (!propertyId || !rotatedFile || (!targetMediaId && !targetUrl)) {
      return { success: false, error: 'Property ID, target existing photo, and rotated file are required.' };
    }

    let uploadFile = rotatedFile;
    try {
      uploadFile = await compressImageFile(rotatedFile);
    } catch {
      uploadFile = rotatedFile;
    }

    const formData = new FormData();
    formData.append('file', uploadFile);
    formData.append('ownerId', ownerId || '');
    formData.append('targetMediaId', targetMediaId);
    formData.append('targetUrl', targetUrl);

    const res = await fetch('/api/properties/' + encodeURIComponent(propertyId) + '/rotate-photo', {
      method: 'POST',
      body: formData
    });

    let payload = null;
    try {
      payload = await res.json();
    } catch {
      return { success: false, error: `Server returned invalid response (${res.status}).` };
    }

    if (!res.ok || !payload?.success || !payload?.property) {
      return {
        success: false,
        error: payload?.error || `Failed to save rotated photo (${res.status}).`
      };
    }

    await syncUpdatedPropertyClientState(propertyId, payload.property);

    return {
      success: true,
      rotatedDirectLive: true,
      mediaItem: payload.mediaItem,
      property: payload.property
    };
  } catch (error) {
    return { success: false, error: error?.message || 'Failed to rotate photo.' };
  }
}

/**
 * Save existing photo cover selection and display sequence changes directly to the live listing
 * without requiring Admin verification / re-audit.
 */
export async function savePropertyPhotoPresentationDirect(
  propertyId,
  ownerId,
  orderedPhotos = [],
  primaryPhoto = null
) {
  try {
    if (!propertyId) {
      return { success: false, error: 'Property ID is required.' };
    }

    const orderedKeys = (Array.isArray(orderedPhotos) ? orderedPhotos : [])
      .map((p) => String(p?.mediaId || p?.publicUrl || p?.url || p?.mediaUrl || '').trim())
      .filter(Boolean);
    const chosenPrimary = primaryPhoto || (Array.isArray(orderedPhotos) ? orderedPhotos.find((p) => p && p.isPrimary) : null);
    const primaryKey = String(chosenPrimary?.mediaId || chosenPrimary?.publicUrl || chosenPrimary?.url || chosenPrimary?.mediaUrl || '').trim();

    if (orderedKeys.length === 0 && !primaryKey) {
      return { success: false, error: 'No photos available to update.' };
    }

    const res = await fetch('/api/properties/' + encodeURIComponent(propertyId) + '/photos/live-presentation', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ownerId: ownerId || '',
        orderedKeys,
        primaryKey
      })
    });

    let payload = null;
    try {
      payload = await res.json();
    } catch {
      return { success: false, error: `Server returned invalid response (${res.status}).` };
    }

    if (!res.ok || !payload?.success || !payload?.property) {
      return {
        success: false,
        error: payload?.error || `Failed to save cover photo or sequence (${res.status}).`
      };
    }

    await syncUpdatedPropertyClientState(propertyId, payload.property);

    return {
      success: true,
      savedDirectLive: true,
      property: payload.property
    };
  } catch (error) {
    return { success: false, error: error?.message || 'Failed to save cover photo or sequence.' };
  }
}

/**
 * Remove property media item
 */
export async function removePropertyMediaFile(propertyId, ownerId, mediaId) {
  try {
    if (!propertyId || !mediaId) {
      return { success: false, error: 'Property ID and Media ID are required.' };
    }

    const propRef = doc(db, 'properties', propertyId);
    const snap = await getDoc(propRef);
    if (!snap.exists()) {
      return { success: false, error: 'Property listing not found.' };
    }

    const data = snap.data();
    let masterMedia = sanitizeMediaArray(data.media);

    const mediaPrivateRef = doc(db, 'propertyMediaPrivate', propertyId);
    try {
      const pSnap = await getDoc(mediaPrivateRef);
      if (pSnap.exists() && Array.isArray(pSnap.data().masterMedia)) {
        masterMedia = sanitizeMediaArray(pSnap.data().masterMedia);
      }
    } catch (e) {}

    const targetItem = masterMedia.find(item => item.mediaId === mediaId);
    if (!targetItem) {
      return { success: false, error: 'Media item not found.' };
    }

    // Delete file object from Storage if applicable
    if (targetItem.storagePath && !targetItem.storagePath.startsWith('data:')) {
      try {
        const fileRef = ref(storage, targetItem.storagePath);
        await deleteObject(fileRef);
      } catch (err) {}
    }

    const updatedMasterMedia = sanitizeMediaArray(masterMedia.filter(item => item.mediaId !== mediaId));
    const publicApprovedMedia = updatedMasterMedia.filter(
      item => item && item.verificationStatus === MediaStatus.APPROVED
    );

    try {
      await setDoc(mediaPrivateRef, {
        propertyId,
        ownerId: ownerId || data.ownerId || 'anonymous-owner',
        masterMedia: updatedMasterMedia,
        updatedAt: serverTimestamp()
      }, { merge: true });
    } catch (privErr) {}

    await updateDoc(propRef, {
      media: updatedMasterMedia,
      publicApprovedMedia,
      updatedAt: serverTimestamp()
    });

    return { success: true };
  } catch (error) {
    return { success: false, error: formatFirestoreError(error) };
  }
}

/**
 * Update media display ordering
 */
export async function updatePropertyMediaOrder(propertyId, ownerId, reorderedMediaList) {
  try {
    if (!propertyId || !Array.isArray(reorderedMediaList)) {
      return { success: false, error: 'Property ID and media list array are required.' };
    }

    const propRef = doc(db, 'properties', propertyId);
    const snap = await getDoc(propRef);
    if (!snap.exists()) {
      return { success: false, error: 'Property not found.' };
    }

    const data = snap.data();
    const updatedMasterMedia = sanitizeMediaArray(
      reorderedMediaList.map((item, idx) => ({
        ...item,
        displayOrder: idx + 1
      }))
    );

    const publicApprovedMedia = updatedMasterMedia.filter(
      item => item && item.verificationStatus === MediaStatus.APPROVED
    );

    const mediaPrivateRef = doc(db, 'propertyMediaPrivate', propertyId);
    try {
      await setDoc(mediaPrivateRef, {
        propertyId,
        ownerId: ownerId || data.ownerId || 'anonymous-owner',
        masterMedia: updatedMasterMedia,
        updatedAt: serverTimestamp()
      }, { merge: true });
    } catch (privErr) {}

    await updateDoc(propRef, {
      media: updatedMasterMedia,
      publicApprovedMedia,
      updatedAt: serverTimestamp()
    });

    return { success: true };
  } catch (error) {
    return { success: false, error: formatFirestoreError(error) };
  }
}

/**
 * Set target photo as primary cover image
 */
export async function setPrimaryPropertyPhoto(propertyId, ownerId, mediaId) {
  try {
    if (!propertyId || !mediaId) {
      return { success: false, error: 'Property ID and Media ID are required.' };
    }

    const propRef = doc(db, 'properties', propertyId);
    const snap = await getDoc(propRef);
    if (!snap.exists()) {
      return { success: false, error: 'Property not found.' };
    }

    const data = snap.data();
    let masterMedia = sanitizeMediaArray(data.media);

    const mediaPrivateRef = doc(db, 'propertyMediaPrivate', propertyId);
    try {
      const pSnap = await getDoc(mediaPrivateRef);
      if (pSnap.exists() && Array.isArray(pSnap.data().masterMedia)) {
        masterMedia = sanitizeMediaArray(pSnap.data().masterMedia);
      }
    } catch (e) {}

    const updatedMasterMedia = sanitizeMediaArray(
      masterMedia.map(item => {
        if (item.type === MediaType.PHOTO) {
          return {
            ...item,
            isPrimary: item.mediaId === mediaId
          };
        }
        return item;
      })
    );

    const publicApprovedMedia = updatedMasterMedia.filter(
      item => item && item.verificationStatus === MediaStatus.APPROVED
    );

    try {
      await setDoc(mediaPrivateRef, {
        propertyId,
        ownerId: ownerId || data.ownerId || 'anonymous-owner',
        masterMedia: updatedMasterMedia,
        updatedAt: serverTimestamp()
      }, { merge: true });
    } catch (privErr) {}

    await updateDoc(propRef, {
      media: updatedMasterMedia,
      publicApprovedMedia,
      updatedAt: serverTimestamp()
    });

    return { success: true };
  } catch (error) {
    return { success: false, error: formatFirestoreError(error) };
  }
}
