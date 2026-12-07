import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  isExplicitNonLiveListing,
  resolveIsAlreadyLiveProperty
} from '../utils/draftResumeUtils.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

test('resolveIsAlreadyLiveProperty: never misclassifies CHANGES_REQUIRED / REJECTED / DRAFT / PENDING as LIVE even with stale reAudit flags', () => {
  assert.equal(isExplicitNonLiveListing({ listingStatus: 'CHANGES_REQUIRED' }), true);
  assert.equal(isExplicitNonLiveListing({ status: 'REJECTED' }), true);
  assert.equal(isExplicitNonLiveListing({ listingStatus: 'LIVE', isPublished: true }), false);

  assert.equal(
    resolveIsAlreadyLiveProperty({
      listingStatus: 'CHANGES_REQUIRED',
      hasPendingEdits: true,
      reAuditStatus: 'PENDING_VERIFICATION',
      pendingReauditData: { title: 'Stale' },
      isAlreadyLive: true
    }),
    false
  );

  assert.equal(
    resolveIsAlreadyLiveProperty({
      status: 'REJECTED',
      isAlreadyLive: true
    }),
    false
  );

  assert.equal(
    resolveIsAlreadyLiveProperty({
      listingStatus: 'LIVE',
      isPublished: true,
      isPlatformVerified: true
    }),
    true
  );

  assert.equal(
    resolveIsAlreadyLiveProperty({
      listingStatus: 'LIVE',
      hasPendingEdits: true,
      reAuditStatus: 'EDITS_REJECTED'
    }),
    true
  );
});

test('PostPropertyWizard, PropertyReviewStep, propertyService, and App guard Edit & Resubmit cleanly', () => {
  const wizardSrc = fs.readFileSync(path.resolve(__dirname, '../pages/PostPropertyWizard.jsx'), 'utf8');
  const reviewSrc = fs.readFileSync(path.resolve(__dirname, '../components/PropertyReviewStep.jsx'), 'utf8');
  const propSvcSrc = fs.readFileSync(path.resolve(__dirname, '../firebase/propertyService.js'), 'utf8');
  const appSrc = fs.readFileSync(path.resolve(__dirname, '../App.jsx'), 'utf8');

  assert.match(wizardSrc, /hasUserInteractedRef/);
  assert.match(wizardSrc, /applyPropertyToForm\(res\.property, -1\)/);
  assert.match(wizardSrc, /Action Required — Admin Requested Changes/);
  assert.match(reviewSrc, /resolveIsAlreadyLiveProperty/);
  assert.match(propSvcSrc, /resolveIsAlreadyLiveProperty/);
  assert.match(appSrc, /resolvedPage === 'post-property' && !editingPropertyId && !propIdOrFilters/);
});

