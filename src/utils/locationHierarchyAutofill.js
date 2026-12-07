import {
  getStatesList,
  getDistrictsList,
  getCitiesList,
  getMandalsList,
  getLocalitiesList
} from '../data/indiaLocationData.js';

function cleanAdminName(value) {
  return String(value || '')
    .trim()
    .replace(/\s*\b(district|mandal|tehsil|taluk|taluka|sub-division|division)\b$/i, '')
    .trim();
}

function normalizeToken(value) {
  return cleanAdminName(value)
    .toLowerCase()
    .replace(/[().]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function findBestOption(rawValue, options = []) {
  const raw = String(rawValue || '').trim();
  if (!raw || !Array.isArray(options) || options.length === 0) return '';

  const exact = options.find(opt => opt.toLowerCase() === raw.toLowerCase());
  if (exact) return exact;

  const target = normalizeToken(raw);
  if (!target) return '';

  const tokenExact = options.find(opt => normalizeToken(opt) === target);
  if (tokenExact) return tokenExact;

  return (
    options.find(opt => {
      const optNorm = normalizeToken(opt);
      return optNorm.includes(target) || target.includes(optNorm);
    }) || ''
  );
}

/**
 * Matches a raw geocoded hierarchy against Pan-India cascaded dropdown lists and
 * computes which custom-input modes are needed for values absent from static lists.
 */
export function resolveLocationDropdownState(rawHierarchy = {}) {
  const h = rawHierarchy && typeof rawHierarchy === 'object' ? rawHierarchy : {};

  const extractedState = String(h.state || '').trim();
  const extractedDistrict = String(h.district || '').trim();
  const extractedCity = String(h.city || '').trim();
  const extractedMandal = String(h.mandal || '').trim();
  const extractedLocality = String(
    h.locality || h.subLocality || h.village || h.colony || h.road || ''
  ).trim();

  const allStates = getStatesList();
  const matchedState = findBestOption(extractedState, allStates) || extractedState;

  const currentDistricts = getDistrictsList(matchedState);
  const matchedDistrict = findBestOption(extractedDistrict, currentDistricts) || extractedDistrict;

  const currentCities = getCitiesList(matchedState, matchedDistrict);
  const matchedCity = findBestOption(extractedCity, currentCities) || extractedCity;

  const currentMandals = getMandalsList(matchedState, matchedDistrict, matchedCity);
  let matchedMandal = findBestOption(extractedMandal, currentMandals);

  // If mandal wasn't matched directly, infer mandal when extractedLocality belongs to one of its lists
  if (!matchedMandal && extractedLocality && currentMandals.length > 0) {
    matchedMandal = currentMandals.find((mandalOption) => {
      const locs = getLocalitiesList(matchedState, matchedDistrict, matchedCity, mandalOption);
      return Boolean(findBestOption(extractedLocality, locs));
    }) || '';
  }

  // Fallback to raw mandal (or city Urban/raw) only if extracted
  const finalMandal = matchedMandal || extractedMandal;

  const currentLocalities = getLocalitiesList(matchedState, matchedDistrict, matchedCity, finalMandal);
  const matchedLocality = findBestOption(extractedLocality, currentLocalities) || extractedLocality;

  return {
    hierarchy: {
      country: h.country || 'India',
      state: matchedState,
      district: matchedDistrict,
      city: matchedCity,
      mandal: finalMandal,
      locality: matchedLocality,
      subLocality: String(h.subLocality || '').trim(),
      village: String(h.village || '').trim(),
      road: String(h.road || '').trim(),
      colony: String(h.colony || '').trim(),
      landmark: String(h.landmark || '').trim(),
      postalCode: String(h.postalCode || '').replace(/\D/g, '').slice(0, 6),
      address: String(h.address || '').trim()
    },
    customMode: {
      state: Boolean(matchedState && !allStates.includes(matchedState)),
      district: Boolean(matchedDistrict && !currentDistricts.includes(matchedDistrict)),
      city: Boolean(matchedCity && !currentCities.includes(matchedCity)),
      mandal: Boolean(finalMandal && !currentMandals.includes(finalMandal)),
      locality: Boolean(matchedLocality && !currentLocalities.includes(matchedLocality))
    }
  };
}

/**
 * Formats a clean readable fallback street/location summary from selected dropdowns & PIN.
 */
export function formatHierarchyDisplayAddress(hierarchy = {}) {
  const h = hierarchy && typeof hierarchy === 'object' ? hierarchy : {};
  const parts = [
    h.locality,
    cleanAdminName(h.mandal),
    h.city,
    cleanAdminName(h.district),
    h.state,
    h.postalCode
  ]
    .map(v => String(v || '').trim())
    .filter(Boolean);

  const uniqueParts = [];
  for (const part of parts) {
    if (!uniqueParts.some(existing => existing.toLowerCase() === part.toLowerCase())) {
      uniqueParts.push(part);
    }
  }
  if (uniqueParts.length === 0) return '';
  return `${uniqueParts.join(', ')}, India`;
}

/**
 * Builds ordered forward-geocoding query candidates & target zoom level from
 * cascaded dropdowns or a 6-digit PIN code.
 */
export function buildForwardGeocodeCandidates(hierarchy = {}) {
  const h = hierarchy && typeof hierarchy === 'object' ? hierarchy : {};
  const state = String(h.state || '').trim();
  const district = cleanAdminName(h.district);
  const city = String(h.city || '').trim();
  const mandal = cleanAdminName(h.mandal);
  const locality = String(h.locality || '').trim();
  const postalCode = String(h.postalCode || '').replace(/\D/g, '').slice(0, 6);

  const candidates = [];
  const pushCandidate = (parts) => {
    const cleanParts = [];
    for (const raw of parts) {
      const val = String(raw || '').trim();
      if (val && !cleanParts.some(existing => existing.toLowerCase() === val.toLowerCase())) {
        cleanParts.push(val);
      }
    }
    if (cleanParts.length === 0) return;
    const q = `${cleanParts.join(', ')}, India`;
    if (!candidates.includes(q)) {
      candidates.push(q);
    }
  };

  if (postalCode.length === 6 && !locality && !city && !district && !state) {
    pushCandidate([postalCode]);
  }
  if (locality) {
    pushCandidate([locality, city || mandal, district, state, postalCode]);
    pushCandidate([locality, district, state]);
  }
  if (city || mandal) {
    pushCandidate([city, mandal, district, state, postalCode]);
  }
  if (postalCode.length === 6) {
    pushCandidate([postalCode, district, state]);
  }
  if (district) {
    pushCandidate([`${district} District`, state]);
    pushCandidate([district, state]);
  }
  if (state) {
    pushCandidate([state]);
  }

  let zoomLevel = 16;
  if (!locality && postalCode.length !== 6) {
    if (city || mandal) zoomLevel = 13;
    else if (district) zoomLevel = 10;
    else if (state) zoomLevel = 7;
  }

  return { queries: candidates, zoomLevel };
}

