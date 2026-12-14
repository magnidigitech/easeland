/**
 * EaseLand Deep Link & SPA URL Route Parser
 * Determines target page, propertyId, filters, and dashboard tab from window.location
 * Supports direct links, pasted URLs in new tabs, and hash routes.
 */
import { urlParamsToSearchState } from '../firebase/searchUrl.js';
import { resolveCorridorPathFilters } from './seoRouteHtml.js';

export function parseRouteFromUrl(customLocation = null) {
  if (typeof window === 'undefined' && !customLocation) {
    return { page: 'home', propId: null, filters: null, tab: 'overview' };
  }

  const loc = customLocation || window.location;
  let rawPath = loc.pathname || '/';

  // Support hash routes (e.g. #/properties, #/crm, #crm) if pathname is root
  if ((!rawPath || rawPath === '/') && loc.hash) {
    if (loc.hash.startsWith('#/')) {
      rawPath = loc.hash.replace(/^#/, '');
    } else if (loc.hash.startsWith('#')) {
      rawPath = '/' + loc.hash.replace(/^#/, '');
    }
  }

  const cleanPath = rawPath.toLowerCase().replace(/\/$/, '') || '/';
  const search = loc.search || (loc.hash && loc.hash.includes('?') ? '?' + loc.hash.split('?')[1] : '');
  const urlParams = new URLSearchParams(search);
  const modeParam = urlParams.get('mode');
  const pageParam = urlParams.get('page');
  const viewParam = urlParams.get('view');

  // Clean up any legacy localStorage page persistence so stale pages never linger across closes
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem('easeland_active_page');
    }
  } catch (e) {}

  if (cleanPath === '/admin' || modeParam === 'admin' || pageParam === 'admin') {
    return { page: 'admin', propId: null, filters: null, tab: 'overview' };
  }

  const propertyMatch = rawPath.match(/\/(?:property|property-detail)\/([a-zA-Z0-9_.-]+)/i);
  if (propertyMatch && propertyMatch[1]) {
    return { page: 'property-detail', propId: propertyMatch[1], filters: null, tab: 'overview' };
  }

  const corridorFilters = resolveCorridorPathFilters(cleanPath);
  if (corridorFilters || cleanPath === '/properties' || cleanPath === '/map' || pageParam === 'properties' || pageParam === 'map') {
    const parsedFilters = urlParamsToSearchState(search);
    return {
      page: 'map',
      propId: null,
      filters: corridorFilters ? { ...parsedFilters, ...corridorFilters } : parsedFilters,
      tab: 'overview'
    };
  }

  // Support SEO geographic/category landing URLs on root (e.g. /?city=Guntur, /?category=open-plot-ventures, /?search=...)
  if (cleanPath === '/' && (
    urlParams.has('city') || urlParams.has('state') || urlParams.has('district') ||
    urlParams.has('locality') || urlParams.has('mandal') || urlParams.has('category') ||
    urlParams.has('purpose') || urlParams.has('type') || urlParams.has('q') ||
    urlParams.has('search') || urlParams.has('near')
  )) {
    const parsedFilters = urlParamsToSearchState(search);
    return { page: 'map', propId: null, filters: parsedFilters, tab: 'overview' };
  }

  if (cleanPath === '/crm' || modeParam === 'crm' || viewParam === 'crm' || pageParam === 'crm') {
    return { page: 'crm', propId: null, filters: null, tab: 'overview' };
  }

  if (cleanPath === '/buy') return { page: 'buy', propId: null, filters: null, tab: 'overview' };
  if (cleanPath === '/rent') return { page: 'rent', propId: null, filters: null, tab: 'overview' };
  if (cleanPath === '/sell') return { page: 'sell', propId: null, filters: null, tab: 'overview' };
  if (cleanPath === '/post-property') return { page: 'post-property', propId: null, filters: null, tab: 'overview' };

  if (cleanPath === '/dashboard/security' || cleanPath === '/security') {
    return { page: 'dashboard', propId: null, filters: null, tab: 'security' };
  }

  if (cleanPath === '/dashboard') {
    let tabParam = urlParams.get('tab');
    if (!tabParam && !customLocation && typeof window !== 'undefined') {
      try {
        const savedTab = sessionStorage.getItem('easeland_active_dashboard_tab');
        if (savedTab) tabParam = savedTab;
      } catch (e) {}
    }
    const tab = tabParam || 'overview';
    return { page: 'dashboard', propId: null, filters: null, tab };
  }

  if (cleanPath === '/wishlist') return { page: 'wishlist', propId: null, filters: null, tab: 'overview' };
  if (cleanPath === '/privacy-policy' || cleanPath === '/privacy') {
    return { page: 'privacy-policy', propId: null, filters: null, tab: 'overview' };
  }

  // Seamless tab reload persistence: If user refreshes on CRM, preserve page
  if (!customLocation && typeof window !== 'undefined' && cleanPath === '/') {
    try {
      const savedPage = sessionStorage.getItem('easeland_active_page');
      if (savedPage === 'crm') {
        return { page: 'crm', propId: null, filters: null, tab: 'overview' };
      }
    } catch (e) {}
  }

  return { page: 'home', propId: null, filters: null, tab: 'overview' };
}
