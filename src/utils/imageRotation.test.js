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
import {
  applyDirectPhotoPresentationToProperty,
  applyDirectPhotoRotationToProperty,
  findMatchingExistingPhoto
} from './directPhotoRotation.js';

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
  assert.match(mediaStepSrc, /rotatePropertyPhotoDirect/);
  assert.match(mediaStepSrc, /savePropertyPhotoPresentationDirect/);
  assert.match(mediaStepSrc, /handleSavePhotoPresentationLive/);
  assert.match(mediaStepSrc, /Save Photo Changes Live/);
  assert.match(mediaStepSrc, /Save Live/);
  assert.match(mediaStepSrc, /className="w-full h-full object-contain group-hover\/img:scale-105/);
  assert.match(mediaStepSrc, /pendingPhotosRef/);
  assert.match(mediaStepSrc, /grid-cols-1 sm:grid-cols-2 lg:grid-cols-3/);
  assert.match(mediaStepSrc, /Rotate 90°/);
  assert.match(mediaStepSrc, /min-w-0 max-w-full/);

  const wizardSrc = fs.readFileSync(path.join(rootDir, 'src/pages/PostPropertyWizard.jsx'), 'utf8');
  const serverSrc = fs.readFileSync(path.join(rootDir, 'server.js'), 'utf8');
  assert.match(wizardSrc, /handleDirectPhotoRotated/);
  assert.match(wizardSrc, /flushMediaRotationsRef/);
  assert.match(wizardSrc, /Save Photos Live/);
  assert.match(serverSrc, /\/api\/properties\/:id\/rotate-photo/);
  assert.match(serverSrc, /\/api\/properties\/:id\/photos\/live-presentation/);
  assert.match(serverSrc, /applyDirectPhotoRotationToProperty/);
  assert.match(serverSrc, /applyDirectPhotoPresentationToProperty/);

  assert.match(detailPageSrc, /className="w-full h-full object-contain bg-slate-900"/);
  assert.match(detailsViewSrc, /className="w-full h-full object-contain bg-slate-900"/);
  assert.match(reviewSrc, /className="w-full h-full object-contain"/);
  assert.match(adminSrc, /className="w-full h-full object-contain bg-slate-900\/5/);
});


test('Direct live rotation exception updates approved media in-place without triggering re-audit and rejects unknown photos', () => {
  const liveProp = {
    id: 'prop-91774',
    propertyId: 'prop-91774',
    ownerId: 'owner-1',
    status: 'LIVE',
    listingStatus: 'LIVE',
    isPublished: true,
    isPlatformVerified: true,
    hasPendingEdits: false,
    reAuditStatus: null,
    pendingReauditData: null,
    coverImage: 'https://easeland.in/uploads/properties/prop-91774/med-old1_gate.jpg',
    media: [
      {
        mediaId: 'med-old1',
        type: 'PHOTO',
        publicUrl: 'https://easeland.in/uploads/properties/prop-91774/med-old1_gate.jpg',
        isPrimary: true,
        verificationStatus: 'APPROVED'
      },
      {
        mediaId: 'med-old2',
        type: 'PHOTO',
        publicUrl: 'https://easeland.in/uploads/properties/prop-91774/med-old2_layout.jpg',
        isPrimary: false,
        verificationStatus: 'APPROVED'
      }
    ],
    publicApprovedMedia: [
      {
        mediaId: 'med-old1',
        type: 'PHOTO',
        publicUrl: 'https://easeland.in/uploads/properties/prop-91774/med-old1_gate.jpg',
        isPrimary: true,
        verificationStatus: 'APPROVED'
      },
      {
        mediaId: 'med-old2',
        type: 'PHOTO',
        publicUrl: 'https://easeland.in/uploads/properties/prop-91774/med-old2_layout.jpg',
        isPrimary: false,
        verificationStatus: 'APPROVED'
      }
    ],
    photos: [
      'https://easeland.in/uploads/properties/prop-91774/med-old1_gate.jpg',
      'https://easeland.in/uploads/properties/prop-91774/med-old2_layout.jpg'
    ]
  };

  assert.equal(
    findMatchingExistingPhoto(liveProp, {
      targetMediaId: 'med-unknown',
      targetUrl: 'https://easeland.in/uploads/properties/prop-91774/hacker.jpg'
    }),
    null
  );

  assert.throws(() =>
    applyDirectPhotoRotationToProperty(liveProp, {
      targetMediaId: 'med-unknown',
      targetUrl: 'https://easeland.in/uploads/properties/prop-91774/hacker.jpg',
      newMediaItem: {
        mediaId: 'med-new99',
        publicUrl: 'https://easeland.in/uploads/properties/prop-91774/med-new99_rot.jpg'
      }
    })
  );

  const res = applyDirectPhotoRotationToProperty(liveProp, {
    targetMediaId: 'med-old2',
    newMediaItem: {
      mediaId: 'med-rot2',
      publicUrl: 'https://easeland.in/uploads/properties/prop-91774/med-rot2_layout.jpg',
      storagePath: '/uploads/properties/prop-91774/med-rot2_layout.jpg',
      fileName: 'layout.jpg'
    }
  });

  assert.equal(res.updatedProperty.status, 'LIVE');
  assert.equal(res.updatedProperty.isPublished, true);
  assert.equal(res.updatedProperty.hasPendingEdits, false);
  assert.equal(res.updatedProperty.reAuditStatus, null);
  assert.equal(res.updatedProperty.media[1].mediaId, 'med-rot2');
  assert.equal(
    res.updatedProperty.publicApprovedMedia[1].publicUrl,
    'https://easeland.in/uploads/properties/prop-91774/med-rot2_layout.jpg'
  );
  assert.equal(res.updatedProperty.publicApprovedMedia[1].verificationStatus, 'APPROVED');
  assert.equal(
    res.updatedProperty.photos[1],
    'https://easeland.in/uploads/properties/prop-91774/med-rot2_layout.jpg'
  );
  assert.equal(
    res.updatedProperty.coverImage,
    'https://easeland.in/uploads/properties/prop-91774/med-old1_gate.jpg'
  );
});

test('Direct live cover & sequence exception updates existing order and cover photo without verification and rejects unknown URLs', () => {
  const liveProp = {
    id: 'prop-91774',
    propertyId: 'prop-91774',
    status: 'LIVE',
    isPublished: true,
    isPlatformVerified: true,
    hasPendingEdits: false,
    reAuditStatus: null,
    coverImage: 'https://easeland.in/uploads/properties/prop-91774/med-1_gate.jpg',
    media: [
      {
        mediaId: 'med-1',
        type: 'PHOTO',
        publicUrl: 'https://easeland.in/uploads/properties/prop-91774/med-1_gate.jpg',
        isPrimary: true,
        displayOrder: 1,
        verificationStatus: 'APPROVED'
      },
      {
        mediaId: 'med-2',
        type: 'PHOTO',
        publicUrl: 'https://easeland.in/uploads/properties/prop-91774/med-2_layout.jpg',
        isPrimary: false,
        displayOrder: 2,
        verificationStatus: 'APPROVED'
      },
      {
        mediaId: 'vid-1',
        type: 'WALKTHROUGH_VIDEO',
        publicUrl: 'https://youtu.be/example1234',
        displayOrder: 3
      }
    ],
    publicApprovedMedia: [
      {
        mediaId: 'med-1',
        type: 'PHOTO',
        publicUrl: 'https://easeland.in/uploads/properties/prop-91774/med-1_gate.jpg',
        isPrimary: true,
        displayOrder: 1,
        verificationStatus: 'APPROVED'
      },
      {
        mediaId: 'med-2',
        type: 'PHOTO',
        publicUrl: 'https://easeland.in/uploads/properties/prop-91774/med-2_layout.jpg',
        isPrimary: false,
        displayOrder: 2,
        verificationStatus: 'APPROVED'
      }
    ],
    photos: [
      'https://easeland.in/uploads/properties/prop-91774/med-1_gate.jpg',
      'https://easeland.in/uploads/properties/prop-91774/med-2_layout.jpg'
    ]
  };

  assert.throws(() =>
    applyDirectPhotoPresentationToProperty(liveProp, {
      orderedKeys: ['med-2', 'med-injected'],
      primaryKey: 'med-2'
    })
  );

  const presRes = applyDirectPhotoPresentationToProperty(liveProp, {
    orderedKeys: ['med-2', 'med-1'],
    primaryKey: 'med-2'
  });

  assert.equal(presRes.updatedProperty.status, 'LIVE');
  assert.equal(presRes.updatedProperty.isPublished, true);
  assert.equal(presRes.updatedProperty.hasPendingEdits, false);
  assert.equal(presRes.updatedProperty.reAuditStatus, null);
  assert.equal(presRes.updatedProperty.media[0].mediaId, 'med-2');
  assert.equal(presRes.updatedProperty.media[0].isPrimary, true);
  assert.equal(presRes.updatedProperty.media[1].mediaId, 'med-1');
  assert.equal(presRes.updatedProperty.media[1].isPrimary, false);
  assert.equal(presRes.updatedProperty.media[2].mediaId, 'vid-1');
  assert.equal(presRes.updatedProperty.publicApprovedMedia[0].mediaId, 'med-2');
  assert.equal(presRes.updatedProperty.publicApprovedMedia[0].isPrimary, true);
  assert.equal(
    presRes.updatedProperty.photos[0],
    'https://easeland.in/uploads/properties/prop-91774/med-2_layout.jpg'
  );
  assert.equal(
    presRes.updatedProperty.coverImage,
    'https://easeland.in/uploads/properties/prop-91774/med-2_layout.jpg'
  );
});
