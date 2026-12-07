import { getEaselandWhatsAppHref } from './easelandContact.js';

export function formatInquiryTimestamp(rawTimestamp) {
  const dateObj = rawTimestamp ? new Date(rawTimestamp) : new Date();
  const valid = Number.isNaN(dateObj.getTime()) ? new Date() : dateObj;
  try {
    return `${valid.toLocaleString('en-IN', {
      timeZone: 'Asia/Kolkata',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true
    })} IST`;
  } catch {
    return valid.toISOString();
  }
}

export function normalizeGeneralContactPayload(raw = {}) {
  const name = String(raw.name || '').trim();
  const email = String(raw.email || '').trim().toLowerCase();
  const phone = String(raw.phone || raw.mobile || '').trim();
  const subject = String(raw.subject || '').trim();
  const message = String(raw.message || '').trim();

  if (name.length < 2) {
    return { valid: false, error: 'Please enter your name (minimum 2 characters).' };
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return { valid: false, error: 'Please enter a valid email address.' };
  }
  if (subject.length < 2) {
    return { valid: false, error: 'Please enter a subject for your inquiry.' };
  }
  if (message.length < 3) {
    return { valid: false, error: 'Please enter your message (minimum 3 characters).' };
  }

  return {
    valid: true,
    payload: {
      name,
      email,
      phone,
      subject,
      message
    }
  };
}

/**
 * Generates a clean, readable WhatsApp inquiry layout pre-filled for wa.me links.
 */
export function formatGeneralContactWhatsAppText({
  inquiryId = '',
  name = '',
  email = '',
  phone = '',
  subject = '',
  message = '',
  submittedAt = ''
} = {}) {
  const timestamp = formatInquiryTimestamp(submittedAt);
  const lines = [
    '*EaseLand Support Inquiry*',
    inquiryId ? `Ref: ${inquiryId}` : '',
    '----------------------------',
    `*From:* ${String(name || '').trim()}`,
    `*Email:* ${String(email || '').trim()}`,
    phone ? `*Phone:* ${String(phone).trim()}` : '',
    `*Subject:* ${String(subject || '').trim()}`,
    '----------------------------',
    '*Message:*',
    String(message || '').trim(),
    '',
    `_Submitted: ${timestamp} via easeland.in_`
  ].filter(Boolean);

  return lines.join('\n');
}

export function buildGeneralContactWhatsAppUrl(details = {}, rawSupportPhone = '') {
  const formattedText = formatGeneralContactWhatsAppText(details);
  return {
    formattedText,
    whatsappUrl: getEaselandWhatsAppHref(formattedText, rawSupportPhone)
  };
}

