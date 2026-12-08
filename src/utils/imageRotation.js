/**
 * Pure image rotation math and browser canvas transformation helpers
 * for property photo uploaders and interactive viewers.
 */

export function normalizeRotationDegrees(deg = 0) {
  const num = Number(deg) || 0;
  return ((num % 360) + 360) % 360;
}

export function stepRotationDegrees(currentDeg = 0, deltaDeg = 90) {
  return (Number(currentDeg) || 0) + (Number(deltaDeg) || 0);
}

/**
 * Returns max-width / max-height constraints that keep quarter-turn rotated
 * images fitted inside the viewport without horizontal or vertical clipping.
 */
export function getRotatedViewerConstraints(rotationDeg = 0, { isFullscreen = false } = {}) {
  const normalized = normalizeRotationDegrees(rotationDeg);
  const isQuarterTurn = normalized === 90 || normalized === 270;

  if (isFullscreen) {
    return isQuarterTurn
      ? { maxWidth: '72vh', maxHeight: '86vw' }
      : { maxWidth: '92vw', maxHeight: '78vh' };
  }

  return isQuarterTurn
    ? { maxWidth: '340px', maxHeight: '100%' }
    : { maxWidth: '100%', maxHeight: '100%' };
}

/**
 * Rotates an image File/Blob by multiples of 90 degrees via offscreen Canvas.
 * Returns the original File/Blob untouched when normalized angle is 0deg.
 */
export async function rotateImageFile(fileOrBlob, degrees = 0, outputFileName = '') {
  const normalized = normalizeRotationDegrees(degrees);
  if (!fileOrBlob || normalized === 0) {
    return fileOrBlob;
  }

  if (typeof document === 'undefined' || typeof Image === 'undefined') {
    throw new Error('Browser canvas image rotation is unavailable in this environment.');
  }

  const mimeType = ['image/jpeg', 'image/png', 'image/webp'].includes(fileOrBlob.type)
    ? fileOrBlob.type
    : 'image/jpeg';

  const objectUrl = URL.createObjectURL(fileOrBlob);
  try {
    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Unable to decode image for rotation.'));
      el.src = objectUrl;
    });

    const srcW = img.naturalWidth || img.width;
    const srcH = img.naturalHeight || img.height;
    const swapAxes = normalized === 90 || normalized === 270;

    const canvas = document.createElement('canvas');
    canvas.width = swapAxes ? srcH : srcW;
    canvas.height = swapAxes ? srcW : srcH;

    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D context unavailable.');

    ctx.translate(canvas.width / 2, canvas.height / 2);
    ctx.rotate((normalized * Math.PI) / 180);
    ctx.drawImage(img, -srcW / 2, -srcH / 2, srcW, srcH);

    const rotatedBlob = await new Promise((resolve, reject) => {
      canvas.toBlob(
        (blob) => {
          if (blob) resolve(blob);
          else reject(new Error('Failed to export rotated image.'));
        },
        mimeType,
        0.92
      );
    });

    const targetName = outputFileName || fileOrBlob.name || 'rotated-photo.jpg';
    return new File([rotatedBlob], targetName, { type: mimeType, lastModified: Date.now() });
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

