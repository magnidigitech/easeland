import React, { useState, useEffect, useCallback, useMemo } from 'react';
import Navbar from '../components/Navbar';
import PropertyCard from '../components/PropertyCard';
import UniversalMapEngine from '../components/UniversalMapEngine';
import DynamicFilterPanel from '../components/DynamicFilterPanel';
import HeroSearch from '../components/HeroSearch';
import { mockApi, deduplicateProperties, isFakeProperty } from '../services/mockApi';
import { useAuth } from '../context/AuthContext';
import { searchPublicProperties } from '../firebase/searchService.js';
import { searchStateToUrlParams, urlParamsToSearchState, createDefaultFilterState } from '../firebase/searchUrl.js';
import { getUserWishlist, addWishlistProperty, removeWishlistProperty } from '../firebase/wishlistService.js';
import { searchLocationQuery, extractCoordinates, resolvePlaceCoordinates, calculateDistanceKm } from '../services/locationProvider.js';
import { convertAreaToSqFt } from '../firebase/propertyService.js';
import { getCategoryBadgeLabel } from '../utils/categoryUtils.js';
import {
  Search, Filter, SlidersHorizontal, ArrowUpDown, ChevronLeft, ChevronRight,
  MapPin, Map as MapIcon, List, RotateCcw, AlertCircle, Sparkles, Building, Loader2
} from 'lucide-react';

import { matchesSearchFilters, isPropertyPubliclyVisible, isPropertyDeleted, sortProperties } from '../utils/filterMatchingUtils.js';
import { resolveCleanPropertiesCanonicalPath, resolveCorridorPathFilters } from '../utils/seoRouteHtml.js';
import { isPwaInstalled, subscribeToPwaStateChange } from '../utils/pwaManager.js';
export { matchesSearchFilters, isPropertyPubliclyVisible, isPropertyDeleted };

const SORT_OPTION_LABELS = {
  newest: 'Newest First',
  price_asc: 'Price: Low to High',
  price_desc: 'Price: High to Low',
  area_asc: 'Area: Small to Large',
  area_desc: 'Area: Large to Small'
};

export default function PropertiesSearchPage({
  initialFilters = null,
  onNavigateToProperty = () => { },
  onOpenAuthModal = () => { },
  onPropertyPreviewChange = null
}) {
  const { user: authUser } = useAuth();
  const uid = authUser?.uid || null;
  const [isPropertyPreviewOpen, setIsPropertyPreviewOpen] = useState(false);

  const handlePropertyPreviewChange = useCallback((isOpen) => {
    const nextOpen = Boolean(isOpen);
    setIsPropertyPreviewOpen(nextOpen);
    if (typeof onPropertyPreviewChange === 'function') {
      onPropertyPreviewChange(nextOpen);
    }
  }, [onPropertyPreviewChange]);

  useEffect(() => {
    return () => {
      if (typeof onPropertyPreviewChange === 'function') {
        onPropertyPreviewChange(false);
      }
    };
  }, [onPropertyPreviewChange]);

  // 1. Initialize search state from URL query parameters or initialFilters
  const [searchState, setSearchState] = useState(() => {
    const fromUrl = urlParamsToSearchState(window.location.search);
    if (initialFilters && (
      (initialFilters.purpose && initialFilters.purpose !== 'ALL' && initialFilters.purpose !== 'ANY') ||
      (initialFilters.propertyType && initialFilters.propertyType !== 'ALL' && initialFilters.propertyType !== 'ANY') ||
      (initialFilters.category && initialFilters.category !== 'All') ||
      initialFilters.query ||
      initialFilters.cleared === false
    )) {
      return createDefaultFilterState({ ...fromUrl, ...initialFilters });
    }
    return createDefaultFilterState(fromUrl);
  });

  // 2. Query Results & Pagination State
  const [properties, setProperties] = useState([]);
  const [isLoading, setIsLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState(null);
  const [hasMore, setHasMore] = useState(false);
  const [lastDocStack, setLastDocStack] = useState([]);
  const [currentLastDoc, setCurrentLastDoc] = useState(null);
  const [currentPage, setCurrentPage] = useState(1);
  const [disclosureMsg, setDisclosureMsg] = useState(null);
  const [candidateLimitReached, setCandidateLimitReached] = useState(false);
  const [sortCheck, setSortCheck] = useState({ compatible: true });
  const [candidateProperties, setCandidateProperties] = useState([]);
  const [priceBounds, setPriceBounds] = useState(null);

  // 3. Wishlist State
  const [wishlistSet, setWishlistSet] = useState(new Set());
  const [wishlistNotice, setWishlistNotice] = useState(null);

  // 4. UI View Mode (Responsive Split vs Mobile Toggle)
  const [viewMode, setViewMode] = useState('list'); // 'split', 'list', 'map'
  const [filterPanelOpen, setFilterPanelOpen] = useState(false);
  const [focusedProperty, setFocusedProperty] = useState(null);
  const [isSidePanelOpen, setIsSidePanelOpen] = useState(true);
  const [isPwaRunning, setIsPwaRunning] = useState(() => isPwaInstalled());

  useEffect(() => subscribeToPwaStateChange(setIsPwaRunning), []);

  // Keep searchState synchronized whenever initialFilters updates
  useEffect(() => {
    if (initialFilters) {
      setSearchState(createDefaultFilterState(initialFilters));
      if (initialFilters.focusedProperty) {
        setFocusedProperty(initialFilters.focusedProperty);
      }
      if (initialFilters.viewMode === 'map') {
        setIsSidePanelOpen(false);
        if (typeof window !== 'undefined' && window.history.state?.easelandSubView !== 'map') {
          window.history.pushState(
            { ...(window.history.state || {}), easelandSubView: 'map' },
            '',
            window.location.pathname + window.location.search
          );
        }
      }
    }
  }, [initialFilters]);

  // Synchronize focusedProperty if focusedPropertyId or focusedProperty changes
  useEffect(() => {
    if (initialFilters?.focusedProperty) {
      setFocusedProperty(initialFilters.focusedProperty);
    } else if (initialFilters?.focusedPropertyId && properties.length > 0) {
      const match = properties.find(p => (p.propertyId || p.id) === initialFilters.focusedPropertyId);
      if (match) {
        setFocusedProperty(match);
      }
    }
  }, [initialFilters?.focusedProperty, initialFilters?.focusedPropertyId, properties]);

  // Synchronize viewMode whenever isSidePanelOpen changes
  useEffect(() => {
    setViewMode(isSidePanelOpen ? 'list' : 'map');
  }, [isSidePanelOpen]);

  // Load User Wishlist for Authenticated Customer
  useEffect(() => {
    let isMounted = true;
    if (uid) {
      getUserWishlist(uid).then(res => {
        if (isMounted && res.success && Array.isArray(res.propertyIds)) {
          setWishlistSet(new Set(res.propertyIds));
        }
      });
    } else {
      setWishlistSet(new Set());
    }
    return () => { isMounted = false; };
  }, [uid]);

  // Execute Search Query: Query PostgreSQL Database API (/api/properties) + LocalStorage
  const executeSearch = useCallback(async (stateToUse, cursorDoc = null) => {
    setIsLoading(true);
    setErrorMsg(null);

    try {
      // 1. Primary DB Source: Fetch from PostgreSQL database endpoint (/api/properties?publicOnly=true)
      let pgProperties = [];
      try {
        const res = await fetch('/api/properties?publicOnly=true');
        if (res.ok) {
          const json = await res.json();
          if (json.success && Array.isArray(json.properties)) {
            pgProperties = json.properties;
          }
        } else {
          const fallbackRes = await fetch('/api/properties');
          if (fallbackRes.ok) {
            const fallbackJson = await fallbackRes.json();
            if (fallbackJson.success && Array.isArray(fallbackJson.properties)) {
              pgProperties = fallbackJson.properties.filter(p => isPropertyPubliclyVisible(p));
            }
          }
        }
      } catch (pgErr) {
        try {
          const fallbackRes = await fetch('/api/properties');
          if (fallbackRes.ok) {
            const fallbackJson = await fallbackRes.json();
            if (fallbackJson.success && Array.isArray(fallbackJson.properties)) {
              pgProperties = fallbackJson.properties.filter(p => isPropertyPubliclyVisible(p));
            }
          }
        } catch (fbErr) {}
      }

      // 2. Secondary Source: Fetch from searchService & mockApi / LocalStorage
      let fsProperties = [];
      try {
        const result = await searchPublicProperties({
          searchState: stateToUse,
          pageSize: PAGE_SIZE,
          lastDoc: cursorDoc
        });
        if (result.success && Array.isArray(result.properties)) {
          fsProperties = result.properties;
        }
      } catch (fsErr) {}

      const localData = mockApi.getPublicProperties(stateToUse) || [];

      // 3. Merge PostgreSQL + Firestore + LocalStorage properties and apply matchesSearchFilters
      const allCandidateProps = [...pgProperties, ...fsProperties, ...localData].filter(p => !isPropertyDeleted(p) && !isFakeProperty(p) && isPropertyPubliclyVisible(p));
      setCandidateProperties(allCandidateProps);

      // Dynamically compute MIN and MAX price bounds from all candidate properties matching non-price filters
      const nonPriceFilters = { ...stateToUse, minPrice: '', maxPrice: '' };
      const nonPriceCandidates = allCandidateProps.filter(p => {
        return isPropertyPubliclyVisible(p) && matchesSearchFilters(p, nonPriceFilters);
      });

      const validPrices = nonPriceCandidates
        .map(p => Number(p.price) || Number(p.pricing?.totalPrice) || 0)
        .filter(p => p > 0);

      if (validPrices.length > 0) {
        setPriceBounds({
          min: Math.min(...validPrices),
          max: Math.max(...validPrices)
        });
      } else {
        setPriceBounds(null);
      }

      const liveProperties = allCandidateProps.filter(p => {
        return isPropertyPubliclyVisible(p) && matchesSearchFilters(p, stateToUse);
      });

      const combined = sortProperties(deduplicateProperties(liveProperties), stateToUse);

      setProperties(combined);
      setHasMore(false);
    } catch (err) {
      const fallbackData = mockApi.getPublicProperties(stateToUse);
      setProperties(fallbackData || []);
    } finally {
      setIsLoading(false);
    }
  }, []);

  // Synchronize URL query parameters when searchState changes
  useEffect(() => {
    const queryStringUrl = searchStateToUrlParams(searchState);
    const hasOnlyCorridorFilters =
      (!searchState.query || !searchState.query.trim()) &&
      (!searchState.purpose || searchState.purpose === 'ALL') &&
      (!searchState.district) &&
      (!searchState.mandal) &&
      (!searchState.locality) &&
      (searchState.minPrice === '' || searchState.minPrice == null) &&
      (searchState.maxPrice === '' || searchState.maxPrice == null) &&
      (searchState.minArea === '' || searchState.minArea == null) &&
      (searchState.maxArea === '' || searchState.maxArea == null) &&
      (!searchState.bedrooms || searchState.bedrooms === 'ANY') &&
      (!searchState.bathrooms || searchState.bathrooms === 'ANY') &&
      (!searchState.facing || searchState.facing === 'ALL') &&
      (!searchState.furnishing || searchState.furnishing === 'ALL') &&
      (!Array.isArray(searchState.amenities) || searchState.amenities.length === 0) &&
      (searchState.radiusKm == null || searchState.radiusKm === '') &&
      (!searchState.referencePlace) &&
      (!searchState.sortBy || searchState.sortBy === 'newest');
    const cleanCorridorPath = hasOnlyCorridorFilters
      ? resolveCleanPropertiesCanonicalPath({
          city: searchState.city,
          state: searchState.state,
          category: searchState.category
        })
      : '/properties';
    const targetPathWithQuery = cleanCorridorPath !== '/properties' ? cleanCorridorPath : queryStringUrl;
    const currentPathWithQuery = window.location.pathname + window.location.search;

    if (targetPathWithQuery !== currentPathWithQuery) {
      window.history.pushState(null, '', targetPathWithQuery);
    }

    // Reset pagination to Page 1 when search filters change
    setLastDocStack([]);
    setCurrentPage(1);
    executeSearch(searchState, null);
  }, [searchState, executeSearch]);

  // Listen for browser Back/Forward navigation (PopState) and Admin Property Approvals
  useEffect(() => {
    const handlePopState = () => {
      const parsedState = urlParamsToSearchState(window.location.search);
      const corridorFilters = resolveCorridorPathFilters(window.location.pathname);
      setSearchState(corridorFilters ? { ...parsedState, ...corridorFilters } : parsedState);
      const subView = window.history.state?.easelandSubView;
      if (subView === 'map') {
        setIsSidePanelOpen(false);
        setViewMode('map');
      } else if (subView !== 'preview') {
        setIsSidePanelOpen(true);
        setViewMode('list');
      }
    };

    const handlePropertyApproved = () => {
      executeSearch(searchState, null);
    };

    window.addEventListener('popstate', handlePopState);
    window.addEventListener('easeland-property-approved', handlePropertyApproved);
    window.addEventListener('easeland-property-status-updated', handlePropertyApproved);
    window.addEventListener('easeland-property-deleted', handlePropertyApproved);
    window.addEventListener('storage', handlePropertyApproved);

    return () => {
      window.removeEventListener('popstate', handlePopState);
      window.removeEventListener('easeland-property-approved', handlePropertyApproved);
      window.removeEventListener('easeland-property-status-updated', handlePropertyApproved);
      window.removeEventListener('easeland-property-deleted', handlePropertyApproved);
      window.removeEventListener('storage', handlePropertyApproved);
    };
  }, [searchState, executeSearch]);

  // Pagination Next Page
  const handleNextPage = () => {
    if (!hasMore || !currentLastDoc) return;
    setLastDocStack(prev => [...prev, currentLastDoc]);
    setCurrentPage(prev => prev + 1);
    executeSearch(searchState, currentLastDoc);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  // Pagination Previous Page
  const handlePrevPage = () => {
    if (currentPage <= 1) return;
    const newStack = [...lastDocStack];
    newStack.pop();
    const prevDoc = newStack.length > 0 ? newStack[newStack.length - 1] : null;

    setLastDocStack(newStack);
    setCurrentPage(prev => Math.max(1, prev - 1));
    executeSearch(searchState, prevDoc);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  // Handle Sort Change (all 5 sort modes work in-memory across merged PostgreSQL/Firestore/Local listings)
  const handleSortChange = (newSort) => {
    setSearchState(prev => ({
      ...prev,
      sortBy: newSort || 'newest'
    }));
  };

  // Handle Wishlist Toggle
  const handleWishlistToggle = async (propId, e) => {
    if (e) e.stopPropagation();

    if (!uid) {
      setWishlistNotice('Please sign in to save properties to your wishlist.');
      onOpenAuthModal();
      setTimeout(() => setWishlistNotice(null), 4000);
      return;
    }

    const isSaved = wishlistSet.has(propId);
    const newSet = new Set(wishlistSet);

    if (isSaved) {
      newSet.delete(propId);
      setWishlistSet(newSet);
      await removeWishlistProperty(uid, propId);
    } else {
      newSet.add(propId);
      setWishlistSet(newSet);
      await addWishlistProperty(uid, propId);
    }
  };

  // Handle Quick Search Submission from Header
  const handleQuickSearch = (newSearchState) => {
    setSearchState(prev => {
      const updated = {
        ...prev,
        ...newSearchState
      };
      // If a specific search location, query, or search coordinates are provided, clear stale GPS user pin
      if (newSearchState.searchLat || newSearchState.referenceLat || (newSearchState.query && newSearchState.query.trim().toLowerCase() !== 'near me')) {
        if (!newSearchState.userLat) {
          updated.userLat = null;
          updated.userLng = null;
          updated.locationAdjusted = false;
        }
      }
      return updated;
    });
  };

  // Active Filter Counter
  const activeFilterCount = useMemo(() => {
    let count = 0;
    if (searchState.purpose && searchState.purpose !== 'ALL' && searchState.purpose !== 'ANY') count++;
    if ((searchState.category && searchState.category !== 'All') || (searchState.propertyType && searchState.propertyType !== 'ALL' && searchState.propertyType !== 'ANY')) count++;
    if (searchState.state) count++;
    if (searchState.district) count++;
    if (searchState.city) count++;
    if (searchState.locality) count++;
    if (searchState.minPrice) count++;
    if (searchState.maxPrice) count++;
    if (searchState.minAreaSqFt || searchState.minArea) count++;
    if (searchState.maxAreaSqFt || searchState.maxArea) count++;
    if (searchState.bedrooms && searchState.bedrooms !== 'ANY' && searchState.bedrooms !== 'ALL') count++;
    if (searchState.facing && searchState.facing !== 'ALL' && searchState.facing !== 'ANY') count++;
    if (searchState.furnishing && searchState.furnishing !== 'ALL' && searchState.furnishing !== 'ANY') count++;
    const hasValidRadius = searchState.radiusKm != null && searchState.radiusKm !== '' && searchState.radiusKm !== 'any' && !isNaN(Number(searchState.radiusKm)) && Number(searchState.radiusKm) > 0;
    if (hasValidRadius || searchState.referencePlace) count++;
    if (searchState.amenities && searchState.amenities.length > 0) count += searchState.amenities.length;
    return count;
  }, [searchState]);

  return (
    <div className="w-full flex-1 min-h-0 flex flex-col overflow-hidden max-w-full font-sans text-brand-charcoal bg-brand-offwhite">

      {/* SEARCH HEADER & NAVIGATION BAR (hidden while full-screen property preview popup is open) */}
      {!isPropertyPreviewOpen && (
      <div className="bg-brand-charcoal text-white border-b border-gray-800 shrink-0 shadow-md z-40 w-full max-w-full">
        <div className="w-full flex flex-col md:flex-row items-center justify-between">

          {/* Alignment spacer matching the Side Panel width (380px on md, 400px on lg) */}
          <div className={'hidden md:block shrink-0 transition-all duration-300 ease-in-out border-r border-gray-800/80 ' + (
            isSidePanelOpen ? 'md:w-[380px] lg:w-[400px] h-14' : 'w-0 border-r-0'
          )} />

          {/* Right Section: Aligned with the Map Canvas (starts at right edge of side panel) */}
          <div className="flex-1 flex flex-col md:flex-row items-center justify-between gap-2.5 sm:gap-3 px-2.5 sm:px-4 py-2 sm:py-2.5 min-w-0 w-full max-w-full">

            {/* Quick Search Controls — hidden in PWA since Navbar exposes the dedicated Search icon */}
            {!isPwaRunning && (
              <div className="w-full md:w-auto flex items-center gap-2 flex-1 max-w-3xl min-w-0">
                <HeroSearch
                  initialState={searchState}
                  onSearch={handleQuickSearch}
                  isCompact={true}
                />
              </div>
            )}

            {/* Filter & View Mode Controls (Equal width & height on mobile, matching font size) */}
            <div className="grid grid-cols-3 gap-1.5 sm:gap-2 w-full md:flex md:items-center md:w-auto md:justify-end shrink-0">
              <button
                onClick={() => setFilterPanelOpen(prev => !prev)}
                className={'h-9 sm:h-10 w-full md:w-auto flex items-center justify-center gap-1.5 px-2 sm:px-3.5 rounded-xl text-[11px] sm:text-xs font-bold leading-none border transition-all whitespace-nowrap ' + (
                  filterPanelOpen
                    ? 'bg-brand-yellow text-brand-charcoal border-brand-yellow shadow-md ring-2 ring-brand-yellow/30'
                    : 'bg-gray-800 hover:bg-gray-700 text-white border-gray-700'
                )}
                title={filterPanelOpen ? 'Close filters' : 'Open filters'}
              >
                <SlidersHorizontal className={'w-3.5 h-3.5 sm:w-4 sm:h-4 shrink-0 ' + (filterPanelOpen ? 'text-brand-charcoal' : 'text-brand-yellow')} />
                <span>Filters</span>
                {activeFilterCount > 0 && (
                  <span className="w-4 h-4 bg-white text-slate-900 rounded-full text-[10px] font-black flex items-center justify-center shadow-sm shrink-0">
                    {activeFilterCount}
                  </span>
                )}
              </button>

              {/* Sort Dropdown (Renders visible label at exact Filters font size while keeping transparent select for native mobile picker without iOS 16px zoom) */}
              <div className="relative h-9 sm:h-10 w-full md:w-auto md:min-w-[165px] flex items-center justify-center bg-slate-900 text-white rounded-xl border border-slate-700 hover:bg-slate-800 focus-within:border-amber-400 transition-all px-1.5 sm:px-3 min-w-0">
                <div className="flex items-center justify-center gap-1 sm:gap-1.5 min-w-0 w-full pointer-events-none">
                  <span className="text-[11px] sm:text-xs font-bold leading-none truncate">
                    {SORT_OPTION_LABELS[searchState.sortBy || 'newest'] || 'Newest First'}
                  </span>
                  <ArrowUpDown className="w-3 h-3 sm:w-3.5 sm:h-3.5 text-gray-400 shrink-0" />
                </div>
                <select
                  aria-label="Sort properties"
                  value={searchState.sortBy || 'newest'}
                  onChange={(e) => handleSortChange(e.target.value)}
                  className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                >
                  <option value="newest" className="bg-slate-900 text-white font-bold">Newest First</option>
                  <option value="price_asc" className="bg-slate-900 text-white font-bold">Price: Low to High</option>
                  <option value="price_desc" className="bg-slate-900 text-white font-bold">Price: High to Low</option>
                  <option value="area_asc" className="bg-slate-900 text-white font-bold">Area: Small to Large</option>
                  <option value="area_desc" className="bg-slate-900 text-white font-bold">Area: Large to Small</option>
                </select>
              </div>

              {/* Mobile View Switcher (List vs Map, Equal Size with Filters & Sort) */}
              <div className="grid grid-cols-2 md:hidden h-9 sm:h-10 w-full items-stretch bg-gray-800 p-0.5 rounded-xl border border-gray-700">
                <button
                  onClick={() => {
                    if (typeof window !== 'undefined' && window.history.state?.easelandSubView === 'map') {
                      window.history.back();
                      return;
                    }
                    setViewMode('list');
                    setIsSidePanelOpen(true);
                  }}
                  className={'h-full w-full rounded-[10px] text-[11px] sm:text-xs font-bold flex items-center justify-center transition-colors ' + (
                    isSidePanelOpen ? 'bg-brand-yellow text-brand-charcoal shadow-sm' : 'text-gray-400 hover:text-white'
                  )}
                  title="View Property List"
                  aria-label="View Property List"
                >
                  <List className="w-4 h-4" />
                </button>
                <button
                  onClick={() => {
                    if (typeof window !== 'undefined' && window.history.state?.easelandSubView !== 'map') {
                      window.history.pushState(
                        { ...(window.history.state || {}), easelandSubView: 'map' },
                        '',
                        window.location.pathname + window.location.search
                      );
                    }
                    setViewMode('map');
                    setIsSidePanelOpen(false);
                  }}
                  className={'h-full w-full rounded-[10px] text-[11px] sm:text-xs font-bold flex items-center justify-center transition-colors ' + (
                    !isSidePanelOpen ? 'bg-brand-yellow text-brand-charcoal shadow-sm' : 'text-gray-400 hover:text-white'
                  )}
                  title="View Map"
                  aria-label="View Map"
                >
                  <MapIcon className="w-4 h-4" />
                </button>
              </div>
            </div>

          </div>

        </div>
      </div>
      )}

      {/* NOTIFICATION TOAST BANNER */}
      {wishlistNotice && (
        <div className="bg-amber-500 text-brand-charcoal px-4 py-2 text-xs font-bold text-center flex items-center justify-center gap-2 shadow-md shrink-0">
          <AlertCircle className="w-4 h-4" />
          <span>{wishlistNotice}</span>
        </div>
      )}

      {/* PROXIMITY DISCLOSURE MESSAGE BANNER */}
      {disclosureMsg && (
        <div className="bg-blue-50 text-blue-900 border-b border-blue-100 px-4 py-1.5 text-xs font-semibold text-center shrink-0">
          {disclosureMsg}
        </div>
      )}

      {/* MAIN CONTENT AREA: MAP IS THE MAIN VIEWPORT (100% SCREEN), PROPERTY LIST IN SIDEBAR */}
      <div className="w-full flex-1 min-h-0 relative overflow-hidden">
        <UniversalMapEngine
          hideSidePanel={false}
          isSidePanelOpen={isSidePanelOpen}
          setIsSidePanelOpen={setIsSidePanelOpen}
          properties={properties}
          filters={searchState}
          setFilters={setSearchState}
          onApplyFilters={() => executeSearch(searchState, null)}
          onSelectProperty={(p) => {
            const targetId = typeof p === 'string' ? p : (p?.propertyId || p?.id || p?.referenceId);
            onNavigateToProperty(targetId);
          }}
          onWishlistToggle={handleWishlistToggle}
          isWishlisted={(pId) => wishlistSet.has(pId)}
          focusedProperty={focusedProperty}
          onPropertyPreviewChange={handlePropertyPreviewChange}
        />

        {/* FILTER SLIDE-OVER PANEL (Contained within map viewport, strictly below Navbar & Search bar) */}
        <DynamicFilterPanel
          isOpen={filterPanelOpen}
          onClose={() => setFilterPanelOpen(false)}
          filters={searchState}
          setFilters={setSearchState}
          onApplyFilters={() => executeSearch(searchState, null)}
          totalCount={properties.length}
          sortCompatibility={sortCheck}
          priceBounds={priceBounds}
          candidateProperties={candidateProperties}
          properties={properties}
        />
      </div>

    </div>
  );
}
