import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GEOGRAPHIC_HUBS, REGIONAL_STATES, getGeoSeoMetadata } from './geoMapping.js';
import { hydratePropertyPageSsrHtml, hydrateRouteSeoHtml, isDemoPropertyExcludedFromSeo } from '../utils/seoRouteHtml.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..', '..');

describe('EaseLand GEO, SEO & Psychological Copywriting Compliance Suite', () => {
  it('1. public/sitemap.xml exists, is valid XML, and contains all core routes and regional hubs', () => {
    const sitemapPath = path.join(rootDir, 'public', 'sitemap.xml');
    assert.ok(fs.existsSync(sitemapPath), 'sitemap.xml must exist in public directory');

    const content = fs.readFileSync(sitemapPath, 'utf8');
    assert.ok(content.startsWith('<?xml version="1.0" encoding="UTF-8"?>'), 'Must have standard XML header');
    assert.ok(content.includes('<urlset'), 'Must declare urlset element');
    assert.ok(content.includes('https://easeland.in/'), 'Must include canonical root URL');
    assert.ok(content.includes('https://easeland.in/properties'), 'Must include properties page');
    assert.ok(content.includes('https://easeland.in/properties/guntur'), 'Must include Guntur geo hub');
    assert.ok(content.includes('https://easeland.in/properties/amaravati'), 'Must include Amaravati geo hub');
    assert.ok(content.includes('https://easeland.in/properties/hyderabad'), 'Must include Hyderabad geo hub');
    assert.ok(content.includes('https://easeland.in/properties/andhra-pradesh'), 'Must include Andhra Pradesh state hub');
    assert.ok(content.includes('https://easeland.in/properties/telangana'), 'Must include Telangana state hub');
    assert.ok(content.includes('https://easeland.in/properties/open-plot-ventures'), 'Must include open plot ventures');
    assert.ok(content.includes('https://easeland.in/properties/amaravathi-lps'), 'Must include Amaravathi LPS plots');
  });

  it('2. public/robots.txt exists, disallows internal admin/crm/api, and references sitemap.xml', () => {
    const robotsPath = path.join(rootDir, 'public', 'robots.txt');
    assert.ok(fs.existsSync(robotsPath), 'robots.txt must exist in public directory');

    const content = fs.readFileSync(robotsPath, 'utf8');
    assert.ok(content.includes('User-agent: *'), 'Must specify user-agent directive');
    assert.ok(content.includes('Allow: /'), 'Must allow public crawling');
    assert.ok(content.includes('Disallow: /admin'), 'Must protect admin portal');
    assert.ok(content.includes('Disallow: /crm'), 'Must protect CRM clearance house');
    assert.ok(content.includes('Disallow: /api/'), 'Must protect API endpoints');
    assert.ok(content.includes('Sitemap: https://easeland.in/sitemap.xml'), 'Must point to canonical sitemap');
  });

  it('3. public/geo-mapping.json exists, is valid JSON, and defines Guntur, Amaravati, AP, TG & India', () => {
    const geoPath = path.join(rootDir, 'public', 'geo-mapping.json');
    assert.ok(fs.existsSync(geoPath), 'geo-mapping.json must exist in public directory');

    const content = fs.readFileSync(geoPath, 'utf8');
    const parsed = JSON.parse(content);

    assert.strictEqual(parsed.headquarters.locality, 'Guntur');
    assert.strictEqual(parsed.headquarters.state, 'Andhra Pradesh');
    assert.strictEqual(parsed.headquarters.postalCode, '522002');
    assert.strictEqual(parsed.headquarters.coordinates.latitude, 16.3124);
    assert.strictEqual(parsed.headquarters.coordinates.longitude, 80.4285);

    const hubs = parsed.geographicHierarchy.primaryFocusHubs;
    assert.ok(Array.isArray(hubs) && hubs.length >= 5, 'Must contain at least 5 focal hubs');

    const gunturHub = hubs.find(h => h.city === 'Guntur');
    assert.ok(gunturHub, 'Guntur hub must exist');
    assert.ok(gunturHub.microLocalities.includes('Brodipet'), 'Must include Brodipet');
    assert.ok(gunturHub.microLocalities.includes('Lakshmipuram'), 'Must include Lakshmipuram');

    const amaravatiHub = hubs.find(h => h.city === 'Amaravati');
    assert.ok(amaravatiHub, 'Amaravati hub must exist');
    assert.ok(amaravatiHub.topCategories.includes('Amaravathi LPS layout plots'));

    const hyderabadHub = hubs.find(h => h.city === 'Hyderabad');
    assert.ok(hyderabadHub, 'Hyderabad hub must exist');
    assert.strictEqual(hyderabadHub.state, 'Telangana');

    assert.strictEqual(parsed.geographicHierarchy.nationalScope.country, 'India');
  });

  it('4. index.html contains complete Schema.org JSON-LD graph, Geo meta tags, and OpenGraph cards', () => {
    const indexPath = path.join(rootDir, 'index.html');
    const html = fs.readFileSync(indexPath, 'utf8');

    // Geo Meta Tags
    assert.ok(html.includes('meta name="geo.region" content="IN-AP"'), 'Must have IN-AP geo.region');
    assert.ok(html.includes('meta name="geo.placename" content="Guntur, Andhra Pradesh, India"'), 'Must have Guntur placename');
    assert.ok(html.includes('meta name="geo.position" content="16.3124;80.4285"'), 'Must have geo coordinates');
    assert.ok(html.includes('meta name="ICBM" content="16.3124, 80.4285"'), 'Must have ICBM tag');

    // Social Cards
    assert.ok(html.includes('meta property="og:title"'), 'Must have og:title');
    assert.ok(html.includes('meta name="twitter:card"'), 'Must have twitter:card');

    // Schema.org Graph
    assert.ok(html.includes('application/ld+json'), 'Must contain ld+json script');
    assert.ok(html.includes('"@type": ["RealEstateAgent", "LocalBusiness"]'), 'Must declare RealEstateAgent and LocalBusiness');
    assert.ok(html.includes('"addressLocality": "Guntur"'), 'Must have Guntur address');
    assert.ok(html.includes('"postalCode": "522002"'), 'Must have Guntur pincode 522002');
    assert.ok(html.includes('"name": "Amaravati"'), 'Must serve Amaravati in areaServed');
    assert.ok(html.includes('"name": "Hyderabad"'), 'Must serve Hyderabad in areaServed');
  });

  it('5. Forbidden zero-commission/no-brokerage claims are completely absent from public customer surfaces', () => {
    const filesToCheck = [
      path.join(rootDir, 'index.html'),
      path.join(rootDir, 'public', 'manifest.json'),
      path.join(rootDir, 'src', 'components', 'AnimatedPromotionBanner.jsx')
    ];

    const forbiddenPatterns = [
      /zero\s+brokerage/i,
      /zero\s+commission/i,
      /no\s+brokerage/i,
      /no\s+commission/i,
      /0%\s+brokerage/i,
      /0%\s+commission/i,
      /zero\s+brokers/i
    ];

    for (const filePath of filesToCheck) {
      const content = fs.readFileSync(filePath, 'utf8');
      for (const pattern of forbiddenPatterns) {
        assert.ok(
          !pattern.test(content),
          'File ' + path.basename(filePath) + ' must NOT contain forbidden phrase matching ' + pattern
        );
      }
    }
  });

  it('6. geoMapping service returns non-spammy, tailored SEO metadata for cities and categories', () => {
    const gunturMeta = getGeoSeoMetadata('Guntur', null);
    assert.ok(gunturMeta.title.includes('Guntur'));
    assert.ok(gunturMeta.title.includes('Direct Deal Facilitation'));
    assert.ok(gunturMeta.description.includes('Guntur'));
    assert.ok(gunturMeta.description.includes('Certified satellite boundaries'));

    const catMeta = getGeoSeoMetadata(null, 'Open Plot Ventures');
    assert.ok(catMeta.title.includes('Open Plot Ventures'));
    assert.ok(catMeta.title.includes('Guntur, AP, Telangana & India'));

    const defaultMeta = getGeoSeoMetadata(null, null);
    assert.ok(defaultMeta.title.includes('EaseLand'));
    assert.ok(defaultMeta.description.includes('Guntur, Andhra Pradesh, Telangana, and Pan-India'));

    assert.ok(GEOGRAPHIC_HUBS.length >= 5);
    assert.ok(REGIONAL_STATES.length >= 3);
  });

  it('7. AI Overview / GEO optimization: llms.txt, AI crawler rules, disambiguating schema, FAQPage, and dynamic sitemap are active', () => {
    const llmsPath = path.join(rootDir, 'public', 'llms.txt');
    assert.ok(fs.existsSync(llmsPath), 'llms.txt must exist in public directory');
    const llmsContent = fs.readFileSync(llmsPath, 'utf8');
    assert.match(llmsContent, /https:\/\/easeland\.in/);
    assert.match(llmsContent, /Guntur, Andhra Pradesh/);

    const robotsContent = fs.readFileSync(path.join(rootDir, 'public', 'robots.txt'), 'utf8');
    for (const bot of ['Google-Extended', 'OAI-SearchBot', 'GPTBot', 'PerplexityBot', 'ClaudeBot']) {
      assert.ok(robotsContent.includes(bot), `robots.txt must explicitly allow ${bot}`);
    }

    const html = fs.readFileSync(path.join(rootDir, 'index.html'), 'utf8');
    assert.ok(html.includes('"disambiguatingDescription"'), 'index.html must include disambiguatingDescription');
    assert.ok(html.includes('"@type": "FAQPage"'), 'index.html must include FAQPage JSON-LD');
    assert.ok(html.includes('<main>'), 'index.html noscript must include semantic real estate summary');

    const serverSrc = fs.readFileSync(path.join(rootDir, 'server.js'), 'utf8');
    assert.match(serverSrc, /app\.get\('\/llms\.txt'/);
    assert.match(serverSrc, /https:\/\/easeland\.in\/property\//);
  });

  it('8. Soft-404 protection & canonical SEO: index.html keeps clean #root without flash UI, unknown routes return HTTP 404, and city/info routes receive unique canonicals', () => {
    const baseHtml = fs.readFileSync(path.join(rootDir, 'index.html'), 'utf8');
    assert.ok(baseHtml.includes('<div id="root"></div>'), 'index.html must keep empty #root so users never see a pre-React flash');
    assert.ok(baseHtml.includes('meta name="robots" content="index, follow'), 'index.html must include index, follow robots directive');

    const homeHydrated = hydrateRouteSeoHtml(baseHtml, {
      pathname: '/',
      search: ''
    });
    assert.strictEqual(homeHydrated.status, 200);
    assert.ok(homeHydrated.html.includes('<link rel="canonical" href="https://easeland.in/" />'));
    assert.ok(homeHydrated.html.includes('<div id="root"></div>'), 'SSR hydration must preserve clean #root without flash UI');

    const hubsSrc = fs.readFileSync(path.join(rootDir, 'src', 'components', 'RegionalHubsSection.jsx'), 'utf8');
    const catsSrc = fs.readFileSync(path.join(rootDir, 'src', 'components', 'PropertyCategoryCards.jsx'), 'utf8');
    const navSrc = fs.readFileSync(path.join(rootDir, 'src', 'components', 'Navbar.jsx'), 'utf8');
    const appSrc = fs.readFileSync(path.join(rootDir, 'src', 'App.jsx'), 'utf8');
    assert.ok(hubsSrc.includes('href={`/properties/'), 'RegionalHubsSection must use crawlable clean /properties/<city> <a href> links');
    assert.ok(catsSrc.includes('href={`/properties/'), 'PropertyCategoryCards must use crawlable clean /properties/<category> <a href> links');
    assert.ok(!catsSrc.includes('MOBILE HORIZONTAL SWIPE STRIP') && !catsSrc.includes('DESKTOP / TABLET GRID'), 'PropertyCategoryCards must render one responsive list without duplicating category cards in DOM');
    assert.ok(navSrc.includes('href="/buy"') && navSrc.includes('href="/rent"') && navSrc.includes('href="/sell"'), 'Navbar must expose crawlable /buy, /rent, and /sell links');
    assert.ok(appSrc.includes('href="/sell"') && appSrc.includes('href="/properties"') && appSrc.includes('href="/privacy-policy"'), 'App.jsx footer must expose crawlable semantic links');

    const demoIds = ['prop_1796801178420', 'prop_1796800656323', 'prop_1796800095969', 'prop_1796706606263'];
    for (const demoId of demoIds) {
      assert.strictEqual(isDemoPropertyExcludedFromSeo(demoId), true, `${demoId} must be excluded from sitemap and SEO`);
      const demoPageHtml = hydratePropertyPageSsrHtml(
        baseHtml,
        { ogTitle: 'Demo Property', ogDescription: 'Demo desc' },
        { propertyId: demoId, title: 'Demo Property' }
      );
      assert.ok(demoPageHtml.includes('noindex, nofollow'), `${demoId} detail page must output noindex, nofollow`);
    }
    const filteredHomeHtml = hydrateRouteSeoHtml(baseHtml, {
      pathname: '/',
      liveProperties: demoIds.map((id) => ({ propertyId: id, title: 'Demo ' + id }))
    });
    for (const demoId of demoIds) {
      assert.ok(!filteredHomeHtml.html.includes(demoId), `${demoId} must not appear in homepage SSR listings`);
    }

    const gunturHydrated = hydrateRouteSeoHtml(baseHtml, { pathname: '/', search: '?city=Guntur' });
    assert.strictEqual(gunturHydrated.status, 200);
    assert.ok(gunturHydrated.html.includes('<link rel="canonical" href="https://easeland.in/properties/guntur" />'), 'Query param ?city=Guntur must canonicalize to clean /properties/guntur');
    assert.ok(gunturHydrated.html.includes('Guntur'));

    const cleanGunturHydrated = hydrateRouteSeoHtml(baseHtml, { pathname: '/properties/guntur', search: '' });
    assert.strictEqual(cleanGunturHydrated.status, 200);
    assert.ok(cleanGunturHydrated.html.includes('<link rel="canonical" href="https://easeland.in/properties/guntur" />'));

    const unknownCorridorHydrated = hydrateRouteSeoHtml(baseHtml, { pathname: '/properties/nonexistent-city-xyz', search: '' });
    assert.strictEqual(unknownCorridorHydrated.status, 404);

    const buyHydrated = hydrateRouteSeoHtml(baseHtml, { pathname: '/buy', search: '' });
    assert.strictEqual(buyHydrated.status, 200);
    assert.ok(buyHydrated.html.includes('<link rel="canonical" href="https://easeland.in/buy" />'));

    const adminHydrated = hydrateRouteSeoHtml(baseHtml, { pathname: '/admin', search: '' });
    assert.strictEqual(adminHydrated.status, 200);
    assert.ok(adminHydrated.html.includes('noindex, nofollow'));

    const unknownHydrated = hydrateRouteSeoHtml(baseHtml, { pathname: '/nonexistent-random-page', search: '' });
    assert.strictEqual(unknownHydrated.status, 404);
    assert.ok(unknownHydrated.html.includes('noindex, follow'));

    const propHtml = hydratePropertyPageSsrHtml(
      baseHtml,
      { ogTitle: 'Prime Plot | EaseLand', ogDescription: 'Verified plot in Guntur' },
      { propertyId: 'prop-123', title: 'Prime Plot in Guntur', priceDisplay: 'Rs. 1.2 Cr', location: { city: 'Guntur', state: 'Andhra Pradesh' } }
    );
    assert.ok(propHtml.includes('index, follow'), 'Valid live property page must emit index, follow robots meta');
    assert.ok(propHtml.includes('"@type":"RealEstateListing"') && propHtml.includes('"@type":"BreadcrumbList"'), 'Property detail SSR HTML must embed RealEstateListing and BreadcrumbList JSON-LD');
  });

  it('9. Redirects www.easeland.in to apex https://easeland.in (301) and uses clean commercial-property slug in sitemap.xml', () => {
    const serverCode = fs.readFileSync(path.join(rootDir, 'server.js'), 'utf8');
    const sitemapXml = fs.readFileSync(path.join(rootDir, 'public', 'sitemap.xml'), 'utf8');

    assert.ok(
      serverCode.includes("hostWithoutPort === 'www.easeland.in'") &&
      serverCode.includes('res.redirect(301, `https://easeland.in'),
      'server.js must issue a 301 redirect from www.easeland.in to https://easeland.in'
    );
    assert.ok(
      sitemapXml.includes('https://easeland.in/properties/commercial-property') &&
      !sitemapXml.includes('commerical-property') &&
      !sitemapXml.includes('?city=') &&
      !sitemapXml.includes('?category='),
      'public/sitemap.xml must use clean semantic corridor and commercial-property URLs'
    );
  });

  it('10. Removes redundant (easeland.in) braces and legacy Satellite-Verified branding from user-facing SEO tags', () => {
    const indexHtml = fs.readFileSync(path.join(rootDir, 'index.html'), 'utf8');
    const seoRouteHtml = fs.readFileSync(path.join(rootDir, 'src', 'utils', 'seoRouteHtml.js'), 'utf8');
    const detailPage = fs.readFileSync(path.join(rootDir, 'src', 'pages', 'PropertyDetailPage.jsx'), 'utf8');

    assert.ok(!indexHtml.includes('(easeland.in)'), 'index.html must not repeat (easeland.in) in braces');
    assert.ok(!indexHtml.includes('Satellite-Verified'), 'index.html must not contain legacy Satellite-Verified title');
    assert.ok(!seoRouteHtml.includes('(easeland.in)'), 'seoRouteHtml.js must not repeat (easeland.in) in braces');
    assert.ok(!seoRouteHtml.includes('EaseLand India'), 'seoRouteHtml.js titles must consistently end with | EaseLand');
    assert.ok(
      detailPage.includes('document.title = `${res.property.title} | EaseLand`') &&
      !detailPage.includes('EaseLand Direct Marketplace'),
      'PropertyDetailPage must use clean | EaseLand title suffix'
    );
  });
});
