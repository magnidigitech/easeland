import { getFirstUploadedImage } from './categoryUtils.js';

const DEFAULT_PUBLIC_ORIGIN = 'https://easeland.in';

export function resolveShareOrigin(customOrigin = '') {
  const candidate = String(customOrigin || '').trim().replace(/\/+$/, '');
  if (/^https?:\/\/[^/\s]+$/i.test(candidate)) {
    return candidate;
  }
  if (typeof window !== 'undefined' && window.location?.origin && /^https?:\/\//i.test(window.location.origin)) {
    return window.location.origin.replace(/\/+$/, '');
  }
  return DEFAULT_PUBLIC_ORIGIN;
}

export function buildPropertyShareUrl({ property = null, propertyId = '', origin = '' } = {}) {
  const resolvedId = String(
    property?.propertyId ||
    property?.id ||
    property?.referenceId ||
    propertyId ||
    ''
  ).trim();
  const base = resolveShareOrigin(origin);
  if (!resolvedId) return `${base}/`;
  return `${base}/property/${encodeURIComponent(resolvedId)}`;
}

export function formatPropertyLocationSummary(property = {}) {
  const loc = property?.location || {};
  const parts = [loc.locality, loc.city, loc.district, loc.state]
    .map((p) => String(p || '').trim())
    .filter(Boolean);
  if (parts.length > 0) return parts.join(', ');
  return String(loc.address || '').trim();
}

export function formatPropertyPriceSummary(property = {}) {
  if (property?.priceDisplay && String(property.priceDisplay).trim()) {
    return String(property.priceDisplay).trim();
  }
  const num = Number(property?.price);
  if (Number.isFinite(num) && num > 0) {
    return `Rs. ${num.toLocaleString('en-IN')}`;
  }
  return 'Price on Request';
}

export function buildPropertySharePayload({ property = {}, propertyId = '', origin = '' } = {}) {
  const safeProp = property || {};
  const url = buildPropertyShareUrl({ property: safeProp, propertyId, origin });
  const title = String(safeProp.title || 'Verified Property on EaseLand').trim();
  const priceText = formatPropertyPriceSummary(safeProp);
  const locationText = formatPropertyLocationSummary(safeProp);
  const areaText = safeProp.areaDisplay
    ? String(safeProp.areaDisplay).trim()
    : (safeProp.area ? `${safeProp.area} ${safeProp.areaUnit || safeProp.specs?.areaUnit || 'sq ft'}` : '');
  const refId = String(safeProp.referenceId || '').trim();
  const purposeLabel = (safeProp.purpose === 'RENT' || safeProp.purpose === 'LEASE') ? 'For Rent / Lease' : 'For Sale';

  const summaryLines = [
    `*${title}*`,
    [purposeLabel, priceText, areaText].filter(Boolean).join(' • '),
    locationText ? `Location: ${locationText}` : '',
    refId ? `Ref: ${refId}` : '',
    `View Property: ${url}`
  ].filter(Boolean);

  const captionText = summaryLines.join('\n');
  const whatsappShareUrl = `https://wa.me/?text=${encodeURIComponent(captionText)}`;
  const emailSubject = `${title} (${priceText}) — EaseLand`;
  const emailBody = [
    title,
    [purposeLabel, priceText, areaText].filter(Boolean).join(' | '),
    locationText ? `Location: ${locationText}` : '',
    refId ? `Reference ID: ${refId}` : '',
    '',
    `View full property details & verified boundary map: ${url}`
  ].filter(Boolean).join('\n');
  const emailShareUrl = `mailto:?subject=${encodeURIComponent(emailSubject)}&body=${encodeURIComponent(emailBody)}`;

  const firstImg = getFirstUploadedImage(safeProp);
  const baseOrigin = resolveShareOrigin(origin);
  let ogImage = `${baseOrigin}/easeland_logo.png`;
  if (firstImg) {
    if (/^https?:\/\//i.test(firstImg)) {
      ogImage = firstImg;
    } else if (firstImg.startsWith('/')) {
      ogImage = `${baseOrigin}${firstImg}`;
    }
  }

  const ogTitle = `${title} (${priceText}) | EaseLand`;
  const ogDescription = [
    [purposeLabel, priceText, areaText].filter(Boolean).join(' • '),
    locationText ? `Location: ${locationText}` : '',
    'Explore photos, verified boundaries & location map on EaseLand.'
  ].filter(Boolean).join(' — ');

  return {
    url,
    title,
    priceText,
    areaText,
    locationText,
    captionText,
    whatsappShareUrl,
    emailShareUrl,
    ogTitle,
    ogDescription,
    ogImage
  };
}

export function escapeMetaHtmlAttr(value = '') {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function injectPropertyOpenGraphHtml(baseHtml = '', sharePayload = null) {
  if (!baseHtml || !sharePayload?.url) return baseHtml;

  const escUrl = escapeMetaHtmlAttr(sharePayload.url);
  const escTitle = escapeMetaHtmlAttr(sharePayload.ogTitle);
  const escDesc = escapeMetaHtmlAttr(sharePayload.ogDescription);
  const escImg = escapeMetaHtmlAttr(sharePayload.ogImage);

  return String(baseHtml)
    .replace(/<title>[\s\S]*?<\/title>/i, () => `<title>${escTitle}</title>`)
    .replace(/<link\s+rel="canonical"\s+href="[^"]*"\s*\/?>/i, () => `<link rel="canonical" href="${escUrl}" />`)
    .replace(/<meta\s+name="description"\s+content="[^"]*"\s*\/?>/i, () => `<meta name="description" content="${escDesc}" />`)
    .replace(/<meta\s+property="og:url"\s+content="[^"]*"\s*\/?>/i, () => `<meta property="og:url" content="${escUrl}" />`)
    .replace(/<meta\s+property="og:title"\s+content="[^"]*"\s*\/?>/i, () => `<meta property="og:title" content="${escTitle}" />`)
    .replace(/<meta\s+property="og:description"\s+content="[^"]*"\s*\/?>/i, () => `<meta property="og:description" content="${escDesc}" />`)
    .replace(/<meta\s+property="og:image"\s+content="[^"]*"\s*\/?>/i, () => `<meta property="og:image" content="${escImg}" />`)
    .replace(/<meta\s+name="twitter:title"\s+content="[^"]*"\s*\/?>/i, () => `<meta name="twitter:title" content="${escTitle}" />`)
    .replace(/<meta\s+name="twitter:description"\s+content="[^"]*"\s*\/?>/i, () => `<meta name="twitter:description" content="${escDesc}" />`)
    .replace(/<meta\s+name="twitter:image"\s+content="[^"]*"\s*\/?>/i, () => `<meta name="twitter:image" content="${escImg}" />`);
}
