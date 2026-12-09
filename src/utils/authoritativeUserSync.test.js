import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  mapPgUserRow,
  isSyntheticUserRecord,
  mergeServerAndFallbackUsers,
  syncBrowserUserCachesFromServer
} from './authoritativeUserSync.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '../..');

test('mapPgUserRow maps SQL columns authoritatively even when raw_data is sparse or null', () => {
  const mappedFromCols = mapPgUserRow({
    uid: 'uid_pg_1',
    email: 'owner@example.com',
    display_name: 'Kiran Rao',
    phone: '9876543210',
    city: 'Guntur, Andhra Pradesh',
    location: 'Guntur, Andhra Pradesh',
    role: 'USER',
    account_status: 'ACTIVE',
    email_verified: true,
    raw_data: null,
    created_at: '2026-12-09T09:00:00Z'
  });

  assert.equal(mappedFromCols.uid, 'uid_pg_1');
  assert.equal(mappedFromCols.email, 'owner@example.com');
  assert.equal(mappedFromCols.displayName, 'Kiran Rao');
  assert.equal(mappedFromCols.phone, '9876543210');
  assert.equal(mappedFromCols.city, 'Guntur, Andhra Pradesh');
  assert.equal(mappedFromCols.emailVerified, true);
  assert.equal(mappedFromCols.accountStatus, 'ACTIVE');

  // SQL email_verified = true overrides stale raw_data.emailVerified = false
  const emailVerifiedRow = mapPgUserRow({
    uid: 'uid_pg_2',
    email: 'verified@example.com',
    display_name: 'Verified User',
    email_verified: true,
    raw_data: { emailVerified: false, authProvider: 'Email/Password' }
  });
  assert.equal(emailVerifiedRow.emailVerified, true);
  assert.equal(emailVerifiedRow.authProvider, 'Email/Password');
});

test('mergeServerAndFallbackUsers uses authoritative backend list cleanly and rejects synthetic/deleted users', () => {
  const serverUsers = [
    { uid: 'fb_1', email: 'alice@gmail.com', displayName: 'Alice', accountStatus: 'ACTIVE' },
    { uid: 'fb_2', email: 'rereg@gmail.com', displayName: 'Re-registered User', accountStatus: 'ACTIVE' },
    { uid: 'owner-fake', email: 'ghost@gmail.com', displayName: 'Synthetic Owner', accountStatus: 'ACTIVE' },
    { uid: 'fb_del', email: 'del@gmail.com', displayName: 'Deleted User', accountStatus: 'REMOVED' }
  ];

  const merged = mergeServerAndFallbackUsers({
    serverUsers,
    firestoreUsers: [{ uid: 'fs_only', email: 'fs@gmail.com', accountStatus: 'ACTIVE' }],
    deletedLedgerIds: ['old_deleted@gmail.com'],
    serverFetchSucceeded: true
  });

  assert.deepEqual(merged.map((u) => u.uid), ['fb_1', 'fb_2']);
  assert.equal(isSyntheticUserRecord({ uid: 'owner-123', email: 'x@y.com' }), true);
  assert.equal(isSyntheticUserRecord({ uid: 'fb_1', email: 'x@y.com' }), false);

  // Offline / DB failure fallback admits Firestore users only (still rejecting synthetic & deleted)
  const fallbackOnly = mergeServerAndFallbackUsers({
    serverUsers: [],
    firestoreUsers: [
      { uid: 'fs_1', email: 'fs@gmail.com', accountStatus: 'ACTIVE' },
      { uid: 'owner-stub', email: 'stub@gmail.com', accountStatus: 'ACTIVE' },
      { uid: 'fs_del', email: 'deleted@gmail.com', accountStatus: 'REMOVED' }
    ],
    deletedLedgerIds: [],
    serverFetchSucceeded: false
  });
  assert.deepEqual(fallbackOnly.map((u) => u.uid), ['fs_1']);
});

test('syncBrowserUserCachesFromServer unblacklists active server users from stale localStorage deleted list', () => {
  const store = new Map([
    ['easeland_deleted_users', JSON.stringify(['rejoined@gmail.com', 'permdeleted@gmail.com'])],
    ['easeland_registered_users', JSON.stringify([{ uid: 'stale_local', email: 'stale@gmail.com' }])]
  ]);

  const prevWindow = globalThis.window;
  const prevLocalStorage = globalThis.localStorage;
  globalThis.window = {};
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v))
  };

  try {
    syncBrowserUserCachesFromServer(
      [{ uid: 'uid_new', email: 'rejoined@gmail.com', displayName: 'Rejoined', accountStatus: 'ACTIVE' }],
      ['permdeleted@gmail.com']
    );

    const registered = JSON.parse(store.get('easeland_registered_users'));
    const deleted = JSON.parse(store.get('easeland_deleted_users'));
    assert.equal(registered.length, 1);
    assert.equal(registered[0].email, 'rejoined@gmail.com');
    assert.equal(deleted.includes('rejoined@gmail.com'), false);
    assert.equal(deleted.includes('permdeleted@gmail.com'), true);
  } finally {
    globalThis.window = prevWindow;
    globalThis.localStorage = prevLocalStorage;
  }
});

test('Regression: no mock auth fallback or client User Governance localStorage/propertyOwnerUsers pollution remains', () => {
  const serverSrc = fs.readFileSync(path.join(rootDir, 'server.js'), 'utf8');
  const adminSrc = fs.readFileSync(path.join(rootDir, 'src/pages/AdminPortal.jsx'), 'utf8');
  const authSrc = fs.readFileSync(path.join(rootDir, 'src/context/AuthContext.jsx'), 'utf8');
  const userServiceSrc = fs.readFileSync(path.join(rootDir, 'src/firebase/userService.js'), 'utf8');

  assert.doesNotMatch(authSrc, /mockUid\s*=\s*'user_'/);
  assert.doesNotMatch(adminSrc, /propertyOwnerUsers/);
  assert.doesNotMatch(adminSrc, /localRegisteredUsers/);
  assert.match(adminSrc, /\/api\/admin\/firebase-users\?refresh=true/);
  assert.match(adminSrc, /mergeServerAndFallbackUsers/);
  assert.match(adminSrc, /syncBrowserUserCachesFromServer/);

  assert.match(userServiceSrc, /\/api\/admin\/firebase-users\?refresh=true/);
  assert.match(userServiceSrc, /authoritative:\s*true/);

  assert.match(authSrc, /if \(!pgUser && activeUserObj\.email\)/);
  assert.match(authSrc, /!pendingSignup && !isAnonymousSession && resolvedAuthEmail/);

  assert.match(serverSrc, /mapPgUserRow/);
  assert.match(serverSrc, /CRITICAL: PostgreSQL fetch users failed in \/api\/admin\/firebase-users/);
  assert.match(serverSrc, /missingFromPg/);
  assert.match(serverSrc, /email_verified = CASE WHEN EXCLUDED\.email_verified THEN true ELSE users\.email_verified END/);
});

