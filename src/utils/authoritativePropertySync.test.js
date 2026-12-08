import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  isPropertyInDeletedLedger,
  mergeServerAndFallbackProperties
} from './authoritativePropertySync.js';
import { getPropertyAliasKeys, mergeAuthoritativeProperty } from './verificationQueueFilter.js';

test('Devices with divergent localStorage caches (6 vs 2) converge identically to authoritative server catalog', () => {
  const authoritativeServer = [
    {
      id: 'prop_1796706606263',
      propertyId: 'prop_1796706606263',
      referenceId: 'EL-PROP-91774',
      title: 'Kaza Venture',
      status: 'LIVE',
      listingStatus: 'LIVE',
      isPublished: true,
      isPlatformVerified: true
    }
  ];

  const adminDeletedLedger = [
    { propertyId: 'prop_1795693586414', referenceId: 'EL-PROP-39154', title: 'ZZZ' },
    { propertyId: 'prop_1796619830688', referenceId: 'EL-PROP-13533', title: 'AGRI' }
  ];

  const deviceALocalCache = [
    authoritativeServer[0],
    { id: 'prop_old_1', title: 'Old Listing 1', status: 'LIVE', isPlatformVerified: true },
    { id: 'prop_old_2', title: 'Old Listing 2', status: 'LIVE', isPlatformVerified: true },
    { id: 'prop_1795693586414', referenceId: 'EL-PROP-39154', title: 'ZZZ', status: 'LIVE' },
    { id: 'prop_1796619830688', referenceId: 'EL-PROP-13533', title: 'AGRI', status: 'LIVE' },
    { id: 'prop_old_5', title: 'Old Listing 5', status: 'LIVE', isPlatformVerified: true }
  ];

  const deviceBLocalCache = [
    authoritativeServer[0],
    { id: 'prop_1796619830688', referenceId: 'EL-PROP-13533', title: 'AGRI', status: 'LIVE' }
  ];

  const deviceAResult = mergeServerAndFallbackProperties({
    serverProperties: authoritativeServer,
    firestoreProperties: [],
    localProperties: deviceALocalCache,
    serverFetchSucceeded: true,
    adminDeletedLedger,
    localDeletedIds: [],
    getAliasKeys: getPropertyAliasKeys,
    mergeProperty: mergeAuthoritativeProperty
  });

  const deviceBResult = mergeServerAndFallbackProperties({
    serverProperties: authoritativeServer,
    firestoreProperties: [],
    localProperties: deviceBLocalCache,
    serverFetchSucceeded: true,
    adminDeletedLedger,
    localDeletedIds: [],
    getAliasKeys: getPropertyAliasKeys,
    mergeProperty: mergeAuthoritativeProperty
  });

  assert.equal(deviceAResult.length, 1);
  assert.equal(deviceBResult.length, 1);
  assert.equal(deviceAResult[0].title, 'Kaza Venture');
  assert.equal(deviceBResult[0].title, 'Kaza Venture');
});

test('Server adminDeletedLedger evicts deleted Firestore properties and protects reused server titles', () => {
  const adminDeletedLedger = [
    { propertyId: 'prop_old_agri', referenceId: 'EL-PROP-13533', title: 'AGRI' }
  ];

  assert.equal(
    isPropertyInDeletedLedger(
      { propertyId: 'prop_old_agri', title: 'AGRI' },
      adminDeletedLedger,
      []
    ),
    true
  );

  // Stale Firestore copy of deleted property must be dropped even if localDeletedIds is empty
  const merged = mergeServerAndFallbackProperties({
    serverProperties: [
      { id: 'prop_fresh_2', propertyId: 'prop_fresh_2', title: 'AGRI', status: 'LIVE', isPublished: true }
    ],
    firestoreProperties: [
      { id: 'prop_old_agri', propertyId: 'prop_old_agri', title: 'AGRI', status: 'PENDING_VERIFICATION' }
    ],
    localProperties: [],
    serverFetchSucceeded: true,
    adminDeletedLedger,
    localDeletedIds: [],
    getAliasKeys: getPropertyAliasKeys,
    mergeProperty: mergeAuthoritativeProperty
  });

  assert.equal(merged.length, 1);
  assert.equal(merged[0].id, 'prop_fresh_2');
});

test('Offline fallback preserves local cache minus deleted items only when server fetch fails', () => {
  const offlineMerged = mergeServerAndFallbackProperties({
    serverProperties: [],
    firestoreProperties: [],
    localProperties: [
      { id: 'prop_1', title: 'Live Offline Cache', status: 'LIVE' },
      { id: 'prop_2', title: 'Deleted Locally', status: 'LIVE' }
    ],
    serverFetchSucceeded: false,
    adminDeletedLedger: [{ id: 'prop_2', title: 'Deleted Locally' }],
    localDeletedIds: [],
    getAliasKeys: getPropertyAliasKeys,
    mergeProperty: mergeAuthoritativeProperty
  });

  assert.equal(offlineMerged.length, 1);
  assert.equal(offlineMerged[0].id, 'prop_1');
});

test('AdminPortal, verificationService, and App wire authoritative cross-device synchronization', () => {
  const rootDir = process.cwd();
  const adminSrc = fs.readFileSync(path.join(rootDir, 'src/pages/AdminPortal.jsx'), 'utf8');
  const verSrc = fs.readFileSync(path.join(rootDir, 'src/firebase/verificationService.js'), 'utf8');
  const appSrc = fs.readFileSync(path.join(rootDir, 'src/App.jsx'), 'utf8');

  assert.match(adminSrc, /mergeServerAndFallbackProperties/);
  assert.match(adminSrc, /syncBrowserPropertyCachesFromServer/);
  assert.match(adminSrc, /mockApi\.replaceProperties/);
  assert.match(verSrc, /isPropertyInDeletedLedger/);
  assert.match(appSrc, /isPropertyInDeletedLedger/);
  assert.match(appSrc, /pgFetchSucceeded \? \[\] : \(mockApi\.getPublicProperties\(filters\) \|\| \[\]\)/);
});

