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

export const CLEAN_CITY_SLUGS = {
  guntur: 'Guntur',
  amaravati: 'Amaravati',
  amaravathi: 'Amaravati',
  vijayawada: 'Vijayawada',
  hyderabad: 'Hyderabad',
  visakhapatnam: 'Visakhapatnam'
};

export const CLEAN_STATE_SLUGS = {
  'andhra-pradesh': 'Andhra Pradesh',
  telangana: 'Telangana'
};

export const CLEAN_CATEGORY_SLUGS = {
  'open-plot-ventures': 'Open Plot Ventures',
  'open-plots': 'Open Plot Ventures',
  'open-plot-city': 'Open Plot (City)',
  'amaravathi-lps': 'Amaravathi LPS layout plots',
  'crda-lps-plots': 'Amaravathi LPS layout plots',
  'apartments-flat': 'Apartments/Flat',
  'independent-house-villa': 'Independent House/Villa',
  'commercial-property': 'Commercial Property',
  'commerical-property': 'Commercial Property',
  'agricultural-lands': 'Agricultural Lands',
  'others': 'Others'
};

const CANONICAL_CITY_TO_SLUG = {
  guntur: 'guntur',
  amaravati: 'amaravati',
  amaravathi: 'amaravati',
  vijayawada: 'vijayawada',
  hyderabad: 'hyderabad',
  visakhapatnam: 'visakhapatnam'
};

const CANONICAL_STATE_TO_SLUG = {
  'andhra pradesh': 'andhra-pradesh',
  telangana: 'telangana'
};

const CANONICAL_CATEGORY_TO_SLUG = {
  'open-plot-ventures': 'open-plot-ventures',
  'open plot ventures': 'open-plot-ventures',
  'open-plots': 'open-plot-ventures',
  'open-plot-city': 'open-plot-city',
  'open plot (city)': 'open-plot-city',
  'amaravathi-lps': 'amaravathi-lps',
  'crda-lps-plots': 'amaravathi-lps',
  'amaravathi lps layout plots': 'amaravathi-lps',
  'apartments-flat': 'apartments-flat',
  'apartments/flat': 'apartments-flat',
  'independent-house-villa': 'independent-house-villa',
  'independent house/villa': 'independent-house-villa',
  'commercial-property': 'commercial-property',
  'commerical-property': 'commercial-property',
  'commercial property': 'commercial-property',
  'commerical property': 'commercial-property',
  'agricultural-lands': 'agricultural-lands',
  'agricultural lands': 'agricultural-lands',
  'others': 'others'
};

/**
 * Parses clean semantic corridor URLs such as:
 * - /properties/guntur
 * - /properties/andhra-pradesh
 * - /properties/open-plot-ventures
 * - /properties/guntur/open-plot-ventures
 * Returns null if the path is not a recognized clean corridor route.
 */
export function resolveCorridorPathFilters(pathname = '/') {
  const cleanPath = String(pathname || '/').toLowerCase().replace(/\/+$/, '') || '/';
  if (!cleanPath.startsWith('/properties/')) return null;

  const rest = cleanPath.slice('/properties/'.length);
  const parts = rest.split('/').filter(Boolean);
  if (parts.length === 0 || parts.length > 2) return null;

  if (parts.length === 1) {
    const slug = parts[0];
    if (CLEAN_CITY_SLUGS[slug]) {
      return { city: CLEAN_CITY_SLUGS[slug], citySlug: CANONICAL_CITY_TO_SLUG[slug] || slug };
    }
    if (CLEAN_STATE_SLUGS[slug]) {
      return { state: CLEAN_STATE_SLUGS[slug], stateSlug: slug };
    }
    if (CLEAN_CATEGORY_SLUGS[slug]) {
      const catVal = CLEAN_CATEGORY_SLUGS[slug];
      return {
        category: catVal,
        categorySlug: CANONICAL_CATEGORY_TO_SLUG[slug] || slug
      };
    }
    return null;
  }

  const [cityPart, catPart] = parts;
  if (CLEAN_CITY_SLUGS[cityPart] && CLEAN_CATEGORY_SLUGS[catPart]) {
    return {
      city: CLEAN_CITY_SLUGS[cityPart],
      citySlug: CANONICAL_CITY_TO_SLUG[cityPart] || cityPart,
      category: CLEAN_CATEGORY_SLUGS[catPart],
      categorySlug: CANONICAL_CATEGORY_TO_SLUG[catPart] || catPart
    };
  }
  return null;
}

/**
 * Resolves the clean semantic parent URL path (/properties, /properties/<city>, /properties/<category>, or /properties/<city>/<category>)
 * so parameterized filter/sort URLs always canonicalize to clean hierarchical URLs.
 */
export function resolveCleanPropertiesCanonicalPath({ city = '', state = '', category = '' } = {}) {
  const citySlug = CANONICAL_CITY_TO_SLUG[String(city || '').trim().toLowerCase()] || '';
  const stateSlug = CANONICAL_STATE_TO_SLUG[String(state || '').trim().toLowerCase()] || '';
  const catSlug = CANONICAL_CATEGORY_TO_SLUG[String(category || '').trim().toLowerCase()] || '';

  if (citySlug && catSlug) return `/properties/${citySlug}/${catSlug}`;
  if (citySlug) return `/properties/${citySlug}`;
  if (stateSlug) return `/properties/${stateSlug}`;
  if (catSlug) return `/properties/${catSlug}`;
  return '/properties';
}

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

  const corridorMatch = resolveCorridorPathFilters(cleanPath);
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
      title: 'Account Workspace | EaseLand',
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
      title: 'EaseLand | Verified Plots, Homes & Land',
      description: 'Discover verified plots, homes, villas, and farmlands across India on EaseLand. Explore exact satellite map boundaries and connect directly with owners.',
      h1: 'Find, Explore & Verify Properties Directly from Owners',
      lead: 'Inspect surveyed satellite plot polygons, audited title status, and real owner-listed plots, villas, flats, and farmlands across Guntur, Amaravati, Vijayawada, Hyderabad, and India.',
      isError404: false
    };
  }

  // Marketplace Search / Clean Semantic Corridor & Category Pages
  if (
    cleanPath === '/properties' ||
    Boolean(corridorMatch) ||
    cleanPath === '/map' ||
    ((cleanPath === '/' || cleanPath === '/index.html') && (hasFilterQuery || pageParam === 'properties' || pageParam === 'map'))
  ) {
    const city = String(corridorMatch?.city || params.get('city') || '').trim();
    const state = String(corridorMatch?.state || params.get('state') || '').trim();
    const rawCategory = corridorMatch?.categorySlug || corridorMatch?.category || params.get('category') || '';
    const category = formatCategoryTitle(rawCategory);
    const searchQ = String(params.get('search') || params.get('q') || '').trim();
    const purpose = String(params.get('purpose') || '').trim().toUpperCase();

    const scopeParts = [];
    if (purpose === 'RENT') scopeParts.push('Rent');
    else if (purpose === 'SALE') scopeParts.push('Buy');
    if (category) scopeParts.push(category);
    const areaText = city || state || searchQ || 'India';
    const headlinePrefix = scopeParts.length > 0 ? scopeParts.join(' ') : 'Verified Properties';
    const title = `${headlinePrefix} in ${areaText} | EaseLand`;
    const description = `Browse ${headlinePrefix.toLowerCase()} in ${areaText} with interactive satellite maps, clear pricing, and verified property details directly on EaseLand.`;
    const canonicalPath = resolveCleanPropertiesCanonicalPath({ city, state, category: rawCategory });

    return {
      status: 200,
      indexable: true,
      robotsContent: 'index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1',
      canonicalUrl: `${cleanOrigin}${canonicalPath}`,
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
      title: 'Buy Verified Properties | EaseLand',
      description: 'Explore verified open plots, CRDA Amaravathi LPS layouts, villas, flats, and farmlands for sale in India with live satellite boundary maps on EaseLand.',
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
      title: 'Rent Verified Properties | EaseLand',
      description: 'Find verified rental homes, apartments, commercial spaces, and land leases across India. View exact map locations and connect directly with owners on EaseLand.',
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
      title: 'Sell Your Property | EaseLand',
      description: 'List your plot, home, villa, or farmland on EaseLand. Map your exact property boundary, complete quick verification, and reach serious buyers directly.',
      h1: 'Sell Your Property Faster with Verified Documentation',
      lead: 'Submit ownership papers for verification, map exact plot boundaries, and reach serious buyers directly on EaseLand.',
      isError404: false
    };
  }

  if (cleanPath === '/privacy-policy' || cleanPath === '/privacy') {
    return {
      status: 200,
      indexable: true,
      robotsContent: 'index, follow',
      canonicalUrl: `${cleanOrigin}/privacy-policy`,
      title: 'Privacy Policy | EaseLand',
      description: 'Learn how EaseLand protects your personal information, property documents, and account security across our real estate platform.',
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
      title: 'Verified Property Details | EaseLand',
      description: 'View photos, pricing, exact satellite map boundaries, and verified property specifications for this listing on EaseLand.',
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
    title: 'Page Not Found (404) | EaseLand',
    description: 'The page you are looking for could not be found. Browse verified plots, homes, and properties across India on EaseLand.',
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

function buildPropertyListingJsonLd(propertyObj = null, sharePayload = null) {
  if (!propertyObj) return '';
  const cleanOrigin = DEFAULT_ORIGIN;
  const fallbackId = String(propertyObj.propertyId || propertyObj.id || propertyObj.referenceId || '').trim();
  const listingUrl = sharePayload?.url || (fallbackId ? `${cleanOrigin}/property/${encodeURIComponent(fallbackId)}` : '');
  if (!listingUrl) return '';
  const propType = String(propertyObj.propertyType || '').toUpperCase();
  const entityType = propType === 'HOUSE'
    ? 'SingleFamilyResidence'
    : (propType === 'APARTMENT' ? 'Apartment' : 'Place');

  const city = String(propertyObj.location?.city || propertyObj.city || '').trim();
  const state = String(propertyObj.location?.state || propertyObj.state || '').trim();
  const numericPrice = Number(propertyObj.price) || Number(propertyObj.pricing?.totalPrice) || 0;

  const breadcrumbs = [
    { '@type': 'ListItem', position: 1, name: 'Home', item: `${cleanOrigin}/` },
    { '@type': 'ListItem', position: 2, name: 'Properties', item: `${cleanOrigin}/properties` }
  ];
  const citySlug = CANONICAL_CITY_TO_SLUG[city.toLowerCase()];
  if (city && citySlug) {
    breadcrumbs.push({ '@type': 'ListItem', position: 3, name: city, item: `${cleanOrigin}/properties/${citySlug}` });
  }
  breadcrumbs.push({
    '@type': 'ListItem',
    position: breadcrumbs.length + 1,
    name: sharePayload?.title || propertyObj.title || 'Verified Property',
    item: listingUrl
  });

  const listingNode = {
    '@type': 'RealEstateListing',
    name: sharePayload?.title || propertyObj.title || 'Verified Property',
    description: sharePayload?.ogDescription || '',
    url: listingUrl,
    image: sharePayload?.ogImage || `${cleanOrigin}/easeland_logo.png`,
    mainEntity: {
      '@type': entityType,
      address: {
        '@type': 'PostalAddress',
        ...(city ? { addressLocality: city } : {}),
        ...(state ? { addressRegion: state } : {}),
        addressCountry: 'IN'
      }
    }
  };
  if (numericPrice > 0) {
    listingNode.offers = {
      '@type': 'Offer',
      priceCurrency: 'INR',
      price: numericPrice,
      availability: 'https://schema.org/InStock',
      url: listingUrl
    };
  }

  const graph = {
    '@context': 'https://schema.org',
    '@graph': [
      listingNode,
      {
        '@type': 'BreadcrumbList',
        itemListElement: breadcrumbs
      }
    ]
  };
  return JSON.stringify(graph).replace(/</g, '\\u003c');
}

/**
 * Sets robots directives and RealEstateListing / BreadcrumbList JSON-LD onto an OpenGraph-hydrated property HTML string.
 */
export function hydratePropertyPageSsrHtml(baseHtml = '', sharePayload = null, propertyObj = null) {
  if (!baseHtml || !sharePayload) return baseHtml;

  const isExcludedDemo = isDemoPropertyExcludedFromSeo(propertyObj);
  const robotsValue = isExcludedDemo
    ? 'noindex, nofollow'
    : 'index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1';

  let outHtml = upsertRobotsMeta(String(baseHtml), robotsValue);
  if (!isExcludedDemo && propertyObj) {
    const jsonLd = buildPropertyListingJsonLd(propertyObj, sharePayload);
    if (jsonLd) {
      const scriptTag = `<script type="application/ld+json" id="easeland-property-jsonld">${jsonLd}</script>`;
      if (outHtml.includes('id="easeland-property-jsonld"')) {
        outHtml = outHtml.replace(/<script[^>]*id="easeland-property-jsonld"[^>]*>[\s\S]*?<\/script>/i, () => scriptTag);
      } else {
        outHtml = outHtml.replace(/<\/head>/i, `    ${scriptTag}\n  </head>`);
      }
    }
  }
  return outHtml;
}
