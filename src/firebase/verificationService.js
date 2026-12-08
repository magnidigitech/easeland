import {
  collection,
  doc,
  getDoc,
  getDocs,
  setDoc,
  updateDoc,
  query,
  where,
  orderBy,
  limit,
  startAfter,
  serverTimestamp
} from 'firebase/firestore';
import { db } from './config.js';
import { ListingStatus, VerificationStatus, MediaStatus } from './schema.js';
import { formatFirestoreError } from './userService.js';
import {
  getPropertyAliasKeys,
  mergeAuthoritativeProperty,
  shouldIncludeInVerificationQueue
} from '../utils/verificationQueueFilter.js';
import { isPropertyInDeletedLedger } from '../utils/authoritativePropertySync.js';

/**
 * Log Administrative Action to activityLogs collection
 */
export async function logAdminActivity(actionType, details, adminUid, adminName = 'EaseLand Auditor') {
  try {
    const logRef = doc(collection(db, 'activityLogs'));
    await setDoc(logRef, {
      logId: logRef.id,
      actionType,
      details,
      adminUid,
      adminName,
      timestamp: serverTimestamp()
    });
  } catch (err) {
    console.warn('Activity logging note:', err.message);
  }
}

/**
 * Get verification queue for EaseLand Admin Auditors
 */
export async function getVerificationQueue({
  statusFilter = 'ALL_PENDING', // 'ALL_PENDING', 'PENDING_VERIFICATION', 'UNDER_REVIEW', 'CHANGES_REQUIRED', 'LIVE', 'REJECTED'
  propertyType = null,
  pageSize = 50,
  lastDoc = null
} = {}) {
  try {
    let targetStatuses = [ListingStatus.PENDING_VERIFICATION, ListingStatus.UNDER_REVIEW];
    if (statusFilter && statusFilter !== 'ALL_PENDING' && ListingStatus[statusFilter]) {
      targetStatuses = [ListingStatus[statusFilter]];
    }

    let q = query(
      collection(db, 'properties'),
      where('listingStatus', 'in', targetStatuses)
    );

    if (propertyType && propertyType !== 'All') {
      q = query(q, where('propertyType', '==', propertyType));
    }

    const snap = await getDocs(q);
    let properties = snap.docs.map(doc => ({ id: doc.id, propertyId: doc.id, ...doc.data() }));

    // Authoritative PostgreSQL properties ALWAYS override stale Firestore docs (including non-pending closures)
    if (typeof window !== 'undefined') {
      try {
        const pgRes = await fetch('/api/properties');
        if (pgRes.ok) {
          const pgData = await pgRes.json();
          if (pgData.success && Array.isArray(pgData.properties)) {
            const pMap = new Map();
            const aliasToKey = new Map();

            properties.forEach(p => {
              const id = String(p.propertyId || p.id || '');
              if (!id) return;
              pMap.set(id, p);
              getPropertyAliasKeys(p).forEach(a => aliasToKey.set(a, id));
            });

            pgData.properties.forEach(p => {
              if (!p) return;
              const id = String(p.propertyId || p.id || '');
              if (!id) return;
              const existingKey = aliasToKey.get(id.toLowerCase()) ||
                getPropertyAliasKeys(p).map(a => aliasToKey.get(a)).find(Boolean) ||
                id;
              const prev = pMap.get(existingKey) || {};
              const merged = mergeAuthoritativeProperty(prev, p);
              pMap.set(existingKey, merged);
              getPropertyAliasKeys(merged).forEach(a => aliasToKey.set(a, existingKey));
            });

            const deletedLedger = Array.isArray(pgData.adminDeletedLedger) ? pgData.adminDeletedLedger : [];
            properties = Array.from(pMap.values()).filter(
              p => shouldIncludeInVerificationQueue(p) && !isPropertyInDeletedLedger(p, deletedLedger, [])
            );
          }
        }
      } catch (e) {}
    }

    // Sort in memory by createdAt ascending
    properties.sort((a, b) => {
      const tA = a.createdAt?.seconds ? a.createdAt.seconds * 1000 : (new Date(a.createdAt || 0).getTime() || 0);
      const tB = b.createdAt?.seconds ? b.createdAt.seconds * 1000 : (new Date(b.createdAt || 0).getTime() || 0);
      return tA - tB;
    });

    return {
      success: true,
      properties,
      lastDoc: null,
      hasMore: false
    };
  } catch (error) {
    console.warn('getVerificationQueue fetch note:', error);
    return { success: true, properties: [] };
  }
}


/**
 * Fetch complete verification workspace evidence payload for a property (Admin ONLY)
 */
export async function getVerificationWorkspaceData(propertyId) {
  try {
    if (!propertyId) return { success: false, error: 'Property ID is required.' };

    // 1. Fetch main property doc
    const propRef = doc(db, 'properties', propertyId);
    const propSnap = await getDoc(propRef);
    if (!propSnap.exists()) {
      return { success: false, error: 'Property record not found.' };
    }
    const propertyData = propSnap.data();

    // 2. Fetch owner private data
    let privateData = null;
    try {
      const privateSnap = await getDoc(doc(db, 'propertyPrivate', propertyId));
      if (privateSnap.exists()) {
        privateData = privateSnap.data();
      }
    } catch (e) {
      console.warn('Private doc fetch note:', e.message);
    }

    // 3. Fetch confidential documents
    let documents = [];
    try {
      const docsQuery = query(
        collection(db, 'propertyDocuments'),
        where('propertyId', '==', propertyId)
      );
      const docsSnap = await getDocs(docsQuery);
      documents = docsSnap.docs.map(d => d.data());
    } catch (e) {
      console.warn('Document list fetch note:', e.message);
    }

    // 4. Fetch verification history
    let verificationRecords = [];
    try {
      const verQuery = query(
        collection(db, 'verificationRecords'),
        where('propertyId', '==', propertyId),
        orderBy('timestamp', 'desc')
      );
      const verSnap = await getDocs(verQuery);
      verificationRecords = verSnap.docs.map(d => d.data());
    } catch (e) {
      console.warn('Verification records fetch note:', e.message);
    }

    return {
      success: true,
      workspace: {
        property: propertyData,
        privateData,
        documents,
        verificationRecords
      }
    };
  } catch (error) {
    return { success: false, error: formatFirestoreError(error) };
  }
}

/**
 * Admin Action: Start Property Review (Transitions PENDING_VERIFICATION -> UNDER_REVIEW)
 */
export async function startPropertyReview(propertyId, adminUid, adminName = 'EaseLand Auditor') {
  try {
    if (!propertyId || !adminUid) return { success: false, error: 'Property ID and Admin UID are required.' };
    const propRef = doc(db, 'properties', propertyId);
    const snap = await getDoc(propRef);
    if (!snap.exists()) return { success: false, error: 'Property not found.' };

    const currentStatus = snap.data().listingStatus;
    if (currentStatus === ListingStatus.PENDING_VERIFICATION) {
      await updateDoc(propRef, {
        listingStatus: ListingStatus.UNDER_REVIEW,
        assignedAuditorId: adminUid,
        updatedAt: serverTimestamp()
      });

      const verRef = doc(collection(db, 'verificationRecords'));
      await setDoc(verRef, {
        verificationId: verRef.id,
        propertyId,
        adminId: adminUid,
        adminName,
        action: 'REVIEW_STARTED',
        previousStatus: currentStatus,
        newStatus: ListingStatus.UNDER_REVIEW,
        auditorNotes: 'Audit review started by Admin.',
        timestamp: serverTimestamp()
      });

      await logAdminActivity('PROPERTY_REVIEW_STARTED', `Review started for property ${propertyId}`, adminUid, adminName);
    }

    return { success: true };
  } catch (error) {
    return { success: false, error: formatFirestoreError(error) };
  }
}

/**
 * Admin Action: Approve Property Verification & Transition to LIVE
 */
export async function approvePropertyVerification(propertyId, adminUid, adminName = 'EaseLand Auditor', notes = '', options = {}) {
  try {
    if (!propertyId || !adminUid) return { success: false, error: 'Property ID and Admin UID are required.' };
    const { skipPostgresSync = false, authoritativeProperty = null } = options || {};

    let propData = authoritativeProperty && typeof authoritativeProperty === 'object' ? { ...authoritativeProperty } : {};
    if (Object.keys(propData).length === 0 && typeof window !== 'undefined') {
      try {
        const pgRes = await fetch('/api/properties/' + encodeURIComponent(propertyId));
        if (pgRes.ok) {
          const pgJson = await pgRes.json();
          if (pgJson.success && pgJson.property) propData = pgJson.property;
        }
      } catch (e) {}
    }
    if (Object.keys(propData).length === 0) {
      try {
        const propRef = doc(db, 'properties', propertyId);
        const snap = await getDoc(propRef);
        if (snap.exists()) propData = snap.data();
      } catch (e) {}
    }

    if (!propData || Object.keys(propData).length === 0) {
      try {
        const { mockApi } = await import('../services/mockApi.js');
        const pObj = mockApi.getPropertyById(propertyId);
        if (pObj) propData = pObj;
      } catch (e) {}
    }

    const pendingEdits = propData.pendingReauditData || propData.pendingEdits || {};
    const merged = { ...propData, ...pendingEdits };
    const approvedMedia = (Array.isArray(merged.media) ? merged.media : []).map((m) => (
      m && typeof m === 'object' ? { ...m, verificationStatus: MediaStatus.APPROVED } : m
    ));
    let derived = {};
    try {
      const { computeDerivedPropertyFields } = await import('./propertyService.js');
      derived = computeDerivedPropertyFields(merged);
    } catch (e) {}

    const updatedPayload = {
      ...propData,
      ...pendingEdits,
      ...derived,
      media: approvedMedia,
      publicApprovedMedia: approvedMedia,
      propertyId,
      id: propertyId,
      hasPendingEdits: false,
      reAuditStatus: null,
      pendingReauditData: null,
      pendingEdits: null,
      listingStatus: ListingStatus.LIVE,
      listing_status: ListingStatus.LIVE,
      status: ListingStatus.LIVE,
      isPlatformVerified: true,
      isPublished: true,
      is_published: true,
      isAdmin: true,
      isAdminAction: true,
      isAdminApproval: true,
      adminVerified: true,
      isOwnerDraftEdit: false,
      isOwnerSubmission: false,
      isExplicitVerificationSubmit: false,
      verificationNotes: notes || 'Verified & Approved by EaseLand Senior Admin Auditor.',
      verifiedDate: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };

    // 1. ALWAYS sync to PostgreSQL API (/api/properties) unless caller already synced authoritatively
    if (!skipPostgresSync) {
      try {
        const { syncPropertyToPostgres } = await import('./propertyService.js');
        await syncPropertyToPostgres(updatedPayload);
      } catch (e) {}
    }

    // 2. ALWAYS sync to mockApi & local storage
    try {
      const { mockApi } = await import('../services/mockApi.js');
      mockApi.addProperty(updatedPayload, false);
    } catch (e) {}

    if (typeof window !== 'undefined') {
      try {
        const rawSub = localStorage.getItem('easeland_submitted_properties');
        if (rawSub) {
          const parsedSub = JSON.parse(rawSub);
          if (Array.isArray(parsedSub)) {
            localStorage.setItem('easeland_submitted_properties', JSON.stringify(parsedSub.filter(id => String(id) !== String(propertyId))));
          }
        }
      } catch (e) {}
      window.dispatchEvent(new CustomEvent('easeland-property-updated', { detail: updatedPayload }));
    }

    // 3. Firestore non-blocking update
    try {
      const propRef = doc(db, 'properties', propertyId);
      await updateDoc(propRef, {
        ...pendingEdits,
        ...derived,
        media: approvedMedia,
        publicApprovedMedia: approvedMedia,
        hasPendingEdits: false,
        reAuditStatus: null,
        pendingReauditData: null,
        pendingEdits: null,
        listingStatus: ListingStatus.LIVE,
        listing_status: ListingStatus.LIVE,
        status: ListingStatus.LIVE,
        isPlatformVerified: true,
        isPublished: true,
        is_published: true,
        isAdmin: true,
        isAdminApproval: true,
        adminVerified: true,
        isOwnerDraftEdit: false,
        isOwnerSubmission: false,
        isExplicitVerificationSubmit: false,
        verificationStatus: 'Platform Verified',
        verifiedDate: serverTimestamp(),
        verificationNotes: notes || 'Verified & Approved by EaseLand Senior Admin Auditor.',
        updatedAt: serverTimestamp()
      });

      const verRef = doc(collection(db, 'verificationRecords'));
      await setDoc(verRef, {
        verificationId: verRef.id,
        propertyId,
        ownerId: propData.ownerId || '',
        adminId: adminUid,
        adminName,
        action: 'APPROVED',
        previousStatus: propData.listingStatus || 'PENDING_VERIFICATION',
        newStatus: ListingStatus.LIVE,
        auditorNotes: notes || 'Property verified and approved for live discovery.',
        timestamp: serverTimestamp()
      });

      await logAdminActivity('PROPERTY_APPROVED', 'Property ' + propertyId + ' (' + (propData.title || '') + ') approved for LIVE marketplace by ' + adminName, adminUid, adminName);
    } catch (fsErr) {
      console.warn('Firestore approval save fallback:', fsErr.message);
    }

    return { success: true };
  } catch (error) {
    return { success: false, error: formatFirestoreError(error) };
  }
}

/**
 * Admin Action: Reject Proposed Edits on a LIVE property (Previous Approved Listing remains LIVE)
 */
export async function rejectPropertyEdits(propertyId, adminUid, adminName = 'EaseLand Auditor', notes = '', options = {}) {
  try {
    if (!propertyId || !adminUid) return { success: false, error: 'Property ID and Admin UID are required.' };
    const { skipPostgresSync = false, authoritativeProperty = null } = options || {};

    let propData = authoritativeProperty && typeof authoritativeProperty === 'object' ? { ...authoritativeProperty } : {};
    if (Object.keys(propData).length === 0) {
      try {
        const propRef = doc(db, 'properties', propertyId);
        const snap = await getDoc(propRef);
        if (snap.exists()) propData = snap.data();
      } catch (e) {}
    }

    if (!propData || Object.keys(propData).length === 0) {
      try {
        const { mockApi } = await import('../services/mockApi.js');
        const pObj = mockApi.getPropertyById(propertyId);
        if (pObj) propData = pObj;
      } catch (e) {}
    }

    const updatedPayload = {
      ...propData,
      propertyId,
      id: propertyId,
      hasPendingEdits: false,
      reAuditStatus: 'EDITS_REJECTED',
      pendingReauditData: null,
      pendingEdits: null,
      listingStatus: ListingStatus.LIVE,
      listing_status: ListingStatus.LIVE,
      status: ListingStatus.LIVE,
      isPlatformVerified: true,
      isPublished: true,
      is_published: true,
      isAdmin: true,
      isAdminAction: true,
      isOwnerDraftEdit: false,
      isOwnerSubmission: false,
      isExplicitVerificationSubmit: false,
      adminFeedback: notes || 'Proposed changes rejected by Admin. Previously approved details remain live.',
      verificationNotes: notes || 'Proposed changes rejected by Admin. Previously approved details remain live.',
      updatedAt: new Date().toISOString()
    };

    if (!skipPostgresSync) {
      try {
        const { syncPropertyToPostgres } = await import('./propertyService.js');
        await syncPropertyToPostgres(updatedPayload);
      } catch (e) {}
    }

    try {
      const { mockApi } = await import('../services/mockApi.js');
      mockApi.addProperty(updatedPayload, false);
    } catch (e) {}

    if (typeof window !== 'undefined') {
      try {
        const rawSub = localStorage.getItem('easeland_submitted_properties');
        if (rawSub) {
          const parsedSub = JSON.parse(rawSub);
          if (Array.isArray(parsedSub)) {
            localStorage.setItem('easeland_submitted_properties', JSON.stringify(parsedSub.filter(id => String(id) !== String(propertyId))));
          }
        }
      } catch (e) {}
      window.dispatchEvent(new CustomEvent('easeland-property-updated', { detail: updatedPayload }));
    }

    try {
      const propRef = doc(db, 'properties', propertyId);
      await updateDoc(propRef, {
        hasPendingEdits: false,
        reAuditStatus: 'EDITS_REJECTED',
        pendingReauditData: null,
        pendingEdits: null,
        adminFeedback: notes || 'Proposed changes rejected by Admin.',
        updatedAt: serverTimestamp()
      });
    } catch (e) {}

    return { success: true };
  } catch (error) {
    return { success: false, error: formatFirestoreError(error) };
  }
}

/**
 * Admin Action: Update individual media item verification status
 */
export async function updateMediaItemVerificationStatus(propertyId, adminUid, mediaId, newStatus) {
  try {
    if (!propertyId || !adminUid || !mediaId || !newStatus) {
      return { success: false, error: 'Property ID, Admin UID, Media ID, and Status are required.' };
    }
    const propRef = doc(db, 'properties', propertyId);
    let propData = {};
    try {
      const snap = await getDoc(propRef);
      if (snap.exists()) propData = snap.data();
    } catch (e) {}

    const mediaPrivateRef = doc(db, 'propertyMediaPrivate', propertyId);
    let masterMedia = [];
    try {
      const pSnap = await getDoc(mediaPrivateRef);
      if (pSnap.exists()) {
        masterMedia = Array.isArray(pSnap.data().masterMedia) ? pSnap.data().masterMedia : [];
      } else {
        masterMedia = Array.isArray(propData.media) ? propData.media : [];
      }
    } catch (e) {
      masterMedia = Array.isArray(propData.media) ? propData.media : [];
    }

    const updatedMasterMedia = masterMedia.map(item => {
      if (item.mediaId === mediaId) {
        return { ...item, verificationStatus: newStatus };
      }
      return item;
    });

    const publicApprovedMedia = updatedMasterMedia.filter(
      item => item && item.verificationStatus === MediaStatus.APPROVED
    );

    try {
      await setDoc(mediaPrivateRef, {
        propertyId,
        ownerId: propData.ownerId || '',
        masterMedia: updatedMasterMedia,
        updatedAt: serverTimestamp()
      }, { merge: true });

      await updateDoc(propRef, {
        publicApprovedMedia,
        updatedAt: serverTimestamp()
      });
    } catch (e) {}

    return { success: true };
  } catch (error) {
    return { success: false, error: formatFirestoreError(error) };
  }
}

/**
 * Admin Action: Request Changes from Property Owner
 */
export async function requestVerificationChanges(propertyId, adminUid, adminName = 'EaseLand Auditor', notes = '', checklist = [], options = {}) {
  try {
    if (!propertyId || !adminUid) return { success: false, error: 'Property ID and Admin UID are required.' };
    const { skipPostgresSync = false, authoritativeProperty = null } = options || {};

    let propData = authoritativeProperty && typeof authoritativeProperty === 'object' ? { ...authoritativeProperty } : {};
    if (Object.keys(propData).length === 0) {
      try {
        const propRef = doc(db, 'properties', propertyId);
        const snap = await getDoc(propRef);
        if (snap.exists()) propData = snap.data();
      } catch (e) {}
    }

    const updatedPayload = {
      ...propData,
      propertyId,
      id: propertyId,
      listingStatus: ListingStatus.CHANGES_REQUIRED,
      status: ListingStatus.CHANGES_REQUIRED,
      listing_status: ListingStatus.CHANGES_REQUIRED,
      isPublished: false,
      is_published: false,
      isPlatformVerified: false,
      isAdmin: true,
      isAdminAction: true,
      isOwnerDraftEdit: false,
      isOwnerSubmission: false,
      isExplicitVerificationSubmit: false,
      hasPendingEdits: false,
      pendingReauditData: null,
      reAuditStatus: null,
      verificationNotes: notes,
      ownerFacingNotes: notes,
      adminNotes: notes,
      adminFeedback: notes,
      updatedAt: new Date().toISOString()
    };

    try {
      if (!skipPostgresSync) {
        const { syncPropertyToPostgres } = await import('./propertyService.js');
        await syncPropertyToPostgres(updatedPayload);
      }
      const { mockApi } = await import('../services/mockApi.js');
      mockApi.addProperty(updatedPayload, true);
    } catch (e) {}

    if (typeof window !== 'undefined') {
      try {
        const rawSub = localStorage.getItem('easeland_submitted_properties');
        if (rawSub) {
          const parsedSub = JSON.parse(rawSub);
          if (Array.isArray(parsedSub)) {
            localStorage.setItem('easeland_submitted_properties', JSON.stringify(parsedSub.filter(id => String(id) !== String(propertyId))));
          }
        }
      } catch (e) {}
      window.dispatchEvent(new CustomEvent('easeland-property-updated', { detail: updatedPayload }));
    }

    try {
      const propRef = doc(db, 'properties', propertyId);
      await updateDoc(propRef, {
        listingStatus: ListingStatus.CHANGES_REQUIRED,
        status: ListingStatus.CHANGES_REQUIRED,
        isPublished: false,
        isPlatformVerified: false,
        hasPendingEdits: false,
        pendingReauditData: null,
        reAuditStatus: null,
        verificationStatus: 'Changes Requested',
        verificationNotes: notes,
        ownerFacingNotes: notes,
        adminNotes: notes,
        adminFeedback: notes,
        updatedAt: serverTimestamp()
      });

      const privateRef = doc(db, 'propertyPrivate', propertyId);
      await setDoc(privateRef, {
        propertyId,
        ownerId: propData.ownerId || '',
        ownerFacingNotes: notes,
        changesRequestedChecklist: checklist,
        updatedAt: serverTimestamp()
      }, { merge: true });

      const verRef = doc(collection(db, 'verificationRecords'));
      await setDoc(verRef, {
        verificationId: verRef.id,
        propertyId,
        ownerId: propData.ownerId || '',
        adminId: adminUid,
        adminName,
        action: 'CHANGES_REQUESTED',
        previousStatus: propData.listingStatus || 'PENDING_VERIFICATION',
        newStatus: ListingStatus.CHANGES_REQUIRED,
        auditorNotes: notes,
        timestamp: serverTimestamp()
      });

      await logAdminActivity('PROPERTY_CHANGES_REQUESTED', `Changes requested for property ${propertyId} by ${adminName}`, adminUid, adminName);
    } catch (fsErr) {
      console.warn('Firestore request changes fallback:', fsErr.message);
    }

    return { success: true };
  } catch (error) {
    return { success: false, error: formatFirestoreError(error) };
  }
}

/**
 * Admin Action: Reject Property Listing
 */
export async function rejectPropertyVerification(propertyId, adminUid, adminName = 'EaseLand Auditor', notes = '', options = {}) {
  try {
    if (!propertyId || !adminUid) return { success: false, error: 'Property ID and Admin UID are required.' };
    if (!notes || notes.trim().length < 5) {
      return { success: false, error: 'Detailed rejection explanation is required before rejecting a listing.' };
    }
    const { skipPostgresSync = false, authoritativeProperty = null } = options || {};

    let propData = authoritativeProperty && typeof authoritativeProperty === 'object' ? { ...authoritativeProperty } : {};
    if (Object.keys(propData).length === 0) {
      try {
        const propRef = doc(db, 'properties', propertyId);
        const snap = await getDoc(propRef);
        if (snap.exists()) propData = snap.data();
      } catch (e) {}
    }

    const updatedPayload = {
      ...propData,
      propertyId,
      id: propertyId,
      listingStatus: ListingStatus.REJECTED,
      status: ListingStatus.REJECTED,
      listing_status: ListingStatus.REJECTED,
      isPublished: false,
      is_published: false,
      isPlatformVerified: false,
      isAdmin: true,
      isAdminAction: true,
      isOwnerDraftEdit: false,
      isOwnerSubmission: false,
      isExplicitVerificationSubmit: false,
      hasPendingEdits: false,
      pendingReauditData: null,
      reAuditStatus: null,
      verificationNotes: notes,
      ownerFacingNotes: notes,
      adminNotes: notes,
      adminFeedback: notes,
      updatedAt: new Date().toISOString()
    };

    try {
      if (!skipPostgresSync) {
        const { syncPropertyToPostgres } = await import('./propertyService.js');
        await syncPropertyToPostgres(updatedPayload);
      }
      const { mockApi } = await import('../services/mockApi.js');
      mockApi.addProperty(updatedPayload, true);
    } catch (e) {}

    if (typeof window !== 'undefined') {
      try {
        const rawSub = localStorage.getItem('easeland_submitted_properties');
        if (rawSub) {
          const parsedSub = JSON.parse(rawSub);
          if (Array.isArray(parsedSub)) {
            localStorage.setItem('easeland_submitted_properties', JSON.stringify(parsedSub.filter(id => String(id) !== String(propertyId))));
          }
        }
      } catch (e) {}
      window.dispatchEvent(new CustomEvent('easeland-property-updated', { detail: updatedPayload }));
    }

    try {
      const propRef = doc(db, 'properties', propertyId);
      await updateDoc(propRef, {
        listingStatus: ListingStatus.REJECTED,
        status: ListingStatus.REJECTED,
        isPublished: false,
        isPlatformVerified: false,
        hasPendingEdits: false,
        pendingReauditData: null,
        reAuditStatus: null,
        verificationStatus: 'Rejected',
        verificationNotes: notes,
        ownerFacingNotes: notes,
        adminNotes: notes,
        adminFeedback: notes,
        updatedAt: serverTimestamp()
      });

      const verRef = doc(collection(db, 'verificationRecords'));
      await setDoc(verRef, {
        verificationId: verRef.id,
        propertyId,
        ownerId: propData.ownerId || '',
        adminId: adminUid,
        adminName,
        action: 'REJECTED',
        previousStatus: propData.listingStatus || 'PENDING_VERIFICATION',
        newStatus: ListingStatus.REJECTED,
        auditorNotes: notes,
        timestamp: serverTimestamp()
      });

      await logAdminActivity('PROPERTY_REJECTED', `Property ${propertyId} rejected by ${adminName}`, adminUid, adminName);
    } catch (fsErr) {
      console.warn('Firestore rejection save fallback:', fsErr.message);
    }

    return { success: true };
  } catch (error) {
    return { success: false, error: formatFirestoreError(error) };
  }
}
