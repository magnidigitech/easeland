import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildPropertySharePayload,
  buildPropertyShareUrl,
  injectPropertyOpenGraphHtml
} from './propertyShare.js';

test('buildPropertyShareUrl creates canonical easeland.in /property/:id links', () => {
  const url = buildPropertyShareUrl({
    property: { propertyId: 'prop-12345', referenceId: 'EL-PROP-99' },
    origin: 'https://easeland.in/'
  });
  assert.equal(url, 'https://easeland.in/property/prop-12345');

  const fallback = buildPropertyShareUrl({
    propertyId: 'EL PROP 77',
    origin: 'https://easeland.in'
  });
  assert.equal(fallback, 'https://easeland.in/property/EL%20PROP%2077');
});

test('buildPropertySharePayload builds WhatsApp/Email share targets and public OG fields without leaking owner contact', () => {
  const payload = buildPropertySharePayload({
    origin: 'https://easeland.in',
    property: {
      propertyId: 'prop-901',
      referenceId: 'EL-PROP-901',
      title: 'CRDA Approved East Facing Villa Plot',
      purpose: 'SALE',
      price: 4500000,
      priceDisplay: 'Rs. 45.0 L',
      area: 200,
      areaUnit: 'sq yds',
      location: {
        locality: 'Tulluru',
        city: 'Amaravati',
        district: 'Guntur',
        state: 'Andhra Pradesh'
      },
      ownerPhone: '9988776655',
      ownerEmail: 'secret-owner@example.com',
      media: [{ url: '/uploads/plot-hero.jpg', type: 'image' }]
    }
  });

  assert.equal(payload.url, 'https://easeland.in/property/prop-901');
  assert.match(payload.whatsappShareUrl, /^https:\/\/wa\.me\/\?text=/);
  assert.match(decodeURIComponent(payload.whatsappShareUrl), /CRDA Approved East Facing Villa Plot/);
  assert.match(decodeURIComponent(payload.whatsappShareUrl), /https:\/\/easeland\.in\/property\/prop-901/);
  assert.match(payload.emailShareUrl, /^mailto:\?subject=/);
  assert.equal(payload.ogImage, 'https://easeland.in/uploads/plot-hero.jpg');
  assert.doesNotMatch(payload.captionText, /9988776655/);
  assert.doesNotMatch(payload.captionText, /secret-owner@example\.com/);
});

test('injectPropertyOpenGraphHtml safely escapes HTML attributes and avoids special replacement token issues', () => {
  const indexHtml = fs.readFileSync(path.resolve(process.cwd(), 'index.html'), 'utf8');
  const payload = buildPropertySharePayload({
    origin: 'https://easeland.in',
    property: {
      propertyId: 'prop-safe',
      title: 'Corner Plot "Prime" <Phase 1> $$100',
      price: 3500000,
      priceDisplay: 'Rs. 35 L',
      location: { city: 'Guntur', state: 'AP' }
    }
  });

  const hydrated = injectPropertyOpenGraphHtml(indexHtml, payload);
  assert.match(hydrated, /<link rel="canonical" href="https:\/\/easeland\.in\/property\/prop-safe" \/>/);
  assert.match(hydrated, /<meta property="og:url" content="https:\/\/easeland\.in\/property\/prop-safe" \/>/);
  assert.ok(hydrated.includes('&quot;Prime&quot; &lt;Phase 1&gt; $$100'));
  assert.doesNotMatch(hydrated, /<Phase 1>/);
});

test('PropertyDetailPage.jsx and server.js wire share UI controls and OG preview route', () => {
  const detailSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/pages/PropertyDetailPage.jsx'), 'utf8');
  const serverSrc = fs.readFileSync(path.resolve(process.cwd(), 'server.js'), 'utf8');

  assert.match(detailSrc, /buildPropertySharePayload/);
  assert.match(detailSrc, /Share This Property/);
  assert.match(detailSrc, /handleCopyShareLink/);
  assert.match(detailSrc, /whatsappShareUrl/);
  assert.match(detailSrc, /emailShareUrl/);
  assert.match(serverSrc, /app\.get\(\['\/property\/:id', '\/property-detail\/:id'\]/);
  assert.match(serverSrc, /injectPropertyOpenGraphHtml/);
});

