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

function buildLivePropertiesSsrHtml(liveProperties = []) {
  if (!Array.isArray(liveProperties) || liveProperties.length === 0) return '';
  const items = liveProperties
    .filter((prop) => !isDemoPropertyExcludedFromSeo(prop))
    .slice(0, 8)
    .map((prop) => {
    const id = String(prop.propertyId || prop.id || prop.referenceId || '').trim();
    if (!id) return '';
    const href = `/property/${encodeURIComponent(id)}`;
    const title = escapeHtmlText(prop.title || 'Verified Real Estate Listing');
    const loc = prop.location || {};
    const locText = escapeHtmlText([loc.locality, loc.city || loc.district, loc.state].filter(Boolean).join(', ') || 'India');
    const price = escapeHtmlText(prop.priceDisplay || (prop.price ? `Rs. ${Number(prop.price).toLocaleString('en-IN')}` : 'Price on Request'));
    const area = escapeHtmlText(prop.areaDisplay || (prop.area ? `${prop.area} ${prop.areaUnit || 'sq ft'}` : ''));

    return (
      '<li style="background:#ffffff;border:1px solid #e2e8f0;border-radius:12px;padding:14px;">' +
        `<a href="${escapeHtmlAttr(href)}" style="font-size:15px;font-weight:800;color:#0b2545;text-decoration:none;display:block;margin-bottom:4px;">${title}</a>` +
        `<p style="font-size:12px;color:#475569;margin:0 0 6px 0;">${locText}</p>` +
        `<p style="font-size:13px;font-weight:800;color:#047857;margin:0;">${price}${area ? ` &middot; ${area}` : ''}</p>` +
      '</li>'
    );
  }).filter(Boolean);

  if (items.length === 0) return '';

  return (
    '<section style="margin-bottom:24px;">' +
      '<h2 style="font-size:20px;font-weight:800;margin:0 0 12px 0;">Live Platform-Verified Properties</h2>' +
      '<ul style="display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:12px;list-style:none;padding:0;margin:0;">' +
        items.join('') +
      '</ul>' +
    '</section>'
  );
}

/**
 * Generates clean, visible semantic HTML inside <div id="root">...</div> so browsers and
 * search crawlers receive real content, property links, and regional anchors before React mounts.
 */
export function buildSsrRootFallbackHtml(descriptor, propertySummary = null, liveProperties = []) {
  const h1 = escapeHtmlText(propertySummary?.title || descriptor.h1 || 'EaseLand — Verified Property Discovery');
  const lead = escapeHtmlText(propertySummary?.lead || descriptor.lead || '');
  const badgeText = propertySummary
    ? escapeHtmlText(propertySummary.metaLine || 'Platform Verified Listing')
    : 'India Real Estate Geospatial Intelligence — EaseLand (easeland.in)';
  const listingsSection = propertySummary ? '' : buildLivePropertiesSsrHtml(liveProperties);

  return (
    '<div style="font-family:\'Plus Jakarta Sans\',system-ui,-apple-system,sans-serif;background:#f8fafc;color:#0f172a;min-height:100vh;">' +
      '<header style="background:#ffffff;border-bottom:1px solid #e2e8f0;padding:14px 20px;">' +
        '<div style="max-width:1200px;margin:0 auto;display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap;">' +
          '<a href="/" style="font-size:22px;font-weight:900;color:#0f172a;text-decoration:none;">Ease<span style="color:#f59e0b;">Land</span></a>' +
          '<nav aria-label="Primary Navigation" style="display:flex;gap:16px;font-size:13px;font-weight:700;">' +
            '<a href="/properties" style="color:#0b2545;text-decoration:none;">Properties</a>' +
            '<a href="/buy" style="color:#0b2545;text-decoration:none;">Buy</a>' +
            '<a href="/rent" style="color:#0b2545;text-decoration:none;">Rent</a>' +
            '<a href="/sell" style="color:#0b2545;text-decoration:none;">Sell</a>' +
          '</nav>' +
        '</div>' +
      '</header>' +
      '<section style="background:#0b2545;color:#ffffff;padding:40px 20px;">' +
        '<div style="max-width:1000px;margin:0 auto;">' +
          '<p style="font-size:12px;font-weight:800;letter-spacing:0.06em;text-transform:uppercase;color:#fbbf24;margin:0 0 10px 0;">' + badgeText + '</p>' +
          '<h1 style="font-size:32px;line-height:1.2;font-weight:800;margin:0 0 12px 0;">' + h1 + '</h1>' +
          '<p style="font-size:15px;line-height:1.6;color:#e2e8f0;max-width:760px;margin:0 0 20px 0;">' + lead + '</p>' +
          '<div style="display:flex;gap:12px;flex-wrap:wrap;">' +
            '<a href="/properties" style="background:#eab308;color:#0b2545;padding:10px 18px;border-radius:10px;font-size:13px;font-weight:800;text-decoration:none;">Explore All Properties</a>' +
            '<a href="/?city=Guntur" style="background:rgba(255,255,255,0.12);color:#ffffff;padding:10px 16px;border-radius:10px;font-size:13px;font-weight:700;text-decoration:none;">Guntur Properties</a>' +
            '<a href="/?city=Amaravati" style="background:rgba(255,255,255,0.12);color:#ffffff;padding:10px 16px;border-radius:10px;font-size:13px;font-weight:700;text-decoration:none;">Amaravati LPS</a>' +
            '<a href="/?city=Hyderabad" style="background:rgba(255,255,255,0.12);color:#ffffff;padding:10px 16px;border-radius:10px;font-size:13px;font-weight:700;text-decoration:none;">Hyderabad</a>' +
          '</div>' +
        '</div>' +
      '</section>' +
      '<main style="max-width:1000px;margin:0 auto;padding:28px 20px;">' +
        listingsSection +
        '<h2 style="font-size:20px;font-weight:800;margin:0 0 10px 0;">Verified Indian Real Estate Categories &amp; Regional Corridors</h2>' +
        '<p style="font-size:14px;line-height:1.6;color:#475569;margin:0 0 16px 0;">EaseLand (easeland.in) connects property buyers and owners across Guntur, Amaravati (CRDA LPS layouts), Vijayawada, Visakhapatnam, Hyderabad, and Pan-India corridors with audited land documentation and interactive satellite polygons.</p>' +
        '<ul style="display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:10px;list-style:none;padding:0;margin:0 0 24px 0;font-size:13px;font-weight:700;">' +
          '<li><a href="/?category=open-plot-ventures" style="color:#0b2545;">Open Plot Ventures (DTCP &amp; RERA)</a></li>' +
          '<li><a href="/?category=amaravathi-lps" style="color:#0b2545;">CRDA Amaravathi LPS Plots</a></li>' +
          '<li><a href="/?category=open-plot-city" style="color:#0b2545;">In-City Residential Plots</a></li>' +
          '<li><a href="/?category=apartments-flat" style="color:#0b2545;">Apartments &amp; Luxury Flats</a></li>' +
          '<li><a href="/?category=independent-house-villa" style="color:#0b2545;">Independent Houses &amp; Villas</a></li>' +
          '<li><a href="/?category=commerical-property" style="color:#0b2545;">Commercial Plots &amp; Offices</a></li>' +
          '<li><a href="/?category=agricultural-lands" style="color:#0b2545;">Agricultural Lands &amp; Farmlands</a></li>' +
        '</ul>' +
      '</main>' +
      '<footer style="background:#0b2545;color:#cbd5e1;padding:20px;font-size:12px;">' +
        '<div style="max-width:1000px;margin:0 auto;display:flex;justify-content:space-between;flex-wrap:wrap;gap:12px;">' +
          '<span>EaseLand Platform India Private Limited — Guntur, Andhra Pradesh</span>' +
          '<span><a href="/privacy-policy" style="color:#fbbf24;">Privacy Policy</a> &middot; <a href="/sitemap.xml" style="color:#fbbf24;">Sitemap</a></span>' +
        '</div>' +
      '</footer>' +
    '</div>'
  );
}

/**
 * Replaces the #root container content in an HTML string safely (handles pre-populated #root or empty #root).
 */
export function replaceSsrRootContent(html = '', innerRootHtml = '') {
  const str = String(html || '');
  const rootOpen = '<div id="root">';
  const startIdx = str.indexOf(rootOpen);
  if (startIdx === -1) return str;

  const afterScript = str.indexOf('<script type="module"', startIdx);
  const bodyClose = str.indexOf('</body>', startIdx);
  const searchEnd = afterScript !== -1 ? afterScript : bodyClose;
  if (searchEnd === -1) return str;

  const closeDivIdx = str.lastIndexOf('</div>', searchEnd);
  if (closeDivIdx === -1 || closeDivIdx < startIdx) return str;

  return str.slice(0, startIdx + rootOpen.length) + innerRootHtml + str.slice(closeDivIdx);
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
  html = replaceSsrRootContent(html, buildSsrRootFallbackHtml(descriptor, null, routeOptions.liveProperties || []));

  return { html, status: descriptor.status, descriptor };
}

/**
 * Injects verified property SSR #root content and robots directives onto an OpenGraph-hydrated property HTML string.
 */
export function hydratePropertyPageSsrHtml(baseHtml = '', sharePayload = null, propertyObj = null) {
  if (!baseHtml || !sharePayload) return baseHtml;
  const descriptor = resolveRouteSeoDescriptor({
    pathname: `/property/${encodeURIComponent(propertyObj?.propertyId || propertyObj?.id || '')}`,
    origin: DEFAULT_ORIGIN
  });

  const loc = propertyObj?.location || {};
  const locText = [loc.locality, loc.city || loc.district, loc.state].filter(Boolean).join(', ');
  const priceText = propertyObj?.priceDisplay || (propertyObj?.price ? `Rs. ${Number(propertyObj.price).toLocaleString('en-IN')}` : '');
  const areaText = propertyObj?.areaDisplay || (propertyObj?.area ? `${propertyObj.area} ${propertyObj.areaUnit || 'sq ft'}` : '');
  const metaParts = [priceText, areaText, locText].filter(Boolean);

  const rootHtml = buildSsrRootFallbackHtml(descriptor, {
    title: propertyObj?.title || sharePayload.ogTitle,
    lead: sharePayload.ogDescription,
    metaLine: metaParts.length > 0 ? metaParts.join(' • ') : 'Platform Verified Property Listing'
  });

  const isExcludedDemo = isDemoPropertyExcludedFromSeo(propertyObj);
  const robotsValue = isExcludedDemo
    ? 'noindex, nofollow'
    : 'index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1';

  let html = upsertRobotsMeta(String(baseHtml), robotsValue);
  html = replaceSsrRootContent(html, rootHtml);
  return html;
}
