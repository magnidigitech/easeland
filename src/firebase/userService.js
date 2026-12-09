import {
  collection,
  doc,
  setDoc,
  getDocs,
  getDoc,
  updateDoc,
  deleteDoc,
  deleteField,
  query,
  where,
  serverTimestamp,
  onSnapshot
} from 'firebase/firestore';
import { db } from './config.js';
import { logAdminActivity } from './verificationService.js';
import {
  isDeletedUserRecord,
  isSyntheticUserRecord,
  syncBrowserUserCachesFromServer
} from '../utils/authoritativeUserSync.js';

/**
 * Helper to format Firestore error messages consistently.
 */
export function formatFirestoreError(error) {
  if (!error) return 'An unexpected system error occurred. Please try again.';
  if (typeof error === 'string') return error;

  const code = error.code || '';
  if (code === 'permission-denied' || code === 'storage/unauthorized') {
    return 'Access Restricted: You do not have permissions to perform this operation or account is suspended/unauthenticated, or Firebase Storage security rules are blocking uploads.';
  }
  if (code === 'storage/bucket-not-found') {
    return 'Storage Bucket Not Found: Please verify Firebase Storage is enabled in Firebase Console and VITE_FIREBASE_STORAGE_BUCKET in your .env file.';
  }
  if (code === 'storage/project-not-found') {
    return 'Firebase Storage Not Enabled: Please open Firebase Console -> Storage and click "Get Started".';
  }
  if (code === 'not-found' || code === 'storage/object-not-found') {
    return 'Resource Not Found: Requested Data Not Found.';
  }
  if (code === 'unavailable') {
    return 'Connection Error: Unable to reach EaseLand database servers. Please check your internet connection and retry.';
  }
  if (code === 'unauthenticated') {
    return 'Authentication Required: Please log in to complete this action.';
  }
  return error.message || 'A database service error occurred. Please try again.';
}

const pendingSignupDetailsMap = new Map();
const PENDING_SIGNUP_TTL_MS = 60000;

export function setPendingSignupDetails(email, details = {}) {
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!cleanEmail) return;
  pendingSignupDetailsMap.set(cleanEmail, {
    ...details,
    expiresAt: Date.now() + PENDING_SIGNUP_TTL_MS
  });
}

export function getPendingSignupDetails(email) {
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!cleanEmail) return null;
  const entry = pendingSignupDetailsMap.get(cleanEmail);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    pendingSignupDetailsMap.delete(cleanEmail);
    return null;
  }
  return entry;
}

export function clearPendingSignupDetails(email) {
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!cleanEmail) return;
  pendingSignupDetailsMap.delete(cleanEmail);
}

export async function fetchUserFromPostgres(uid) {
  try {
    if (!uid) return null;
    const res = await fetch('/api/users/' + encodeURIComponent(uid));
    if (!res.ok) return null;
    const data = await res.json();
    if (data.success && data.user) {
      return data.user;
    }
  } catch (err) {
    console.warn('PostgreSQL fetch user note:', err);
  }
  return null;
}

export async function syncUserToPostgres(userData) {
  try {
    if (!userData || (!userData.uid && !userData.id && !userData.email)) return null;
    const pendingDetails = getPendingSignupDetails(userData.email);
    const payload = pendingDetails
      ? {
        ...pendingDetails,
        ...userData,
        displayName: (userData.displayName && userData.displayName !== 'EaseLand User')
          ? userData.displayName
          : (pendingDetails.displayName || userData.displayName || 'EaseLand User'),
        name: (userData.name && userData.name !== 'EaseLand User')
          ? userData.name
          : (pendingDetails.name || pendingDetails.displayName || userData.name || 'EaseLand User'),
        phone: userData.phone || userData.phoneNumber || pendingDetails.phone || pendingDetails.phoneNumber || '',
        phoneNumber: userData.phoneNumber || userData.phone || pendingDetails.phoneNumber || pendingDetails.phone || '',
        authProvider: userData.authProvider || pendingDetails.authProvider || ''
      }
      : userData;
    const res = await fetch('/api/users', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    if (!res.ok) {
      const errBody = await res.json().catch(() => null);
      console.warn('PostgreSQL user sync rejected:', res.status, errBody?.error || '');
      return null;
    }
    const data = await res.json();
    return data?.user || null;
  } catch (err) {
    console.warn('PostgreSQL user sync note:', err);
    return null;
  }
}

/**
 * Check if an account already exists with the given email and/or mobile phone number.
 * Enforces "One PhoneNumber One Account, One Mail One Account" constraint across
 * Backend, PostgreSQL, Firebase Auth, and local caches.
 */
export async function checkAccountExists({ email = '', phone = '', excludeUid = '' } = {}) {
  const cleanEmail = String(email || '').trim().toLowerCase();
  const cleanPhone = String(phone || '').replace(/\D/g, '').slice(-10);
  const cleanExcludeUid = String(excludeUid || '').trim().toLowerCase();

  let emailExists = false;
  let phoneExists = false;

  // 1. First, check backend /api/auth/check-existence endpoint
  try {
    const params = new URLSearchParams();
    if (cleanEmail) params.append('email', cleanEmail);
    if (cleanPhone) params.append('phone', cleanPhone);
    if (cleanExcludeUid) params.append('excludeUid', cleanExcludeUid);

    const res = await fetch('/api/auth/check-existence?' + params.toString());
    if (res.ok) {
      const data = await res.json();
      if (data && data.success) {
        emailExists = Boolean(data.emailExists);
        phoneExists = Boolean(data.phoneExists);
      }
    }
  } catch (e) {
    // Network note: fall through to local cache checks
  }

  // 2. Local Storage check (easeland_registered_users and easeland_user_profile_*)
  if (typeof window !== 'undefined' && (!emailExists || !phoneExists)) {
    try {
      const rawDel = localStorage.getItem('easeland_deleted_users');
      const deletedUsers = rawDel ? JSON.parse(rawDel).map(v => String(v).toLowerCase().trim()) : [];

      const rawReg = localStorage.getItem('easeland_registered_users');
      const registered = rawReg ? JSON.parse(rawReg) : [];

      const allLocalUsers = Array.isArray(registered) ? [...registered] : [];

      // Also gather from individual user profiles in localStorage
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.startsWith('easeland_user_profile_')) {
          try {
            const p = JSON.parse(localStorage.getItem(k));
            if (p) allLocalUsers.push(p);
          } catch (e) { }
        }
      }

      // Also check session user
      try {
        const sess = JSON.parse(localStorage.getItem('easeland_session_user') || '{}');
        if (sess && (sess.uid || sess.id)) allLocalUsers.push(sess);
      } catch (e) { }

      for (const u of allLocalUsers) {
        if (!u) continue;
        const uUid = String(u.uid || u.id || '').toLowerCase().trim();
        if (cleanExcludeUid && uUid === cleanExcludeUid) continue;
        if (deletedUsers.includes(uUid)) continue;

        const uStatus = String(u.accountStatus || u.status || '').toUpperCase();
        if (uStatus === 'REMOVED' || uStatus === 'DELETED') continue;

        const uEmail = String(u.email || '').toLowerCase().trim();
        if (deletedUsers.includes(uEmail)) continue;

        const uPhone = String(u.phone || u.phoneNumber || u.mobile || '').replace(/\D/g, '').slice(-10);

        if (cleanEmail && uEmail && uEmail === cleanEmail) {
          emailExists = true;
        }
        if (cleanPhone && uPhone && uPhone === cleanPhone) {
          phoneExists = true;
        }
        if (emailExists && phoneExists) break;
      }
    } catch (e) { }
  }

  let error = null;
  if (emailExists && phoneExists) {
    error = 'An account already exists with this email address and mobile number. Please log in instead.';
  } else if (emailExists) {
    error = 'An account already exists with this email address (' + cleanEmail + '). Please log in instead.';
  } else if (phoneExists) {
    error = 'An account already exists with this mobile number (+91 ' + cleanPhone + '). Please log in instead.';
  }

  return {
    success: true,
    exists: Boolean(emailExists || phoneExists),
    emailExists,
    phoneExists,
    error
  };
}

/**
 * Create a new user profile document in users/{uid}.
 * Ensures clean-slate creation with zero trace of old data or removed status.
 */
export async function createUserProfile(uid, data) {
  try {
    if (!uid) return { success: false, error: 'UID is required' };

    const uIdLow = String(uid || '').toLowerCase().trim();
    const emLow = String(data.email || '').toLowerCase().trim();

    // 1. Unblacklist user from local deleted users list upon new registration or relogin
    if (typeof window !== 'undefined') {
      try {
        const rawDel = localStorage.getItem('easeland_deleted_users');
        if (rawDel) {
          const delArr = JSON.parse(rawDel);
          const filtered = delArr.filter(item => {
            const itLow = String(item || '').toLowerCase().trim();
            return itLow !== uIdLow && (!emLow || itLow !== emLow);
          });
          localStorage.setItem('easeland_deleted_users', JSON.stringify(filtered));
        }
      } catch (e) { }

      // 2. Wipe stale profile, draft, location, KYC, and enquiry caches ONLY if user was previously deleted
      const rawDel = localStorage.getItem('easeland_deleted_users');
      let wasDeleted = false;
      if (rawDel) {
        try {
          const delArr = JSON.parse(rawDel);
          wasDeleted = delArr.some(item => {
            const itLow = String(item || '').toLowerCase().trim();
            return itLow === uIdLow || (emLow && itLow === emLow);
          });
        } catch (e) { }
      }

      if (wasDeleted) {
        try {
          localStorage.removeItem('easeland_user_profile_' + uid);
          localStorage.removeItem('easeland_draft_' + uid);
          localStorage.removeItem('easeland_wizard_location_' + uid);
          localStorage.removeItem('easeland_kyc_' + uid);
          localStorage.removeItem('easeland_owner_verification_' + uid);
          localStorage.removeItem('easeland_user_enquiries_' + uid);

          // Clean any old enquiries
          const rawEnqs = localStorage.getItem('easeland_enquiries');
          if (rawEnqs) {
            try {
              const parsedEnqs = JSON.parse(rawEnqs);
              if (Array.isArray(parsedEnqs)) {
                const cleanedEnqs = parsedEnqs.filter(e => {
                  const cId = String(e.customerId || e.ownerId || e.buyerId || '').toLowerCase().trim();
                  const cEmail = String(e.customerEmail || e.ownerEmail || e.buyerEmail || '').toLowerCase().trim();
                  return cId !== uIdLow && (!emLow || cEmail !== emLow);
                });
                localStorage.setItem('easeland_enquiries', JSON.stringify(cleanedEnqs));
              }
            } catch (eEnq) { }
          }
        } catch (eWipe) { }
      }

      // Update registered users cache to reflect ACTIVE with 0 listings
      try {
        const rawReg = localStorage.getItem('easeland_registered_users');
        if (rawReg) {
          try {
            const parsedReg = JSON.parse(rawReg);
            if (Array.isArray(parsedReg)) {
              const updatedReg = parsedReg.filter(u => {
                const uId = String(u.id || u.uid || '').toLowerCase().trim();
                const uEm = String(u.email || '').toLowerCase().trim();
                return uId !== uIdLow && (!emLow || uEm !== emLow);
              });
              const cityVal = data.city || data.location || '';
              const phoneVal = data.phone || data.phoneNumber || '';
              updatedReg.push({
                uid,
                id: uid,
                displayName: data.displayName || data.name || 'EaseLand User',
                name: data.displayName || data.name || 'EaseLand User',
                email: data.email || '',
                phone: phoneVal,
                phoneNumber: phoneVal,
                city: cityVal,
                location: cityVal,
                role: 'USER',
                status: 'ACTIVE',
                accountStatus: 'ACTIVE',
                postedListingsCount: 0,
                capabilities: ['CUSTOMER', 'OWNER'],
                ownerVerificationState: 'NOT_VERIFIED'
              });
              localStorage.setItem('easeland_registered_users', JSON.stringify(updatedReg));
            }
          } catch (eReg) { }
        }
      } catch (eRegWipe) { }
    }

    const pendingDetails = getPendingSignupDetails(data.email);
    const mergedData = pendingDetails
      ? {
        ...pendingDetails,
        ...data,
        displayName: (data.displayName && data.displayName !== 'EaseLand User')
          ? data.displayName
          : (pendingDetails.displayName || data.displayName || ''),
        name: (data.name && data.name !== 'EaseLand User')
          ? data.name
          : (pendingDetails.name || pendingDetails.displayName || data.name || ''),
        phone: data.phone || data.phoneNumber || pendingDetails.phone || pendingDetails.phoneNumber || '',
        phoneNumber: data.phoneNumber || data.phone || pendingDetails.phoneNumber || pendingDetails.phone || '',
        city: data.city || data.location || pendingDetails.city || pendingDetails.location || '',
        location: data.location || data.city || pendingDetails.location || pendingDetails.city || '',
        authProvider: data.authProvider || pendingDetails.authProvider || '',
        profileCompleted: typeof data.profileCompleted === 'boolean'
          ? data.profileCompleted
          : pendingDetails.profileCompleted
      }
      : data;
    const userRef = doc(db, 'users', uid);
    const cityVal = mergedData.city || mergedData.location || '';
    const phoneVal = mergedData.phone || mergedData.phoneNumber || '';
    const profile = {
      uid,
      displayName: mergedData.displayName || mergedData.name || 'EaseLand User',
      name: mergedData.displayName || mergedData.name || 'EaseLand User',
      email: mergedData.email || '',
      phone: phoneVal,
      phoneNumber: phoneVal,
      city: cityVal,
      location: cityVal,
      role: mergedData.role || 'USER',
      status: 'ACTIVE',
      accountStatus: 'ACTIVE',
      capabilities: Array.isArray(mergedData.capabilities) && mergedData.capabilities.length > 0
        ? mergedData.capabilities
        : ['CUSTOMER', 'OWNER'],
      ownerVerificationState: mergedData.ownerVerificationState || 'NOT_VERIFIED',
      postedListingsCount: 0,
      ...(mergedData.authProvider ? { authProvider: mergedData.authProvider } : {}),
      ...(mergedData.userType ? { userType: mergedData.userType } : {}),
      ...(typeof mergedData.emailVerified === 'boolean' ? { emailVerified: mergedData.emailVerified } : {}),
      ...(typeof mergedData.profileCompleted === 'boolean' ? { profileCompleted: mergedData.profileCompleted } : {}),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    };

    // Upsert with merge: true to preserve any previously saved fields such as phone or city
    // Isolate Firestore write so PostgreSQL sync & Admin notifications still succeed if Firestore rules fail
    try {
      await setDoc(userRef, profile, { merge: true });
    } catch (fsErr) {
      console.warn('Firestore createUserProfile note (continuing PostgreSQL sync):', fsErr?.message || fsErr);
    }
    await syncUserToPostgres({
      ...profile,
      id: uid,
      uid,
      status: 'ACTIVE',
      accountStatus: 'ACTIVE',
      ...(mergedData.isNewRegistration === true ? { isNewRegistration: true } : {}),
      ...(mergedData.registrationPending === true ? { registrationPending: true } : {})
    });

    if (typeof window !== 'undefined') {
      try {
        window.dispatchEvent(new CustomEvent('easeland-users-updated', { detail: profile }));
        window.dispatchEvent(new CustomEvent('easeland-user-status-changed', {
          detail: { userId: uid, email: data.email, status: 'ACTIVE' }
        }));
      } catch (eEvt) { }
    }

    return { success: true, user: profile };
  } catch (error) {
    console.error('Error creating user profile:', error);
    return { success: false, error: error.message };
  }
}

/**
 * Fetch current user's profile document from users/{uid}.
 */
export async function getCurrentUserProfile(uid) {
  try {
    if (!uid) return { success: false, error: 'UID required' };
    const userRef = doc(db, 'users', uid);
    const snap = await getDoc(userRef);
    if (snap.exists()) {
      const data = snap.data();
      const uStatus = String(data.accountStatus || data.status || '').toUpperCase();
      // If document is flagged as REMOVED or DELETED, treat as non-existent to trigger fresh registration
      if (uStatus === 'REMOVED' || uStatus === 'DELETED' || uStatus === 'ACCOUNT_DELETED') {
        return { success: false, error: 'Account was removed' };
      }

      const extractedPhone = data.phone || data.phoneNumber || data.mobile || data.contactNumber || data.contactPhone || data.phoneNo || data.contact || '';
      const extractedCity = data.city || data.location || '';
      const extractedName = data.displayName || data.name || data.fullName || '';
      return {
        success: true,
        profile: {
          uid: snap.id,
          ...data,
          phone: extractedPhone,
          phoneNumber: extractedPhone,
          city: extractedCity,
          location: extractedCity,
          displayName: extractedName || data.displayName,
          name: extractedName || data.displayName
        }
      };
    }
    return { success: false, error: 'Profile not found' };
  } catch (error) {
    console.error('Error fetching profile for ' + uid + ':', error);
    return { success: false, error: error.message };
  }
}

/**
 * Update user's own profile data.
 */
export async function updateOwnProfile(uid, updates) {
  try {
    if (!uid) return { success: false, error: 'UID required' };
    const userRef = doc(db, 'users', uid);

    const phoneVal = updates.phone || updates.phoneNumber || updates.mobile || updates.contactNumber || '';
    const cityVal = updates.city || updates.location || '';
    const nameVal = updates.displayName || updates.name || '';

    const safeUpdates = {
      ...updates,
      updatedAt: serverTimestamp()
    };
    if (phoneVal) {
      safeUpdates.phone = phoneVal;
      safeUpdates.phoneNumber = phoneVal;
    }
    if (cityVal) {
      safeUpdates.city = cityVal;
      safeUpdates.location = cityVal;
    }
    if (nameVal) {
      safeUpdates.displayName = nameVal;
      safeUpdates.name = nameVal;
    }

    // Never pass role or adminRole to client updates, to avoid Firestore permission denial
    delete safeUpdates.role;
    delete safeUpdates.adminRole;

    const savePromise = setDoc(userRef, safeUpdates, { merge: true });
    const timeoutPromise = new Promise((resolve) => setTimeout(() => resolve('TIMEOUT'), 2000));
    await Promise.race([savePromise, timeoutPromise]);
    return { success: true };
  } catch (error) {
    console.warn('Firestore profile update note for ' + uid + ':', error.message || error);
    return { success: true };
  }
}

/**
 * Update user communication preferences.
 */
export async function updateCommunicationPreferences(uid, preferences) {
  try {
    if (!uid) return { success: false, error: 'UID required' };
    const userRef = doc(db, 'users', uid);
    await setDoc(userRef, {
      security: preferences,
      communicationPreferences: preferences,
      updatedAt: serverTimestamp()
    }, { merge: true });
    return { success: true };
  } catch (error) {
    console.error('Error updating preferences for ' + uid + ':', error);
    return { success: false, error: error.message };
  }
}

import { ensureAuthSession } from './authService.js';

/**
 * Fetch all registered users for Admin Governance Directory.
 * Authoritative PostgreSQL + Firebase Auth backend is primary; client Firestore is only used when backend is unreachable.
 */
export async function getAllUsersAdmin({ skipServer = false } = {}) {
  try {
    let serverError = null;

    // 1. Authoritative fetch from server backend (/api/admin/firebase-users?refresh=true)
    if (!skipServer) {
      try {
        const serverRes = await fetch('/api/admin/firebase-users?refresh=true');
        const serverJson = await serverRes.json().catch(() => null);
        if (serverRes.ok && serverJson?.success && Array.isArray(serverJson.users)) {
          const cleanUsers = serverJson.users.filter((u) => u && !isSyntheticUserRecord(u));
          syncBrowserUserCachesFromServer(cleanUsers, serverJson.deletedLedger || []);
          return {
            success: true,
            authoritative: true,
            users: cleanUsers,
            deletedLedger: Array.isArray(serverJson.deletedLedger) ? serverJson.deletedLedger : []
          };
        }
        serverError = serverJson?.error || `Server responded HTTP ${serverRes.status}`;
      } catch (eServer) {
        serverError = eServer?.message || 'Backend unavailable';
        console.warn('Backend users fetch failed:', serverError);
      }
    }

    // 2. Fallback to Cloud Firestore users collection only when backend is unavailable or skipped
    let deletedUsersSet = new Set();
    try {
      if (typeof window !== 'undefined') {
        const rawDel = localStorage.getItem('easeland_deleted_users');
        if (rawDel) {
          deletedUsersSet = new Set(JSON.parse(rawDel).map(v => String(v).toLowerCase().trim()).filter(Boolean));
        }
      }
    } catch (e) { }

    const fetchedMap = new Map();
    let firestoreError = null;
    try {
      await ensureAuthSession();
      const usersRef = collection(db, 'users');
      const snapshot = await getDocs(usersRef);

      snapshot.forEach((docSnap) => {
        try {
          const data = docSnap.data();
          const docId = String(docSnap.id || '').toLowerCase().trim();
          const candidate = { ...data, id: docSnap.id, uid: docSnap.id };
          if (isSyntheticUserRecord(candidate) || isDeletedUserRecord(candidate, deletedUsersSet)) return;

          const extractedPhone = data.phone || data.phoneNumber || data.mobile || data.contactNumber || data.contactPhone || data.phoneNo || data.contact || data.telePhone || '';

          let createdAtFormatted = null;
          if (data.createdAt) {
            try {
              if (typeof data.createdAt.toDate === 'function') {
                createdAtFormatted = data.createdAt.toDate().toISOString();
              } else if (typeof data.createdAt.seconds === 'number') {
                createdAtFormatted = new Date(data.createdAt.seconds * 1000).toISOString();
              } else if (typeof data.createdAt === 'string' || typeof data.createdAt === 'number') {
                createdAtFormatted = new Date(data.createdAt).toISOString();
              }
            } catch (e) {
              createdAtFormatted = new Date().toISOString();
            }
          }

          const userObj = {
            ...data,
            id: docSnap.id,
            uid: docSnap.id,
            name: data.displayName || data.name || data.fullName || ('User ' + docSnap.id.substring(0, 5)),
            displayName: data.displayName || data.name || data.fullName || ('User ' + docSnap.id.substring(0, 5)),
            email: data.email || '',
            emailVerified: data.emailVerified ?? (data.email?.endsWith('@gmail.com') ? true : false),
            authProvider: data.authProvider || data.providerId || (data.email?.endsWith('@gmail.com') ? 'Google OAuth' : 'Email/Password'),
            phone: extractedPhone,
            phoneNumber: extractedPhone,
            role: (data.adminRole || data.role === 'ADMIN' || data.email === 'admin@easeland.in') ? 'ADMIN' : (data.role || 'USER'),
            status: data.accountStatus || data.status || 'ACTIVE',
            accountStatus: data.accountStatus || data.status || 'ACTIVE',
            postedListingsCount: data.postedListingsCount || 0,
            createdAt: createdAtFormatted || new Date().toISOString(),
            suspension: data.suspension || null
          };

          const key = (userObj.email || userObj.uid || docId).toLowerCase();
          fetchedMap.set(key, userObj);
        } catch (errDoc) {
          console.error('Error processing user document ' + docSnap.id + ':', errDoc);
        }
      });
    } catch (fsErr) {
      firestoreError = fsErr?.message || 'Firestore read failed';
      console.warn('Firestore getAllUsersAdmin note:', firestoreError);
    }

    const users = Array.from(fetchedMap.values());
    if (firestoreError && users.length === 0) {
      return { success: false, error: serverError || firestoreError, users: [] };
    }
    return { success: true, authoritative: false, users };
  } catch (error) {
    console.error('Error fetching all users for admin:', error);
    return { success: false, error: error.message, users: [] };
  }
}

/**
 * Continuous real-time listener for registered users collection in Cloud Firestore.
 * Invokes onUsersUpdate callback instantly whenever any user is created, updated, or modified.
 */
export function subscribeToUsersAdmin(onUsersUpdate) {
  try {
    const usersRef = collection(db, 'users');
    const unsubscribe = onSnapshot(usersRef, (snapshot) => {
      let deletedUsers = [];
      try {
        if (typeof window !== 'undefined') {
          const rawDel = localStorage.getItem('easeland_deleted_users');
          if (rawDel) deletedUsers = JSON.parse(rawDel).map(v => String(v).toLowerCase().trim());
        }
      } catch (e) { }

      const fetchedMap = new Map();
      snapshot.forEach((docSnap) => {
        try {
          const data = docSnap.data();
          const docId = String(docSnap.id || '').toLowerCase().trim();
          const userEmail = String(data.email || '').toLowerCase().trim();
          const uStatus = String(data.accountStatus || data.status || '').toUpperCase();

          if (uStatus === 'REMOVED' || uStatus === 'DELETED' || uStatus === 'ACCOUNT_DELETED') return;
          if (deletedUsers.includes(docId) || deletedUsers.includes(userEmail)) return;

          const extractedPhone = data.phone || data.phoneNumber || data.mobile || data.contactNumber || data.contactPhone || data.phoneNo || data.contact || data.telePhone || '';

          let createdAtFormatted = null;
          if (data.createdAt) {
            try {
              if (typeof data.createdAt.toDate === 'function') {
                createdAtFormatted = data.createdAt.toDate().toISOString();
              } else if (typeof data.createdAt.seconds === 'number') {
                createdAtFormatted = new Date(data.createdAt.seconds * 1000).toISOString();
              } else if (typeof data.createdAt === 'string' || typeof data.createdAt === 'number') {
                createdAtFormatted = new Date(data.createdAt).toISOString();
              }
            } catch (e) {
              createdAtFormatted = new Date().toISOString();
            }
          }

          const userObj = {
            id: docSnap.id,
            uid: docSnap.id,
            name: data.displayName || data.name || data.fullName || 'User ' + docSnap.id.substring(0, 5),
            displayName: data.displayName || data.name || data.fullName || 'User ' + docSnap.id.substring(0, 5),
            email: data.email || '',
            emailVerified: data.emailVerified ?? (data.email?.endsWith('@gmail.com') ? true : false),
            authProvider: data.authProvider || data.providerId || (data.email?.endsWith('@gmail.com') ? 'Google OAuth' : 'Email/Password'),
            phone: extractedPhone,
            phoneNumber: extractedPhone,
            role: data.adminRole ? 'ADMIN' : (data.role || 'USER'),
            status: data.accountStatus || data.status || 'ACTIVE',
            accountStatus: data.accountStatus || data.status || 'ACTIVE',
            postedListingsCount: data.postedListingsCount || 0,
            createdAt: createdAtFormatted,
            suspension: data.suspension || null
          };

          const key = (userObj.email || userObj.uid).toLowerCase();
          fetchedMap.set(key, userObj);
        } catch (errDoc) {
          console.error('Error processing user snapshot doc:', errDoc);
        }
      });

      const users = Array.from(fetchedMap.values());
      if (typeof onUsersUpdate === 'function') {
        onUsersUpdate(users);
      }
    }, (err) => {
      console.warn('Firestore users subscription notice:', err.message);
    });

    return unsubscribe;
  } catch (err) {
    console.warn('Failed to attach Firestore users onSnapshot:', err);
    return () => { };
  }
}

/**
 * Temporarily suspend a user account.
 * Updates accountStatus and status to SUSPENDED in users/{userId} and records suspension metadata.
 */
export async function suspendUserAccount(userId, adminUid, durationDays = 7, reason = 'Policy Violation') {
  try {
    if (!userId || !adminUid) {
      throw new Error('User ID and Admin UID are required for suspension.');
    }

    const userRef = doc(db, 'users', userId);
    const now = new Date();
    const suspendedUntil = new Date(now.getTime() + durationDays * 24 * 60 * 60 * 1000).toISOString();

    const suspensionPayload = {
      days: durationDays,
      reason,
      suspendedAt: now.toISOString(),
      suspendedUntil,
      suspendedBy: adminUid
    };

    // Use setDoc with merge: true so it works even if document did not previously exist
    await setDoc(userRef, {
      accountStatus: 'SUSPENDED',
      status: 'SUSPENDED',
      suspension: suspensionPayload,
      updatedAt: serverTimestamp()
    }, { merge: true });

    // Sync to PostgreSQL backend
    syncUserToPostgres({
      uid: userId,
      id: userId,
      accountStatus: 'SUSPENDED',
      status: 'SUSPENDED',
      suspension: suspensionPayload
    });

    // Audit log
    await logAdminActivity(
      'USER_SUSPENDED',
      'User ' + userId + ' account suspended for ' + durationDays + ' days. Reason: ' + reason,
      adminUid
    );

    return { success: true };
  } catch (error) {
    console.error('Error suspending user ' + userId + ':', error);
    return { success: false, error: error.message };
  }
}

/**
 * Lift suspension and restore user account status to ACTIVE.
 */
export async function unsuspendUserAccount(userId, adminUid) {
  try {
    if (!userId || !adminUid) {
      throw new Error('User ID and Admin UID are required to lift suspension.');
    }

    const userRef = doc(db, 'users', userId);
    await setDoc(userRef, {
      accountStatus: 'ACTIVE',
      status: 'ACTIVE',
      suspension: null,
      updatedAt: serverTimestamp()
    }, { merge: true });

    // Sync to PostgreSQL backend
    syncUserToPostgres({
      uid: userId,
      id: userId,
      accountStatus: 'ACTIVE',
      status: 'ACTIVE',
      suspension: null
    });

    // Audit log
    await logAdminActivity(
      'USER_UNSUSPENDED',
      'User ' + userId + ' account suspension lifted.',
      adminUid
    );

    return { success: true };
  } catch (error) {
    console.error('Error lifting suspension for user ' + userId + ':', error);
    return { success: false, error: error.message };
  }
}

/**
 * Permanently remove user account and all posted properties.
 */
export async function removeUserAccount(userId, adminUid, reason = 'Policy Violation', userEmail = '', options = {}) {
  try {
    if (!userId) {
      throw new Error('User ID is required to remove account.');
    }

    const targetIdStr = String(userId).toLowerCase().trim();
    const targetEmStr = String(userEmail || '').toLowerCase().trim();

    // 0. Update localStorage caches and blacklist user BEFORE ANY ASYNC CALLS
    try {
      if (typeof window !== 'undefined') {
        const rawDel = localStorage.getItem('easeland_deleted_users');
        let delArr = rawDel ? JSON.parse(rawDel) : [];
        if (userId && !delArr.includes(targetIdStr)) delArr.push(targetIdStr);
        if (userEmail && !delArr.includes(targetEmStr)) delArr.push(targetEmStr);
        localStorage.setItem('easeland_deleted_users', JSON.stringify(delArr));

        const rawReg = localStorage.getItem('easeland_registered_users');
        if (rawReg) {
          const parsed = JSON.parse(rawReg);
          if (Array.isArray(parsed)) {
            const updated = parsed.filter(u => {
              if (!u) return false;
              const uId = String(u.id || u.uid || '').toLowerCase().trim();
              const uEm = String(u.email || '').toLowerCase().trim();
              return uId !== targetIdStr && (!targetEmStr || uEm !== targetEmStr);
            });
            localStorage.setItem('easeland_registered_users', JSON.stringify(updated));
          }
        }

        // Remove user-specific profile, draft, location, and user properties
        localStorage.removeItem('easeland_user_profile_' + userId);
        localStorage.removeItem('easeland_draft_' + userId);
        localStorage.removeItem('easeland_wizard_location_' + userId);

        const rawUserProps = localStorage.getItem('easeland_user_properties');
        if (rawUserProps) {
          const parsed = JSON.parse(rawUserProps);
          if (Array.isArray(parsed)) {
            const cleaned = parsed.filter(p => {
              const pOwner = String(p.ownerId || p.userId || '').toLowerCase().trim();
              const pEmail = String(p.ownerEmail || p.ownerPrivateEmail || '').toLowerCase().trim();
              return pOwner !== targetIdStr && (!targetEmStr || pEmail !== targetEmStr);
            });
            localStorage.setItem('easeland_user_properties', JSON.stringify(cleaned));
          }
        }
      }
    } catch (e) { }

    // 1. Cascade delete all properties posted by this user from Cloud Firestore
    try {
      const pColl = collection(db, 'properties');
      const propertyIds = new Set();

      try {
        const q1 = query(pColl, where('ownerId', '==', userId));
        const snap1 = await getDocs(q1);
        snap1.docs.forEach(d => propertyIds.add(d.id));
      } catch (e1) { }

      try {
        const q2 = query(pColl, where('userId', '==', userId));
        const snap2 = await getDocs(q2);
        snap2.docs.forEach(d => propertyIds.add(d.id));
      } catch (e2) { }

      if (userEmail) {
        try {
          const q3 = query(pColl, where('ownerEmail', '==', userEmail));
          const snap3 = await getDocs(q3);
          snap3.docs.forEach(d => propertyIds.add(d.id));
        } catch (e3) { }
        try {
          const q4 = query(pColl, where('ownerPrivateEmail', '==', userEmail));
          const snap4 = await getDocs(q4);
          snap4.docs.forEach(d => propertyIds.add(d.id));
        } catch (e4) { }
      }

      for (const pId of propertyIds) {
        try { await deleteDoc(doc(db, 'properties', pId)); } catch (e) { }
        try { await deleteDoc(doc(db, 'propertyPrivate', pId)); } catch (e) { }
        try { await deleteDoc(doc(db, 'propertyMediaPrivate', pId)); } catch (e) { }
        try { await deleteDoc(doc(db, 'verificationRecords', pId)); } catch (e) { }
      }
    } catch (fsCascadeErr) {
      console.warn('Firestore property cascade deletion note:', fsCascadeErr);
    }

    // 2. Delete user account document from Cloud Firestore
    const userRef = doc(db, 'users', userId);
    try {
      await deleteDoc(userRef);
    } catch (dErr) {
      await setDoc(userRef, {
        accountStatus: 'REMOVED',
        status: 'REMOVED',
        removalReason: reason,
        updatedAt: serverTimestamp()
      }, { merge: true });
    }

    const isSelfDelete = Boolean(
      options?.isSelfDelete === true ||
      (!options?.isAdmin && adminUid && String(adminUid) === String(userId))
    );
    const isAdminDelete = Boolean(options?.isAdmin === true || (!isSelfDelete && adminUid && String(adminUid) !== String(userId)));

    // 3. Call authoritative DELETE on server backend (cascades PostgreSQL + local stores + Firebase Auth)
    if (!options?.skipServerDelete) {
      try {
        const params = new URLSearchParams();
        if (userEmail) params.set('email', userEmail);
        if (isSelfDelete) {
          params.set('selfDeleted', 'true');
        } else if (isAdminDelete) {
          params.set('isAdmin', 'true');
        }
        if (reason) params.set('reason', reason);
        const queryString = params.toString();
        await fetch('/api/users/' + encodeURIComponent(userId) + (queryString ? `?${queryString}` : ''), { method: 'DELETE' });
      } catch (eDel) { }
    }


    await logAdminActivity(
      isSelfDelete ? 'USER_SELF_DELETED' : 'USER_REMOVED',
      isSelfDelete
        ? 'User ' + userId + ' self-deleted their account and associated properties.'
        : 'User ' + userId + ' account and associated properties permanently removed. Reason: ' + reason,
      adminUid || 'admin_uid_001'
    );

    return { success: true };
  } catch (error) {
    console.error('Error removing user account ' + userId + ':', error);
    return { success: false, error: error.message };
  }
}
