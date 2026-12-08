import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  getRotatedViewerConstraints,
  normalizeRotationDegrees,
  rotateImageFile,
  stepRotationDegrees
} from './imageRotation.js';

test('normalizeRotationDegrees and stepRotationDegrees compute crisp quarter-turn angles', () => {
  assert.equal(normalizeRotationDegrees(0), 0);
  assert.equal(normalizeRotationDegrees(90), 90);
  assert.equal(normalizeRotationDegrees(360), 0);
  assert.equal(normalizeRotationDegrees(-90), 270);
  assert.equal(normalizeRotationDegrees(450), 90);

  assert.equal(stepRotationDegrees(0, 90), 90);
  assert.equal(stepRotationDegrees(270, 90), 360);
  assert.equal(stepRotationDegrees(0, -90), -90);
});

test('getRotatedViewerConstraints swaps bounding dimensions on 90/270 deg turns to avoid clipping', () => {
  assert.deepEqual(getRotatedViewerConstraints(0, { isFullscreen: true }), {
    maxWidth: '92vw',
    maxHeight: '78vh'
  });
  assert.deepEqual(getRotatedViewerConstraints(90, { isFullscreen: true }), {
    maxWidth: '72vh',
    maxHeight: '86vw'
  });
  assert.deepEqual(getRotatedViewerConstraints(270, { isFullscreen: false }), {
    maxWidth: '340px',
    maxHeight: '100%'
  });
});

test('rotateImageFile returns original file untouched when normalized angle is 0', async () => {
  const sample = { name: 'layout.webp', type: 'image/webp', size: 1234 };
  assert.equal(await rotateImageFile(sample, 0), sample);
  assert.equal(await rotateImageFile(sample, 360), sample);
});

test('Property viewers and uploaders use object-contain fit and provide rotate controls cleanly', () => {
  const rootDir = process.cwd();
  const zoomSrc = fs.readFileSync(path.join(rootDir, 'src/components/PropertyMediaZoomViewer.jsx'), 'utf8');
  const mediaStepSrc = fs.readFileSync(path.join(rootDir, 'src/components/PropertyMediaStep.jsx'), 'utf8');
  const detailPageSrc = fs.readFileSync(path.join(rootDir, 'src/pages/PropertyDetailPage.jsx'), 'utf8');
  const detailsViewSrc = fs.readFileSync(path.join(rootDir, 'src/components/PropertyDetailsView.jsx'), 'utf8');
  const reviewSrc = fs.readFileSync(path.join(rootDir, 'src/components/PropertyReviewStep.jsx'), 'utf8');
  const adminSrc = fs.readFileSync(path.join(rootDir, 'src/pages/AdminPortal.jsx'), 'utf8');

  assert.match(zoomSrc, /className="w-full h-full object-contain pointer-events-none"/);
  assert.match(zoomSrc, /Rotate Right 90/);
  assert.match(zoomSrc, /Rotate Left 90/);
  assert.match(zoomSrc, /Rotate photo 90 degrees/);
  assert.match(zoomSrc, /getRotatedViewerConstraints/);

  assert.match(mediaStepSrc, /Review &amp; Rotate Photos Before Upload/);
  assert.match(mediaStepSrc, /handleRotateExistingPhoto/);
  assert.match(mediaStepSrc, /className="w-full h-full object-contain group-hover\/img:scale-105/);
  assert.match(mediaStepSrc, /pendingPhotosRef/);
  assert.match(mediaStepSrc, /grid-cols-1 sm:grid-cols-2 lg:grid-cols-3/);
  assert.match(mediaStepSrc, /Rotate 90°/);
  assert.match(mediaStepSrc, /min-w-0 max-w-full/);

  assert.match(detailPageSrc, /className="w-full h-full object-contain bg-slate-900"/);
  assert.match(detailsViewSrc, /className="w-full h-full object-contain bg-slate-900"/);
  assert.match(reviewSrc, /className="w-full h-full object-contain"/);
  assert.match(adminSrc, /className="w-full h-full object-contain bg-slate-900\/5/);
});

