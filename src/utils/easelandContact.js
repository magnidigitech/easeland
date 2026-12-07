/**
 * Centralized EaseLand official support & WhatsApp concierge contact helpers.
 * The underlying number is used ONLY for action URIs (`tel:` / `wa.me/`) and must
 * NEVER be displayed directly in raw plain text on public customer surfaces.
 */

export const EASELAND_SUPPORT_PHONE_RAW = '9777044459';
export const EASELAND_SUPPORT_PHONE_E164 = '+919777044459';
export const EASELAND_SUPPORT_WHATSAPP_DIGITS = '919777044459';
export const EASELAND_SUPPORT_DISPLAY_LABEL = 'Call EaseLand Support';

const LEGACY_EASELAND_NUMBERS = new Set([
  '6300691560',
  '9876543210',
  '9876500000',
  '1234567890'
]);

/**
 * Extracts clean 10-digit Indian phone number from CMS/env overrides, replacing legacy placeholders
 * with the authoritative EaseLand contact (`9777044459`).
 */
export function resolveEaselandSupportPhoneDigits(rawPhone = '') {
  const digits = String(rawPhone || '').replace(/\D/g, '');
  const tenDigits = digits.length >= 10 ? digits.slice(-10) : '';
  if (!tenDigits || LEGACY_EASELAND_NUMBERS.has(tenDigits)) {
    return EASELAND_SUPPORT_PHONE_RAW;
  }
  return tenDigits;
}

export function getEaselandTelHref(rawPhone = '') {
  return `tel:${resolveEaselandSupportPhoneDigits(rawPhone)}`;
}

export function formatEaselandFooterPhoneDisplay(rawPhone = '') {
  const ten = resolveEaselandSupportPhoneDigits(rawPhone);
  return `+91 ${ten.slice(0, 5)} ${ten.slice(5)}`;
}

export function getEaselandWhatsAppHref(message = '', rawPhone = '') {
  const tenDigits = resolveEaselandSupportPhoneDigits(rawPhone);
  const base = `https://wa.me/91${tenDigits}`;
  return message ? `${base}?text=${encodeURIComponent(message)}` : base;
}

export function isLegacyEaselandSupportText(value = '') {
  const str = String(value || '').trim();
  if (!str) return true;
  const digits = str.replace(/\D/g, '');
  if (!digits) return false;
  const ten = digits.length >= 10 ? digits.slice(-10) : digits;
  return LEGACY_EASELAND_NUMBERS.has(ten);
}

