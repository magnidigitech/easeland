import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  getPropertyAliasKeys,
  mergeAuthoritativeProperty,
  shouldIncludeInVerificationQueue,
  resolveOwnerDashboardDisplayState
} from '../utils/verificationQueueFilter.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

test('mergeAuthoritativeProperty: authoritative Postgres REJECTED / CHANGES_REQUIRED / EDITS_REJECTED overrides stale Firestore pending caches', () => {
  const staleFirestorePending = {
    id: 'prop-901',
    propertyId: 'prop-901',
    status: 'PENDING_VERIFICATION',
    listingStatus: 'PENDING_VERIFICATION',
    hasPendingEdits: true,
    reAuditStatus: 'PENDING_VERIFICATION',
    pendingReauditData: { title: 'Stale Edited Title' },
    verificationStatus: 'Pending Verification'
  };

  const rejectedPg = mergeAuthoritativeProperty(staleFirestorePending, {
    id: 'prop-901',
    listingStatus: 'REJECTED',
    status: 'REJECTED',
    isPublished: false,
    isPlatformVerified: false,
    hasPendingEdits: false,
    pendingReauditData: null,
    reAuditStatus: null,
    verificationStatus: 'Rejected'
  });
  assert.equal(rejectedPg.listingStatus, 'REJECTED');
  assert.equal(rejectedPg.hasPendingEdits, false);
  assert.equal(rejectedPg.pendingReauditData, null);
  assert.equal(rejectedPg.reAuditStatus, null);
  assert.equal(shouldIncludeInVerificationQueue(rejectedPg, ['prop-901']), false);

  const changesPg = mergeAuthoritativeProperty(staleFirestorePending, {
    id: 'prop-901',
    listingStatus: 'CHANGES_REQUIRED',
    status: 'CHANGES_REQUIRED',
    isPublished: false,
    hasPendingEdits: false,
    pendingReauditData: null,
    reAuditStatus: null,
    verificationStatus: 'Changes Requested'
  });
  assert.equal(changesPg.listingStatus, 'CHANGES_REQUIRED');
  assert.equal(changesPg.hasPendingEdits, false);
  assert.equal(shouldIncludeInVerificationQueue(changesPg, ['prop-901']), false);

  const editsRejectedPg = mergeAuthoritativeProperty(staleFirestorePending, {
    id: 'prop-901',
    listingStatus: 'LIVE',
    status: 'LIVE',
    isPublished: true,
    isPlatformVerified: true,
    hasPendingEdits: false,
    pendingReauditData: null,
    reAuditStatus: 'EDITS_REJECTED',
    verificationStatus: 'Platform Verified'
  });
  assert.equal(editsRejectedPg.listingStatus, 'LIVE');
  assert.equal(editsRejectedPg.hasPendingEdits, false);
  assert.equal(editsRejectedPg.pendingReauditData, null);
  assert.equal(editsRejectedPg.reAuditStatus, 'EDITS_REJECTED');
  assert.equal(shouldIncludeInVerificationQueue(editsRejectedPg, ['prop-901']), false);
});

test('shouldIncludeInVerificationQueue: excludes closed/rejected/changes-required even with lingering stale pending flags, while keeping genuine pending & re-audit items', () => {
  assert.equal(
    shouldIncludeInVerificationQueue({
      id: 'p1',
      listingStatus: 'CHANGES_REQUIRED',
      hasPendingEdits: true,
      pendingReauditData: { title: 'x' },
      reAuditStatus: 'PENDING_VERIFICATION'
    }, ['p1']),
    false
  );

  assert.equal(
    shouldIncludeInVerificationQueue({
      id: 'p2',
      listingStatus: 'REJECTED',
      verificationStatus: 'Pending Verification'
    }, ['p2']),
    false
  );

  assert.equal(
    shouldIncludeInVerificationQueue({
      id: 'p3',
      listingStatus: 'LIVE',
      isPublished: true,
      isPlatformVerified: true,
      hasPendingEdits: true,
      reAuditStatus: 'EDITS_REJECTED'
    }),
    false
  );

  assert.equal(
    shouldIncludeInVerificationQueue({
      id: 'p4',
      listingStatus: 'PENDING_VERIFICATION'
    }),
    true
  );

  assert.equal(
    shouldIncludeInVerificationQueue({
      id: 'p5',
      listingStatus: 'LIVE',
      isPublished: true,
      isPlatformVerified: true,
      hasPendingEdits: true,
      reAuditStatus: 'PENDING_VERIFICATION'
    }),
    true
  );
});

test('getPropertyAliasKeys: matches across numeric, prop-, and EL-PROP- formats', () => {
  const keys = getPropertyAliasKeys({
    id: 'prop-555',
    propertyId: '555',
    referenceId: 'EL-PROP-555'
  });
  assert.ok(keys.includes('prop-555'));
  assert.ok(keys.includes('555'));
  assert.ok(keys.includes('el-prop-555'));
});

test('AdminPortal, verificationService, and server.js use shared authoritative queue merge & cleanup', () => {
  const adminSrc = fs.readFileSync(path.resolve(__dirname, '../pages/AdminPortal.jsx'), 'utf8');
  const verSvcSrc = fs.readFileSync(path.resolve(__dirname, '../firebase/verificationService.js'), 'utf8');
  const serverSrc = fs.readFileSync(path.resolve(__dirname, '../../server.js'), 'utf8');

  assert.match(adminSrc, /mergeAuthoritativeProperty/);
  assert.match(adminSrc, /shouldIncludeInVerificationQueue/);
  assert.match(verSvcSrc, /mergeAuthoritativeProperty/);
  assert.match(verSvcSrc, /shouldIncludeInVerificationQueue/);
  assert.match(serverSrc, /EDITS_REJECTED/);
});

test('resolveOwnerDashboardDisplayState: CHANGES_REQUIRED overrides stale hasPendingEdits / reAuditStatus while LIVE re-audit stays Live', () => {
  const changesWithStaleFlags = resolveOwnerDashboardDisplayState({
    id: '13533',
    listingStatus: 'CHANGES_REQUIRED',
    status: 'CHANGES_REQUIRED',
    isPublished: true,
    isPlatformVerified: true,
    hasPendingEdits: true,
    reAuditStatus: 'PENDING_VERIFICATION',
    pendingReauditData: { title: 'AGRI' }
  });
  assert.equal(changesWithStaleFlags.status, 'CHANGES_REQUIRED');
  assert.equal(changesWithStaleFlags.isUnderAudit, false);
  assert.equal(changesWithStaleFlags.isReAuditPending, false);
  assert.equal(changesWithStaleFlags.isPublished, false);
  assert.equal(changesWithStaleFlags.isPlatformVerified, false);
  assert.equal(changesWithStaleFlags.hasPendingEdits, false);

  const liveReAudit = resolveOwnerDashboardDisplayState({
    id: '2001',
    listingStatus: 'LIVE',
    status: 'LIVE',
    isPublished: true,
    isPlatformVerified: true,
    hasPendingEdits: true,
    reAuditStatus: 'PENDING_VERIFICATION'
  });
  assert.equal(liveReAudit.status, 'LIVE');
  assert.equal(liveReAudit.isReAuditPending, true);
  assert.equal(liveReAudit.isUnderAudit, false);

  const initialPending = resolveOwnerDashboardDisplayState({
    id: '2002',
    listingStatus: 'PENDING_VERIFICATION'
  });
  assert.equal(initialPending.status, 'PENDING_VERIFICATION');
  assert.equal(initialPending.isUnderAudit, true);
  assert.equal(initialPending.isPlatformVerified, false);
});

