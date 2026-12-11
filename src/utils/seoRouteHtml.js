/**
 * Route-aware SEO metadata, canonical URLs, HTTP status classification (200 vs 404),
 * and visible initial SSR HTML inside #root so Googlebot Smartphone receives unique,
 * non-boilerplate real estate content and live property links immediately on fetch.
 */

const DEFAULT_ORIGIN = 'https://easeland.in';

export const DEMO_SEO_EXCLUDED_PROPERTY_IDS = new Set([
  'prop_1796801178420',
  'prop_1796800656323',
  'prop_1796800095969',
  'prop_1796706606263'
]);

/**
 * Returns true if a listing is a known demo/test property that must never appear in
 * sitemap.xml, SSR SEO listings, or Google search indexing.
 */
export function isDemoPropertyExcludedFromSeo(propOrId) {
  if (!propOrId) return false;
  if (typeof propOrId === 'string') {
    const clean = propOrId.trim().toLowerCase();
    return DEMO_SEO_EXCLUDED_PROPERTY_IDS.has(clean);
  }
  const raw = propOrId.raw_data || propOrId;
  if (raw.isDemo === true || raw.isTest === true || raw.demo === true) return true;
  const candidates = [
    propOrId.property_id,
    propOrId.propertyId,
    propOrId.id,
    propOrId.referenceId,
    raw.propertyId,
    raw.id,
    raw.referenceId
  ];
  return candidates.some((id) => {
    const clean = String(id || '').trim().toLowerCase();
    return Boolean(clean && DEMO_SEO_EXCLUDED_PROPERTY_IDS.has(clean));
  });
}

const CATEGORY_LABELS = {
  'open-plot-ventures': 'Open Plot Ventures',
  'open-plot-city': 'Open Plot (City)',
  'amaravathi-lps': 'Amaravathi LPS Plots',
  'apartments-flat': 'Apartments & Flats',
  'independent-house-villa': 'Independent Houses & Villas',
  'commerical-property': 'Commercial Properties',
  'commercial-property': 'Commercial Properties',
  'agricultural-lands': 'Agricultural Lands & Farmlands',
  'others': 'Verified Real Estate Listings'
};

const TRACKING_QUERY_PARAMS = new Set([
  'fbclid', 'gclid', 'msclkid', 'utm_source', 'utm_medium',
  'utm_campaign', 'utm_term', 'utm_content', 'ref', 'source', '_cb'
]);

const KNOWN_QUERY_FILTER_KEYS = new Set([
  'city', 'state', 'district', 'locality', 'mandal', 'category',
  'purpose', 'type', 'q', 'search', 'near', 'minprice', 'maxprice'
]);

function escapeHtmlText(str = '') {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escapeHtmlAttr(str = '') {
  return escapeHtmlText(str).replace(/"/g, '&quot;');
}

function buildFilterSearchQuery(params) {
  const clean = new URLSearchParams();
  for (const [k, v] of params.entries()) {
    if (!TRACKING_QUERY_PARAMS.has(k.toLowerCase()) && String(v).trim()) {
      clean.set(k, String(v).trim());
    }
  }
  const str = clean.toString();
  return str ? `?${str}` : '';
}

function formatCategoryTitle(rawCategory = '') {
  const key = String(rawCategory || '').trim().toLowerCase();
  if (!key) return '';
  return CATEGORY_LABELS[key] || String(rawCategory).replace(/[-_]+/g, ' ').replace(/\b\w/g, (m) => m.toUpperCase());
}

/**
 * Resolves route SEO descriptor, HTTP status code, canonical URL, indexability,
 * and unique search-intent meta copy per route.
 */
export function resolveRouteSeoDescriptor({
  pathname = '/',
  search = '',
  origin = DEFAULT_ORIGIN
} = {}) {
  const cleanOrigin = String(origin || DEFAULT_ORIGIN).trim().replace(/\/+$/, '');
  const cleanPath = String(pathname || '/').toLowerCase().replace(/\/+$/, '') || '/';
  const rawSearch = String(search || '');
  const params = new URLSearchParams(rawSearch.startsWith('?') ? rawSearch.slice(1) : rawSearch);

  const hasFilterQuery = Array.from(params.keys()).some((k) => KNOWN_QUERY_FILTER_KEYS.has(k.toLowerCase()));
  const pageParam = String(params.get('page') || params.get('view') || params.get('mode') || '').toLowerCase();

  // Internal/authenticated/private application portals: valid 200 routes, excluded from search index
  if (
    cleanPath === '/admin' ||
    cleanPath === '/crm' ||
    cleanPath.startsWith('/dashboard') ||
    cleanPath === '/security' ||
    cleanPath === '/post-property' ||
    cleanPath === '/wishlist' ||
    pageParam === 'admin' ||
    pageParam === 'crm'
  ) {
    const privatePath = cleanPath === '/' ? '' : cleanPath;
    return {
      status: 200,
      indexable: false,
      robotsContent: 'noindex, nofollow',
      canonicalUrl: `${cleanOrigin}${privatePath || '/'}`,
      title: 'EaseLand Workspace — Direct Property Platform',
      description: 'Account settings, verification queue, and listing workspace inside EaseLand.',
      h1: 'EaseLand Account & Management Workspace',
      lead: 'Manage submitted property audits, saved shortlists, and security preferences on EaseLand.',
      isError404: false
    };
  }

  // Homepage
  if ((cleanPath === '/' || cleanPath === '/index.html') && !hasFilterQuery && pageParam !== 'properties' && pageParam !== 'map') {
    return {
      status: 200,
      indexable: true,
      robotsContent: 'index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1',
      canonicalUrl: `${cleanOrigin}/`,
      title: 'EaseLand (easeland.in) — Satellite-Verified Plots, Homes & Land in India',
      description: 'Buy land and homes in India without guesswork. Inspect surveyed GPS plot borders, legal document audits & owner-direct deals on EaseLand.',
      h1: 'Find, Explore & Verify Properties Directly from Owners',
      lead: 'Inspect surveyed satellite plot polygons, audited title status, and real owner-listed plots, villas, flats, and farmlands across Guntur, Amaravati, Vijayawada, Hyderabad, and India.',
      isError404: false
    };
  }

  // Marketplace Search / Geographic Hubs / Category Pages
  if (
    cleanPath === '/properties' ||
    cleanPath === '/map' ||
    ((cleanPath === '/' || cleanPath === '/index.html') && (hasFilterQuery || pageParam === 'properties' || pageParam === 'map'))
  ) {
    const city = String(params.get('city') || '').trim();
    const state = String(params.get('state') || '').trim();
    const category = formatCategoryTitle(params.get('category') || '');
    const searchQ = String(params.get('search') || params.get('q') || '').trim();
    const purpose = String(params.get('purpose') || '').trim().toUpperCase();

    const scopeParts = [];
    if (purpose === 'RENT') scopeParts.push('Rent');
    else if (purpose === 'SALE') scopeParts.push('Buy');
    if (category) scopeParts.push(category);
    const areaText = city || state || searchQ || 'India';
    const headlinePrefix = scopeParts.length > 0 ? scopeParts.join(' ') : 'Verified Properties';
    const title = `${headlinePrefix} in ${areaText} | EaseLand Real Estate`;
    const description = `Compare pricing, exact satellite plot borders, and legal check status for ${headlinePrefix.toLowerCase()} in ${areaText}. Connect directly with verified sellers on EaseLand.`;
    const canonicalPath = cleanPath === '/index.html' ? '/' : cleanPath;
    const canonicalQuery = buildFilterSearchQuery(params);

    return {
      status: 200,
      indexable: true,
      robotsContent: 'index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1',
      canonicalUrl: `${cleanOrigin}${canonicalPath}${canonicalQuery}`,
      title,
      description,
      h1: `${headlinePrefix} in ${areaText}`,
      lead: description,
      isError404: false
    };
  }

  if (cleanPath === '/buy') {
    return {
      status: 200,
      indexable: true,
      robotsContent: 'index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1',
      canonicalUrl: `${cleanOrigin}/buy`,
      title: 'Buy Audited Plots, Villas, Flats & Land in India | EaseLand',
      description: 'Step past unverified listings. Compare physically inspected plots, CRDA Amaravathi LPS layouts, villas & flats backed by satellite boundary maps.',
      h1: 'Buy Land, Plots & Homes Backed by On-Ground Verification',
      lead: 'Evaluate every property with surveyed GPS boundaries, title verification, and direct deal facilitation across Andhra Pradesh, Telangana & India.',
      isError404: false
    };
  }

  if (cleanPath === '/rent') {
    return {
      status: 200,
      indexable: true,
      robotsContent: 'index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1',
      canonicalUrl: `${cleanOrigin}/rent`,
      title: 'Rent Homes, Apartments & Commercial Spaces | EaseLand India',
      description: 'Find move-in ready rental houses, flats, retail shops, and land leases verified directly with property owners in Guntur, Hyderabad & India.',
      h1: 'Rent Owner-Verified Homes & Commercial Properties',
      lead: 'Explore transparent residential and commercial rentals with verified property coordinates and direct owner scheduling.',
      isError404: false
    };
  }

  if (cleanPath === '/sell') {
    return {
      status: 200,
      indexable: true,
      robotsContent: 'index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1',
      canonicalUrl: `${cleanOrigin}/sell`,
      title: 'List & Verify Your Land or Home for Sale | EaseLand India',
      description: 'Turn your plot, venture, or house into a trusted buyer-ready listing with satellite boundary delineation and audited records on EaseLand.',
      h1: 'Sell Your Property Faster with Verified Documentation',
      lead: 'Submit ownership papers for admin audit, map exact plot boundaries, and attract high-intent buyers directly on easeland.in.',
      isError404: false
    };
  }

  if (cleanPath === '/privacy-policy' || cleanPath === '/privacy') {
    return {
      status: 200,
      indexable: true,
      robotsContent: 'index, follow',
      canonicalUrl: `${cleanOrigin}/privacy-policy`,
      title: 'Privacy Policy & Document Security | EaseLand India',
      description: 'Review how EaseLand safeguards title deeds, contact details, two-factor authentication, and user data privacy across India.',
      h1: 'EaseLand Privacy Policy & Data Protection',
      lead: 'Transparency standards governing property records, owner privacy, and platform security controls at EaseLand.',
      isError404: false
    };
  }

  // Dedicated property routes are handled before catch-all, but recognize valid prefix
  if (/^\/(?:property|property-detail)\/[^/]+$/i.test(cleanPath)) {
    return {
      status: 200,
      indexable: true,
      robotsContent: 'index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1',
      canonicalUrl: `${cleanOrigin}${pathname}`,
      title: 'Audited Property Dossier & Satellite Map | EaseLand',
      description: 'Inspect surveyed boundary coordinates, verified specifications, photos, and direct enquiry support for this listing on easeland.in.',
      h1: 'Verified Property Dossier on EaseLand',
      lead: 'Review inspected boundary maps, pricing, area measurements, and direct deal facilitation details on EaseLand.',
      isError404: false
    };
  }

  // Unknown path -> true HTTP 404 + noindex so Google never classifies unknown URLs as Soft 404
  return {
    status: 404,
    indexable: false,
    robotsContent: 'noindex, follow',
    canonicalUrl: `${cleanOrigin}/`,
    title: 'Page Not Found (404) | EaseLand India',
    description: 'This page could not be located on EaseLand. Explore live verified plots, homes, and land across India instead.',
    h1: 'Page Not Found (404)',
    lead: 'The page you requested does not exist or may have moved. Browse verified real estate listings across India below.',
    isError404: true
  };
}

function upsertRobotsMeta(html = '', robotsContent = 'index, follow') {
  const escRobots = escapeHtmlAttr(robotsContent);
  const tag = `<meta name="robots" content="${escRobots}" />`;
  if (/<meta\s+name="robots"\s+content="[^"]*"\s*\/?>/i.test(html)) {
    return html.replace(/<meta\s+name="robots"\s+content="[^"]*"\s*\/?>/i, () => tag);
  }
  return html.replace(/<\/head>/i, `    ${tag}\n  </head>`);
}

/**
 * Hydrates base index.html with route-specific title, description, canonical, robots, and SSR #root HTML.
 */
export function hydrateRouteSeoHtml(baseHtml = '', routeOptions = {}) {
  const descriptor = resolveRouteSeoDescriptor(routeOptions);
  if (!baseHtml) {
    return { html: '', status: descriptor.status, descriptor };
  }

  const escTitle = escapeHtmlText(descriptor.title);
  const escTitleAttr = escapeHtmlAttr(descriptor.title);
  const escDesc = escapeHtmlAttr(descriptor.description);
  const escUrl = escapeHtmlAttr(descriptor.canonicalUrl);

  let html = String(baseHtml)
    .replace(/<title>[\s\S]*?<\/title>/i, () => `<title>${escTitle}</title>`)
    .replace(/<link\s+rel="canonical"\s+href="[^"]*"\s*\/?>/i, () => `<link rel="canonical" href="${escUrl}" />`)
    .replace(/<meta\s+name="description"\s+content="[^"]*"\s*\/?>/i, () => `<meta name="description" content="${escDesc}" />`)
    .replace(/<meta\s+property="og:url"\s+content="[^"]*"\s*\/?>/i, () => `<meta property="og:url" content="${escUrl}" />`)
    .replace(/<meta\s+property="og:title"\s+content="[^"]*"\s*\/?>/i, () => `<meta property="og:title" content="${escTitleAttr}" />`)
    .replace(/<meta\s+property="og:description"\s+content="[^"]*"\s*\/?>/i, () => `<meta property="og:description" content="${escDesc}" />`)
    .replace(/<meta\s+name="twitter:title"\s+content="[^"]*"\s*\/?>/i, () => `<meta name="twitter:title" content="${escTitleAttr}" />`)
    .replace(/<meta\s+name="twitter:description"\s+content="[^"]*"\s*\/?>/i, () => `<meta name="twitter:description" content="${escDesc}" />`);

  html = upsertRobotsMeta(html, descriptor.robotsContent);
  return { html, status: descriptor.status, descriptor };
}

/**
 * Sets robots directives onto an OpenGraph-hydrated property HTML string without injecting flashing #root HTML.
 */
export function hydratePropertyPageSsrHtml(baseHtml = '', sharePayload = null, propertyObj = null) {
  if (!baseHtml || !sharePayload) return baseHtml;

  const isExcludedDemo = isDemoPropertyExcludedFromSeo(propertyObj);
  const robotsValue = isExcludedDemo
    ? 'noindex, nofollow'
    : 'index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1';

  return upsertRobotsMeta(String(baseHtml), robotsValue);
}
