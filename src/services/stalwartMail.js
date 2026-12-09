/**
 * Stalwart Mail Server JMAP helper for transactional EaseLand emails:
 * 2FA verification OTPs, password resets, and email verification.
 * Resolves account/mailbox/identity metadata dynamically via JMAP Session
 * and sends multipart (text/plain + text/html) messages with strict error checks.
 */

const JMAP_USING = [
  'urn:ietf:params:jmap:core',
  'urn:ietf:params:jmap:mail',
  'urn:ietf:params:jmap:submission'
];

import crypto from 'crypto';
import { formatPropertyEmailSummary } from '../utils/verificationNotifications.js';
import {
  formatAccountCreatedTimestamp,
  formatUserAccountSummary
} from '../utils/adminNewUserNotification.js';
import { formatInquiryTimestamp } from '../utils/generalContactMessage.js';

const DEFAULT_JMAP_URL = 'https://mail.easeland.in/jmap/';
const DEFAULT_FROM_EMAIL = 'admin@easeland.in';
const DEFAULT_FROM_NAME = 'EaseLand';
const DEFAULT_REPLY_TO = 'support@easeland.in';
const DEFAULT_APP_URL = 'https://easeland.in';
const REQUEST_TIMEOUT_MS = 15000;

let cachedContext = null;

/**
 * Escapes HTML special characters to prevent markup injection inside email templates.
 */
export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Validates and normalizes an email address string.
 */
export function normalizeEmailAddress(email) {
  const normalized = String(email || '').trim().toLowerCase();
  const isValid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized);
  return isValid ? normalized : '';
}

/**
 * Validates an HTTP(S) action URL for transactional email buttons.
 */
export function normalizeActionUrl(rawUrl) {
  try {
    const parsed = new URL(String(rawUrl || '').trim());
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return '';
    return parsed.toString();
  } catch {
    return '';
  }
}

/**
 * Reads Stalwart configuration from environment variables with safe defaults.
 */
export function getStalwartConfig(env = process.env) {
  const jmapUrl = String(env.STALWART_JMAP_URL || DEFAULT_JMAP_URL).trim();
  const user = String(env.STALWART_USER || env.STALWART_FROM_EMAIL || DEFAULT_FROM_EMAIL).trim();
  const pass = String(env.STALWART_PASS || '').trim();
  const fromEmail = String(env.STALWART_FROM_EMAIL || user || DEFAULT_FROM_EMAIL).trim();
  const fromName = String(env.STALWART_FROM_NAME || DEFAULT_FROM_NAME).trim();
  const replyTo = String(env.STALWART_REPLY_TO || DEFAULT_REPLY_TO).trim();

  return {
    jmapUrl,
    user,
    pass,
    fromEmail,
    fromName,
    replyTo
  };
}

/**
 * Builds the Basic Auth header value for Stalwart JMAP requests.
 */
export function buildBasicAuthHeader(user, pass) {
  return 'Basic ' + Buffer.from(`${user}:${pass}`).toString('base64');
}

/**
 * Resolves the JMAP session URL from a JMAP API URL.
 */
export function resolveSessionUrl(jmapUrl) {
  const parsed = new URL(jmapUrl);
  return new URL('/jmap/session', parsed.origin).toString();
}

/**
 * Renders the shared EaseLand branded transactional HTML email shell.
 */
export function renderEaseLandEmailHtml({
  eyebrow,
  heading,
  intro,
  primaryBlockHtml,
  securityNote,
  secondaryNoteHtml,
  replyTo
}) {
  const safeReplyTo = normalizeEmailAddress(replyTo) || DEFAULT_REPLY_TO;
  const escapedReplyTo = escapeHtml(safeReplyTo);

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width,initial-scale=1.0">
  <title>${escapeHtml(heading)} — EaseLand</title>
</head>
<body style="margin:0;padding:0;background-color:#ffffff;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;color:#0b172a;">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;">${escapeHtml(intro)}</div>
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="width:100%;max-width:560px;margin:0 auto;background-color:#ffffff;border:1px solid #e2e8f0;border-radius:12px;overflow:hidden;">
    <tr>
      <td style="height:4px;background-color:#f59e0b;font-size:0;line-height:0;">&nbsp;</td>
    </tr>
    <tr>
      <td style="padding:26px 32px 18px 32px;text-align:center;background-color:#ffffff;border-bottom:1px solid #f1f5f9;">
        <a href="${DEFAULT_APP_URL}" style="text-decoration:none;display:inline-block;">
          <img src="${DEFAULT_APP_URL}/easeland_logo.png" alt="EaseLand — Direct Property Platform" width="180" style="display:block;margin:0 auto;max-width:180px;height:auto;border:0;" />
        </a>
      </td>
    </tr>
    <tr>
      <td style="padding:28px 32px 24px 32px;">
        <p style="margin:0 0 10px 0;font-size:11px;font-weight:700;letter-spacing:1.4px;text-transform:uppercase;color:#b45309;">${escapeHtml(eyebrow)}</p>
        <h1 style="margin:0 0 14px 0;font-size:22px;line-height:1.3;font-weight:700;color:#071026;">${escapeHtml(heading)}</h1>
        <p style="margin:0 0 12px 0;font-size:15px;line-height:1.6;color:#334155;">Hello,</p>
        <p style="margin:0 0 22px 0;font-size:15px;line-height:1.6;color:#334155;">${escapeHtml(intro)}</p>
        ${primaryBlockHtml}
        <p style="margin:0 0 10px 0;font-size:13px;line-height:1.6;color:#475569;">${securityNote}</p>
        <p style="margin:0;font-size:13px;line-height:1.6;color:#64748b;">${secondaryNoteHtml || `Didn't request this? You can safely ignore this email or reach us at <a href="mailto:${escapedReplyTo}" style="color:#0b2545;font-weight:600;text-decoration:underline;">${escapedReplyTo}</a>.`}</p>
      </td>
    </tr>
    <tr>
      <td style="padding:18px 32px;background-color:#071026;text-align:center;">
        <p style="margin:0 0 6px 0;font-size:12px;font-weight:600;color:#f59e0b;">EaseLand — Verified Property Discovery &amp; Direct Deal Facilitation</p>
        <p style="margin:0;font-size:11px;line-height:1.5;color:#94a3b8;">
          <a href="${DEFAULT_APP_URL}" style="color:#cbd5e1;text-decoration:none;">easeland.in</a>
          &nbsp;&middot;&nbsp;
          <a href="mailto:${escapedReplyTo}" style="color:#cbd5e1;text-decoration:none;">${escapedReplyTo}</a>
        </p>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

/**
 * Wraps plainText + htmlBody into a compliant JMAP Email/set + EmailSubmission/set payload.
 */
export function buildJmapEmailPayload({
  accountId,
  draftsMailboxId,
  identityId,
  fromEmail,
  fromName,
  replyTo,
  replyToName = 'EaseLand Support',
  toEmail,
  subject,
  plainTextBody,
  htmlBody
}) {
  const safeReplyTo = normalizeEmailAddress(replyTo) || DEFAULT_REPLY_TO;
  const toRecipients = (Array.isArray(toEmail) ? toEmail : [toEmail])
    .map(addr => normalizeEmailAddress(addr))
    .filter(Boolean)
    .map(email => ({ email }));

  const senderDomain = (String(fromEmail || DEFAULT_FROM_EMAIL).split('@')[1] || 'easeland.in').trim().toLowerCase();
  const uniqueId = crypto.randomUUID();
  const entityRefId = crypto.randomUUID();

  return {
    using: JMAP_USING,
    methodCalls: [
      [
        'Email/set',
        {
          accountId,
          create: {
            m1: {
              mailboxIds: { [draftsMailboxId]: true },
              from: [{ name: fromName || DEFAULT_FROM_NAME, email: fromEmail }],
              replyTo: [{ name: replyToName || 'EaseLand Support', email: safeReplyTo }],
              to: toRecipients.length > 0 ? toRecipients : [{ email: toEmail }],
              subject,
              'header:Message-ID': `<${uniqueId}@${senderDomain}>`,
              'header:X-Entity-Ref-ID': entityRefId,
              bodyValues: {
                bText: { value: plainTextBody, isEncodingProblem: false },
                bHtml: { value: htmlBody, isEncodingProblem: false }
              },
              textBody: [{ partId: 'bText', type: 'text/plain' }],
              htmlBody: [{ partId: 'bHtml', type: 'text/html' }]
            }
          }
        },
        'c1'
      ],
      [
        'EmailSubmission/set',
        {
          accountId,
          create: {
            s1: { emailId: '#m1', identityId }
          }
        },
        'c2'
      ]
    ]
  };
}

function renderFullWidthCtaButtonHtml({
  href,
  label,
  marginBottomPx = 16,
  fontSizePx = 14,
  paddingY = 13,
  paddingX = 24,
  escapeHref = true
}) {
  const finalHref = escapeHref ? escapeHtml(href) : href;
  return `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="width:100%;margin:0 0 ${marginBottomPx}px 0;">
          <tr>
            <td align="center" width="100%" style="width:100%;border-radius:10px;background-color:#071026;border:2px solid #f59e0b;">
              <a href="${finalHref}" target="_blank" rel="noopener noreferrer" style="display:block;width:100%;box-sizing:border-box;padding:${paddingY}px ${paddingX}px;font-size:${fontSizePx}px;font-weight:700;color:#f59e0b;text-decoration:none;text-align:center;">${escapeHtml(label)}</a>
            </td>
          </tr>
        </table>`;
}

/**
 * Builds a clean, multipart (text/plain + text/html) 2FA OTP JMAP request payload.
 */
export function build2FAOtpEmailPayload({
  accountId,
  draftsMailboxId,
  identityId,
  fromEmail,
  fromName,
  replyTo,
  replyToName = 'EaseLand Support',
  toEmail,
  otpCode
}) {
  const safeOtp = String(otpCode ?? '').trim();
  const htmlOtp = escapeHtml(safeOtp);
  const otpDigitsMatch = safeOtp.match(/\d{4,10}/);
  const cleanSubjectOtp = otpDigitsMatch
    ? otpDigitsMatch[0]
    : safeOtp.replace(/[^0-9A-Za-z-]/g, '').slice(0, 12);
  const subject = cleanSubjectOtp
    ? `Your EaseLand verification code: ${cleanSubjectOtp}`
    : 'Your EaseLand verification code';
  const safeReplyTo = normalizeEmailAddress(replyTo) || DEFAULT_REPLY_TO;

  const plainTextBody = [
    'Hello,',
    '',
    'Use the verification code below to finish signing in to your EaseLand account:',
    '',
    `Verification code: ${safeOtp}`,
    '',
    'This code expires in 5 minutes. For your security, never share this code with anyone.',
    '',
    `If you did not request this code, you can safely ignore this email or contact ${safeReplyTo}.`,
    '',
    'EaseLand',
    DEFAULT_APP_URL
  ].join('\n');

  const primaryBlockHtml = `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:0 0 22px 0;">
          <tr>
            <td align="center" style="padding:18px 24px 16px 24px;background-color:#071026;border:2px solid #f59e0b;border-radius:10px;">
              <code style="display:inline-block;padding-left:8px;font-family:'SFMono-Regular',Consolas,'Liberation Mono',Menlo,monospace;font-size:32px;font-weight:800;letter-spacing:8px;color:#ffffff;user-select:all;-webkit-user-select:all;-moz-user-select:all;cursor:text;">${htmlOtp}</code>
              <div style="margin-top:8px;font-size:11px;font-weight:600;letter-spacing:0.3px;color:#cbd5e1;">Click or tap code to select all digits, then copy</div>
            </td>
          </tr>
        </table>`;

  const htmlBody = renderEaseLandEmailHtml({
    eyebrow: 'Account Security Verification',
    heading: 'Verify your sign-in',
    intro: 'Use the one-time verification code below to finish signing in to your EaseLand account:',
    primaryBlockHtml,
    securityNote: 'This code expires in <strong>5 minutes</strong>. For your security, never share this code with anyone — EaseLand staff will never ask for it.',
    replyTo: safeReplyTo
  });

  return buildJmapEmailPayload({
    accountId,
    draftsMailboxId,
    identityId,
    fromEmail,
    fromName,
    replyTo: safeReplyTo,
    toEmail,
    subject,
    plainTextBody,
    htmlBody
  });
}

/**
 * Builds a clean, EaseLand-branded CTA action email payload (for password reset or email verification).
 */
export function buildActionLinkEmailPayload({
  accountId,
  draftsMailboxId,
  identityId,
  fromEmail,
  fromName,
  replyTo,
  replyToName = 'EaseLand Support',
  toEmail,
  subject,
  eyebrow,
  heading,
  intro,
  ctaLabel,
  actionUrl,
  securityNote
}) {
  const safeReplyTo = normalizeEmailAddress(replyTo) || DEFAULT_REPLY_TO;
  const safeActionUrl = escapeHtml(actionUrl);

  const plainTextBody = [
    'Hello,',
    '',
    intro,
    '',
    `${ctaLabel}: ${actionUrl}`,
    '',
    securityNote,
    '',
    `Need help? Contact ${safeReplyTo}.`,
    '',
    'EaseLand',
    DEFAULT_APP_URL
  ].join('\n');

  const primaryBlockHtml = `${renderFullWidthCtaButtonHtml({ href: safeActionUrl, label: ctaLabel, marginBottomPx: 18, fontSizePx: 15, paddingY: 14, paddingX: 28, escapeHref: false })}
        <p style="margin:0 0 18px 0;font-size:12px;line-height:1.5;color:#64748b;">Need the plain-text link? Open the plain-text view of this email or use the button above directly.</p>`;

  const htmlBody = renderEaseLandEmailHtml({
    eyebrow,
    heading,
    intro,
    primaryBlockHtml,
    securityNote: escapeHtml(securityNote),
    replyTo: safeReplyTo
  });

  return buildJmapEmailPayload({
    accountId,
    draftsMailboxId,
    identityId,
    fromEmail,
    fromName,
    replyTo: safeReplyTo,
    toEmail,
    subject,
    plainTextBody,
    htmlBody
  });
}

/**
 * Resolves admin notification recipient email addresses from environment variables.
 */
export function resolveAdminNotificationEmails(env = process.env) {
  const raw = String(
    env.ADMIN_NOTIFY_EMAIL ||
    env.STALWART_ADMIN_EMAIL ||
    env.STALWART_FROM_EMAIL ||
    DEFAULT_FROM_EMAIL
  );
  const emails = [];
  for (const part of raw.split(',')) {
    const valid = normalizeEmailAddress(part);
    if (valid && !emails.includes(valid)) {
      emails.push(valid);
    }
  }
  return emails.length > 0 ? emails : [DEFAULT_FROM_EMAIL];
}

/**
 * Resolves the canonical public EaseLand base URL without a trailing slash.
 */
export function resolveAppBaseUrl(env = process.env) {
  const url = normalizeActionUrl(env.PUBLIC_APP_URL) || DEFAULT_APP_URL;
  return url.replace(/\/+$/, '');
}

function renderSummaryRowsHtml(rows = []) {
  return rows
    .filter(r => r && r.value)
    .map(r => `<tr>
              <td style="padding:7px 12px;font-size:12px;font-weight:700;color:#64748b;border-bottom:1px solid #e2e8f0;width:130px;vertical-align:top;">${escapeHtml(r.label)}</td>
              <td style="padding:7px 12px;font-size:13px;font-weight:600;color:#0f172a;border-bottom:1px solid #e2e8f0;vertical-align:top;">${escapeHtml(r.value)}</td>
            </tr>`)
    .join('\n');
}

const SUBMISSION_COPY = {
  INITIAL: {
    subjectPrefix: 'New property awaiting verification',
    eyebrow: 'Admin Verification Queue',
    heading: 'New property submitted for verification',
    intro: 'A property owner has submitted a new listing for EaseLand verification and approval:'
  },
  RESUBMISSION: {
    subjectPrefix: 'Resubmitted property awaiting verification',
    eyebrow: 'Admin Verification Queue',
    heading: 'Updated property resubmitted for verification',
    intro: 'A property owner has updated their listing following review feedback and resubmitted it for verification:'
  },
  REAUDIT: {
    subjectPrefix: 'Live listing edits awaiting re-audit',
    eyebrow: 'Admin Re-Audit Queue',
    heading: 'Proposed listing edits awaiting review',
    intro: 'A property owner has submitted edits to a live listing. Their current approved version remains live while these proposed changes await review:'
  }
};

const OWNER_DECISION_CONFIG = {
  APPROVED: {
    eyebrow: 'Verification Approved',
    heading: 'Your property is now live on EaseLand!',
    intro: 'Great news! Our verification team has approved your property listing and published it on the live EaseLand marketplace.',
    badgeText: 'APPROVED & LIVE',
    badgeBg: '#ecfdf5',
    badgeBorder: '#10b981',
    badgeTextColor: '#065f46',
    ctaLabel: 'Open Owner Dashboard',
    securityNote: 'Buyers and tenants can now discover and enquire about your verified listing on EaseLand.',
    buildSubject: (summary) => `Your EaseLand property is now LIVE: ${summary.title} (${summary.referenceId})`
  },
  REAUDIT_APPROVED: {
    eyebrow: 'Listing Updates Approved',
    heading: 'Your proposed property updates are now live',
    intro: 'Good news! Our verification team reviewed and approved your requested updates. Your live EaseLand listing now reflects the new details.',
    badgeText: 'UPDATES PUBLISHED',
    badgeBg: '#ecfdf5',
    badgeBorder: '#10b981',
    badgeTextColor: '#065f46',
    ctaLabel: 'View Live Dashboard',
    securityNote: 'Your updated property details are now visible to buyers and tenants across EaseLand.',
    buildSubject: (summary) => `Your EaseLand listing updates are LIVE: ${summary.title} (${summary.referenceId})`
  },
  CHANGES_REQUIRED: {
    eyebrow: 'Verification Action Needed',
    heading: 'Changes requested for your property listing',
    intro: 'Our verification team reviewed your property submission and requested a few updates before it can go live:',
    badgeText: 'CHANGES REQUESTED',
    badgeBg: '#fffbeb',
    badgeBorder: '#f59e0b',
    badgeTextColor: '#92400e',
    ctaLabel: 'Update & Resubmit Listing',
    securityNote: 'Once you update the requested items in your Owner Dashboard, resubmit your listing for priority verification.',
    buildSubject: (summary) => `Action needed — changes requested for ${summary.title} (${summary.referenceId})`
  },
  REJECTED: {
    eyebrow: 'Verification Update',
    heading: 'Your property listing was not approved',
    intro: 'After reviewing your property submission, our verification team could not approve the listing for publication at this time.',
    badgeText: 'NOT APPROVED',
    badgeBg: '#fff1f2',
    badgeBorder: '#f43f5e',
    badgeTextColor: '#9f1239',
    ctaLabel: 'View Details in Dashboard',
    securityNote: 'Please review the auditor feedback below. If you believe this was an error or have supporting documents, contact our support team.',
    buildSubject: (summary) => `Verification update for ${summary.title} (${summary.referenceId})`
  },
  EDITS_REJECTED: {
    eyebrow: 'Re-Audit Update',
    heading: 'Proposed listing updates were declined',
    intro: 'Our verification team reviewed the edits you submitted for your live listing and could not approve those changes.',
    badgeText: 'EDITS DECLINED • LISTING STILL LIVE',
    badgeBg: '#fffbeb',
    badgeBorder: '#f59e0b',
    badgeTextColor: '#92400e',
    ctaLabel: 'Review Feedback in Dashboard',
    securityNote: 'Your previously approved listing remains LIVE and visible on EaseLand without interruption.',
    buildSubject: (summary) => `Proposed listing updates declined: ${summary.title} (${summary.referenceId})`
  },
  DELETED_BY_ADMIN: {
    eyebrow: 'Listing Removed',
    heading: 'Your property listing was removed by Admin',
    intro: 'An EaseLand administrator has removed your property listing from the platform. Details and notes are provided below:',
    badgeText: 'REMOVED BY ADMIN',
    badgeBg: '#fff1f2',
    badgeBorder: '#f43f5e',
    badgeTextColor: '#9f1239',
    ctaLabel: 'Open Owner Dashboard',
    securityNote: 'If you believe this removal was made in error or need clarification, reply to this email or contact our support desk.',
    buildSubject: (summary) => `Listing removed by Admin: ${summary.title} (${summary.referenceId})`
  }
};

/**
 * Builds an Admin notification email when a property owner submits/resubmits for verification.
 */
export function buildAdminPropertySubmissionEmailPayload({
  accountId,
  draftsMailboxId,
  identityId,
  fromEmail,
  fromName,
  replyTo,
  toEmails,
  submissionKind = 'INITIAL',
  property = {},
  appUrl = DEFAULT_APP_URL
}) {
  const safeReplyTo = normalizeEmailAddress(replyTo) || DEFAULT_REPLY_TO;
  const copy = SUBMISSION_COPY[submissionKind] || SUBMISSION_COPY.INITIAL;
  const summary = formatPropertyEmailSummary(property);
  const adminQueueUrl = normalizeActionUrl(`${String(appUrl || DEFAULT_APP_URL).replace(/\/+$/, '')}/admin`) || `${DEFAULT_APP_URL}/admin`;

  const submitterParts = [
    summary.ownerName,
    summary.ownerEmail ? `<${summary.ownerEmail}>` : '',
    summary.ownerPhone ? `(${summary.ownerPhone})` : ''
  ].filter(Boolean).join(' ');

  const rows = [
    { label: 'Reference ID', value: summary.referenceId },
    { label: 'Title', value: summary.title },
    { label: 'Category', value: [summary.propertyType, summary.purpose].filter(Boolean).join(' • ') },
    { label: 'Location', value: summary.locationLabel },
    { label: 'Price / Area', value: `${summary.priceLabel} • ${summary.areaLabel}` },
    { label: 'Submitted By', value: submitterParts || 'Registered Property Owner' }
  ];

  const plainTextBody = [
    'Hello Admin,',
    '',
    copy.intro,
    '',
    ...rows.map(r => `${r.label}: ${r.value}`),
    '',
    `Review in Admin Verification Queue: ${adminQueueUrl}`,
    '',
    'EaseLand Verification System'
  ].join('\n');

  const primaryBlockHtml = `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:0 0 18px 0;background-color:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;overflow:hidden;">
          ${renderSummaryRowsHtml(rows)}
        </table>
        ${renderFullWidthCtaButtonHtml({ href: adminQueueUrl, label: 'Open Admin Verification Queue' })}`;

  const htmlBody = renderEaseLandEmailHtml({
    eyebrow: copy.eyebrow,
    heading: copy.heading,
    intro: copy.intro,
    primaryBlockHtml,
    securityNote: 'This notification was sent automatically when the property owner submitted their listing for review.',
    secondaryNoteHtml: `Questions or reply to submitter? Support inbox: <a href="mailto:${escapeHtml(safeReplyTo)}" style="color:#0b2545;font-weight:600;text-decoration:underline;">${escapeHtml(safeReplyTo)}</a>.`,
    replyTo: safeReplyTo
  });

  const subject = `${copy.subjectPrefix}: ${summary.title} (${summary.referenceId})`;

  return buildJmapEmailPayload({
    accountId,
    draftsMailboxId,
    identityId,
    fromEmail,
    fromName,
    replyTo: safeReplyTo,
    toEmail: toEmails,
    subject,
    plainTextBody,
    htmlBody
  });
}

/**
 * Builds an Owner notification email for Admin verification decisions
 * (APPROVED, REAUDIT_APPROVED, CHANGES_REQUIRED, REJECTED, EDITS_REJECTED).
 */
export function buildOwnerPropertyDecisionEmailPayload({
  accountId,
  draftsMailboxId,
  identityId,
  fromEmail,
  fromName,
  replyTo,
  replyToName = 'EaseLand Support',
  toEmail,
  ownerName = '',
  decision = 'APPROVED',
  notes = '',
  property = {},
  appUrl = DEFAULT_APP_URL
}) {
  const safeReplyTo = normalizeEmailAddress(replyTo) || DEFAULT_REPLY_TO;
  const cfg = OWNER_DECISION_CONFIG[decision] || OWNER_DECISION_CONFIG.APPROVED;
  const summary = formatPropertyEmailSummary(property);
  const cleanNotes = String(notes || '').trim();
  const baseApp = String(appUrl || DEFAULT_APP_URL).replace(/\/+$/, '');
  const targetPath = (decision === 'APPROVED' || decision === 'REAUDIT_APPROVED') && summary.propertyId
    ? `${baseApp}/property/${encodeURIComponent(summary.propertyId)}`
    : `${baseApp}/dashboard`;
  const ctaUrl = normalizeActionUrl(targetPath) || `${DEFAULT_APP_URL}/dashboard`;

  const rows = [
    { label: 'Reference ID', value: summary.referenceId },
    { label: 'Property', value: summary.title },
    { label: 'Location', value: summary.locationLabel }
  ];

  const greetingName = String(ownerName || summary.ownerName || '').trim();
  const greetingLine = greetingName && greetingName !== 'Property Owner'
    ? `Hi ${greetingName}, `
    : '';

  const plainTextLines = [
    'Hello,',
    '',
    `${greetingLine}${cfg.intro}`,
    '',
    `Status: ${cfg.badgeText}`,
    ...rows.map(r => `${r.label}: ${r.value}`),
    ...(cleanNotes ? ['', `Admin Auditor Notes: ${cleanNotes}`] : []),
    '',
    `${cfg.ctaLabel}: ${ctaUrl}`,
    '',
    cfg.securityNote,
    '',
    `Need help? Reply to this email or contact ${safeReplyTo}.`,
    '',
    'EaseLand',
    baseApp
  ];

  const notesHtml = cleanNotes
    ? `<div style="margin:0 0 18px 0;padding:14px 16px;background-color:${cfg.badgeBg};border-left:4px solid ${cfg.badgeBorder};border-radius:8px;">
         <p style="margin:0 0 4px 0;font-size:11px;font-weight:800;text-transform:uppercase;letter-spacing:0.8px;color:${cfg.badgeTextColor};">Admin Auditor Notes</p>
         <p style="margin:0;font-size:13px;line-height:1.55;color:#1e293b;">${escapeHtml(cleanNotes)}</p>
       </div>`
    : '';

  const primaryBlockHtml = `<div style="margin:0 0 16px 0;">
          <span style="display:inline-block;padding:6px 12px;border-radius:999px;background-color:${cfg.badgeBg};border:1px solid ${cfg.badgeBorder};color:${cfg.badgeTextColor};font-size:11px;font-weight:800;letter-spacing:0.8px;text-transform:uppercase;">${escapeHtml(cfg.badgeText)}</span>
        </div>
        ${notesHtml}
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:0 0 18px 0;background-color:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;overflow:hidden;">
          ${renderSummaryRowsHtml(rows)}
        </table>
        ${renderFullWidthCtaButtonHtml({ href: ctaUrl, label: cfg.ctaLabel })}`;

  const htmlBody = renderEaseLandEmailHtml({
    eyebrow: cfg.eyebrow,
    heading: cfg.heading,
    intro: `${greetingLine}${cfg.intro}`,
    primaryBlockHtml,
    securityNote: escapeHtml(cfg.securityNote),
    secondaryNoteHtml: `Questions about your listing? Contact our verification desk at <a href="mailto:${escapeHtml(safeReplyTo)}" style="color:#0b2545;font-weight:600;text-decoration:underline;">${escapeHtml(safeReplyTo)}</a>.`,
    replyTo: safeReplyTo
  });

  return buildJmapEmailPayload({
    accountId,
    draftsMailboxId,
    identityId,
    fromEmail,
    fromName,
    replyTo: safeReplyTo,
    toEmail,
    subject: cfg.buildSubject(summary),
    plainTextBody: plainTextLines.join('\n'),
    htmlBody
  });
}

/**
 * Builds an Admin notification email when a brand-new user account is created on EaseLand.
 */
export function buildAdminNewUserEmailPayload({
  accountId,
  draftsMailboxId,
  identityId,
  fromEmail,
  fromName,
  replyTo,
  toEmails,
  user = {},
  appUrl = DEFAULT_APP_URL
}) {
  const safeReplyTo = normalizeEmailAddress(replyTo) || DEFAULT_REPLY_TO;
  const summary = formatUserAccountSummary(user);
  const baseApp = String(appUrl || DEFAULT_APP_URL).replace(/\/+$/, '');
  const adminUsersUrl = normalizeActionUrl(`${baseApp}/admin`) || `${DEFAULT_APP_URL}/admin`;

  const rows = [
    { label: 'Full Name', value: summary.displayName },
    { label: 'Email Address', value: summary.email || 'Not provided' },
    { label: 'Mobile Number', value: summary.phone || 'Not provided' },
    { label: 'City / Location', value: summary.city || 'Not provided' },
    { label: 'Sign-Up Method', value: summary.authProvider },
    { label: 'Account Role', value: summary.roleLabel },
    { label: 'Account Status', value: summary.accountStatus },
    { label: 'User ID (UID)', value: summary.uid },
    { label: 'Created At', value: summary.createdAtLabel }
  ];

  const isPartialProfile = summary.profileCompleted === false && !summary.email;
  const badgeText = isPartialProfile ? 'ACCOUNT CREATED • PROFILE INCOMPLETE' : 'NEW MEMBER ACTIVE';
  const badgeBg = isPartialProfile ? '#fffbeb' : '#ecfdf5';
  const badgeBorder = isPartialProfile ? '#f59e0b' : '#10b981';
  const badgeTextColor = isPartialProfile ? '#92400e' : '#065f46';

  const introText = isPartialProfile
    ? 'A new user account was created on EaseLand via mobile verification (the member has not completed optional name/email fields yet):'
    : 'A brand-new user account has been created on EaseLand. Full registration details are summarized below:';

  const plainTextBody = [
    'Hello Admin,',
    '',
    introText,
    '',
    ...rows.map(r => `${r.label}: ${r.value}`),
    '',
    `Open Admin Console: ${adminUsersUrl}`,
    '',
    'EaseLand Account Governance'
  ].join('\n');

  const primaryBlockHtml = `<div style="margin:0 0 16px 0;">
          <span style="display:inline-block;padding:6px 12px;border-radius:999px;background-color:${badgeBg};border:1px solid ${badgeBorder};color:${badgeTextColor};font-size:11px;font-weight:800;letter-spacing:0.8px;text-transform:uppercase;">${escapeHtml(badgeText)}</span>
        </div>
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:0 0 18px 0;background-color:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;overflow:hidden;">
          ${renderSummaryRowsHtml(rows)}
        </table>
        ${renderFullWidthCtaButtonHtml({ href: adminUsersUrl, label: 'Open Admin User Directory' })}`;

  const htmlBody = renderEaseLandEmailHtml({
    eyebrow: 'New Account Created',
    heading: 'New member registered on EaseLand',
    intro: introText,
    primaryBlockHtml,
    securityNote: 'This notification was sent automatically when a new account was registered on EaseLand.',
    secondaryNoteHtml: `Questions or need to reach this member? Reply inbox: <a href="mailto:${escapeHtml(safeReplyTo)}" style="color:#0b2545;font-weight:600;text-decoration:underline;">${escapeHtml(safeReplyTo)}</a>.`,
    replyTo: safeReplyTo
  });

  const identifier = summary.email || summary.phone || summary.uid;
  const subjectName = summary.hasCustomName ? summary.displayName : identifier;
  const subject = `New EaseLand account created: ${subjectName} (${identifier})`;

  return buildJmapEmailPayload({
    accountId,
    draftsMailboxId,
    identityId,
    fromEmail,
    fromName,
    replyTo: safeReplyTo,
    toEmail: toEmails,
    subject,
    plainTextBody,
    htmlBody
  });
}

/**
 * Sends Admin email alert whenever a new EaseLand user account is created.
 */
export async function sendStalwartAdminNewUserNotification({
  user = {},
  env = process.env,
  fetchImpl = fetch
}) {
  const adminEmails = resolveAdminNotificationEmails(env);
  const appUrl = resolveAppBaseUrl(env);

  return dispatchStalwartJmap({
    env,
    fetchImpl,
    buildPayload: (ctx, config) =>
      buildAdminNewUserEmailPayload({
        accountId: ctx.accountId,
        draftsMailboxId: ctx.draftsMailboxId,
        identityId: ctx.identityId,
        fromEmail: config.fromEmail,
        fromName: config.fromName,
        replyTo: config.replyTo,
        toEmails: adminEmails,
        user,
        appUrl
      })
  });
}

/**
 * Builds an Admin notification email when a visitor submits the "Free VIP Assistance" popup form.
 */
export function buildAdminVisitorLeadEmailPayload({
  accountId,
  draftsMailboxId,
  identityId,
  fromEmail,
  fromName,
  replyTo,
  toEmails,
  visitor = {},
  leadId = '',
  dealId = '',
  appUrl = DEFAULT_APP_URL
}) {
  const safeReplyTo = normalizeEmailAddress(replyTo) || DEFAULT_REPLY_TO;
  const baseApp = String(appUrl || DEFAULT_APP_URL).replace(/\/+$/, '');
  const crmUrl = normalizeActionUrl(`${baseApp}/crm`) || `${DEFAULT_APP_URL}/crm`;
  const adminUrl = normalizeActionUrl(`${baseApp}/admin`) || `${DEFAULT_APP_URL}/admin`;

  const leadName = String(visitor.name || '').trim() || 'Site Visitor';
  const leadPhone = String(visitor.phone || '').trim() || 'Not provided';
  const leadEmail = normalizeEmailAddress(visitor.email) || String(visitor.email || '').trim() || 'Not provided';
  const preferredLocation = String(visitor.preferredLocation || '').trim() || 'Not specified';
  const preferredPropertyType = String(visitor.preferredPropertyType || '').trim() || 'Open Plot Ventures';
  const submittedAt = formatAccountCreatedTimestamp(visitor.createdAt || visitor.updatedAt || '');
  const staySecs = Number(visitor.stayDurationSeconds) || 0;
  const engagementLabel = staySecs > 0 ? `Free VIP Assistance Popup (${Math.round(staySecs)}s on site)` : 'Free VIP Assistance Popup';

  const rows = [
    { label: 'Full Name', value: leadName },
    { label: 'Mobile Number', value: leadPhone },
    { label: 'Email Address', value: leadEmail },
    { label: 'Location / Address', value: preferredLocation },
    { label: 'Property Type', value: preferredPropertyType },
    { label: 'CRM Lead ID', value: leadId || (visitor.visitorId ? `lead-${visitor.visitorId}` : 'Created in CRM') },
    { label: 'CRM Deal ID', value: dealId || (visitor.visitorId ? `deal-${visitor.visitorId}` : 'Added to Pipeline') },
    { label: 'Capture Source', value: engagementLabel },
    { label: 'Submitted At', value: submittedAt }
  ];

  const introText = 'A visitor submitted the Free VIP Assistance form on EaseLand requesting plot recommendations. Their details have also been added to the EaseLand CRM Leads Directory & Pipeline:';

  const plainTextBody = [
    'Hello Admin,',
    '',
    introText,
    '',
    ...rows.map(r => `${r.label}: ${r.value}`),
    '',
    `Open EaseLand CRM Pipeline: ${crmUrl}`,
    `Open Admin Console: ${adminUrl}`,
    '',
    'EaseLand VIP Lead Concierge'
  ].join('\n');

  const primaryBlockHtml = `<div style="margin:0 0 16px 0;">
          <span style="display:inline-block;padding:6px 12px;border-radius:999px;background-color:#fffbeb;border:1px solid #f59e0b;color:#92400e;font-size:11px;font-weight:800;letter-spacing:0.8px;text-transform:uppercase;">NEW VIP ASSISTANCE LEAD</span>
        </div>
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:0 0 18px 0;background-color:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;overflow:hidden;">
          ${renderSummaryRowsHtml(rows)}
        </table>
        ${renderFullWidthCtaButtonHtml({ href: crmUrl, label: 'Open EaseLand CRM' })}`;

  const htmlBody = renderEaseLandEmailHtml({
    eyebrow: 'Free VIP Assistance Request',
    heading: 'New VIP plot assistance lead captured',
    intro: introText,
    primaryBlockHtml,
    securityNote: 'This lead was automatically persisted in PostgreSQL, synced to CRM Leads & Deals, and emailed to Admin.',
    secondaryNoteHtml: `You can also manage all visitor leads in the <a href="${escapeHtml(adminUrl)}" style="color:#0b2545;font-weight:600;text-decoration:underline;">Admin Console</a> or reply via <a href="mailto:${escapeHtml(safeReplyTo)}" style="color:#0b2545;font-weight:600;text-decoration:underline;">${escapeHtml(safeReplyTo)}</a>.`,
    replyTo: safeReplyTo
  });

  const subject = `New VIP Assistance Lead: ${leadName} (${leadPhone})`;

  return buildJmapEmailPayload({
    accountId,
    draftsMailboxId,
    identityId,
    fromEmail,
    fromName,
    replyTo: safeReplyTo,
    toEmail: toEmails,
    subject,
    plainTextBody,
    htmlBody
  });
}

/**
 * Builds an Admin notification email when a user submits the General Contact ("Get in Touch") form.
 */
export function buildAdminGeneralContactEmailPayload({
  accountId,
  draftsMailboxId,
  identityId,
  fromEmail,
  fromName,
  toEmails,
  inquiry = {},
  appUrl = DEFAULT_APP_URL
}) {
  const senderEmail = normalizeEmailAddress(inquiry.email);
  const senderName = String(inquiry.name || '').trim() || 'EaseLand Visitor';
  const senderPhone = String(inquiry.phone || '').trim() || 'Not provided';
  const subjectText = String(inquiry.subject || '').trim() || 'Platform Inquiry';
  const messageText = String(inquiry.message || '').trim();
  const inquiryId = String(inquiry.inquiryId || inquiry.id || '').trim() || `INQ-${Date.now()}`;
  const submittedAt = formatInquiryTimestamp(inquiry.createdAt || '');
  const baseApp = String(appUrl || DEFAULT_APP_URL).replace(/\/+$/, '');
  const crmUrl = normalizeActionUrl(`${baseApp}/crm`) || `${DEFAULT_APP_URL}/crm`;

  const effectiveReplyTo = DEFAULT_REPLY_TO;
  const effectiveReplyName = 'EaseLand Support';
  const mailtoReplyHref = senderEmail
    ? `mailto:${senderEmail}?subject=${encodeURIComponent(`Re: ${subjectText}`)}`
    : crmUrl;

  const rows = [
    { label: 'Inquiry Ref', value: inquiryId },
    { label: 'Sender Name', value: senderName },
    { label: 'Sender Email', value: senderEmail || 'Not provided' },
    { label: 'Mobile / WhatsApp', value: senderPhone },
    { label: 'Subject', value: subjectText },
    { label: 'Submitted At', value: submittedAt }
  ];

  const plainTextBody = [
    'Hello EaseLand Team,',
    '',
    'A new message was submitted through the "Get in Touch with EaseLand" contact form:',
    '',
    ...rows.map(r => `${r.label}: ${r.value}`),
    '',
    'Message:',
    messageText,
    '',
    senderEmail ? `Reply directly to sender: ${senderEmail}` : '',
    `Open EaseLand CRM: ${crmUrl}`,
    '',
    'EaseLand Support Desk'
  ].filter(Boolean).join('\n');

  const safeMessageHtml = escapeHtml(messageText).replace(/\r?\n/g, '<br />');
  const primaryBlockHtml = `<div style="margin:0 0 16px 0;">
          <span style="display:inline-block;padding:6px 12px;border-radius:999px;background-color:#fffbeb;border:1px solid #f59e0b;color:#92400e;font-size:11px;font-weight:800;letter-spacing:0.8px;text-transform:uppercase;">GENERAL CONTACT INQUIRY</span>
        </div>
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:0 0 18px 0;background-color:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;overflow:hidden;">
          ${renderSummaryRowsHtml(rows)}
        </table>
        <div style="margin:0 0 18px 0;padding:16px;background-color:#ffffff;border:1px solid #cbd5e1;border-left:4px solid #f59e0b;border-radius:8px;">
          <p style="margin:0 0 6px 0;font-size:11px;font-weight:800;text-transform:uppercase;letter-spacing:0.8px;color:#64748b;">Message</p>
          <p style="margin:0;font-size:14px;line-height:1.65;color:#0f172a;">${safeMessageHtml}</p>
        </div>
        ${renderFullWidthCtaButtonHtml({
          href: mailtoReplyHref,
          label: senderEmail ? `Reply to ${senderName}` : 'Open EaseLand CRM'
        })}`;

  const htmlBody = renderEaseLandEmailHtml({
    eyebrow: 'Get in Touch Form',
    heading: `New Support Inquiry: ${subjectText}`,
    intro: 'A visitor sent a message using the EaseLand homepage contact form. Full details and message are formatted cleanly below:',
    primaryBlockHtml,
    securityNote: 'Hit Reply in your inbox to respond directly to the sender, or view all inbound leads in EaseLand CRM.',
    secondaryNoteHtml: `Manage inquiries in <a href="${escapeHtml(crmUrl)}" style="color:#0b2545;font-weight:600;text-decoration:underline;">EaseLand CRM</a>.`,
    replyTo: effectiveReplyTo
  });

  return buildJmapEmailPayload({
    accountId,
    draftsMailboxId,
    identityId,
    fromEmail,
    fromName,
    replyTo: effectiveReplyTo,
    replyToName: effectiveReplyName,
    toEmail: toEmails,
    subject: `[Contact Inquiry ${inquiryId}] ${subjectText} — ${senderName}`,
    plainTextBody,
    htmlBody
  });
}

/**
 * Dispatches Admin notification email when the General Contact form is submitted.
 */
export async function sendStalwartAdminGeneralContactNotification({
  inquiry = {},
  recipientEmail = '',
  env = process.env,
  fetchImpl = fetch
}) {
  const baseAdmins = resolveAdminNotificationEmails(env);
  const customRecipient = normalizeEmailAddress(recipientEmail);
  const recipients = customRecipient && !baseAdmins.includes(customRecipient)
    ? [customRecipient, ...baseAdmins]
    : baseAdmins;
  const appUrl = resolveAppBaseUrl(env);

  return dispatchStalwartJmap({
    env,
    fetchImpl,
    buildPayload: (ctx, config) =>
      buildAdminGeneralContactEmailPayload({
        accountId: ctx.accountId,
        draftsMailboxId: ctx.draftsMailboxId,
        identityId: ctx.identityId,
        fromEmail: config.fromEmail,
        fromName: config.fromName,
        toEmails: recipients,
        inquiry,
        appUrl
      })
  });
}

/**
 * Sends Admin email alert whenever a visitor submits the Free VIP Assistance popup form.
 */
export async function sendStalwartAdminVisitorLeadNotification({
  visitor = {},
  leadId = '',
  dealId = '',
  env = process.env,
  fetchImpl = fetch
}) {
  const adminEmails = resolveAdminNotificationEmails(env);
  const appUrl = resolveAppBaseUrl(env);

  return dispatchStalwartJmap({
    env,
    fetchImpl,
    buildPayload: (ctx, config) =>
      buildAdminVisitorLeadEmailPayload({
        accountId: ctx.accountId,
        draftsMailboxId: ctx.draftsMailboxId,
        identityId: ctx.identityId,
        fromEmail: config.fromEmail,
        fromName: config.fromName,
        replyTo: config.replyTo,
        toEmails: adminEmails,
        visitor,
        leadId,
        dealId,
        appUrl
      })
  });
}

/**
 * Sends Admin email alert when a user posts/resubmits a property for verification.
 */
export async function sendStalwartAdminPropertySubmissionNotification({
  submissionKind = 'INITIAL',
  property = {},
  env = process.env,
  fetchImpl = fetch
}) {
  const adminEmails = resolveAdminNotificationEmails(env);
  const appUrl = resolveAppBaseUrl(env);

  return dispatchStalwartJmap({
    env,
    fetchImpl,
    buildPayload: (ctx, config) =>
      buildAdminPropertySubmissionEmailPayload({
        accountId: ctx.accountId,
        draftsMailboxId: ctx.draftsMailboxId,
        identityId: ctx.identityId,
        fromEmail: config.fromEmail,
        fromName: config.fromName,
        replyTo: config.replyTo,
        toEmails: adminEmails,
        submissionKind,
        property,
        appUrl
      })
  });
}

const USER_GOVERNANCE_CONFIG = {
  SUSPENDED: {
    eyebrow: 'Account Governance Notice',
    heading: 'Your EaseLand account has been temporarily suspended',
    intro: 'An EaseLand administrator has temporarily suspended access to your account. Please review the details below:',
    badgeText: 'ACCOUNT SUSPENDED',
    badgeBg: '#fff1f2',
    badgeBorder: '#f43f5e',
    badgeTextColor: '#9f1239',
    ctaLabel: 'Contact EaseLand Support',
    useSupportCta: true,
    securityNote: 'During suspension, publishing and account actions are restricted. Reply to this email if you would like to appeal or submit clarifications.',
    buildSubject: () => 'Notice: Your EaseLand account has been temporarily suspended'
  },
  UNSUSPENDED: {
    eyebrow: 'Account Restored',
    heading: 'Your EaseLand account suspension has been lifted',
    intro: 'Good news — an EaseLand administrator has lifted the suspension on your account. Your full platform access is now active again:',
    badgeText: 'ACCOUNT ACTIVE',
    badgeBg: '#ecfdf5',
    badgeBorder: '#10b981',
    badgeTextColor: '#065f46',
    ctaLabel: 'Open Your EaseLand Dashboard',
    useSupportCta: false,
    securityNote: 'Thank you for your cooperation. You can log in immediately to manage your listings and enquiries.',
    buildSubject: () => 'Good news: Your EaseLand account has been restored'
  },
  REMOVED: {
    eyebrow: 'Account Removal Notice',
    heading: 'Your EaseLand account has been permanently removed',
    intro: 'An EaseLand administrator has permanently removed your EaseLand account and associated platform records. Details are below:',
    badgeText: 'ACCOUNT REMOVED',
    badgeBg: '#fff1f2',
    badgeBorder: '#f43f5e',
    badgeTextColor: '#9f1239',
    ctaLabel: 'Contact EaseLand Support',
    useSupportCta: true,
    securityNote: 'If you think this action was taken in error, reply to this email with your account details so our compliance team can review.',
    buildSubject: () => 'Important: Your EaseLand account has been removed'
  },
  ROLE_UPDATED: {
    eyebrow: 'Account Privileges Updated',
    heading: 'Your EaseLand account role was updated',
    intro: 'An EaseLand administrator has updated the access role on your EaseLand account:',
    badgeText: 'ROLE UPDATED',
    badgeBg: '#fffbeb',
    badgeBorder: '#f59e0b',
    badgeTextColor: '#92400e',
    ctaLabel: 'Open EaseLand',
    useSupportCta: false,
    securityNote: 'If you did not expect this privilege update, please contact our support team immediately.',
    buildSubject: (meta) => `Your EaseLand account role was updated to ${meta.nextRole || 'Updated Role'}`
  }
};

/**
 * Builds a branded user email notification for Admin governance actions
 * (SUSPENDED, UNSUSPENDED, REMOVED, ROLE_UPDATED).
 */
export function buildUserGovernanceActionEmailPayload({
  accountId,
  draftsMailboxId,
  identityId,
  fromEmail,
  fromName,
  replyTo,
  replyToName = 'EaseLand Support',
  toEmail,
  userName = '',
  actionType = 'SUSPENDED',
  metadata = {},
  appUrl = DEFAULT_APP_URL
}) {
  const safeReplyTo = normalizeEmailAddress(replyTo) || DEFAULT_REPLY_TO;
  const cfg = USER_GOVERNANCE_CONFIG[actionType] || USER_GOVERNANCE_CONFIG.SUSPENDED;
  const baseApp = String(appUrl || DEFAULT_APP_URL).replace(/\/+$/, '');
  const ctaUrl = cfg.useSupportCta
    ? `mailto:${safeReplyTo}`
    : (normalizeActionUrl(`${baseApp}/dashboard`) || `${DEFAULT_APP_URL}/dashboard`);

  const rows = [
    { label: 'Member Name', value: String(userName || '').trim() || 'EaseLand Member' },
    { label: 'Account Email', value: toEmail },
    { label: 'Account Action', value: cfg.badgeText }
  ];
  if (actionType === 'SUSPENDED') {
    if (metadata.durationLabel) rows.push({ label: 'Duration', value: metadata.durationLabel });
    if (metadata.suspendedUntilLabel) rows.push({ label: 'Suspended Until', value: metadata.suspendedUntilLabel });
    if (metadata.reason) rows.push({ label: 'Reason', value: metadata.reason });
  } else if (actionType === 'REMOVED') {
    if (metadata.reason) rows.push({ label: 'Reason', value: metadata.reason });
  } else if (actionType === 'ROLE_UPDATED') {
    if (metadata.previousRole) rows.push({ label: 'Previous Role', value: metadata.previousRole });
    if (metadata.nextRole) rows.push({ label: 'New Role', value: metadata.nextRole });
  }
  rows.push({
    label: 'Actioned At',
    value: metadata.actionedAtLabel || formatAccountCreatedTimestamp(new Date().toISOString())
  });

  const cleanName = String(userName || '').trim();
  const greetingPrefix = cleanName && cleanName !== 'EaseLand User' ? `Hi ${cleanName}, ` : '';

  const plainTextLines = [
    'Hello,',
    '',
    `${greetingPrefix}${cfg.intro}`,
    '',
    ...rows.map(r => `${r.label}: ${r.value}`),
    '',
    `${cfg.ctaLabel}: ${ctaUrl}`,
    '',
    cfg.securityNote,
    '',
    `Questions? Contact ${safeReplyTo}.`,
    '',
    'EaseLand',
    baseApp
  ];

  const primaryBlockHtml = `<div style="margin:0 0 16px 0;">
          <span style="display:inline-block;padding:6px 12px;border-radius:999px;background-color:${cfg.badgeBg};border:1px solid ${cfg.badgeBorder};color:${cfg.badgeTextColor};font-size:11px;font-weight:800;letter-spacing:0.8px;text-transform:uppercase;">${escapeHtml(cfg.badgeText)}</span>
        </div>
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:0 0 18px 0;background-color:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;overflow:hidden;">
          ${renderSummaryRowsHtml(rows)}
        </table>
        ${renderFullWidthCtaButtonHtml({ href: ctaUrl, label: cfg.ctaLabel })}`;

  const htmlBody = renderEaseLandEmailHtml({
    eyebrow: cfg.eyebrow,
    heading: cfg.heading,
    intro: `${greetingPrefix}${cfg.intro}`,
    primaryBlockHtml,
    securityNote: escapeHtml(cfg.securityNote),
    secondaryNoteHtml: `Questions or appeals? Contact our governance team at <a href="mailto:${escapeHtml(safeReplyTo)}" style="color:#0b2545;font-weight:600;text-decoration:underline;">${escapeHtml(safeReplyTo)}</a>.`,
    replyTo: safeReplyTo
  });

  return buildJmapEmailPayload({
    accountId,
    draftsMailboxId,
    identityId,
    fromEmail,
    fromName,
    replyTo: safeReplyTo,
    toEmail,
    subject: cfg.buildSubject(metadata),
    plainTextBody: plainTextLines.join('\n'),
    htmlBody
  });
}

/**
 * Sends a branded user governance notification email (SUSPENDED, UNSUSPENDED, REMOVED, ROLE_UPDATED).
 */
export async function sendStalwartUserGovernanceEmail({
  email,
  userName = '',
  actionType = 'SUSPENDED',
  metadata = {},
  env = process.env,
  fetchImpl = fetch
}) {
  const toEmail = normalizeEmailAddress(email);
  if (!toEmail) {
    return { ok: false, status: 400, error: 'A valid user email address is required.' };
  }

  const appUrl = resolveAppBaseUrl(env);
  return dispatchStalwartJmap({
    env,
    fetchImpl,
    buildPayload: (ctx, config) =>
      buildUserGovernanceActionEmailPayload({
        accountId: ctx.accountId,
        draftsMailboxId: ctx.draftsMailboxId,
        identityId: ctx.identityId,
        fromEmail: config.fromEmail,
        fromName: config.fromName,
        replyTo: config.replyTo,
        toEmail,
        userName,
        actionType,
        metadata,
        appUrl
      })
  });
}

/**
 * Sends Property Owner email alert when Admin approves, requests changes, rejects, or deletes a property.
 */
export async function sendStalwartOwnerPropertyDecisionNotification({
  email,
  ownerName = '',
  decision = 'APPROVED',
  notes = '',
  property = {},
  env = process.env,
  fetchImpl = fetch
}) {
  const toEmail = normalizeEmailAddress(email);
  if (!toEmail) {
    return { ok: false, status: 400, error: 'A valid owner email address is required.' };
  }

  const appUrl = resolveAppBaseUrl(env);

  return dispatchStalwartJmap({
    env,
    fetchImpl,
    buildPayload: (ctx, config) =>
      buildOwnerPropertyDecisionEmailPayload({
        accountId: ctx.accountId,
        draftsMailboxId: ctx.draftsMailboxId,
        identityId: ctx.identityId,
        fromEmail: config.fromEmail,
        fromName: config.fromName,
        replyTo: config.replyTo,
        toEmail,
        ownerName,
        decision,
        notes,
        property,
        appUrl
      })
  });
}

/**
 * Inspects a JMAP response payload and returns a descriptive error string if any
 * method failed, or null when Email/set and EmailSubmission/set succeeded.
 */
export function extractJmapSubmissionError(data) {
  if (!data || !Array.isArray(data.methodResponses)) {
    return 'Invalid JMAP response from mail server.';
  }

  for (const [name, payload] of data.methodResponses) {
    if (name === 'error') {
      const desc = payload?.description || payload?.type || 'Unknown JMAP error';
      return `JMAP error: ${desc}`;
    }
    if (payload?.notCreated && Object.keys(payload.notCreated).length > 0) {
      const firstKey = Object.keys(payload.notCreated)[0];
      const errObj = payload.notCreated[firstKey];
      const desc = errObj?.description || errObj?.type || 'Creation rejected';
      return `${name} rejected (${firstKey}): ${desc}`;
    }
  }

  const hasSubmission = data.methodResponses.some(
    ([name, payload]) => name === 'EmailSubmission/set' && payload?.created?.s1
  );
  if (!hasSubmission) {
    return 'EmailSubmission/set did not confirm submission.';
  }

  return null;
}

/**
 * Clears the cached JMAP session/mailbox/identity context (primarily for retry & tests).
 */
export function clearJmapContextCache() {
  cachedContext = null;
}

/**
 * Resolves and caches JMAP apiUrl, accountId, drafts mailboxId, and sender identityId.
 */
export async function resolveJmapContext(config, fetchImpl = fetch) {
  const cacheKey = `${config.jmapUrl}|${config.user}|${config.fromEmail}`;
  if (cachedContext && cachedContext.cacheKey === cacheKey) {
    return cachedContext;
  }

  const authHeader = buildBasicAuthHeader(config.user, config.pass);
  const sessionUrl = resolveSessionUrl(config.jmapUrl);

  const sessionRes = await fetchImpl(sessionUrl, {
    method: 'GET',
    headers: { Authorization: authHeader },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  });
  if (!sessionRes.ok) {
    throw new Error(`JMAP session lookup failed with HTTP ${sessionRes.status}`);
  }

  const session = await sessionRes.json();
  const apiUrl = session.apiUrl || config.jmapUrl;
  const primaryAccountId =
    session.primaryAccounts?.['urn:ietf:params:jmap:mail'] ||
    Object.keys(session.accounts || {})[0];

  if (!primaryAccountId) {
    throw new Error('JMAP session did not return any mail accountId.');
  }

  const lookupRes = await fetchImpl(apiUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: authHeader
    },
    body: JSON.stringify({
      using: JMAP_USING,
      methodCalls: [
        ['Mailbox/get', { accountId: primaryAccountId, properties: ['id', 'role', 'name'] }, 'mb'],
        ['Identity/get', { accountId: primaryAccountId }, 'id']
      ]
    }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  });

  if (!lookupRes.ok) {
    throw new Error(`JMAP mailbox/identity lookup failed with HTTP ${lookupRes.status}`);
  }

  const lookupData = await lookupRes.json();
  const mailboxes = lookupData.methodResponses?.find(([n]) => n === 'Mailbox/get')?.[1]?.list || [];
  const identities = lookupData.methodResponses?.find(([n]) => n === 'Identity/get')?.[1]?.list || [];

  const draftsMailbox =
    mailboxes.find((m) => m.role === 'drafts') ||
    mailboxes.find((m) => m.role === 'sent') ||
    mailboxes[0];

  if (!draftsMailbox?.id) {
    throw new Error('No usable mailbox found on Stalwart account.');
  }

  const targetFrom = config.fromEmail.toLowerCase();
  const matchedIdentity =
    identities.find((i) => String(i.email || '').toLowerCase() === targetFrom) || identities[0];

  if (!matchedIdentity?.id) {
    throw new Error('No sender identity found on Stalwart account.');
  }

  cachedContext = {
    cacheKey,
    apiUrl,
    accountId: primaryAccountId,
    draftsMailboxId: draftsMailbox.id,
    identityId: matchedIdentity.id
  };

  return cachedContext;
}

/**
 * Shared JMAP dispatch runner with single stale-cache retry and strict error reporting.
 */
async function dispatchStalwartJmap({ buildPayload, env = process.env, fetchImpl = fetch }) {
  const config = getStalwartConfig(env);
  if (!config.pass) {
    return {
      ok: false,
      status: 503,
      error: 'Mail server credentials (STALWART_PASS) are not configured.'
    };
  }

  const authHeader = buildBasicAuthHeader(config.user, config.pass);

  for (let attempt = 0; attempt < 2; attempt++) {
    const ctx = await resolveJmapContext(config, fetchImpl);
    const payload = buildPayload(ctx, config);

    const mailRes = await fetchImpl(ctx.apiUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: authHeader
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    });

    if (!mailRes.ok) {
      const errBody = await mailRes.text().catch(() => '');
      if (attempt === 0 && (mailRes.status === 404 || mailRes.status === 400)) {
        clearJmapContextCache();
        continue;
      }
      return {
        ok: false,
        status: 502,
        error: `Stalwart JMAP HTTP ${mailRes.status}: ${errBody || 'Request failed'}`
      };
    }

    const data = await mailRes.json();
    const jmapError = extractJmapSubmissionError(data);
    if (jmapError) {
      if (attempt === 0) {
        clearJmapContextCache();
        continue;
      }
      return { ok: false, status: 502, error: jmapError, data };
    }

    return { ok: true, status: 200, data };
  }

  return { ok: false, status: 502, error: 'Failed to dispatch email via Stalwart JMAP.' };
}

/**
 * Dispatches a 2FA OTP email through Stalwart JMAP.
 */
export async function sendStalwart2FAOtp({ email, otpCode, env = process.env, fetchImpl = fetch }) {
  const toEmail = normalizeEmailAddress(email);
  if (!toEmail) {
    return { ok: false, status: 400, error: 'A valid recipient email address is required.' };
  }

  const safeOtp = String(otpCode ?? '').trim();
  if (!safeOtp) {
    return { ok: false, status: 400, error: 'otpCode is required.' };
  }

  return dispatchStalwartJmap({
    env,
    fetchImpl,
    buildPayload: (ctx, config) =>
      build2FAOtpEmailPayload({
        accountId: ctx.accountId,
        draftsMailboxId: ctx.draftsMailboxId,
        identityId: ctx.identityId,
        fromEmail: config.fromEmail,
        fromName: config.fromName,
        replyTo: config.replyTo,
        toEmail,
        otpCode: safeOtp
      })
  });
}

/**
 * Dispatches a branded EaseLand Password Reset email through Stalwart JMAP.
 */
export async function sendStalwartPasswordReset({
  email,
  resetLink,
  env = process.env,
  fetchImpl = fetch
}) {
  const toEmail = normalizeEmailAddress(email);
  if (!toEmail) {
    return { ok: false, status: 400, error: 'A valid recipient email address is required.' };
  }

  const safeLink = normalizeActionUrl(resetLink);
  if (!safeLink) {
    return { ok: false, status: 400, error: 'A valid resetLink URL is required.' };
  }

  return dispatchStalwartJmap({
    env,
    fetchImpl,
    buildPayload: (ctx, config) =>
      buildActionLinkEmailPayload({
        accountId: ctx.accountId,
        draftsMailboxId: ctx.draftsMailboxId,
        identityId: ctx.identityId,
        fromEmail: config.fromEmail,
        fromName: config.fromName,
        replyTo: config.replyTo,
        toEmail,
        subject: 'Reset your EaseLand password',
        eyebrow: 'Account Recovery',
        heading: 'Reset your password',
        intro: 'We received a request to reset the password for your EaseLand account. Click the button below to choose a new password:',
        ctaLabel: 'Reset Password',
        actionUrl: safeLink,
        securityNote: 'This link is single-use and expires shortly. If you did not request a password reset, you can safely ignore this email — your password will not change.'
      })
  });
}

/**
 * Dispatches a branded EaseLand Email Verification email through Stalwart JMAP.
 */
export async function sendStalwartEmailVerification({
  email,
  verificationLink,
  env = process.env,
  fetchImpl = fetch
}) {
  const toEmail = normalizeEmailAddress(email);
  if (!toEmail) {
    return { ok: false, status: 400, error: 'A valid recipient email address is required.' };
  }

  const safeLink = normalizeActionUrl(verificationLink);
  if (!safeLink) {
    return { ok: false, status: 400, error: 'A valid verificationLink URL is required.' };
  }

  return dispatchStalwartJmap({
    env,
    fetchImpl,
    buildPayload: (ctx, config) =>
      buildActionLinkEmailPayload({
        accountId: ctx.accountId,
        draftsMailboxId: ctx.draftsMailboxId,
        identityId: ctx.identityId,
        fromEmail: config.fromEmail,
        fromName: config.fromName,
        replyTo: config.replyTo,
        toEmail,
        subject: 'Verify your EaseLand email address',
        eyebrow: 'Email Verification',
        heading: 'Confirm your email address',
        intro: 'Thank you for registering with EaseLand. Please confirm your email address below to verify your account:',
        ctaLabel: 'Verify Email Address',
        actionUrl: safeLink,
        securityNote: 'If you did not create an EaseLand account, you can safely ignore this message.'
      })
  });
}

/**
 * Builds a professional Onboarding Welcome email for newly registered EaseLand members.
 */
export function buildUserWelcomeEmailPayload({
  accountId,
  draftsMailboxId,
  identityId,
  fromEmail,
  fromName,
  replyTo,
  toEmail,
  user = {},
  appUrl = DEFAULT_APP_URL,
  verificationLink = ''
}) {
  const safeReplyTo = normalizeEmailAddress(replyTo) || DEFAULT_REPLY_TO;
  const summary = formatUserAccountSummary(user);
  const baseApp = String(appUrl || DEFAULT_APP_URL).replace(/\/+$/, '');
  const dashboardUrl = normalizeActionUrl(`${baseApp}/dashboard`) || `${DEFAULT_APP_URL}/dashboard`;
  const exploreUrl = normalizeActionUrl(`${baseApp}/properties`) || `${DEFAULT_APP_URL}/properties`;
  const safeVerifyUrl = verificationLink ? normalizeActionUrl(verificationLink) : '';
  const greetingName = summary.hasCustomName ? summary.displayName : 'there';

  const accountRows = [
    { label: 'Full Name', value: summary.displayName },
    { label: 'Registered Email', value: summary.email || 'Provided' },
    { label: 'Mobile Number', value: summary.phone || 'Not provided' },
    { label: 'Location', value: summary.city || 'Not provided' },
    { label: 'Sign-Up Method', value: summary.authProvider },
    ...(summary.userType ? [{ label: 'Primary Goal', value: summary.userType }] : [])
  ];

  const introText = safeVerifyUrl
    ? `Welcome to EaseLand, ${greetingName}. Your account has been created for direct, transparent property discovery without brokers. Please verify your email address below to complete your verification.`
    : `Welcome to EaseLand, ${greetingName}. Your account is now active and verified for direct, transparent property discovery without brokers.`;

  const plainTextBody = [
    `Hello ${greetingName},`,
    '',
    introText,
    '',
    'Your Account Summary:',
    ...accountRows.map((r) => `- ${r.label}: ${r.value}`),
    ...(safeVerifyUrl ? ['', `Verify Your Email Address: ${safeVerifyUrl}`] : []),
    '',
    'What you can do next on EaseLand:',
    '1. Explore Verified Listings & Interactive Map Boundaries: ' + exploreUrl,
    '2. Post a Property or Venture for Admin Physical Audit & Verification',
    '3. Connect Directly with Verified Owners & Buyers with Zero Brokerage',
    '',
    `Open Your EaseLand Dashboard: ${dashboardUrl}`,
    `Need help? Reply to ${safeReplyTo}`,
    '',
    'Warm regards,',
    'EaseLand Member Support Team'
  ].join('\n');

  const statusBadgeText = safeVerifyUrl ? 'ACCOUNT CREATED • VERIFY EMAIL' : 'ACCOUNT ACTIVE & ONBOARDED';
  const primaryCtaHtml = safeVerifyUrl
    ? `${renderFullWidthCtaButtonHtml({ href: safeVerifyUrl, label: 'Verify Email Address', marginBottomPx: 12 })}
        <p style="margin:0 0 16px 0;font-size:12px;color:#475569;text-align:center;">Or go straight to your <a href="${escapeHtml(dashboardUrl)}" style="color:#0b2545;font-weight:700;text-decoration:underline;">EaseLand Dashboard</a>.</p>`
    : renderFullWidthCtaButtonHtml({ href: dashboardUrl, label: 'Open My EaseLand Dashboard' });

  const primaryBlockHtml = `<div style="margin:0 0 16px 0;">
          <span style="display:inline-block;padding:6px 12px;border-radius:999px;background-color:#ecfdf5;border:1px solid #10b981;color:#065f46;font-size:11px;font-weight:800;letter-spacing:0.8px;text-transform:uppercase;">${statusBadgeText}</span>
        </div>
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:0 0 18px 0;background-color:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;overflow:hidden;">
          ${renderSummaryRowsHtml(accountRows)}
        </table>
        <div style="margin:0 0 18px 0;padding:16px 18px;background-color:#fffbeb;border:1px solid #fde68a;border-left:4px solid #f59e0b;border-radius:10px;">
          <p style="margin:0 0 8px 0;font-size:12px;font-weight:800;letter-spacing:0.5px;text-transform:uppercase;color:#92400e;">Getting Started on EaseLand</p>
          <p style="margin:0 0 6px 0;font-size:13px;line-height:1.55;color:#1e293b;">&#8226; <strong>Browse Verified Properties:</strong> Inspect boundary maps, real site photos, and direct pricing.</p>
          <p style="margin:0 0 6px 0;font-size:13px;line-height:1.55;color:#1e293b;">&#8226; <strong>Direct Owner Connections:</strong> Save shortlists to your wishlist and send verified enquiries.</p>
          <p style="margin:0;font-size:13px;line-height:1.55;color:#1e293b;">&#8226; <strong>List With Confidence:</strong> Submit plots, ventures, or homes for EaseLand's physical verification badge.</p>
        </div>
        ${primaryCtaHtml}`;

  const htmlBody = renderEaseLandEmailHtml({
    eyebrow: 'Welcome to EaseLand',
    heading: `Welcome aboard, ${greetingName}`,
    intro: introText,
    primaryBlockHtml,
    securityNote: 'Keep your registered contact details up to date in your Dashboard anytime so owners and buyers can reach you seamlessly.',
    secondaryNoteHtml: `Explore verified properties at <a href="${escapeHtml(exploreUrl)}" style="color:#0b2545;font-weight:600;text-decoration:underline;">easeland.in/properties</a> or contact <a href="mailto:${escapeHtml(safeReplyTo)}" style="color:#0b2545;font-weight:600;text-decoration:underline;">${escapeHtml(safeReplyTo)}</a> for dedicated assistance.`,
    replyTo: safeReplyTo
  });

  const subject = safeVerifyUrl
    ? 'Welcome to EaseLand — Confirm Your Email & Get Started'
    : 'Welcome to EaseLand — Your Verified Account is Ready';

  return buildJmapEmailPayload({
    accountId,
    draftsMailboxId,
    identityId,
    fromEmail,
    fromName,
    replyTo: safeReplyTo,
    toEmail,
    subject,
    plainTextBody,
    htmlBody
  });
}

/**
 * Dispatches the Onboarding Welcome Email to a newly registered EaseLand member.
 */
export async function sendStalwartWelcomeUserEmail({
  user = {},
  verificationLink = '',
  env = process.env,
  fetchImpl = fetch
}) {
  const toEmail = normalizeEmailAddress(user?.email);
  if (!toEmail) {
    return { ok: false, status: 400, error: 'A valid recipient email address is required for welcome mail.' };
  }
  const appUrl = resolveAppBaseUrl(env);

  return dispatchStalwartJmap({
    env,
    fetchImpl,
    buildPayload: (ctx, config) =>
      buildUserWelcomeEmailPayload({
        accountId: ctx.accountId,
        draftsMailboxId: ctx.draftsMailboxId,
        identityId: ctx.identityId,
        fromEmail: config.fromEmail,
        fromName: config.fromName,
        replyTo: config.replyTo,
        toEmail,
        user,
        appUrl,
        verificationLink
      })
  });
}

/**
 * Builds an Admin notification email every time a member updates their profile details.
 */
export function buildAdminUserProfileUpdatedEmailPayload({
  accountId,
  draftsMailboxId,
  identityId,
  fromEmail,
  fromName,
  replyTo,
  toEmails,
  user = {},
  changedFields = [],
  appUrl = DEFAULT_APP_URL
}) {
  const safeReplyTo = normalizeEmailAddress(replyTo) || DEFAULT_REPLY_TO;
  const summary = formatUserAccountSummary(user);
  const baseApp = String(appUrl || DEFAULT_APP_URL).replace(/\/+$/, '');
  const adminUsersUrl = normalizeActionUrl(`${baseApp}/admin`) || `${DEFAULT_APP_URL}/admin`;
  const updatedAtLabel = String(user.updatedAtLabel || formatAccountCreatedTimestamp(new Date().toISOString()));

  const diffRows = (Array.isArray(changedFields) ? changedFields : []).map((ch) => ({
    label: ch.label,
    value: `${ch.previousValue} -> ${ch.updatedValue}`
  }));

  const currentRows = [
    { label: 'Full Name', value: summary.displayName },
    { label: 'Email Address', value: summary.email || 'Not provided' },
    { label: 'Mobile Number', value: summary.phone || 'Not provided' },
    { label: 'City / Location', value: summary.city || 'Not provided' },
    { label: 'Email Verification', value: summary.emailVerifiedLabel },
    { label: 'Sign-Up Method', value: summary.authProvider },
    { label: 'Account Role', value: summary.roleLabel },
    { label: 'User ID (UID)', value: summary.uid },
    { label: 'Updated At', value: updatedAtLabel }
  ];

  const introText = diffRows.length > 0
    ? `${summary.displayName} updated ${diffRows.length} field(s) in their EaseLand profile. Updated values and complete member details are below:`
    : `${summary.displayName} saved updates in their EaseLand profile. Their complete current member details are summarized below:`;

  const plainTextBody = [
    'Hello Admin,',
    '',
    introText,
    '',
    ...(diffRows.length > 0 ? ['Updated Fields:', ...diffRows.map((r) => `- ${r.label}: ${r.value}`), ''] : []),
    'Complete Current Member Profile:',
    ...currentRows.map((r) => `${r.label}: ${r.value}`),
    '',
    `Open Admin Console: ${adminUsersUrl}`,
    '',
    'EaseLand Account Governance'
  ].join('\n');

  const diffBlockHtml = diffRows.length > 0
    ? `<div style="margin:0 0 14px 0;">
          <p style="margin:0 0 8px 0;font-size:11px;font-weight:800;text-transform:uppercase;letter-spacing:0.8px;color:#b45309;">Changed Fields</p>
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#fffbeb;border:1px solid #fde68a;border-radius:10px;overflow:hidden;">
            ${renderSummaryRowsHtml(diffRows)}
          </table>
        </div>`
    : '';

  const primaryBlockHtml = `<div style="margin:0 0 16px 0;">
          <span style="display:inline-block;padding:6px 12px;border-radius:999px;background-color:#eff6ff;border:1px solid #3b82f6;color:#1e40af;font-size:11px;font-weight:800;letter-spacing:0.8px;text-transform:uppercase;">MEMBER PROFILE UPDATED</span>
        </div>
        ${diffBlockHtml}
        <p style="margin:0 0 8px 0;font-size:11px;font-weight:800;text-transform:uppercase;letter-spacing:0.8px;color:#475569;">Complete Updated Profile Details</p>
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:0 0 18px 0;background-color:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;overflow:hidden;">
          ${renderSummaryRowsHtml(currentRows)}
        </table>
        ${renderFullWidthCtaButtonHtml({ href: adminUsersUrl, label: 'Open Admin User Directory' })}`;

  const htmlBody = renderEaseLandEmailHtml({
    eyebrow: 'Profile Update Alert',
    heading: `${summary.displayName} updated their profile`,
    intro: introText,
    primaryBlockHtml,
    securityNote: 'This alert is dispatched automatically whenever a registered user saves updated profile details.',
    secondaryNoteHtml: `Questions or need to reach this member? Reply inbox: <a href="mailto:${escapeHtml(safeReplyTo)}" style="color:#0b2545;font-weight:600;text-decoration:underline;">${escapeHtml(safeReplyTo)}</a>.`,
    replyTo: safeReplyTo
  });

  const identifier = summary.email || summary.phone || summary.uid;
  const subject = `EaseLand profile updated: ${summary.displayName} (${identifier})`;

  return buildJmapEmailPayload({
    accountId,
    draftsMailboxId,
    identityId,
    fromEmail,
    fromName,
    replyTo: safeReplyTo,
    toEmail: toEmails,
    subject,
    plainTextBody,
    htmlBody
  });
}

/**
 * Dispatches Admin email alert whenever an existing EaseLand user updates their profile.
 */
export async function sendStalwartAdminUserProfileUpdatedNotification({
  user = {},
  changedFields = [],
  env = process.env,
  fetchImpl = fetch
}) {
  const adminEmails = resolveAdminNotificationEmails(env);
  const appUrl = resolveAppBaseUrl(env);

  return dispatchStalwartJmap({
    env,
    fetchImpl,
    buildPayload: (ctx, config) =>
      buildAdminUserProfileUpdatedEmailPayload({
        accountId: ctx.accountId,
        draftsMailboxId: ctx.draftsMailboxId,
        identityId: ctx.identityId,
        fromEmail: config.fromEmail,
        fromName: config.fromName,
        replyTo: config.replyTo,
        toEmails: adminEmails,
        user,
        changedFields,
        appUrl
      })
  });
}

/**
 * Builds the confirmation email sent to a member when they delete their own EaseLand account.
 */
export function buildUserSelfDeletedConfirmationEmailPayload({
  accountId,
  draftsMailboxId,
  identityId,
  fromEmail,
  fromName,
  replyTo,
  toEmail,
  user = {},
  appUrl = DEFAULT_APP_URL
}) {
  const safeReplyTo = normalizeEmailAddress(replyTo) || DEFAULT_REPLY_TO;
  const summary = formatUserAccountSummary(user);
  const baseApp = String(appUrl || DEFAULT_APP_URL).replace(/\/+$/, '');
  const homeUrl = normalizeActionUrl(baseApp) || DEFAULT_APP_URL;
  const deletedAtLabel = String(user.deletedAtLabel || formatAccountCreatedTimestamp(new Date().toISOString()));
  const deletedPropsCount = Number(user.deletedPropertiesCount) || 0;
  const greetingName = summary.hasCustomName ? summary.displayName : 'there';

  const summaryRows = [
    { label: 'Account Holder', value: summary.displayName },
    { label: 'Registered Email', value: summary.email || 'Provided' },
    { label: 'Mobile Number', value: summary.phone || 'Not provided' },
    { label: 'Deleted By', value: 'Account Owner (Self-Service)' },
    { label: 'Listings Removed', value: `${deletedPropsCount} listing(s)` },
    { label: 'Deleted At', value: deletedAtLabel }
  ];

  const introText = `Hi ${greetingName}, this confirms that your EaseLand account and all associated listings and profile data have been permanently deleted as you requested.`;

  const plainTextBody = [
    `Hello ${greetingName},`,
    '',
    introText,
    '',
    'Account Deletion Summary:',
    ...summaryRows.map((r) => `- ${r.label}: ${r.value}`),
    '',
    `If you did not authorize this deletion or need support, contact us immediately at ${safeReplyTo}.`,
    '',
    'Thank you for using EaseLand.',
    homeUrl
  ].join('\n');

  const primaryBlockHtml = `<div style="margin:0 0 16px 0;">
          <span style="display:inline-block;padding:6px 12px;border-radius:999px;background-color:#f1f5f9;border:1px solid #64748b;color:#0f172a;font-size:11px;font-weight:800;letter-spacing:0.8px;text-transform:uppercase;">ACCOUNT SUCCESSFULLY DELETED</span>
        </div>
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:0 0 18px 0;background-color:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;overflow:hidden;">
          ${renderSummaryRowsHtml(summaryRows)}
        </table>
        ${renderFullWidthCtaButtonHtml({ href: homeUrl, label: 'Visit EaseLand' })}`;

  const htmlBody = renderEaseLandEmailHtml({
    eyebrow: 'Account Deletion Confirmed',
    heading: 'Your EaseLand account has been deleted',
    intro: introText,
    primaryBlockHtml,
    securityNote: 'If you did not request this account deletion, please contact EaseLand support immediately.',
    secondaryNoteHtml: `Need assistance or wish to rejoin later? Write to <a href="mailto:${escapeHtml(safeReplyTo)}" style="color:#0b2545;font-weight:600;text-decoration:underline;">${escapeHtml(safeReplyTo)}</a> anytime.`,
    replyTo: safeReplyTo
  });

  return buildJmapEmailPayload({
    accountId,
    draftsMailboxId,
    identityId,
    fromEmail,
    fromName,
    replyTo: safeReplyTo,
    toEmail,
    subject: 'Your EaseLand account has been successfully deleted',
    plainTextBody,
    htmlBody
  });
}

/**
 * Dispatches confirmation email to the user after they delete their own EaseLand account.
 */
export async function sendStalwartUserSelfDeletedConfirmationEmail({
  user = {},
  env = process.env,
  fetchImpl = fetch
}) {
  const toEmail = normalizeEmailAddress(user?.email);
  if (!toEmail) {
    return { ok: false, status: 400, error: 'A valid user email address is required for self-deletion confirmation.' };
  }
  const appUrl = resolveAppBaseUrl(env);

  return dispatchStalwartJmap({
    env,
    fetchImpl,
    buildPayload: (ctx, config) =>
      buildUserSelfDeletedConfirmationEmailPayload({
        accountId: ctx.accountId,
        draftsMailboxId: ctx.draftsMailboxId,
        identityId: ctx.identityId,
        fromEmail: config.fromEmail,
        fromName: config.fromName,
        replyTo: config.replyTo,
        toEmail,
        user,
        appUrl
      })
  });
}

/**
 * Builds the Admin alert email when a user permanently deletes their own EaseLand account.
 */
export function buildAdminUserSelfDeletedEmailPayload({
  accountId,
  draftsMailboxId,
  identityId,
  fromEmail,
  fromName,
  replyTo,
  toEmails,
  user = {},
  appUrl = DEFAULT_APP_URL
}) {
  const safeReplyTo = normalizeEmailAddress(replyTo) || DEFAULT_REPLY_TO;
  const summary = formatUserAccountSummary(user);
  const baseApp = String(appUrl || DEFAULT_APP_URL).replace(/\/+$/, '');
  const adminUsersUrl = normalizeActionUrl(`${baseApp}/admin`) || `${DEFAULT_APP_URL}/admin`;
  const deletedAtLabel = String(user.deletedAtLabel || formatAccountCreatedTimestamp(new Date().toISOString()));
  const deletedPropsCount = Number(user.deletedPropertiesCount) || 0;

  const summaryRows = [
    { label: 'Full Name', value: summary.displayName },
    { label: 'Email Address', value: summary.email || 'Not provided' },
    { label: 'Mobile Number', value: summary.phone || 'Not provided' },
    { label: 'City / Location', value: summary.city || 'Not provided' },
    { label: 'Sign-Up Method', value: summary.authProvider },
    { label: 'Listings Cascade Deleted', value: `${deletedPropsCount} listing(s)` },
    { label: 'Deleted By', value: 'User (Self-Deletion)' },
    { label: 'User ID (UID)', value: summary.uid },
    { label: 'Deleted At', value: deletedAtLabel }
  ];

  const introText = `${summary.displayName} has permanently deleted their own EaseLand account. Account details at the time of deletion are below:`;

  const plainTextBody = [
    'Hello Admin,',
    '',
    introText,
    '',
    ...summaryRows.map((r) => `- ${r.label}: ${r.value}`),
    '',
    `Open Admin Console: ${adminUsersUrl}`,
    '',
    'EaseLand Account Governance'
  ].join('\n');

  const primaryBlockHtml = `<div style="margin:0 0 16px 0;">
          <span style="display:inline-block;padding:6px 12px;border-radius:999px;background-color:#fff7ed;border:1px solid #f97316;color:#9a3412;font-size:11px;font-weight:800;letter-spacing:0.8px;text-transform:uppercase;">USER SELF-DELETED ACCOUNT</span>
        </div>
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:0 0 18px 0;background-color:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;overflow:hidden;">
          ${renderSummaryRowsHtml(summaryRows)}
        </table>
        ${renderFullWidthCtaButtonHtml({ href: adminUsersUrl, label: 'Open Admin User Directory' })}`;

  const htmlBody = renderEaseLandEmailHtml({
    eyebrow: 'Member Account Deleted',
    heading: `${summary.displayName} deleted their account`,
    intro: introText,
    primaryBlockHtml,
    securityNote: 'This alert was sent automatically because the registered user deleted their own account.',
    secondaryNoteHtml: `Manage directory & audit logs in <a href="${escapeHtml(adminUsersUrl)}" style="color:#0b2545;font-weight:600;text-decoration:underline;">Admin Console</a>.`,
    replyTo: safeReplyTo
  });

  const identifier = summary.email || summary.phone || summary.uid;
  const subject = `EaseLand account deleted by user: ${summary.displayName} (${identifier})`;

  return buildJmapEmailPayload({
    accountId,
    draftsMailboxId,
    identityId,
    fromEmail,
    fromName,
    replyTo: safeReplyTo,
    toEmail: toEmails,
    subject,
    plainTextBody,
    htmlBody
  });
}

/**
 * Dispatches Admin notification email when a user permanently deletes their own EaseLand account.
 */
export async function sendStalwartAdminUserSelfDeletedNotification({
  user = {},
  env = process.env,
  fetchImpl = fetch
}) {
  const adminEmails = resolveAdminNotificationEmails(env);
  const appUrl = resolveAppBaseUrl(env);

  return dispatchStalwartJmap({
    env,
    fetchImpl,
    buildPayload: (ctx, config) =>
      buildAdminUserSelfDeletedEmailPayload({
        accountId: ctx.accountId,
        draftsMailboxId: ctx.draftsMailboxId,
        identityId: ctx.identityId,
        fromEmail: config.fromEmail,
        fromName: config.fromName,
        replyTo: config.replyTo,
        toEmails: adminEmails,
        user,
        appUrl
      })
  });
}

const SECURITY_SETUP_METHOD_CONFIG = {
  EMAIL: {
    label: 'Email OTP Verification (2FA)',
    ENABLED: {
      badgeText: '2FA ENABLED • EMAIL OTP',
      heading: 'Email OTP verification is active',
      subject: 'Security update: Email OTP 2FA enabled on your EaseLand account',
      intro: 'Two-factor authentication using Email OTP codes has been successfully enabled on your EaseLand account.',
      detail: 'At each sign-in, a 6-digit verification code will be sent to your registered email address.'
    },
    DISABLED: {
      badgeText: 'SECURITY WARNING • EMAIL OTP 2FA DISABLED',
      heading: 'Email OTP two-factor authentication was disabled',
      subject: 'Security warning: Email OTP 2FA disabled on your EaseLand account',
      intro: 'Two-factor authentication via Email OTP codes has been turned off on your EaseLand account.',
      detail: 'Your account is no longer protected by Email OTP two-step verification. If you did not disable this, reset your password immediately, re-enable 2FA in Security Settings, and contact EaseLand support.'
    }
  },
  AUTHENTICATOR_APP: {
    label: 'Authenticator App (TOTP 2FA)',
    ENABLED: {
      badgeText: '2FA ENABLED • AUTHENTICATOR APP',
      heading: 'Authenticator app two-step verification is active',
      subject: 'Security update: Authenticator App 2FA enabled on your EaseLand account',
      intro: 'Two-factor authentication using an Authenticator app (TOTP) has been successfully enabled on your EaseLand account.',
      detail: 'At each sign-in, enter the 6-digit time-based code from your linked Authenticator app.'
    },
    DISABLED: {
      badgeText: 'SECURITY WARNING • AUTHENTICATOR 2FA DISABLED',
      heading: 'Authenticator app two-factor authentication was disabled',
      subject: 'Security warning: Authenticator App 2FA disabled on your EaseLand account',
      intro: 'Two-factor authentication via your Authenticator app (TOTP) has been turned off on your EaseLand account.',
      detail: 'Your account is no longer protected by Authenticator app two-step verification. If you did not disable this, reset your password immediately, re-enable 2FA in Security Settings, and contact EaseLand support.'
    }
  },
  MPIN: {
    label: '4-Digit Quick Unlock MPIN',
    ENABLED: {
      badgeText: 'SECURITY ENABLED • 4-DIGIT MPIN',
      heading: '4-Digit MPIN quick unlock is active',
      subject: 'Security update: 4-Digit MPIN enabled on your EaseLand account',
      intro: 'Your 4-Digit Quick Unlock MPIN has been set up and activated on your EaseLand account.',
      detail: 'You can now use your 4-digit MPIN for quick unlock on your trusted devices.'
    },
    DISABLED: {
      badgeText: 'SECURITY WARNING • 4-DIGIT MPIN REMOVED',
      heading: '4-Digit MPIN quick unlock was removed',
      subject: 'Security warning: 4-Digit MPIN disabled on your EaseLand account',
      intro: 'Your 4-Digit Quick Unlock MPIN has been removed from your EaseLand account.',
      detail: 'Quick MPIN unlock is now disabled across your devices. If you did not remove your MPIN, reset your password immediately and review your account security settings.'
    }
  }
};

function normalizeSecuritySetupMethod(method = '') {
  const raw = String(method || '').trim().toUpperCase();
  if (raw === 'AUTHENTICATOR_APP' || raw === 'AUTHENTICATOR' || raw === 'TOTP') return 'AUTHENTICATOR_APP';
  if (raw === 'MPIN' || raw === 'PIN') return 'MPIN';
  return 'EMAIL';
}

/**
 * Builds the security confirmation or warning email sent when Email OTP, Authenticator App, or MPIN is enabled or disabled.
 */
export function buildSecuritySetupEmailPayload({
  accountId,
  draftsMailboxId,
  identityId,
  fromEmail,
  fromName,
  replyTo,
  toEmail,
  userName = '',
  setupMethod = 'EMAIL',
  eventType = 'ENABLED',
  actionStatus = '',
  configuredAtLabel = '',
  appUrl = DEFAULT_APP_URL
}) {
  const safeReplyTo = normalizeEmailAddress(replyTo) || DEFAULT_REPLY_TO;
  const methodKey = normalizeSecuritySetupMethod(setupMethod);
  const normalizedEvent = String(eventType || '').trim().toUpperCase() === 'DISABLED' ? 'DISABLED' : 'ENABLED';
  const methodCfg = SECURITY_SETUP_METHOD_CONFIG[methodKey];
  const cfg = methodCfg[normalizedEvent];
  const isDisabled = normalizedEvent === 'DISABLED';
  const baseApp = String(appUrl || DEFAULT_APP_URL).replace(/\/+$/, '');
  const securityUrl = normalizeActionUrl(`${baseApp}/dashboard?tab=security`) || `${DEFAULT_APP_URL}/dashboard?tab=security`;
  const cleanName = String(userName || '').trim();
  const greetingName = cleanName && cleanName !== 'EaseLand User' ? cleanName : 'there';
  const safeTimeLabel = String(configuredAtLabel || formatAccountCreatedTimestamp(new Date().toISOString()));
  const resolvedStatus = String(actionStatus || (isDisabled ? 'Disabled / Removed' : 'Enabled & Active'));

  const rows = [
    { label: 'Security Method', value: methodCfg.label },
    { label: 'Status', value: resolvedStatus },
    { label: 'Account Email', value: toEmail },
    { label: isDisabled ? 'Disabled At' : 'Configured At', value: safeTimeLabel }
  ];

  const plainTextBody = [
    `Hello ${greetingName},`,
    '',
    cfg.intro,
    cfg.detail,
    '',
    isDisabled ? 'Security Warning Details:' : 'Security Setup Details:',
    ...rows.map((r) => `- ${r.label}: ${r.value}`),
    '',
    isDisabled
      ? `Didn't do this? Take immediate action in EaseLand Security Settings (${securityUrl}) — reset your password right away or contact ${safeReplyTo}.`
      : `Open EaseLand Dashboard: ${securityUrl}`,
    '',
    'EaseLand Account Security'
  ].join('\n');

  const badgeStyle = isDisabled
    ? 'display:inline-block;padding:6px 12px;border-radius:999px;background-color:#fef2f2;border:1px solid #ef4444;color:#991b1b;font-size:11px;font-weight:800;letter-spacing:0.8px;text-transform:uppercase;'
    : 'display:inline-block;padding:6px 12px;border-radius:999px;background-color:#ecfdf5;border:1px solid #10b981;color:#065f46;font-size:11px;font-weight:800;letter-spacing:0.8px;text-transform:uppercase;';
  const boxStyle = isDisabled
    ? 'margin:0 0 16px 0;padding:14px 16px;background-color:#fef2f2;border:1px solid #fecaca;border-left:4px solid #dc2626;border-radius:10px;'
    : 'margin:0 0 16px 0;padding:14px 16px;background-color:#f8fafc;border:1px solid #e2e8f0;border-left:4px solid #f59e0b;border-radius:10px;';
  const boxTextColor = isDisabled ? '#991b1b' : '#1e293b';

  const primaryBlockHtml = `<div style="margin:0 0 16px 0;">
          <span style="${badgeStyle}">${escapeHtml(cfg.badgeText)}</span>
        </div>
        <div style="${boxStyle}">
          <p style="margin:0;font-size:13px;line-height:1.55;color:${boxTextColor};">${escapeHtml(cfg.detail)}</p>
        </div>
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:0 0 18px 0;background-color:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;overflow:hidden;">
          ${renderSummaryRowsHtml(rows)}
        </table>
        ${renderFullWidthCtaButtonHtml({
          href: securityUrl,
          label: isDisabled ? 'Take Action — Secure My Account' : 'Manage Security Settings'
        })}`;

  const htmlBody = renderEaseLandEmailHtml({
    eyebrow: isDisabled ? 'Security Warning Alert' : 'Account Security Update',
    heading: cfg.heading,
    intro: `Hi ${greetingName}, ${cfg.intro}`,
    primaryBlockHtml,
    securityNote: isDisabled
      ? 'If you did not disable or remove this security feature, someone may have accessed your account. Take immediate action by changing your password and contacting support@easeland.in.'
      : 'If you did not configure or authorize this security change, reset your password right away and notify EaseLand support.',
    secondaryNoteHtml: isDisabled
      ? `Didn't authorize this change? Contact <a href="mailto:${escapeHtml(safeReplyTo)}" style="color:#991b1b;font-weight:700;text-decoration:underline;">${escapeHtml(safeReplyTo)}</a> immediately for emergency lock assistance.`
      : `Need help with two-step verification? Contact <a href="mailto:${escapeHtml(safeReplyTo)}" style="color:#0b2545;font-weight:600;text-decoration:underline;">${escapeHtml(safeReplyTo)}</a>.`,
    replyTo: safeReplyTo
  });

  return buildJmapEmailPayload({
    accountId,
    draftsMailboxId,
    identityId,
    fromEmail,
    fromName,
    replyTo: safeReplyTo,
    toEmail,
    subject: cfg.subject,
    plainTextBody,
    htmlBody
  });
}

/**
 * Dispatches confirmation or security warning email when Email OTP 2FA, Authenticator App (TOTP), or 4-Digit MPIN is enabled or disabled.
 */
export async function sendStalwartSecuritySetupEmail({
  email,
  userName = '',
  setupMethod = 'EMAIL',
  eventType = 'ENABLED',
  actionStatus = '',
  configuredAtLabel = '',
  env = process.env,
  fetchImpl = fetch
}) {
  const toEmail = normalizeEmailAddress(email);
  if (!toEmail) {
    return { ok: false, status: 400, error: 'A valid email address is required for security setup confirmation.' };
  }
  const appUrl = resolveAppBaseUrl(env);

  return dispatchStalwartJmap({
    env,
    fetchImpl,
    buildPayload: (ctx, config) =>
      buildSecuritySetupEmailPayload({
        accountId: ctx.accountId,
        draftsMailboxId: ctx.draftsMailboxId,
        identityId: ctx.identityId,
        fromEmail: config.fromEmail,
        fromName: config.fromName,
        replyTo: config.replyTo,
        toEmail,
        userName,
        setupMethod,
        eventType,
        actionStatus,
        configuredAtLabel,
        appUrl
      })
  });
}
