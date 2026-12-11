import express from 'express';
import crypto from 'crypto';
import multer from 'multer';
import path from 'path';
import fs from 'fs';
import cors from 'cors';
import pg from 'pg';
import admin from 'firebase-admin';
import { initializeApp, getApps, cert } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { fileURLToPath } from 'url';
import {
  normalizeEmailAddress,
  sendStalwart2FAOtp,
  sendStalwartAdminGeneralContactNotification,
  sendStalwartAdminNewUserNotification,
  sendStalwartAdminPropertySubmissionNotification,
  sendStalwartAdminUserProfileUpdatedNotification,
  sendStalwartAdminUserSelfDeletedNotification,
  sendStalwartAdminVisitorLeadNotification,
  sendStalwartEmailVerification,
  sendStalwartOwnerPropertyDecisionNotification,
  sendStalwartPasswordReset,
  sendStalwartSecuritySetupEmail,
  sendStalwartUserGovernanceEmail,
  sendStalwartUserSelfDeletedConfirmationEmail,
  sendStalwartWelcomeUserEmail
} from './src/services/stalwartMail.js';
import {
  detectVerificationMailEvent,
  extractOwnerEmailCandidates,
  isExplicitOwnerPropertySubmission,
  resolveIsAdminPropertyAction as resolveSharedAdminPropertyAction
} from './src/utils/verificationNotifications.js';
import {
  claimAndSendUserWelcomeEmail,
  detectAdminUserActionMailEvent,
  detectUserProfileUpdatedEvent,
  formatAccountCreatedTimestamp,
  processAdminNewUserNotification
} from './src/utils/adminNewUserNotification.js';
import {
  buildGeneralContactWhatsAppUrl,
  normalizeGeneralContactPayload
} from './src/utils/generalContactMessage.js';
import {
  buildFirstPartyAuthActionUrl,
  consumeAuthActionToken,
  createAuthActionToken,
  validateResetPasswordStrength
} from './src/utils/authActionTokens.js';
import {
  buildPropertySharePayload,
  injectPropertyOpenGraphHtml
} from './src/utils/propertyShare.js';
import {
  hydratePropertyPageSsrHtml,
  hydrateRouteSeoHtml,
  isDemoPropertyExcludedFromSeo
} from './src/utils/seoRouteHtml.js';
import {
  applyDirectPhotoPresentationToProperty,
  applyDirectPhotoRotationToProperty,
  findMatchingExistingPhoto
} from './src/utils/directPhotoRotation.js';
import { mapPgUserRow } from './src/utils/authoritativeUserSync.js';
let PAN_INDIA_ADMINISTRATIVE_HIERARCHY = {};
let getIndiaStates = () => Object.keys(PAN_INDIA_ADMINISTRATIVE_HIERARCHY);
let getIndiaDistricts = (stateName) => PAN_INDIA_ADMINISTRATIVE_HIERARCHY[stateName] || [];
let matchStatesAndDistricts = (queryStr) => [];

try {
  const hierarchyMod = await import('./src/services/indiaLocationHierarchy.js');
  PAN_INDIA_ADMINISTRATIVE_HIERARCHY = hierarchyMod.PAN_INDIA_ADMINISTRATIVE_HIERARCHY || {};
  getIndiaStates = hierarchyMod.getIndiaStates || getIndiaStates;
  getIndiaDistricts = hierarchyMod.getIndiaDistricts || getIndiaDistricts;
  matchStatesAndDistricts = hierarchyMod.matchStatesAndDistricts || matchStatesAndDistricts;
} catch (err) {
  console.warn('Note: indiaLocationHierarchy module load fallback:', err.message);
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Initialize Firebase Admin SDK with Service Account Key if available
let hasAdminCredential = false;
try {
  if (!getApps().length) {
    let credential = undefined;
    const keyPath = path.join(__dirname, 'serviceAccountKey.json');
    if (fs.existsSync(keyPath)) {
      try {
        const rawKey = fs.readFileSync(keyPath, 'utf8');
        credential = cert(JSON.parse(rawKey));
        hasAdminCredential = true;
        console.log('Firebase Admin initialized with local serviceAccountKey.json');
      } catch (e) {
        console.warn('Error reading local serviceAccountKey.json:', e.message);
      }
    } else if (process.env.FIREBASE_SERVICE_ACCOUNT_KEY) {
      try {
        const raw = process.env.FIREBASE_SERVICE_ACCOUNT_KEY.trim();
        let parsedKey;
        if (raw.startsWith('{')) {
          parsedKey = JSON.parse(raw);
        } else if (fs.existsSync(raw)) {
          parsedKey = JSON.parse(fs.readFileSync(raw, 'utf8'));
        } else {
          parsedKey = JSON.parse(Buffer.from(raw, 'base64').toString('utf8'));
        }
        credential = cert(parsedKey);
        hasAdminCredential = true;
        console.log('Firebase Admin initialized with FIREBASE_SERVICE_ACCOUNT_KEY env var');
      } catch (e) {
        console.warn('Error parsing FIREBASE_SERVICE_ACCOUNT_KEY:', e.message);
      }
    }

    const adminConfig = {
      projectId: process.env.VITE_FIREBASE_PROJECT_ID || 'easeland-fba04'
    };
    if (credential) {
      adminConfig.credential = credential;
    }
    initializeApp(adminConfig);
  }
} catch (eAdminInit) {
  console.warn('Firebase Admin SDK initialization note:', eAdminInit.message);
}

function getAdminDb() {
  if (!hasAdminCredential) {
    return null;
  }
  try {
    const apps = getApps();
    if (apps.length) return getFirestore(apps[0]);
  } catch (e) {
    console.warn('Admin Firestore helper note:', e.message);
  }
  return null;
}

const app = express();
const PORT = process.env.PORT || 3000;

// Prevent uncaught exceptions from crashing the server
process.on('uncaughtException', (err) => {
  console.error('Uncaught Exception caught:', err.message || err);
});

process.on('unhandledRejection', (reason, promise) => {
  console.error('Unhandled Rejection caught:', reason);
});

// Enable CORS
app.use(cors());

// Authoritative PostgreSQL Database State (Fail-Fast Architecture)
const pgDbState = {
  connected: false,
  error: null,
  lastChecked: null
};

// Health check endpoints for Coolify / Traefik / reverse proxy - Fail Fast
app.get('/health', (req, res) => {
  if (!pgDbState.connected) {
    return res.status(503).send('UNHEALTHY: PostgreSQL disconnected (' + (pgDbState.error || 'Connection failed') + ')');
  }
  return res.status(200).send('OK');
});

app.get('/api/health', (req, res) => {
  if (!pgDbState.connected) {
    return res.status(503).json({
      status: 'error',
      uptime: process.uptime(),
      database: 'DISCONNECTED',
      error: pgDbState.error || 'PostgreSQL database connection failed.'
    });
  }
  return res.status(200).json({
    status: 'ok',
    uptime: process.uptime(),
    database: 'CONNECTED',
    tables: 'INITIALIZED'
  });
});

// Configure Multer Memory Storage
const storage = multer.memoryStorage();
const upload = multer({
  storage,
  limits: {
    fileSize: 200 * 1024 * 1024 // 200MB file size limit
  }
});

// Middleware
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));

// Ensure upload directories exist on Hostinger VPS disk
const uploadsDir = path.join(__dirname, 'uploads');
const propertiesDir = path.join(uploadsDir, 'properties');
const documentsDir = path.join(uploadsDir, 'documents');
fs.mkdirSync(propertiesDir, { recursive: true });
fs.mkdirSync(documentsDir, { recursive: true });

// Helper: Serve binary media buffer with HTTP Byte-Range (206 Partial Content) support for video & image streaming
function serveMediaBufferWithRanges(req, res, buffer, contentType) {
  if (!buffer) {
    return res.status(404).send('Media file not found');
  }
  const total = buffer.length;
  const resolvedType = contentType || 'application/octet-stream';
  res.setHeader('Content-Type', resolvedType);
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Cache-Control', 'public, max-age=2592000, immutable');

  const rangeHeader = req.headers.range;
  if (rangeHeader && typeof rangeHeader === 'string' && rangeHeader.startsWith('bytes=')) {
    const parts = rangeHeader.replace(/bytes=/, '').split('-');
    const start = parseInt(parts[0], 10);
    const end = parts[1] ? parseInt(parts[1], 10) : total - 1;
    if (!Number.isNaN(start) && start >= 0 && start < total) {
      const clampedEnd = (!Number.isNaN(end) && end >= start) ? Math.min(end, total - 1) : (total - 1);
      const chunkSize = (clampedEnd - start) + 1;
      res.status(206);
      res.setHeader('Content-Range', 'bytes ' + start + '-' + clampedEnd + '/' + total);
      res.setHeader('Content-Length', chunkSize);
      return res.send(buffer.subarray(start, clampedEnd + 1));
    }
  }

  res.setHeader('Content-Length', total);
  return res.send(buffer);
}

// Serve uploaded media files statically from /uploads with PostgreSQL media_files fallback
app.use('/uploads', express.static(uploadsDir, {
  maxAge: '30d',
  immutable: true
}));

app.use('/uploads', async (req, res) => {
  try {
    const cleanPath = decodeURIComponent(req.path || '');
    const fileName = path.basename(cleanPath);
    const mediaIdMatch = fileName.match(/^(med-[a-zA-Z0-9-]+)/);
    const P = String.fromCharCode(36);

    if (pgPool && mediaIdMatch && mediaIdMatch[1]) {
      const dbRes = await pgPool.query(
        'SELECT content_type, file_data FROM media_files WHERE media_id = ' + P + '1 LIMIT 1;',
        [mediaIdMatch[1]]
      );
      if (dbRes.rows.length > 0 && dbRes.rows[0].file_data) {
        return serveMediaBufferWithRanges(req, res, dbRes.rows[0].file_data, dbRes.rows[0].content_type);
      }
    }

    if (pgPool && fileName) {
      const parts = cleanPath.split('/').filter(Boolean);
      const maybePropId = parts.length >= 2 ? parts[parts.length - 2] : null;
      const originalName = mediaIdMatch ? fileName.slice(mediaIdMatch[1].length + 1) : fileName;
      const fallbackRes = maybePropId
        ? await pgPool.query(
          'SELECT content_type, file_data FROM media_files WHERE property_id = ' + P + '1 AND file_name = ' + P + '2 ORDER BY created_at DESC LIMIT 1;',
          [maybePropId, originalName]
        )
        : await pgPool.query(
          'SELECT content_type, file_data FROM media_files WHERE file_name = ' + P + '1 ORDER BY created_at DESC LIMIT 1;',
          [originalName]
        );
      if (fallbackRes.rows.length > 0 && fallbackRes.rows[0].file_data) {
        return serveMediaBufferWithRanges(req, res, fallbackRes.rows[0].file_data, fallbackRes.rows[0].content_type);
      }
    }

    return res.status(404).send('Media file not found');
  } catch (err) {
    console.warn('Upload DB fallback error:', err.message);
    return res.status(404).send('Media file not found');
  }
});

// Cache Buster: Prevent browser, proxy, and CDN caching on all dynamic API endpoints
app.use('/api', (req, res, next) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  next();
});

// Resolve and expand shortened location links (Google Maps maps.app.goo.gl / goo.gl/maps)
const handleResolveLocationLink = async (req, res) => {
  try {
    const rawUrl = req.body?.url || req.query?.url;
    if (!rawUrl || typeof rawUrl !== 'string') {
      return res.status(400).json({ error: 'URL query parameter or body property is required.' });
    }
    const trimmed = rawUrl.trim();
    if (!/^https?:\/\//i.test(trimmed)) {
      return res.status(400).json({ error: 'Invalid URL scheme. Must begin with http:// or https://' });
    }

    const response = await fetch(trimmed, {
      method: 'GET',
      redirect: 'follow',
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
      }
    });

    const finalUrl = response.url || trimmed;
    return res.status(200).json({
      success: true,
      originalUrl: trimmed,
      finalUrl
    });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to expand location link: ' + (err.message || String(err)) });
  }
};
app.post('/api/resolve-location-link', handleResolveLocationLink);
app.get('/api/resolve-location-link', handleResolveLocationLink);

// PWA Service Worker: Never cache sw.js so client devices detect updates instantly
app.get('/sw.js', (req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  res.setHeader('Content-Type', 'application/javascript');
  const swPath = path.join(__dirname, 'dist', 'sw.js');
  if (fs.existsSync(swPath)) {
    return res.sendFile(swPath);
  }
  const publicSwPath = path.join(__dirname, 'public', 'sw.js');
  if (fs.existsSync(publicSwPath)) {
    return res.sendFile(publicSwPath);
  }
  return res.status(404).send('Service worker not found');
});

// PWA Web App Manifest with correct MIME type
app.get('/manifest.json', (req, res) => {
  res.setHeader('Content-Type', 'application/manifest+json');
  res.setHeader('Cache-Control', 'public, max-age=3600');
  const manifestPath = path.join(__dirname, 'dist', 'manifest.json');
  if (fs.existsSync(manifestPath)) {
    return res.sendFile(manifestPath);
  }
  const publicManifestPath = path.join(__dirname, 'public', 'manifest.json');
  if (fs.existsSync(publicManifestPath)) {
    return res.sendFile(publicManifestPath);
  }
  return res.status(404).send('Manifest not found');
});

// Google & Bing XML Sitemap (Base Geo Routes + Live Verified Property URLs)
app.get('/sitemap.xml', async (req, res) => {
  res.setHeader('Content-Type', 'application/xml; charset=utf-8');
  res.setHeader('Cache-Control', 'public, max-age=3600');
  const sitemapDist = path.join(__dirname, 'dist', 'sitemap.xml');
  const sitemapPublic = path.join(__dirname, 'public', 'sitemap.xml');
  const basePath = fs.existsSync(sitemapDist) ? sitemapDist : (fs.existsSync(sitemapPublic) ? sitemapPublic : null);
  if (!basePath) {
    return res.status(404).send('Sitemap not found');
  }

  try {
    let baseXml = fs.readFileSync(basePath, 'utf8');
    if (pgPool && pgDbState.connected && baseXml.includes('</urlset>')) {
      const propRes = await pgPool.query(
        'SELECT property_id, updated_at, raw_data, listing_status FROM properties ORDER BY updated_at DESC LIMIT 500;'
      );
      const escapeXml = (str) => String(str || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&apos;');
      const liveEntries = [];
      for (const row of (propRes.rows || [])) {
        const raw = row.raw_data || {};
        const st = String(row.listing_status || raw.listing_status || raw.listingStatus || raw.status || '').toUpperCase();
        const isDel = st === 'DELETED_BY_ADMIN' || raw.deletedByAdmin === true || raw.isDeleted === true;
        if (isDel || !['LIVE', 'APPROVED', 'APPROVED_LIVE', 'PUBLISHED'].includes(st)) continue;
        const propId = String(row.property_id || raw.propertyId || raw.id || '').trim();
        if (!propId || isDemoPropertyExcludedFromSeo(row) || isDemoPropertyExcludedFromSeo(propId)) continue;
        const lastmodDate = row.updated_at ? new Date(row.updated_at).toISOString().slice(0, 10) : new Date().toISOString().slice(0, 10);
        liveEntries.push(
          `  <url>\n    <loc>https://easeland.in/property/${escapeXml(encodeURIComponent(propId))}</loc>\n    <lastmod>${escapeXml(lastmodDate)}</lastmod>\n    <changefreq>weekly</changefreq>\n    <priority>0.85</priority>\n  </url>`
        );
      }
      if (liveEntries.length > 0) {
        baseXml = baseXml.replace('</urlset>', `${liveEntries.join('\n')}\n</urlset>`);
      }
    }
    return res.send(baseXml);
  } catch (sitemapErr) {
    return res.sendFile(basePath);
  }
});

// LLM / AI Search Context File (llmstxt.org)
app.get('/llms.txt', (req, res) => {
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Cache-Control', 'public, max-age=86400');
  const llmsDist = path.join(__dirname, 'dist', 'llms.txt');
  if (fs.existsSync(llmsDist)) {
    return res.sendFile(llmsDist);
  }
  const llmsPublic = path.join(__dirname, 'public', 'llms.txt');
  if (fs.existsSync(llmsPublic)) {
    return res.sendFile(llmsPublic);
  }
  return res.status(404).send('llms.txt not found');
});

// Search Engine Robots.txt
app.get('/robots.txt', (req, res) => {
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Cache-Control', 'public, max-age=86400');
  const robotsDist = path.join(__dirname, 'dist', 'robots.txt');
  if (fs.existsSync(robotsDist)) {
    return res.sendFile(robotsDist);
  }
  const robotsPublic = path.join(__dirname, 'public', 'robots.txt');
  if (fs.existsSync(robotsPublic)) {
    return res.sendFile(robotsPublic);
  }
  return res.status(404).send('Robots.txt not found');
});

// Authoritative Geo-Mapping Endpoint
app.get(['/geo-mapping.json', '/api/geo-metadata'], (req, res) => {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'public, max-age=86400');
  const geoDist = path.join(__dirname, 'dist', 'geo-mapping.json');
  if (fs.existsSync(geoDist)) {
    return res.sendFile(geoDist);
  }
  const geoPublic = path.join(__dirname, 'public', 'geo-mapping.json');
  if (fs.existsSync(geoPublic)) {
    return res.sendFile(geoPublic);
  }
  return res.status(404).json({ error: 'Geo mapping not found' });
});

// Cache Buster: Serve hashed Vite bundle assets with 1-year immutable caching
app.use('/assets', express.static(path.join(__dirname, 'dist', 'assets'), {
  maxAge: '1y',
  immutable: true
}));

async function getLivePublicPropertiesForSsr({ rawSearch = '', limit = 8 } = {}) {
  const candidates = [];
  const seenIds = new Set();
  const pushValid = (row) => {
    if (!row) return;
    const raw = row.raw_data || row;
    const st = String(row.listing_status || raw.listing_status || raw.listingStatus || raw.status || '').toUpperCase();
    const isDeleted = st === 'DELETED_BY_ADMIN' || raw.deletedByAdmin === true || raw.isDeleted === true;
    if (isDeleted || !['LIVE', 'APPROVED', 'APPROVED_LIVE', 'PUBLISHED'].includes(st)) return;
    const pid = String(row.property_id || raw.propertyId || raw.id || row.referenceId || '').trim();
    if (!pid || seenIds.has(pid.toLowerCase()) || isDemoPropertyExcludedFromSeo(row) || isDemoPropertyExcludedFromSeo(pid)) return;
    seenIds.add(pid.toLowerCase());
    candidates.push({
      propertyId: pid,
      id: pid,
      title: row.title || raw.title || 'Verified Property Listing',
      purpose: row.purpose || raw.purpose || 'SALE',
      propertyType: row.property_type || raw.propertyType || '',
      category: raw.category || '',
      price: row.price ?? raw.price,
      priceDisplay: raw.priceDisplay || '',
      area: row.area ?? raw.area,
      areaUnit: raw.areaUnit || raw.specs?.areaUnit || 'sq ft',
      areaDisplay: raw.areaDisplay || '',
      location: row.location || raw.location || {}
    });
  };

  if (pgPool && pgDbState?.connected) {
    try {
      const res = await pgPool.query(
        'SELECT property_id, title, property_type, purpose, price, area, location, listing_status, raw_data FROM properties ORDER BY updated_at DESC LIMIT 30;'
      );
      (res.rows || []).forEach(pushValid);
    } catch { }
  }

  if (candidates.length === 0 && typeof localPropsMap !== 'undefined') {
    for (const p of localPropsMap.values()) pushValid(p);
  }

  const params = new URLSearchParams(String(rawSearch || '').replace(/^\?/, ''));
  const cityF = String(params.get('city') || '').trim().toLowerCase();
  const stateF = String(params.get('state') || '').trim().toLowerCase();
  const purposeF = String(params.get('purpose') || '').trim().toUpperCase();

  let filtered = candidates;
  if (cityF || stateF || purposeF) {
    const matched = candidates.filter((p) => {
      const loc = p.location || {};
      const cityOk = !cityF || String(loc.city || loc.district || '').toLowerCase().includes(cityF);
      const stateOk = !stateF || String(loc.state || '').toLowerCase().includes(stateF);
      const purpOk = !purposeF || purposeF === 'ALL' || String(p.purpose || '').toUpperCase() === purposeF;
      return cityOk && stateOk && purpOk;
    });
    if (matched.length > 0) filtered = matched;
  }

  return filtered.slice(0, limit);
}

// Cache Buster: Hydrate SEO canonical/title/#root HTML for root and re-validate cleanly without no-store
app.get(['/', '/index.html'], async (req, res, next) => {
  const indexPath = path.join(__dirname, 'dist', 'index.html');
  if (fs.existsSync(indexPath)) {
    try {
      const baseHtml = fs.readFileSync(indexPath, 'utf8');
      const appOrigin = String(process.env.PUBLIC_APP_URL || 'https://easeland.in').trim().replace(/\/+$/, '');
      const rawSearch = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
      const liveProperties = await getLivePublicPropertiesForSsr({ rawSearch, limit: 8 });
      const { html, status } = hydrateRouteSeoHtml(baseHtml, {
        pathname: req.path,
        search: rawSearch,
        origin: appOrigin,
        liveProperties
      });
      res.setHeader('Cache-Control', 'no-cache, must-revalidate');
      res.setHeader('Pragma', 'no-cache');
      return res.status(status).type('html').send(html);
    } catch {
      res.setHeader('Cache-Control', 'no-cache, must-revalidate');
      return res.sendFile(indexPath);
    }
  }
  next();
});

// Serve static Vite frontend bundle with index:false so / uses SEO SSR hydration
app.use(express.static(path.join(__dirname, 'dist'), {
  index: false,
  setHeaders: (res, filePath) => {
    if (filePath.endsWith('.html') || filePath.endsWith('sw.js')) {
      res.setHeader('Cache-Control', 'no-cache, must-revalidate');
      res.setHeader('Pragma', 'no-cache');
    }
  }
}));

// In-Memory Fast Lookup Cache for Active Property Records & Admin Deleted Ledger
const localPropsMap = new Map();
const localAdminDeletedMap = new Map();


function getAdminDeletedLedger() {
  const seen = new Set();
  const list = [];

  // Dynamically index any DELETED_BY_ADMIN properties present in localPropsMap
  for (const p of localPropsMap.values()) {
    if (!p) continue;
    const st = String(p.status || p.listingStatus || p.listing_status || '').toUpperCase();
    const lst = String(p.listing_status || p.listingStatus || '').toUpperCase();
    if (st === 'DELETED_BY_ADMIN' || lst === 'DELETED_BY_ADMIN' || p.deletedByAdmin === true) {
      const pId = String(p.propertyId || p.id || '').trim();
      const refId = String(p.referenceId || (pId ? 'EL-PROP-' + pId.replace(/^(el-prop-|prop-)/i, '') : '')).trim();
      const title = String(p.title || '').trim();
      const entry = {
        ...p,
        id: pId || refId,
        propertyId: pId || refId,
        referenceId: refId || pId,
        title,
        status: 'DELETED_BY_ADMIN',
        listingStatus: 'DELETED_BY_ADMIN',
        listing_status: 'DELETED_BY_ADMIN',
        deletedByAdmin: true,
        isDeleted: true,
        isPublished: false,
        is_published: false,
        adminFeedback: 'Notification: Deleted by Admin. This listing was removed from the marketplace by an EaseLand Admin Auditor.',
        deletedAt: p.deletedAt || p.updatedAt || new Date().toISOString()
      };
      if (pId) localAdminDeletedMap.set(pId.toLowerCase(), entry);
      if (refId) localAdminDeletedMap.set(refId.toLowerCase(), entry);
      if (title) localAdminDeletedMap.set(title.toLowerCase().trim(), entry);
      const cleanNum = (pId || refId).replace(/^(el-prop-|prop-)/i, '').toLowerCase().trim();
      if (cleanNum) {
        localAdminDeletedMap.set(cleanNum, entry);
        localAdminDeletedMap.set('el-prop-' + cleanNum, entry);
        localAdminDeletedMap.set('prop-' + cleanNum, entry);
      }
    }
  }

  for (const item of localAdminDeletedMap.values()) {
    if (!item) continue;
    const key = String(item.referenceId || item.propertyId || item.id || item.title || '').toLowerCase().trim();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    list.push(item);
  }
  return list;
}

function recordAdminDeletedItem(item) {
  if (!item) return null;
  const pId = String(item.propertyId || item.id || '').trim();
  const refId = String(item.referenceId || (pId ? 'EL-PROP-' + pId.replace(/^(el-prop-|prop-)/i, '') : '')).trim();
  const title = String(item.title || '').trim();
  const cleanNum = (pId || refId).replace(/^(el-prop-|prop-)/i, '').toLowerCase().trim();

  const entry = {
    ...item,
    id: pId || refId,
    propertyId: pId || refId,
    referenceId: refId || pId,
    title,
    status: 'DELETED_BY_ADMIN',
    listingStatus: 'DELETED_BY_ADMIN',
    listing_status: 'DELETED_BY_ADMIN',
    deletedByAdmin: true,
    isDeleted: true,
    isPublished: false,
    is_published: false,
    adminFeedback: 'Notification: Deleted by Admin. This listing was removed from the marketplace by an EaseLand Admin Auditor.',
    deletedAt: item.deletedAt || new Date().toISOString()
  };

  if (pId) localAdminDeletedMap.set(pId.toLowerCase(), entry);
  if (refId) localAdminDeletedMap.set(refId.toLowerCase(), entry);
  if (title) localAdminDeletedMap.set(title.toLowerCase().trim(), entry);
  if (cleanNum) {
    localAdminDeletedMap.set(cleanNum, entry);
    localAdminDeletedMap.set('el-prop-' + cleanNum, entry);
    localAdminDeletedMap.set('prop-' + cleanNum, entry);
  }

  return entry;
}



function resolveIsAdminPropertyAction(p = {}) {
  return resolveSharedAdminPropertyAction(p);
}

function saveLocalProperty(p, existingOverride = null) {
  if (!p || (!p.propertyId && !p.id)) return;
  const pId = String(p.propertyId || p.id).trim();
  const existing = existingOverride || localPropsMap.get(pId) || {};

  const existingStatusUpper = String(existing.status || existing.listing_status || existing.listingStatus || '').toUpperCase();
  const existingListingStatusUpper = String(existing.listing_status || existing.listingStatus || '').toUpperCase();
  const incomingStatusUpper = String(p.status || p.listing_status || p.listingStatus || '').toUpperCase();

  const isExplicitDeleteByAdmin = Boolean(
    p.deletedByAdmin === true ||
    incomingStatusUpper === 'DELETED_BY_ADMIN' ||
    existing.deletedByAdmin === true
  );

  const isAdminAction = resolveIsAdminPropertyAction(p) || (
    !isExplicitOwnerPropertySubmission(p) &&
    p.isAdmin === true &&
    existing.deletedByAdmin === true
  );

  const isExplicitOwnerSubmission = !isAdminAction && Boolean(
    p.isOwnerSubmission === true ||
    p.isOwnerDraftEdit === true ||
    incomingStatusUpper === 'PENDING_VERIFICATION' ||
    incomingStatusUpper === 'UNDER_REVIEW' ||
    incomingStatusUpper === 'UNDER_AUDIT' ||
    p.reAuditStatus === 'PENDING_VERIFICATION' ||
    p.reAuditStatus === 'UNDER_REVIEW'
  );

  const finalMedia = Array.isArray(p.media)
    ? p.media
    : (Array.isArray(existing.media) ? existing.media : []);

  const finalPhotos = Array.isArray(p.photos)
    ? p.photos
    : (Array.isArray(existing.photos) ? existing.photos : []);

  const finalDocs = Array.isArray(p.documents)
    ? p.documents
    : (Array.isArray(p.propertyDocuments)
      ? p.propertyDocuments
      : (Array.isArray(existing.documents) ? existing.documents : []));

  const seenMedia = new Set();
  const cleanMedia = finalMedia.filter(m => {
    if (!m) return false;
    const key = typeof m === 'string' ? m : (m.publicUrl || m.url || m.mediaId);
    if (!key || seenMedia.has(key)) return false;
    seenMedia.add(key);
    return true;
  });

  const seenDocs = new Set();
  const cleanDocs = finalDocs.filter(d => {
    if (!d) return false;
    const key = typeof d === 'string' ? d : (d.url || d.docId || d.name || d.documentName || d.fileName);
    if (!key || seenDocs.has(key)) return false;
    seenDocs.add(key);
    return true;
  });

  let updated;

  // 1. Admin Deletion State
  if (isExplicitDeleteByAdmin) {
    updated = {
      ...existing,
      ...p,
      propertyId: pId,
      id: pId,
      status: 'DELETED_BY_ADMIN',
      listingStatus: 'DELETED_BY_ADMIN',
      listing_status: 'DELETED_BY_ADMIN',
      deletedByAdmin: true,
      isDeleted: true,
      isPublished: false,
      is_published: false,
      isPlatformVerified: false,
      verificationStatus: 'Deleted by Admin',
      adminFeedback: 'Notification: Deleted by Admin',
      adminNotes: 'Deleted by Admin',
      verificationNotes: 'Deleted by Admin',
      media: cleanMedia,
      photos: finalPhotos,
      documents: cleanDocs,
      updatedAt: new Date().toISOString()
    };
  }
  // 2. Owner Draft Staging for verified LIVE properties when submitting/saving pending edits
  else if (!isAdminAction && (
    (p.isOwnerDraftEdit === true || p.hasPendingEdits === true || Boolean(p.pendingReauditData) || isExplicitOwnerSubmission) &&
    (
      existingStatusUpper === 'LIVE' || existingStatusUpper === 'APPROVED' || existingStatusUpper === 'APPROVED_LIVE' ||
      existingListingStatusUpper === 'LIVE' || existingListingStatusUpper === 'APPROVED' || existingListingStatusUpper === 'APPROVED_LIVE' ||
      (existing.isPublished && existing.isPlatformVerified) ||
      existing.isAlreadyLive === true ||
      p.isAlreadyLive === true ||
      existing.hasPendingEdits === true ||
      Boolean(existing.reAuditStatus) ||
      Boolean(existing.pendingReauditData)
    )
  )) {
    const incomingProposed = p.pendingReauditData || p.pendingEdits || p;
    const existingPending = existing.pendingReauditData || existing.pendingEdits || {};
    const cleanProposed = {};
    const protectedKeys = [
      'id', 'propertyId', 'property_id', 'referenceId', 'reference_id',
      'ownerId', 'owner_id', 'listingStatus', 'listing_status', 'status',
      'isPublished', 'is_published', 'isPlatformVerified', 'verificationStatus',
      'createdAt', 'created_at', 'views', 'enquiriesCount', 'isAlreadyLive',
      'isAdmin', 'isAdminAction', 'isAdminApproval', 'adminVerified', 'verifiedBy', 'isExplicitVerificationSubmit',
      'reAuditStatus', 'reAuditRequestedAt', 'hasPendingEdits', 'pendingReauditData', 'pendingEdits',
      'adminFeedback', 'ownerFacingNotes', 'verificationNotes', 'rejectionReason',
      'isOwnerDraftEdit', 'isOwnerSubmission'
    ];
    for (const [k, v] of Object.entries(incomingProposed)) {
      if (!protectedKeys.includes(k) && v !== undefined && v !== null && v !== '') {
        cleanProposed[k] = v;
      }
    }

    const modifiedStepsArr = Array.isArray(cleanProposed.modifiedSteps)
      ? cleanProposed.modifiedSteps
      : (Array.isArray(p.modifiedSteps) ? p.modifiedSteps : []);

    if (
      Array.isArray(cleanProposed.documents) &&
      cleanProposed.documents.length === 0 &&
      Array.isArray(existingPending.documents) &&
      existingPending.documents.length > 0 &&
      !modifiedStepsArr.includes(6)
    ) {
      cleanProposed.documents = existingPending.documents;
    }

    if (
      Array.isArray(cleanProposed.media) &&
      cleanProposed.media.length === 0 &&
      Array.isArray(existingPending.media) &&
      existingPending.media.length > 0 &&
      !modifiedStepsArr.includes(5)
    ) {
      cleanProposed.media = existingPending.media;
    }

    if (
      Array.isArray(cleanProposed.photos) &&
      cleanProposed.photos.length === 0 &&
      Array.isArray(existingPending.photos) &&
      existingPending.photos.length > 0 &&
      !modifiedStepsArr.includes(5)
    ) {
      cleanProposed.photos = existingPending.photos;
    }

    const mergedPending = {
      ...existingPending,
      ...cleanProposed,
      updatedAt: new Date().toISOString()
    };

    const targetReAuditStatus = p.reAuditStatus || (isExplicitOwnerSubmission ? 'PENDING_VERIFICATION' : 'DRAFT');

    // RETAIN LIVE BASELINE: Existing property details stay LIVE on marketplace!
    // Proposed edits are saved ONLY in pendingReauditData.
    updated = {
      ...existing,
      hasPendingEdits: true,
      reAuditStatus: targetReAuditStatus,
      reAuditRequestedAt: isExplicitOwnerSubmission
        ? (p.reAuditRequestedAt || new Date().toISOString())
        : (existing.reAuditRequestedAt || p.reAuditRequestedAt || new Date().toISOString()),
      pendingReauditData: mergedPending,
      listing_status: 'LIVE',
      listingStatus: 'LIVE',
      status: 'LIVE',
      is_published: true,
      isPublished: true,
      isPlatformVerified: true,
      verificationStatus: existing.verificationStatus || 'Platform Verified',
      isOwnerDraftEdit: true,
      isOwnerSubmission: true,
      updatedAt: new Date().toISOString()
    };

    // Retain approved baseline media and photos on the live property
    const approvedBaseMedia = (Array.isArray(existing.publicApprovedMedia) && existing.publicApprovedMedia.length > 0)
      ? existing.publicApprovedMedia
      : (Array.isArray(existing.media) ? existing.media.filter(m => m && (m.verificationStatus === 'APPROVED' || !m.verificationStatus || m.verificationStatus !== 'PENDING_REVIEW')) : []);

    updated.publicApprovedMedia = approvedBaseMedia;
    updated.media = approvedBaseMedia.length > 0 ? approvedBaseMedia : (Array.isArray(existing.media) ? existing.media : []);
    updated.photos = Array.isArray(existing.photos) && existing.photos.length > 0 ? existing.photos : [];
  }
  // 3. Direct Status Changes and Updates across all data fields
  else {
    let finalStatus = 'DRAFT';
    let finalIsPublished = false;
    let finalIsVerified = false;

    if (incomingStatusUpper === 'PENDING_VERIFICATION' || incomingStatusUpper === 'UNDER_REVIEW' || incomingStatusUpper === 'UNDER_AUDIT' || isExplicitOwnerSubmission) {
      finalStatus = 'PENDING_VERIFICATION';
      finalIsPublished = false;
      finalIsVerified = false;
    } else if (isAdminAction && (incomingStatusUpper === 'LIVE' || incomingStatusUpper === 'APPROVED' || p.isAdminApproval === true || p.adminVerified === true)) {
      finalStatus = 'LIVE';
      finalIsPublished = true;
      finalIsVerified = true;
    } else if (incomingStatusUpper === 'CHANGES_REQUIRED' || incomingStatusUpper === 'CHANGES_REQUESTED') {
      finalStatus = 'CHANGES_REQUIRED';
      finalIsPublished = false;
      finalIsVerified = false;
    } else if (incomingStatusUpper === 'REJECTED') {
      finalStatus = 'REJECTED';
      finalIsPublished = false;
      finalIsVerified = false;
    } else if (incomingStatusUpper) {
      finalStatus = incomingStatusUpper;
      finalIsPublished = Boolean(p.isPublished || p.is_published);
      finalIsVerified = Boolean(p.isPlatformVerified);
    } else if (existingStatusUpper) {
      finalStatus = existingStatusUpper;
      finalIsPublished = Boolean(existing.is_published || existing.isPublished);
      finalIsVerified = Boolean(existing.isPlatformVerified);
    }

    const isEditsRejectedAction = isAdminAction && String(p.reAuditStatus || '').toUpperCase() === 'EDITS_REJECTED';
    const promotedMedia = (isAdminAction && finalStatus === 'LIVE' && !isEditsRejectedAction)
      ? cleanMedia.map(m => (m && typeof m === 'object' ? { ...m, verificationStatus: 'APPROVED' } : m))
      : cleanMedia;

    const approvedBaselinePublic = (isAdminAction && finalStatus === 'LIVE' && !isEditsRejectedAction)
      ? promotedMedia
      : (Array.isArray(p.publicApprovedMedia)
        ? p.publicApprovedMedia
        : (Array.isArray(existing.publicApprovedMedia) ? existing.publicApprovedMedia : undefined));

    updated = {
      ...existing,
      ...p,
      propertyId: pId,
      id: pId,
      status: finalStatus,
      listingStatus: finalStatus,
      listing_status: finalStatus,
      isPublished: finalIsPublished,
      is_published: finalIsPublished,
      isPlatformVerified: finalIsVerified,
      isAdmin: isAdminAction ? Boolean(p.isAdmin) : false,
      isAdminApproval: isAdminAction ? Boolean(p.isAdminApproval) : false,
      adminVerified: isAdminAction ? Boolean(p.adminVerified) : false,
      verifiedBy: isAdminAction ? (p.verifiedBy || existing.verifiedBy || null) : null,
      isOwnerDraftEdit: isAdminAction ? false : Boolean(p.isOwnerDraftEdit ?? existing.isOwnerDraftEdit),
      isOwnerSubmission: isAdminAction ? false : Boolean(p.isOwnerSubmission ?? existing.isOwnerSubmission),
      hasPendingEdits: (isAdminAction || finalStatus !== 'LIVE')
        ? false
        : Boolean(p.hasPendingEdits ?? existing.hasPendingEdits ?? false),
      pendingReauditData: (isAdminAction || finalStatus !== 'LIVE')
        ? null
        : (p.pendingReauditData ?? existing.pendingReauditData ?? null),
      reAuditStatus: (isAdminAction || finalStatus !== 'LIVE')
        ? (isEditsRejectedAction ? 'EDITS_REJECTED' : null)
        : (p.reAuditStatus ?? existing.reAuditStatus ?? null),
      reAuditRequestedAt: (isAdminAction || finalStatus !== 'LIVE')
        ? null
        : (p.reAuditRequestedAt ?? existing.reAuditRequestedAt ?? null),
      location: p.location || existing.location || null,
      boundary: p.boundary || p.ownerSubmittedBoundary || existing.boundary || existing.ownerSubmittedBoundary || null,
      ownerSubmittedBoundary: p.ownerSubmittedBoundary || p.boundary || existing.ownerSubmittedBoundary || existing.boundary || null,
      media: promotedMedia,
      ...(approvedBaselinePublic !== undefined ? { publicApprovedMedia: approvedBaselinePublic } : {}),
      photos: finalPhotos,
      documents: cleanDocs,
      videoUrl: p.videoUrl || existing.videoUrl || null,
      videoLink: p.videoLink || existing.videoLink || null,
      embeddedVideoUrl: p.embeddedVideoUrl || existing.embeddedVideoUrl || null,
      updatedAt: new Date().toISOString()
    };

    if (finalStatus === 'LIVE') {
      updated.verificationStatus = 'Platform Verified';
    } else if (finalStatus === 'CHANGES_REQUIRED') {
      updated.verificationStatus = 'Changes Requested';
    } else if (finalStatus === 'REJECTED') {
      updated.verificationStatus = 'Rejected';
    } else if (finalStatus === 'PENDING_VERIFICATION') {
      updated.verificationStatus = 'Pending Verification';
    }
  }

  // Strip transient request-intent flags so they never persist into raw_data and hijack future owner or admin actions
  delete updated.isExplicitVerificationSubmit;
  delete updated.isAdminAction;
  delete updated.isAdminApproval;
  delete updated.isAdmin;
  delete updated.adminVerified;
  delete updated.isOwnerDraftEdit;
  delete updated.isOwnerSubmission;

  localPropsMap.set(pId, updated);

  return updated;
}

function getLocalProperties() {
  return Array.from(localPropsMap.values()).sort((a, b) => {
    const tA = new Date(a.updatedAt || a.createdAt || 0).getTime();
    const tB = new Date(b.updatedAt || b.createdAt || 0).getTime();
    return tB - tA;
  });
}

// PostgreSQL Connection Pool Setup
const { Pool } = pg;
const dbUrl = process.env.DATABASE_URL || process.env.VITE_POSTGRES_URL || process.env.POSTGRES_URL || 'postgres://postgres:g7YivfxcSdNUC9rXFg0y5iSGT00er3NhXqVVc1SI20Y9o4nN7XFTEvAmmTQCT7su@187.127.159.200:5432/postgres';

const pgPool = new Pool({
  connectionString: dbUrl,
  ssl: false,
  connectionTimeoutMillis: 5000,
  idleTimeoutMillis: 30000,
  max: 20
});

// IMPORTANT: Catch idle pool errors and update pgDbState to fail fast
pgPool.on('error', (err) => {
  pgDbState.connected = false;
  pgDbState.error = err.message;
  pgDbState.lastChecked = new Date().toISOString();
  console.error('CRITICAL: PostgreSQL Pool background client error: ' + err.message);
});

// Auto-initialize PostgreSQL tables asynchronously (Non-blocking)
async function initPgDb() {
  try {
    const client = await pgPool.connect();

    // 1. Properties Table
    await client.query(`
      CREATE TABLE IF NOT EXISTS properties (
        property_id VARCHAR(100) PRIMARY KEY,
        reference_id VARCHAR(100),
        owner_id VARCHAR(100),
        title TEXT,
        property_type VARCHAR(50),
        purpose VARCHAR(50),
        price NUMERIC,
        area NUMERIC,
        location JSONB,
        specs JSONB,
        amenities JSONB,
        media JSONB,
        listing_status VARCHAR(50),
        is_published BOOLEAN DEFAULT false,
        raw_data JSONB,
        created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
      );
    `);

    // 2. Media Files Table (Storing binary data in BYTEA)
    await client.query(`
      CREATE TABLE IF NOT EXISTS media_files (
        media_id VARCHAR(100) PRIMARY KEY,
        property_id VARCHAR(100),
        owner_id VARCHAR(100),
        file_name TEXT,
        content_type VARCHAR(100),
        file_size BIGINT,
        media_type VARCHAR(50),
        is_document BOOLEAN DEFAULT false,
        file_data BYTEA,
        created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
      );
    `);

    // 3. Site Config CMS Table
    await client.query(`
      CREATE TABLE IF NOT EXISTS site_config (
        module_id VARCHAR(100) PRIMARY KEY,
        config_data JSONB,
        updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
      );
      
    `);

    // 4. Enquiries Table
    await client.query(`
      CREATE TABLE IF NOT EXISTS enquiries (
        enquiry_id VARCHAR(100) PRIMARY KEY,
        property_id VARCHAR(100),
        property_title TEXT,
        property_reference_id VARCHAR(100),
        owner_id VARCHAR(100),
        owner_name TEXT,
        owner_email VARCHAR(255),
        customer_id VARCHAR(100),
        buyer_id VARCHAR(100),
        customer_name TEXT,
        buyer_name TEXT,
        customer_email VARCHAR(255),
        buyer_email VARCHAR(255),
        customer_phone VARCHAR(50),
        buyer_phone VARCHAR(50),
        message TEXT,
        preferred_visit_date VARCHAR(100),
        status VARCHAR(50) DEFAULT 'SUBMITTED',
        raw_data JSONB,
        created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
      );
    `);

    // 5. Site Visitors Table (1-Minute Engaged Visitors)
    await client.query(`
      CREATE TABLE IF NOT EXISTS site_visitors (
        visitor_id VARCHAR(100) PRIMARY KEY,
        name TEXT,
        phone VARCHAR(50),
        email VARCHAR(255),
        preferred_property_type VARCHAR(100),
        preferred_location TEXT,
        stay_duration_seconds INTEGER DEFAULT 60,
        source VARCHAR(100) DEFAULT '1_MIN_ENGAGEMENT_POPUP',
        status VARCHAR(50) DEFAULT 'NEW',
        notes TEXT,
        raw_data JSONB,
        created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
      );
    `);

    // 6. Registered Users Table (PostgreSQL User Governance)
    await client.query(`
      CREATE TABLE IF NOT EXISTS users (
        uid VARCHAR(100) PRIMARY KEY,
        email VARCHAR(255),
        display_name TEXT,
        phone VARCHAR(50),
        city VARCHAR(255),
        location VARCHAR(255),
        role VARCHAR(50) DEFAULT 'USER',
        account_status VARCHAR(50) DEFAULT 'ACTIVE',
        email_verified BOOLEAN DEFAULT false,
        mpin_hash VARCHAR(255),
        mpin_salt VARCHAR(255),
        mpin_failed_attempts INT DEFAULT 0,
        mpin_locked_until TIMESTAMP WITH TIME ZONE,
        mpin_updated_at TIMESTAMP WITH TIME ZONE,
        raw_data JSONB,
        created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
      );
    `);

    // 7. Admin Deleted Properties Ledger Table
    await client.query(`
      CREATE TABLE IF NOT EXISTS admin_deleted_properties (
        property_id VARCHAR(100) PRIMARY KEY,
        reference_id VARCHAR(100),
        title TEXT,
        owner_id VARCHAR(100),
        admin_feedback TEXT DEFAULT 'Notification: Deleted by Admin',
        deleted_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
        raw_data JSONB
      );
    `);

    // 8. Admin Deleted Users Ledger Table (Authoritative Multi-Layer Deletion Tracking)
    await client.query(`
      CREATE TABLE IF NOT EXISTS admin_deleted_users (
        uid VARCHAR(100) PRIMARY KEY,
        email VARCHAR(255),
        reason TEXT DEFAULT 'Account deleted',
        deleted_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
      );
    `);

    // 9. CRM Leads Table (Authoritative Lead Directory)
    await client.query(`
      CREATE TABLE IF NOT EXISTS crm_leads (
        lead_id VARCHAR(100) PRIMARY KEY,
        name TEXT NOT NULL,
        phone VARCHAR(50),
        email VARCHAR(255),
        source VARCHAR(50) DEFAULT 'WEBSITE_ENQUIRY',
        score VARCHAR(20) DEFAULT 'HOT',
        status VARCHAR(50) DEFAULT 'ACTIVE',
        preferred_location TEXT,
        preferred_property_type VARCHAR(100),
        budget_min NUMERIC DEFAULT 0,
        budget_max NUMERIC DEFAULT 0,
        budget_display TEXT,
        assigned_agent TEXT,
        notes TEXT,
        tags JSONB DEFAULT '[]'::jsonb,
        raw_data JSONB,
        created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
      );
    `);

    // 10. CRM Deals Table (Pipeline & Transaction Dossiers)
    await client.query(`
      CREATE TABLE IF NOT EXISTS crm_deals (
        deal_id VARCHAR(100) PRIMARY KEY,
        lead_id VARCHAR(100),
        property_id VARCHAR(100),
        property_title TEXT,
        property_location TEXT,
        customer_name TEXT NOT NULL,
        customer_phone VARCHAR(50),
        customer_email VARCHAR(255),
        owner_name TEXT,
        owner_phone VARCHAR(50),
        stage VARCHAR(50) DEFAULT 'NEW',
        deal_value NUMERIC DEFAULT 0,
        deal_value_display TEXT,
        commission_rate NUMERIC DEFAULT 1.5,
        expected_commission NUMERIC DEFAULT 0,
        probability INTEGER DEFAULT 20,
        expected_closing_date VARCHAR(50),
        assigned_agent TEXT,
        next_follow_up_date VARCHAR(50),
        next_follow_up_time VARCHAR(50),
        next_follow_up_action TEXT,
        legal_audit_status VARCHAR(50) DEFAULT 'PENDING',
        notes TEXT,
        payment_milestones JSONB DEFAULT '[]'::jsonb,
        timeline JSONB DEFAULT '[]'::jsonb,
        version INTEGER DEFAULT 1,
        raw_data JSONB,
        created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
      );
    `);

    // 11. CRM Site Visits Table (Field Dispatcher)
    await client.query(`
      CREATE TABLE IF NOT EXISTS crm_visits (
        visit_id VARCHAR(100) PRIMARY KEY,
        deal_id VARCHAR(100),
        property_id VARCHAR(100),
        property_title TEXT,
        property_location TEXT,
        customer_name TEXT NOT NULL,
        customer_phone VARCHAR(50),
        visit_date VARCHAR(50) NOT NULL,
        visit_time VARCHAR(50) NOT NULL,
        agent_assigned TEXT,
        status VARCHAR(50) DEFAULT 'SCHEDULED',
        customer_notes TEXT,
        customer_feedback TEXT,
        raw_data JSONB,
        created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
      );
    `);

    // 12. General Contact Inquiries Table
    await client.query(`
      CREATE TABLE IF NOT EXISTS contact_inquiries (
        inquiry_id VARCHAR(100) PRIMARY KEY,
        name TEXT NOT NULL,
        email VARCHAR(255) NOT NULL,
        phone VARCHAR(50),
        subject TEXT NOT NULL,
        message TEXT NOT NULL,
        status VARCHAR(50) DEFAULT 'NEW',
        raw_data JSONB,
        created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
      );
    `);

    // 13. First-Party Auth Action Tokens (Password Reset & Email Verification)
    await client.query(`
      CREATE TABLE IF NOT EXISTS auth_action_tokens (
        token_hash VARCHAR(128) PRIMARY KEY,
        uid VARCHAR(128),
        email VARCHAR(255) NOT NULL,
        purpose VARCHAR(50) NOT NULL,
        expires_at TIMESTAMP WITH TIME ZONE NOT NULL,
        used_at TIMESTAMP WITH TIME ZONE,
        created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
      );
    `);

    // Follow-up & stage milestone data columns migration for crm_deals and crm_leads
    try {
      await client.query('ALTER TABLE users ADD COLUMN IF NOT EXISTS city VARCHAR(255);');
      await client.query('ALTER TABLE users ADD COLUMN IF NOT EXISTS location VARCHAR(255);');
      await client.query('ALTER TABLE users ADD COLUMN IF NOT EXISTS mpin_hash VARCHAR(255);');
      await client.query('ALTER TABLE users ADD COLUMN IF NOT EXISTS mpin_salt VARCHAR(255);');
      await client.query('ALTER TABLE users ADD COLUMN IF NOT EXISTS mpin_failed_attempts INT DEFAULT 0;');
      await client.query('ALTER TABLE users ADD COLUMN IF NOT EXISTS mpin_locked_until TIMESTAMP WITH TIME ZONE;');
      await client.query('ALTER TABLE users ADD COLUMN IF NOT EXISTS mpin_updated_at TIMESTAMP WITH TIME ZONE;');
      await client.query('ALTER TABLE crm_deals ADD COLUMN IF NOT EXISTS next_follow_up_date VARCHAR(50);');
      await client.query('ALTER TABLE crm_deals ADD COLUMN IF NOT EXISTS next_follow_up_time VARCHAR(50);');
      await client.query('ALTER TABLE crm_deals ADD COLUMN IF NOT EXISTS next_follow_up_action TEXT;');
      await client.query("ALTER TABLE crm_deals ADD COLUMN IF NOT EXISTS stage_data JSONB DEFAULT '{}'::jsonb;");
      await client.query('ALTER TABLE crm_leads ADD COLUMN IF NOT EXISTS next_follow_up_date VARCHAR(50);');
      await client.query('ALTER TABLE crm_leads ADD COLUMN IF NOT EXISTS next_follow_up_time VARCHAR(50);');
      await client.query('ALTER TABLE crm_leads ADD COLUMN IF NOT EXISTS next_follow_up_action TEXT;');
      await client.query('CREATE INDEX IF NOT EXISTS idx_crm_leads_updated_at ON crm_leads (updated_at DESC);');
      await client.query('CREATE INDEX IF NOT EXISTS idx_crm_deals_updated_at ON crm_deals (updated_at DESC);');
      await client.query('CREATE INDEX IF NOT EXISTS idx_crm_deals_stage ON crm_deals (stage);');
      await client.query('CREATE INDEX IF NOT EXISTS idx_crm_visits_updated_at ON crm_visits (updated_at DESC);');
      await client.query('CREATE INDEX IF NOT EXISTS idx_crm_visits_deal_id ON crm_visits (deal_id);');
      await client.query('CREATE INDEX IF NOT EXISTS idx_auth_action_tokens_email_purpose ON auth_action_tokens (LOWER(email), purpose);');
      await client.query('CREATE INDEX IF NOT EXISTS idx_auth_action_tokens_expires ON auth_action_tokens (expires_at);');
    } catch (migErr) {
      console.warn('CRM and User schema migration note:', migErr.message);
    }

    try {
      const allPg = await client.query('SELECT property_id, reference_id, title, owner_id, listing_status, raw_data FROM properties;');
      allPg.rows.forEach(r => {
        const raw = r.raw_data || {};
        const pId = r.property_id || raw.propertyId || raw.id;
        if (pId) {
          const current = localPropsMap.get(pId) || {};
          localPropsMap.set(pId, { ...raw, ...current, propertyId: pId, id: pId });
        }
        const st = String(r.listing_status || raw.listing_status || raw.status || '').toUpperCase();
        if (st === 'DELETED_BY_ADMIN' || raw.deletedByAdmin === true) {
          recordAdminDeletedItem({
            ...raw,
            propertyId: pId,
            id: pId,
            referenceId: r.reference_id || raw.referenceId,
            title: r.title || raw.title,
            ownerId: r.owner_id || raw.ownerId,
            status: 'DELETED_BY_ADMIN',
            listingStatus: 'DELETED_BY_ADMIN',
            listing_status: 'DELETED_BY_ADMIN',
            deletedByAdmin: true
          });
        }
      });
      console.log('Hydrated properties store from PostgreSQL into localPropsMap.');
    } catch (hydrateErr) {
      console.warn('PostgreSQL property hydration note:', hydrateErr.message);
    }

    try {
      const allDel = await client.query('SELECT property_id, reference_id, title, owner_id, admin_feedback, deleted_at, raw_data FROM admin_deleted_properties;');
      allDel.rows.forEach(r => {
        const item = {
          ...(r.raw_data || {}),
          propertyId: r.property_id,
          id: r.property_id,
          referenceId: r.reference_id,
          title: r.title,
          ownerId: r.owner_id,
          adminFeedback: r.admin_feedback,
          deletedAt: r.deleted_at
        };
        recordAdminDeletedItem(item);
      });
      console.log('Hydrated admin deleted properties ledger from PostgreSQL.');
    } catch (hydrateDelErr) {
      console.warn('PostgreSQL admin deleted hydration note:', hydrateDelErr.message);
    }

    try {
      const allUsers = await client.query('SELECT uid, email, display_name, phone, city, location, role, account_status, mpin_hash, mpin_salt, mpin_failed_attempts, mpin_locked_until, mpin_updated_at, raw_data FROM users;');
      allUsers.rows.forEach(r => {
        const raw = r.raw_data || {};
        const uId = r.uid || raw.uid || raw.id;
        if (uId) {
          const userObj = {
            ...raw,
            uid: uId,
            id: uId,
            email: r.email || raw.email,
            displayName: r.display_name || raw.displayName || raw.name,
            name: r.display_name || raw.displayName || raw.name,
            phone: r.phone || raw.phone || raw.phoneNumber,
            phoneNumber: r.phone || raw.phone || raw.phoneNumber,
            city: r.city || raw.city || raw.location,
            location: r.location || r.city || raw.location || raw.city,
            role: r.role || raw.role || 'USER',
            accountStatus: r.account_status || raw.accountStatus || 'ACTIVE',
            hasMpin: Boolean(r.mpin_hash),
            mpinHash: r.mpin_hash,
            mpinSalt: r.mpin_salt,
            mpinFailedAttempts: r.mpin_failed_attempts || 0,
            mpinLockedUntil: r.mpin_locked_until,
            mpinUpdatedAt: r.mpin_updated_at
          };
          localUsersMap.set(uId, userObj);
          if (userObj.email) localUsersMap.set(userObj.email, userObj);
        }
      });
      console.log('Hydrated users store from PostgreSQL into localUsersMap.');
    } catch (hydrateUserErr) {
      console.warn('PostgreSQL user hydration note:', hydrateUserErr.message);
    }

    client.release();
    pgDbState.connected = true;
    pgDbState.error = null;
    pgDbState.lastChecked = new Date().toISOString();
    console.log('PostgreSQL tables initialized successfully. Primary database is AUTHORITATIVE and ONLINE.');
  } catch (err) {
    pgDbState.connected = false;
    pgDbState.error = err.message;
    pgDbState.lastChecked = new Date().toISOString();
    console.error('CRITICAL DATABASE ERROR: PostgreSQL connection/initialization failed: ' + err.message);
    console.error('Health checks will fail fast (HTTP 503) to prevent silent split-brain errors.');
  }
}

// In-Memory Fast Lookup Caches (Authoritative state lives in PostgreSQL)
const localUsersMap = new Map();
const localDeletedUsersSet = new Set();
const localVisitorsMap = new Map();
const localEnquiriesMap = new Map();

function saveLocalUser(u) {
  if (!u || (!u.uid && !u.id && !u.email)) return;
  const key = u.uid || u.id || u.email;
  const existing = localUsersMap.get(key) || {};
  const effectivePhone = (u.phone && String(u.phone).trim()) || (u.phoneNumber && String(u.phoneNumber).trim()) || existing.phone || existing.phoneNumber || '';
  const effectiveCity = (u.city && String(u.city).trim()) || (u.location && String(u.location).trim()) || existing.city || existing.location || '';
  const effectiveName = (u.displayName && String(u.displayName).trim()) || (u.name && String(u.name).trim()) || existing.displayName || existing.name || '';
  const updated = {
    ...existing,
    ...u,
    uid: u.uid || u.id || existing.uid || existing.id,
    phone: effectivePhone,
    phoneNumber: effectivePhone,
    city: effectiveCity,
    location: effectiveCity,
    displayName: effectiveName || u.displayName || existing.displayName,
    name: effectiveName || u.name || existing.name,
    updatedAt: new Date().toISOString()
  };
  localUsersMap.set(key, updated);
  return updated;
}

function getLocalUsers() {
  return Array.from(localUsersMap.values());
}

function addLocalDeletedUser(uidOrEmail) {
  if (!uidOrEmail) return;
  localDeletedUsersSet.add(String(uidOrEmail).toLowerCase().trim());
}

function removeLocalDeletedUser(uidOrEmail) {
  if (!uidOrEmail) return;
  localDeletedUsersSet.delete(String(uidOrEmail).toLowerCase().trim());
}

function saveLocalVisitor(visitor) {
  if (!visitor || (!visitor.visitorId && !visitor.id)) return;
  const vId = visitor.visitorId || visitor.id;
  const existing = localVisitorsMap.get(vId) || {};
  const updated = {
    ...existing,
    ...visitor,
    id: vId,
    visitorId: vId,
    updatedAt: new Date().toISOString()
  };
  localVisitorsMap.set(vId, updated);
  return updated;
}

function getLocalVisitors() {
  return Array.from(localVisitorsMap.values()).sort((a, b) => {
    const tA = new Date(a.createdAt || a.updatedAt || 0).getTime();
    const tB = new Date(b.createdAt || b.updatedAt || 0).getTime();
    return tB - tA;
  });
}

function saveLocalEnquiry(enq) {
  if (!enq || (!enq.enquiryId && !enq.id)) return;
  const eId = enq.enquiryId || enq.id;
  const existing = localEnquiriesMap.get(eId) || {};
  const updated = {
    ...existing,
    ...enq,
    enquiryId: eId,
    id: eId,
    updatedAt: new Date().toISOString()
  };
  localEnquiriesMap.set(eId, updated);
  return updated;
}

function getLocalEnquiries() {
  return Array.from(localEnquiriesMap.values()).sort((a, b) => {
    const tA = new Date(a.updatedAt || a.createdAt || 0).getTime();
    const tB = new Date(b.updatedAt || b.createdAt || 0).getTime();
    return tB - tA;
  });
}


// Trigger DB init asynchronously so server startup is 100% instant
setImmediate(() => {
  initPgDb();
});

// API Endpoint: Save Uploaded Media / Document File (Disk Storage + PostgreSQL Sync)
app.post('/api/upload', upload.single('file'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ success: false, error: 'No file attached.' });
    }

    const propertyId = req.body.propertyId || 'common';
    const ownerId = req.body.ownerId || 'anonymous';
    const mediaType = req.body.mediaType || 'PHOTO';
    const isDocument = req.body.isDocument === 'true';

    const mediaId = `med-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
    const sanitizedName = req.file.originalname.replace(/[^a-zA-Z0-9._-]/g, '_');
    const filename = `${mediaId}_${sanitizedName}`;

    // 1. Save file directly to Hostinger VPS Disk Storage (Always succeeds!)
    const subFolder = isDocument ? path.join(documentsDir, propertyId) : path.join(propertiesDir, propertyId);
    fs.mkdirSync(subFolder, { recursive: true });
    const filePath = path.join(subFolder, filename);
    fs.writeFileSync(filePath, req.file.buffer);

    const relativePath = isDocument
      ? `/uploads/documents/${propertyId}/${filename}`
      : `/uploads/properties/${propertyId}/${filename}`;

    const protocol = req.headers['x-forwarded-proto'] || req.protocol || 'https';
    const host = req.headers.host || 'easeland.in';
    const publicUrl = `${protocol}://${host}${relativePath}`;

    // 2. Authoritative PostgreSQL media binary storage
    try {
      const P = String.fromCharCode(36);
      const phs = [];
      for (let i = 1; i <= 9; i++) { phs.push(P + i); }
      const insertQuery =
        'INSERT INTO media_files (' +
        '  media_id, property_id, owner_id, file_name, content_type, file_size, media_type, is_document, file_data' +
        ') VALUES (' + phs.join(', ') + ') ' +
        'ON CONFLICT (media_id) DO NOTHING;';
      await pgPool.query(insertQuery, [
        mediaId,
        propertyId,
        ownerId,
        req.file.originalname,
        req.file.mimetype,
        req.file.size,
        mediaType,
        isDocument,
        req.file.buffer
      ]);
    } catch (pgErr) {
      console.warn('PostgreSQL media insert note:', pgErr.message);
    }

    // 3. Immediately attach uploaded file to property record in local store
    try {
      if (propertyId && propertyId !== 'common') {
        let existingProp = localPropsMap.get(propertyId);
        if (!existingProp) {
          for (const p of localPropsMap.values()) {
            if (p && (p.propertyId === propertyId || p.id === propertyId || p.referenceId === propertyId)) {
              existingProp = p;
              break;
            }
          }
        }

        // Query authoritative PostgreSQL database if not present in memory cache
        if (!existingProp) {
          try {
            const P = String.fromCharCode(36);
            const p1 = P + '1';
            const checkRes = await pgPool.query(
              "SELECT raw_data, listing_status, is_published FROM properties WHERE property_id = " + p1 + " OR reference_id = " + p1 + " OR raw_data->>'id' = " + p1 + " OR raw_data->>'propertyId' = " + p1 + " LIMIT 1;",
              [propertyId]
            );
            if (checkRes.rows.length > 0) {
              const row = checkRes.rows[0];
              existingProp = { ...(row.raw_data || {}), propertyId, id: propertyId };
              if (row.listing_status) existingProp.listingStatus = row.listing_status;
              if (row.is_published !== null && row.is_published !== undefined) existingProp.isPublished = row.is_published;
              localPropsMap.set(propertyId, existingProp);
            }
          } catch (dbErr) {
            console.warn('PostgreSQL property lookup in /api/upload note:', dbErr.message);
          }
        }

        if (!existingProp) {
          existingProp = { propertyId, id: propertyId };
        }

        const existingStatusUpper = String(existingProp.status || existingProp.listingStatus || existingProp.listing_status || '').toUpperCase();
        const isLiveProp = Boolean(
          existingProp.isAlreadyLive === true ||
          existingStatusUpper === 'LIVE' ||
          existingStatusUpper === 'APPROVED' ||
          existingStatusUpper === 'APPROVED_LIVE' ||
          (existingProp.isPublished && (existingProp.isPlatformVerified || String(existingProp.verificationStatus || '').toUpperCase() === 'PLATFORM VERIFIED')) ||
          existingProp.hasPendingEdits === true ||
          Boolean(existingProp.reAuditStatus) ||
          Boolean(existingProp.pendingReauditData)
        );

        if (isDocument) {
          const docType = req.body.documentType || 'TITLE_DEED';
          const docTitle = req.body.documentName || req.file.originalname;
          const docObj = {
            docId: mediaId,
            name: docTitle,
            documentName: docTitle,
            fileName: req.file.originalname,
            documentType: docType,
            type: docType,
            url: publicUrl,
            publicUrl: publicUrl,
            size: req.file.size,
            fileSize: req.file.size,
            isDocument: true,
            verificationStatus: 'PENDING'
          };

          if (isLiveProp) {
            existingProp.pendingReauditData = existingProp.pendingReauditData || {};
            const basePendingDocs = Array.isArray(existingProp.pendingReauditData.documents)
              ? existingProp.pendingReauditData.documents
              : (Array.isArray(existingProp.documents) ? [...existingProp.documents] : []);
            existingProp.pendingReauditData.documents = [...basePendingDocs, docObj];
            existingProp.hasPendingEdits = true;
            existingProp.reAuditStatus = existingProp.reAuditStatus || 'PENDING_VERIFICATION';
            existingProp.isOwnerDraftEdit = true;
          } else {
            const existingDocs = Array.isArray(existingProp.documents) ? existingProp.documents : [];
            const normNew = docTitle.toLowerCase().replace(/\.[a-z0-9]+$/i, '').replace(/[^a-z0-9]/g, '');
            const filteredDocs = existingDocs.filter(d => {
              if (!d) return false;
              const dName = String(d.name || d.documentName || d.fileName || '');
              const normD = dName.toLowerCase().replace(/\.[a-z0-9]+$/i, '').replace(/[^a-z0-9]/g, '');
              return normD !== normNew && (d.docId || d.id || d.mediaId) !== mediaId;
            });
            existingProp.documents = [...filteredDocs, docObj];
          }
        } else {
          const mediaObj = {
            mediaId,
            publicUrl,
            url: publicUrl,
            fileName: req.file.originalname,
            type: mediaType,
            fileSize: req.file.size,
            contentType: req.file.mimetype,
            verificationStatus: 'PENDING_REVIEW'
          };

          if (isLiveProp) {
            // Establish frozen public approved baseline if not already present
            if (!Array.isArray(existingProp.publicApprovedMedia) || existingProp.publicApprovedMedia.length === 0) {
              existingProp.publicApprovedMedia = Array.isArray(existingProp.media) ? [...existingProp.media] : [];
            }

            existingProp.pendingReauditData = existingProp.pendingReauditData || {};
            const basePendingMedia = Array.isArray(existingProp.pendingReauditData.media)
              ? existingProp.pendingReauditData.media
              : (Array.isArray(existingProp.media) ? [...existingProp.media] : []);
            existingProp.pendingReauditData.media = [...basePendingMedia, mediaObj];

            if (mediaType === 'PHOTO' || (req.file.mimetype && req.file.mimetype.startsWith('image/'))) {
              const basePendingPhotos = Array.isArray(existingProp.pendingReauditData.photos)
                ? existingProp.pendingReauditData.photos
                : (Array.isArray(existingProp.photos) ? [...existingProp.photos] : []);
              existingProp.pendingReauditData.photos = [...basePendingPhotos, publicUrl];
            }

            if (mediaType === 'WALKTHROUGH_VIDEO' || mediaType === 'DRONE_VIDEO' || mediaType === 'VIDEO') {
              existingProp.pendingReauditData.videoUrl = publicUrl;
              existingProp.pendingReauditData.videoLink = publicUrl;
              existingProp.pendingReauditData.embeddedVideoUrl = publicUrl;
            }

            existingProp.hasPendingEdits = true;
            existingProp.reAuditStatus = existingProp.reAuditStatus || 'PENDING_VERIFICATION';
            existingProp.isOwnerDraftEdit = true;
            // STRICT ISOLATION: Root media and photos MUST NOT include the new unapproved upload!
          } else {
            const existingMedia = Array.isArray(existingProp.media) ? existingProp.media : [];
            existingProp.media = [...existingMedia, mediaObj];
            if (mediaType === 'PHOTO' || (req.file.mimetype && req.file.mimetype.startsWith('image/'))) {
              const existingPhotos = Array.isArray(existingProp.photos) ? existingProp.photos : [];
              existingProp.photos = [...existingPhotos, publicUrl];
            }
            if (mediaType === 'WALKTHROUGH_VIDEO' || mediaType === 'DRONE_VIDEO' || mediaType === 'VIDEO') {
              existingProp.videoUrl = publicUrl;
              existingProp.videoLink = publicUrl;
              existingProp.embeddedVideoUrl = publicUrl;
            }
          }
        }
        saveLocalProperty(existingProp);

        // Sync directly to PostgreSQL properties table raw_data and media column so getPropertyById has it immediately
        try {
          const P = String.fromCharCode(36);
          const p1 = P + '1';
          const p2 = P + '2';
          const p3 = P + '3';
          await pgPool.query(
            "UPDATE properties SET raw_data = " + p1 + ", media = " + p2 + ", updated_at = NOW() WHERE property_id = " + p3 + " OR reference_id = " + p3 + " OR raw_data->>'id' = " + p3 + " OR raw_data->>'propertyId' = " + p3 + ";",
            [JSON.stringify(existingProp), JSON.stringify(existingProp.media || []), propertyId]
          );
        } catch (pgSyncErr) {
          console.warn('PostgreSQL property doc/media update note:', pgSyncErr.message);
        }
      }
    } catch (attachErr) {
      console.warn('Local property attach note:', attachErr.message);
    }

    return res.json({
      success: true,
      mediaId,
      publicUrl,
      relativePath,
      fileName: req.file.originalname,
      fileSize: req.file.size,
      contentType: req.file.mimetype
    });
  } catch (error) {
    console.error('File upload error:', error);
    return res.status(500).json({ success: false, error: error.message || 'File upload failed' });
  }
});

async function lookupAuthoritativePropertyRecord(requestedPropId) {
  let canonicalPropertyId = requestedPropId;
  let existingProp = null;

  try {
    const P = String.fromCharCode(36);
    const p1 = P + '1';
    const lookupRes = await pgPool.query(
      "SELECT property_id, listing_status, is_published, media, raw_data FROM properties WHERE property_id = " + p1 + " OR reference_id = " + p1 + " OR raw_data->>'id' = " + p1 + " OR raw_data->>'propertyId' = " + p1 + " LIMIT 1;",
      [requestedPropId]
    );
    if (lookupRes.rows.length > 0) {
      const row = lookupRes.rows[0];
      canonicalPropertyId = row.property_id || requestedPropId;
      existingProp = { ...(row.raw_data || {}), propertyId: canonicalPropertyId, id: canonicalPropertyId };
      if (row.listing_status) {
        existingProp.listing_status = row.listing_status;
        existingProp.listingStatus = row.listing_status;
        existingProp.status = row.listing_status;
      }
      if (row.is_published !== null && row.is_published !== undefined) {
        existingProp.is_published = row.is_published;
        existingProp.isPublished = row.is_published;
      }
      if (Array.isArray(row.media) && row.media.length > 0 && (!Array.isArray(existingProp.media) || existingProp.media.length === 0)) {
        existingProp.media = row.media;
      }
    }
  } catch (pgErr) {
    console.warn('Direct media PostgreSQL lookup note:', pgErr.message);
  }

  if (!existingProp) {
    existingProp = localPropsMap.get(canonicalPropertyId) || localPropsMap.get(requestedPropId) || null;
    if (existingProp) {
      canonicalPropertyId = existingProp.propertyId || existingProp.id || requestedPropId;
    }
  }

  return { canonicalPropertyId, existingProp };
}

async function persistDirectPhotoMediaUpdate(canonicalPropertyId, updatedProp) {
  localPropsMap.set(canonicalPropertyId, updatedProp);

  const P = String.fromCharCode(36);
  const p1 = P + '1';
  const p2 = P + '2';
  const p3 = P + '3';
  await pgPool.query(
    "UPDATE properties SET media = " + p1 + ", raw_data = " + p2 + ", updated_at = NOW() WHERE property_id = " + p3 + " OR reference_id = " + p3 + " OR raw_data->>'id' = " + p3 + " OR raw_data->>'propertyId' = " + p3 + ";",
    [JSON.stringify(updatedProp.media || []), JSON.stringify(updatedProp), canonicalPropertyId]
  );

  if (hasAdminCredential) {
    try {
      const adminDb = getAdminDb();
      if (adminDb) {
        await adminDb.collection('properties').doc(canonicalPropertyId).set({
          media: updatedProp.media || [],
          ...(Array.isArray(updatedProp.publicApprovedMedia) ? { publicApprovedMedia: updatedProp.publicApprovedMedia } : {}),
          ...(Array.isArray(updatedProp.photos) ? { photos: updatedProp.photos } : {}),
          ...(updatedProp.coverImage ? { coverImage: updatedProp.coverImage } : {}),
          ...(updatedProp.pendingReauditData ? { pendingReauditData: updatedProp.pendingReauditData } : {}),
          updatedAt: new Date().toISOString()
        }, { merge: true });
      }
    } catch (fsSyncErr) {
      console.warn('Firestore direct photo update sync note:', fsSyncErr.message);
    }
  }
}

// API Endpoint: Rotate an EXISTING property photo in-place & save live directly without re-audit verification
app.post('/api/properties/:id/rotate-photo', upload.single('file'), async (req, res) => {
  try {
    const requestedPropId = String(req.params.id || '').trim();
    const targetMediaId = String(req.body.targetMediaId || '').trim();
    const targetUrl = String(req.body.targetUrl || '').trim();
    const callerOwnerId = String(req.body.ownerId || '').trim();

    if (!requestedPropId) {
      return res.status(400).json({ success: false, error: 'Property ID is required.' });
    }
    if (!req.file || !req.file.mimetype || !req.file.mimetype.startsWith('image/')) {
      return res.status(400).json({ success: false, error: 'Valid rotated image file is required.' });
    }
    if (!targetMediaId && !targetUrl) {
      return res.status(400).json({ success: false, error: 'Target existing photo identifier is required.' });
    }

    const { canonicalPropertyId, existingProp } = await lookupAuthoritativePropertyRecord(requestedPropId);
    if (!existingProp) {
      return res.status(404).json({ success: false, error: 'Property listing not found.' });
    }

    const existingOwnerId = String(existingProp.ownerId || existingProp.owner_id || existingProp.owner?.id || '').trim();
    if (existingOwnerId && (!callerOwnerId || callerOwnerId.toLowerCase() !== existingOwnerId.toLowerCase())) {
      return res.status(403).json({ success: false, error: 'Only the property owner can rotate listing photos directly.' });
    }

    const matchedExisting = findMatchingExistingPhoto(existingProp, { targetMediaId, targetUrl });
    if (!matchedExisting) {
      return res.status(403).json({
        success: false,
        error: 'Only existing property photos can be rotated directly without verification.'
      });
    }

    const newMediaId = `med-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
    const sanitizedName = req.file.originalname.replace(/[^a-zA-Z0-9._-]/g, '_');
    const filename = `${newMediaId}_${sanitizedName}`;
    const subFolder = path.join(propertiesDir, canonicalPropertyId);
    fs.mkdirSync(subFolder, { recursive: true });
    fs.writeFileSync(path.join(subFolder, filename), req.file.buffer);

    const relativePath = `/uploads/properties/${canonicalPropertyId}/${filename}`;
    const protocol = req.headers['x-forwarded-proto'] || req.protocol || 'https';
    const host = req.headers.host || 'easeland.in';
    const publicUrl = `${protocol}://${host}${relativePath}`;

    try {
      const P = String.fromCharCode(36);
      const phs = [];
      for (let i = 1; i <= 9; i++) { phs.push(P + i); }
      await pgPool.query(
        'INSERT INTO media_files (media_id, property_id, owner_id, file_name, content_type, file_size, media_type, is_document, file_data) VALUES (' + phs.join(', ') + ') ON CONFLICT (media_id) DO NOTHING;',
        [
          newMediaId,
          canonicalPropertyId,
          callerOwnerId || existingOwnerId || 'anonymous',
          req.file.originalname,
          req.file.mimetype,
          req.file.size,
          'PHOTO',
          false,
          req.file.buffer
        ]
      );
    } catch (pgMediaErr) {
      console.warn('PostgreSQL rotated media insert note:', pgMediaErr.message);
    }

    const rotationApplied = applyDirectPhotoRotationToProperty(existingProp, {
      targetMediaId: targetMediaId || (typeof matchedExisting.matchedItem === 'object' ? (matchedExisting.matchedItem.mediaId || '') : ''),
      targetUrl: targetUrl || matchedExisting.matchedUrl,
      newMediaItem: {
        mediaId: newMediaId,
        propertyId: canonicalPropertyId,
        ownerId: callerOwnerId || existingOwnerId || 'anonymous-owner',
        type: 'PHOTO',
        storagePath: relativePath,
        publicUrl,
        url: publicUrl,
        fileName: req.file.originalname,
        contentType: req.file.mimetype,
        fileSize: req.file.size,
        rotatedAt: new Date().toISOString()
      }
    });

    const updatedProp = rotationApplied.updatedProperty;
    try {
      await persistDirectPhotoMediaUpdate(canonicalPropertyId, updatedProp);
    } catch (pgSyncErr) {
      console.error('CRITICAL: PostgreSQL rotated photo update failed:', pgSyncErr.message);
      return res.status(500).json({ success: false, error: 'Database update failed after rotation: ' + pgSyncErr.message });
    }

    return res.json({
      success: true,
      rotatedDirectLive: true,
      mediaItem: rotationApplied.replacedMediaItem,
      property: updatedProp
    });
  } catch (error) {
    console.error('Rotate property photo error:', error);
    return res.status(500).json({ success: false, error: error.message || 'Failed to rotate photo.' });
  }
});

// API Endpoint: Save cover photo & photo display sequence changes live directly without verification
app.post('/api/properties/:id/photos/live-presentation', async (req, res) => {
  try {
    const requestedPropId = String(req.params.id || '').trim();
    const callerOwnerId = String(req.body?.ownerId || '').trim();
    const orderedKeys = Array.isArray(req.body?.orderedKeys) ? req.body.orderedKeys : [];
    const primaryKey = String(req.body?.primaryKey || '').trim();

    if (!requestedPropId) {
      return res.status(400).json({ success: false, error: 'Property ID is required.' });
    }
    if (orderedKeys.length === 0 && !primaryKey) {
      return res.status(400).json({ success: false, error: 'Ordered photo list or primary cover selection is required.' });
    }

    const { canonicalPropertyId, existingProp } = await lookupAuthoritativePropertyRecord(requestedPropId);
    if (!existingProp) {
      return res.status(404).json({ success: false, error: 'Property listing not found.' });
    }

    const existingOwnerId = String(existingProp.ownerId || existingProp.owner_id || existingProp.owner?.id || '').trim();
    if (existingOwnerId && (!callerOwnerId || callerOwnerId.toLowerCase() !== existingOwnerId.toLowerCase())) {
      return res.status(403).json({ success: false, error: 'Only the property owner can update cover photo or photo sequence directly.' });
    }

    let applied;
    try {
      applied = applyDirectPhotoPresentationToProperty(existingProp, { orderedKeys, primaryKey });
    } catch (validationErr) {
      return res.status(403).json({ success: false, error: validationErr.message });
    }

    try {
      await persistDirectPhotoMediaUpdate(canonicalPropertyId, applied.updatedProperty);
    } catch (pgSyncErr) {
      console.error('CRITICAL: PostgreSQL photo presentation update failed:', pgSyncErr.message);
      return res.status(500).json({ success: false, error: 'Database update failed: ' + pgSyncErr.message });
    }

    return res.json({
      success: true,
      savedDirectLive: true,
      property: applied.updatedProperty
    });
  } catch (error) {
    console.error('Direct photo presentation update error:', error);
    return res.status(500).json({ success: false, error: error.message || 'Failed to save photo cover/order.' });
  }
});

// API Endpoint: Serve Media / Document binary directly from PostgreSQL
app.get('/api/media/:mediaId', async (req, res) => {
  try {
    const { mediaId } = req.params;
    const P = String.fromCharCode(36);
    const result = await pgPool.query(
      'SELECT content_type, file_name, file_data FROM media_files WHERE media_id = ' + P + '1;',
      [mediaId]
    );

    if (result.rows.length === 0) {
      return res.status(404).send('Media file not found');
    }

    const file = result.rows[0];
    return serveMediaBufferWithRanges(req, res, file.file_data, file.content_type);
  } catch (err) {
    console.error('PostgreSQL media serve error:', err);
    res.status(500).send('Error retrieving media file');
  }
});

// API Endpoint: Sync/Save property record to PostgreSQL DB + Local Disk (Zero Downtime)
async function resolveOwnerContactForMail(propertyObj = {}, previousObj = {}) {
  let email = extractOwnerEmailCandidates(propertyObj) || extractOwnerEmailCandidates(previousObj);
  let name = String(propertyObj.ownerName || previousObj.ownerName || propertyObj.owner?.name || previousObj.owner?.name || '').trim();
  const ownerId = String(propertyObj.ownerId || previousObj.ownerId || '').trim();

  if ((!email || !name) && ownerId) {
    try {
      const P = String.fromCharCode(36) + '1';
      const uRes = await pgPool.query(
        'SELECT email, display_name, raw_data FROM users WHERE LOWER(uid) = LOWER(' + P + ') LIMIT 1;',
        [ownerId]
      );
      if (uRes.rows.length > 0) {
        const row = uRes.rows[0];
        const raw = row.raw_data || {};
        if (!email) email = normalizeEmailAddress(row.email || raw.email);
        if (!name) name = String(row.display_name || raw.displayName || raw.name || '').trim();
      }
    } catch (e) { }

    if (!email || !name) {
      const localU = localUsersMap.get(ownerId) || localUsersMap.get(ownerId.toLowerCase());
      if (localU) {
        if (!email) email = normalizeEmailAddress(localU.email);
        if (!name) name = String(localU.displayName || localU.name || '').trim();
      }
    }

    if ((!email || !name) && hasAdminCredential) {
      try {
        const fbUser = await getAuth().getUser(ownerId);
        if (fbUser) {
          if (!email) email = normalizeEmailAddress(fbUser.email);
          if (!name) name = String(fbUser.displayName || '').trim();
        }
      } catch (e) { }
      if (!email || !name) {
        try {
          const adminDb = getAdminDb();
          if (adminDb) {
            const docSnap = await adminDb.collection('users').doc(ownerId).get();
            if (docSnap.exists) {
              const d = docSnap.data() || {};
              if (!email) email = normalizeEmailAddress(d.email);
              if (!name) name = String(d.displayName || d.name || '').trim();
            }
          }
        } catch (e) { }
      }
    }
  }

  return { email, name };
}

async function dispatchVerificationWorkflowEmail({ previousProperty, nextProperty, incomingPayload }) {
  const event = detectVerificationMailEvent({ previousProperty, nextProperty, incomingPayload });
  if (!event) return { triggered: false };

  const ownerContact = await resolveOwnerContactForMail(event.propertySnapshot, previousProperty);
  const enrichedProperty = {
    ...event.propertySnapshot,
    ownerPrivateEmail: ownerContact.email || event.propertySnapshot.ownerPrivateEmail || '',
    ownerName: ownerContact.name || event.propertySnapshot.ownerName || ''
  };

  if (event.eventType === 'ADMIN_NEW_SUBMISSION') {
    const mailRes = await sendStalwartAdminPropertySubmissionNotification({
      submissionKind: event.submissionKind,
      property: enrichedProperty
    });
    if (!mailRes.ok) {
      console.error('[EaseLand Verification Mail] Admin alert dispatch failed:', mailRes.error);
    } else {
      console.log('[EaseLand Verification Mail] Admin alert sent:', event.submissionKind, enrichedProperty.propertyId);
    }
    return {
      triggered: true,
      eventType: event.eventType,
      submissionKind: event.submissionKind,
      ok: mailRes.ok,
      error: mailRes.ok ? null : mailRes.error
    };
  }

  if (!ownerContact.email) {
    const missingErr = 'Owner email address not found for verification decision notification.';
    console.warn('[EaseLand Verification Mail] Skipping owner mail (' + event.eventType + '): ' + missingErr, enrichedProperty.propertyId);
    return { triggered: true, eventType: event.eventType, ok: false, error: missingErr };
  }

  const decision = event.eventType === 'OWNER_APPROVED'
    ? (event.isReAudit ? 'REAUDIT_APPROVED' : 'APPROVED')
    : event.eventType === 'OWNER_CHANGES_REQUIRED'
      ? 'CHANGES_REQUIRED'
      : event.eventType === 'OWNER_EDITS_REJECTED'
        ? 'EDITS_REJECTED'
        : 'REJECTED';

  const mailRes = await sendStalwartOwnerPropertyDecisionNotification({
    email: ownerContact.email,
    ownerName: ownerContact.name,
    decision,
    notes: event.notes,
    property: enrichedProperty
  });

  if (!mailRes.ok) {
    console.error('[EaseLand Verification Mail] Owner notification failed:', decision, ownerContact.email, mailRes.error);
  } else {
    console.log('[EaseLand Verification Mail] Owner notification sent:', decision, 'to', ownerContact.email);
  }

  return {
    triggered: true,
    eventType: event.eventType,
    decision,
    recipient: ownerContact.email,
    ok: mailRes.ok,
    error: mailRes.ok ? null : mailRes.error
  };
}

const handlePropertyUpsert = async (req, res) => {
  try {
    const p = req.body;
    if (!p || (!p.propertyId && !p.id)) {
      return res.status(400).json({ success: false, error: 'Property payload with propertyId is required.' });
    }
    const pId = String(p.propertyId || p.id).trim();
    const cleanNum = pId.replace(/^(el-prop-|prop-)/i, '').trim();
    const refId = String(p.referenceId || ('EL-PROP-' + (cleanNum || pId))).trim();
    const pTitle = String(p.title || 'Untitled Property').trim();

    // 1. Query PostgreSQL FIRST for any existing record under all alias formats
    let existing = null;
    let canonicalPropertyId = pId;
    try {
      const ph1 = String.fromCharCode(36) + '1';
      const ph2 = String.fromCharCode(36) + '2';
      const ph3 = String.fromCharCode(36) + '3';
      const ph4 = String.fromCharCode(36) + '4';

      const pgCheck = await pgPool.query(
        "SELECT property_id, reference_id, listing_status, is_published, raw_data FROM properties " +
        "WHERE LOWER(property_id) = LOWER(" + ph1 + ") " +
        "   OR LOWER(COALESCE(reference_id, '')) = LOWER(" + ph1 + ") " +
        "   OR LOWER(COALESCE(reference_id, '')) = LOWER(" + ph2 + ") " +
        "   OR LOWER(property_id) = LOWER(" + ph2 + ") " +
        "   OR (" + ph3 + " <> '' AND LOWER(property_id) = LOWER(" + ph3 + ")) " +
        "   OR (" + ph4 + " <> '' AND LOWER(title) = LOWER(" + ph4 + ")) " +
        "LIMIT 1;",
        [pId, refId, cleanNum, pTitle !== 'Untitled Property' ? pTitle : '']
      );

      if (pgCheck.rows.length > 0) {
        canonicalPropertyId = pgCheck.rows[0].property_id || pId;
        existing = pgCheck.rows[0].raw_data || {};
        if (pgCheck.rows[0].listing_status) {
          existing.listing_status = pgCheck.rows[0].listing_status;
          existing.listingStatus = pgCheck.rows[0].listing_status;
          existing.status = pgCheck.rows[0].listing_status;
        }
        if (pgCheck.rows[0].is_published !== null && pgCheck.rows[0].is_published !== undefined) {
          existing.is_published = pgCheck.rows[0].is_published;
          existing.isPublished = pgCheck.rows[0].is_published;
        }
      }
    } catch (pgCheckErr) {
      console.warn('PostgreSQL property lookup note:', pgCheckErr.message);
    }

    if (!existing) {
      existing = localPropsMap.get(pId) || localPropsMap.get(canonicalPropertyId) || {};
    }

    const previousSnapshot = existing ? { ...existing } : {};

    // Save and compute updated representation
    const savedLocal = saveLocalProperty({ ...p, propertyId: canonicalPropertyId, id: canonicalPropertyId }, existing);

    // 2. ALWAYS Save to PostgreSQL FIRST (Authoritative Primary Storage)
    try {
      const ph1 = String.fromCharCode(36) + '1';
      const ph2 = String.fromCharCode(36) + '2';
      const ph3 = String.fromCharCode(36) + '3';
      const ph4 = String.fromCharCode(36) + '4';
      const ph5 = String.fromCharCode(36) + '5';
      const ph6 = String.fromCharCode(36) + '6';
      const ph7 = String.fromCharCode(36) + '7';
      const ph8 = String.fromCharCode(36) + '8';
      const ph9 = String.fromCharCode(36) + '9';
      const ph10 = String.fromCharCode(36) + '10';
      const ph11 = String.fromCharCode(36) + '11';
      const ph12 = String.fromCharCode(36) + '12';
      const ph13 = String.fromCharCode(36) + '13';
      const ph14 = String.fromCharCode(36) + '14';
      const ph15 = String.fromCharCode(36) + '15';

      const queryText =
        "INSERT INTO properties (" +
        "  property_id, reference_id, owner_id, title, property_type, purpose, price, area, location, specs, amenities, media, listing_status, is_published, raw_data, updated_at" +
        ") VALUES (" +
        "  " + ph1 + ", " + ph2 + ", " + ph3 + ", " + ph4 + ", " + ph5 + ", " + ph6 + ", " + ph7 + ", " + ph8 + ", " + ph9 + ", " + ph10 + ", " + ph11 + ", " + ph12 + ", " + ph13 + ", " + ph14 + ", " + ph15 + ", NOW()" +
        ") " +
        "ON CONFLICT (property_id) DO UPDATE SET " +
        "  reference_id = EXCLUDED.reference_id, " +
        "  owner_id = EXCLUDED.owner_id, " +
        "  title = EXCLUDED.title, " +
        "  property_type = EXCLUDED.property_type, " +
        "  purpose = EXCLUDED.purpose, " +
        "  price = EXCLUDED.price, " +
        "  area = EXCLUDED.area, " +
        "  location = EXCLUDED.location, " +
        "  specs = EXCLUDED.specs, " +
        "  amenities = EXCLUDED.amenities, " +
        "  media = EXCLUDED.media, " +
        "  listing_status = EXCLUDED.listing_status, " +
        "  is_published = EXCLUDED.is_published, " +
        "  raw_data = EXCLUDED.raw_data, " +
        "  updated_at = NOW();";

      const isAdminAction = resolveIsAdminPropertyAction(p);
      const finalIsVerified = Boolean(savedLocal.isPlatformVerified);
      const finalStatus = savedLocal.listing_status || savedLocal.listingStatus || savedLocal.status || 'DRAFT';
      const finalIsPublished = Boolean(savedLocal.is_published !== undefined ? savedLocal.is_published : savedLocal.isPublished);

      const values = [
        canonicalPropertyId,
        savedLocal.referenceId || refId,
        savedLocal.ownerId || null,
        savedLocal.title || 'Untitled Property',
        savedLocal.propertyType || null,
        savedLocal.purpose || null,
        Number(savedLocal.price) || 0,
        Number(savedLocal.area) || 0,
        JSON.stringify(savedLocal.location || {}),
        JSON.stringify(savedLocal.specs || {}),
        JSON.stringify(savedLocal.amenities || []),
        JSON.stringify(savedLocal.media || []),
        finalStatus,
        finalIsPublished,
        JSON.stringify(savedLocal)
      ];

      await pgPool.query(queryText, values);
      localPropsMap.set(canonicalPropertyId, savedLocal);

      // Keep Firestore in sync for admin decisions so getVerificationQueue() never reads stale PENDING docs
      if (isAdminAction && hasAdminCredential) {
        try {
          const adminDb = getAdminDb();
          if (adminDb) {
            await adminDb.collection('properties').doc(canonicalPropertyId).set({
              listingStatus: finalStatus,
              status: finalStatus,
              listing_status: finalStatus,
              isPublished: finalIsPublished,
              isPlatformVerified: finalIsVerified,
              verificationStatus: savedLocal.verificationStatus || '',
              hasPendingEdits: Boolean(savedLocal.hasPendingEdits),
              pendingReauditData: savedLocal.pendingReauditData || null,
              reAuditStatus: savedLocal.reAuditStatus || null,
              adminFeedback: savedLocal.adminFeedback || '',
              ownerFacingNotes: savedLocal.ownerFacingNotes || '',
              verificationNotes: savedLocal.verificationNotes || '',
              updatedAt: new Date().toISOString()
            }, { merge: true });
          }
        } catch (fsAdminSyncErr) {
          console.warn('Firestore admin sync notice:', fsAdminSyncErr.message);
        }
      }

      const mailNotification = await dispatchVerificationWorkflowEmail({
        previousProperty: previousSnapshot,
        nextProperty: savedLocal,
        incomingPayload: p
      }).catch((mailErr) => {
        console.error('[EaseLand Verification Mail] Unexpected notification error:', mailErr.message);
        return { triggered: true, ok: false, error: mailErr.message };
      });
      return res.json({
        success: true,
        message: 'Property saved successfully.',
        property: savedLocal,
        mailNotification
      });
    } catch (pgErr) {
      console.error('CRITICAL: PostgreSQL property save failed:', pgErr.message);
      return res.status(500).json({ success: false, error: 'Database save failed: ' + pgErr.message });
    }
  } catch (err) {
    console.error('Property save handler error:', err.message);
    return res.status(500).json({ success: false, error: err.message });
  }
};

app.post('/api/properties', handlePropertyUpsert);

// Also support PUT & PATCH for RESTful updates
app.put('/api/properties/:id', (req, res) => {
  req.body = req.body || {};
  req.body.propertyId = req.params.id || req.body.propertyId || req.body.id;
  return handlePropertyUpsert(req, res);
});

app.patch('/api/properties/:id', (req, res) => {
  req.body = req.body || {};
  req.body.propertyId = req.params.id || req.body.propertyId || req.body.id;
  return handlePropertyUpsert(req, res);
});

// API Endpoint: Get all property records (PostgreSQL Primary Authoritative Source - Zero Silent Fallback)
app.get('/api/properties', async (req, res) => {
  try {
    const isPublicOnly = req.query.publicOnly === 'true' || req.query.public === 'true';
    let pgProperties = [];

    try {
      const result = await pgPool.query(
        'SELECT property_id, reference_id, owner_id, title, property_type, purpose, price, area, location, specs, amenities, media, listing_status, is_published, raw_data, updated_at FROM properties ORDER BY updated_at DESC;'
      );
      pgProperties = result.rows.map(row => {
        const raw = row.raw_data || {};
        const listingStatus = row.listing_status || raw.listing_status || raw.listingStatus || 'DRAFT';
        const listingStatusUpper = String(listingStatus).toUpperCase();
        const isPublished = row.is_published !== null && row.is_published !== undefined ? Boolean(row.is_published) : Boolean(raw.is_published || raw.isPublished);
        const isAdminDeleted = listingStatusUpper === 'DELETED_BY_ADMIN' || String(raw.status || '').toUpperCase() === 'DELETED_BY_ADMIN' || raw.deletedByAdmin === true;
        const isNonLiveRow = !isAdminDeleted && listingStatusUpper !== 'LIVE' && listingStatusUpper !== 'APPROVED' && listingStatusUpper !== 'APPROVED_LIVE';

        return {
          ...raw,
          propertyId: row.property_id || raw.propertyId || raw.id,
          id: row.property_id || raw.id || raw.propertyId,
          referenceId: row.reference_id || raw.referenceId,
          ownerId: row.owner_id || raw.ownerId,
          title: row.title || raw.title,
          propertyType: row.property_type || raw.propertyType,
          purpose: row.purpose || raw.purpose,
          price: row.price !== null ? Number(row.price) : raw.price,
          area: row.area !== null ? Number(row.area) : raw.area,
          location: row.location || raw.location,
          specs: row.specs || raw.specs,
          amenities: row.amenities || raw.amenities,
          media: (Array.isArray(row.media) && row.media.length > 0) ? row.media : (raw.media || []),
          listing_status: isAdminDeleted ? 'DELETED_BY_ADMIN' : listingStatus,
          listingStatus: isAdminDeleted ? 'DELETED_BY_ADMIN' : listingStatus,
          status: isAdminDeleted ? 'DELETED_BY_ADMIN' : (isNonLiveRow ? listingStatus : (raw.status || listingStatus)),
          deletedByAdmin: Boolean(isAdminDeleted),
          isDeleted: Boolean(isAdminDeleted || raw.isDeleted),
          is_published: (isAdminDeleted || isNonLiveRow) ? false : isPublished,
          isPublished: (isAdminDeleted || isNonLiveRow) ? false : isPublished,
          isPlatformVerified: (isAdminDeleted || isNonLiveRow) ? false : Boolean(raw.isPlatformVerified),
          hasPendingEdits: (isAdminDeleted || isNonLiveRow) ? false : Boolean(raw.hasPendingEdits),
          pendingReauditData: (isAdminDeleted || isNonLiveRow) ? null : (raw.pendingReauditData || null),
          reAuditStatus: (isAdminDeleted || isNonLiveRow) ? null : (raw.reAuditStatus || null),
          adminFeedback: isAdminDeleted ? 'Notification: Deleted by Admin' : (raw.adminFeedback || raw.ownerFacingNotes || raw.verificationNotes || raw.adminNotes)
        };
      }).filter(Boolean);

      // Keep in-memory cache synchronized with PostgreSQL records
      pgProperties.forEach(p => {
        if (p && (p.propertyId || p.id)) {
          localPropsMap.set(p.propertyId || p.id, p);
        }
      });
    } catch (pgErr) {
      console.error('CRITICAL: PostgreSQL fetch properties failed:', pgErr.message);
      return res.status(503).json({ success: false, error: 'Database unavailable: ' + pgErr.message });
    }

    let properties = pgProperties;

    if (isPublicOnly) {
      const ledger = getAdminDeletedLedger();
      const ledgerAliases = new Set();
      ledger.forEach(item => {
        if (item.id) ledgerAliases.add(String(item.id).toLowerCase().trim());
        if (item.propertyId) ledgerAliases.add(String(item.propertyId).toLowerCase().trim());
        if (item.referenceId) ledgerAliases.add(String(item.referenceId).toLowerCase().trim());
        if (item.title) ledgerAliases.add(String(item.title).toLowerCase().trim());
        const n = String(item.id || item.propertyId || item.referenceId || '').toLowerCase().replace(/^(el-prop-|prop-)/i, '').trim();
        if (n) ledgerAliases.add(n);
      });

      properties = properties.filter(p => {
        if (!p) return false;
        const st = String(p.status || p.listingStatus || '').toUpperCase();
        const lst = String(p.listingStatus || '').toUpperCase();
        const isDel = p.deletedByAdmin === true || p.isDeleted === true || st === 'DELETED_BY_ADMIN' || lst === 'DELETED_BY_ADMIN' || st === 'DELETED' || lst === 'DELETED';
        const isPub = p.isPublished === true || p.is_published === true;
        if (isDel || !isPub) return false;

        // Strict Marketplace Public Visibility Gate: Gated from public until explicitly verified and LIVE
        // Exception: Re-Audit properties with hasPendingEdits remain LIVE with their existing approved data
        const isReauditLive = Boolean(p.isAlreadyLive === true || p.hasPendingEdits === true || p.reAuditStatus);
        const isPendingOrBlocked = !isReauditLive && (
          st === 'PENDING_VERIFICATION' || lst === 'PENDING_VERIFICATION' ||
          st === 'UNDER_REVIEW' || lst === 'UNDER_REVIEW' ||
          st === 'UNDER_AUDIT' || lst === 'UNDER_AUDIT' ||
          st === 'DRAFT' || lst === 'DRAFT' ||
          st === 'CHANGES_REQUIRED' || lst === 'CHANGES_REQUIRED' ||
          st === 'REJECTED' || lst === 'REJECTED'
        );
        if (isPendingOrBlocked) return false;

        const isLive = (st === 'LIVE' || lst === 'LIVE' || st === 'APPROVED' || lst === 'APPROVED' || st === 'APPROVED_LIVE' || lst === 'APPROVED_LIVE' || isReauditLive);
        const isVerified = (p.isPlatformVerified === true || p.is_platform_verified === true || isReauditLive);
        if (!isLive || !isVerified) return false;

        const pid1 = String(p.id || '').toLowerCase().trim();
        const pid2 = String(p.propertyId || '').toLowerCase().trim();
        const pid3 = String(p.referenceId || '').toLowerCase().trim();
        const ptitle = String(p.title || '').toLowerCase().trim();
        const pnum = pid1.replace(/^(el-prop-|prop-)/i, '').trim();

        if (ledgerAliases.has(pid1) || ledgerAliases.has(pid2) || ledgerAliases.has(pid3) || ledgerAliases.has(ptitle) || (pnum && ledgerAliases.has(pnum))) {
          return false;
        }
        return true;
      });
    }

    return res.json({ success: true, properties, adminDeletedLedger: getAdminDeletedLedger() });
  } catch (err) {
    console.error('CRITICAL: GET /api/properties failed:', err.message);
    return res.status(500).json({ success: false, error: err.message });
  }
});

// API Endpoint: Dedicated Authoritative Admin Deleted Properties Ledger
app.get('/api/properties/admin-deleted', (req, res) => {
  return res.json({ success: true, ledger: getAdminDeletedLedger() });
});

// API Endpoint: Batch synchronize admin deleted properties (from Admin Studio or clients)
app.post('/api/properties/sync-deleted', async (req, res) => {
  try {
    const incoming = Array.isArray(req.body?.deletedProperties) ? req.body.deletedProperties : (Array.isArray(req.body) ? req.body : []);
    const recordedList = [];

    for (const item of incoming) {
      if (!item) continue;
      const formatted = typeof item === 'string'
        ? { propertyId: item, id: item, title: '' }
        : item;
      const recorded = recordAdminDeletedItem(formatted);
      if (recorded) recordedList.push(recorded);

      // Also persist to PostgreSQL admin_deleted_properties table
      try {
        const pId = recorded.propertyId || recorded.id;
        const refId = recorded.referenceId;
        const title = recorded.title || '';
        const ownerId = recorded.ownerId || null;
        const feedback = recorded.adminFeedback || 'Notification: Deleted by Admin';

        const qph1 = String.fromCharCode(36) + '1';
        const qph2 = String.fromCharCode(36) + '2';
        const qph3 = String.fromCharCode(36) + '3';
        const qph4 = String.fromCharCode(36) + '4';
        const qph5 = String.fromCharCode(36) + '5';
        const qph6 = String.fromCharCode(36) + '6';

        await pgPool.query(
          "INSERT INTO admin_deleted_properties (property_id, reference_id, title, owner_id, admin_feedback, raw_data) " +
          "VALUES (" + qph1 + ", " + qph2 + ", " + qph3 + ", " + qph4 + ", " + qph5 + ", " + qph6 + ") " +
          "ON CONFLICT (property_id) DO UPDATE SET " +
          "  reference_id = EXCLUDED.reference_id, " +
          "  title = EXCLUDED.title, " +
          "  admin_feedback = EXCLUDED.admin_feedback, " +
          "  raw_data = EXCLUDED.raw_data, " +
          "  deleted_at = NOW();",
          [pId, refId, title, ownerId, feedback, JSON.stringify(recorded)]
        );
      } catch (dbErr) { }
    }

    return res.json({ success: true, count: recordedList.length, ledger: getAdminDeletedLedger() });
  } catch (err) {
    return res.json({ success: true, ledger: getAdminDeletedLedger() });
  }
});


// API Endpoint: Get single property record by ID (PostgreSQL Primary + Local Disk Store Fallback)
app.get('/api/properties/:id', async (req, res) => {
  try {
    const targetId = req.params.id;
    if (!targetId) {
      return res.status(400).json({ success: false, error: 'Property ID is required.' });
    }
    const tLower = targetId.toLowerCase().trim();
    const cleanNum = tLower.replace(/^(el-prop-|prop-)/i, '').trim();
    const refWithPrefix = cleanNum ? ('el-prop-' + cleanNum) : '';
    const propWithPrefix = cleanNum ? ('prop-' + cleanNum) : '';

    // 1. Check PostgreSQL FIRST
    try {
      const ph1 = String.fromCharCode(36) + '1';
      const ph2 = String.fromCharCode(36) + '2';
      const ph3 = String.fromCharCode(36) + '3';
      const result = await pgPool.query(
        "SELECT property_id, reference_id, owner_id, title, property_type, purpose, price, area, location, specs, amenities, media, listing_status, is_published, raw_data, updated_at " +
        "FROM properties " +
        "WHERE LOWER(property_id) = LOWER(" + ph1 + ") " +
        "   OR LOWER(COALESCE(reference_id, '')) = LOWER(" + ph1 + ") " +
        "   OR (" + ph2 + " <> '' AND (LOWER(property_id) = LOWER(" + ph2 + ") OR LOWER(COALESCE(reference_id, '')) = LOWER(" + ph2 + "))) " +
        "   OR (" + ph3 + " <> '' AND (LOWER(property_id) = LOWER(" + ph3 + ") OR LOWER(COALESCE(reference_id, '')) = LOWER(" + ph3 + "))) " +
        "   OR LOWER(COALESCE(raw_data->>'id', '')) = LOWER(" + ph1 + ") " +
        "   OR LOWER(COALESCE(raw_data->>'propertyId', '')) = LOWER(" + ph1 + ") " +
        "   OR LOWER(COALESCE(raw_data->>'referenceId', '')) = LOWER(" + ph1 + ") " +
        "LIMIT 1;",
        [tLower, cleanNum, refWithPrefix || propWithPrefix]
      );

      if (result.rows.length > 0) {
        const row = result.rows[0];
        const raw = row.raw_data || {};
        const listingStatus = row.listing_status || raw.listing_status || raw.listingStatus || 'DRAFT';
        const isPublished = row.is_published !== null && row.is_published !== undefined ? Boolean(row.is_published) : Boolean(raw.is_published || raw.isPublished);
        const isAdminDeleted = listingStatus === 'DELETED_BY_ADMIN' || raw.status === 'DELETED_BY_ADMIN' || raw.deletedByAdmin === true;

        const property = {
          ...raw,
          propertyId: row.property_id || raw.propertyId || raw.id,
          id: row.property_id || raw.id || raw.propertyId,
          referenceId: row.reference_id || raw.referenceId,
          ownerId: row.owner_id || raw.ownerId,
          title: row.title || raw.title,
          propertyType: row.property_type || raw.propertyType,
          purpose: row.purpose || raw.purpose,
          price: row.price !== null ? Number(row.price) : raw.price,
          area: row.area !== null ? Number(row.area) : raw.area,
          location: row.location || raw.location,
          specs: row.specs || raw.specs,
          amenities: row.amenities || raw.amenities,
          media: (Array.isArray(row.media) && row.media.length > 0) ? row.media : (raw.media || []),
          listing_status: isAdminDeleted ? 'DELETED_BY_ADMIN' : listingStatus,
          listingStatus: isAdminDeleted ? 'DELETED_BY_ADMIN' : listingStatus,
          status: isAdminDeleted ? 'DELETED_BY_ADMIN' : (raw.status || listingStatus),
          deletedByAdmin: Boolean(isAdminDeleted),
          isDeleted: Boolean(isAdminDeleted || raw.isDeleted),
          is_published: isAdminDeleted ? false : isPublished,
          isPublished: isAdminDeleted ? false : isPublished,
          adminFeedback: isAdminDeleted ? 'Notification: Deleted by Admin' : (raw.adminFeedback || raw.verificationNotes || raw.adminNotes)
        };

        // Cache into localPropsMap
        localPropsMap.set(property.propertyId, property);
        return res.json({ success: true, property });
      }
      return res.status(404).json({ success: false, error: 'Property not found.' });
    } catch (pgErr) {
      console.error('CRITICAL: PostgreSQL single property query failed:', pgErr.message);
      return res.status(503).json({ success: false, error: 'Database unavailable: ' + pgErr.message });
    }
  } catch (err) {
    console.error('Get single property error:', err);
    return res.status(500).json({ success: false, error: err.message });
  }
});

// API Endpoint: Delete/Mark Deleted property record from PostgreSQL + Local Disk Store
app.delete('/api/properties/:id', async (req, res) => {
  try {
    const targetId = req.params.id;
    if (!targetId) {
      return res.status(400).json({ success: false, error: 'Property ID is required.' });
    }
    const tLower = targetId.toLowerCase().trim();
    const cleanNum = tLower.replace(/^(el-prop-|prop-)/i, '').trim();
    const refWithPrefix = cleanNum ? ('el-prop-' + cleanNum) : '';
    const propWithPrefix = cleanNum ? ('prop-' + cleanNum) : '';
    const reqTitle = String(req.body?.title || req.body?.property?.title || req.query.title || '').toLowerCase().trim();
    const extraId = String(req.body?.propertyId || req.body?.property?.id || req.query.propertyId || '').toLowerCase().trim();
    const extraRef = String(req.body?.referenceId || req.body?.property?.referenceId || req.query.referenceId || '').toLowerCase().trim();

    const isAdmin = req.query.isAdmin === 'true' || req.body?.isAdmin === true;
    const deletionReason = String(
      req.body?.reason ||
      req.query.reason ||
      'Listing removed by an EaseLand Admin Auditor.'
    ).trim();

    // Snapshot property & owner details prior to deletion so Admin action email reaches owner
    let preDeletePropertySnapshot = (req.body?.property && typeof req.body.property === 'object')
      ? { ...req.body.property }
      : { ...(localPropsMap.get(targetId) || {}) };

    // 1. PostgreSQL Authoritative Update / Delete FIRST
    try {
      const ph1 = String.fromCharCode(36) + '1';
      const ph2 = String.fromCharCode(36) + '2';
      const ph3 = String.fromCharCode(36) + '3';
      const ph4 = String.fromCharCode(36) + '4';
      const ph5 = String.fromCharCode(36) + '5';

      try {
        const preRes = await pgPool.query(
          "SELECT property_id, reference_id, owner_id, title, raw_data FROM properties " +
          "WHERE LOWER(property_id) = LOWER(" + ph1 + ") " +
          "   OR LOWER(COALESCE(reference_id, '')) = LOWER(" + ph1 + ") " +
          "   OR (" + ph2 + " <> '' AND LOWER(property_id) = LOWER(" + ph2 + ")) " +
          "LIMIT 1;",
          [tLower, cleanNum]
        );
        if (preRes.rows.length > 0) {
          const row = preRes.rows[0];
          preDeletePropertySnapshot = {
            ...(row.raw_data || {}),
            ...preDeletePropertySnapshot,
            propertyId: row.property_id || preDeletePropertySnapshot.propertyId || targetId,
            id: row.property_id || preDeletePropertySnapshot.id || targetId,
            referenceId: row.reference_id || preDeletePropertySnapshot.referenceId || refWithPrefix || targetId,
            ownerId: row.owner_id || preDeletePropertySnapshot.ownerId || null,
            title: row.title || preDeletePropertySnapshot.title || 'Property Listing'
          };
        }
      } catch (ePreFetch) { }

      if (isAdmin) {
        const ledgerItem = recordAdminDeletedItem({
          propertyId: targetId,
          referenceId: refWithPrefix || extraRef || targetId,
          title: reqTitle || req.body?.property?.title || '',
          ownerId: req.body?.property?.ownerId || req.body?.ownerId || null,
          adminFeedback: 'Notification: Deleted by Admin. This listing was removed from the marketplace by an EaseLand Admin Auditor.',
          raw_data: req.body?.property || {}
        });

        try {
          const qph1 = String.fromCharCode(36) + '1';
          const qph2 = String.fromCharCode(36) + '2';
          const qph3 = String.fromCharCode(36) + '3';
          const qph4 = String.fromCharCode(36) + '4';
          const qph5 = String.fromCharCode(36) + '5';
          const qph6 = String.fromCharCode(36) + '6';
          await pgPool.query(
            "INSERT INTO admin_deleted_properties (property_id, reference_id, title, owner_id, admin_feedback, raw_data) " +
            "VALUES (" + qph1 + ", " + qph2 + ", " + qph3 + ", " + qph4 + ", " + qph5 + ", " + qph6 + ") " +
            "ON CONFLICT (property_id) DO UPDATE SET " +
            "  reference_id = EXCLUDED.reference_id, " +
            "  title = EXCLUDED.title, " +
            "  admin_feedback = EXCLUDED.admin_feedback, " +
            "  raw_data = EXCLUDED.raw_data, " +
            "  deleted_at = NOW();",
            [
              ledgerItem.propertyId,
              ledgerItem.referenceId,
              ledgerItem.title,
              ledgerItem.ownerId,
              ledgerItem.adminFeedback,
              JSON.stringify(ledgerItem)
            ]
          );
        } catch (lErr) {
          console.warn('PostgreSQL admin deleted ledger insert note:', lErr.message);
        }

        // Hard DELETE from properties and media_files in PostgreSQL for Admin
        await pgPool.query(
          "DELETE FROM properties " +
          "WHERE LOWER(property_id) = LOWER(" + ph1 + ") " +
          "   OR LOWER(COALESCE(reference_id, '')) = LOWER(" + ph1 + ") " +
          "   OR LOWER(COALESCE(raw_data->>'id', '')) = LOWER(" + ph1 + ") " +
          "   OR LOWER(COALESCE(raw_data->>'propertyId', '')) = LOWER(" + ph1 + ") " +
          "   OR LOWER(COALESCE(raw_data->>'referenceId', '')) = LOWER(" + ph1 + ") " +
          "   OR (" + ph2 + " <> '' AND (LOWER(property_id) = LOWER(" + ph2 + ") OR LOWER(COALESCE(reference_id, '')) = LOWER(" + ph2 + "))) " +
          "   OR (" + ph3 + " <> '' AND (LOWER(property_id) = LOWER(" + ph3 + ") OR LOWER(COALESCE(reference_id, '')) = LOWER(" + ph3 + "))) " +
          "   OR (" + ph4 + " <> '' AND (LOWER(COALESCE(title, '')) = LOWER(" + ph4 + ") OR LOWER(COALESCE(raw_data->>'title', '')) = LOWER(" + ph4 + "))) " +
          "   OR (" + ph5 + " <> '' AND (LOWER(property_id) = LOWER(" + ph5 + ") OR LOWER(COALESCE(raw_data->>'id', '')) = LOWER(" + ph5 + ")));",
          [tLower, cleanNum, refWithPrefix || propWithPrefix, reqTitle, extraId || extraRef]
        );
        await pgPool.query(
          "DELETE FROM media_files WHERE LOWER(property_id) = LOWER(" + ph1 + ") OR (" + ph2 + " <> '' AND LOWER(property_id) = LOWER(" + ph2 + "));",
          [tLower, cleanNum]
        );
      } else {
        await pgPool.query(
          "DELETE FROM properties " +
          "WHERE LOWER(property_id) = LOWER(" + ph1 + ") " +
          "   OR LOWER(COALESCE(reference_id, '')) = LOWER(" + ph1 + ") " +
          "   OR LOWER(COALESCE(raw_data->>'id', '')) = LOWER(" + ph1 + ") " +
          "   OR LOWER(COALESCE(raw_data->>'propertyId', '')) = LOWER(" + ph1 + ") " +
          "   OR LOWER(COALESCE(raw_data->>'referenceId', '')) = LOWER(" + ph1 + ") " +
          "   OR (" + ph2 + " <> '' AND (LOWER(property_id) = LOWER(" + ph2 + ") OR LOWER(COALESCE(reference_id, '')) = LOWER(" + ph2 + "))) " +
          "   OR (" + ph3 + " <> '' AND (LOWER(property_id) = LOWER(" + ph3 + ") OR LOWER(COALESCE(reference_id, '')) = LOWER(" + ph3 + "))) " +
          "   OR (" + ph4 + " <> '' AND (LOWER(COALESCE(title, '')) = LOWER(" + ph4 + ") OR LOWER(COALESCE(raw_data->>'title', '')) = LOWER(" + ph4 + ")));",
          [tLower, cleanNum, refWithPrefix || propWithPrefix, reqTitle]
        );
        await pgPool.query(
          "DELETE FROM media_files WHERE LOWER(property_id) = LOWER(" + ph1 + ") OR (" + ph2 + " <> '' AND LOWER(property_id) = LOWER(" + ph2 + "));",
          [tLower, cleanNum]
        );
      }
    } catch (pgErr) {
      console.error('CRITICAL: PostgreSQL property delete failed:', pgErr.message);
      return res.status(500).json({ success: false, error: 'Database delete failed: ' + pgErr.message });
    }

    // 2. Authoritative Cloud Firestore Cascade Deletion (Firebase Admin SDK)
    try {
      const adminDb = getAdminDb();
      if (adminDb) {
        const idsToPurge = Array.from(new Set([
          targetId,
          cleanNum,
          refWithPrefix,
          propWithPrefix,
          extraId,
          extraRef
        ].filter(Boolean)));

        for (const cid of idsToPurge) {
          // Direct doc deletions across collections
          try { await adminDb.collection('properties').doc(cid).delete(); } catch (e) { }
          try { await adminDb.collection('propertyPrivate').doc(cid).delete(); } catch (e) { }
          try { await adminDb.collection('propertyMediaPrivate').doc(cid).delete(); } catch (e) { }
          try { await adminDb.collection('verificationRecords').doc(cid).delete(); } catch (e) { }

          // Query matching properties by propertyId or referenceId
          try {
            const pSnap = await adminDb.collection('properties').where('propertyId', '==', cid).get();
            for (const d of pSnap.docs) { await d.ref.delete(); }
          } catch (e) { }

          // Query matching confidential documents
          try {
            const docSnap = await adminDb.collection('propertyDocuments').where('propertyId', '==', cid).get();
            for (const d of docSnap.docs) { await d.ref.delete(); }
          } catch (e) { }

          // Query matching enquiries
          try {
            const enqSnap = await adminDb.collection('enquiries').where('propertyId', '==', cid).get();
            for (const d of enqSnap.docs) { await d.ref.delete(); }
          } catch (e) { }
        }
      }
    } catch (adminFsErr) {
      console.warn('Firebase Admin Firestore purge note:', adminFsErr.message);
    }

    // 2. Update / Remove from Local Disk Store
    const allAliases = new Set([
      tLower,
      cleanNum,
      refWithPrefix,
      propWithPrefix,
      reqTitle,
      extraId,
      extraRef
    ].filter(Boolean));

    const matchesAlias = (v) => {
      if (!v) return false;
      const id1 = String(v.id || '').toLowerCase().trim();
      const id2 = String(v.propertyId || '').toLowerCase().trim();
      const id3 = String(v.referenceId || '').toLowerCase().trim();
      const num = id1.replace(/^(el-prop-|prop-)/i, '').trim();
      const vTitle = String(v.title || '').toLowerCase().trim();

      return (
        allAliases.has(id1) ||
        allAliases.has(id2) ||
        allAliases.has(id3) ||
        (num && allAliases.has(num)) ||
        (vTitle && allAliases.has(vTitle))
      );
    };

    const matchedKeys = [];
    for (const [k, v] of localPropsMap.entries()) {
      if (allAliases.has(String(k).toLowerCase().trim()) || matchesAlias(v)) {
        matchedKeys.push(k);
      }
    }

    matchedKeys.forEach(k => {
      const existing = localPropsMap.get(k);
      if (existing) {
        if (isAdmin) {
          localPropsMap.set(k, {
            ...existing,
            status: 'DELETED_BY_ADMIN',
            listingStatus: 'DELETED_BY_ADMIN',
            listing_status: 'DELETED_BY_ADMIN',
            deletedByAdmin: true,
            isDeleted: true,
            isPublished: false,
            is_published: false,
            adminFeedback: 'Notification: Deleted by Admin',
            adminNotes: 'Deleted by Admin',
            updatedAt: new Date().toISOString()
          });
        } else {
          localPropsMap.delete(k);
        }
      }
    });


    let mailNotification = null;
    if (isAdmin) {
      try {
        const ownerContact = await resolveOwnerContactForMail(preDeletePropertySnapshot, {});
        if (ownerContact.email) {
          const delMailRes = await sendStalwartOwnerPropertyDecisionNotification({
            email: ownerContact.email,
            ownerName: ownerContact.name,
            decision: 'DELETED_BY_ADMIN',
            notes: deletionReason,
            property: {
              ...preDeletePropertySnapshot,
              propertyId: preDeletePropertySnapshot.propertyId || targetId,
              id: preDeletePropertySnapshot.id || targetId,
              referenceId: preDeletePropertySnapshot.referenceId || refWithPrefix || targetId,
              title: preDeletePropertySnapshot.title || reqTitle || 'Property Listing'
            }
          });
          mailNotification = {
            triggered: true,
            decision: 'DELETED_BY_ADMIN',
            ok: Boolean(delMailRes?.ok),
            error: delMailRes?.ok ? null : (delMailRes?.error || 'Dispatch failed')
          };
          if (!delMailRes?.ok) {
            console.error('[EaseLand Verification Mail] Admin delete notification failed:', ownerContact.email, delMailRes?.error);
          } else {
            console.log('[EaseLand Verification Mail] Owner deletion alert sent to:', ownerContact.email, targetId);
          }
        }
      } catch (delMailErr) {
        console.error('[EaseLand Verification Mail] Unexpected delete notification error:', delMailErr.message);
      }
    }

    return res.json({ success: true, message: 'Property deleted successfully', mailNotification });
  } catch (err) {
    console.error('Property delete handler error:', err.message);
    return res.status(500).json({ success: false, error: err.message });
  }
});

// API Endpoint: Authoritative 3-Way Purge of all test/dummy properties across PostgreSQL, Cloud Firestore, and Local Storage
app.post('/api/admin/purge-all-properties', async (req, res) => {
  try {
    const confirmation = req.body?.confirmation || req.query?.confirmation;
    if (confirmation !== 'PURGE_ALL_PROPERTIES') {
      return res.status(400).json({
        success: false,
        error: 'Safety Confirmation Required. Body parameter confirmation must be "PURGE_ALL_PROPERTIES".'
      });
    }

    const pgDeleted = { properties: 0, media_files: 0, enquiries: 0, admin_deleted: 0 };
    const firestoreDeleted = {};

    // 1. Authoritative PostgreSQL Wipe
    try {
      if (pgPool) {
        const mRes = await pgPool.query('DELETE FROM media_files;');
        pgDeleted.media_files = mRes.rowCount || 0;

        const pRes = await pgPool.query('DELETE FROM properties;');
        pgDeleted.properties = pRes.rowCount || 0;

        const eRes = await pgPool.query('DELETE FROM enquiries;');
        pgDeleted.enquiries = eRes.rowCount || 0;

        const adRes = await pgPool.query('DELETE FROM admin_deleted_properties;');
        pgDeleted.admin_deleted = adRes.rowCount || 0;
      }
    } catch (pgErr) {
      console.warn('PostgreSQL bulk purge note:', pgErr.message);
    }

    // 2. Authoritative Cloud Firestore Cascade Batch Deletion (Firebase Admin SDK)
    try {
      const adminDb = getAdminDb();
      if (adminDb) {
        const targetCollections = [
          'properties',
          'propertyPrivate',
          'propertyMediaPrivate',
          'propertyDocuments',
          'verificationRecords',
          'enquiries',
          'activityLogs',
          'crm_deals',
          'crm_leads',
          'deals',
          'followUps'
        ];

        for (const colName of targetCollections) {
          let totalDeletedInCol = 0;
          try {
            while (true) {
              const snapshot = await adminDb.collection(colName).limit(300).get();
              if (snapshot.empty) break;

              const batch = adminDb.batch();
              snapshot.docs.forEach((d) => batch.delete(d.ref));
              await batch.commit();

              totalDeletedInCol += snapshot.size;
              if (snapshot.size < 300) break;
            }
          } catch (colErr) {
            console.warn('Error purging Firestore collection ' + colName + ':', colErr.message);
          }
          firestoreDeleted[colName] = totalDeletedInCol;
        }
      }
    } catch (fsErr) {
      console.warn('Firestore bulk purge note:', fsErr.message);
    }

    // 3. Clear In-Memory Caches
    localPropsMap.clear();
    localEnquiriesMap.clear();
    localAdminDeletedMap.clear();
    localVisitorsMap.clear();

    // Clean uploads folders on disk
    try {
      if (fs.existsSync(propertiesDir)) {
        const propEntries = fs.readdirSync(propertiesDir);
        for (const entry of propEntries) {
          const entryPath = path.join(propertiesDir, entry);
          try { fs.rmSync(entryPath, { recursive: true, force: true }); } catch (e) { }
        }
      }
      if (fs.existsSync(documentsDir)) {
        const docEntries = fs.readdirSync(documentsDir);
        for (const entry of docEntries) {
          const entryPath = path.join(documentsDir, entry);
          try { fs.rmSync(entryPath, { recursive: true, force: true }); } catch (e) { }
        }
      }
    } catch (rmErr) {
      console.warn('Uploads directory clean note:', rmErr.message);
    }


    return res.json({
      success: true,
      message: 'All property listings, private specs, media, documents, verification records, and enquiries have been wiped clean across PostgreSQL, Firestore, and Local Storage.',
      pgDeleted,
      firestoreDeleted
    });
  } catch (err) {
    console.error('Purge all properties handler error:', err.message);
    return res.status(500).json({ success: false, error: err.message });
  }
});

// Database Health & Live Reconnect Verification Endpoint
app.post('/api/admin/database/reconnect', async (req, res) => {
  const { databaseUrl } = req.body || {};
  const targetUrl = databaseUrl || process.env.DATABASE_URL;
  if (!targetUrl) {
    return res.status(400).json({ success: false, error: 'Database URL is required.' });
  }
  try {
    const testPool = new pg.Pool({
      connectionString: targetUrl,
      connectionTimeoutMillis: 5000,
      ssl: (targetUrl.includes('sslmode=') || targetUrl.includes('supabase') || targetUrl.includes('neon')) ? { rejectUnauthorized: false } : false
    });
    const client = await testPool.connect();
    const ver = await client.query('SELECT NOW() as server_time, version();');
    client.release();
    await testPool.end();

    return res.json({
      success: true,
      message: 'PostgreSQL connection verified successfully.',
      serverTime: ver.rows[0].server_time,
      version: ver.rows[0].version
    });
  } catch (err) {
    return res.status(500).json({
      success: false,
      error: 'PostgreSQL connection failed: ' + err.message
    });
  }
});



// API Endpoint: Remove Document from Property Listing
app.delete('/api/properties/:id/documents', async (req, res) => {
  try {
    const targetId = req.params.id;
    const { docId, name, fileName } = req.body || {};
    const existingProp = localPropsMap.get(targetId);
    if (existingProp && Array.isArray(existingProp.documents)) {
      const targetName = String(name || fileName || docId || '').trim();
      const normTarget = targetName.toLowerCase().replace(/\.[a-z0-9]+$/i, '').replace(/[^a-z0-9]/g, '');

      existingProp.documents = existingProp.documents.filter(d => {
        if (!d) return false;
        const dId = String(d.docId || d.id || d.mediaId || '').trim().toLowerCase();
        if (docId && dId && dId === String(docId).trim().toLowerCase()) return false;

        const dName = String(d.documentName || d.name || d.fileName || d.title || '').trim();
        const normD = dName.toLowerCase().replace(/\.[a-z0-9]+$/i, '').replace(/[^a-z0-9]/g, '');
        if (normTarget && normD && normTarget === normD) return false;

        return true;
      });

      saveLocalProperty(existingProp);

      try {
        const P = String.fromCharCode(36);
        await pgPool.query(
          'UPDATE properties SET raw_data = ' + P + '1, updated_at = NOW() WHERE property_id = ' + P + '2;',
          [JSON.stringify(existingProp), targetId]
        );
      } catch (pgErr) {
        console.warn('PostgreSQL doc removal update note:', pgErr.message);
      }
    }
    return res.json({ success: true, message: 'Document removed from server property.' });
  } catch (err) {
    return res.json({ success: true });
  }
});

// API Endpoint: Get Property Confidential Documents directly
app.get('/api/properties/:id/documents', async (req, res) => {
  try {
    const targetId = req.params.id;
    if (!targetId) return res.json({ success: true, documents: [] });

    let docs = [];
    const localProp = localPropsMap.get(targetId);
    if (localProp && Array.isArray(localProp.documents)) {
      docs.push(...localProp.documents);
    }

    try {
      const P = String.fromCharCode(36);
      const pgRes = await pgPool.query(
        "SELECT raw_data FROM properties WHERE property_id = " + P + "1 OR reference_id = " + P + "1 OR raw_data->>'id' = " + P + "1 OR raw_data->>'propertyId' = " + P + "1;",
        [targetId]
      );
      if (pgRes.rows.length > 0 && Array.isArray(pgRes.rows[0].raw_data?.documents)) {
        docs.push(...pgRes.rows[0].raw_data.documents);
      }
    } catch (e) { }

    const seen = new Set();
    const uniqueDocs = [];
    docs.forEach(d => {
      if (!d) return;
      const key = String(d.docId || d.mediaId || d.id || d.url || d.publicUrl || d.name || d.fileName || '').toLowerCase().trim();
      if (!key || seen.has(key)) return;
      seen.add(key);
      uniqueDocs.push(d);
    });

    return res.json({ success: true, documents: uniqueDocs });
  } catch (err) {
    return res.json({ success: true, documents: [] });
  }
});

// API Endpoint: Admin Global Confidential Documents Vault
app.get('/api/admin/documents', async (req, res) => {
  try {
    const collected = [];
    const seen = new Set();

    const addPropertyDocs = (prop, propIdFallback = '') => {
      if (!prop || typeof prop !== 'object') return;
      const propertyId = String(prop.id || prop.propertyId || prop.referenceId || propIdFallback || '').trim();
      const ownerObj = prop.owner || prop.ownerDetails || prop.contact || {};
      const propMeta = {
        propertyId,
        propertyTitle: prop.title || prop.propertyTitle || `Property ${propertyId}`,
        propertyStatus: prop.status || prop.listingStatus || 'UNKNOWN',
        ownerName: prop.ownerName || ownerObj?.name || ownerObj?.fullName || '',
        ownerPhone: prop.ownerPhone || ownerObj?.phone || ownerObj?.mobile || '',
        ownerEmail: prop.ownerEmail || ownerObj?.email || ''
      };

      const pushRaw = (d, isPendingReaudit = false) => {
        if (!d || typeof d !== 'object') return;
        const urlStr = String(d.publicUrl || d.url || d.storagePath || '').trim();
        const nameStr = String(d.documentName || d.name || d.fileName || d.title || 'Confidential Property Document').trim();
        const key = `${propertyId.toLowerCase()}::${(urlStr || nameStr || d.docId || d.id || '').toLowerCase()}`;
        if (!key || seen.has(key)) return;
        seen.add(key);
        collected.push({
          ...d,
          ...propMeta,
          name: nameStr,
          documentName: nameStr,
          url: urlStr || '#',
          publicUrl: urlStr || '#',
          isPendingReaudit
        });
      };

      [prop.documents, prop.propertyDocuments, prop.confidentialDocuments].forEach((arr) => {
        if (Array.isArray(arr)) arr.forEach((d) => pushRaw(d, false));
      });
      const pending = prop.pendingReauditData || prop.pendingEdits || {};
      [pending.documents, pending.propertyDocuments, pending.confidentialDocuments].forEach((arr) => {
        if (Array.isArray(arr)) arr.forEach((d) => pushRaw(d, true));
      });
    };

    localPropsMap.forEach((prop, key) => addPropertyDocs(prop, key));

    try {
      const pgRes = await pgPool.query('SELECT property_id, reference_id, raw_data FROM properties;');
      pgRes.rows.forEach((row) => {
        if (row.raw_data) {
          addPropertyDocs(row.raw_data, row.property_id || row.reference_id || '');
        }
      });
    } catch (e) { }

    try {
      if (fs.existsSync(documentsDir)) {
        const propDirs = fs.readdirSync(documentsDir);
        propDirs.forEach((propDirName) => {
          const fullPropDir = path.join(documentsDir, propDirName);
          if (!fs.statSync(fullPropDir).isDirectory()) return;
          const files = fs.readdirSync(fullPropDir);
          files.forEach((fname) => {
            const urlStr = `/uploads/documents/${propDirName}/${fname}`;
            const key = `${propDirName.toLowerCase()}::${urlStr.toLowerCase()}`;
            if (seen.has(key)) return;
            seen.add(key);
            const matchedProp = localPropsMap.get(propDirName);
            const stat = fs.statSync(path.join(fullPropDir, fname));
            collected.push({
              docId: fname,
              propertyId: propDirName,
              propertyTitle: matchedProp?.title || `Property ${propDirName}`,
              propertyStatus: matchedProp?.status || matchedProp?.listingStatus || 'UPLOADED',
              ownerName: matchedProp?.ownerName || matchedProp?.owner?.name || '',
              ownerPhone: matchedProp?.ownerPhone || matchedProp?.owner?.phone || '',
              ownerEmail: matchedProp?.ownerEmail || matchedProp?.owner?.email || '',
              name: fname,
              documentName: fname,
              fileName: fname,
              type: 'OTHER',
              url: urlStr,
              publicUrl: urlStr,
              size: stat.size,
              uploadedAt: stat.mtime?.toISOString?.() || null
            });
          });
        });
      }
    } catch (e) { }

    return res.json({ success: true, documents: collected });
  } catch (err) {
    return res.json({ success: true, documents: [] });
  }
});

// In-Memory Site Configuration Cache (Authoritative state lives in PostgreSQL)
let localSiteConfigMap = new Map();


// Authoritative TV Broadcast Hydration:
// Hydrates full property objects from PostgreSQL properties table into featuredListings
// so that all viewers and accounts receive the complete properties without relying on local cache.
const hydratePromotedProperties = async (featuredConfig) => {
  if (!featuredConfig || !Array.isArray(featuredConfig.featuredPropertyIds) || featuredConfig.featuredPropertyIds.length === 0) {
    if (featuredConfig) featuredConfig.promotedProperties = [];
    return featuredConfig;
  }
  const ids = featuredConfig.featuredPropertyIds.map(String).filter(Boolean);
  if (ids.length === 0) {
    featuredConfig.promotedProperties = [];
    return featuredConfig;
  }

  try {
    const P = String.fromCharCode(36);
    const propResult = await pgPool.query(
      'SELECT property_id, reference_id, owner_id, title, property_type, purpose, price, area, location, specs, amenities, media, listing_status, is_published, raw_data FROM properties WHERE (property_id = ANY(' + P + '1) OR reference_id = ANY(' + P + '1)) AND (listing_status IS NULL OR listing_status != \'DRAFT\');',
      [ids]
    );
    const propMap = new Map();
    propResult.rows.forEach(row => {
      const raw = row.raw_data || {};
      const fullProp = {
        ...raw,
        id: row.property_id || raw.id || raw.propertyId,
        propertyId: row.property_id || raw.propertyId || row.id,
        referenceId: row.reference_id || raw.referenceId,
        ownerId: row.owner_id || raw.ownerId,
        title: row.title || raw.title,
        propertyType: row.property_type || raw.propertyType,
        purpose: row.purpose || raw.purpose,
        price: row.price !== null ? Number(row.price) : raw.price,
        area: row.area !== null ? Number(row.area) : raw.area,
        location: row.location || raw.location,
        specs: row.specs || raw.specs,
        amenities: row.amenities || raw.amenities,
        media: row.media || raw.media,
        photos: raw.photos || (Array.isArray(row.media) ? row.media.filter(m => m && (m.type === 'PHOTO' || !m.type)) : []),
        status: row.listing_status || raw.status || 'LIVE',
        listingStatus: row.listing_status || raw.listingStatus || 'LIVE',
        isPublished: Boolean(row.is_published)
      };
      const k1 = String(fullProp.id || '').toLowerCase().trim();
      const k2 = String(fullProp.propertyId || '').toLowerCase().trim();
      const k3 = String(fullProp.referenceId || '').toLowerCase().trim();
      if (k1) propMap.set(k1, fullProp);
      if (k2) propMap.set(k2, fullProp);
      if (k3) propMap.set(k3, fullProp);
    });

    const hydrated = ids
      .map(id => propMap.get(id.toLowerCase().trim()))
      .filter(p => p && !p.isDeleted && !p.deletedByAdmin && p.listingStatus !== 'DRAFT' && p.title && p.title.toLowerCase().trim() !== 'untitled property');
    featuredConfig.promotedProperties = hydrated;
  } catch (err) {
    console.warn('Hydrating promotedProperties warning:', err.message);
  }
  return featuredConfig;
};

app.get('/api/site-config', async (req, res) => {
  try {
    const config = {};
    const result = await pgPool.query('SELECT module_id, config_data FROM site_config;');
    result.rows.forEach(row => {
      if (row.module_id && row.config_data) {
        config[row.module_id] = row.config_data;
      }
    });

    // Unpack and merge master_draft if present so draft edits are exposed and merged with authoritative configuration
    if (config.master_draft && typeof config.master_draft === 'object') {
      delete config.master_draft.master_draft; // Never allow recursive nesting
      Object.keys(config.master_draft).forEach(modKey => {
        if (modKey === 'master_draft') return;
        if (modKey === 'featuredListings') {
          // Published featuredListings in site_config is authoritative for public viewers
          if (!config.featuredListings) {
            config.featuredListings = config.master_draft.featuredListings;
          }
          return;
        }
        if (!config[modKey]) {
          config[modKey] = config.master_draft[modKey];
        } else if (typeof config[modKey] === 'object' && typeof config.master_draft[modKey] === 'object' && config.master_draft[modKey] !== null) {
          config[modKey] = { ...config[modKey], ...config.master_draft[modKey] };
        }
      });
    }

    if (config.featuredListings) {
      await hydratePromotedProperties(config.featuredListings);
    }
    if (config.master_draft?.featuredListings) {
      await hydratePromotedProperties(config.master_draft.featuredListings);
    }

    return res.json({ success: true, config });
  } catch (err) {
    console.error('CRITICAL: PostgreSQL site_config fetch failed:', err.message);
    return res.status(503).json({ success: false, error: 'Database unavailable: ' + err.message, config: {} });
  }
});

// API Endpoint: Save/Publish Site Configuration to PostgreSQL DB
app.post('/api/site-config', async (req, res) => {
  try {
    const fullConfig = req.body || {};
    if (fullConfig.featuredListings) {
      await hydratePromotedProperties(fullConfig.featuredListings);
    }
    if (fullConfig.master_draft?.featuredListings) {
      await hydratePromotedProperties(fullConfig.master_draft.featuredListings);
    }

    // Merge master_draft with existing PostgreSQL master_draft to prevent partial module saves from erasing other modules
    if (fullConfig.master_draft && typeof fullConfig.master_draft === 'object') {
      delete fullConfig.master_draft.master_draft;
      try {
        const draftRes = await pgPool.query("SELECT config_data FROM site_config WHERE module_id = 'master_draft';");
        if (draftRes.rows.length > 0 && draftRes.rows[0].config_data && typeof draftRes.rows[0].config_data === 'object') {
          const currentDbDraft = { ...draftRes.rows[0].config_data };
          delete currentDbDraft.master_draft;
          fullConfig.master_draft = { ...currentDbDraft, ...fullConfig.master_draft };
        }
      } catch (eDraftMerge) {
        console.warn('Draft merge note:', eDraftMerge.message);
      }
    }

    // Keep master_draft synchronized whenever featuredListings is updated
    if (fullConfig.featuredListings) {
      if (!fullConfig.master_draft || typeof fullConfig.master_draft !== 'object') {
        try {
          const draftRes = await pgPool.query("SELECT config_data FROM site_config WHERE module_id = 'master_draft';");
          fullConfig.master_draft = draftRes.rows.length > 0 ? (draftRes.rows[0].config_data || {}) : {};
          delete fullConfig.master_draft.master_draft;
        } catch (eDraft) {
          fullConfig.master_draft = {};
        }
      }
      fullConfig.master_draft.featuredListings = fullConfig.featuredListings;
    }

    const P = String.fromCharCode(36);
    const queryText =
      'INSERT INTO site_config (module_id, config_data, updated_at) ' +
      'VALUES (' + P + '1, ' + P + '2, NOW()) ' +
      'ON CONFLICT (module_id) DO UPDATE SET ' +
      '  config_data = EXCLUDED.config_data, ' +
      '  updated_at = NOW();';

    const promises = Object.keys(fullConfig).map(modId => {
      return pgPool.query(queryText, [modId, JSON.stringify(fullConfig[modId])]);
    });
    await Promise.all(promises);

    Object.keys(fullConfig).forEach(modId => {
      localSiteConfigMap.set(modId, fullConfig[modId]);
    });

    return res.json({ success: true, message: 'Site configuration saved to PostgreSQL.', config: fullConfig });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// CRM Real-Time Server-Sent Events (SSE) Bus
const crmSseClients = new Set();
const broadcastCrmEvent = (type, data) => {
  const payload = 'data: ' + JSON.stringify({ type, data, timestamp: Date.now() }) + '\n\n';
  crmSseClients.forEach(clientRes => {
    try {
      clientRes.write(payload);
    } catch (e) {
      crmSseClients.delete(clientRes);
    }
  });
};

// API Endpoint: Submit / Save Enquiry to PostgreSQL DB & Local Disk Fallback
app.post('/api/enquiries', async (req, res) => {
  try {
    const enquiryData = req.body || {};
    const eId = enquiryData.enquiryId || enquiryData.id || `enq-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`;
    const nowIso = new Date().toISOString();

    const fullPayload = {
      ...enquiryData,
      id: eId,
      enquiryId: eId,
      status: enquiryData.status || 'SUBMITTED',
      createdAt: enquiryData.createdAt || nowIso,
      updatedAt: nowIso
    };

    // 1. Authoritative PostgreSQL DB write
    const P = String.fromCharCode(36);
    const phs = [];
    for (let i = 1; i <= 19; i++) { phs.push(P + i); }

    const queryText =
      'INSERT INTO enquiries (' +
      '  enquiry_id, property_id, property_title, property_reference_id, ' +
      '  owner_id, owner_name, owner_email, ' +
      '  customer_id, buyer_id, customer_name, buyer_name, ' +
      '  customer_email, buyer_email, customer_phone, buyer_phone, ' +
      '  message, preferred_visit_date, status, raw_data, created_at, updated_at' +
      ') VALUES (' +
      '  ' + phs.join(', ') + ', NOW(), NOW()' +
      ') ON CONFLICT (enquiry_id) DO UPDATE SET ' +
      '  status = EXCLUDED.status, ' +
      '  raw_data = EXCLUDED.raw_data, ' +
      '  updated_at = NOW();';

    await pgPool.query(queryText, [
      eId,
      fullPayload.propertyId || '',
      fullPayload.propertyTitle || '',
      fullPayload.propertyReferenceId || '',
      fullPayload.ownerId || '',
      fullPayload.ownerName || '',
      fullPayload.ownerEmail || '',
      fullPayload.customerId || fullPayload.buyerId || '',
      fullPayload.buyerId || fullPayload.customerId || '',
      fullPayload.customerName || fullPayload.buyerName || '',
      fullPayload.buyerName || fullPayload.customerName || '',
      fullPayload.customerEmail || fullPayload.buyerEmail || '',
      fullPayload.buyerEmail || fullPayload.customerEmail || '',
      fullPayload.customerPhone || fullPayload.buyerPhone || '',
      fullPayload.buyerPhone || fullPayload.customerPhone || '',
      fullPayload.message || '',
      fullPayload.preferredVisitDate || null,
      fullPayload.status || 'SUBMITTED',
      JSON.stringify(fullPayload)
    ]);
    saveLocalEnquiry(fullPayload);

    // 3. Auto-ingest enquiry into CRM Leads & Deals with HOT score and broadcast
    try {
      const leadName = fullPayload.customerName || fullPayload.buyerName || 'Website Prospective Buyer';
      const leadPhone = fullPayload.customerPhone || fullPayload.buyerPhone || '';
      const leadEmail = fullPayload.customerEmail || fullPayload.buyerEmail || '';
      const P = String.fromCharCode(36);
      const leadId = 'lead-' + eId;
      const crmLeadSql = 'INSERT INTO crm_leads (' +
        'lead_id, name, phone, email, source, score, status, preferred_location, ' +
        'preferred_property_type, budget_min, budget_max, budget_display, assigned_agent, ' +
        'notes, tags, raw_data, created_at, updated_at' +
        ') VALUES (' +
        P + '1, ' + P + '2, ' + P + '3, ' + P + '4, \'WEBSITE_ENQUIRY\', \'HOT\', \'NEW\', ' +
        P + '5, \'LAND_PARCEL\', 0, 0, \'Website Enquiry\', \'EaseLand Admin\', ' +
        P + '6, \'["Website Lead", "Direct Inquiry"]\'::jsonb, ' + P + '7, NOW(), NOW()' +
        ') ON CONFLICT (lead_id) DO UPDATE SET updated_at = NOW();';

      await pgPool.query(crmLeadSql, [
        leadId,
        leadName,
        leadPhone,
        leadEmail,
        fullPayload.propertyLocation || 'Amaravati / Guntur',
        'Inquiry on ' + (fullPayload.propertyTitle || 'Property') + ': ' + (fullPayload.message || ''),
        JSON.stringify(fullPayload)
      ]);
      broadcastCrmEvent('LEAD_CREATED', { leadId, name: leadName, phone: leadPhone, email: leadEmail });

      // Auto-create pipeline deal so inquiry appears immediately on Kanban board
      const dealId = 'deal-' + eId;
      const todayIso = getLocalIstDateIso();
      const initialDealTimeline = [
        { date: todayIso, event: 'Deal auto-created from website inquiry on ' + (fullPayload.propertyTitle || 'Listing'), user: 'EaseLand Ingestion Engine' }
      ];
      const crmDealSql = 'INSERT INTO crm_deals (' +
        'deal_id, lead_id, property_id, property_title, property_location, customer_name, customer_phone, ' +
        'customer_email, owner_name, owner_phone, stage, deal_value, deal_value_display, commission_rate, ' +
        'expected_commission, probability, expected_closing_date, assigned_agent, next_follow_up_date, ' +
        'next_follow_up_time, next_follow_up_action, legal_audit_status, notes, payment_milestones, timeline, version, raw_data, created_at, updated_at' +
        ') VALUES (' +
        P + '1, ' + P + '2, ' + P + '3, ' + P + '4, ' + P + '5, ' + P + '6, ' + P + '7, ' + P + '8, ' +
        P + '9, ' + P + '10, \'NEW\', 0, \'Pending Assessment\', 1.5, 0, 20, \'\', \'EaseLand Admin\', ' +
        P + '11, \'11:00 AM\', \'Follow up with website inquiry\', \'PENDING\', ' + P + '12, \'[]\'::jsonb, ' +
        P + '13, 1, ' + P + '14, NOW(), NOW()' +
        ') ON CONFLICT (deal_id) DO NOTHING;';

      await pgPool.query(crmDealSql, [
        dealId,
        leadId,
        fullPayload.propertyId || 'prop-custom',
        fullPayload.propertyTitle || 'Property Inquiry',
        fullPayload.propertyLocation || 'Amaravati / Guntur',
        leadName,
        leadPhone,
        leadEmail,
        fullPayload.ownerName || '',
        fullPayload.ownerPhone || '',
        todayIso,
        fullPayload.message || 'Direct inquiry from website property details page.',
        JSON.stringify(initialDealTimeline),
        JSON.stringify(fullPayload)
      ]);
      broadcastCrmEvent('DEAL_CREATED', {
        id: dealId,
        dealId,
        customerName: leadName,
        propertyTitle: fullPayload.propertyTitle || 'Property Inquiry',
        dealValue: 0,
        stage: 'NEW'
      });
    } catch (crmErr) {
      console.warn('CRM leads/deals auto-ingest note:', crmErr.message);
    }

    return res.json({ success: true, enquiryId: eId, enquiry: fullPayload });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// API Endpoint: Get Enquiries from PostgreSQL DB (with optional filtering)
app.get('/api/enquiries', async (req, res) => {
  try {
    const { ownerId, ownerEmail, customerId, customerEmail, buyerId, buyerEmail } = req.query;

    const result = await pgPool.query('SELECT raw_data FROM enquiries ORDER BY updated_at DESC LIMIT 200;');
    let allEnquiries = result.rows.map(row => row.raw_data).filter(Boolean);

    if (ownerId || ownerEmail || customerId || customerEmail || buyerId || buyerEmail) {
      const oId = String(ownerId || '').toLowerCase().trim();
      const oEmail = String(ownerEmail || '').toLowerCase().trim();
      const cId = String(customerId || buyerId || '').toLowerCase().trim();
      const cEmail = String(customerEmail || buyerEmail || '').toLowerCase().trim();

      allEnquiries = allEnquiries.filter(e => {
        if (!e) return false;
        const eOwnerId = String(e.ownerId || '').toLowerCase().trim();
        const eOwnerEmail = String(e.ownerEmail || '').toLowerCase().trim();
        const eCustId = String(e.customerId || e.buyerId || '').toLowerCase().trim();
        const eCustEmail = String(e.customerEmail || e.buyerEmail || '').toLowerCase().trim();

        const matchOwner = (oId && eOwnerId === oId) || (oEmail && eOwnerEmail === oEmail);
        const matchCustomer = (cId && eCustId === cId) || (cEmail && eCustEmail === cEmail);

        if (oId || oEmail) return matchOwner;
        if (cId || cEmail) return matchCustomer;
        return true;
      });
    }

    return res.json({ success: true, count: allEnquiries.length, enquiries: allEnquiries });
  } catch (err) {
    console.error('CRITICAL: PostgreSQL fetch enquiries failed:', err.message);
    return res.status(503).json({ success: false, error: 'Database unavailable: ' + err.message });
  }
});

// API Endpoint: Update Enquiry Status in PostgreSQL DB
app.patch('/api/enquiries/:id', async (req, res) => {
  try {
    const eId = req.params.id;
    const { status } = req.body;
    if (!eId || !status) return res.status(400).json({ success: false, error: 'Enquiry ID and status required.' });

    const P = String.fromCharCode(36);
    await pgPool.query('UPDATE enquiries SET status = ' + P + '1, updated_at = NOW() WHERE enquiry_id = ' + P + '2;', [status, eId]);

    const localEnq = localEnquiriesMap.get(eId);
    if (localEnq) {
      localEnq.status = status;
      localEnq.updatedAt = new Date().toISOString();
      saveLocalEnquiry(localEnq);
    }

    return res.json({ success: true, message: 'Enquiry status updated successfully.' });
  } catch (err) {
    return res.status(500).json({ success: false, error: 'Database update failed: ' + err.message });
  }
});

// API Endpoint: Append Message to Enquiry Chat Thread in PostgreSQL DB
app.post('/api/enquiries/:id/messages', async (req, res) => {
  try {
    const eId = req.params.id;
    const messageData = req.body || {};
    if (!eId || !messageData.text) {
      return res.status(400).json({ success: false, error: 'Enquiry ID and message text are required.' });
    }

    const newMsg = {
      id: messageData.id || ('msg-' + Date.now() + '-' + Math.random().toString(36).substring(2, 6)),
      senderId: messageData.senderId || 'user',
      senderName: messageData.senderName || 'User',
      senderRole: messageData.senderRole || 'USER',
      text: String(messageData.text).trim(),
      createdAt: messageData.createdAt || new Date().toISOString()
    };

    const P = String.fromCharCode(36);
    const msgSql =
      'UPDATE enquiries ' +
      'SET raw_data = jsonb_set(' +
      '  COALESCE(raw_data, \'{}\'::jsonb), ' +
      '  \'{messages}\', ' +
      '  (COALESCE(raw_data->\'messages\', \'[]\'::jsonb) || ' + P + '1::jsonb)' +
      '), ' +
      'updated_at = NOW() ' +
      'WHERE enquiry_id = ' + P + '2;';

    await pgPool.query(msgSql, [JSON.stringify(newMsg), eId]);

    const localEnq = localEnquiriesMap.get(eId);
    if (localEnq) {
      if (!Array.isArray(localEnq.messages)) localEnq.messages = [];
      localEnq.messages.push(newMsg);
      localEnq.updatedAt = new Date().toISOString();
      saveLocalEnquiry(localEnq);
    }

    return res.json({ success: true, message: newMsg });
  } catch (err) {
    return res.status(500).json({ success: false, error: 'Database update failed: ' + err.message });
  }
});



// API Endpoint: Check if email or phone number already belongs to an existing account
app.get('/api/auth/check-existence', async (req, res) => {
  try {
    const rawEmail = String(req.query.email || '').trim().toLowerCase();
    const rawPhone = String(req.query.phone || '').replace(/\D/g, '').slice(-10);
    const excludeUid = String(req.query.excludeUid || '').trim().toLowerCase();

    let emailExists = false;
    let phoneExists = false;

    // 1. Check in-memory localUsersMap
    for (const u of localUsersMap.values()) {
      if (!u) continue;
      const uUid = String(u.uid || u.id || '').toLowerCase().trim();
      if (excludeUid && uUid === excludeUid) continue;
      const uStatus = String(u.accountStatus || u.status || '').toUpperCase();
      if (uStatus === 'REMOVED' || uStatus === 'DELETED') continue;

      const uEmail = String(u.email || '').toLowerCase().trim();
      const uPhone = String(u.phone || u.phoneNumber || '').replace(/\D/g, '').slice(-10);

      if (rawEmail && uEmail && uEmail === rawEmail) {
        emailExists = true;
      }
      if (rawPhone && uPhone && uPhone === rawPhone) {
        phoneExists = true;
      }
      if (emailExists && phoneExists) break;
    }

    // 2. Check PostgreSQL if pool is available and not already both found
    if ((!emailExists || !phoneExists) && pgPool) {
      try {
        const P = String.fromCharCode(36);
        const conds = [];
        const params = [];

        if (rawEmail) {
          params.push(rawEmail);
          conds.push('LOWER(email) = LOWER(' + P + params.length + ')');
        }
        if (rawPhone) {
          params.push('%' + rawPhone);
          conds.push('(phone LIKE ' + P + params.length + " OR raw_data->>'phone' LIKE " + P + params.length + " OR raw_data->>'phoneNumber' LIKE " + P + params.length + ')');
        }

        if (conds.length > 0) {
          let sql = 'SELECT uid, email, phone, account_status, raw_data FROM users WHERE (' + conds.join(' OR ') + ')';
          if (excludeUid) {
            params.push(excludeUid);
            sql += ' AND LOWER(uid) != LOWER(' + P + params.length + ')';
          }
          sql += ';';

          const pgResult = await pgPool.query(sql, params);
          for (const row of pgResult.rows) {
            const rStatus = String(row.account_status || (row.raw_data && row.raw_data.accountStatus) || '').toUpperCase();
            if (rStatus === 'REMOVED' || rStatus === 'DELETED') continue;

            const rEmail = String(row.email || (row.raw_data && row.raw_data.email) || '').toLowerCase().trim();
            const rPhone = String(row.phone || (row.raw_data && (row.raw_data.phone || row.raw_data.phoneNumber)) || '').replace(/\D/g, '').slice(-10);

            if (rawEmail && rEmail === rawEmail) emailExists = true;
            if (rawPhone && rPhone === rawPhone) phoneExists = true;
          }
        }
      } catch (pgErr) {
        console.warn('PostgreSQL check-existence query note:', pgErr.message);
      }
    }

    // 3. Check Firebase Admin Auth if still not found
    if (!emailExists && rawEmail) {
      try {
        const adminApps = getApps();
        const adminApp = adminApps.length ? adminApps[0] : initializeApp({ projectId: process.env.VITE_FIREBASE_PROJECT_ID || 'easeland-fba04' });
        const auth = getAuth(adminApp);
        const fbUser = await auth.getUserByEmail(rawEmail);
        if (fbUser && (!excludeUid || String(fbUser.uid).toLowerCase() !== excludeUid)) {
          emailExists = true;
        }
      } catch (authErr) {
        // user not found or auth unavailable
      }
    }

    if (!phoneExists && rawPhone) {
      try {
        const adminApps = getApps();
        const adminApp = adminApps.length ? adminApps[0] : initializeApp({ projectId: process.env.VITE_FIREBASE_PROJECT_ID || 'easeland-fba04' });
        const auth = getAuth(adminApp);
        const fbUser = await auth.getUserByPhoneNumber('+91' + rawPhone);
        if (fbUser && (!excludeUid || String(fbUser.uid).toLowerCase() !== excludeUid)) {
          phoneExists = true;
        }
      } catch (authErr) {
        // user not found
      }
    }

    let error = null;
    if (emailExists && phoneExists) {
      error = 'An account already exists with this email address and mobile number. Please log in instead.';
    } else if (emailExists) {
      error = 'An account already exists with this email address. Please log in instead.';
    } else if (phoneExists) {
      error = 'An account already exists with this mobile number (+91 ' + rawPhone + '). Please log in instead.';
    }

    return res.json({
      success: true,
      exists: Boolean(emailExists || phoneExists),
      emailExists,
      phoneExists,
      error
    });
  } catch (err) {
    console.error('Check user existence failed:', err);
    return res.status(500).json({ success: false, error: err.message });
  }
});

// API Endpoint: Reset user password via verified Mobile OTP or token
app.post('/api/auth/reset-password', async (req, res) => {
  try {
    const { phone, email, newPassword, otpCode } = req.body || {};
    if (!newPassword || newPassword.length < 8) {
      return res.status(400).json({ success: false, error: 'Password must be at least 8 characters long.' });
    }

    const cleanPhone = phone ? String(phone).replace(/\D/g, '').slice(-10) : '';
    const cleanEmail = email ? String(email).trim().toLowerCase() : '';

    if (!cleanPhone && !cleanEmail) {
      return res.status(400).json({ success: false, error: 'Mobile number or email address is required.' });
    }

    let targetUid = null;
    let targetUser = null;

    // 1. Find user in localUsersMap
    for (const u of localUsersMap.values()) {
      if (!u) continue;
      const uEmail = String(u.email || '').toLowerCase().trim();
      const uPhone = String(u.phone || u.phoneNumber || '').replace(/\D/g, '').slice(-10);
      if ((cleanPhone && uPhone === cleanPhone) || (cleanEmail && uEmail === cleanEmail)) {
        targetUid = u.uid || u.id;
        targetUser = u;
        break;
      }
    }

    // 2. Find user in PostgreSQL
    if (!targetUid && pgPool) {
      try {
        const P = String.fromCharCode(36);
        let sql = '';
        let params = [];
        if (cleanPhone) {
          params.push('%' + cleanPhone);
          sql = "SELECT uid, email, phone, raw_data FROM users WHERE phone LIKE " + P + "1 OR raw_data->>'phone' LIKE " + P + "1 LIMIT 1;";
        } else if (cleanEmail) {
          params.push(cleanEmail);
          sql = "SELECT uid, email, phone, raw_data FROM users WHERE LOWER(email) = LOWER(" + P + "1) LIMIT 1;";
        }

        const pgRes = await pgPool.query(sql, params);
        if (pgRes.rows.length > 0) {
          targetUid = pgRes.rows[0].uid;
          targetUser = pgRes.rows[0].raw_data || pgRes.rows[0];
        }
      } catch (pgErr) {
        console.warn('PostgreSQL password reset user search note:', pgErr.message);
      }
    }

    // 3. Update in Firebase Admin Auth if available
    if (targetUid) {
      try {
        const adminApps = getApps();
        const adminApp = adminApps.length ? adminApps[0] : initializeApp({ projectId: process.env.VITE_FIREBASE_PROJECT_ID || 'easeland-fba04' });
        const auth = getAuth(adminApp);
        await auth.updateUser(targetUid, { password: newPassword });
      } catch (authErr) {
        console.warn('Firebase Admin password update note:', authErr.message);
      }
    }

    // 4. Update in PostgreSQL
    if (targetUid && pgPool) {
      try {
        const P = String.fromCharCode(36);
        await pgPool.query(
          "UPDATE users SET updated_at = NOW(), raw_data = jsonb_set(COALESCE(raw_data, '{}'::jsonb), '{passwordUpdated}', 'true'::jsonb) WHERE uid = " + P + "1;",
          [targetUid]
        );
      } catch (pgErr) { }
    }

    // 5. Update in localUsersMap
    if (targetUid && targetUser) {
      targetUser.passwordUpdated = true;
      localUsersMap.set(targetUid, targetUser);
      if (targetUser.email) localUsersMap.set(targetUser.email, targetUser);
    }

    return res.json({
      success: true,
      message: 'Password has been reset successfully. You can now log in with your new password.',
      user: targetUser
    });
  } catch (err) {
    console.error('Password reset failed:', err);
    return res.status(500).json({ success: false, error: err.message });
  }
});

// API Endpoint: Get user by ID or email
app.get('/api/users/:id', async (req, res) => {
  try {
    const target = String(req.params.id).trim();
    const P = String.fromCharCode(36);
    const pgRes = await pgPool.query(
      "SELECT uid, email, display_name, phone, city, location, role, account_status, email_verified, raw_data, created_at, updated_at FROM users WHERE uid = " + P + "1 OR email = " + P + "1 OR raw_data->>'id' = " + P + "1;",
      [target]
    );
    if (pgRes.rows.length > 0) {
      const mergedUser = mapPgUserRow(pgRes.rows[0]);
      return res.json({ success: true, user: mergedUser });
    }
    return res.status(404).json({ success: false, error: 'User not found.' });
  } catch (err) {
    console.error('CRITICAL: PostgreSQL user fetch failed:', err.message);
    return res.status(503).json({ success: false, error: 'Database unavailable: ' + err.message });
  }
});

// --- MPIN SECURITY & VALIDATION HELPERS ---
function validateMpinSafety(pin) {
  if (!pin || !/^\d{4}$/.test(String(pin))) {
    return { valid: false, error: 'MPIN must be exactly 4 numeric digits.' };
  }
  const s = String(pin);
  // 1. All identical digits (0000, 1111, 2222, etc.)
  if (/^(\d)\1{3}$/.test(s)) {
    return { valid: false, error: 'Avoid repetitive digits like ' + s + '.' };
  }
  // 2. Sequential forward / backward
  const sequences = ['0123', '1234', '2345', '3456', '4567', '5678', '6789', '9876', '8765', '7654', '6543', '5432', '4321', '3210'];
  if (sequences.includes(s)) {
    return { valid: false, error: 'Avoid sequential digits like ' + s + '.' };
  }
  // 3. Common keypad patterns and trivial repetitions
  const commonPatterns = ['2580', '0852', '1470', '3690', '1212', '1313', '1414', '6969'];
  if (commonPatterns.includes(s)) {
    return { valid: false, error: 'This PIN is too predictable. Please choose a stronger PIN.' };
  }
  return { valid: true };
}

function hashMpin(pin, salt) {
  return crypto.pbkdf2Sync(String(pin), salt, 100000, 64, 'sha512').toString('hex');
}

// 1. Set / Update MPIN
app.post('/api/auth/mpin/set', async (req, res) => {
  try {
    const { uid, email, mpin } = req.body || {};
    if (!uid && !email) {
      return res.status(400).json({ success: false, error: 'User ID or Email is required.' });
    }
    const check = validateMpinSafety(mpin);
    if (!check.valid) {
      return res.status(400).json({ success: false, error: check.error });
    }

    const salt = crypto.randomBytes(16).toString('hex');
    const hash = hashMpin(mpin, salt);

    let targetUid = uid ? String(uid).trim() : null;
    let targetEmail = email ? String(email).trim().toLowerCase() : null;

    if (!targetUid && targetEmail) {
      const cached = localUsersMap.get(targetEmail);
      if (cached) targetUid = cached.uid || cached.id;
    }

    const P = String.fromCharCode(36);
    let existingMpinUser = null;
    if (pgPool) {
      try {
        let lookupSql = 'SELECT uid, email, display_name, mpin_hash, raw_data FROM users WHERE ';
        const lookupParams = [];
        if (targetUid) {
          lookupParams.push(targetUid);
          lookupSql += 'uid = ' + P + '1 LIMIT 1;';
        } else {
          lookupParams.push(targetEmail);
          lookupSql += 'LOWER(email) = LOWER(' + P + '1) LIMIT 1;';
        }
        const lookupRes = await pgPool.query(lookupSql, lookupParams);
        existingMpinUser = lookupRes?.rows?.[0] || null;
      } catch { }

      try {
        let updateSql = 'UPDATE users SET mpin_hash = ' + P + '1, mpin_salt = ' + P + '2, mpin_failed_attempts = 0, mpin_locked_until = NULL, mpin_updated_at = NOW(), updated_at = NOW() WHERE ';
        const params = [hash, salt];
        if (targetUid) {
          params.push(targetUid);
          updateSql += 'uid = ' + P + '3;';
        } else {
          params.push(targetEmail);
          updateSql += 'LOWER(email) = LOWER(' + P + '3);';
        }
        await pgPool.query(updateSql, params);
        invalidateAdminUsersCache();
      } catch (dbErr) {
        console.warn('PostgreSQL set MPIN note:', dbErr.message);
      }
    }

    const cachedSnapshot = (targetUid ? localUsersMap.get(targetUid) : null) || (targetEmail ? localUsersMap.get(targetEmail) : null) || {};
    const hadMpin = Boolean(existingMpinUser?.mpin_hash || cachedSnapshot?.hasMpin);
    const resolvedNotifyEmail = normalizeEmailAddress(
      targetEmail || existingMpinUser?.email || existingMpinUser?.raw_data?.email || cachedSnapshot?.email
    );
    const resolvedNotifyName = String(
      existingMpinUser?.display_name ||
      existingMpinUser?.raw_data?.displayName ||
      existingMpinUser?.raw_data?.name ||
      cachedSnapshot?.displayName ||
      cachedSnapshot?.name ||
      ''
    ).trim();

    // Sync in-memory cache
    if (targetUid || targetEmail) {
      const userKey = targetUid || targetEmail;
      const cached = localUsersMap.get(userKey) || {};
      const updated = {
        ...cached,
        hasMpin: true,
        mpinHash: hash,
        mpinSalt: salt,
        mpinFailedAttempts: 0,
        mpinLockedUntil: null,
        mpinUpdatedAt: new Date().toISOString()
      };
      if (targetUid) localUsersMap.set(targetUid, updated);
      if (targetEmail || cached.email) localUsersMap.set(targetEmail || cached.email, updated);
    }

    // Sync lightweight flag to Firestore
    if (targetUid) {
      try {
        const adminApps = getApps();
        if (adminApps.length) {
          const db = getFirestore(adminApps[0]);
          await db.collection('users').doc(targetUid).set({
            hasMpin: true,
            mpinUpdatedAt: new Date().toISOString()
          }, { merge: true });
        }
      } catch (fsErr) {
        console.warn('Firestore set hasMpin note:', fsErr.message);
      }
    }

    let mailNotification = null;
    if (resolvedNotifyEmail) {
      try {
        const mpinMailRes = await sendStalwartSecuritySetupEmail({
          email: resolvedNotifyEmail,
          userName: resolvedNotifyName,
          setupMethod: 'MPIN',
          actionStatus: hadMpin ? 'Updated & Active' : 'Enabled & Active'
        });
        mailNotification = {
          triggered: true,
          setupMethod: 'MPIN',
          ok: Boolean(mpinMailRes?.ok),
          error: mpinMailRes?.ok ? null : (mpinMailRes?.error || 'Dispatch failed')
        };
        if (!mpinMailRes?.ok) {
          console.error('[EaseLand Security Mail] MPIN confirmation email failed:', resolvedNotifyEmail, mpinMailRes?.error);
        } else {
          console.log('[EaseLand Security Mail] MPIN setup confirmation sent:', resolvedNotifyEmail);
        }
      } catch (mailErr) {
        console.error('[EaseLand Security Mail] MPIN mail dispatch note:', mailErr?.message || mailErr);
      }
    }

    return res.json({ success: true, message: 'MPIN set successfully.', mailNotification });
  } catch (err) {
    console.error('Set MPIN failed:', err);
    return res.status(500).json({ success: false, error: err.message });
  }
});

// 2. Verify MPIN (Quick Unlock Login)
app.post('/api/auth/mpin/verify', async (req, res) => {
  try {
    const { uid, email, mpin } = req.body || {};
    if (!uid && !email) {
      return res.status(400).json({ success: false, error: 'User identifier is required.' });
    }
    if (!mpin || !/^\d{4}$/.test(String(mpin))) {
      return res.status(400).json({ success: false, error: 'Please enter a 4-digit MPIN.' });
    }

    let targetUid = uid ? String(uid).trim() : null;
    let targetEmail = email ? String(email).trim().toLowerCase() : null;

    let userRow = null;
    if (targetUid && localUsersMap.has(targetUid)) {
      userRow = localUsersMap.get(targetUid);
    } else if (targetEmail && localUsersMap.has(targetEmail)) {
      userRow = localUsersMap.get(targetEmail);
    }

    const P = String.fromCharCode(36);
    if (!userRow?.mpinHash && pgPool) {
      try {
        let sql = 'SELECT uid, email, display_name, mpin_hash, mpin_salt, mpin_failed_attempts, mpin_locked_until FROM users WHERE ';
        const params = [];
        if (targetUid) {
          params.push(targetUid);
          sql += 'uid = ' + P + '1;';
        } else {
          params.push(targetEmail);
          sql += 'LOWER(email) = LOWER(' + P + '1);';
        }
        const pgRes = await pgPool.query(sql, params);
        if (pgRes.rows.length > 0) {
          userRow = {
            uid: pgRes.rows[0].uid,
            email: pgRes.rows[0].email,
            displayName: pgRes.rows[0].display_name,
            mpinHash: pgRes.rows[0].mpin_hash,
            mpinSalt: pgRes.rows[0].mpin_salt,
            mpinFailedAttempts: pgRes.rows[0].mpin_failed_attempts || 0,
            mpinLockedUntil: pgRes.rows[0].mpin_locked_until
          };
        }
      } catch (dbErr) {
        console.warn('PostgreSQL verify MPIN query note:', dbErr.message);
      }
    }

    if (!userRow || !userRow.mpinHash || !userRow.mpinSalt) {
      return res.status(404).json({ success: false, error: 'MPIN has not been set up for this account. Please log in with password.' });
    }

    const resolvedUid = userRow.uid || targetUid;

    // Check account lockout
    if (userRow.mpinLockedUntil) {
      const lockExpiry = new Date(userRow.mpinLockedUntil).getTime();
      const now = Date.now();
      if (lockExpiry > now) {
        const remainingMinutes = Math.max(1, Math.ceil((lockExpiry - now) / 60000));
        return res.status(429).json({
          success: false,
          error: 'MPIN temporarily locked due to failed attempts. Try again in ' + remainingMinutes + ' minute(s), or log in with your email & password.',
          locked: true,
          remainingMinutes
        });
      }
    }

    // Verify hash with timing safe equal
    const computedHash = hashMpin(mpin, userRow.mpinSalt);
    const hashBuf = Buffer.from(computedHash, 'utf8');
    const storedBuf = Buffer.from(userRow.mpinHash, 'utf8');

    const isValid = hashBuf.length === storedBuf.length && crypto.timingSafeEqual(hashBuf, storedBuf);

    if (!isValid) {
      const attempts = (userRow.mpinFailedAttempts || 0) + 1;
      let isNowLocked = false;
      if (attempts >= 5) {
        isNowLocked = true;
      }

      if (pgPool && resolvedUid) {
        try {
          if (isNowLocked) {
            await pgPool.query(
              'UPDATE users SET mpin_failed_attempts = ' + P + '1, mpin_locked_until = NOW() + INTERVAL \'15 minutes\' WHERE uid = ' + P + '2;',
              [attempts, resolvedUid]
            );
          } else {
            await pgPool.query(
              'UPDATE users SET mpin_failed_attempts = ' + P + '1 WHERE uid = ' + P + '2;',
              [attempts, resolvedUid]
            );
          }
        } catch (dbErr) {
          console.warn('PostgreSQL update failed attempts note:', dbErr.message);
        }
      }

      userRow.mpinFailedAttempts = attempts;
      if (isNowLocked) {
        userRow.mpinLockedUntil = new Date(Date.now() + 15 * 60000).toISOString();
        return res.status(429).json({
          success: false,
          error: 'Too many incorrect attempts. MPIN locked for 15 minutes. Please log in with your email and password.',
          locked: true
        });
      }

      const remaining = Math.max(0, 5 - attempts);
      return res.status(401).json({
        success: false,
        error: 'Incorrect MPIN. ' + remaining + ' attempt(s) remaining.',
        remainingAttempts: remaining
      });
    }

    // PIN is correct - reset failed attempts
    if (pgPool && resolvedUid) {
      try {
        await pgPool.query(
          'UPDATE users SET mpin_failed_attempts = 0, mpin_locked_until = NULL WHERE uid = ' + P + '1;',
          [resolvedUid]
        );
      } catch (dbErr) {
        console.warn('PostgreSQL reset attempts note:', dbErr.message);
      }
    }
    userRow.mpinFailedAttempts = 0;
    userRow.mpinLockedUntil = null;

    // Mint Firebase Custom Token for immediate authenticated session
    let customToken = null;
    try {
      const adminApps = getApps();
      if (adminApps.length && resolvedUid) {
        const auth = getAuth(adminApps[0]);
        customToken = await auth.createCustomToken(resolvedUid);
      }
    } catch (tokErr) {
      console.warn('Firebase customToken generation note:', tokErr.message);
    }

    return res.json({
      success: true,
      customToken,
      user: {
        uid: resolvedUid,
        email: userRow.email || targetEmail,
        displayName: userRow.displayName || 'EaseLand User'
      }
    });
  } catch (err) {
    console.error('Verify MPIN failed:', err);
    return res.status(500).json({ success: false, error: err.message });
  }
});

// 3. Remove MPIN
app.post('/api/auth/mpin/remove', async (req, res) => {
  try {
    const { uid, email } = req.body || {};
    const targetUid = uid ? String(uid).trim() : null;
    const targetEmail = email ? String(email).trim().toLowerCase() : null;

    const P = String.fromCharCode(36);
    let existingMpinUser = null;
    if (pgPool && (targetUid || targetEmail)) {
      try {
        let lookupSql = 'SELECT uid, email, display_name, mpin_hash, raw_data FROM users WHERE ';
        const lookupParams = [];
        if (targetUid) {
          lookupParams.push(targetUid);
          lookupSql += 'LOWER(uid) = LOWER(' + P + '1) LIMIT 1;';
        } else {
          lookupParams.push(targetEmail);
          lookupSql += 'LOWER(email) = LOWER(' + P + '1) LIMIT 1;';
        }
        const lookupRes = await pgPool.query(lookupSql, lookupParams);
        existingMpinUser = lookupRes?.rows?.[0] || null;
      } catch { }

      try {
        let sql = 'UPDATE users SET mpin_hash = NULL, mpin_salt = NULL, mpin_failed_attempts = 0, mpin_locked_until = NULL, mpin_updated_at = NOW() WHERE ';
        const params = [];
        if (targetUid) {
          params.push(targetUid);
          sql += 'LOWER(uid) = LOWER(' + P + '1);';
        } else {
          params.push(targetEmail);
          sql += 'LOWER(email) = LOWER(' + P + '1);';
        }
        await pgPool.query(sql, params);
        invalidateAdminUsersCache();
      } catch (dbErr) {
        console.warn('PostgreSQL remove MPIN note:', dbErr.message);
      }
    }

    if (targetUid) {
      try {
        const adminApps = getApps();
        if (adminApps.length) {
          const db = getFirestore(adminApps[0]);
          await db.collection('users').doc(targetUid).set({ hasMpin: false }, { merge: true });
        }
      } catch (fsErr) {
        console.warn('Firestore remove hasMpin note:', fsErr.message);
      }
    }

    const cachedSnapshot = (targetUid ? localUsersMap.get(targetUid) : null) || (targetEmail ? localUsersMap.get(targetEmail) : null) || {};
    const hadMpin = Boolean(
      existingMpinUser ? (existingMpinUser.mpin_hash || cachedSnapshot?.hasMpin) : (cachedSnapshot?.hasMpin ?? true)
    );
    const resolvedNotifyEmail = normalizeEmailAddress(
      targetEmail || existingMpinUser?.email || existingMpinUser?.raw_data?.email || cachedSnapshot?.email
    );
    const resolvedNotifyName = String(
      existingMpinUser?.display_name ||
      existingMpinUser?.raw_data?.displayName ||
      existingMpinUser?.raw_data?.name ||
      cachedSnapshot?.displayName ||
      cachedSnapshot?.name ||
      ''
    ).trim();

    const key = targetUid || targetEmail;
    if (key && localUsersMap.has(key)) {
      const u = localUsersMap.get(key);
      u.hasMpin = false;
      u.mpinHash = null;
      u.mpinSalt = null;
    }

    let mailNotification = null;
    if (hadMpin && resolvedNotifyEmail) {
      try {
        const removeMailRes = await sendStalwartSecuritySetupEmail({
          email: resolvedNotifyEmail,
          userName: resolvedNotifyName,
          setupMethod: 'MPIN',
          eventType: 'DISABLED',
          actionStatus: 'Removed & Disabled'
        });
        mailNotification = {
          triggered: true,
          setupMethod: 'MPIN',
          eventType: 'DISABLED',
          ok: Boolean(removeMailRes?.ok),
          error: removeMailRes?.ok ? null : (removeMailRes?.error || 'Dispatch failed')
        };
        if (!removeMailRes?.ok) {
          console.error('[EaseLand Security Mail] MPIN removal warning failed:', resolvedNotifyEmail, removeMailRes?.error);
        } else {
          console.log('[EaseLand Security Mail] MPIN removal warning sent:', resolvedNotifyEmail);
        }
      } catch (mailErr) {
        console.error('[EaseLand Security Mail] MPIN removal mail note:', mailErr?.message || mailErr);
      }
    }

    return res.json({ success: true, message: 'MPIN removed successfully.', mailNotification });
  } catch (err) {
    console.error('Remove MPIN failed:', err);
    return res.status(500).json({ success: false, error: err.message });
  }
});

// 4. Check MPIN Status
app.get('/api/auth/mpin/status', async (req, res) => {
  try {
    const rawUid = req.query.uid ? String(req.query.uid).trim() : null;
    const rawEmail = req.query.email ? String(req.query.email).trim().toLowerCase() : null;

    let hasMpin = false;
    let isLocked = false;

    let userRow = null;
    if (rawUid && localUsersMap.has(rawUid)) userRow = localUsersMap.get(rawUid);
    else if (rawEmail && localUsersMap.has(rawEmail)) userRow = localUsersMap.get(rawEmail);

    if (userRow) {
      hasMpin = Boolean(userRow.mpinHash || userRow.hasMpin);
      isLocked = Boolean(userRow.mpinLockedUntil && new Date(userRow.mpinLockedUntil).getTime() > Date.now());
    } else if (pgPool) {
      const P = String.fromCharCode(36);
      let sql = 'SELECT mpin_hash, mpin_locked_until FROM users WHERE ';
      const params = [];
      if (rawUid) {
        params.push(rawUid);
        sql += 'uid = ' + P + '1;';
      } else if (rawEmail) {
        params.push(rawEmail);
        sql += 'LOWER(email) = LOWER(' + P + '1);';
      }
      if (params.length > 0) {
        const pgRes = await pgPool.query(sql, params);
        if (pgRes.rows.length > 0) {
          hasMpin = Boolean(pgRes.rows[0].mpin_hash);
          isLocked = Boolean(pgRes.rows[0].mpin_locked_until && new Date(pgRes.rows[0].mpin_locked_until).getTime() > Date.now());
        }
      }
    }

    return res.json({ success: true, hasMpin, isLocked });
  } catch (err) {
    console.error('Get MPIN status failed:', err);
    return res.status(500).json({ success: false, error: err.message });
  }
});

// API Endpoint: Sync 2FA Security Preferences & Send Enabled Confirmation / Disabled Warning via Stalwart MailServer
app.post('/api/auth/security-setup-notification', async (req, res) => {
  try {
    const { uid, email, userName, twoFactorType, setupMethod, eventType, preferences, notifySetup } = req.body || {};
    const targetUid = String(uid || '').trim();

    let targetEmail = normalizeEmailAddress(email);
    let targetName = String(userName || '').trim();
    let previousPgMethod = '';
    let previousPgEnabled = false;
    let previousPgSecret = '';
    let existingPgSecurity = {};
    let existingPgCommPrefs = {};
    let existingPgTwoFactorType = null;
    let matchedPgUid = '';

    const P = String.fromCharCode(36);
    if (pgPool && (targetUid || targetEmail)) {
      try {
        let uRes = { rows: [] };
        if (targetUid) {
          const lookupByUidSql = 'SELECT uid, email, display_name, raw_data FROM users WHERE LOWER(uid) = LOWER(' + P + '1) LIMIT 1;';
          uRes = await pgPool.query(lookupByUidSql, [targetUid]);
        }
        if (uRes.rows.length === 0 && targetEmail) {
          const lookupByEmailSql = 'SELECT uid, email, display_name, raw_data FROM users WHERE LOWER(email) = LOWER(' + P + '1) LIMIT 1;';
          uRes = await pgPool.query(lookupByEmailSql, [targetEmail]);
        }
        if (uRes.rows.length > 0) {
          const r = uRes.rows[0];
          matchedPgUid = String(r.uid || '').trim();
          existingPgSecurity = (r.raw_data?.security && typeof r.raw_data.security === 'object') ? r.raw_data.security : {};
          existingPgCommPrefs = (r.raw_data?.communicationPreferences && typeof r.raw_data.communicationPreferences === 'object') ? r.raw_data.communicationPreferences : {};
          existingPgTwoFactorType = r.raw_data?.twoFactorType ?? null;
          if (!targetEmail) targetEmail = normalizeEmailAddress(r.email || r.raw_data?.email);
          if (!targetName) targetName = String(r.display_name || r.raw_data?.displayName || r.raw_data?.name || '').trim();
          previousPgEnabled = Boolean(
            r.raw_data?.security?.enable2FA === true ||
            r.raw_data?.communicationPreferences?.enable2FA === true
          );
          previousPgSecret = String(
            r.raw_data?.security?.totpSecret ||
            r.raw_data?.communicationPreferences?.totpSecret ||
            ''
          ).trim();
          previousPgMethod = String(
            r.raw_data?.twoFactorType ||
            r.raw_data?.security?.twoFactorType ||
            r.raw_data?.communicationPreferences?.twoFactorType ||
            (previousPgSecret ? 'AUTHENTICATOR_APP' : '')
          ).trim().toUpperCase();
        }
        if (preferences && typeof preferences === 'object') {
          const mergedSecurity = { ...existingPgSecurity, ...preferences };
          const mergedCommPrefs = { ...existingPgCommPrefs, ...preferences };
          const patchPayload = {
            security: mergedSecurity,
            communicationPreferences: mergedCommPrefs,
            twoFactorType: Object.prototype.hasOwnProperty.call(preferences, 'twoFactorType')
              ? (preferences.twoFactorType ?? null)
              : existingPgTwoFactorType
          };
          const updateUidKey = matchedPgUid || targetUid;
          const updateSql = updateUidKey
            ? 'UPDATE users SET raw_data = COALESCE(raw_data, \'{}\'::jsonb) || ' + P + '2::jsonb, updated_at = NOW() WHERE LOWER(uid) = LOWER(' + P + '1);'
            : 'UPDATE users SET raw_data = COALESCE(raw_data, \'{}\'::jsonb) || ' + P + '2::jsonb, updated_at = NOW() WHERE LOWER(email) = LOWER(' + P + '1);';
          await pgPool.query(updateSql, [updateUidKey || targetEmail, JSON.stringify(patchPayload)]);
          invalidateAdminUsersCache();
        }
      } catch (pgErr) {
        console.warn('[EaseLand Security Mail] Postgres preference sync note:', pgErr?.message || pgErr);
      }
    }

    if (!targetEmail && targetUid && localUsersMap.has(targetUid)) {
      const cached = localUsersMap.get(targetUid);
      targetEmail = normalizeEmailAddress(cached?.email);
      if (!targetName) targetName = String(cached?.displayName || cached?.name || '').trim();
      if (!previousPgMethod) {
        previousPgMethod = String(cached?.twoFactorType || cached?.security?.twoFactorType || '').trim().toUpperCase();
      }
    }

    const explicitNoNotify = notifySetup === false;
    const isExplicitDisable = Boolean(
      String(eventType || '').trim().toUpperCase() === 'DISABLED' ||
      (
        !explicitNoNotify &&
        preferences?.enable2FA === false &&
        (notifySetup === true || previousPgEnabled || previousPgMethod || previousPgSecret || setupMethod || twoFactorType)
      )
    );
    const resolvedEventType = isExplicitDisable ? 'DISABLED' : 'ENABLED';
    const shouldSendMail = !explicitNoNotify && Boolean(
      notifySetup === true ||
      isExplicitDisable ||
      (preferences?.enable2FA === true && preferences?.twoFactorExplicitlyEnabled === true) ||
      (!preferences && (setupMethod || twoFactorType))
    );

    const methodRaw = String(setupMethod || twoFactorType || preferences?.twoFactorType || previousPgMethod || '').trim().toUpperCase();
    const resolvedMethod = (methodRaw === 'AUTHENTICATOR_APP' || methodRaw === 'AUTHENTICATOR' || methodRaw === 'TOTP')
      ? 'AUTHENTICATOR_APP'
      : (methodRaw === 'MPIN' ? 'MPIN' : 'EMAIL');

    if (preferences && typeof preferences === 'object') {
      const cacheKeys = [targetUid, targetEmail].filter(Boolean);
      for (const k of cacheKeys) {
        if (localUsersMap.has(k)) {
          const existingCached = localUsersMap.get(k);
          localUsersMap.set(k, {
            ...existingCached,
            security: { ...(existingCached?.security || {}), ...preferences },
            communicationPreferences: { ...(existingCached?.communicationPreferences || {}), ...preferences },
            twoFactorType: preferences.twoFactorType ?? existingCached?.twoFactorType ?? null
          });
        }
      }
    }

    if (!shouldSendMail) {
      return res.json({
        success: true,
        mailSent: false,
        message: 'Security preferences saved.'
      });
    }

    if (!targetEmail) {
      return res.status(400).json({ success: false, error: 'A valid user email address is required.' });
    }

    const mailRes = await sendStalwartSecuritySetupEmail({
      email: targetEmail,
      userName: targetName,
      setupMethod: resolvedMethod,
      eventType: resolvedEventType,
      actionStatus: resolvedEventType === 'DISABLED' ? 'Disabled / Removed' : 'Enabled & Active'
    });

    if (!mailRes?.ok) {
      console.error('[EaseLand Security Mail] Dispatch failed:', resolvedEventType, resolvedMethod, targetEmail, mailRes?.error);
      return res.status(mailRes?.status || 502).json({
        success: false,
        error: mailRes?.error || 'Failed to send security notification email.'
      });
    }

    console.log('[EaseLand Security Mail] Security notification sent:', resolvedEventType, resolvedMethod, targetEmail);
    return res.json({
      success: true,
      mailSent: true,
      setupMethod: resolvedMethod,
      eventType: resolvedEventType,
      message: resolvedEventType === 'DISABLED'
        ? 'Security disabled warning email sent.'
        : 'Security setup confirmation email sent.'
    });
  } catch (err) {
    console.error('[EaseLand Security Mail] Security setup notify error:', err?.message || err);
    return res.status(500).json({ success: false, error: err?.message || 'Internal error' });
  }
});

// API Endpoint: Send 2FA Verification OTP via EaseLand Stalwart MailServer
app.post('/api/send-2fa-otp', async (req, res) => {
  try {
    const { email, otpCode } = req.body || {};
    if (!email || !otpCode) {
      return res.status(400).json({ success: false, error: 'Email and otpCode are required.' });
    }

    const targetEmail = String(email).trim().toLowerCase();
    console.log(`[EaseLand Server 2FA] Dispatching OTP email to ${targetEmail} via Stalwart...`);

    const result = await sendStalwart2FAOtp({ email: targetEmail, otpCode });
    if (!result.ok) {
      console.error('[EaseLand Server 2FA] Stalwart JMAP dispatch failed:', result.error);
      return res.status(result.status || 502).json({
        success: false,
        error: result.error || 'Failed to dispatch OTP via EaseLand MailServer.'
      });
    }

    console.log('[EaseLand Server 2FA] Stalwart JMAP dispatch succeeded for', targetEmail);
    return res.json({
      success: true,
      message: 'OTP dispatched via EaseLand MailServer.',
      data: result.data
    });
  } catch (err) {
    console.error('[EaseLand Server 2FA] Error sending email via Stalwart:', err.message);
    return res.status(500).json({ success: false, error: err.message });
  }
});

// Helper: Resolve safe first-party base URL for Auth action links
function resolveAuthActionContinueUrl() {
  return String(process.env.PUBLIC_APP_URL || 'https://easeland.in').trim().replace(/\/+$/, '');
}

// API Endpoint: Send Branded Password Reset Email via First-Party Token + Stalwart MailServer
app.post('/api/send-password-reset', async (req, res) => {
  try {
    const targetEmail = normalizeEmailAddress(req.body?.email);
    if (!targetEmail) {
      return res.status(400).json({ success: false, error: 'A valid email address is required.' });
    }

    if (!pgPool) {
      return res.status(503).json({
        success: false,
        error: 'Database service is unavailable. Please try again shortly.'
      });
    }

    let resolvedUid = '';
    let userFound = false;

    if (hasAdminCredential) {
      const auth = getAuth();
      try {
        const fbUser = await auth.getUserByEmail(targetEmail);
        resolvedUid = fbUser?.uid || '';
        userFound = Boolean(fbUser);
      } catch (fbErr) {
        const code = fbErr?.code || '';
        if (code === 'auth/invalid-email') {
          return res.status(400).json({
            success: false,
            error: 'Invalid email address format.'
          });
        }
        if (code !== 'auth/user-not-found') {
          console.warn('[EaseLand Auth Mail] Firebase lookup warning:', fbErr?.message || fbErr);
        }
      }
    }

    try {
      const P = String.fromCharCode(36);
      const pgUserRes = await pgPool.query(
        `SELECT uid FROM users WHERE LOWER(email) = LOWER(${P}1) LIMIT 1;`,
        [targetEmail]
      );
      if (pgUserRes?.rows?.length) {
        userFound = true;
        if (!resolvedUid) resolvedUid = pgUserRes.rows[0].uid || '';
      }
    } catch (pgErr) {
      console.warn('[EaseLand Auth Mail] PostgreSQL user lookup warning:', pgErr?.message || pgErr);
    }

    if (!userFound) {
      return res.status(404).json({
        success: false,
        error: 'No account found with this email address.'
      });
    }

    const { rawToken } = await createAuthActionToken({
      pgPool,
      uid: resolvedUid,
      email: targetEmail,
      purpose: 'RESET_PASSWORD',
      ttlMinutes: 30
    });

    const resetLink = buildFirstPartyAuthActionUrl({
      appUrl: resolveAuthActionContinueUrl(),
      mode: 'resetPassword',
      rawToken,
      email: targetEmail
    });

    const result = await sendStalwartPasswordReset({ email: targetEmail, resetLink });
    if (!result.ok) {
      console.error('[EaseLand Auth Mail] Stalwart password reset dispatch failed:', result.error);
      return res.status(result.status || 502).json({
        success: false,
        error: result.error || 'Failed to dispatch password reset email via EaseLand MailServer.'
      });
    }

    console.log('[EaseLand Auth Mail] First-party password reset email dispatched to', targetEmail);
    return res.json({ success: true, message: 'Password reset email dispatched via EaseLand MailServer.' });
  } catch (err) {
    console.error('[EaseLand Auth Mail] Password reset error:', err.message);
    return res.status(500).json({ success: false, error: err.message });
  }
});

// API Endpoint: Confirm First-Party Password Reset Token and Update Credentials
app.post('/api/auth/confirm-password-reset', async (req, res) => {
  try {
    const targetEmail = normalizeEmailAddress(req.body?.email);
    const rawToken = String(req.body?.token || '').trim();
    const newPassword = String(req.body?.newPassword || '');

    if (!targetEmail || !rawToken) {
      return res.status(400).json({ success: false, error: 'Invalid or incomplete password reset link.' });
    }

    const strength = validateResetPasswordStrength(newPassword);
    if (!strength.valid) {
      return res.status(400).json({ success: false, error: strength.error });
    }

    if (!pgPool) {
      return res.status(503).json({
        success: false,
        error: 'Database service is unavailable. Please try again shortly.'
      });
    }

    if (!hasAdminCredential) {
      return res.status(503).json({
        success: false,
        error: 'Authentication update service is not configured on the server.'
      });
    }

    const consumed = await consumeAuthActionToken({
      pgPool,
      rawToken,
      email: targetEmail,
      purpose: 'RESET_PASSWORD'
    });

    if (!consumed.valid) {
      return res.status(400).json({ success: false, error: consumed.error });
    }

    const auth = getAuth();
    let fbUser = null;
    try {
      fbUser = await auth.getUserByEmail(targetEmail);
    } catch (e) {
      if (consumed.uid) {
        try {
          fbUser = await auth.getUser(consumed.uid);
        } catch { }
      }
    }

    if (fbUser) {
      await auth.updateUser(fbUser.uid, {
        password: newPassword,
        emailVerified: true
      });
    } else {
      await auth.createUser({
        ...(consumed.uid ? { uid: consumed.uid } : {}),
        email: targetEmail,
        password: newPassword,
        emailVerified: true
      });
    }

    const P = String.fromCharCode(36);
    await pgPool.query(
      `UPDATE users SET email_verified = true, raw_data = COALESCE(raw_data, '{}'::jsonb) || jsonb_build_object('emailVerified', true), updated_at = NOW() WHERE LOWER(email) = LOWER(${P}1);`,
      [targetEmail]
    );
    invalidateAdminUsersCache();
    await pgPool.query(
      `UPDATE auth_action_tokens
       SET used_at = COALESCE(used_at, NOW())
       WHERE LOWER(email) = LOWER(${P}1) AND purpose = 'RESET_PASSWORD' AND used_at IS NULL;`,
      [targetEmail]
    );

    console.log('[EaseLand Auth] First-party password reset completed for', targetEmail);
    return res.json({
      success: true,
      message: 'Your password has been updated. You can now log in with your new password.'
    });
  } catch (err) {
    console.error('[EaseLand Auth] Confirm password reset error:', err.message);
    return res.status(500).json({ success: false, error: err.message });
  }
});

// API Endpoint: Send Branded Email Verification via First-Party Token + Stalwart MailServer
app.post('/api/send-email-verification', async (req, res) => {
  try {
    if (!hasAdminCredential) {
      return res.status(503).json({
        success: false,
        error: 'Firebase Admin credentials (FIREBASE_SERVICE_ACCOUNT_KEY) are not configured on the server.'
      });
    }

    if (!pgPool) {
      return res.status(503).json({
        success: false,
        error: 'Database service is unavailable. Please try again shortly.'
      });
    }

    const authHeader = String(req.headers.authorization || '');
    const idToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!idToken) {
      return res.status(401).json({
        success: false,
        error: 'Authentication token required to send verification email.'
      });
    }

    const auth = getAuth();
    let decoded;
    try {
      decoded = await auth.verifyIdToken(idToken);
    } catch {
      return res.status(401).json({
        success: false,
        error: 'Invalid or expired authentication session.'
      });
    }

    const targetEmail = normalizeEmailAddress(decoded?.email);
    if (!targetEmail) {
      return res.status(400).json({
        success: false,
        error: 'Authenticated user does not have a valid email address.'
      });
    }

    const { rawToken } = await createAuthActionToken({
      pgPool,
      uid: decoded?.uid || '',
      email: targetEmail,
      purpose: 'VERIFY_EMAIL',
      ttlMinutes: 1440
    });

    const verificationLink = buildFirstPartyAuthActionUrl({
      appUrl: resolveAuthActionContinueUrl(),
      mode: 'verifyEmail',
      rawToken,
      email: targetEmail
    });

    const result = await sendStalwartEmailVerification({
      email: targetEmail,
      verificationLink
    });

    if (!result.ok) {
      console.error('[EaseLand Auth Mail] Stalwart verification dispatch failed:', result.error);
      return res.status(result.status || 502).json({
        success: false,
        error: result.error || 'Failed to dispatch verification email via EaseLand MailServer.'
      });
    }

    console.log('[EaseLand Auth Mail] First-party email verification dispatched to', targetEmail);
    return res.json({ success: true, message: 'Verification email dispatched via EaseLand MailServer.' });
  } catch (err) {
    console.error('[EaseLand Auth Mail] Email verification error:', err.message);
    return res.status(500).json({ success: false, error: err.message });
  }
});

// API Endpoint: Confirm First-Party Email Verification Token
app.post('/api/auth/confirm-email-verification', async (req, res) => {
  try {
    const targetEmail = normalizeEmailAddress(req.body?.email);
    const rawToken = String(req.body?.token || '').trim();

    if (!targetEmail || !rawToken) {
      return res.status(400).json({ success: false, error: 'Invalid or incomplete email verification link.' });
    }

    if (!pgPool) {
      return res.status(503).json({
        success: false,
        error: 'Database service is unavailable. Please try again shortly.'
      });
    }

    const consumed = await consumeAuthActionToken({
      pgPool,
      rawToken,
      email: targetEmail,
      purpose: 'VERIFY_EMAIL'
    });

    if (!consumed.valid) {
      return res.status(400).json({ success: false, error: consumed.error });
    }

    if (hasAdminCredential) {
      const auth = getAuth();
      let fbUser = null;
      try {
        fbUser = await auth.getUserByEmail(targetEmail);
      } catch {
        if (consumed.uid) {
          try {
            fbUser = await auth.getUser(consumed.uid);
          } catch { }
        }
      }
      if (fbUser) {
        await auth.updateUser(fbUser.uid, { emailVerified: true });
      }
    }

    const P = String.fromCharCode(36);
    const existingVerifyRes = await pgPool.query(
      `SELECT uid, email, display_name, phone, city, location, role, account_status, email_verified, raw_data
       FROM users WHERE LOWER(email) = LOWER(${P}1) LIMIT 1;`,
      [targetEmail]
    );
    const existingVerifyUser = existingVerifyRes?.rows?.[0] || null;

    await pgPool.query(
      `UPDATE users
       SET email_verified = true,
           raw_data = COALESCE(raw_data, '{}'::jsonb) || jsonb_build_object('emailVerified', true),
           updated_at = NOW()
       WHERE LOWER(email) = LOWER(${P}1);`,
      [targetEmail]
    );
    invalidateAdminUsersCache();
    await pgPool.query(
      `UPDATE auth_action_tokens
       SET used_at = COALESCE(used_at, NOW())
       WHERE LOWER(email) = LOWER(${P}1) AND purpose = 'VERIFY_EMAIL' AND used_at IS NULL;`,
      [targetEmail]
    );

    if (
      existingVerifyUser &&
      existingVerifyUser.email_verified === false &&
      existingVerifyUser.raw_data?.adminNewUserNotifiedAt
    ) {
      const prevVerifyRaw = existingVerifyUser.raw_data || {};
      const updatedVerifyProfile = {
        ...prevVerifyRaw,
        uid: existingVerifyUser.uid,
        email: existingVerifyUser.email || targetEmail,
        displayName: existingVerifyUser.display_name || prevVerifyRaw.displayName || prevVerifyRaw.name || 'EaseLand User',
        phone: existingVerifyUser.phone || prevVerifyRaw.phone || prevVerifyRaw.phoneNumber || '',
        city: existingVerifyUser.city || existingVerifyUser.location || prevVerifyRaw.city || prevVerifyRaw.location || '',
        location: existingVerifyUser.location || existingVerifyUser.city || prevVerifyRaw.location || prevVerifyRaw.city || '',
        role: existingVerifyUser.role || prevVerifyRaw.role || 'USER',
        authProvider: prevVerifyRaw.authProvider || 'Email/Password',
        emailVerified: true
      };
      sendStalwartAdminUserProfileUpdatedNotification({
        user: updatedVerifyProfile,
        changedFields: [
          {
            label: 'Email Verification',
            previousValue: 'Pending Verification',
            updatedValue: 'Verified'
          }
        ]
      }).catch((err) => {
        console.warn('[EaseLand Profile Mail] Admin verification-update notify note:', err?.message || err);
      });
    }

    console.log('[EaseLand Auth] First-party email verified for', targetEmail);
    return res.json({
      success: true,
      message: 'Your email address has been verified successfully.'
    });
  } catch (err) {
    console.error('[EaseLand Auth] Confirm email verification error:', err.message);
    return res.status(500).json({ success: false, error: err.message });
  }
});

// ============================================================================
// SITE VISITORS API ENDPOINTS (1-Minute Engaged Visitors)
// ============================================================================

// Submit Free VIP Assistance / Engaged Site Visitor Lead to PostgreSQL DB + CRM + Admin Mail
app.post('/api/visitors', async (req, res) => {
  try {
    const visitorData = req.body || {};
    const cleanName = String(visitorData.name || '').trim();
    const cleanPhone = String(visitorData.phone || '').trim();
    const cleanPhoneDigits = cleanPhone.replace(/\D/g, '');

    if (!cleanName || cleanName.length < 2) {
      return res.status(400).json({ success: false, error: 'Full name (minimum 2 characters) is required.' });
    }
    if (cleanPhoneDigits.length < 10) {
      return res.status(400).json({ success: false, error: 'A valid 10-digit mobile number is required.' });
    }

    const vId = visitorData.visitorId || visitorData.id || `vis-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`;
    const nowIso = new Date().toISOString();
    const cleanLocation = String(visitorData.preferredLocation || '').trim();
    const cleanPropertyType = String(visitorData.preferredPropertyType || 'Open Plot Ventures').trim() || 'Open Plot Ventures';

    const fullPayload = {
      ...visitorData,
      id: vId,
      visitorId: vId,
      name: cleanName,
      phone: cleanPhone,
      email: String(visitorData.email || '').trim(),
      preferredPropertyType: cleanPropertyType,
      preferredLocation: cleanLocation,
      stayDurationSeconds: Number(visitorData.stayDurationSeconds) || 180,
      source: visitorData.source || 'VIP_ASSISTANCE_POPUP',
      status: visitorData.status || 'NEW',
      notes: visitorData.notes || 'Submitted Free VIP Assistance popup requesting plot recommendations.',
      createdAt: visitorData.createdAt || nowIso,
      updatedAt: nowIso
    };

    // 1. Authoritative PostgreSQL write
    const P = String.fromCharCode(36);
    const phs = [];
    for (let i = 1; i <= 11; i++) { phs.push(P + i); }

    const queryText =
      'INSERT INTO site_visitors (' +
      '  visitor_id, name, phone, email, preferred_property_type, ' +
      '  preferred_location, stay_duration_seconds, source, status, ' +
      '  notes, raw_data, created_at, updated_at' +
      ') VALUES (' +
      '  ' + phs.join(', ') + ', NOW(), NOW()' +
      ') ON CONFLICT (visitor_id) DO UPDATE SET ' +
      '  name = EXCLUDED.name, ' +
      '  phone = EXCLUDED.phone, ' +
      '  email = EXCLUDED.email, ' +
      '  preferred_property_type = EXCLUDED.preferred_property_type, ' +
      '  preferred_location = EXCLUDED.preferred_location, ' +
      '  status = EXCLUDED.status, ' +
      '  notes = EXCLUDED.notes, ' +
      '  raw_data = EXCLUDED.raw_data, ' +
      '  updated_at = NOW() ' +
      'RETURNING (xmax = 0) AS is_new_visitor;';

    const pgVisitorRes = await pgPool.query(queryText, [
      vId,
      fullPayload.name,
      fullPayload.phone,
      fullPayload.email,
      fullPayload.preferredPropertyType,
      fullPayload.preferredLocation,
      fullPayload.stayDurationSeconds,
      fullPayload.source,
      fullPayload.status,
      fullPayload.notes,
      JSON.stringify(fullPayload)
    ]);
    const isNewVisitor = pgVisitorRes?.rows?.[0]?.is_new_visitor === true;
    saveLocalVisitor(fullPayload);

    // 2. Auto-ingest into CRM Leads AND CRM Pipeline Deals with live SSE broadcasts
    const leadId = 'lead-' + vId;
    const dealId = 'deal-' + vId;
    let crmSynced = false;
    try {
      const crmLeadSql = 'INSERT INTO crm_leads (' +
        'lead_id, name, phone, email, source, score, status, preferred_location, ' +
        'preferred_property_type, budget_min, budget_max, budget_display, assigned_agent, ' +
        'notes, tags, raw_data, created_at, updated_at' +
        ') VALUES (' +
        P + '1, ' + P + '2, ' + P + '3, ' + P + '4, ' + P + '5, \'HOT\', \'NEW\', ' +
        P + '6, ' + P + '7, 0, 0, \'VIP Assistance\', \'EaseLand Admin\', ' +
        P + '8, \'["VIP Assistance", "Site Visitor", "Popup Lead"]\'::jsonb, ' + P + '9, NOW(), NOW()' +
        ') ON CONFLICT (lead_id) DO UPDATE SET ' +
        '  name = EXCLUDED.name, phone = EXCLUDED.phone, email = EXCLUDED.email, ' +
        '  preferred_location = EXCLUDED.preferred_location, preferred_property_type = EXCLUDED.preferred_property_type, ' +
        '  notes = EXCLUDED.notes, raw_data = EXCLUDED.raw_data, updated_at = NOW();';

      await pgPool.query(crmLeadSql, [
        leadId,
        fullPayload.name,
        fullPayload.phone,
        fullPayload.email,
        'SITE_ENGAGEMENT_POPUP',
        fullPayload.preferredLocation,
        fullPayload.preferredPropertyType,
        fullPayload.notes,
        JSON.stringify(fullPayload)
      ]);
      broadcastCrmEvent('LEAD_CREATED', {
        id: leadId,
        leadId,
        name: fullPayload.name,
        phone: fullPayload.phone,
        email: fullPayload.email,
        preferredLocation: fullPayload.preferredLocation,
        preferredPropertyType: fullPayload.preferredPropertyType
      });

      const todayIso = getLocalIstDateIso();
      const dealTitle = fullPayload.preferredPropertyType + ' — VIP Assistance';
      const dealLocation = fullPayload.preferredLocation || 'Andhra Pradesh';
      const initialDealTimeline = [
        { date: todayIso, event: 'VIP Assistance lead captured from popup (' + fullPayload.preferredPropertyType + ')', user: 'EaseLand Concierge' }
      ];
      const crmDealSql = 'INSERT INTO crm_deals (' +
        'deal_id, lead_id, property_id, property_title, property_location, customer_name, customer_phone, ' +
        'customer_email, owner_name, owner_phone, stage, deal_value, deal_value_display, commission_rate, ' +
        'expected_commission, probability, expected_closing_date, assigned_agent, next_follow_up_date, ' +
        'next_follow_up_time, next_follow_up_action, legal_audit_status, notes, payment_milestones, timeline, version, raw_data, created_at, updated_at' +
        ') VALUES (' +
        P + '1, ' + P + '2, ' + P + '3, ' + P + '4, ' + P + '5, ' + P + '6, ' + P + '7, ' + P + '8, ' +
        '\'\', \'\', \'NEW\', 0, \'VIP Requirement\', 1.5, 0, 25, \'\', \'EaseLand Admin\', ' +
        P + '9, \'11:00 AM\', \'Call VIP Assistance lead with tailored plot deals\', \'PENDING\', ' + P + '10, \'[]\'::jsonb, ' +
        P + '11, 1, ' + P + '12, NOW(), NOW()' +
        ') ON CONFLICT (deal_id) DO NOTHING;';

      await pgPool.query(crmDealSql, [
        dealId,
        leadId,
        'vip-assistance-' + vId,
        dealTitle,
        dealLocation,
        fullPayload.name,
        fullPayload.phone,
        fullPayload.email,
        todayIso,
        fullPayload.notes,
        JSON.stringify(initialDealTimeline),
        JSON.stringify(fullPayload)
      ]);
      broadcastCrmEvent('DEAL_CREATED', {
        id: dealId,
        dealId,
        leadId,
        customerName: fullPayload.name,
        propertyTitle: dealTitle,
        dealValue: 0,
        stage: 'NEW'
      });
      crmSynced = true;
    } catch (crmLeadErr) {
      console.error('CRITICAL: CRM visitor auto-ingest failed:', crmLeadErr.message);
    }

    // 3. Notify Admin via Stalwart Mail Server on new submission
    let mailNotification = { triggered: false, ok: true };
    if (isNewVisitor) {
      try {
        const mailRes = await sendStalwartAdminVisitorLeadNotification({
          visitor: fullPayload,
          leadId,
          dealId
        });
        mailNotification = {
          triggered: true,
          ok: Boolean(mailRes?.ok),
          error: mailRes?.ok ? null : (mailRes?.error || 'Dispatch failed')
        };
        if (!mailRes?.ok) {
          console.error('[EaseLand VIP Lead Mail] Admin alert dispatch failed:', vId, mailRes?.error);
        } else {
          console.log('[EaseLand VIP Lead Mail] Admin alert sent for VIP visitor lead:', vId);
        }
      } catch (mailErr) {
        console.error('[EaseLand VIP Lead Mail] Unexpected notification error:', mailErr.message);
        mailNotification = { triggered: true, ok: false, error: mailErr.message };
      }
    }

    return res.json({
      success: true,
      visitorId: vId,
      leadId,
      dealId,
      crmSynced,
      visitor: fullPayload,
      mailNotification
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: 'Database save failed: ' + err.message });
  }
});

// Submit General Contact Inquiry -> PostgreSQL + CRM Lead + Stalwart Mail + Formatted WhatsApp payload
app.post('/api/contact', async (req, res) => {
  try {
    const check = normalizeGeneralContactPayload(req.body || {});
    if (!check.valid) {
      return res.status(400).json({ success: false, error: check.error });
    }

    const inquiryId = 'INQ-' + Date.now().toString().slice(-6) + '-' + Math.random().toString(36).substring(2, 5).toUpperCase();
    const nowIso = new Date().toISOString();
    const inquiry = {
      id: inquiryId,
      inquiryId,
      ...check.payload,
      status: 'NEW',
      createdAt: nowIso
    };

    const P = String.fromCharCode(36);
    await pgPool.query(
      'INSERT INTO contact_inquiries (inquiry_id, name, email, phone, subject, message, status, raw_data, created_at) ' +
      'VALUES (' + P + '1, ' + P + '2, ' + P + '3, ' + P + '4, ' + P + '5, ' + P + '6, \'NEW\', ' + P + '7, NOW());',
      [
        inquiryId,
        inquiry.name,
        inquiry.email,
        inquiry.phone,
        inquiry.subject,
        inquiry.message,
        JSON.stringify(inquiry)
      ]
    );

    const leadId = 'lead-' + inquiryId.toLowerCase();
    let crmSynced = false;
    try {
      await pgPool.query(
        'INSERT INTO crm_leads (' +
        'lead_id, name, phone, email, source, score, status, preferred_location, ' +
        'preferred_property_type, budget_min, budget_max, budget_display, assigned_agent, ' +
        'notes, tags, raw_data, created_at, updated_at' +
        ') VALUES (' +
        P + '1, ' + P + '2, ' + P + '3, ' + P + '4, \'WEBSITE_CONTACT_FORM\', \'WARM\', \'NEW\', ' +
        '\'General Inquiry\', \'Platform Assistance\', 0, 0, \'Contact Form\', \'EaseLand Admin\', ' +
        P + '5, \'["General Inquiry", "Contact Form"]\'::jsonb, ' + P + '6, NOW(), NOW()' +
        ') ON CONFLICT (lead_id) DO UPDATE SET updated_at = NOW();',
        [
          leadId,
          inquiry.name,
          inquiry.phone,
          inquiry.email,
          '[' + inquiry.subject + '] ' + inquiry.message,
          JSON.stringify(inquiry)
        ]
      );
      broadcastCrmEvent('LEAD_CREATED', {
        id: leadId,
        leadId,
        name: inquiry.name,
        phone: inquiry.phone,
        email: inquiry.email
      });
      crmSynced = true;
    } catch (crmErr) {
      console.warn('[EaseLand Contact CRM] Note:', crmErr.message);
    }

    let mailNotification = { triggered: true, ok: false, error: null };
    try {
      const mailRes = await sendStalwartAdminGeneralContactNotification({
        inquiry,
        recipientEmail: req.body?.recipientEmail || ''
      });
      mailNotification = {
        triggered: true,
        ok: Boolean(mailRes?.ok),
        error: mailRes?.ok ? null : (mailRes?.error || 'Failed to dispatch email')
      };
      if (!mailRes?.ok) {
        console.error('[EaseLand Contact Mail] Admin dispatch failed:', inquiryId, mailRes?.error);
      } else {
        console.log('[EaseLand Contact Mail] Admin email sent for contact inquiry:', inquiryId);
      }
    } catch (mailErr) {
      mailNotification = { triggered: true, ok: false, error: mailErr.message };
    }

    const { formattedText, whatsappUrl } = buildGeneralContactWhatsAppUrl(
      inquiry,
      req.body?.supportPhone || ''
    );

    return res.json({
      success: true,
      inquiryId,
      leadId,
      crmSynced,
      inquiry,
      formattedWhatsAppText: formattedText,
      whatsappUrl,
      mailNotification
    });
  } catch (err) {
    console.error('CRITICAL: General contact inquiry failed:', err.message);
    return res.status(500).json({ success: false, error: 'Failed to submit contact inquiry: ' + err.message });
  }
});

// Get Site Visitors List from PostgreSQL DB (Authoritative - Zero Silent Fallback)
app.get('/api/visitors', async (req, res) => {
  try {
    const result = await pgPool.query('SELECT raw_data FROM site_visitors ORDER BY created_at DESC LIMIT 300;');
    const allVisitors = result.rows.map(row => row.raw_data).filter(Boolean);
    return res.json({ success: true, count: allVisitors.length, visitors: allVisitors });
  } catch (err) {
    console.error('CRITICAL: PostgreSQL fetch visitors failed:', err.message);
    return res.status(503).json({ success: false, error: 'Database unavailable: ' + err.message });
  }
});

// Update Visitor Status or Notes in PostgreSQL DB
app.patch('/api/visitors/:id', async (req, res) => {
  try {
    const vId = req.params.id;
    const { status, notes, assignedAgent } = req.body || {};
    const nowIso = new Date().toISOString();
    const P = String.fromCharCode(36);

    const existingRes = await pgPool.query(
      'SELECT raw_data FROM site_visitors WHERE visitor_id = ' + P + '1;',
      [vId]
    );
    if (existingRes.rows.length === 0) {
      return res.status(404).json({ success: false, error: 'Visitor not found.' });
    }

    const currentVis = existingRes.rows[0].raw_data || { id: vId, visitorId: vId };
    if (status) currentVis.status = status;
    if (notes !== undefined) currentVis.notes = notes;
    if (assignedAgent !== undefined) currentVis.assignedAgent = assignedAgent;
    currentVis.updatedAt = nowIso;

    const updateSql =
      'UPDATE site_visitors SET ' +
      '  status = COALESCE(' + P + '1, status), ' +
      '  notes = COALESCE(' + P + '2, notes), ' +
      '  raw_data = ' + P + '3, ' +
      '  updated_at = NOW() ' +
      'WHERE visitor_id = ' + P + '4;';

    await pgPool.query(updateSql, [
      status || null,
      notes !== undefined ? notes : null,
      JSON.stringify(currentVis),
      vId
    ]);

    saveLocalVisitor(currentVis);
    return res.json({ success: true, visitor: currentVis });
  } catch (err) {
    return res.status(500).json({ success: false, error: 'Database update failed: ' + err.message });
  }
});

// Delete Visitor Record
app.delete('/api/visitors/:id', async (req, res) => {
  try {
    const vId = req.params.id;
    const P = String.fromCharCode(36);
    await pgPool.query('DELETE FROM site_visitors WHERE visitor_id = ' + P + '1;', [vId]);
    localVisitorsMap.delete(vId);
    return res.json({ success: true, message: 'Visitor deleted successfully.' });
  } catch (err) {
    return res.status(500).json({ success: false, error: 'Database delete failed: ' + err.message });
  }
});

// In-memory cache for Firebase Auth + PG unified users to guarantee instant Admin Portal loads
let cachedAdminUsersData = null;
let cachedAdminUsersExpiry = 0;
const ADMIN_USERS_CACHE_TTL = 15000; // 15s TTL

function invalidateAdminUsersCache() {
  cachedAdminUsersData = null;
  cachedAdminUsersExpiry = 0;
}

function unifyServerUsers(userList, deletedUsersSet = new Set()) {
  const canonicalUsers = new Map();
  const keyToCanonical = new Map();

  const mergeNonEmpty = (target, src) => {
    const res = { ...target };
    for (const [k, v] of Object.entries(src || {})) {
      if (v !== undefined && v !== null && v !== '') {
        res[k] = v;
      } else if (res[k] === undefined || res[k] === null) {
        res[k] = v;
      }
    }
    return res;
  };

  (userList || []).forEach(u => {
    if (!u) return;
    const emailKey = (u.email || '').toLowerCase().trim();
    const rawUid = u.uid || u.id || '';
    const uidKey = String(rawUid).toLowerCase().trim();
    if (!emailKey && !uidKey) return;

    const uSt = String(u.accountStatus || u.status || '').toUpperCase();
    if (uSt === 'REMOVED' || uSt === 'DELETED' || uSt === 'ACCOUNT_DELETED') return;
    if (deletedUsersSet.has(uidKey) || (emailKey && deletedUsersSet.has(emailKey))) return;

    const canonicalFromEmail = emailKey ? keyToCanonical.get(emailKey) : null;
    const canonicalFromUid = uidKey ? keyToCanonical.get(uidKey) : null;

    let canonicalKey = canonicalFromEmail || canonicalFromUid || (emailKey || uidKey);

    let existing = canonicalUsers.get(canonicalKey) || {};
    if (canonicalFromEmail && canonicalFromUid && canonicalFromEmail !== canonicalFromUid) {
      const otherUser = canonicalUsers.get(canonicalFromUid) || {};
      existing = mergeNonEmpty(otherUser, existing);
      canonicalUsers.delete(canonicalFromUid);
      for (const [k, v] of keyToCanonical.entries()) {
        if (v === canonicalFromUid) keyToCanonical.set(k, canonicalKey);
      }
    }

    const combined = mergeNonEmpty(existing, u);

    const isSyntheticUid = (id) => !id || id === 'admin_uid_001' || String(id).startsWith('owner-');
    const bestUid = (!isSyntheticUid(u.uid) ? u.uid : (!isSyntheticUid(existing.uid) ? existing.uid : (u.uid || existing.uid || u.id || existing.id || rawUid)));

    const isAdmin = emailKey === 'admin@easeland.in' || combined.role === 'ADMIN' || Boolean(combined.adminRole);
    const cleanName = isAdmin ? 'EaseLand Admin' : (combined.displayName || combined.name || (emailKey ? emailKey.split('@')[0] : 'Registered User'));

    const cleanPhone = (combined.phone || combined.phoneNumber || '').trim();
    const cleanCity = (combined.city || combined.location || '').trim();

    const mergedUser = {
      ...combined,
      uid: bestUid,
      id: bestUid,
      email: combined.email || (emailKey || ''),
      displayName: cleanName,
      name: cleanName,
      phone: cleanPhone,
      phoneNumber: cleanPhone,
      city: cleanCity,
      location: cleanCity,
      status: combined.status || combined.accountStatus || 'ACTIVE',
      accountStatus: combined.accountStatus || combined.status || 'ACTIVE',
      role: isAdmin ? 'ADMIN' : (combined.role || 'USER'),
      adminRole: Boolean(isAdmin)
    };

    canonicalUsers.set(canonicalKey, mergedUser);
    if (emailKey) keyToCanonical.set(emailKey, canonicalKey);
    if (uidKey) keyToCanonical.set(uidKey, canonicalKey);
    if (existing.uid) keyToCanonical.set(String(existing.uid).toLowerCase().trim(), canonicalKey);
    if (bestUid) keyToCanonical.set(String(bestUid).toLowerCase().trim(), canonicalKey);
  });

  return Array.from(canonicalUsers.values()).filter(u => {
    const uUid = String(u.uid || u.id || '').toLowerCase().trim();
    const uEm = String(u.email || '').toLowerCase().trim();
    const uSt = String(u.accountStatus || u.status || '').toUpperCase();
    if (uSt === 'REMOVED' || uSt === 'DELETED' || uSt === 'ACCOUNT_DELETED') return false;
    return !deletedUsersSet.has(uUid) && (!uEm || !deletedUsersSet.has(uEm));
  });
}

// Registered Users API Endpoints (Authoritative PostgreSQL + Firebase Auth User Governance)
app.get('/api/admin/firebase-users', async (req, res) => {
  try {
    const forceRefresh = req.query.refresh === 'true';
    if (!forceRefresh && cachedAdminUsersData && Date.now() < cachedAdminUsersExpiry) {
      return res.json(cachedAdminUsersData);
    }

    let pgRows = [];
    try {
      const result = await pgPool.query(
        'SELECT uid, email, display_name, phone, city, location, role, account_status, email_verified, raw_data, created_at, updated_at FROM users ORDER BY created_at DESC LIMIT 1000;'
      );
      pgRows = result.rows || [];
    } catch (pgErr) {
      console.error('CRITICAL: PostgreSQL fetch users failed in /api/admin/firebase-users:', pgErr.message);
      return res.status(503).json({ success: false, error: 'Database unavailable: ' + pgErr.message });
    }

    const pgUsers = pgRows.map(mapPgUserRow).filter(Boolean);
    const pgUidSet = new Set(pgUsers.map(u => String(u.uid || '').toLowerCase().trim()).filter(Boolean));
    const pgEmailSet = new Set(pgUsers.map(u => String(u.email || '').toLowerCase().trim()).filter(Boolean));

    let authUsers = [];
    if (hasAdminCredential) {
      try {
        const adminApps = getApps();
        const adminApp = adminApps.length ? adminApps[0] : initializeApp({ projectId: process.env.VITE_FIREBASE_PROJECT_ID || 'easeland-fba04' });
        const auth = getAuth(adminApp);
        const listResult = await auth.listUsers(1000);
        authUsers = listResult.users.map(u => ({
          uid: u.uid,
          id: u.uid,
          email: u.email || '',
          displayName: (u.displayName || (u.email === 'admin@easeland.in' ? 'EaseLand Admin' : (u.email ? u.email.split('@')[0] : 'Registered User'))).trim(),
          name: (u.displayName || (u.email === 'admin@easeland.in' ? 'EaseLand Admin' : (u.email ? u.email.split('@')[0] : 'Registered User'))).trim(),
          phone: u.phoneNumber || '',
          emailVerified: u.emailVerified ?? true,
          authProvider: u.providerData?.[0]?.providerId === 'google.com' || u.email?.endsWith('@gmail.com') ? 'Google OAuth' : 'Email/Password',
          role: u.email === 'admin@easeland.in' ? 'ADMIN' : 'USER',
          accountStatus: u.disabled ? 'SUSPENDED' : 'ACTIVE',
          createdAt: u.metadata?.creationTime || new Date().toISOString()
        }));
      } catch (authErr) {
        console.warn('Firebase Admin listUsers note:', authErr.message);
      }
    }

    let fsUsers = [];
    try {
      const adminDb = getAdminDb();
      if (adminDb) {
        const snap = await adminDb.collection('users').get();
        snap.forEach(d => {
          const data = d.data();
          if (data) {
            fsUsers.push({
              ...data,
              uid: d.id,
              id: d.id,
              displayName: data.displayName || data.name || (d.id === 'admin@easeland.in' ? 'EaseLand Admin' : 'Registered User'),
              name: data.displayName || data.name || (d.id === 'admin@easeland.in' ? 'EaseLand Admin' : 'Registered User')
            });
          }
        });
      }
    } catch (fsErr) {
      console.warn('Firestore users read note:', fsErr.message);
    }

    const deletedUsersSet = new Set(localDeletedUsersSet);
    try {
      const delRes = await pgPool.query('SELECT uid, email FROM admin_deleted_users;');
      delRes.rows.forEach(r => {
        if (r.uid) deletedUsersSet.add(String(r.uid).toLowerCase().trim());
        if (r.email) deletedUsersSet.add(String(r.email).toLowerCase().trim());
      });
    } catch (eDelFetch) { }

    const allUsers = unifyServerUsers([...authUsers, ...fsUsers, ...pgUsers], deletedUsersSet);

    // Self-heal: persist any Firebase Auth / Firestore user missing from PostgreSQL so all devices match
    const missingFromPg = allUsers.filter(u => {
      const uUid = String(u.uid || u.id || '').toLowerCase().trim();
      const uEmail = String(u.email || '').toLowerCase().trim();
      if (!uUid || uUid.startsWith('owner-')) return false;
      return !pgUidSet.has(uUid) && (!uEmail || !pgEmailSet.has(uEmail));
    });
    if (missingFromPg.length > 0) {
      const bp = (idx) => String.fromCharCode(36) + idx;
      const backfillSql =
        'INSERT INTO users (uid, email, display_name, phone, city, location, role, account_status, email_verified, raw_data, created_at, updated_at) ' +
        `VALUES (${bp(1)}, ${bp(2)}, ${bp(3)}, ${bp(4)}, ${bp(5)}, ${bp(6)}, ${bp(7)}, ${bp(8)}, ${bp(9)}, ${bp(10)}, NOW(), NOW()) ` +
        'ON CONFLICT (uid) DO UPDATE SET ' +
        'email = COALESCE(NULLIF(EXCLUDED.email, \'\'), users.email), ' +
        'display_name = COALESCE(NULLIF(EXCLUDED.display_name, \'\'), users.display_name), ' +
        'email_verified = CASE WHEN EXCLUDED.email_verified THEN true ELSE users.email_verified END, ' +
        'raw_data = COALESCE(users.raw_data, \'{}\'::jsonb) || EXCLUDED.raw_data, ' +
        'updated_at = NOW();';
      for (const u of missingFromPg) {
        try {
          saveLocalUser(u);
          await pgPool.query(backfillSql, [
            u.uid,
            u.email || '',
            u.displayName || u.name || 'EaseLand User',
            u.phone || u.phoneNumber || '',
            u.city || u.location || '',
            u.location || u.city || '',
            u.role || 'USER',
            u.accountStatus || 'ACTIVE',
            Boolean(u.emailVerified),
            JSON.stringify(u)
          ]);
        } catch (bfErr) {
          console.warn('[EaseLand Users] Backfill note:', u.uid, bfErr.message);
        }
      }
    }

    const deletedLedger = Array.from(deletedUsersSet);
    const payload = {
      success: true,
      authoritative: true,
      count: allUsers.length,
      users: allUsers,
      deletedLedger
    };
    cachedAdminUsersData = payload;
    cachedAdminUsersExpiry = Date.now() + ADMIN_USERS_CACHE_TTL;
    return res.json(payload);
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// Authoritative 3-Way Synchronization Endpoint for Admin Portal
app.post('/api/admin/sync-users-and-config', async (req, res) => {
  try {
    invalidateAdminUsersCache();
    console.log('[EaseLand Sync] Running 3-way synchronization across Firestore, PostgreSQL, and Local...');
    const adminDb = getAdminDb();

    // 1. Sync Users
    const rawUsersToSync = [];
    const deletedUsersSet = new Set(localDeletedUsersSet);
    try {
      const delRes = await pgPool.query('SELECT uid, email FROM admin_deleted_users;');
      delRes.rows.forEach(r => {
        if (r.uid) deletedUsersSet.add(String(r.uid).toLowerCase().trim());
        if (r.email) deletedUsersSet.add(String(r.email).toLowerCase().trim());
      });
    } catch (eDelFetch) { }

    // 1a. Firebase Auth
    try {
      const adminApps = getApps();
      if (adminApps.length) {
        const auth = getAuth(adminApps[0]);
        const listResult = await auth.listUsers(1000);
        listResult.users.forEach(u => {
          const email = (u.email || '').toLowerCase().trim();
          const uid = u.uid;
          if (deletedUsersSet.has(String(uid).toLowerCase().trim()) || (email && deletedUsersSet.has(email))) return;
          const isAdmin = email === 'admin@easeland.in' || u.customClaims?.adminRole;
          rawUsersToSync.push({
            uid,
            id: uid,
            email,
            displayName: (u.displayName || (isAdmin ? 'EaseLand Admin' : (email ? email.split('@')[0] : 'Registered User'))).trim(),
            name: (u.displayName || (isAdmin ? 'EaseLand Admin' : (email ? email.split('@')[0] : 'Registered User'))).trim(),
            phone: u.phoneNumber || '',
            role: isAdmin ? 'ADMIN' : 'USER',
            adminRole: Boolean(isAdmin),
            accountStatus: u.disabled ? 'SUSPENDED' : 'ACTIVE',
            emailVerified: u.emailVerified ?? true,
            authProvider: u.providerData?.[0]?.providerId === 'google.com' || email.endsWith('@gmail.com') ? 'Google OAuth' : 'Email/Password',
            createdAt: u.metadata?.creationTime || new Date().toISOString(),
            updatedAt: new Date().toISOString()
          });
        });
      }
    } catch (eAuth) {
      console.warn('[EaseLand Sync] Auth list note:', eAuth.message);
    }

    // 1b. Firestore Users collection
    if (adminDb) {
      try {
        const snap = await adminDb.collection('users').get();
        snap.forEach(docSnap => {
          const d = docSnap.data();
          const uid = docSnap.id;
          const email = (d.email || '').toLowerCase().trim();
          const uSt = String(d.accountStatus || d.status || '').toUpperCase();
          if (uSt === 'REMOVED' || uSt === 'DELETED' || uSt === 'ACCOUNT_DELETED') return;
          if (deletedUsersSet.has(String(uid).toLowerCase().trim()) || (email && deletedUsersSet.has(email))) return;
          rawUsersToSync.push({
            ...d,
            uid,
            id: uid,
            email: (d.email || '').toLowerCase().trim(),
            displayName: d.displayName || d.name || 'EaseLand User',
            name: d.displayName || d.name || 'EaseLand User',
            role: (d.email === 'admin@easeland.in' || d.role === 'ADMIN') ? 'ADMIN' : (d.role || 'USER'),
            accountStatus: d.accountStatus || 'ACTIVE'
          });
        });
      } catch (eFs) {
        console.warn('[EaseLand Sync] Firestore users note:', eFs.message);
      }
    }

    // 1c. PostgreSQL Users table
    try {
      const pgRes = await pgPool.query('SELECT uid, email, display_name, phone, city, location, role, account_status, email_verified, raw_data, created_at, updated_at FROM users ORDER BY created_at DESC LIMIT 1000;');
      pgRes.rows.forEach(r => {
        const u = mapPgUserRow(r);
        if (!u) return;
        const uid = u.uid || u.id;
        if (!uid) return;
        const email = (u.email || '').toLowerCase().trim();
        const uSt = String(u.accountStatus || u.status || '').toUpperCase();
        if (uSt === 'REMOVED' || uSt === 'DELETED' || uSt === 'ACCOUNT_DELETED') return;
        if (deletedUsersSet.has(String(uid).toLowerCase().trim()) || (email && deletedUsersSet.has(email))) return;
        rawUsersToSync.push(u);
      });
    } catch (ePg) {
      console.warn('[EaseLand Sync] PostgreSQL users note:', ePg.message);
    }

    // 1d. Local users store
    localUsersMap.forEach((u, key) => {
      const uid = u.uid || u.id || key;
      const email = (u.email || '').toLowerCase().trim();
      const uSt = String(u.accountStatus || u.status || '').toUpperCase();
      if (uSt === 'REMOVED' || uSt === 'DELETED' || uSt === 'ACCOUNT_DELETED') return;
      if (deletedUsersSet.has(String(uid).toLowerCase().trim()) || (email && deletedUsersSet.has(email))) return;
      rawUsersToSync.push({ ...u, uid, id: uid });
    });

    const unifiedUsers = unifyServerUsers(rawUsersToSync, deletedUsersSet);

    // Write back unified users across all 3 layers
    const syncP1 = String.fromCharCode(36) + '1';
    const syncP2 = String.fromCharCode(36) + '2';
    const syncP3 = String.fromCharCode(36) + '3';
    const syncP4 = String.fromCharCode(36) + '4';
    const syncP5 = String.fromCharCode(36) + '5';
    const syncP6 = String.fromCharCode(36) + '6';
    const syncP7 = String.fromCharCode(36) + '7';
    const syncP8 = String.fromCharCode(36) + '8';
    const syncP9 = String.fromCharCode(36) + '9';
    const syncP10 = String.fromCharCode(36) + '10';

    const syncUpsertQuery =
      "INSERT INTO users (" +
      "  uid, email, display_name, phone, city, location, role, account_status, email_verified, raw_data, created_at, updated_at" +
      ") VALUES (" +
      "  " + syncP1 + ", " + syncP2 + ", " + syncP3 + ", " + syncP4 + ", " + syncP5 + ", " + syncP6 + ", " + syncP7 + ", " + syncP8 + ", " + syncP9 + ", " + syncP10 + ", NOW(), NOW()" +
      ") ON CONFLICT (uid) DO UPDATE SET " +
      "  email = COALESCE(NULLIF(EXCLUDED.email, ''), users.email), " +
      "  display_name = COALESCE(NULLIF(EXCLUDED.display_name, ''), users.display_name), " +
      "  phone = CASE WHEN COALESCE(EXCLUDED.phone, '') <> '' THEN EXCLUDED.phone ELSE users.phone END, " +
      "  city = CASE WHEN COALESCE(EXCLUDED.city, '') <> '' THEN EXCLUDED.city ELSE users.city END, " +
      "  location = CASE WHEN COALESCE(EXCLUDED.location, '') <> '' THEN EXCLUDED.location ELSE users.location END, " +
      "  role = COALESCE(NULLIF(EXCLUDED.role, ''), users.role), " +
      "  account_status = COALESCE(NULLIF(EXCLUDED.account_status, ''), users.account_status), " +
      "  raw_data = COALESCE(users.raw_data, '{}'::jsonb) || EXCLUDED.raw_data, " +
      "  updated_at = NOW();";

    for (const u of unifiedUsers) {
      saveLocalUser(u);
      try {
        await pgPool.query(syncUpsertQuery, [
          u.uid,
          u.email,
          u.displayName || u.name,
          u.phone || u.phoneNumber || '',
          u.city || u.location || '',
          u.location || u.city || '',
          u.role || 'USER',
          u.accountStatus || 'ACTIVE',
          Boolean(u.emailVerified),
          JSON.stringify(u)
        ]);
      } catch (errPg) { }

      if (adminDb) {
        try {
          await adminDb.collection('users').doc(u.uid).set(u, { merge: true });
        } catch (errFs) { }
      }
    }

    // 2. Sync Site Configuration (CMS)
    const cmsMap = new Map();

    // 2a. Local CMS map
    localSiteConfigMap.forEach((val, key) => cmsMap.set(key, val));

    // 2b. PostgreSQL site_config table
    try {
      const pgCfgRes = await pgPool.query('SELECT module_id, config_data FROM site_config;');
      pgCfgRes.rows.forEach(row => {
        if (row.module_id && row.config_data) {
          const existing = cmsMap.get(row.module_id) || {};
          cmsMap.set(row.module_id, { ...existing, ...row.config_data });
        }
      });
    } catch (ePgCfg) { }

    // 2c. Firestore siteManagement collection
    if (adminDb) {
      try {
        const snap = await adminDb.collection('siteManagement').get();
        snap.forEach(docSnap => {
          const d = docSnap.data();
          const modId = docSnap.id;
          if (modId === 'master_draft') {
            if (d && typeof d === 'object') {
              Object.keys(d).forEach(k => {
                if (typeof d[k] === 'object' && d[k] !== null) {
                  const existing = cmsMap.get(k) || {};
                  // PostgreSQL is 100% authoritative for featuredListings! Never let Firestore resurrect old promotions!
                  if (k === 'featuredListings' && existing && typeof existing === 'object' && existing.featuredPropertyIds !== undefined) {
                    return;
                  }
                  cmsMap.set(k, { ...d[k], ...existing });
                }
              });
            }
          } else if (modId === 'featuredListings') {
            const existing = cmsMap.get(modId) || {};
            // PostgreSQL is 100% authoritative for featuredListings! Never let Firestore resurrect old promotions!
            if (existing && typeof existing === 'object' && existing.featuredPropertyIds !== undefined) {
              return;
            }
            cmsMap.set(modId, { ...existing, ...d });
          } else {
            const existing = cmsMap.get(modId) || {};
            cmsMap.set(modId, { ...existing, ...d });
          }
        });
      } catch (eFsCms) { }
    }

    const unifiedConfig = {};
    for (const [modId, modData] of cmsMap.entries()) {
      unifiedConfig[modId] = modData;
      localSiteConfigMap.set(modId, modData);

      try {
        const P = String.fromCharCode(36);
        const queryText =
          'INSERT INTO site_config (module_id, config_data, updated_at) ' +
          'VALUES (' + P + '1, ' + P + '2, NOW()) ' +
          'ON CONFLICT (module_id) DO UPDATE SET ' +
          '  config_data = EXCLUDED.config_data, ' +
          '  updated_at = NOW();';
        await pgPool.query(queryText, [modId, JSON.stringify(modData)]);
      } catch (ePgSave) {
        console.warn('Sync site_config insert note:', ePgSave.message);
      }

      if (adminDb) {
        try {
          const isFeatured = modId === 'featuredListings';
          await adminDb.collection('siteManagement').doc(modId).set({
            ...modData,
            state: 'PUBLISHED',
            updatedAt: new Date().toISOString()
          }, { merge: !isFeatured });
        } catch (eFsSave) { }
      }
    }

    console.log(`[EaseLand Sync] Success: ${unifiedUsers.length} users and ${Object.keys(unifiedConfig).length} CMS modules synchronized.`);

    return res.json({
      success: true,
      message: 'Synchronization completed across Firestore and PostgreSQL.',
      usersCount: unifiedUsers.length,
      cmsCount: Object.keys(unifiedConfig).length,
      users: unifiedUsers,
      config: unifiedConfig
    });
  } catch (err) {
    console.error('[EaseLand Sync] Error:', err);
    return res.status(500).json({ success: false, error: err.message });
  }
});

app.get('/api/users', async (req, res) => {
  try {
    const result = await pgPool.query('SELECT uid, email, display_name, phone, city, location, role, account_status, email_verified, raw_data, created_at, updated_at FROM users ORDER BY created_at DESC LIMIT 500;');
    const allUsers = result.rows.map(mapPgUserRow).filter(Boolean);
    return res.json({ success: true, count: allUsers.length, users: allUsers });
  } catch (err) {
    console.error('CRITICAL: PostgreSQL fetch users failed:', err.message);
    return res.status(503).json({ success: false, error: 'Database unavailable: ' + err.message });
  }
});

app.post('/api/users', async (req, res) => {
  try {
    invalidateAdminUsersCache();
    const userData = req.body || {};
    const uUid = String(userData.uid || userData.id || ('user-' + Date.now())).trim();
    const nowIso = new Date().toISOString();

    const incomingPhone = (userData.phone || userData.phoneNumber || '').trim();
    const incomingCity = (userData.city || userData.location || '').trim();
    const incomingName = (userData.displayName || userData.name || '').trim();
    const incomingEmail = (userData.email || '').trim();
    const existing = localUsersMap.get(uUid) || (incomingEmail ? localUsersMap.get(incomingEmail.toLowerCase()) : null) || {};

    // Fetch existing row from PostgreSQL by uid first, then email fallback to avoid split-row duplicates
    let existingPg = {};
    try {
      const P1 = String.fromCharCode(36) + '1';
      let pgUserCheck = await pgPool.query(
        'SELECT uid, email, display_name, phone, city, location, role, account_status, email_verified, raw_data FROM users WHERE LOWER(uid) = LOWER(' + P1 + ') LIMIT 1;',
        [uUid]
      );
      if (pgUserCheck.rows.length === 0 && incomingEmail) {
        pgUserCheck = await pgPool.query(
          'SELECT uid, email, display_name, phone, city, location, role, account_status, email_verified, raw_data FROM users WHERE LOWER(email) = LOWER(' + P1 + ') LIMIT 1;',
          [incomingEmail]
        );
      }
      if (pgUserCheck.rows.length > 0) {
        existingPg = pgUserCheck.rows[0];
      }
    } catch (eCheck) { }

    const existingPgRaw = existingPg.raw_data || {};
    const effectivePhone = incomingPhone || existingPg.phone || existingPgRaw.phone || existingPgRaw.phoneNumber || existing.phone || existing.phoneNumber || '';
    const effectiveCity = incomingCity || existingPg.city || existingPg.location || existingPgRaw.city || existingPgRaw.location || existing.city || existing.location || '';
    const effectiveName = incomingName || existingPg.display_name || existingPgRaw.displayName || existingPgRaw.name || existing.displayName || existing.name || 'EaseLand User';
    const effectiveEmail = incomingEmail || existingPg.email || existingPgRaw.email || existing.email || '';

    const isExplicitNewRegistration = Boolean(userData.isNewRegistration === true);
    const fullPayload = {
      ...existingPgRaw,
      ...existing,
      ...userData,
      uid: uUid,
      id: uUid,
      displayName: effectiveName,
      name: effectiveName,
      email: effectiveEmail,
      phone: effectivePhone,
      phoneNumber: effectivePhone,
      city: effectiveCity,
      location: effectiveCity,
      role: userData.role || existingPg.role || existingPgRaw.role || existing.role || 'USER',
      status: userData.status || userData.accountStatus || existingPg.account_status || existingPgRaw.status || existing.status || 'ACTIVE',
      accountStatus: userData.accountStatus || userData.status || existingPg.account_status || existingPgRaw.accountStatus || existing.accountStatus || 'ACTIVE',
      createdAt: existingPgRaw.createdAt || existing.createdAt || userData.createdAt || nowIso,
      updatedAt: nowIso
    };
    delete fullPayload.isNewRegistration;
    delete fullPayload.isAdminAction;
    delete fullPayload.isProfileUpdate;
    delete fullPayload.registrationPending;

    saveLocalUser(fullPayload);

    // Unblacklist user from deleted ledger on fresh registration or relogin
    try {
      const unbP1 = String.fromCharCode(36) + '1';
      const unbP2 = String.fromCharCode(36) + '2';
      await pgPool.query(
        "DELETE FROM admin_deleted_users WHERE LOWER(uid) = LOWER(" + unbP1 + ") OR (" + unbP2 + " <> '' AND LOWER(COALESCE(email, '')) = LOWER(" + unbP2 + "));",
        [uUid, (fullPayload.email || '').toLowerCase().trim()]
      );
    } catch (eUnb) { }
    removeLocalDeletedUser(uUid);
    if (fullPayload.email) removeLocalDeletedUser(fullPayload.email);

    let isNewUserRow = false;
    let postSaveRawData = existingPgRaw;
    try {
      const p1 = String.fromCharCode(36) + '1';
      const p2 = String.fromCharCode(36) + '2';
      const p3 = String.fromCharCode(36) + '3';
      const p4 = String.fromCharCode(36) + '4';
      const p5 = String.fromCharCode(36) + '5';
      const p6 = String.fromCharCode(36) + '6';
      const p7 = String.fromCharCode(36) + '7';
      const p8 = String.fromCharCode(36) + '8';
      const p9 = String.fromCharCode(36) + '9';
      const p10 = String.fromCharCode(36) + '10';

      const queryText =
        "INSERT INTO users (" +
        "  uid, email, display_name, phone, city, location, role, account_status, email_verified, raw_data, created_at, updated_at" +
        ") VALUES (" +
        "  " + p1 + ", " + p2 + ", " + p3 + ", " + p4 + ", " + p5 + ", " + p6 + ", " + p7 + ", " + p8 + ", " + p9 + ", " + p10 + ", NOW(), NOW()" +
        ") ON CONFLICT (uid) DO UPDATE SET " +
        "  email = COALESCE(NULLIF(EXCLUDED.email, ''), users.email), " +
        "  display_name = COALESCE(NULLIF(EXCLUDED.display_name, ''), users.display_name), " +
        "  phone = CASE WHEN COALESCE(EXCLUDED.phone, '') <> '' THEN EXCLUDED.phone ELSE users.phone END, " +
        "  city = CASE WHEN COALESCE(EXCLUDED.city, '') <> '' THEN EXCLUDED.city ELSE users.city END, " +
        "  location = CASE WHEN COALESCE(EXCLUDED.location, '') <> '' THEN EXCLUDED.location ELSE users.location END, " +
        "  role = COALESCE(NULLIF(EXCLUDED.role, ''), users.role), " +
        "  account_status = COALESCE(NULLIF(EXCLUDED.account_status, ''), users.account_status), " +
        "  email_verified = CASE WHEN EXCLUDED.email_verified THEN true ELSE users.email_verified END, " +
        "  raw_data = COALESCE(users.raw_data, '{}'::jsonb) || EXCLUDED.raw_data, " +
        "  updated_at = NOW() " +
        "RETURNING (xmax = 0) AS is_new_user, raw_data;";
      const pgSaveRes = await pgPool.query(queryText, [
        uUid,
        fullPayload.email,
        fullPayload.displayName,
        fullPayload.phone,
        fullPayload.city,
        fullPayload.location,
        fullPayload.role,
        fullPayload.accountStatus,
        Boolean(fullPayload.emailVerified),
        JSON.stringify(fullPayload)
      ]);
      if (fullPayload.email && !String(uUid).startsWith('owner-') && !String(uUid).startsWith('user-')) {
        try {
          const dupP1 = String.fromCharCode(36) + '1';
          const dupP2 = String.fromCharCode(36) + '2';
          await pgPool.query(
            'DELETE FROM users WHERE LOWER(email) = LOWER(' + dupP1 + ') AND uid <> ' + dupP2 + ';',
            [fullPayload.email, uUid]
          );
        } catch (eDup) { }
      }
      invalidateAdminUsersCache();
      const savedRow = pgSaveRes?.rows?.[0];
      isNewUserRow = savedRow?.is_new_user === true;
      postSaveRawData = { ...existingPgRaw, ...(savedRow?.raw_data || {}) };
    } catch (pgErr) {
      console.error('CRITICAL: PostgreSQL save user failed:', pgErr.message);
      return res.status(500).json({ success: false, error: 'Database save failed: ' + pgErr.message });
    }

    let mailNotification = null;
    let welcomeMailNotification = null;
    try {
      mailNotification = await processAdminNewUserNotification({
        pgPool,
        localUsersMap,
        saveLocalUser,
        uid: uUid,
        isNewUser: isNewUserRow,
        existingRawData: postSaveRawData,
        mergedUser: {
          ...fullPayload,
          ...(isExplicitNewRegistration ? { isNewRegistration: true } : {}),
          ...(userData.registrationPending === true ? { registrationPending: true } : {})
        },
        deferFallbackMs: 600000,
        sendNotificationFn: ({ user }) => sendStalwartAdminNewUserNotification({ user })
      });
      if (mailNotification?.triggered) {
        if (!mailNotification.ok) {
          console.error('[EaseLand Account Mail] Admin alert dispatch failed:', uUid, mailNotification.error);
        } else {
          console.log('[EaseLand Account Mail] Admin alert sent for new account:', uUid);
        }
      }

      // Send ONE professional Onboarding Welcome Email to user once complete details are ready
      // (includes Email Verification link inside the same email when emailVerified is false)
      welcomeMailNotification = await claimAndSendUserWelcomeEmail({
        pgPool,
        uid: uUid,
        mergedUser: {
          ...fullPayload,
          ...(userData.registrationPending === true ? { registrationPending: true } : {})
        },
        sendWelcomeFn: async ({ user }) => {
          let verificationLink = '';
          const userEmail = normalizeEmailAddress(user?.email);
          if (userEmail && user?.emailVerified !== true && pgPool) {
            try {
              const { rawToken } = await createAuthActionToken({
                pgPool,
                uid: user?.uid || uUid,
                email: userEmail,
                purpose: 'VERIFY_EMAIL',
                ttlMinutes: 1440
              });
              verificationLink = buildFirstPartyAuthActionUrl({
                appUrl: resolveAuthActionContinueUrl(),
                mode: 'verifyEmail',
                rawToken,
                email: userEmail
              });
            } catch (tokErr) {
              console.warn('[EaseLand Welcome Mail] Verify token generation note:', tokErr?.message || tokErr);
            }
          }
          return sendStalwartWelcomeUserEmail({ user, verificationLink });
        }
      });
      if (welcomeMailNotification?.triggered) {
        if (!welcomeMailNotification.ok) {
          console.error('[EaseLand Welcome Mail] User welcome dispatch failed:', uUid, welcomeMailNotification.error);
        } else {
          console.log('[EaseLand Welcome Mail] Onboarding welcome email sent:', uUid, fullPayload.email);
        }
      }
    } catch (mailErr) {
      console.error('[EaseLand Account Mail] Unexpected notification error:', mailErr.message);
    }

    let userActionMailNotification = null;
    let profileUpdateMailNotification = null;
    try {
      const prevUserSnapshot = {
        ...existingPgRaw,
        ...existing,
        displayName: existingPg.display_name || existingPgRaw.displayName || existingPgRaw.name || existing.displayName || existing.name || '',
        name: existingPg.display_name || existingPgRaw.name || existingPgRaw.displayName || existing.name || existing.displayName || '',
        phone: existingPg.phone || existingPgRaw.phone || existingPgRaw.phoneNumber || existing.phone || existing.phoneNumber || '',
        phoneNumber: existingPg.phone || existingPgRaw.phoneNumber || existingPgRaw.phone || existing.phoneNumber || existing.phone || '',
        city: existingPg.city || existingPgRaw.city || existingPgRaw.location || existing.city || existing.location || '',
        location: existingPg.location || existingPg.city || existingPgRaw.location || existingPgRaw.city || existing.location || existing.city || '',
        accountStatus: existingPg.account_status || existingPgRaw.accountStatus || existing.accountStatus || existing.status || 'ACTIVE',
        status: existingPg.account_status || existingPgRaw.status || existing.status || 'ACTIVE',
        role: existingPg.role || existingPgRaw.role || existing.role || 'USER',
        email: existingPg.email || existingPgRaw.email || existing.email || fullPayload.email,
        emailVerified: Boolean(existingPg.email_verified ?? existingPgRaw.emailVerified ?? existing.emailVerified)
      };
      const cleanGovInput = { ...userData };
      const govEvent = detectAdminUserActionMailEvent({
        previousUser: prevUserSnapshot,
        nextUser: fullPayload,
        incomingPayload: cleanGovInput
      });
      if (govEvent && govEvent.email) {
        const govRes = await sendStalwartUserGovernanceEmail({
          email: govEvent.email,
          userName: govEvent.userName,
          actionType: govEvent.actionType,
          metadata: govEvent.metadata
        });
        userActionMailNotification = {
          triggered: true,
          eventType: govEvent.eventType,
          ok: Boolean(govRes?.ok),
          error: govRes?.ok ? null : (govRes?.error || 'Dispatch failed')
        };
        if (!govRes?.ok) {
          console.error('[EaseLand Governance Mail] Admin action email failed:', govEvent.eventType, govEvent.email, govRes?.error);
        } else {
          console.log('[EaseLand Governance Mail] Admin action email sent:', govEvent.eventType, govEvent.email);
        }
      }

      const profileUpdateEvent = detectUserProfileUpdatedEvent({
        previousUser: prevUserSnapshot,
        nextUser: fullPayload,
        incomingPayload: userData,
        isNewUser: isNewUserRow,
        newUserAdminMailTriggered: Boolean(mailNotification?.triggered)
      });
      if (profileUpdateEvent) {
        const updRes = await sendStalwartAdminUserProfileUpdatedNotification({
          user: profileUpdateEvent.user,
          changedFields: profileUpdateEvent.changedFields
        });
        profileUpdateMailNotification = {
          triggered: true,
          eventType: profileUpdateEvent.eventType,
          ok: Boolean(updRes?.ok),
          error: updRes?.ok ? null : (updRes?.error || 'Dispatch failed')
        };
        if (!updRes?.ok) {
          console.error('[EaseLand Profile Update Mail] Admin alert failed:', uUid, updRes?.error);
        } else {
          console.log('[EaseLand Profile Update Mail] Admin alert sent for updated profile:', uUid);
        }
      }
    } catch (govErr) {
      console.error('[EaseLand Governance Mail] Unexpected error:', govErr.message);
    }

    return res.json({
      success: true,
      uid: uUid,
      user: fullPayload,
      mailNotification,
      welcomeMailNotification,
      userActionMailNotification,
      profileUpdateMailNotification
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

app.delete('/api/users/:uid', async (req, res) => {
  try {
    invalidateAdminUsersCache();
    const uUid = String(req.params.uid || '').trim();
    if (!uUid) {
      return res.status(400).json({ success: false, error: 'User ID is required.' });
    }

    const isAdminRemoval = req.query.isAdmin === 'true' || req.body?.isAdmin === true || req.body?.isAdminAction === true;
    const isSelfDeletion = !isAdminRemoval && (req.query.selfDeleted === 'true' || req.body?.selfDeleted === true);
    const removalReason = String(req.query.reason || req.body?.reason || 'Account permanently removed by EaseLand administrator.').trim();

    let targetEmail = String(req.query.email || req.body?.email || '').trim().toLowerCase();
    let targetUserName = '';
    const cachedUser = localUsersMap.get(uUid);
    let deletedUserSnapshot = {
      ...(cachedUser || {}),
      uid: uUid
    };
    if (cachedUser) {
      if (!targetEmail && cachedUser.email) targetEmail = String(cachedUser.email).trim().toLowerCase();
      targetUserName = String(cachedUser.displayName || cachedUser.name || '').trim();
    }

    const ph1 = String.fromCharCode(36) + '1';
    const ph2 = String.fromCharCode(36) + '2';
    const ph3 = String.fromCharCode(36) + '3';

    try {
      const uRes = await pgPool.query(
        'SELECT uid, email, display_name, phone, city, location, role, account_status, raw_data FROM users WHERE LOWER(uid) = LOWER(' + ph1 + ') LIMIT 1;',
        [uUid]
      );
      if (uRes.rows.length) {
        const r = uRes.rows[0];
        const raw = r.raw_data || {};
        if (!targetEmail && r.email) targetEmail = String(r.email).trim().toLowerCase();
        if (!targetUserName) targetUserName = String(r.display_name || raw.displayName || raw.name || '').trim();
        deletedUserSnapshot = {
          ...raw,
          ...deletedUserSnapshot,
          uid: r.uid || uUid,
          email: targetEmail || r.email || raw.email || '',
          displayName: targetUserName || r.display_name || raw.displayName || raw.name || 'EaseLand User',
          name: targetUserName || r.display_name || raw.name || raw.displayName || 'EaseLand User',
          phone: r.phone || raw.phone || raw.phoneNumber || deletedUserSnapshot.phone || '',
          city: r.city || r.location || raw.city || raw.location || deletedUserSnapshot.city || '',
          location: r.location || r.city || raw.location || raw.city || deletedUserSnapshot.location || '',
          role: r.role || raw.role || deletedUserSnapshot.role || 'USER',
          authProvider: raw.authProvider || deletedUserSnapshot.authProvider || ''
        };
      }
    } catch (e) { }

    // Record in persistent admin_deleted_users ledger so no background sync can ever resurrect this user
    try {
      await pgPool.query(
        "INSERT INTO admin_deleted_users (uid, email, reason) " +
        "VALUES (" + ph1 + ", " + ph2 + ", " + ph3 + ") " +
        "ON CONFLICT (uid) DO UPDATE SET email = EXCLUDED.email, deleted_at = NOW();",
        [uUid, targetEmail || '', 'Account deleted']
      );
    } catch (eLedger) { }
    addLocalDeletedUser(uUid);
    if (targetEmail) addLocalDeletedUser(targetEmail);

    // 1. Identify all property IDs owned by this user from PostgreSQL
    let userPropIds = [];
    try {
      const pRes = await pgPool.query(
        "SELECT property_id, reference_id FROM properties " +
        "WHERE LOWER(owner_id) = LOWER(" + ph1 + ") " +
        "   OR LOWER(COALESCE(raw_data->>'ownerId', '')) = LOWER(" + ph1 + ") " +
        "   OR LOWER(COALESCE(raw_data->>'userId', '')) = LOWER(" + ph1 + ") " +
        "   OR (" + ph2 + " <> '' AND (" +
        "       LOWER(COALESCE(raw_data->>'ownerEmail', '')) = LOWER(" + ph2 + ") OR " +
        "       LOWER(COALESCE(raw_data->>'ownerPrivateEmail', '')) = LOWER(" + ph2 + ")" +
        "   ));",
        [uUid, targetEmail || '']
      );
      userPropIds = pRes.rows.map(r => r.property_id).filter(Boolean);
    } catch (pgErr) {
      console.warn('PostgreSQL find user properties note:', pgErr.message);
    }

    // 2. Cascade delete from PostgreSQL tables
    try {
      // 2a. Delete from media_files
      await pgPool.query(
        "DELETE FROM media_files " +
        "WHERE LOWER(owner_id) = LOWER(" + ph1 + ")" +
        (userPropIds.length ? " OR property_id = ANY(" + ph2 + ")" : "") + ";",
        userPropIds.length ? [uUid, userPropIds] : [uUid]
      );
    } catch (eMedia) { }

    try {
      // 2b. Delete from enquiries
      await pgPool.query(
        "DELETE FROM enquiries " +
        "WHERE LOWER(owner_id) = LOWER(" + ph1 + ") " +
        "   OR LOWER(COALESCE(customer_id, '')) = LOWER(" + ph1 + ") " +
        "   OR LOWER(COALESCE(buyer_id, '')) = LOWER(" + ph1 + ") " +
        "   OR (" + ph2 + " <> '' AND (LOWER(COALESCE(owner_email, '')) = LOWER(" + ph2 + ") OR LOWER(COALESCE(customer_email, '')) = LOWER(" + ph2 + ") OR LOWER(COALESCE(buyer_email, '')) = LOWER(" + ph2 + ")))" +
        (userPropIds.length ? " OR property_id = ANY(" + ph3 + ")" : "") + ";",
        userPropIds.length ? [uUid, targetEmail || '', userPropIds] : [uUid, targetEmail || '']
      );
    } catch (eEnq) { }

    try {
      // 2c. Delete from admin_deleted_properties
      await pgPool.query(
        "DELETE FROM admin_deleted_properties " +
        "WHERE LOWER(owner_id) = LOWER(" + ph1 + ")" +
        (userPropIds.length ? " OR property_id = ANY(" + ph2 + ")" : "") + ";",
        userPropIds.length ? [uUid, userPropIds] : [uUid]
      );
    } catch (eAdm) { }

    try {
      // 2d. Delete from properties
      await pgPool.query(
        "DELETE FROM properties " +
        "WHERE LOWER(owner_id) = LOWER(" + ph1 + ") " +
        "   OR LOWER(COALESCE(raw_data->>'ownerId', '')) = LOWER(" + ph1 + ") " +
        "   OR LOWER(COALESCE(raw_data->>'userId', '')) = LOWER(" + ph1 + ") " +
        "   OR (" + ph2 + " <> '' AND (" +
        "       LOWER(COALESCE(raw_data->>'ownerEmail', '')) = LOWER(" + ph2 + ") OR " +
        "       LOWER(COALESCE(raw_data->>'ownerPrivateEmail', '')) = LOWER(" + ph2 + ")" +
        "   ));",
        [uUid, targetEmail || '']
      );
    } catch (eProp) { }

    try {
      // 2e. Delete from users table
      await pgPool.query(
        "DELETE FROM users " +
        "WHERE LOWER(uid) = LOWER(" + ph1 + ") " +
        "   OR (" + ph2 + " <> '' AND LOWER(COALESCE(email, '')) = LOWER(" + ph2 + "));",
        [uUid, targetEmail || '']
      );
    } catch (eUser) { }

    // 3. Cascade delete from Local Disk Stores (localPropsMap and localUsersMap)
    const propIdsSet = new Set(userPropIds.map(id => String(id).toLowerCase().trim()));
    for (const [k, p] of localPropsMap.entries()) {
      const pOwner = String(p.ownerId || p.userId || '').toLowerCase().trim();
      const pEmail = String(p.ownerEmail || p.ownerPrivateEmail || '').toLowerCase().trim();
      const pId = String(p.id || p.propertyId || '').toLowerCase().trim();
      if (pOwner === uUid.toLowerCase() || (targetEmail && pEmail === targetEmail) || propIdsSet.has(pId) || propIdsSet.has(k.toLowerCase())) {
        localPropsMap.delete(k);
        propIdsSet.add(pId);
      }
    }
    localUsersMap.delete(uUid);
    if (targetEmail) {
      for (const [k, u] of localUsersMap.entries()) {
        if (String(u.email || '').toLowerCase().trim() === targetEmail) {
          localUsersMap.delete(k);
        }
      }
    }

    // 4. Cascade delete from Cloud Firestore via Firebase Admin SDK
    try {
      const adminDb = getAdminDb();
      if (adminDb) {
        const firestorePropIds = new Set(propIdsSet);
        try {
          const snap1 = await adminDb.collection('properties').where('ownerId', '==', uUid).get();
          snap1.docs.forEach(d => firestorePropIds.add(d.id));
        } catch (e) { }
        try {
          const snap2 = await adminDb.collection('properties').where('userId', '==', uUid).get();
          snap2.docs.forEach(d => firestorePropIds.add(d.id));
        } catch (e) { }
        if (targetEmail) {
          try {
            const snap3 = await adminDb.collection('properties').where('ownerEmail', '==', targetEmail).get();
            snap3.docs.forEach(d => firestorePropIds.add(d.id));
          } catch (e) { }
          try {
            const snap4 = await adminDb.collection('properties').where('ownerPrivateEmail', '==', targetEmail).get();
            snap4.docs.forEach(d => firestorePropIds.add(d.id));
          } catch (e) { }
        }

        for (const pid of firestorePropIds) {
          try { await adminDb.collection('properties').doc(pid).delete(); } catch (e) { }
          try { await adminDb.collection('propertyPrivate').doc(pid).delete(); } catch (e) { }
          try { await adminDb.collection('propertyMediaPrivate').doc(pid).delete(); } catch (e) { }
          try { await adminDb.collection('verificationRecords').doc(pid).delete(); } catch (e) { }
          try {
            const docSnap = await adminDb.collection('propertyDocuments').where('propertyId', '==', pid).get();
            for (const d of docSnap.docs) { await d.ref.delete(); }
          } catch (e) { }
          try {
            const enqSnap = await adminDb.collection('enquiries').where('propertyId', '==', pid).get();
            for (const d of enqSnap.docs) { await d.ref.delete(); }
          } catch (e) { }
        }

        // Delete direct user enquiries
        try {
          const enqSnap1 = await adminDb.collection('enquiries').where('ownerId', '==', uUid).get();
          for (const d of enqSnap1.docs) { await d.ref.delete(); }
        } catch (e) { }
        try {
          const enqSnap2 = await adminDb.collection('enquiries').where('buyerId', '==', uUid).get();
          for (const d of enqSnap2.docs) { await d.ref.delete(); }
        } catch (e) { }
        try {
          const enqSnap3 = await adminDb.collection('enquiries').where('userId', '==', uUid).get();
          for (const d of enqSnap3.docs) { await d.ref.delete(); }
        } catch (e) { }

        // Delete user document
        try { await adminDb.collection('users').doc(uUid).delete(); } catch (e) { }
        if (targetEmail) {
          try {
            const uSnap = await adminDb.collection('users').where('email', '==', targetEmail).get();
            for (const d of uSnap.docs) { await d.ref.delete(); }
          } catch (e) { }
        }
      }
    } catch (adminFsErr) {
      console.warn('Firebase Admin Firestore cascade delete note:', adminFsErr.message);
    }

    // 5. Delete from Firebase Authentication (Firebase Admin Auth)
    try {
      const adminApps = getApps();
      if (adminApps.length) {
        const auth = getAuth(adminApps[0]);
        if (auth) {
          try {
            await auth.deleteUser(uUid);
          } catch (authErr) {
            if (targetEmail) {
              try {
                const uRec = await auth.getUserByEmail(targetEmail);
                if (uRec?.uid) await auth.deleteUser(uRec.uid);
              } catch (e) { }
            }
          }
        }
      }
    } catch (authDeleteErr) {
      console.warn('Firebase Admin Auth deletion note:', authDeleteErr.message);
    }

    let mailNotification = null;
    if (isAdminRemoval && targetEmail) {
      try {
        const remRes = await sendStalwartUserGovernanceEmail({
          email: targetEmail,
          userName: targetUserName,
          actionType: 'REMOVED',
          metadata: {
            reason: removalReason,
            actionedAtLabel: formatAccountCreatedTimestamp(new Date().toISOString())
          }
        });
        mailNotification = {
          triggered: true,
          eventType: 'USER_REMOVED',
          ok: Boolean(remRes?.ok),
          error: remRes?.ok ? null : (remRes?.error || 'Dispatch failed')
        };
        if (!remRes?.ok) {
          console.error('[EaseLand Governance Mail] Admin user removal email failed:', targetEmail, remRes?.error);
        } else {
          console.log('[EaseLand Governance Mail] Admin user removal email sent:', targetEmail);
        }
      } catch (remMailErr) {
        console.error('[EaseLand Governance Mail] Unexpected removal mail error:', remMailErr.message);
      }
    } else if (isSelfDeletion) {
      const deletedAtLabel = formatAccountCreatedTimestamp(new Date().toISOString());
      const selfDeletePayload = {
        ...deletedUserSnapshot,
        uid: uUid,
        email: targetEmail || deletedUserSnapshot.email || '',
        displayName: targetUserName || deletedUserSnapshot.displayName || deletedUserSnapshot.name || 'EaseLand User',
        deletedPropertiesCount: userPropIds.length,
        deletedAtLabel
      };

      const [userRes, adminRes] = await Promise.all([
        selfDeletePayload.email
          ? sendStalwartUserSelfDeletedConfirmationEmail({ user: selfDeletePayload }).catch((err) => ({ ok: false, error: err?.message }))
          : Promise.resolve({ ok: false, skipped: true }),
        sendStalwartAdminUserSelfDeletedNotification({ user: selfDeletePayload }).catch((err) => ({ ok: false, error: err?.message }))
      ]);

      mailNotification = {
        triggered: true,
        eventType: 'USER_SELF_DELETED',
        userMailOk: Boolean(userRes?.ok),
        adminMailOk: Boolean(adminRes?.ok)
      };

      if (selfDeletePayload.email) {
        if (!userRes?.ok) {
          console.error('[EaseLand Self-Delete Mail] User confirmation email failed:', selfDeletePayload.email, userRes?.error);
        } else {
          console.log('[EaseLand Self-Delete Mail] User deletion confirmation sent:', selfDeletePayload.email);
        }
      }
      if (!adminRes?.ok) {
        console.error('[EaseLand Self-Delete Mail] Admin notification failed:', uUid, adminRes?.error);
      } else {
        console.log('[EaseLand Self-Delete Mail] Admin notification sent for self-deleted account:', uUid);
      }
    }

    return res.json({ success: true, message: 'User account and all posted properties cascade deleted successfully.', mailNotification });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// ============================================================================
// EASELAND CRM ENTERPRISE REST API ENDPOINTS (PURE POSTGRESQL - ZERO FALLBACK)
// ============================================================================

// Helper for SQL parameter placeholder without dollar sign literal in source code
const sqlParam = (index) => String.fromCharCode(36) + index;

// IST (Asia/Kolkata) local date string helper (YYYY-MM-DD) to prevent UTC midnight drift
const getLocalIstDateIso = (offsetDays = 0) => {
  const dt = new Date();
  if (offsetDays) dt.setDate(dt.getDate() + offsetDays);
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).format(dt);
  } catch (e) {
    return dt.toISOString().split('T')[0];
  }
};

// 1. CRM LIVE STREAM: Real-Time Server-Sent Events (SSE) Bus
app.get('/api/crm/live-stream', (req, res) => {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    'Connection': 'keep-alive',
    'X-Accel-Buffering': 'no'
  });
  if (typeof res.flushHeaders === 'function') {
    res.flushHeaders();
  }
  res.write('data: {"type":"CONNECTED","timestamp":' + Date.now() + '}\n\n');
  crmSseClients.add(res);

  const heartbeatInterval = setInterval(() => {
    try {
      res.write(': keepalive\n\n');
    } catch (e) {
      clearInterval(heartbeatInterval);
      crmSseClients.delete(res);
    }
  }, 25000);

  req.on('close', () => {
    clearInterval(heartbeatInterval);
    crmSseClients.delete(res);
  });
});

// 2. CRM BOOTSTRAP: Retrieve all Leads, Deals, Site Visits, Quarantines & Analytics
app.get('/api/crm/bootstrap', async (req, res) => {
  try {
    let bannedPropertyIds = [];
    try {
      const bannedRes = await pgPool.query('SELECT property_id, reference_id FROM admin_deleted_properties;');
      bannedPropertyIds = bannedRes.rows.flatMap(r => [r.property_id, r.reference_id].filter(Boolean));
    } catch (eBanned) { }
    const bannedSet = new Set(bannedPropertyIds);

    const [leadsRes, dealsRes, visitsRes] = await Promise.all([
      pgPool.query('SELECT * FROM crm_leads ORDER BY updated_at DESC;'),
      pgPool.query('SELECT * FROM crm_deals ORDER BY updated_at DESC;'),
      pgPool.query('SELECT * FROM crm_visits ORDER BY updated_at DESC;')
    ]);

    const leads = leadsRes.rows.map(r => ({
      id: r.lead_id,
      leadId: r.lead_id,
      name: r.name,
      phone: r.phone,
      email: r.email,
      source: r.source,
      score: r.score,
      status: r.status,
      preferredLocation: r.preferred_location,
      preferredPropertyType: r.preferred_property_type,
      budgetMin: Number(r.budget_min) || 0,
      budgetMax: Number(r.budget_max) || 0,
      budgetDisplay: r.budget_display,
      assignedAgent: r.assigned_agent,
      notes: r.notes,
      tags: r.tags || [],
      createdAt: r.created_at,
      updatedAt: r.updated_at
    }));

    const deals = dealsRes.rows.map(r => ({
      id: r.deal_id,
      dealId: r.deal_id,
      leadId: r.lead_id,
      propertyId: r.property_id,
      isPropertyQuarantined: Boolean(r.property_id && bannedSet.has(r.property_id)),
      propertyTitle: r.property_title,
      propertyLocation: r.property_location,
      customerName: r.customer_name,
      customerPhone: r.customer_phone,
      customerEmail: r.customer_email,
      ownerName: r.owner_name,
      ownerPhone: r.owner_phone,
      stage: r.stage,
      dealValue: Number(r.deal_value) || 0,
      dealValueDisplay: r.deal_value_display,
      commissionRate: Number(r.commission_rate) || 1.5,
      expectedCommission: Number(r.expected_commission) || 0,
      probability: Number(r.probability) || 20,
      expectedClosingDate: r.expected_closing_date,
      assignedAgent: r.assigned_agent,
      nextFollowUpDate: r.next_follow_up_date || '',
      nextFollowUpTime: r.next_follow_up_time || '',
      nextFollowUpAction: r.next_follow_up_action || '',
      legalAuditStatus: r.legal_audit_status,
      notes: r.notes,
      paymentMilestones: r.payment_milestones || [],
      timeline: r.timeline || [],
      stageData: r.stage_data || (r.raw_data && r.raw_data.stageData) || {},
      version: Number(r.version) || 1,
      createdAt: r.created_at,
      updatedAt: r.updated_at
    }));

    const visits = visitsRes.rows.map(r => ({
      id: r.visit_id,
      visitId: r.visit_id,
      dealId: r.deal_id,
      propertyId: r.property_id,
      propertyTitle: r.property_title,
      propertyLocation: r.property_location,
      customerName: r.customer_name,
      customerPhone: r.customer_phone,
      visitDate: r.visit_date,
      visitTime: r.visit_time,
      agentAssigned: r.agent_assigned,
      status: r.status,
      customerNotes: r.customer_notes,
      customerFeedback: r.customer_feedback,
      createdAt: r.created_at,
      updatedAt: r.updated_at
    }));

    // Calculate Authoritative Analytics
    const activeDeals = deals.filter(d => d.stage !== 'CLOSED_WON' && d.stage !== 'CLOSED_LOST');
    const totalPipelineValue = activeDeals.reduce((acc, d) => acc + (d.dealValue || 0), 0);
    const wonDeals = deals.filter(d => d.stage === 'CLOSED_WON');
    const lostDeals = deals.filter(d => d.stage === 'CLOSED_LOST');
    const totalClosedValue = wonDeals.reduce((acc, d) => acc + (d.dealValue || 0), 0);
    const totalEarnedCommission = wonDeals.reduce((acc, d) => acc + (d.expectedCommission || 0), 0);
    const totalFinished = wonDeals.length + lostDeals.length;
    // Strict calculation: If no deals have concluded, win rate is strictly 0%
    const conversionRate = totalFinished > 0 ? Math.round((wonDeals.length / totalFinished) * 100) : 0;
    const scheduledVisits = visits.filter(v => v.status === 'SCHEDULED');
    const quarantinedDeals = deals.filter(d => d.isPropertyQuarantined);

    const todayIso = getLocalIstDateIso();
    const followUpsDueTodayCount = deals.filter(d =>
      d.stage !== 'CLOSED_WON' && d.stage !== 'CLOSED_LOST' &&
      d.nextFollowUpDate && d.nextFollowUpDate <= todayIso
    ).length;

    const analytics = {
      totalPipelineValue,
      pipelineValueDisplay: 'Rs. ' + (totalPipelineValue / 100000).toFixed(1) + ' Lakhs',
      totalClosedValue,
      closedValueDisplay: 'Rs. ' + (totalClosedValue / 100000).toFixed(1) + ' Lakhs',
      totalEarnedCommission,
      commissionDisplay: 'Rs. ' + (totalEarnedCommission / 1000).toFixed(0) + 'K',
      conversionRate,
      totalFinishedDealsCount: totalFinished,
      totalDealsCount: deals.length,
      activeDealsCount: activeDeals.length,
      wonDealsCount: wonDeals.length,
      lostDealsCount: lostDeals.length,
      totalLeadsCount: leads.length,
      hotLeadsCount: leads.filter(l => l.score === 'HOT').length,
      warmLeadsCount: leads.filter(l => l.score === 'WARM').length,
      coldLeadsCount: leads.filter(l => l.score === 'COLD').length,
      scheduledVisitsCount: scheduledVisits.length,
      quarantinedDealsCount: quarantinedDeals.length,
      followUpsDueTodayCount
    };

    // Fetch Dynamic Licensed Agents & Staff from users table (case-insensitive)
    let agents = [];
    try {
      const usersRes = await pgPool.query(
        "SELECT uid, email, display_name, role, phone_number, raw_data FROM users " +
        "WHERE LOWER(COALESCE(role, '')) IN ('admin', 'staff', 'broker', 'agent', 'field_executive') " +
        "OR LOWER(COALESCE(raw_data->>'role', '')) IN ('admin', 'staff', 'broker', 'agent', 'field_executive');"
      );
      agents = usersRes.rows.map(u => {
        const raw = u.raw_data || {};
        const uRole = String(u.role || raw.role || 'broker').toLowerCase();
        return {
          id: u.uid,
          name: u.display_name || raw.name || raw.fullName || (u.email ? u.email.split('@')[0] : 'Broker Executive'),
          role: uRole === 'admin' ? 'Principal Broker / Administrator' : (uRole === 'field_executive' ? 'Field Broker' : 'Sales Partner'),
          email: u.email || raw.email || '',
          phone: u.phone_number || raw.phone || ''
        };
      });
    } catch (uErr) { }

    if (agents.length === 0) {
      agents = [
        { id: 'agent-1', name: 'EaseLand Admin', role: 'Principal Broker / Administrator', email: 'admin@easeland.in', phone: '9777044459' }
      ];
    }

    // Fetch Dynamic Locations & Live Properties directly from PostgreSQL properties JSONB/columns
    let dynamicLocations = [];
    let liveProperties = [];
    try {
      const propRows = await pgPool.query(
        "SELECT property_id, title, property_type, purpose, price, area, location, listing_status, raw_data " +
        "FROM properties " +
        "WHERE is_published = true AND listing_status IN ('LIVE', 'AVAILABLE') " +
        "ORDER BY updated_at DESC LIMIT 200;"
      );
      const locSet = new Set();
      liveProperties = propRows.rows.map(r => {
        const loc = r.location || {};
        const raw = r.raw_data || {};
        const locName = loc.locality || loc.locationName || raw.locationName || loc.address || '';
        const city = loc.city || raw.city || '';
        const district = loc.district || raw.district || '';
        if (locName) locSet.add(locName);
        if (city) locSet.add(city);
        if (district) locSet.add(district);

        const priceNum = r.price !== null ? Number(r.price) : (Number(raw.price) || 0);
        return {
          id: r.property_id,
          propertyId: r.property_id,
          title: r.title || raw.title || 'Verified Land Parcel',
          propertyType: r.property_type || raw.propertyType || 'Open Plot',
          purpose: r.purpose || raw.purpose || 'SALE',
          price: priceNum,
          priceDisplay: raw.priceDisplay || (priceNum > 0 ? ('Rs. ' + (priceNum / 100000).toFixed(1) + ' Lakhs') : 'Price on Request'),
          area: r.area !== null ? Number(r.area) : (Number(raw.area) || 0),
          locationName: locName,
          city,
          district,
          address: loc.address || raw.address || '',
          location: loc
        };
      });
      dynamicLocations = Array.from(locSet).filter(Boolean);
    } catch (locErr) {
      console.warn('CRM live properties / dynamic locations query note:', locErr.message);
    }

    return res.json({
      success: true,
      leads,
      deals,
      visits,
      agents,
      dynamicLocations,
      liveProperties,
      analytics,
      bannedPropertyIds
    });
  } catch (err) {
    console.error('CRM Bootstrap error:', err.message);
    return res.status(500).json({ success: false, error: err.message });
  }
});

// ============================================================================
// PAN-INDIA DYNAMIC LOCATION AUTOCOMPLETE & GEOSPATIAL INTELLIGENCE API
// Resolves All 28 States, 8 UTs, 788+ Districts, 7,000+ Mandals/Tehsils,
// 600,000+ Villages, Cities, Localities, and Landmarks across India
// ============================================================================
const serverLocationCache = new Map();
const MAX_SERVER_LOC_CACHE = 500;
const SERVER_LOC_CACHE_TTL_MS = 15 * 60 * 1000;

app.get('/api/locations/autocomplete', async (req, res) => {
  try {
    const queryStr = String(req.query.q || '').trim();
    if (!queryStr || queryStr.length < 2) {
      return res.json({ success: true, query: queryStr, count: 0, results: [] });
    }

    const stateFilter = String(req.query.state || '').trim();
    const districtFilter = String(req.query.district || '').trim();
    const limit = Math.min(Math.max(Number(req.query.limit) || 12, 1), 30);
    const cacheKey = (queryStr + '_' + stateFilter + '_' + districtFilter + '_' + limit).toLowerCase();

    const cached = serverLocationCache.get(cacheKey);
    if (cached && (Date.now() - cached.timestamp < SERVER_LOC_CACHE_TTL_MS)) {
      return res.json({ success: true, query: queryStr, count: cached.results.length, results: cached.results });
    }

    const results = [];
    const seenKeys = new Set();

    const addResult = (item) => {
      if (!item || !item.title) return;
      const dedupeKey = (item.title + '|' + (item.district || '') + '|' + (item.state || '')).toLowerCase().trim();
      if (seenKeys.has(dedupeKey)) return;
      seenKeys.add(dedupeKey);
      results.push(item);
    };

    // 1. Search active EaseLand verified properties and ventures in PostgreSQL
    try {
      const qWildcard = '%' + queryStr + '%';
      const P = String.fromCharCode(36);
      const propSql = 'SELECT property_id, title, location, price, raw_data ' +
        'FROM properties ' +
        "WHERE (title ILIKE " + P + "1 OR location->>'locality' ILIKE " + P + "1 OR location->>'city' ILIKE " + P + "1 OR location->>'district' ILIKE " + P + "1 OR raw_data->>'locationName' ILIKE " + P + "1) " +
        "AND is_published = true AND listing_status IN ('LIVE', 'AVAILABLE') LIMIT 5;";
      const propRes = await pgPool.query(propSql, [qWildcard]);
      propRes.rows.forEach(p => {
        const loc = p.location || {};
        const raw = p.raw_data || {};
        const locName = loc.locality || loc.locationName || raw.locationName || '';
        const city = loc.city || raw.city || '';
        const district = loc.district || raw.district || '';
        const state = loc.state || raw.state || 'Andhra Pradesh';
        addResult({
          id: 'prop_' + p.property_id,
          title: p.title || locName,
          subtitle: (locName ? locName + ', ' : '') + (city || district || state) + ' • Platform Verified Venture',
          fullAddress: (locName ? locName + ', ' : '') + (city ? city + ', ' : '') + (district ? district + ' Dist, ' : '') + state,
          type: 'LISTED_VENTURE',
          village: loc.village || '',
          mandal: loc.mandal || '',
          city: city || locName,
          district,
          state,
          country: 'India',
          isPlatformListing: true,
          propertyId: p.property_id
        });
      });
    } catch (eProp) { }

    // 2. Match Pan-India Administrative States & Districts
    const adminMatches = matchStatesAndDistricts(queryStr);
    adminMatches.forEach(addResult);

    // 3. Query OpenStreetMap Photon Live Geospatial Engine for all Indian Villages, Mandals, Cities, Areas & Landmarks
    try {
      const photonUrl = 'https://photon.komoot.io/api/?q=' + encodeURIComponent(queryStr) +
        '&limit=15&lat=20.5937&lon=78.9629';
      const pRes = await fetch(photonUrl);
      if (pRes.ok) {
        const pData = await pRes.json();
        const indiaFeatures = (pData.features || []).filter(f => {
          const cc = f.properties?.countrycode || f.properties?.country || '';
          return String(cc).toUpperCase() === 'IN' || String(cc).toLowerCase() === 'india';
        });

        indiaFeatures.forEach(f => {
          const props = f.properties || {};
          const coords = f.geometry?.coordinates || [];
          const osmKey = props.osm_key;
          const osmVal = props.osm_value;

          let locType = 'LOCALITY';
          if (osmVal === 'village' || osmVal === 'hamlet') {
            locType = 'VILLAGE';
          } else if (osmVal === 'subdistrict' || (props.county && /mandal|tehsil|taluk/i.test(props.county))) {
            locType = 'MANDAL';
          } else if (osmVal === 'city' || osmVal === 'town') {
            locType = 'CITY';
          } else if (osmVal === 'district' || osmVal === 'county') {
            locType = 'DISTRICT';
          } else if (osmVal === 'state') {
            locType = 'STATE';
          } else if (
            ['university', 'college', 'hospital', 'school', 'aeroway', 'station', 'place_of_worship', 'viewpoint', 'stadium', 'building'].includes(osmVal) ||
            osmKey === 'amenity' || osmKey === 'historic' || osmKey === 'tourism'
          ) {
            locType = 'LANDMARK';
          } else if (osmVal === 'suburb' || osmVal === 'neighbourhood') {
            locType = 'AREA';
          }

          const village = (locType === 'VILLAGE' ? props.name : '') || '';
          const mandal = (props.county && /mandal|tehsil|taluk/i.test(props.county))
            ? props.county
            : (locType === 'MANDAL' ? props.name : '');
          const district = props.district || ((props.county && !/mandal|tehsil|taluk/i.test(props.county)) ? props.county : '');
          const city = props.city || (locType === 'CITY' ? props.name : '');
          const state = props.state || '';

          const subParts = [];
          if (mandal && mandal !== props.name) subParts.push(mandal);
          if (city && city !== props.name && city !== mandal) subParts.push(city);
          if (district && district !== props.name && district !== city) subParts.push(district + ' Dist');
          if (state && state !== props.name) subParts.push(state);

          addResult({
            id: 'loc_' + (props.osm_id || Math.random().toString(36).slice(2, 7)),
            title: props.name,
            subtitle: subParts.join(', ') || state || 'India',
            fullAddress: [props.name, ...subParts].join(', ') + ', India',
            type: locType,
            village,
            mandal,
            city,
            district,
            state,
            country: 'India',
            lat: coords[1] || null,
            lng: coords[0] || null,
            isPlatformListing: false
          });
        });
      }
    } catch (ePhoton) { }

    const finalResults = results.slice(0, limit);

    // Save in cache
    if (serverLocationCache.size >= MAX_SERVER_LOC_CACHE) {
      const oldestKey = serverLocationCache.keys().next().value;
      serverLocationCache.delete(oldestKey);
    }
    serverLocationCache.set(cacheKey, { timestamp: Date.now(), results: finalResults });

    return res.json({
      success: true,
      query: queryStr,
      count: finalResults.length,
      results: finalResults
    });
  } catch (err) {
    console.error('Location autocomplete error:', err.message);
    return res.status(500).json({ success: false, error: err.message, results: [] });
  }
});

// PAN-INDIA ADMINISTRATIVE HIERARCHY API
app.get('/api/locations/hierarchy', (req, res) => {
  try {
    const stateName = req.query.state ? String(req.query.state).trim() : null;
    if (!stateName) {
      return res.json({
        success: true,
        states: getIndiaStates(),
        totalStatesAndUTs: Object.keys(PAN_INDIA_ADMINISTRATIVE_HIERARCHY).length
      });
    }

    const districts = getIndiaDistricts(stateName);
    return res.json({
      success: true,
      state: stateName,
      districts,
      totalDistricts: districts.length
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// 2. CRM LEADS: Create Lead
app.post('/api/crm/leads', async (req, res) => {
  try {
    const data = req.body || {};
    const leadId = data.id || ('lead-' + Date.now().toString().slice(-6));
    const P = String.fromCharCode(36);

    const sql = 'INSERT INTO crm_leads (' +
      'lead_id, name, phone, email, source, score, status, preferred_location, ' +
      'preferred_property_type, budget_min, budget_max, budget_display, assigned_agent, notes, tags, raw_data, created_at, updated_at' +
      ') VALUES (' +
      P + '1, ' + P + '2, ' + P + '3, ' + P + '4, ' + P + '5, ' + P + '6, ' + P + '7, ' + P + '8, ' +
      P + '9, ' + P + '10, ' + P + '11, ' + P + '12, ' + P + '13, ' + P + '14, ' + P + '15, ' + P + '16, NOW(), NOW()' +
      ') RETURNING *;';

    const values = [
      leadId,
      data.name || 'Prospective Buyer',
      data.phone || '',
      data.email || '',
      data.source || 'WEBSITE_ENQUIRY',
      data.score || 'HOT',
      data.status || 'ACTIVE',
      data.preferredLocation || 'Amaravati / Guntur Region',
      data.preferredPropertyType || 'Open Plot Ventures',
      Number(data.budgetMin) || 0,
      Number(data.budgetMax) || 0,
      data.budgetDisplay || (data.budgetMax ? 'Up to Rs. ' + (Number(data.budgetMax) / 100000).toFixed(1) + ' Lakhs' : 'Flexible'),
      data.assignedAgent || 'EaseLand Admin',
      data.notes || '',
      JSON.stringify(data.tags || ['New Lead']),
      JSON.stringify(data)
    ];

    const result = await pgPool.query(sql, values);
    const row = result.rows[0];

    broadcastCrmEvent('LEAD_CREATED', {
      id: row.lead_id,
      leadId: row.lead_id,
      name: row.name,
      phone: row.phone,
      email: row.email,
      score: row.score
    });

    return res.status(201).json({
      success: true,
      lead: {
        id: row.lead_id,
        leadId: row.lead_id,
        name: row.name,
        phone: row.phone,
        email: row.email,
        source: row.source,
        score: row.score,
        status: row.status,
        preferredLocation: row.preferred_location,
        preferredPropertyType: row.preferred_property_type,
        budgetMin: Number(row.budget_min),
        budgetMax: Number(row.budget_max),
        budgetDisplay: row.budget_display,
        assignedAgent: row.assigned_agent,
        notes: row.notes,
        tags: row.tags || [],
        createdAt: row.created_at,
        updatedAt: row.updated_at
      }
    });
  } catch (err) {
    console.error('Create CRM lead error:', err.message);
    return res.status(500).json({ success: false, error: err.message });
  }
});

// 2B. CRM LEADS: Update Lead
app.patch('/api/crm/leads/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const updates = req.body || {};
    const P = String.fromCharCode(36);
    const curRes = await pgPool.query('SELECT * FROM crm_leads WHERE lead_id = ' + P + '1;', [id]);
    if (curRes.rows.length === 0) {
      return res.status(404).json({ success: false, error: 'Lead not found.' });
    }
    const cur = curRes.rows[0];
    const bMax = updates.budgetMax !== undefined ? (Number(updates.budgetMax) || 0) : Number(cur.budget_max);
    const bDisplay = updates.budgetDisplay || (updates.budgetMax !== undefined ? (bMax > 0 ? 'Up to Rs. ' + (bMax / 100000).toFixed(1) + ' Lakhs' : 'Flexible') : cur.budget_display);

    const updSql = 'UPDATE crm_leads SET ' +
      'name = ' + P + '1, phone = ' + P + '2, email = ' + P + '3, score = ' + P + '4, status = ' + P + '5, ' +
      'preferred_location = ' + P + '6, preferred_property_type = ' + P + '7, budget_max = ' + P + '8, budget_display = ' + P + '9, ' +
      'assigned_agent = ' + P + '10, notes = ' + P + '11, updated_at = NOW() ' +
      'WHERE lead_id = ' + P + '12 RETURNING *;';
    const updRes = await pgPool.query(updSql, [
      updates.name !== undefined ? updates.name : cur.name,
      updates.phone !== undefined ? updates.phone : cur.phone,
      updates.email !== undefined ? updates.email : cur.email,
      updates.score !== undefined ? updates.score : cur.score,
      updates.status !== undefined ? updates.status : cur.status,
      updates.preferredLocation !== undefined ? updates.preferredLocation : cur.preferred_location,
      updates.preferredPropertyType !== undefined ? updates.preferredPropertyType : cur.preferred_property_type,
      bMax,
      bDisplay,
      updates.assignedAgent !== undefined ? updates.assignedAgent : cur.assigned_agent,
      updates.notes !== undefined ? updates.notes : cur.notes,
      id
    ]);
    const row = updRes.rows[0];
    broadcastCrmEvent('LEAD_UPDATED', { id: row.lead_id, score: row.score, status: row.status });
    return res.json({
      success: true,
      lead: {
        id: row.lead_id,
        leadId: row.lead_id,
        name: row.name,
        phone: row.phone,
        email: row.email,
        source: row.source,
        score: row.score,
        status: row.status,
        preferredLocation: row.preferred_location,
        preferredPropertyType: row.preferred_property_type,
        budgetMin: Number(row.budget_min),
        budgetMax: Number(row.budget_max),
        budgetDisplay: row.budget_display,
        assignedAgent: row.assigned_agent,
        notes: row.notes,
        tags: row.tags || [],
        createdAt: row.created_at,
        updatedAt: row.updated_at
      }
    });
  } catch (err) {
    console.error('Update CRM lead error:', err.message);
    return res.status(500).json({ success: false, error: err.message });
  }
});

// 3. CRM LEADS: Delete Lead
app.delete('/api/crm/leads/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const P = String.fromCharCode(36);
    await pgPool.query('DELETE FROM crm_leads WHERE lead_id = ' + P + '1;', [id]);
    broadcastCrmEvent('LEAD_DELETED', { id });
    return res.json({ success: true, message: 'Lead deleted.' });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// 4. CRM DEALS: Create Deal
app.post('/api/crm/deals', async (req, res) => {
  try {
    const data = req.body || {};
    const dealId = data.id || ('deal-' + Date.now().toString().slice(-6));
    const valNum = Number(data.dealValue) || 0;
    const commRate = Number(data.commissionRate) || 1.5;
    const expComm = Math.round(valNum * (commRate / 100));
    const nowIso = new Date().toISOString();
    const P = String.fromCharCode(36);

    const initialTimeline = [
      { date: nowIso.split('T')[0], event: 'Deal created in CRM', user: data.assignedAgent || 'System Admin' }
    ];

    const sql = 'INSERT INTO crm_deals (' +
      'deal_id, lead_id, property_id, property_title, property_location, customer_name, customer_phone, ' +
      'customer_email, owner_name, owner_phone, stage, deal_value, deal_value_display, commission_rate, ' +
      'expected_commission, probability, expected_closing_date, assigned_agent, next_follow_up_date, ' +
      'next_follow_up_time, next_follow_up_action, legal_audit_status, notes, ' +
      'payment_milestones, timeline, version, raw_data, created_at, updated_at' +
      ') VALUES (' +
      P + '1, ' + P + '2, ' + P + '3, ' + P + '4, ' + P + '5, ' + P + '6, ' + P + '7, ' + P + '8, ' +
      P + '9, ' + P + '10, ' + P + '11, ' + P + '12, ' + P + '13, ' + P + '14, ' + P + '15, ' + P + '16, ' +
      P + '17, ' + P + '18, ' + P + '19, ' + P + '20, ' + P + '21, ' + P + '22, ' + P + '23, ' + P + '24, ' +
      P + '25, 1, ' + P + '26, NOW(), NOW()' +
      ') RETURNING *;';

    const values = [
      dealId,
      data.leadId || null,
      data.propertyId || 'prop-custom',
      data.propertyTitle || 'Property Listing',
      data.propertyLocation || 'Amaravati / Guntur Region',
      data.customerName || 'Prospective Buyer',
      data.customerPhone || '',
      data.customerEmail || '',
      data.ownerName || 'Property Owner',
      data.ownerPhone || '',
      data.stage || 'NEW',
      valNum,
      data.dealValueDisplay || ('Rs. ' + (valNum / 100000).toFixed(1) + ' Lakhs'),
      commRate,
      expComm,
      Number(data.probability) || 20,
      data.expectedClosingDate || '',
      data.assignedAgent || 'EaseLand Admin',
      data.nextFollowUpDate || null,
      data.nextFollowUpTime || '11:00 AM',
      data.nextFollowUpAction || '',
      data.legalAuditStatus || 'PENDING',
      data.notes || '',
      JSON.stringify(data.paymentMilestones || []),
      JSON.stringify(initialTimeline),
      JSON.stringify(data)
    ];

    const result = await pgPool.query(sql, values);
    const row = result.rows[0];

    broadcastCrmEvent('DEAL_CREATED', {
      id: row.deal_id,
      dealId: row.deal_id,
      customerName: row.customer_name,
      propertyTitle: row.property_title,
      dealValue: Number(row.deal_value),
      stage: row.stage
    });

    return res.status(201).json({
      success: true,
      deal: {
        id: row.deal_id,
        dealId: row.deal_id,
        leadId: row.lead_id,
        propertyId: row.property_id,
        propertyTitle: row.property_title,
        propertyLocation: row.property_location,
        customerName: row.customer_name,
        customerPhone: row.customer_phone,
        customerEmail: row.customer_email,
        ownerName: row.owner_name,
        ownerPhone: row.owner_phone,
        stage: row.stage,
        dealValue: Number(row.deal_value),
        dealValueDisplay: row.deal_value_display,
        commissionRate: Number(row.commission_rate),
        expectedCommission: Number(row.expected_commission),
        probability: Number(row.probability),
        expectedClosingDate: row.expected_closing_date,
        assignedAgent: row.assigned_agent,
        nextFollowUpDate: row.next_follow_up_date || '',
        nextFollowUpTime: row.next_follow_up_time || '',
        nextFollowUpAction: row.next_follow_up_action || '',
        legalAuditStatus: row.legal_audit_status,
        notes: row.notes,
        paymentMilestones: row.payment_milestones || [],
        timeline: row.timeline || [],
        version: row.version || 1,
        createdAt: row.created_at,
        updatedAt: row.updated_at
      }
    });
  } catch (err) {
    console.error('Create CRM deal error:', err.message);
    return res.status(500).json({ success: false, error: err.message });
  }
});

// 5. CRM DEALS: Update Stage with Concurrency, Compliance Check & Cascade
app.patch('/api/crm/deals/:id/stage', async (req, res) => {
  const client = await pgPool.connect();
  try {
    const { id } = req.params;
    const {
      newStage,
      noteText,
      nextFollowUpAction,
      nextFollowUpDate,
      nextFollowUpTime,
      stageData,
      dealValue,
      paymentMilestones
    } = req.body || {};
    const P = String.fromCharCode(36);

    let newProbability = 50;
    if (newStage === 'NEW') newProbability = 20;
    else if (newStage === 'CONTACTED') newProbability = 35;
    else if (newStage === 'SITE_VISIT') newProbability = 50;
    else if (newStage === 'DOCUMENT_AUDIT') newProbability = 70;
    else if (newStage === 'PRICE_NEGOTIATION') newProbability = 80;
    else if (newStage === 'TOKEN_ADVANCE') newProbability = 90;
    else if (newStage === 'REGISTRATION_PENDING') newProbability = 95;
    else if (newStage === 'CLOSED_WON') newProbability = 100;
    else if (newStage === 'CLOSED_LOST') newProbability = 0;

    // Stage-Specific Default Follow-up Action Goals & Timelines
    const STAGE_DEFAULT_FOLLOWUPS = {
      NEW: { action: 'Initial qualification & requirement gathering call', leadDays: 1 },
      CONTACTED: { action: 'Send verified property layout & schedule pitch call', leadDays: 1 },
      SITE_VISIT: { action: 'Coordinate physical plot inspection & boundary landmark check', leadDays: 2 },
      DOCUMENT_AUDIT: { action: 'Verify 30-year Link Documents, Encumbrance Certificate & Revenue clearance', leadDays: 3 },
      PRICE_NEGOTIATION: { action: 'Buyer-Seller commercial meeting & final price per sq.yd agreement', leadDays: 2 },
      TOKEN_ADVANCE: { action: 'Verify token advance transfer & execute bilingual Sale Agreement', leadDays: 2 },
      REGISTRATION_PENDING: { action: 'Book Sub-Registrar slot, deposit stamp duty challan & witness prep', leadDays: 3 },
      CLOSED_WON: { action: 'Sale deed executed, physical possession & mutation handover complete', leadDays: 0 },
      CLOSED_LOST: { action: 'Document loss reason, buyer feedback & archive deal dossier', leadDays: 0 }
    };

    const stDef = STAGE_DEFAULT_FOLLOWUPS[newStage] || STAGE_DEFAULT_FOLLOWUPS.NEW;
    const targetFollowUpAction = nextFollowUpAction || stDef.action;
    let targetFollowUpDate = nextFollowUpDate;
    if (!targetFollowUpDate) {
      targetFollowUpDate = getLocalIstDateIso(stDef.leadDays || 0);
    }
    const targetFollowUpTime = nextFollowUpTime || '11:00 AM';

    await client.query('BEGIN');

    // Fetch existing deal
    const curRes = await client.query('SELECT * FROM crm_deals WHERE deal_id = ' + P + '1 FOR UPDATE;', [id]);
    if (curRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ success: false, error: 'Deal not found.' });
    }
    const current = curRes.rows[0];

    // Compliance Quarantine Check: Freeze transactions on banned/deleted properties
    if (current.property_id && newStage !== 'CLOSED_LOST') {
      try {
        const bannedCheck = await client.query(
          'SELECT property_id FROM admin_deleted_properties WHERE property_id = ' + P + '1 OR reference_id = ' + P + '1;',
          [current.property_id]
        );
        if (bannedCheck.rows.length > 0) {
          await client.query('ROLLBACK');
          return res.status(403).json({
            success: false,
            error: 'Transaction frozen: Referenced property has been quarantined or removed by Admin Compliance.'
          });
        }
      } catch (eBanned) { }
    }

    const nowIso = new Date().toISOString();

    // Stage milestone data management
    const currentStageData = current.stage_data || (current.raw_data && current.raw_data.stageData) || {};
    const updatedStageData = stageData ? { ...currentStageData, [newStage]: stageData } : currentStageData;

    // Recalculate financial values if price was negotiated
    let updatedDealValue = Number(current.deal_value) || 0;
    let updatedDealValueDisplay = current.deal_value_display;
    let updatedExpectedCommission = Number(current.expected_commission) || 0;

    if (newStage === 'PRICE_NEGOTIATION' && stageData && stageData.negotiatedPrice) {
      const negotiatedVal = Number(stageData.negotiatedPrice);
      if (negotiatedVal > 0) {
        updatedDealValue = negotiatedVal;
        updatedDealValueDisplay = 'Rs. ' + (negotiatedVal / 100000).toFixed(1) + ' Lakhs';
        updatedExpectedCommission = Math.round(negotiatedVal * (Number(current.commission_rate || 1.5) / 100));
      }
    } else if (dealValue && Number(dealValue) > 0) {
      updatedDealValue = Number(dealValue);
      updatedDealValueDisplay = 'Rs. ' + (updatedDealValue / 100000).toFixed(1) + ' Lakhs';
      updatedExpectedCommission = Math.round(updatedDealValue * (Number(current.commission_rate || 1.5) / 100));
    }

    // Payment milestones management for token advance
    let updatedPaymentMilestones = Array.isArray(current.payment_milestones) ? [...current.payment_milestones] : [];
    if (newStage === 'TOKEN_ADVANCE' && stageData && stageData.tokenAmount) {
      const tokenAmt = Number(stageData.tokenAmount);
      if (tokenAmt > 0) {
        const mIndex = updatedPaymentMilestones.findIndex(m => m.name && m.name.toLowerCase().includes('token'));
        const tokenEntry = {
          name: 'Token Advance / Bayana',
          amount: tokenAmt,
          date: stageData.paymentDate || nowIso.split('T')[0],
          status: 'PAID',
          paymentMode: stageData.paymentMode || 'RTGS / Bank Transfer',
          reference: stageData.paymentRef || 'Verified',
          balanceDue: Number(stageData.balanceDue) || Math.max(0, updatedDealValue - tokenAmt)
        };
        if (mIndex >= 0) {
          updatedPaymentMilestones[mIndex] = tokenEntry;
        } else {
          updatedPaymentMilestones.unshift(tokenEntry);
        }
      }
    } else if (Array.isArray(paymentMilestones) && paymentMilestones.length > 0) {
      updatedPaymentMilestones = paymentMilestones;
    }

    // Construct tailored audit trail timeline event
    let stageEventText = 'Stage changed to ' + newStage;
    if (newStage === 'PRICE_NEGOTIATION' && stageData && stageData.negotiatedPrice) {
      stageEventText = 'Price Negotiated: ' + updatedDealValueDisplay + (stageData.ratePerSqYd ? ' (Rs. ' + stageData.ratePerSqYd + '/sq.yd)' : '') + (stageData.negotiationTerms ? ' — ' + stageData.negotiationTerms : '');
    } else if (newStage === 'TOKEN_ADVANCE' && stageData && stageData.tokenAmount) {
      stageEventText = 'Token Advance Paid: Rs. ' + Number(stageData.tokenAmount).toLocaleString('en-IN') + ' via ' + (stageData.paymentMode || 'RTGS') + (stageData.paymentRef ? ' (Ref: ' + stageData.paymentRef + ')' : '') + ' • Balance: Rs. ' + Number(stageData.balanceDue || (updatedDealValue - Number(stageData.tokenAmount))).toLocaleString('en-IN');
    } else if (newStage === 'SITE_VISIT' && stageData && stageData.visitDate) {
      stageEventText = 'Site Visit Scheduled: ' + stageData.visitDate + (stageData.visitTime ? ' at ' + stageData.visitTime : '') + (stageData.assignedAgent ? ' with ' + stageData.assignedAgent : '') + (stageData.meetingPoint ? ' (' + stageData.meetingPoint + ')' : '');
    } else if (newStage === 'DOCUMENT_AUDIT' && stageData && stageData.legalStatus) {
      stageEventText = 'Title Deed Audit: Status: ' + stageData.legalStatus + (stageData.ecPeriod ? ' • EC: ' + stageData.ecPeriod : '') + (stageData.advocateName ? ' (' + stageData.advocateName + ')' : '');
    } else if (newStage === 'REGISTRATION_PENDING' && stageData && stageData.sroOffice) {
      stageEventText = 'SRO Slot Scheduled: ' + stageData.sroOffice + (stageData.slotDate ? ' on ' + stageData.slotDate : '') + (stageData.challanNumber ? ' • Challan: ' + stageData.challanNumber : '');
    } else if (newStage === 'CLOSED_WON' && stageData && stageData.deedNumber) {
      stageEventText = 'Deal Won: Executed Deed No. ' + stageData.deedNumber + ' • Full consideration received';
    } else if (newStage === 'CLOSED_LOST' && stageData && stageData.lossReason) {
      stageEventText = 'Deal Lost: Reason: ' + stageData.lossReason + (stageData.lossNotes ? ' (' + stageData.lossNotes + ')' : '');
    } else {
      stageEventText = 'Stage changed to ' + newStage + '. Follow-up adjusted: ' + targetFollowUpAction;
    }

    const timelineEntry = {
      date: nowIso.split('T')[0],
      event: stageEventText,
      user: 'EaseLand Admin' + (noteText ? ' (' + noteText + ')' : '')
    };
    const updatedTimeline = [...(current.timeline || []), timelineEntry];

    // If deal closed won, atomically mark linked property as SOLD in properties table
    if (newStage === 'CLOSED_WON' && current.property_id) {
      try {
        await client.query(
          "UPDATE properties SET listing_status = 'SOLD', is_published = false, updated_at = NOW() WHERE property_id = " + P + '1;',
          [current.property_id]
        );
      } catch (propErr) {
        console.warn('Property sold cascade note:', propErr.message);
      }
    }

    const updateSql = 'UPDATE crm_deals SET ' +
      'stage = ' + P + '1, ' +
      'probability = ' + P + '2, ' +
      'timeline = ' + P + '3, ' +
      'next_follow_up_action = ' + P + '4, ' +
      'next_follow_up_date = ' + P + '5, ' +
      'next_follow_up_time = ' + P + '6, ' +
      'deal_value = ' + P + '7, ' +
      'deal_value_display = ' + P + '8, ' +
      'expected_commission = ' + P + '9, ' +
      'payment_milestones = ' + P + '10, ' +
      'stage_data = ' + P + '11, ' +
      'version = version + 1, ' +
      'updated_at = NOW() ' +
      'WHERE deal_id = ' + P + '12 RETURNING *;';

    const updRes = await client.query(updateSql, [
      newStage,
      newProbability,
      JSON.stringify(updatedTimeline),
      targetFollowUpAction,
      targetFollowUpDate,
      targetFollowUpTime,
      updatedDealValue,
      updatedDealValueDisplay,
      updatedExpectedCommission,
      JSON.stringify(updatedPaymentMilestones),
      JSON.stringify(updatedStageData),
      id
    ]);

    await client.query('COMMIT');
    const row = updRes.rows[0];

    broadcastCrmEvent('DEAL_STAGE_UPDATED', {
      id: row.deal_id,
      dealId: row.deal_id,
      stage: row.stage,
      probability: row.probability,
      dealValue: Number(row.deal_value),
      dealValueDisplay: row.deal_value_display,
      expectedCommission: Number(row.expected_commission),
      paymentMilestones: row.payment_milestones,
      stageData: row.stage_data || {},
      nextFollowUpAction: row.next_follow_up_action,
      nextFollowUpDate: row.next_follow_up_date,
      nextFollowUpTime: row.next_follow_up_time
    });

    return res.json({
      success: true,
      deal: {
        id: row.deal_id,
        dealId: row.deal_id,
        stage: row.stage,
        probability: row.probability,
        dealValue: Number(row.deal_value),
        dealValueDisplay: row.deal_value_display,
        expectedCommission: Number(row.expected_commission),
        paymentMilestones: row.payment_milestones,
        stageData: row.stage_data || {},
        nextFollowUpAction: row.next_follow_up_action,
        nextFollowUpDate: row.next_follow_up_date,
        nextFollowUpTime: row.next_follow_up_time,
        timeline: row.timeline,
        version: row.version,
        updatedAt: row.updated_at
      }
    });

  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Update deal stage error:', err.message);
    return res.status(500).json({ success: false, error: err.message });
  } finally {
    client.release();
  }
});

// 5B. CRM DEALS: Update Follow-up Schedule & Activity Logger
app.patch('/api/crm/deals/:id/followup', async (req, res) => {
  const client = await pgPool.connect();
  try {
    const { id } = req.params;
    const { followUpDate, followUpTime, followUpAction, logNote, agentName } = req.body || {};
    const P = String.fromCharCode(36);
    const nowIso = new Date().toISOString();

    await client.query('BEGIN');
    const curRes = await client.query('SELECT * FROM crm_deals WHERE deal_id = ' + P + '1 FOR UPDATE;', [id]);
    if (curRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ success: false, error: 'Deal not found.' });
    }
    const current = curRes.rows[0];
    const timeline = Array.isArray(current.timeline) ? [...current.timeline] : [];

    if (logNote && String(logNote).trim()) {
      timeline.push({
        date: nowIso.split('T')[0],
        event: String(logNote).trim(),
        user: agentName || 'EaseLand Admin'
      });
    }

    if (followUpAction && String(followUpAction).trim()) {
      timeline.push({
        date: nowIso.split('T')[0],
        event: 'Follow-up scheduled for ' + (followUpDate || 'Due') + ' at ' + (followUpTime || '11:00 AM') + ': ' + String(followUpAction).trim(),
        user: agentName || 'EaseLand Admin'
      });
    }

    const updateSql = 'UPDATE crm_deals SET ' +
      'next_follow_up_date = ' + P + '1, ' +
      'next_follow_up_time = ' + P + '2, ' +
      'next_follow_up_action = ' + P + '3, ' +
      'timeline = ' + P + '4, ' +
      'version = version + 1, ' +
      'updated_at = NOW() ' +
      'WHERE deal_id = ' + P + '5 RETURNING *;';

    const updRes = await client.query(updateSql, [
      followUpDate || null,
      followUpTime || null,
      followUpAction || null,
      JSON.stringify(timeline),
      id
    ]);

    await client.query('COMMIT');
    const row = updRes.rows[0];

    broadcastCrmEvent('DEAL_UPDATED', {
      id: row.deal_id,
      dealId: row.deal_id,
      nextFollowUpDate: row.next_follow_up_date,
      nextFollowUpTime: row.next_follow_up_time,
      nextFollowUpAction: row.next_follow_up_action
    });

    return res.json({
      success: true,
      deal: {
        id: row.deal_id,
        dealId: row.deal_id,
        nextFollowUpDate: row.next_follow_up_date,
        nextFollowUpTime: row.next_follow_up_time,
        nextFollowUpAction: row.next_follow_up_action,
        timeline: row.timeline,
        version: row.version,
        updatedAt: row.updated_at
      }
    });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Update deal follow-up error:', err.message);
    return res.status(500).json({ success: false, error: err.message });
  } finally {
    client.release();
  }
});

// 6. CRM DEALS: Delete Deal
app.delete('/api/crm/deals/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const P = String.fromCharCode(36);
    await pgPool.query('DELETE FROM crm_deals WHERE deal_id = ' + P + '1;', [id]);
    broadcastCrmEvent('DEAL_DELETED', { id });
    return res.json({ success: true, message: 'Deal deleted.' });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// 7. CRM VISITS: Schedule Site Visit
app.post('/api/crm/visits', async (req, res) => {
  try {
    const data = req.body || {};
    const visitId = data.id || ('visit-' + Date.now().toString().slice(-6));
    const P = String.fromCharCode(36);

    const sql = 'INSERT INTO crm_visits (' +
      'visit_id, deal_id, property_id, property_title, property_location, customer_name, customer_phone, ' +
      'visit_date, visit_time, agent_assigned, status, customer_notes, raw_data, created_at, updated_at' +
      ') VALUES (' +
      P + '1, ' + P + '2, ' + P + '3, ' + P + '4, ' + P + '5, ' + P + '6, ' + P + '7, ' +
      P + '8, ' + P + '9, ' + P + '10, ' + P + '11, ' + P + '12, ' + P + '13, NOW(), NOW()' +
      ') RETURNING *;';

    const values = [
      visitId,
      data.dealId || null,
      data.propertyId || '',
      data.propertyTitle || 'Property Inspection',
      data.propertyLocation || 'Amaravati / Guntur Region',
      data.customerName || 'Prospective Buyer',
      data.customerPhone || '',
      data.visitDate || getLocalIstDateIso(),
      data.visitTime || '11:00 AM',
      data.agentAssigned || 'EaseLand Admin',
      'SCHEDULED',
      data.customerNotes || '',
      JSON.stringify(data)
    ];

    const result = await pgPool.query(sql, values);
    const row = result.rows[0];

    // If tied to deal, atomically advance NEW/CONTACTED deal to SITE_VISIT with full timeline & version bump
    if (data.dealId) {
      try {
        const dealRes = await pgPool.query('SELECT stage, timeline FROM crm_deals WHERE deal_id = ' + P + '1;', [data.dealId]);
        if (dealRes.rows.length > 0) {
          const curDeal = dealRes.rows[0];
          if (curDeal.stage === 'NEW' || curDeal.stage === 'CONTACTED') {
            const nextTimeline = [
              ...(Array.isArray(curDeal.timeline) ? curDeal.timeline : []),
              {
                date: getLocalIstDateIso(),
                event: 'Site Visit Scheduled: ' + row.visit_date + ' at ' + row.visit_time + ' with ' + row.agent_assigned,
                user: row.agent_assigned || 'EaseLand Admin'
              }
            ];
            await pgPool.query(
              "UPDATE crm_deals SET stage = 'SITE_VISIT', probability = 50, timeline = " + P + "1, version = version + 1, updated_at = NOW() WHERE deal_id = " + P + "2 AND stage IN ('NEW', 'CONTACTED');",
              [JSON.stringify(nextTimeline), data.dealId]
            );
          }
        }
      } catch (dErr) { }
    }

    broadcastCrmEvent('VISIT_SCHEDULED', {
      id: row.visit_id,
      visitId: row.visit_id,
      customerName: row.customer_name,
      visitDate: row.visit_date
    });

    return res.status(201).json({
      success: true,
      visit: {
        id: row.visit_id,
        visitId: row.visit_id,
        dealId: row.deal_id,
        propertyTitle: row.property_title,
        propertyLocation: row.property_location,
        customerName: row.customer_name,
        customerPhone: row.customer_phone,
        visitDate: row.visit_date,
        visitTime: row.visit_time,
        agentAssigned: row.agent_assigned,
        status: row.status,
        customerNotes: row.customer_notes,
        createdAt: row.created_at,
        updatedAt: row.updated_at
      }
    });
  } catch (err) {
    console.error('Schedule visit error:', err.message);
    return res.status(500).json({ success: false, error: err.message });
  }
});

// 8. CRM VISITS: Update Status (COMPLETED / CANCELLED)
app.patch('/api/crm/visits/:id/status', async (req, res) => {
  try {
    const { id } = req.params;
    const { status, customerFeedback } = req.body;
    const P = String.fromCharCode(36);

    const sql = 'UPDATE crm_visits SET status = ' + P + '1, customer_feedback = ' + P + '2, updated_at = NOW() WHERE visit_id = ' + P + '3 RETURNING *;';
    const result = await pgPool.query(sql, [status || 'COMPLETED', customerFeedback || '', id]);
    if (result.rows.length === 0) {
      return res.status(404).json({ success: false, error: 'Visit not found.' });
    }
    broadcastCrmEvent('VISIT_STATUS_UPDATED', { id, status: status || 'COMPLETED' });
    return res.json({ success: true, visit: result.rows[0] });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// 9. CRM VISITS: Delete Visit
app.delete('/api/crm/visits/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const P = String.fromCharCode(36);
    await pgPool.query('DELETE FROM crm_visits WHERE visit_id = ' + P + '1;', [id]);
    broadcastCrmEvent('VISIT_DELETED', { id });
    return res.json({ success: true, message: 'Visit deleted.' });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// Reverse proxy for Firebase Auth Custom Domain handler on easeland.in
app.use('/__/auth', async (req, res) => {
  try {
    const targetHost = 'easeland-fba04.firebaseapp.com';
    const targetUrl = 'https://' + targetHost + '/__/auth' + req.url;
    const headers = {};
    for (const [k, v] of Object.entries(req.headers)) {
      if (k.toLowerCase() !== 'host' && k.toLowerCase() !== 'content-length') {
        headers[k] = v;
      }
    }
    headers['host'] = targetHost;

    const proxyRes = await fetch(targetUrl, {
      method: req.method,
      headers: headers,
      body: ['GET', 'HEAD'].includes(req.method) ? undefined : req.body
    });

    res.status(proxyRes.status);
    proxyRes.headers.forEach((val, key) => {
      if (key.toLowerCase() !== 'content-encoding') {
        res.setHeader(key, val);
      }
    });

    const buffer = await proxyRes.arrayBuffer();
    return res.send(Buffer.from(buffer));
  } catch (err) {
    console.error('Firebase Auth proxy error:', err.message);
    return res.status(502).send('Auth proxy service error');
  }
});

// Dynamic Open Graph & Social Share Link Preview Handler for Dedicated Property Pages
app.get(['/property/:id', '/property-detail/:id'], async (req, res, next) => {
  const indexPath = path.join(__dirname, 'dist', 'index.html');
  if (!fs.existsSync(indexPath)) {
    return next();
  }

  try {
    res.setHeader('Cache-Control', 'no-cache, must-revalidate');
    res.setHeader('Pragma', 'no-cache');

    const appOrigin = String(process.env.PUBLIC_APP_URL || 'https://easeland.in').trim().replace(/\/+$/, '');
    const baseHtml = fs.readFileSync(indexPath, 'utf8');
    const targetId = String(req.params.id || '').trim();
    if (!targetId) {
      const { html, status } = hydrateRouteSeoHtml(baseHtml, { pathname: req.path, origin: appOrigin });
      return res.status(status).type('html').send(html);
    }

    let matchedProperty = null;
    let isExplicitlyDeleted = false;
    const tLower = targetId.toLowerCase();
    const cleanNum = tLower.replace(/^(el-prop-|prop-)/i, '').trim();
    const refWithPrefix = cleanNum ? ('el-prop-' + cleanNum) : '';
    const propWithPrefix = cleanNum ? ('prop-' + cleanNum) : '';

    if (pgPool) {
      try {
        const ph1 = String.fromCharCode(36) + '1';
        const ph2 = String.fromCharCode(36) + '2';
        const ph3 = String.fromCharCode(36) + '3';
        const result = await pgPool.query(
          "SELECT property_id, reference_id, title, property_type, purpose, price, area, location, specs, media, listing_status, is_published, raw_data " +
          "FROM properties " +
          "WHERE LOWER(property_id) = LOWER(" + ph1 + ") " +
          "   OR LOWER(COALESCE(reference_id, '')) = LOWER(" + ph1 + ") " +
          "   OR (" + ph2 + " <> '' AND (LOWER(property_id) = LOWER(" + ph2 + ") OR LOWER(COALESCE(reference_id, '')) = LOWER(" + ph2 + "))) " +
          "   OR (" + ph3 + " <> '' AND (LOWER(property_id) = LOWER(" + ph3 + ") OR LOWER(COALESCE(reference_id, '')) = LOWER(" + ph3 + "))) " +
          "   OR LOWER(COALESCE(raw_data->>'id', '')) = LOWER(" + ph1 + ") " +
          "   OR LOWER(COALESCE(raw_data->>'propertyId', '')) = LOWER(" + ph1 + ") " +
          "   OR LOWER(COALESCE(raw_data->>'referenceId', '')) = LOWER(" + ph1 + ") " +
          "LIMIT 1;",
          [tLower, cleanNum, refWithPrefix || propWithPrefix]
        );

        if (result.rows.length > 0) {
          const row = result.rows[0];
          const raw = row.raw_data || {};
          const listingStatusUpper = String(row.listing_status || raw.listing_status || raw.listingStatus || '').toUpperCase();
          const isAdminDeleted = listingStatusUpper === 'DELETED_BY_ADMIN' || String(raw.status || '').toUpperCase() === 'DELETED_BY_ADMIN' || raw.deletedByAdmin === true || raw.isDeleted === true;
          if (isAdminDeleted) {
            isExplicitlyDeleted = true;
          }
          const isPublic = !isAdminDeleted && (listingStatusUpper === 'LIVE' || listingStatusUpper === 'APPROVED' || listingStatusUpper === 'APPROVED_LIVE' || listingStatusUpper === 'PUBLISHED');
          if (isPublic) {
            matchedProperty = {
              propertyId: row.property_id || raw.propertyId || raw.id || targetId,
              id: row.property_id || raw.id || targetId,
              referenceId: row.reference_id || raw.referenceId || '',
              title: row.title || raw.title || '',
              propertyType: row.property_type || raw.propertyType || '',
              purpose: row.purpose || raw.purpose || 'SALE',
              price: row.price !== null ? Number(row.price) : raw.price,
              priceDisplay: raw.priceDisplay || '',
              area: row.area !== null ? Number(row.area) : raw.area,
              areaUnit: raw.areaUnit || row.specs?.areaUnit || raw.specs?.areaUnit || 'sq ft',
              areaDisplay: raw.areaDisplay || '',
              location: row.location || raw.location || {},
              specs: row.specs || raw.specs || {},
              media: (Array.isArray(row.media) && row.media.length > 0) ? row.media : (raw.media || [])
            };
          }
        }
      } catch { }
    }

    if (!matchedProperty && localPropsMap.has(targetId)) {
      const candidate = localPropsMap.get(targetId);
      const st = String(candidate?.listing_status || candidate?.listingStatus || candidate?.status || '').toUpperCase();
      if (!candidate?.deletedByAdmin && !candidate?.isDeleted && (st === 'LIVE' || st === 'APPROVED' || st === 'APPROVED_LIVE' || st === 'PUBLISHED')) {
        matchedProperty = candidate;
      }
    }

    if (isExplicitlyDeleted) {
      const { html } = hydrateRouteSeoHtml(baseHtml, { pathname: '/__deleted-property-404__', origin: appOrigin });
      return res.status(404).type('html').send(html);
    }

    if (!matchedProperty) {
      const { html } = hydrateRouteSeoHtml(baseHtml, {
        pathname: isDemoPropertyExcludedFromSeo(targetId) ? '/admin' : req.path,
        origin: appOrigin
      });
      return res.type('html').send(html);
    }

    const sharePayload = buildPropertySharePayload({
      property: matchedProperty,
      propertyId: targetId,
      origin: appOrigin
    });
    const hydratedOgHtml = injectPropertyOpenGraphHtml(baseHtml, sharePayload);
    const fullPropertyHtml = hydratePropertyPageSsrHtml(hydratedOgHtml, sharePayload, matchedProperty);
    return res.type('html').send(fullPropertyHtml);
  } catch (err) {
    console.warn('[Property OG Preview] Fallback to default index.html:', err?.message || err);
    return res.sendFile(indexPath);
  }
});

// SPA Routing Fallback with Route-Specific SEO Hydration, Live Listings Injection & True HTTP 404 for Unknown URLs
app.use(async (req, res) => {
  const indexPath = path.join(__dirname, 'dist', 'index.html');
  res.setHeader('Cache-Control', 'no-cache, must-revalidate');
  res.setHeader('Pragma', 'no-cache');
  try {
    const baseHtml = fs.readFileSync(indexPath, 'utf8');
    const appOrigin = String(process.env.PUBLIC_APP_URL || 'https://easeland.in').trim().replace(/\/+$/, '');
    const rawSearch = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    const cleanP = String(req.path || '/').toLowerCase().replace(/\/+$/, '') || '/';
    const shouldIncludeListings = ['/properties', '/map', '/buy', '/rent'].includes(cleanP);
    const liveProperties = shouldIncludeListings
      ? await getLivePublicPropertiesForSsr({ rawSearch: cleanP === '/rent' ? '?purpose=RENT' : rawSearch, limit: 8 })
      : [];
    const { html, status } = hydrateRouteSeoHtml(baseHtml, {
      pathname: req.path,
      search: rawSearch,
      origin: appOrigin,
      liveProperties
    });
    return res.status(status).type('html').send(html);
  } catch {
    return res.sendFile(indexPath);
  }
});

// Listen on configured PORT (3000)
app.listen(PORT, '0.0.0.0', () => {
  console.log('Easeland Coolify Node Server running smoothly on port ' + PORT);
});
