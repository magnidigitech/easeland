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

