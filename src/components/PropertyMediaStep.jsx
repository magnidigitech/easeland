import React, { useState, useEffect } from 'react';
import {
  Camera,
  Video,
  Upload,
  Trash2,
  Star,
  ArrowLeft,
  ArrowRight,
  RefreshCw,
  CheckCircle2,
  AlertCircle,
  Film,
  Link as LinkIcon,
  PlusCircle,
  ExternalLink,
  Youtube,
  GripVertical,
  Move,
  RotateCcw,
  RotateCw,
  Save,
  X
} from 'lucide-react';
import { MediaType } from '../firebase/schema.js';
import {
  uploadPropertyMediaFile,
  rotatePropertyPhotoDirect,
  savePropertyPhotoPresentationDirect,
  removePropertyMediaFile,
  updatePropertyMediaOrder,
  addPropertyVideoLink
} from '../firebase/mediaService.js';
import {
  normalizeRotationDegrees,
  rotateImageFile,
  stepRotationDegrees
} from '../utils/imageRotation.js';

export default function PropertyMediaStep({
  propertyId,
  ownerId,
  mediaList = [],
  isAlreadyLive = false,
  onUpdateMedia,
  onRotatePhotoDirect,
  flushRotationsRef
}) {
  const [internalMedia, setInternalMedia] = useState(mediaList || []);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [selectedVideoCategory, setSelectedVideoCategory] = useState(MediaType.WALKTHROUGH_VIDEO);
  const [videoLinkInput, setVideoLinkInput] = useState('');
  const [linkingVideo, setLinkingVideo] = useState(false);

  const [errorMsg, setErrorMsg] = useState(null);
  const [successMsg, setSuccessMsg] = useState(null);
  const [pendingPhotos, setPendingPhotos] = useState([]);
  const [rotatingPhotoId, setRotatingPhotoId] = useState(null);
  const [savingAllRotations, setSavingAllRotations] = useState(false);
  const [pendingCardRotations, setPendingCardRotations] = useState({});
  const [pendingCoverOrOrder, setPendingCoverOrOrder] = useState(false);
  const pendingPhotosRef = React.useRef([]);

  useEffect(() => {
    pendingPhotosRef.current = pendingPhotos;
  }, [pendingPhotos]);

  // Drag & Drop State
  const [draggedPhotoIndex, setDraggedPhotoIndex] = useState(null);
  const [dragOverPhotoIndex, setDragOverPhotoIndex] = useState(null);
  const [draggedVideoIndex, setDraggedVideoIndex] = useState(null);
  const [dragOverVideoIndex, setDragOverVideoIndex] = useState(null);

  // Sync internal state when parent props update
  useEffect(() => {
    if (Array.isArray(mediaList)) {
      setInternalMedia(mediaList);
    }
  }, [mediaList]);

  useEffect(() => {
    return () => {
      pendingPhotosRef.current.forEach((item) => {
        if (item?.previewUrl) URL.revokeObjectURL(item.previewUrl);
      });
    };
  }, []);

  // Filter photos and videos from internal state
  const photos = internalMedia.filter(item => item && item.type === MediaType.PHOTO);
  const videos = internalMedia.filter(
    item => item && (item.type === MediaType.WALKTHROUGH_VIDEO || item.type === MediaType.DRONE_VIDEO)
  );

  // Open Pre-Upload Review & Rotate Modal when files are selected
  const handlePhotoUpload = (e) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (files.length === 0) return;
    if (!propertyId) {
      setErrorMsg('Please complete step 1 (Basic Details) before uploading property media.');
      return;
    }

    setErrorMsg(null);
    const queued = files.map((file, idx) => ({
      id: `pending-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 7)}`,
      file,
      previewUrl: URL.createObjectURL(file),
      rotation: 0
    }));
    setPendingPhotos(queued);
  };

  const handleRotatePendingPhoto = (pendingId, deltaDeg) => {
    setPendingPhotos((prev) =>
      prev.map((item) =>
        item.id === pendingId
          ? { ...item, rotation: stepRotationDegrees(item.rotation, deltaDeg) }
          : item
      )
    );
  };

  const handleRemovePendingPhoto = (pendingId) => {
    setPendingPhotos((prev) => {
      const target = prev.find((item) => item.id === pendingId);
      if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl);
      return prev.filter((item) => item.id !== pendingId);
    });
  };

  const handleCancelPendingPhotos = () => {
    pendingPhotos.forEach((item) => {
      if (item?.previewUrl) URL.revokeObjectURL(item.previewUrl);
    });
    setPendingPhotos([]);
  };

  const handleConfirmPendingPhotosUpload = async () => {
    if (pendingPhotos.length === 0 || uploading) return;
    const queueSnapshot = [...pendingPhotos];
    setUploading(true);
    setErrorMsg(null);
    setUploadProgress(0);

    try {
      const newlyAdded = [];
      for (let i = 0; i < queueSnapshot.length; i++) {
        const item = queueSnapshot[i];
        const isFirstPhoto = photos.length === 0 && i === 0;
        const readyFile = await rotateImageFile(item.file, item.rotation, item.file.name);

        const result = await uploadPropertyMediaFile(propertyId, ownerId, readyFile, {
          mediaType: MediaType.PHOTO,
          isPrimary: isFirstPhoto,
          onProgress: (pct) => setUploadProgress(pct)
        });

        if (result.success && result.mediaItem) {
          newlyAdded.push(result.mediaItem);
        } else if (!result.success) {
          setErrorMsg(`Failed to upload ${item.file.name}: ${result.error || 'Upload error'}`);
          return;
        }
      }

      const nextMedia = [...internalMedia, ...newlyAdded];
      setInternalMedia(nextMedia);
      setSuccessMsg('Photo(s) uploaded successfully.');
      setTimeout(() => setSuccessMsg(null), 3000);
      if (onUpdateMedia) onUpdateMedia(nextMedia);
      handleCancelPendingPhotos();
    } catch (err) {
      setErrorMsg(`Upload failed: ${err.message || 'Network error'}`);
    } finally {
      setUploading(false);
      setUploadProgress(0);
    }
  };

  const getPhotoKey = (photo, idx) => String(photo?.mediaId || photo?.publicUrl || photo?.url || idx);

  const resolveSameOriginFetchUrl = (rawUrl) => {
    const trimmed = String(rawUrl || '').trim();
    if (!trimmed) return '';
    return trimmed.replace(/^https?:\/\/(?:www\.)?easeland\.in(\/uploads\/)/i, '$1');
  };

  // Preview rotation on card cleanly before saving live once (avoids multi-pass JPEG recompression)
  const handleStepCardRotation = (photo, idx, deltaDeg = 90) => {
    const key = getPhotoKey(photo, idx);
    setErrorMsg(null);
    setPendingCardRotations((prev) => {
      const nextAngle = normalizeRotationDegrees(stepRotationDegrees(prev[key] || 0, deltaDeg));
      if (nextAngle === 0) {
        const copy = { ...prev };
        delete copy[key];
        return copy;
      }
      return { ...prev, [key]: nextAngle };
    });
  };

  const handleResetCardRotation = (photo, idx) => {
    const key = getPhotoKey(photo, idx);
    setPendingCardRotations((prev) => {
      if (!(key in prev)) return prev;
      const copy = { ...prev };
      delete copy[key];
      return copy;
    });
  };

  const saveSingleRotatedPhoto = async (photo, key, angleDeg, currentMediaSnapshot) => {
    const sourceUrl = photo?.publicUrl || photo?.url;
    if (!propertyId || !sourceUrl || !angleDeg) {
      return { success: false, error: 'Invalid photo target or rotation angle.' };
    }

    const fetchUrl = resolveSameOriginFetchUrl(sourceUrl);
    const res = await fetch(fetchUrl);
    if (!res.ok) {
      throw new Error('Could not load photo for rotation.');
    }
    const blob = await res.blob();
    const rotatedFile = await rotateImageFile(blob, angleDeg, photo.fileName || 'property-photo.jpg');

    const directRes = await rotatePropertyPhotoDirect(propertyId, ownerId, photo, rotatedFile);
    if (!directRes.success || !directRes.mediaItem) {
      throw new Error(directRes.error || 'Failed to save rotated photo.');
    }

    const nextMedia = currentMediaSnapshot.map((m, idx) => {
      const mKey = getPhotoKey(m, idx);
      if (m && (mKey === key || (photo.mediaId && m.mediaId === photo.mediaId))) {
        return { ...directRes.mediaItem, isPrimary: Boolean(photo.isPrimary) };
      }
      return m;
    });

    return {
      success: true,
      nextMedia,
      updatedProperty: directRes.property
    };
  };

  // Persist a single photo's preview rotation live directly without requiring Admin verification
  const handleSaveCardRotationLive = async (photo, idx) => {
    const key = getPhotoKey(photo, idx);
    const angleDeg = normalizeRotationDegrees(pendingCardRotations[key] || 0);
    if (!angleDeg || rotatingPhotoId || savingAllRotations || uploading) return;

    setRotatingPhotoId(key);
    setErrorMsg(null);

    try {
      const saved = await saveSingleRotatedPhoto(photo, key, angleDeg, internalMedia);
      setInternalMedia(saved.nextMedia);
      setPendingCardRotations((prev) => {
        const copy = { ...prev };
        delete copy[key];
        return copy;
      });
      if (onRotatePhotoDirect) {
        onRotatePhotoDirect(saved.nextMedia, saved.updatedProperty);
      } else if (onUpdateMedia) {
        onUpdateMedia(saved.nextMedia);
      }
      setSuccessMsg(
        isAlreadyLive
          ? 'Photo rotated and saved live directly (no admin verification required).'
          : 'Photo rotated and saved cleanly.'
      );
      setTimeout(() => setSuccessMsg(null), 4000);
    } catch (err) {
      setErrorMsg(err?.message || 'Unable to save rotated photo.');
    } finally {
      setRotatingPhotoId(null);
    }
  };

  // Persist all pending photo adjustments (rotated pixels + cover selection + image sequence) directly live
  const handleSavePhotoPresentationLive = async (forceSave = false) => {
    const rotationEntries = photos
      .map((photo, idx) => {
        const key = getPhotoKey(photo, idx);
        const angleDeg = normalizeRotationDegrees(pendingCardRotations[key] || 0);
        return { photo, key, angleDeg };
      })
      .filter((entry) => entry.angleDeg !== 0);

    const hasPresentationPending = pendingCoverOrOrder || rotationEntries.length > 0 || forceSave === true;
    if (!hasPresentationPending) {
      return { rotatedCount: 0, savedPresentation: false, ok: true };
    }
    if (rotatingPhotoId || savingAllRotations || uploading) {
      return { rotatedCount: 0, savedPresentation: false, ok: false };
    }

    setSavingAllRotations(true);
    setErrorMsg(null);

    let workingMedia = [...internalMedia];
    let latestProperty = null;
    let rotatedCount = 0;

    try {
      for (const entry of rotationEntries) {
        setRotatingPhotoId(entry.key);
        const saved = await saveSingleRotatedPhoto(entry.photo, entry.key, entry.angleDeg, workingMedia);
        workingMedia = saved.nextMedia;
        latestProperty = saved.updatedProperty;
        rotatedCount += 1;

        setInternalMedia(workingMedia);
        setPendingCardRotations((prev) => {
          const copy = { ...prev };
          delete copy[entry.key];
          return copy;
        });
      }

      const workingPhotos = workingMedia.filter((item) => item && item.type === MediaType.PHOTO);
      const chosenPrimary = workingPhotos.find((p) => p && p.isPrimary) || workingPhotos[0] || null;

      if (workingPhotos.length > 0 && (pendingCoverOrOrder || forceSave === true || rotatedCount > 0)) {
        const presRes = await savePropertyPhotoPresentationDirect(
          propertyId,
          ownerId,
          workingPhotos,
          chosenPrimary
        );
        if (!presRes.success) {
          throw new Error(presRes.error || 'Failed to save cover photo or sequence live.');
        }
        latestProperty = presRes.property;
        if (Array.isArray(latestProperty?.media) && latestProperty.media.length > 0) {
          workingMedia = latestProperty.media;
          setInternalMedia(workingMedia);
        }
      }

      setPendingCoverOrOrder(false);

      if (onRotatePhotoDirect) {
        onRotatePhotoDirect(workingMedia, latestProperty);
      } else if (onUpdateMedia) {
        onUpdateMedia(workingMedia);
      }

      setSuccessMsg(
        isAlreadyLive
          ? 'Saved directly live! Cover photo, rotations & image sequence updated without admin verification.'
          : 'Photo cover, rotations & sequence saved cleanly.'
      );
      setTimeout(() => setSuccessMsg(null), 4500);
      return { rotatedCount, savedPresentation: true, ok: true };
    } catch (err) {
      setErrorMsg(err?.message || 'Unable to save photo changes live.');
      return { rotatedCount, savedPresentation: false, ok: false, error: err?.message };
    } finally {
      setRotatingPhotoId(null);
      setSavingAllRotations(false);
    }
  };

  useEffect(() => {
    if (!flushRotationsRef) return undefined;
    flushRotationsRef.current = () => handleSavePhotoPresentationLive(false);
    return () => {
      flushRotationsRef.current = null;
    };
  });

  // Video Upload Handler
  const handleVideoUpload = async (e) => {
    const files = Array.from(e.target.files || []);
    if (files.length === 0) return;
    if (!propertyId) {
      setErrorMsg('Please complete step 1 (Basic Details) before uploading property media.');
      return;
    }

    setUploading(true);
    setErrorMsg(null);
    setUploadProgress(0);

    try {
      const newlyAdded = [];
      for (let i = 0; i < files.length; i++) {
        const file = files[i];

        const result = await uploadPropertyMediaFile(propertyId, ownerId, file, {
          mediaType: selectedVideoCategory,
          onProgress: (pct) => setUploadProgress(pct)
        });

        if (result.success && result.mediaItem) {
          newlyAdded.push(result.mediaItem);
        } else if (!result.success) {
          setErrorMsg(`Failed to upload video ${file.name}: ${result.error || 'Upload error'}`);
          return;
        }
      }

      const nextMedia = [...internalMedia, ...newlyAdded];
      setInternalMedia(nextMedia);
      setSuccessMsg('Video uploaded successfully.');
      setTimeout(() => setSuccessMsg(null), 3000);
      if (onUpdateMedia) onUpdateMedia(nextMedia);
    } catch (err) {
      setErrorMsg(`Video upload failed: ${err.message || 'Network error'}`);
    } finally {
      setUploading(false);
      setUploadProgress(0);
    }
  };

  // Video Link Handler (YouTube or Google Drive)
  const handleAddVideoLink = async () => {
    if (!videoLinkInput || !videoLinkInput.trim()) return;
    if (!propertyId) {
      setErrorMsg('Please complete step 1 (Basic Details) before attaching video links.');
      return;
    }

    setLinkingVideo(true);
    setErrorMsg(null);

    try {
      const result = await addPropertyVideoLink(propertyId, ownerId, videoLinkInput.trim(), {
        mediaType: selectedVideoCategory
      });

      if (result.success && result.mediaItem) {
        const nextMedia = [...internalMedia, result.mediaItem];
        setInternalMedia(nextMedia);
        setVideoLinkInput('');
        setSuccessMsg('Video link attached successfully.');
        setTimeout(() => setSuccessMsg(null), 3000);
        if (onUpdateMedia) onUpdateMedia(nextMedia);
      } else {
        setErrorMsg(result.error || 'Failed to attach video link.');
      }
    } catch (err) {
      setErrorMsg(`Link error: ${err.message}`);
    } finally {
      setLinkingVideo(false);
    }
  };

  // Remove Media Handler
  const handleRemoveMedia = async (mediaId) => {
    if (!propertyId || !mediaId) return;
    setErrorMsg(null);
    const nextMedia = internalMedia.filter(m => m.mediaId !== mediaId);
    setInternalMedia(nextMedia);
    if (onUpdateMedia) onUpdateMedia(nextMedia);

    const res = await removePropertyMediaFile(propertyId, ownerId, mediaId);
    if (res.success) {
      setSuccessMsg('Media item removed.');
      setTimeout(() => setSuccessMsg(null), 3000);
    } else {
      setErrorMsg(res.error);
    }
  };

  // Set Primary Photo Handler (staged locally until user clicks Save Changes Live / Save)
  const handleSetPrimary = (targetKeyOrId) => {
    if (!targetKeyOrId) return;
    setErrorMsg(null);
    let photoCounter = -1;
    const nextMedia = internalMedia.map((m) => {
      if (!m || m.type !== MediaType.PHOTO) return m;
      photoCounter += 1;
      const itemKey = getPhotoKey(m, photoCounter);
      const isMatch = itemKey === String(targetKeyOrId) || (m.mediaId && m.mediaId === targetKeyOrId);
      return {
        ...m,
        isPrimary: Boolean(isMatch)
      };
    });
    setInternalMedia(nextMedia);
    setPendingCoverOrOrder(true);
    if (onRotatePhotoDirect) {
      onRotatePhotoDirect(nextMedia);
    } else if (onUpdateMedia) {
      onUpdateMedia(nextMedia);
    }
  };

  // Single-Step Move Photo Order Handler (Left / Right)
  const handleMovePhoto = (index, direction) => {
    const targetIndex = index + direction;
    if (targetIndex < 0 || targetIndex >= photos.length) return;
    handlePhotoDrop(index, targetIndex);
  };

  // Drag & Drop Photo Reorder Handler (staged cleanly until Save Changes Live / Save)
  const handlePhotoDrop = (fromIdx, toIdx) => {
    if (fromIdx === null || toIdx === null || fromIdx === toIdx) return;
    const newPhotos = [...photos];
    const [draggedItem] = newPhotos.splice(fromIdx, 1);
    newPhotos.splice(toIdx, 0, draggedItem);

    const nonPhotos = internalMedia.filter(m => m.type !== MediaType.PHOTO);
    const combined = [...newPhotos, ...nonPhotos];
    setInternalMedia(combined);
    setPendingCoverOrOrder(true);
    setDraggedPhotoIndex(null);
    setDragOverPhotoIndex(null);

    if (onRotatePhotoDirect) {
      onRotatePhotoDirect(combined);
    } else if (onUpdateMedia) {
      onUpdateMedia(combined);
    }
  };

  // Single-Step Move Video Order Handler (Left / Right)
  const handleMoveVideo = async (index, direction) => {
    const targetIndex = index + direction;
    if (targetIndex < 0 || targetIndex >= videos.length) return;
    handleVideoDrop(index, targetIndex);
  };

  // Drag & Drop Video Reorder Handler
  const handleVideoDrop = async (fromIdx, toIdx) => {
    if (fromIdx === null || toIdx === null || fromIdx === toIdx) return;
    const newVideos = [...videos];
    const [draggedItem] = newVideos.splice(fromIdx, 1);
    newVideos.splice(toIdx, 0, draggedItem);

    const nonVideos = internalMedia.filter(
      m => m.type !== MediaType.WALKTHROUGH_VIDEO && m.type !== MediaType.DRONE_VIDEO
    );
    const combined = [...nonVideos, ...newVideos];
    setInternalMedia(combined);
    if (onUpdateMedia) onUpdateMedia(combined);

    setDraggedVideoIndex(null);
    setDragOverVideoIndex(null);

    if (propertyId) {
      await updatePropertyMediaOrder(propertyId, ownerId, combined);
    }
  };

  return (
    <div className="space-y-6">
      {/* HEADER */}
      <div className="pb-3 border-b border-gray-100 flex items-center justify-between">
        <div>
          <h3 className="text-lg font-extrabold text-brand-charcoal flex items-center gap-2">
            <Camera className="w-5 h-5 text-brand-yellow" />
            <span>Property Photos & Walkthrough Videos</span>
          </h3>
          <p className="text-xs text-gray-500 font-medium mt-0.5">
            Attach high-quality photos, walkthrough videos, or drone aerial footage. Drag and drop media cards to reorder display sequence.
          </p>
        </div>
      </div>

      {/* ALERT & SUCCESS MESSAGES */}
      {errorMsg && (
        <div className="p-3 bg-red-50 border border-red-200 text-red-700 text-xs font-semibold rounded-xl flex items-center gap-2 shadow-sm">
          <AlertCircle className="w-4 h-4 text-red-600 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {successMsg && (
        <div className="p-3 bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-semibold rounded-xl flex items-center gap-2 shadow-sm">
          <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
          <span>{successMsg}</span>
        </div>
      )}

      {/* UPLOADING PROGRESS BAR */}
      {uploading && (
        <div className="p-4 bg-amber-500/10 border border-amber-500/30 rounded-2xl space-y-2">
          <div className="flex items-center justify-between text-xs font-bold text-brand-charcoal">
            <span className="flex items-center gap-2">
              <RefreshCw className="w-4 h-4 text-brand-yellow animate-spin" />
              <span>Processing and uploading media file...</span>
            </span>
            <span>{uploadProgress}%</span>
          </div>
          <div className="w-full bg-gray-200 h-2 rounded-full overflow-hidden">
            <div
              className="bg-brand-yellow h-full transition-all duration-300"
              style={{ width: `${uploadProgress}%` }}
            />
          </div>
        </div>
      )}

      {/* SECTION 1: PROPERTY PHOTOS */}
      <div className="bg-gray-50/70 p-5 rounded-2xl border border-gray-200 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h4 className="text-xs font-black uppercase tracking-wider text-gray-800 flex items-center gap-2">
              <Camera className="w-4 h-4 text-brand-yellow shrink-0" />
              <span>Property Photos</span>
              <span className="text-gray-500 font-bold font-mono">({photos.length} uploaded)</span>
            </h4>
            <span className="text-[11px] text-gray-500 font-medium block mt-0.5">
              Max 10MB per photo (JPEG, PNG, WebP). Drag cards or use arrows to reposition. Designated primary photo serves as cover.
            </span>
          </div>

          <label className="cursor-pointer bg-brand-yellow hover:bg-brand-yellowHover text-brand-charcoal font-extrabold text-xs px-4 py-2.5 rounded-xl shadow-sm flex items-center justify-center gap-2 shrink-0 self-start sm:self-auto w-full sm:w-auto transition-all">
            <Upload className="w-4 h-4" />
            <span>Upload Photos</span>
            <input
              type="file"
              accept="image/jpeg,image/png,image/webp"
              multiple
              disabled={uploading}
              onChange={handlePhotoUpload}
              className="hidden"
            />
          </label>
        </div>

        {/* EXPLICIT COVER PHOTO SELECTION BAR */}
        {photos.length > 1 && (
          <div className="p-3.5 bg-amber-50/90 border border-amber-300/80 rounded-xl flex flex-col md:flex-row items-start md:items-center justify-between gap-3 shadow-sm overflow-hidden">
            <div className="flex items-start sm:items-center gap-2.5 min-w-0 flex-1">
              <Star className="w-4.5 h-4.5 text-amber-600 fill-amber-500 shrink-0 mt-0.5 sm:mt-0" />
              <div className="min-w-0">
                <span className="block text-xs font-extrabold text-amber-950">Cover Photo Selection</span>
                <span className="block text-[11px] text-amber-800 font-medium leading-snug">
                  Choose which image appears as the main thumbnail on property cards and search results.
                </span>
              </div>
            </div>

            <div className="flex flex-col sm:flex-row sm:items-center gap-1.5 sm:gap-2 w-full md:w-auto shrink-0 min-w-0 max-w-full">
              <span className="text-xs font-bold text-amber-900 shrink-0">Selected Cover:</span>
              <select
                value={(() => {
                  const primaryIdx = photos.findIndex(p => p.isPrimary);
                  const targetIdx = primaryIdx >= 0 ? primaryIdx : 0;
                  return photos[targetIdx] ? getPhotoKey(photos[targetIdx], targetIdx) : '';
                })()}
                onChange={(e) => handleSetPrimary(e.target.value)}
                className="w-full md:w-auto min-w-0 max-w-full p-2 bg-white border border-amber-300 rounded-lg text-xs font-extrabold text-slate-900 focus:ring-2 focus:ring-amber-500 focus:outline-none cursor-pointer shadow-sm"
              >
                {photos.map((photo, idx) => (
                  <option key={photo.mediaId || idx} value={getPhotoKey(photo, idx)}>
                    Photo #{idx + 1} {photo.isPrimary ? '★ (Cover Photo)' : ''}
                  </option>
                ))}
              </select>
            </div>
          </div>
        )}

        {/* DIRECT LIVE EXCEPTION NOTICE (ROTATE / SET COVER / SEQUENCE CHANGE) & SAVE BAR */}
        {isAlreadyLive && (
          <div className="p-3 bg-emerald-50/80 border border-emerald-200 rounded-xl text-[11px] font-semibold text-emerald-900 flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            <span>
              <strong>Direct Live Exception:</strong> <strong>Set Cover</strong>, <strong>Rotate Image</strong>, and <strong>Sequence Change</strong> can be saved directly to your live listing without admin verification. Uploading new photos or deleting media still goes through verification.
            </span>
          </div>
        )}

        {(pendingCoverOrOrder || Object.keys(pendingCardRotations).length > 0) && (
          <div className="p-3.5 bg-emerald-600 text-white rounded-xl shadow-md flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="text-xs font-bold flex items-center gap-2">
              <Save className={`w-4 h-4 text-amber-300 shrink-0 ${savingAllRotations ? 'animate-pulse' : ''}`} />
              <span>
                Unsaved photo updates ({[
                  Object.keys(pendingCardRotations).length > 0 ? `${Object.keys(pendingCardRotations).length} rotated` : null,
                  pendingCoverOrOrder ? 'cover / order updated' : null
                ].filter(Boolean).join(' & ')}) ready to save live without verification.
              </span>
            </div>
            <button
              type="button"
              disabled={savingAllRotations || Boolean(rotatingPhotoId) || uploading}
              onClick={() => handleSavePhotoPresentationLive(false)}
              className="px-4 py-2 rounded-lg bg-brand-yellow hover:bg-brand-yellowHover text-slate-950 font-black text-xs shadow-sm shrink-0 cursor-pointer disabled:opacity-50 flex items-center justify-center gap-1.5"
            >
              <Save className="w-3.5 h-3.5" />
              <span>{savingAllRotations ? 'Saving Live...' : 'Save Changes Live'}</span>
            </button>
          </div>
        )}

        {/* PHOTO GRID WITH DRAG & DROP REPOSITIONING */}
        {photos.length > 0 ? (
          <div className="space-y-2">
            <div className="flex items-center justify-between text-[11px] font-bold text-gray-500 px-1">
              <span className="flex items-center gap-1">
                <Move className="w-3.5 h-3.5 text-amber-500" />
                <span>Drag photo cards to reorder display sequence</span>
              </span>
              <span>{photos.length} item{photos.length === 1 ? '' : 's'}</span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
              {photos.map((photo, idx) => {
                const isDragging = draggedPhotoIndex === idx;
                const isDragOver = dragOverPhotoIndex === idx;
                const photoKey = getPhotoKey(photo, idx);
                const pendingDeg = normalizeRotationDegrees(pendingCardRotations[photoKey] || 0);
                const isQuarter = pendingDeg === 90 || pendingDeg === 270;
                const isSavingThisPhoto = rotatingPhotoId === photoKey;

                return (
                  <div
                    key={photo.mediaId || idx}
                    draggable
                    onDragStart={(e) => {
                      e.dataTransfer.setData('text/plain', String(idx));
                      setDraggedPhotoIndex(idx);
                    }}
                    onDragOver={(e) => {
                      e.preventDefault();
                      if (dragOverPhotoIndex !== idx) setDragOverPhotoIndex(idx);
                    }}
                    onDragLeave={() => setDragOverPhotoIndex(null)}
                    onDrop={(e) => {
                      e.preventDefault();
                      const fromIdx = Number(e.dataTransfer.getData('text/plain'));
                      handlePhotoDrop(fromIdx, idx);
                    }}
                    className={`relative group bg-white rounded-xl border-2 transition-all cursor-grab active:cursor-grabbing overflow-hidden flex flex-col justify-between ${
                      isDragging
                        ? 'opacity-40 border-dashed border-amber-500 scale-95'
                        : isDragOver
                        ? 'border-amber-500 ring-4 ring-amber-200 bg-amber-50 scale-[1.02] shadow-lg'
                        : pendingDeg !== 0
                        ? 'border-emerald-500 ring-2 ring-emerald-100 shadow-md'
                        : photo.isPrimary
                        ? 'border-amber-400 ring-2 ring-amber-100 shadow-md'
                        : 'border-gray-200 hover:border-amber-300 hover:shadow-md'
                    }`}
                  >
                    {/* Top Drag Handle & Cover Badge Overlay */}
                    <div className="relative aspect-video bg-slate-900 overflow-hidden group/img flex items-center justify-center">
                      <img
                        src={photo.publicUrl || photo.url}
                        alt={photo.fileName || `Photo #${idx + 1}`}
                        style={
                          pendingDeg !== 0
                            ? {
                                transform: `rotate(${pendingDeg}deg)`,
                                transition: 'transform 0.2s ease-out',
                                maxWidth: isQuarter ? '56%' : '100%',
                                maxHeight: '100%'
                              }
                            : undefined
                        }
                        className="w-full h-full object-contain group-hover/img:scale-105 transition-transform duration-300 pointer-events-none"
                      />

                      {/* Drag Handle Icon */}
                      <div
                        className="absolute top-1.5 right-1.5 bg-black/60 backdrop-blur-sm text-white p-1 rounded-md shadow opacity-80 group-hover:opacity-100 transition-opacity flex items-center justify-center cursor-grab"
                        title="Drag to reposition"
                      >
                        <GripVertical className="w-3.5 h-3.5 text-amber-400" />
                      </div>

                      {/* Cover Photo Badge */}
                      {photo.isPrimary ? (
                        <span className="absolute top-1.5 left-1.5 bg-amber-400 text-slate-950 text-[10px] font-black px-2 py-0.5 rounded shadow flex items-center gap-1">
                          <Star className="w-3 h-3 fill-slate-950" /> Cover Photo
                        </span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => handleSetPrimary(photoKey)}
                          className="absolute top-1.5 left-1.5 bg-slate-900/80 backdrop-blur-sm text-amber-300 text-[10px] font-bold px-2 py-0.5 rounded opacity-0 group-hover/img:opacity-100 transition-opacity flex items-center gap-1"
                        >
                          <Star className="w-3 h-3 fill-amber-400 text-amber-400" /> Set Cover
                        </button>
                      )}

                      {pendingDeg !== 0 && (
                        <span className="absolute bottom-1.5 left-1.5 bg-emerald-600 text-white text-[10px] font-black px-2 py-0.5 rounded shadow">
                          Rotated {pendingDeg} deg (Unsaved)
                        </span>
                      )}

                      <span className="absolute bottom-1.5 right-1.5 bg-black/75 text-white text-[9px] font-mono font-bold px-1.5 py-0.5 rounded">
                        #{idx + 1}
                      </span>
                    </div>

                    {/* Bottom Action & Reorder Controls */}
                    <div className="p-2.5 bg-white border-t border-gray-100 flex flex-col gap-2">
                      <div className="flex items-center justify-between gap-2">
                        {photo.isPrimary ? (
                          <span className="text-[11px] font-black text-amber-900 bg-amber-100 border border-amber-200 px-2 py-1 rounded-md flex items-center gap-1 whitespace-nowrap">
                            <Star className="w-3 h-3 fill-amber-500 text-amber-500 shrink-0" />
                            <span>Primary Cover</span>
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => handleSetPrimary(photoKey)}
                            className="text-[11px] font-extrabold text-slate-700 hover:text-amber-900 bg-slate-100 hover:bg-amber-100 border border-slate-200 hover:border-amber-300 px-2 py-1 rounded-md flex items-center gap-1 whitespace-nowrap transition-all cursor-pointer"
                          >
                            <Star className="w-3 h-3 text-amber-500 shrink-0" />
                            <span>Set Cover</span>
                          </button>
                        )}

                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            disabled={idx === 0}
                            onClick={() => handleMovePhoto(idx, -1)}
                            title="Move Left"
                            aria-label={`Move Photo #${idx + 1} left`}
                            className="p-1.5 text-slate-600 hover:text-amber-700 bg-slate-50 hover:bg-amber-50 border border-slate-200 disabled:opacity-35 rounded-md cursor-pointer disabled:cursor-not-allowed"
                          >
                            <ArrowLeft className="w-3.5 h-3.5" />
                          </button>

                          <button
                            type="button"
                            disabled={idx === photos.length - 1}
                            onClick={() => handleMovePhoto(idx, 1)}
                            title="Move Right"
                            aria-label={`Move Photo #${idx + 1} right`}
                            className="p-1.5 text-slate-600 hover:text-amber-700 bg-slate-50 hover:bg-amber-50 border border-slate-200 disabled:opacity-35 rounded-md cursor-pointer disabled:cursor-not-allowed"
                          >
                            <ArrowRight className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-1.5 pt-1 border-t border-slate-100">
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            disabled={isSavingThisPhoto || savingAllRotations || uploading}
                            onClick={() => handleStepCardRotation(photo, idx, 90)}
                            title="Rotate Photo 90°"
                            aria-label={`Rotate Photo #${idx + 1} 90 degrees`}
                            className="px-2 py-1 text-[11px] font-bold text-slate-700 hover:text-amber-900 bg-slate-50 hover:bg-amber-50 border border-slate-200 hover:border-amber-300 disabled:opacity-40 rounded-md flex items-center gap-1 whitespace-nowrap cursor-pointer transition-all"
                          >
                            <RotateCw className={`w-3.5 h-3.5 text-amber-600 shrink-0 ${isSavingThisPhoto ? 'animate-spin' : ''}`} />
                            <span>Rotate 90°</span>
                          </button>

                          {pendingDeg !== 0 && (
                            <>
                              <button
                                type="button"
                                disabled={isSavingThisPhoto || savingAllRotations || uploading}
                                onClick={() => (pendingCoverOrOrder ? handleSavePhotoPresentationLive(false) : handleSaveCardRotationLive(photo, idx))}
                                title="Save Rotation Live (No Verification Needed)"
                                aria-label={`Save rotation for Photo #${idx + 1} live`}
                                className="px-2 py-1 text-[11px] font-extrabold text-white bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 rounded-md flex items-center gap-1 whitespace-nowrap cursor-pointer shadow-xs transition-all"
                              >
                                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                                <span>{isSavingThisPhoto ? 'Saving...' : 'Save Live'}</span>
                              </button>
                              <button
                                type="button"
                                disabled={isSavingThisPhoto || savingAllRotations || uploading}
                                onClick={() => handleResetCardRotation(photo, idx)}
                                title="Reset rotation preview"
                                aria-label={`Undo rotation preview for Photo #${idx + 1}`}
                                className="p-1 text-slate-500 hover:text-slate-800 bg-slate-100 hover:bg-slate-200 rounded-md cursor-pointer disabled:opacity-40"
                              >
                                <RotateCcw className="w-3.5 h-3.5" />
                              </button>
                            </>
                          )}
                        </div>

                        <button
                          type="button"
                          onClick={() => handleRemoveMedia(photo.mediaId)}
                          title="Delete Photo"
                          aria-label={`Delete Photo #${idx + 1}`}
                          className="px-2 py-1 text-[11px] font-bold text-red-600 hover:text-red-700 bg-red-50/70 hover:bg-red-100 border border-red-200/80 rounded-md flex items-center gap-1 whitespace-nowrap cursor-pointer transition-all ml-auto"
                        >
                          <Trash2 className="w-3.5 h-3.5 shrink-0" />
                          <span>Delete</span>
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* DEDICATED SAVE TRIGGER FOR COVER PHOTO, IMAGE ROTATION & DISPLAY SEQUENCE */}
            <div className="pt-2 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 border-t border-gray-200/80">
              <span className="text-[11px] font-semibold text-slate-600">
                {pendingCoverOrOrder || Object.keys(pendingCardRotations).length > 0
                  ? 'You have unsaved Cover Photo, Rotation, or Sequence changes ready to publish live.'
                  : 'Adjusted Cover Photo, Rotation, or Sequence? Click Save to apply directly.'}
              </span>
              <button
                type="button"
                disabled={savingAllRotations || Boolean(rotatingPhotoId) || uploading}
                onClick={() => handleSavePhotoPresentationLive(true)}
                className={`px-4 py-2 rounded-xl text-xs font-extrabold flex items-center justify-center gap-2 shrink-0 cursor-pointer transition-all shadow-sm disabled:opacity-50 ${
                  pendingCoverOrOrder || Object.keys(pendingCardRotations).length > 0
                    ? 'bg-emerald-600 hover:bg-emerald-700 text-white ring-2 ring-emerald-200'
                    : 'bg-brand-navy hover:bg-black text-brand-yellow'
                }`}
              >
                <Save className="w-4 h-4 shrink-0" />
                <span>
                  {savingAllRotations
                    ? 'Saving Live...'
                    : isAlreadyLive
                    ? 'Save Photo Changes Live'
                    : 'Save Cover, Rotation & Order'}
                </span>
              </button>
            </div>
          </div>
        ) : (
          <div className="p-6 bg-white rounded-xl border border-gray-200 text-xs text-gray-500 text-center font-medium">
            No photos uploaded yet. Select high-resolution property photos to upload.
          </div>
        )}
      </div>

      {/* SECTION 2: WALKTHROUGH & DRONE VIDEOS */}
      <div className="bg-gray-50/70 p-5 rounded-2xl border border-gray-200 space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div className="space-y-0.5">
            <h4 className="text-xs font-black uppercase tracking-wider text-gray-800 flex items-center gap-2 flex-wrap">
              <Video className="w-4 h-4 text-brand-yellow shrink-0" />
              <span>Walkthrough & Drone Videos</span>
              <span className="text-gray-500 font-bold font-mono">({videos.length} added)</span>
            </h4>
            <p className="text-[11px] text-gray-500 font-medium">
              Attach YouTube / Google Drive links or upload MP4/WebM video files. Drag cards or use arrows to reposition.
            </p>
          </div>

          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 shrink-0 w-full md:w-auto">
            <select
              value={selectedVideoCategory}
              onChange={(e) => setSelectedVideoCategory(e.target.value)}
              className="p-2.5 bg-white border border-gray-200 rounded-xl text-xs font-bold focus:ring-2 focus:ring-brand-yellow focus:outline-none shadow-sm"
            >
              <option value={MediaType.WALKTHROUGH_VIDEO}>Walkthrough Video</option>
              <option value={MediaType.DRONE_VIDEO}>Drone / Aerial Video</option>
            </select>

            <label className="cursor-pointer bg-brand-charcoal hover:bg-black text-brand-yellow font-extrabold text-xs px-4 py-2.5 rounded-xl shadow-sm flex items-center justify-center gap-2 shrink-0 w-full sm:w-auto transition-all">
              <Film className="w-4 h-4" />
              <span>Upload Video File</span>
              <input
                type="file"
                accept="video/mp4,video/webm,video/quicktime"
                disabled={uploading}
                onChange={handleVideoUpload}
                className="hidden"
              />
            </label>
          </div>
        </div>

        {/* YOUTUBE / GOOGLE DRIVE LINK ATTACHMENT BOX */}
        <div className="bg-white p-4 rounded-xl border border-gray-200 space-y-2 shadow-sm">
          <label className="text-xs font-bold text-gray-700 flex items-center gap-1.5">
            <LinkIcon className="w-4 h-4 text-brand-yellow" />
            <span>Add YouTube or Google Drive Video Link</span>
          </label>
          <div className="flex flex-col sm:flex-row items-center gap-2">
            <input
              type="url"
              placeholder="Paste YouTube or Google Drive video preview link..."
              value={videoLinkInput}
              onChange={(e) => setVideoLinkInput(e.target.value)}
              className="w-full p-2.5 bg-gray-50 border border-gray-200 rounded-xl text-xs font-medium focus:ring-2 focus:ring-brand-yellow focus:outline-none"
            />
            <button
              type="button"
              disabled={linkingVideo || !videoLinkInput.trim()}
              onClick={handleAddVideoLink}
              className="w-full sm:w-auto px-4 py-2.5 bg-brand-yellow hover:bg-brand-yellowHover text-brand-charcoal font-bold text-xs rounded-xl shadow-sm shrink-0 transition-all flex items-center justify-center gap-1.5 disabled:opacity-50"
            >
              <PlusCircle className="w-4 h-4" />
              <span>{linkingVideo ? 'Attaching...' : 'Add Link'}</span>
            </button>
          </div>
        </div>

        {/* VIDEO GRID WITH DRAG & DROP REPOSITIONING */}
        {videos.length > 0 ? (
          <div className="space-y-2">
            <div className="flex items-center justify-between text-[11px] font-bold text-gray-500 px-1">
              <span className="flex items-center gap-1">
                <Move className="w-3.5 h-3.5 text-amber-500" />
                <span>Drag video cards to reorder display sequence</span>
              </span>
              <span>{videos.length} video{videos.length === 1 ? '' : 's'}</span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              {videos.map((vid, idx) => {
                const isDragging = draggedVideoIndex === idx;
                const isDragOver = dragOverVideoIndex === idx;

                return (
                  <div
                    key={vid.mediaId || idx}
                    draggable
                    onDragStart={(e) => {
                      e.dataTransfer.setData('text/plain', String(idx));
                      setDraggedVideoIndex(idx);
                    }}
                    onDragOver={(e) => {
                      e.preventDefault();
                      if (dragOverVideoIndex !== idx) setDragOverVideoIndex(idx);
                    }}
                    onDragLeave={() => setDragOverVideoIndex(null)}
                    onDrop={(e) => {
                      e.preventDefault();
                      const fromIdx = Number(e.dataTransfer.getData('text/plain'));
                      handleVideoDrop(fromIdx, idx);
                    }}
                    className={`bg-white rounded-xl border-2 transition-all p-3 space-y-2 cursor-grab active:cursor-grabbing ${
                      isDragging
                        ? 'opacity-40 border-dashed border-amber-500 scale-95'
                        : isDragOver
                        ? 'border-amber-500 ring-4 ring-amber-200 bg-amber-50 scale-[1.01] shadow-lg'
                        : 'border-gray-200 hover:border-amber-300 shadow-sm hover:shadow-md'
                    }`}
                  >
                    {/* Header Bar with Reorder Controls */}
                    <div className="flex items-center justify-between text-xs font-bold text-gray-700">
                      <span className="flex items-center gap-1.5 min-w-0">
                        <GripVertical className="w-4 h-4 text-amber-500 shrink-0 cursor-grab" title="Drag to reorder" />
                        <Video className="w-4 h-4 text-brand-yellow shrink-0" />
                        <span className="truncate">{vid.type === MediaType.DRONE_VIDEO ? 'Drone Aerial Footage' : 'Walkthrough Video'}</span>
                        {vid.provider === 'youtube' && (
                          <span className="text-[10px] bg-red-100 text-red-700 font-extrabold px-1.5 py-0.5 rounded flex items-center gap-1 shrink-0">
                            <Youtube className="w-3 h-3" /> YouTube
                          </span>
                        )}
                        {vid.provider === 'gdrive' && (
                          <span className="text-[10px] bg-blue-100 text-blue-700 font-extrabold px-1.5 py-0.5 rounded shrink-0">
                            Google Drive
                          </span>
                        )}
                      </span>

                      {/* Reposition Buttons & Delete */}
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          disabled={idx === 0}
                          onClick={() => handleMoveVideo(idx, -1)}
                          title="Move Left"
                          className="p-1 text-gray-500 hover:text-amber-700 disabled:opacity-30 rounded hover:bg-amber-50"
                        >
                          <ArrowLeft className="w-3.5 h-3.5" />
                        </button>

                        <button
                          type="button"
                          disabled={idx === videos.length - 1}
                          onClick={() => handleMoveVideo(idx, 1)}
                          title="Move Right"
                          className="p-1 text-gray-500 hover:text-amber-700 disabled:opacity-30 rounded hover:bg-amber-50"
                        >
                          <ArrowRight className="w-3.5 h-3.5" />
                        </button>

                        <button
                          type="button"
                          onClick={() => handleRemoveMedia(vid.mediaId)}
                          title="Remove Video"
                          className="p-1 text-red-500 hover:text-red-700 hover:bg-red-50 rounded ml-0.5"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    {/* Embed Video Preview Canvas */}
                    <div className="aspect-video bg-black rounded-lg overflow-hidden relative">
                      {vid.embedUrl ? (
                        <iframe
                          src={vid.embedUrl}
                          title={vid.fileName || 'Embedded Video'}
                          className="w-full h-full border-0"
                          allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                          allowFullScreen
                        />
                      ) : (
                        <video
                          src={vid.publicUrl || vid.url}
                          controls
                          className="w-full h-full object-contain"
                        />
                      )}
                    </div>

                    {/* Footer Info */}
                    <div className="text-[11px] font-mono text-gray-500 flex items-center justify-between pt-1">
                      <span className="truncate max-w-[200px] font-sans font-semibold text-gray-700">{vid.fileName || `Video #${idx + 1}`}</span>
                      {vid.publicUrl && (
                        <a
                          href={vid.publicUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-brand-charcoal hover:underline font-bold text-[10px] flex items-center gap-1 shrink-0"
                        >
                          <span>Open Link</span>
                          <ExternalLink className="w-3 h-3" />
                        </a>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        ) : (
          <div className="p-6 bg-white rounded-xl border border-gray-200 text-xs text-gray-500 text-center font-medium">
            No videos added yet. Paste a YouTube / Google Drive link above or upload a video file.
          </div>
        )}
      </div>

      {/* PRE-UPLOAD REVIEW & ROTATE PHOTOS MODAL */}
      {pendingPhotos.length > 0 && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-label="Review and rotate photos before upload"
        >
          <div className="bg-white w-full max-w-3xl max-h-[90vh] rounded-2xl shadow-2xl border border-slate-200 flex flex-col overflow-hidden">
            <div className="bg-brand-charcoal px-5 py-4 text-white flex items-center justify-between">
              <div>
                <h4 className="text-base font-extrabold text-white flex items-center gap-2">
                  <RotateCw className="w-4 h-4 text-amber-400" />
                  <span>Review &amp; Rotate Photos Before Upload</span>
                </h4>
                <p className="text-[11px] text-slate-300 mt-0.5">
                  Verify layout maps and photos are upright before saving. Rotate any sideways photo cleanly.
                </p>
              </div>
              <button
                type="button"
                disabled={uploading}
                onClick={handleCancelPendingPhotos}
                aria-label="Cancel upload"
                className="p-1.5 rounded-lg text-slate-300 hover:text-white hover:bg-white/10 disabled:opacity-40 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-4 sm:p-5 overflow-y-auto grid grid-cols-1 sm:grid-cols-2 gap-4 bg-slate-50">
              {pendingPhotos.map((item, idx) => {
                const normDeg = normalizeRotationDegrees(item.rotation);
                const isQuarter = normDeg === 90 || normDeg === 270;
                return (
                  <div key={item.id} className="bg-white rounded-xl border border-slate-200 shadow-xs overflow-hidden flex flex-col">
                    <div className="relative h-52 bg-slate-900 flex items-center justify-center overflow-hidden p-2">
                      <img
                        src={item.previewUrl}
                        alt={item.file?.name || `Selected Photo ${idx + 1}`}
                        style={{
                          transform: `rotate(${item.rotation}deg)`,
                          transition: 'transform 0.2s ease-out',
                          maxWidth: isQuarter ? '185px' : '100%',
                          maxHeight: isQuarter ? '240px' : '100%'
                        }}
                        className="w-full h-full object-contain pointer-events-none"
                      />
                      {normDeg !== 0 && (
                        <span className="absolute top-2 left-2 bg-amber-400 text-slate-950 text-[10px] font-black px-2 py-0.5 rounded shadow">
                          Rotated {normDeg} deg
                        </span>
                      )}
                      <button
                        type="button"
                        disabled={uploading}
                        onClick={() => handleRemovePendingPhoto(item.id)}
                        title="Remove from upload"
                        className="absolute top-2 right-2 bg-red-600/90 hover:bg-red-700 text-white p-1.5 rounded-lg shadow cursor-pointer disabled:opacity-40"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>

                    <div className="p-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100">
                      <span className="text-[11px] font-bold text-slate-700 truncate min-w-0 flex-1">
                        {item.file?.name || `Photo #${idx + 1}`}
                      </span>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          disabled={uploading}
                          onClick={() => handleRotatePendingPhoto(item.id, -90)}
                          className="px-2.5 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-800 text-[11px] font-extrabold flex items-center gap-1 cursor-pointer disabled:opacity-40"
                          title="Rotate Left 90°"
                        >
                          <RotateCcw className="w-3.5 h-3.5 text-amber-600" />
                          <span>Left</span>
                        </button>
                        <button
                          type="button"
                          disabled={uploading}
                          onClick={() => handleRotatePendingPhoto(item.id, 90)}
                          className="px-2.5 py-1.5 rounded-lg bg-amber-100 hover:bg-amber-200 text-amber-950 text-[11px] font-extrabold flex items-center gap-1 cursor-pointer disabled:opacity-40"
                          title="Rotate Right 90°"
                        >
                          <RotateCw className="w-3.5 h-3.5 text-amber-700" />
                          <span>Right</span>
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="px-5 py-3.5 bg-white border-t border-slate-200 flex items-center justify-between gap-3">
              <button
                type="button"
                disabled={uploading}
                onClick={handleCancelPendingPhotos}
                className="px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold cursor-pointer disabled:opacity-40"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={uploading || pendingPhotos.length === 0}
                onClick={handleConfirmPendingPhotosUpload}
                className="px-5 py-2.5 rounded-xl bg-brand-charcoal hover:bg-black text-brand-yellow text-xs font-extrabold shadow-md flex items-center gap-2 cursor-pointer disabled:opacity-60"
              >
                <Upload className="w-4 h-4" />
                <span>{uploading ? `Uploading (${uploadProgress}%)...` : `Confirm & Upload (${pendingPhotos.length})`}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
