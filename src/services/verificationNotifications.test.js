import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  detectVerificationMailEvent,
  extractOwnerEmailCandidates,
  formatPropertyEmailSummary
} from '../utils/verificationNotifications.js';
import {
  buildAdminPropertySubmissionEmailPayload,
  buildOwnerPropertyDecisionEmailPayload,
  clearJmapContextCache,
  resolveAdminNotificationEmails,
  sendStalwartAdminPropertySubmissionNotification,
  sendStalwartOwnerPropertyDecisionNotification
} from './stalwartMail.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

test('detectVerificationMailEvent: draft save triggers nothing; initial post triggers ADMIN_NEW_SUBMISSION', () => {
  const draftOnly = detectVerificationMailEvent({
    previousProperty: {},
    nextProperty: { listingStatus: 'DRAFT', title: 'Plot 12' },
    incomingPayload: { listingStatus: 'DRAFT' }
  });
  assert.equal(draftOnly, null);

  const initialPost = detectVerificationMailEvent({
    previousProperty: { listingStatus: 'DRAFT' },
    nextProperty: { propertyId: 'p1', listingStatus: 'PENDING_VERIFICATION', title: 'Plot 12' },
    incomingPayload: { listingStatus: 'PENDING_VERIFICATION', isOwnerSubmission: true }
  });
  assert.equal(initialPost?.eventType, 'ADMIN_NEW_SUBMISSION');
  assert.equal(initialPost?.submissionKind, 'INITIAL');

  const duplicatePending = detectVerificationMailEvent({
    previousProperty: { listingStatus: 'PENDING_VERIFICATION' },
    nextProperty: { listingStatus: 'PENDING_VERIFICATION' },
    incomingPayload: { listingStatus: 'PENDING_VERIFICATION' }
  });
  assert.equal(duplicatePending, null);
});

test('detectVerificationMailEvent: resubmission and live re-audit trigger ADMIN_NEW_SUBMISSION with accurate snapshot', () => {
  const resubmission = detectVerificationMailEvent({
    previousProperty: { listingStatus: 'CHANGES_REQUIRED' },
    nextProperty: { propertyId: 'p2', listingStatus: 'PENDING_VERIFICATION', title: 'Updated Villa' },
    incomingPayload: { listingStatus: 'PENDING_VERIFICATION' }
  });
  assert.equal(resubmission?.eventType, 'ADMIN_NEW_SUBMISSION');
  assert.equal(resubmission?.submissionKind, 'RESUBMISSION');

  const reAudit = detectVerificationMailEvent({
    previousProperty: { listingStatus: 'LIVE', hasPendingEdits: false, reAuditStatus: null },
    nextProperty: {
      propertyId: 'p2',
      referenceId: 'EL-PROP-p2',
      ownerId: 'u1',
      listingStatus: 'LIVE',
      title: 'Old Title',
      hasPendingEdits: true,
      reAuditStatus: 'PENDING_VERIFICATION',
      pendingReauditData: { title: 'Revised Corner Plot', price: 5200000 }
    },
    incomingPayload: { hasPendingEdits: true, reAuditStatus: 'PENDING_VERIFICATION', isOwnerSubmission: true }
  });
  assert.equal(reAudit?.eventType, 'ADMIN_NEW_SUBMISSION');
  assert.equal(reAudit?.submissionKind, 'REAUDIT');
  assert.equal(reAudit?.propertySnapshot.title, 'Revised Corner Plot');

  // Explicit resubmission when status was ALREADY PENDING_VERIFICATION (e.g. Edit Listing -> Submit again)
  const repeatPendingSubmit = detectVerificationMailEvent({
    previousProperty: { listingStatus: 'PENDING_VERIFICATION' },
    nextProperty: { propertyId: 'p3', listingStatus: 'PENDING_VERIFICATION', title: 'Edited Pending Plot' },
    incomingPayload: { listingStatus: 'PENDING_VERIFICATION', isExplicitVerificationSubmit: true }
  });
  assert.equal(repeatPendingSubmit?.eventType, 'ADMIN_NEW_SUBMISSION');
  assert.equal(repeatPendingSubmit?.submissionKind, 'RESUBMISSION');

  // Explicit re-audit submit after /api/upload pre-flagged reAuditStatus='PENDING_VERIFICATION'
  const repeatReAuditSubmit = detectVerificationMailEvent({
    previousProperty: { listingStatus: 'LIVE', hasPendingEdits: true, reAuditStatus: 'PENDING_VERIFICATION' },
    nextProperty: {
      propertyId: 'p4',
      listingStatus: 'LIVE',
      hasPendingEdits: true,
      reAuditStatus: 'PENDING_VERIFICATION',
      pendingReauditData: { title: 'New Photo + Price' }
    },
    incomingPayload: {
      hasPendingEdits: true,
      reAuditStatus: 'PENDING_VERIFICATION',
      isOwnerSubmission: true,
      isExplicitVerificationSubmit: true
    }
  });
  assert.equal(repeatReAuditSubmit?.eventType, 'ADMIN_NEW_SUBMISSION');
  assert.equal(repeatReAuditSubmit?.submissionKind, 'REAUDIT');
  assert.equal(repeatReAuditSubmit?.propertySnapshot.title, 'New Photo + Price');

  const propSvcSrc = fs.readFileSync(path.resolve(__dirname, '../firebase/propertyService.js'), 'utf8');
  assert.match(propSvcSrc, /isExplicitVerificationSubmit:\s*true/);
});

test('detectVerificationMailEvent: admin approve, request changes, reject, and reject edits fire once cleanly', () => {
  const approved = detectVerificationMailEvent({
    previousProperty: { listingStatus: 'PENDING_VERIFICATION' },
    nextProperty: { listingStatus: 'LIVE', verificationNotes: 'Verified clear title.' },
    incomingPayload: { isAdminAction: true, isAdminApproval: true, listingStatus: 'LIVE' }
  });
  assert.equal(approved?.eventType, 'OWNER_APPROVED');
  assert.equal(approved?.isReAudit, false);

  const duplicateApprove = detectVerificationMailEvent({
    previousProperty: { listingStatus: 'LIVE', hasPendingEdits: false, reAuditStatus: null },
    nextProperty: { listingStatus: 'LIVE', hasPendingEdits: false, reAuditStatus: null },
    incomingPayload: { isAdminAction: true, isAdminApproval: true, listingStatus: 'LIVE' }
  });
  assert.equal(duplicateApprove, null);

  const reAuditApproved = detectVerificationMailEvent({
    previousProperty: { listingStatus: 'LIVE', hasPendingEdits: true, reAuditStatus: 'PENDING_VERIFICATION' },
    nextProperty: { listingStatus: 'LIVE', hasPendingEdits: false, reAuditStatus: null },
    incomingPayload: { isAdminAction: true, isAdminApproval: true, listingStatus: 'LIVE' }
  });
  assert.equal(reAuditApproved?.eventType, 'OWNER_APPROVED');
  assert.equal(reAuditApproved?.isReAudit, true);

  const changesReq = detectVerificationMailEvent({
    previousProperty: { listingStatus: 'PENDING_VERIFICATION' },
    nextProperty: { listingStatus: 'CHANGES_REQUIRED', ownerFacingNotes: 'Upload clear EC scan.' },
    incomingPayload: { isAdminAction: true, listingStatus: 'CHANGES_REQUIRED' }
  });
  assert.equal(changesReq?.eventType, 'OWNER_CHANGES_REQUIRED');
  assert.equal(changesReq?.notes, 'Upload clear EC scan.');

  const rejected = detectVerificationMailEvent({
    previousProperty: { listingStatus: 'PENDING_VERIFICATION' },
    nextProperty: { listingStatus: 'REJECTED', rejectionReason: 'Duplicate listing detected.' },
    incomingPayload: { isAdminAction: true, listingStatus: 'REJECTED' }
  });
  assert.equal(rejected?.eventType, 'OWNER_REJECTED');
  assert.equal(rejected?.notes, 'Duplicate listing detected.');

  const editsRejected = detectVerificationMailEvent({
    previousProperty: { listingStatus: 'LIVE', hasPendingEdits: true, reAuditStatus: 'PENDING_VERIFICATION' },
    nextProperty: {
      listingStatus: 'LIVE',
      hasPendingEdits: false,
      reAuditStatus: 'EDITS_REJECTED',
      adminFeedback: 'Price mismatch with documents.'
    },
    incomingPayload: { isAdminAction: true, reAuditStatus: 'EDITS_REJECTED' }
  });
  assert.equal(editsRejected?.eventType, 'OWNER_EDITS_REJECTED');
  assert.equal(editsRejected?.notes, 'Price mismatch with documents.');
});

test('extractOwnerEmailCandidates & formatPropertyEmailSummary extract normalized contact and formatted labels', () => {
  assert.equal(extractOwnerEmailCandidates({ ownerPrivateEmail: '  Owner@Example.COM ' }), 'owner@example.com');
  const summary = formatPropertyEmailSummary({
    id: '42',
    title: 'Sunrise HMDA Plot',
    propertyType: 'OPEN_PLOT',
    purpose: 'SALE',
    locality: 'Benz Circle',
    city: 'Vijayawada',
    state: 'Andhra Pradesh',
    price: 4500000,
    area: 1800,
    areaUnit: 'Sq.Ft',
    ownerEmail: 'seller@easeland.in'
  });
  assert.equal(summary.referenceId, 'EL-PROP-42');
  assert.equal(summary.locationLabel, 'Benz Circle, Vijayawada, Andhra Pradesh');
  assert.match(summary.priceLabel, /^INR 45,00,000|INR 4,500,000/);
  assert.equal(summary.areaLabel, '1,800 Sq.Ft');
});

test('resolveAdminNotificationEmails & email payloads escape untrusted inputs and include target CTAs', () => {
  const admins = resolveAdminNotificationEmails({
    ADMIN_NOTIFY_EMAIL: 'Admin@Easeland.in, audit@easeland.in, admin@easeland.in'
  });
  assert.deepEqual(admins, ['admin@easeland.in', 'audit@easeland.in']);

  const adminPayload = buildAdminPropertySubmissionEmailPayload({
    accountId: 'acc',
    draftsMailboxId: 'drafts',
    identityId: 'id1',
    fromEmail: 'admin@easeland.in',
    fromName: 'EaseLand',
    replyTo: 'support@easeland.in',
    toEmails: admins,
    submissionKind: 'INITIAL',
    property: {
      propertyId: 'p99',
      referenceId: 'EL-PROP-99',
      title: 'Villa <script>alert(1)</script>',
      city: 'Guntur',
      ownerName: 'Kiran',
      ownerPrivateEmail: 'kiran@example.com'
    },
    appUrl: 'https://easeland.in'
  });
  const adminEmail = adminPayload.methodCalls[0][1].create.m1;
  assert.deepEqual(adminEmail.to, [{ email: 'admin@easeland.in' }, { email: 'audit@easeland.in' }]);
  assert.ok(adminEmail.bodyValues.bHtml.value.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(adminEmail.bodyValues.bHtml.value.includes('https://easeland.in/admin'));

  const changesPayload = buildOwnerPropertyDecisionEmailPayload({
    accountId: 'acc',
    draftsMailboxId: 'drafts',
    identityId: 'id1',
    fromEmail: 'admin@easeland.in',
    fromName: 'EaseLand',
    replyTo: 'support@easeland.in',
    toEmail: 'kiran@example.com',
    ownerName: 'Kiran',
    decision: 'CHANGES_REQUIRED',
    notes: 'Re-upload clear survey sketch <img src=x>',
    property: { propertyId: 'p99', referenceId: 'EL-PROP-99', title: 'East Plot', city: 'Guntur' },
    appUrl: 'https://easeland.in'
  });
  const ownerEmail = changesPayload.methodCalls[0][1].create.m1;
  assert.match(ownerEmail.subject, /changes requested/i);
  assert.ok(ownerEmail.bodyValues.bHtml.value.includes('&lt;img src=x&gt;'));
  assert.ok(ownerEmail.bodyValues.bHtml.value.includes('https://easeland.in/dashboard'));
});

test('sendStalwartAdminPropertySubmissionNotification & sendStalwartOwnerPropertyDecisionNotification dispatch via JMAP', async () => {
  clearJmapContextCache();
  const dispatchedSubjects = [];
  const mockFetch = async (url, opts = {}) => {
    if (url.endsWith('/jmap/session')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          apiUrl: 'https://mail.easeland.in/jmap/',
          primaryAccounts: { 'urn:ietf:params:jmap:mail': 'acct-1' }
        })
      };
    }
    const body = JSON.parse(opts.body);
    if (body.methodCalls[0][0] === 'Mailbox/get') {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          methodResponses: [
            ['Mailbox/get', { list: [{ id: 'mb-drafts', role: 'drafts' }] }, 'mb'],
            ['Identity/get', { list: [{ id: 'id-1', email: 'admin@easeland.in' }] }, 'id']
          ]
        })
      };
    }
    dispatchedSubjects.push(body.methodCalls[0][1].create.m1.subject);
    return {
      ok: true,
      status: 200,
      json: async () => ({
        methodResponses: [
          ['Email/set', { created: { m1: { id: 'e1' } } }, 'c1'],
          ['EmailSubmission/set', { created: { s1: { id: 'sub1' } } }, 'c2']
        ]
      })
    };
  };

  const env = {
    STALWART_USER: 'admin@easeland.in',
    STALWART_PASS: 'test-pass',
    ADMIN_NOTIFY_EMAIL: 'admin@easeland.in'
  };

  const adminRes = await sendStalwartAdminPropertySubmissionNotification({
    submissionKind: 'INITIAL',
    property: { propertyId: 'p10', title: 'Test Plot' },
    env,
    fetchImpl: mockFetch
  });
  assert.equal(adminRes.ok, true);

  const ownerRes = await sendStalwartOwnerPropertyDecisionNotification({
    email: 'owner@gmail.com',
    decision: 'APPROVED',
    property: { propertyId: 'p10', title: 'Test Plot' },
    env,
    fetchImpl: mockFetch
  });
  assert.equal(ownerRes.ok, true);
  assert.equal(dispatchedSubjects.length, 2);
  assert.match(dispatchedSubjects[0], /New property awaiting verification/);
  assert.match(dispatchedSubjects[1], /Your EaseLand property is now LIVE/);
});

test('server.js defines resolveIsAdminPropertyAction in handlePropertyUpsert and notifies owners on DELETED_BY_ADMIN', () => {
  const serverSrc = fs.readFileSync(path.resolve(__dirname, '../../server.js'), 'utf8');
  assert.match(serverSrc, /function resolveIsAdminPropertyAction/);
  assert.match(serverSrc, /const isAdminAction = resolveIsAdminPropertyAction\(p\);/);
  assert.match(serverSrc, /detectVerificationMailEvent/);
  assert.match(serverSrc, /dispatchVerificationWorkflowEmail/);
  assert.match(serverSrc, /resolveOwnerContactForMail/);
  assert.match(serverSrc, /decision: 'DELETED_BY_ADMIN'/);

  const delPayload = buildOwnerPropertyDecisionEmailPayload({
    accountId: 'a1',
    draftsMailboxId: 'd1',
    identityId: 'i1',
    fromEmail: 'admin@easeland.in',
    fromName: 'EaseLand',
    replyTo: 'support@easeland.in',
    toEmail: 'owner@example.com',
    ownerName: 'Srinivas',
    decision: 'DELETED_BY_ADMIN',
    notes: 'Duplicate or policy violation',
    property: { propertyId: 'p99', referenceId: 'EL-PROP-99', title: 'East Avenue Plot' }
  });
  const delEmail = delPayload.methodCalls[0][1].create.m1;
  assert.match(delEmail.subject, /Listing removed by Admin/);
  assert.match(delEmail.bodyValues.bHtml.value, /REMOVED BY ADMIN/);
  assert.match(delEmail.bodyValues.bText.value, /Duplicate or policy violation/);

  // Re-submitting after EDITS_REJECTED triggers ADMIN_NEW_SUBMISSION (REAUDIT)
  const reauditAfterReject = detectVerificationMailEvent({
    previousProperty: { listingStatus: 'LIVE', hasPendingEdits: false, reAuditStatus: 'EDITS_REJECTED' },
    nextProperty: {
      propertyId: 'p55',
      referenceId: 'EL-PROP-55',
      listingStatus: 'LIVE',
      hasPendingEdits: true,
      reAuditStatus: 'PENDING_VERIFICATION',
      pendingReauditData: { title: 'Fixed Corner Plot' }
    },
    incomingPayload: { isExplicitVerificationSubmit: true, reAuditStatus: 'PENDING_VERIFICATION' }
  });
  assert.equal(reauditAfterReject?.eventType, 'ADMIN_NEW_SUBMISSION');
  assert.equal(reauditAfterReject?.submissionKind, 'REAUDIT');

  // Editing an already PENDING_VERIFICATION submission and hitting Submit triggers RESUBMISSION
  const editPendingResubmit = detectVerificationMailEvent({
    previousProperty: { listingStatus: 'PENDING_VERIFICATION' },
    nextProperty: { propertyId: 'p56', referenceId: 'EL-PROP-56', listingStatus: 'PENDING_VERIFICATION', title: 'Updated Plot 56' },
    incomingPayload: { listingStatus: 'PENDING_VERIFICATION', isExplicitVerificationSubmit: true }
  });
  assert.equal(editPendingResubmit?.eventType, 'ADMIN_NEW_SUBMISSION');
  assert.equal(editPendingResubmit?.submissionKind, 'RESUBMISSION');
});

