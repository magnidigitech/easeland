import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  resolveLocationDropdownState,
  buildForwardGeocodeCandidates,
  formatHierarchyDisplayAddress
} from '../utils/locationHierarchyAutofill.js';
import { getMandalsList } from '../data/indiaLocationData.js';
import { extractMergedGoogleLocationHierarchy } from './locationProvider.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

test('resolveLocationDropdownState: matches standard Guntur / AP hierarchy into static dropdowns', () => {
  const res = resolveLocationDropdownState({
    country: 'India',
    state: 'Andhra Pradesh',
    district: 'Guntur District',
    city: 'Guntur',
    mandal: '',
    locality: 'Nowlur',
    postalCode: '522503',
    address: 'Plot 14, Nowlur, Guntur, Andhra Pradesh 522503, India'
  });

  assert.equal(res.hierarchy.state, 'Andhra Pradesh');
  assert.equal(res.hierarchy.district, 'Guntur');
  assert.equal(res.hierarchy.city, 'Guntur');
  assert.equal(res.hierarchy.mandal, 'Mangalagiri Mandal');
  assert.equal(res.hierarchy.locality, 'Nowlur');
  assert.equal(res.hierarchy.postalCode, '522503');
  assert.deepEqual(res.customMode, {
    state: false,
    district: false,
    city: false,
    mandal: false,
    locality: false
  });
});

test('resolveLocationDropdownState: activates customMode for neighborhood not in static list while keeping dropdown parents', () => {
  const res = resolveLocationDropdownState({
    state: 'Andhra Pradesh',
    district: 'Guntur',
    city: 'Guntur',
    mandal: 'Guntur',
    locality: 'Maruthi Nagar',
    postalCode: '522006',
    address: '7, Maruthi Nagar Main Rd, Guntur, Andhra Pradesh 522006, India'
  });

  assert.equal(res.hierarchy.state, 'Andhra Pradesh');
  assert.equal(res.hierarchy.district, 'Guntur');
  assert.equal(res.hierarchy.city, 'Guntur');
  assert.ok(getMandalsList('Andhra Pradesh', 'Guntur', 'Guntur').includes(res.hierarchy.mandal));
  assert.equal(res.hierarchy.locality, 'Maruthi Nagar');
  assert.equal(res.hierarchy.postalCode, '522006');
  assert.equal(res.customMode.state, false);
  assert.equal(res.customMode.district, false);
  assert.equal(res.customMode.city, false);
  assert.equal(res.customMode.mandal, false);
  assert.equal(res.customMode.locality, true);
});

test('resolveLocationDropdownState: normalizes district variants such as NTR District -> NTR', () => {
  const res = resolveLocationDropdownState({
    state: 'Andhra Pradesh',
    district: 'NTR District',
    city: 'Vijayawada',
    locality: 'Benz Circle',
    postalCode: '520010'
  });

  assert.equal(res.hierarchy.district, 'NTR');
  assert.equal(res.hierarchy.city, 'Vijayawada');
  assert.ok(getMandalsList('Andhra Pradesh', 'NTR', 'Vijayawada').includes(res.hierarchy.mandal));
  assert.equal(res.hierarchy.locality, 'Benz Circle');
  assert.equal(res.customMode.district, false);
});

test('extractMergedGoogleLocationHierarchy: merges multiple geocode results and avoids Plus Code when street address exists', () => {
  const merged = extractMergedGoogleLocationHierarchy([
    {
      formatted_address: '8C93+R8Q, Guntur, Andhra Pradesh, India',
      address_components: [
        { long_name: '8C93+R8Q', types: ['plus_code'] },
        { long_name: 'Andhra Pradesh', types: ['administrative_area_level_1'] },
        { long_name: 'India', types: ['country'] }
      ]
    },
    {
      formatted_address: 'Maruthi Nagar Main Rd, Guntur, Andhra Pradesh 522006, India',
      address_components: [
        { long_name: 'Maruthi Nagar', types: ['sublocality_level_1', 'sublocality'] },
        { long_name: 'Guntur', types: ['locality'] },
        { long_name: 'Guntur', types: ['administrative_area_level_2'] },
        { long_name: 'Andhra Pradesh', types: ['administrative_area_level_1'] },
        { long_name: '522006', types: ['postal_code'] },
        { long_name: 'India', types: ['country'] }
      ]
    }
  ]);

  assert.equal(merged.state, 'Andhra Pradesh');
  assert.equal(merged.district, 'Guntur');
  assert.equal(merged.city, 'Guntur');
  assert.equal(merged.locality, 'Maruthi Nagar');
  assert.equal(merged.postalCode, '522006');
  assert.equal(merged.address, 'Maruthi Nagar Main Rd, Guntur, Andhra Pradesh 522006, India');
});

test('PropertyLocationStep: bidirectional sync wires pin reverse-geocode and dropdown/PIN forward-geocode', () => {
  const src = fs.readFileSync(
    path.resolve(__dirname, '../components/PropertyLocationStep.jsx'),
    'utf8'
  );
  assert.match(src, /const handlePinPositionChange = async \(newLat, newLng\)/);
  assert.match(src, /pinGeocodeSeqRef\.current/);
  assert.match(src, /await reverseGeocodeLocation\(newLat, newLng\)/);
  assert.match(src, /applyResolvedLocation\(\{/);
  assert.match(src, /const syncHierarchyToMap =/);
  assert.match(src, /buildForwardGeocodeCandidates/);
  assert.match(src, /handleCustomHierarchyInput/);
});

test('buildForwardGeocodeCandidates & formatHierarchyDisplayAddress: construct ordered queries and zoom levels', () => {
  const stateOnly = buildForwardGeocodeCandidates({ state: 'Andhra Pradesh' });
  assert.equal(stateOnly.zoomLevel, 7);
  assert.deepEqual(stateOnly.queries, ['Andhra Pradesh, India']);

  const districtOnly = buildForwardGeocodeCandidates({ state: 'Andhra Pradesh', district: 'Guntur' });
  assert.equal(districtOnly.zoomLevel, 10);
  assert.deepEqual(districtOnly.queries, [
    'Guntur District, Andhra Pradesh, India',
    'Guntur, Andhra Pradesh, India',
    'Andhra Pradesh, India'
  ]);

  const cityLevel = buildForwardGeocodeCandidates({
    state: 'Andhra Pradesh',
    district: 'Guntur',
    city: 'Guntur',
    mandal: 'Mangalagiri Mandal'
  });
  assert.equal(cityLevel.zoomLevel, 13);
  assert.ok(cityLevel.queries[0].includes('Guntur, Mangalagiri, Andhra Pradesh, India'));

  const fullLoc = buildForwardGeocodeCandidates({
    state: 'Andhra Pradesh',
    district: 'Guntur',
    city: 'Guntur',
    mandal: 'Mangalagiri Mandal',
    locality: 'Nowlur',
    postalCode: '522503'
  });
  assert.equal(fullLoc.zoomLevel, 16);
  assert.equal(fullLoc.queries[0], 'Nowlur, Guntur, Andhra Pradesh, 522503, India');

  const pinOnly = buildForwardGeocodeCandidates({ postalCode: '522006' });
  assert.equal(pinOnly.zoomLevel, 16);
  assert.deepEqual(pinOnly.queries, ['522006, India']);

  assert.equal(
    formatHierarchyDisplayAddress({
      locality: 'Nowlur',
      mandal: 'Mangalagiri Mandal',
      city: 'Guntur',
      district: 'Guntur',
      state: 'Andhra Pradesh',
      postalCode: '522503'
    }),
    'Nowlur, Mangalagiri, Guntur, Andhra Pradesh, 522503, India'
  );
});

