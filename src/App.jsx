import React, { useState, useEffect, useMemo, Suspense, lazy } from 'react';
import Navbar from './components/Navbar';
import HeroSearch from './components/HeroSearch';
import PropertyCategoryCards from './components/PropertyCategoryCards';
import AuthModal from './components/AuthModal';
import MandatoryProfileModal from './components/MandatoryProfileModal';
import ProfileSettingsModal from './components/ProfileSettingsModal';
import TwoFactorModal from './components/TwoFactorModal';
import AuthActionModal from './components/AuthActionModal';
import VisitorLeadModal from './components/VisitorLeadModal';
import PwaInstallBanner from './components/PwaInstallBanner';
import OfflineIndicator from './components/OfflineIndicator';
import PwaUpdatePrompt from './components/PwaUpdatePrompt';
import { matchesSearchFilters, isPropertyPubliclyVisible, isPropertyDeleted } from './utils/filterMatchingUtils.js';
import { resolveRouteSeoDescriptor, resolveCleanPropertiesCanonicalPath } from './utils/seoRouteHtml.js';

import BuyInfoPage from './pages/BuyInfoPage';
import RentInfoPage from './pages/RentInfoPage';
import SellInfoPage from './pages/SellInfoPage';
import PrivacyPolicyPage from './pages/PrivacyPolicyPage';

const PropertyDetailPage = lazy(() => import('./pages/PropertyDetailPage'));
const PostPropertyWizard = lazy(() => import('./pages/PostPropertyWizard'));
const AdminPortal = lazy(() => import('./pages/AdminPortal'));
const EaseLandCRM = lazy(() => import('./pages/EaseLandCRM'));
const UserDashboard = lazy(() => import('./components/UserDashboard'));
const PropertiesSearchPage = lazy(() => import('./pages/PropertiesSearchPage'));
import { mockApi, applySiteTheme, safeArray, deduplicateProperties, isFakeProperty } from './services/mockApi';
import { useAuth } from './context/AuthContext';
import { urlParamsToSearchState, searchStateToUrlParams, createDefaultFilterState } from './firebase/searchUrl.js';
import { getSiteConfigAdmin, subscribeToSitePromotions } from './firebase/siteManagementService.js';
import { searchPublicProperties } from './firebase/searchService.js';
import { getUserWishlistProperties, removeWishlistProperty } from './firebase/wishlistService.js';
import { getFirstUploadedImage, getCategoryFallbackImage } from './utils/categoryUtils.js';
import { trackPageView } from './utils/metaPixel.js';
import { parseRouteFromUrl } from './utils/routeUtils.js';
import { isPropertyInDeletedLedger } from './utils/authoritativePropertySync.js';
import { formatEaselandFooterPhoneDisplay, getEaselandTelHref, getEaselandWhatsAppHref } from './utils/easelandContact.js';
import { buildGeneralContactWhatsAppUrl, formatInquiryTimestamp } from './utils/generalContactMessage.js';
import { ShieldCheck, Search, Building2, MapPin, Heart, ChevronRight, Send, CheckCircle2, ChevronDown, ChevronUp, AlertTriangle, X, Settings, User, Sparkles, PlusCircle, Facebook, Instagram, MessageCircle, Copy, Check, Phone, Mail } from 'lucide-react';
import { DEFAULT_SHOWCASE_PROPERTIES } from './services/showcaseProperties.js';
import AnimatedPromotionBanner from './components/AnimatedPromotionBanner.jsx';
import RegionalHubsSection from './components/RegionalHubsSection.jsx';

export const getInitialPageState = parseRouteFromUrl;

export default function App() {
  const { user: authUser, profile: authProfile, loading: authLoading, logoutUser, pending2FASession, complete2FASession, cancel2FASession, isProfileIncomplete } = useAuth();
  const [initialPageState] = useState(getInitialPageState);
  const [activePage, setActivePage] = useState(initialPageState.page);
  const [isMapPropertyPopupOpen, setIsMapPropertyPopupOpen] = useState(false);

  const isAdminSession = Boolean(
    authUser?.email === 'admin@easeland.in' ||
    authUser?.email?.includes('admin') ||
    authProfile?.role === 'ADMIN' ||
    authProfile?.adminRole ||
    (typeof window !== 'undefined' && localStorage.getItem('easeland_admin_authenticated') === 'true')
  );

  const sanitizePhone = (ph) => {
    if (!ph) return '';
    const str = String(ph).trim();
    const lower = str.toLowerCase();
    if (
      lower === 'n/a' ||
      lower === 'null' ||
      lower === 'undefined' ||
      str === '+91 N/A'
    ) return '';
    return str;
  };

  const [profileRefreshTick, setProfileRefreshTick] = useState(0);

  useEffect(() => {
    const handleProfileUpdate = () => {
      setProfileRefreshTick(t => t + 1);
      setIsProfileWarningOpen(false);
    };
    window.addEventListener('easeland-user-profile-updated', handleProfileUpdate);
    window.addEventListener('easeland-admin-updated', handleProfileUpdate);
    window.addEventListener('storage', handleProfileUpdate);
    return () => {
      window.removeEventListener('easeland-user-profile-updated', handleProfileUpdate);
      window.removeEventListener('easeland-admin-updated', handleProfileUpdate);
      window.removeEventListener('storage', handleProfileUpdate);
    };
  }, []);

  const currentUser = useMemo(() => {
    if (!authUser) return null;
    let localStored = {};
    if (typeof window !== 'undefined' && authUser?.uid) {
      try {
        const storedStr = localStorage.getItem('easeland_user_profile_' + authUser.uid) || localStorage.getItem('easeland_session_user');
        if (storedStr) localStored = JSON.parse(storedStr);
      } catch (e) {}
    }
    const adminPhone = typeof window !== 'undefined' ? (localStorage.getItem('easeland_admin_phone') || '') : '';
    const adminCity = typeof window !== 'undefined' ? (localStorage.getItem('easeland_admin_city') || 'Guntur, Andhra Pradesh') : 'Guntur, Andhra Pradesh';

    const activeName = authProfile?.displayName || authProfile?.name || authUser.displayName || authUser.name || localStored.displayName || localStored.name || (isAdminSession ? 'EaseLand Admin' : 'EaseLand User');
    const activeEmail = authProfile?.email || authUser.email || localStored.email || '';
    const activePhone = sanitizePhone(
      authProfile?.phone || authProfile?.phoneNumber ||
      authUser?.phoneNumber || authUser?.phone ||
      localStored.phone || localStored.phoneNumber ||
      (isAdminSession ? adminPhone : '')
    );
    const activeCity = String(
      authProfile?.city || authProfile?.location ||
      authUser?.city || authUser?.location ||
      localStored.city || localStored.location ||
      (isAdminSession ? adminCity : '') || ''
    ).trim();

    return {
      uid: authUser.uid,
      id: authUser.uid,
      name: activeName,
      displayName: activeName,
      email: activeEmail,
      phone: activePhone,
      phoneNumber: activePhone,
      city: activeCity,
      location: activeCity,
      role: isAdminSession ? 'ADMIN' : (authProfile?.role || 'USER'),
      adminRole: isAdminSession,
      capabilities: isAdminSession ? ['ADMIN', 'CUSTOMER', 'OWNER'] : (authProfile?.capabilities || ['CUSTOMER', 'OWNER']),
      ownerVerificationState: isAdminSession ? 'VERIFIED' : (authProfile?.ownerVerificationState || 'NOT_VERIFIED')
    };
  }, [
    authUser?.uid,
    authUser?.email,
    authUser?.displayName,
    authUser?.phoneNumber,
    authUser?.phone,
    authUser?.city,
    authUser?.location,
    authProfile?.displayName,
    authProfile?.name,
    authProfile?.email,
    authProfile?.phone,
    authProfile?.phoneNumber,
    authProfile?.city,
    authProfile?.location,
    authProfile?.role,
    authProfile?.ownerVerificationState,
    isAdminSession,
    profileRefreshTick
  ]);

  // Auth & Profile Modal State
  const [isAuthModalOpen, setIsAuthModalOpen] = useState(false);
  const [authActionState, setAuthActionState] = useState(null);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      const params = new URLSearchParams(window.location.search);
      const authAction = params.get('authAction');
      const token = params.get('token') || '';
      const email = params.get('email') || '';
      if ((authAction === 'resetPassword' || authAction === 'verifyEmail') && token && email) {
        setAuthActionState({ mode: authAction, token, email });
        params.delete('authAction');
        params.delete('token');
        params.delete('email');
        const remaining = params.toString();
        const nextUrl = `${window.location.pathname}${remaining ? `?${remaining}` : ''}${window.location.hash || ''}`;
        window.history.replaceState({}, document.title, nextUrl);
      }
    } catch {}
  }, []);
  const [isProfileModalOpen, setIsProfileModalOpen] = useState(false);
  const [profileModalInitialTab, setProfileModalInitialTab] = useState('profile');
  const [pendingSecuritySettingsOpen, setPendingSecuritySettingsOpen] = useState(
    () => Boolean(initialPageState.page === 'dashboard' && initialPageState.tab === 'security')
  );
  const openProfileSettings = (tab = 'profile') => {
    setProfileModalInitialTab(tab === 'security' ? 'security' : 'profile');
    setIsProfileModalOpen(true);
  };
  const [authIntent, setAuthIntent] = useState(null);
  const [dashboardTab, setDashboardTab] = useState(() => {
    if (initialPageState.page === 'dashboard' && initialPageState.tab) {
      return initialPageState.tab;
    }
    if (typeof window !== 'undefined') {
      try {
        const saved = sessionStorage.getItem('easeland_active_dashboard_tab');
        if (saved) return saved;
      } catch (e) {}
    }
    return 'overview';
  });
  const [dashboardTabKey, setDashboardTabKey] = useState(Date.now());

  // Search & Filter State
  const [filters, setFilters] = useState(() => {
    if (initialPageState.filters) {
      return createDefaultFilterState(initialPageState.filters);
    }
    return {
      query: '',
      purpose: '',
      propertyType: '',
      state: '',
      district: '',
      city: '',
      locality: '',
      minPrice: '',
      maxPrice: '',
      minArea: '',
      maxArea: '',
      bedrooms: '',
      facing: '',
      furnishing: '',
      amenities: [],
      sortBy: 'newest'
    };
  });

  const [properties, setProperties] = useState([]);
  const [selectedProperty, setSelectedProperty] = useState(null);
  const [activePropertyId, setActivePropertyId] = useState(initialPageState.propId);
  const [wishlistProperties, setWishlistProperties] = useState([]);
  const [wishlistCount, setWishlistCount] = useState(0);
  const [faqOpenIndex, setFaqOpenIndex] = useState(null);
  const [siteConfig, setSiteConfig] = useState(mockApi.getSiteConfig());

  // Real-time Wishlist Refresh Handler across Firestore & Local Storage
  const refreshWishlist = async () => {
    const uid = currentUser?.uid || currentUser?.id;
    try {
      const res = await getUserWishlistProperties(uid);
      if (res && res.success && Array.isArray(res.properties)) {
        const validWishlist = res.properties.filter(p => !isPropertyDeleted(p));
        setWishlistProperties(validWishlist);
        setWishlistCount(validWishlist.length);
      } else {
        setWishlistProperties([]);
        setWishlistCount(0);
      }
    } catch (err) {
      setWishlistProperties([]);
      setWishlistCount(0);
    }
  };

  useEffect(() => {
    refreshWishlist();

    const handleWishlistUpdated = () => refreshWishlist();
    window.addEventListener('easeland-wishlist-updated', handleWishlistUpdated);
    return () => {
      window.removeEventListener('easeland-wishlist-updated', handleWishlistUpdated);
    };
  }, [currentUser]);

  // General Contact Us Form State
  const [generalContact, setGeneralContact] = useState({ name: '', email: '', phone: '', subject: '', message: '' });
  const [generalContactSubmitted, setGeneralContactSubmitted] = useState(false);
  const [generalContactLoading, setGeneralContactLoading] = useState(false);
  const [generalContactError, setGeneralContactError] = useState('');
  const [generalContactReceipt, setGeneralContactReceipt] = useState(null);
  const [generalContactCopied, setGeneralContactCopied] = useState(false);

  // Fetch properties based on active filters (Authoritative PostgreSQL + Firestore, offline LocalStorage fallback only)
  const loadProperties = async () => {
    let pgProperties = [];
    let pgFetchSucceeded = false;
    let serverDeletedLedger = [];
    try {
      const res = await fetch('/api/properties?publicOnly=true');
      if (res.ok) {
        const json = await res.json();
        if (json.success && Array.isArray(json.properties)) {
          pgFetchSucceeded = true;
          pgProperties = json.properties;
          if (Array.isArray(json.adminDeletedLedger)) {
            serverDeletedLedger = json.adminDeletedLedger;
          }
        }
      } else {
        const fallbackRes = await fetch('/api/properties');
        if (fallbackRes.ok) {
          const fallbackJson = await fallbackRes.json();
          if (fallbackJson.success && Array.isArray(fallbackJson.properties)) {
            pgFetchSucceeded = true;
            pgProperties = fallbackJson.properties.filter(p => isPropertyPubliclyVisible(p));
            if (Array.isArray(fallbackJson.adminDeletedLedger)) {
              serverDeletedLedger = fallbackJson.adminDeletedLedger;
            }
          }
        }
      }
    } catch (pgErr) {
      try {
        const fallbackRes = await fetch('/api/properties');
        if (fallbackRes.ok) {
          const fallbackJson = await fallbackRes.json();
          if (fallbackJson.success && Array.isArray(fallbackJson.properties)) {
            pgFetchSucceeded = true;
            pgProperties = fallbackJson.properties.filter(p => isPropertyPubliclyVisible(p));
            if (Array.isArray(fallbackJson.adminDeletedLedger)) {
              serverDeletedLedger = fallbackJson.adminDeletedLedger;
            }
          }
        }
      } catch (fbErr) {}
    }

    let fsProperties = [];
    try {
      const result = await searchPublicProperties({
        searchState: filters,
        pageSize: 100
      });
      if (result.success && Array.isArray(result.properties)) {
        fsProperties = result.properties;
      }
    } catch (fsErr) {}

    const localData = pgFetchSucceeded ? [] : (mockApi.getPublicProperties(filters) || []);

    const candidateProps = [...pgProperties, ...fsProperties, ...localData].filter(
      p =>
        !isPropertyDeleted(p) &&
        !isPropertyInDeletedLedger(p, serverDeletedLedger, []) &&
        !isFakeProperty(p) &&
        isPropertyPubliclyVisible(p)
    );
    const hasActiveFilters = filters && Object.values(filters).some(v => v !== '' && v !== null && v !== undefined && v !== 'All' && v !== 'ALL');
    const filteredCandidates = hasActiveFilters ? candidateProps.filter(p => matchesSearchFilters(p, filters)) : candidateProps;

    const merged = deduplicateProperties(filteredCandidates);
    if (pgFetchSucceeded && !hasActiveFilters && typeof mockApi.replaceProperties === 'function') {
      mockApi.replaceProperties(merged);
    }
    setProperties(merged);
    refreshWishlist();
  };

  const [editingPropertyId, setEditingPropertyId] = useState(null);
  const [incompleteProfileFields, setIncompleteProfileFields] = useState([]);
  const [isProfileWarningOpen, setIsProfileWarningOpen] = useState(false);

  const checkProfileComplete = (u, p) => {
    const missing = [];
    const uid = u?.uid || p?.uid || authUser?.uid;
    let localStored = {};
    if (typeof window !== 'undefined' && uid) {
      try {
        const storedStr = localStorage.getItem('easeland_user_profile_' + uid) || localStorage.getItem('easeland_session_user');
        if (storedStr) localStored = JSON.parse(storedStr);
      } catch (e) {}
    }
    const adminPhone = typeof window !== 'undefined' ? (localStorage.getItem('easeland_admin_phone') || '') : '';
    const adminCity = typeof window !== 'undefined' ? (localStorage.getItem('easeland_admin_city') || (isAdminSession ? 'Guntur, Andhra Pradesh' : '')) : (isAdminSession ? 'Guntur, Andhra Pradesh' : '');

    const name = (u?.name || u?.displayName || p?.name || p?.displayName || localStored.displayName || localStored.name || (isAdminSession ? 'EaseLand Admin' : '')).trim();
    const email = (u?.email || p?.email || localStored.email || '').trim();
    const phone = sanitizePhone(
      u?.phone || u?.phoneNumber ||
      p?.phone || p?.phoneNumber ||
      localStored.phone || localStored.phoneNumber ||
      adminPhone
    );
    const city = String(
      u?.city || u?.location ||
      p?.city || p?.location ||
      localStored.city || localStored.location ||
      adminCity || ''
    ).trim();

    if (!name) missing.push('Full Name');
    if (!email) missing.push('Email Address');
    if (!phone) missing.push('Phone Number');
    if (!city) missing.push('City / Location');

    return missing;
  };

  const navigateToAccountSettings = (mode = 'dashboard') => {
    setIsProfileWarningOpen(false);

    if (mode === 'popup') {
      setIsProfileModalOpen(true);
      return;
    }

    setDashboardTab('account');
    setDashboardTabKey(Date.now());
    changeActivePage('dashboard', { tab: 'account' });

    if (typeof window !== 'undefined') {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }

    setTimeout(() => {
      const section = document.getElementById('account-profile-settings-section');
      if (section) {
        section.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
      const missingName = document.getElementById('account-profile-name');
      const missingEmail = document.getElementById('account-profile-email');
      const missingPhone = document.getElementById('account-profile-phone');
      const missingCity = document.getElementById('account-profile-city');

      if (missingName && !missingName.value) missingName.focus();
      else if (missingEmail && !missingEmail.value) missingEmail.focus();
      else if (missingPhone && !missingPhone.value) missingPhone.focus();
      else if (missingCity && !missingCity.value) missingCity.focus();
      else if (missingPhone) missingPhone.focus();
    }, 300);
  };

  const changeActivePage = (pageName, propIdOrFilters = null) => {
    let resolvedPage = pageName;
    let resolvedPropId = typeof propIdOrFilters === 'string' ? propIdOrFilters : null;

    if (authUser && isProfileIncomplete && (resolvedPage === 'dashboard' || (resolvedPage === 'post-property' && !editingPropertyId && !propIdOrFilters))) {
      return;
    }

    // Never allow navigating to post-property without complete profile details (except editing existing property)
    if (resolvedPage === 'post-property' && !editingPropertyId && !propIdOrFilters) {
      if (!currentUser && !authLoading) {
        setAuthIntent('post-property');
        setIsAuthModalOpen(true);
        return;
      }
      if (currentUser) {
        const missing = checkProfileComplete(currentUser, authProfile);
        if (missing.length > 0) {
          setIncompleteProfileFields(missing);
          navigateToAccountSettings('dashboard');
          setIsProfileWarningOpen(true);
          return;
        }
      }
    }

    if (typeof pageName === 'string') {
      if (pageName.startsWith('property/')) {
        resolvedPage = 'property-detail';
        resolvedPropId = pageName.replace('property/', '');
      } else if (pageName.startsWith('property-detail/')) {
        resolvedPage = 'property-detail';
        resolvedPropId = pageName.replace('property-detail/', '');
      }
    }

    let activeFilterState = { ...filters };
    if ((resolvedPage === 'map' || resolvedPage === 'properties') && propIdOrFilters && typeof propIdOrFilters === 'object') {
      activeFilterState = createDefaultFilterState(propIdOrFilters);
      setFilters(activeFilterState);
    }

    setActivePage(resolvedPage);
    setIsMapPropertyPopupOpen(false);
    if (resolvedPropId) {
      setActivePropertyId(resolvedPropId);
    }

    try {
      if (typeof sessionStorage !== 'undefined') {
        sessionStorage.setItem('easeland_active_page', resolvedPage);
      }
    } catch (e) {}

    try {
      let targetPath = '/';
      if (resolvedPage === 'property-detail' && resolvedPropId) {
        const currentBasePath = (window.location.pathname || '').toLowerCase();
        if (!currentBasePath.startsWith('/properties') && !currentBasePath.startsWith('/map')) {
          const fallbackPropsPath = searchStateToUrlParams(activeFilterState) || '/properties';
          window.history.pushState(null, '', fallbackPropsPath);
        }
        targetPath = `/property/${resolvedPropId}`;
      } else if (resolvedPage === 'map' || resolvedPage === 'properties') {
        const targetSearch = searchStateToUrlParams(activeFilterState);
        targetPath = targetSearch || '/properties';
      } else if (resolvedPage === 'admin') {
        targetPath = '/admin';
      } else if (resolvedPage === 'crm') {
        targetPath = '/crm';
      } else if (resolvedPage === 'buy') {
        targetPath = '/buy';
      } else if (resolvedPage === 'rent') {
        targetPath = '/rent';
      } else if (resolvedPage === 'sell') {
        targetPath = '/sell';
      } else if (resolvedPage === 'post-property') {
        targetPath = '/post-property';
      } else if (resolvedPage === 'dashboard') {
        const targetTab = (propIdOrFilters && typeof propIdOrFilters === 'object' && propIdOrFilters.tab) ? propIdOrFilters.tab : dashboardTab;
        targetPath = targetTab && targetTab !== 'overview' ? `/dashboard?tab=${targetTab}` : '/dashboard';
      } else if (resolvedPage === 'wishlist') {
        targetPath = '/wishlist';
      } else if (resolvedPage === 'privacy-policy' || resolvedPage === 'privacy') {
        targetPath = '/privacy-policy';
      } else {
        targetPath = '/';
      }

      if (window.location.pathname + window.location.search !== targetPath) {
        window.history.pushState(null, '', targetPath);
      }
    } catch (err) {}
  };

  // Route-level protection: Never allow staying on or accessing post-property without complete profile details
  useEffect(() => {
    if (activePage === 'post-property' && !editingPropertyId) {
      if (!currentUser && !authLoading) {
        setAuthIntent('post-property');
        setIsAuthModalOpen(true);
        setActivePage('home');
        return;
      }
      if (currentUser && !authLoading) {
        const missing = checkProfileComplete(currentUser, authProfile);
        if (missing.length > 0) {
          setIncompleteProfileFields(missing);
          navigateToAccountSettings('dashboard');
          setIsProfileWarningOpen(true);
          try {
            window.history.replaceState(null, '', '/dashboard?tab=account');
          } catch (e) {}
        } else {
          setIsProfileWarningOpen(false);
        }
      }
    }
  }, [activePage, currentUser, authProfile, authLoading, editingPropertyId]);

  const syncStateFromUrl = () => {
    const route = getInitialPageState();
    setIsMapPropertyPopupOpen(false);
    setActivePage(route.page);
    if (route.propId) {
      setActivePropertyId(route.propId);
    }
    if (route.page === 'map') {
      const parsedFilters = urlParamsToSearchState(window.location.search || '');
      setFilters(createDefaultFilterState(parsedFilters));
    }
    if (route.page === 'dashboard') {
      let tabToUse = route.tab;
      if (!tabToUse && typeof window !== 'undefined') {
        try {
          tabToUse = sessionStorage.getItem('easeland_active_dashboard_tab');
        } catch (e) {}
      }
      if (tabToUse === 'security') {
        setDashboardTab('account');
        setDashboardTabKey(Date.now());
        setPendingSecuritySettingsOpen(true);
      } else {
        setDashboardTab(tabToUse || 'overview');
        setDashboardTabKey(Date.now());
      }
    }
  };

  useEffect(() => {
    // 1. Synchronize state with current URL on mount / reload
    syncStateFromUrl();

    // 2. Disable browser scroll restoration & force scroll to top on mount
    if (typeof window !== 'undefined') {
      if ('scrollRestoration' in window.history) {
        window.history.scrollRestoration = 'manual';
      }
      window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
      document.documentElement.scrollTop = 0;
      document.body.scrollTop = 0;
    }

    // 3. Handle PopState Browser History Navigation
    const handlePopState = () => {
      syncStateFromUrl();
      if (typeof window !== 'undefined') {
        window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
        document.documentElement.scrollTop = 0;
        document.body.scrollTop = 0;
      }
    };
    window.addEventListener('popstate', handlePopState);

    // 4. Listen for session profile updates
    const handleProfileUpdated = () => {
      setProfileRefreshTick(t => t + 1);
      setIsProfileWarningOpen(false);
    };
    window.addEventListener('easeland-user-profile-updated', handleProfileUpdated);

    return () => {
      window.removeEventListener('popstate', handlePopState);
      window.removeEventListener('easeland-user-profile-updated', handleProfileUpdated);
    };
  }, []);

  useEffect(() => {
    if (!pendingSecuritySettingsOpen || authLoading) return;
    if (!currentUser) {
      setPendingSecuritySettingsOpen(false);
      setAuthIntent('security');
      setIsAuthModalOpen(true);
      return;
    }
    if (isProfileIncomplete) return;
    setPendingSecuritySettingsOpen(false);
    setActivePage('dashboard');
    setDashboardTab('account');
    setDashboardTabKey(Date.now());
    openProfileSettings('security');
  }, [pendingSecuritySettingsOpen, authLoading, currentUser, isProfileIncomplete]);

  useEffect(() => {
    if (activePage !== 'map' && activePage !== 'properties') {
      setIsMapPropertyPopupOpen(false);
    }
  }, [activePage]);

  // Silently preload heavy public route chunks shortly after mount so page switching has zero flash
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const timer = setTimeout(() => {
      import('./pages/PropertiesSearchPage').catch(() => {});
      import('./pages/PropertyDetailPage').catch(() => {});
    }, 600);
    return () => clearTimeout(timer);
  }, []);

  useEffect(() => {
    if (typeof window !== 'undefined') {
      window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
      document.documentElement.scrollTop = 0;
      document.body.scrollTop = 0;
      trackPageView();

      if (activePage !== 'property-detail') {
        const descriptor = resolveRouteSeoDescriptor({
          pathname: window.location.pathname || '/',
          search: window.location.search || '',
          origin: window.location.origin || 'https://easeland.in'
        });
        if (descriptor?.title) document.title = descriptor.title;
        const descEl = document.querySelector('meta[name="description"]');
        if (descEl && descriptor?.description) descEl.setAttribute('content', descriptor.description);
        const canonicalEl = document.querySelector('link[rel="canonical"]');
        if (canonicalEl && descriptor?.canonicalUrl) canonicalEl.setAttribute('href', descriptor.canonicalUrl);
        const robotsEl = document.querySelector('meta[name="robots"]');
        if (robotsEl && descriptor?.robotsContent) robotsEl.setAttribute('content', descriptor.robotsContent);
      }
    }
  }, [activePage, activePropertyId, filters]);

  // Scroll To Top (Arrow Head Button) state & listeners
  const [showScrollTop, setShowScrollTop] = useState(false);

  // Detection for modern flagship edge-to-edge mobile devices (e.g. Galaxy S25 Ultra, S24 Ultra, Pixel 8/9 Pro without 3-button nav)
  const [isHighEndEdgeDevice, setIsHighEndEdgeDevice] = useState(false);

  useEffect(() => {
    const checkEdgeDevice = () => {
      if (typeof window === 'undefined' || !window.screen) return;
      const isMobileWidth = window.innerWidth < 768;
      const screenRatio = Math.max(window.screen.height, window.screen.width) / Math.min(window.screen.height, window.screen.width);
      // Tall aspect ratio (>= 2.05:1, e.g. 19.5:9 or 20:9) on mobile screens indicates edge-to-edge flagship
      setIsHighEndEdgeDevice(isMobileWidth && screenRatio >= 2.05);
    };

    checkEdgeDevice();
    window.addEventListener('resize', checkEdgeDevice);
    return () => window.removeEventListener('resize', checkEdgeDevice);
  }, []);

  const scrollToTop = () => {
    if (typeof window !== 'undefined') {
      window.scrollTo({ top: 0, left: 0, behavior: 'smooth' });
      document.documentElement.scrollTo({ top: 0, left: 0, behavior: 'smooth' });
      document.body.scrollTo({ top: 0, left: 0, behavior: 'smooth' });
    }
  };

  useEffect(() => {
    const handleScroll = () => {
      if (typeof window === 'undefined') return;
      if (activePage === 'map' || activePage === 'properties') {
        setShowScrollTop(false);
        return;
      }
      const scrollTop = window.scrollY || document.documentElement.scrollTop || document.body.scrollTop || 0;
      const windowHeight = window.innerHeight || document.documentElement.clientHeight || 0;
      const documentHeight = Math.max(
        document.documentElement.scrollHeight,
        document.body.scrollHeight,
        document.documentElement.offsetHeight,
        document.body.offsetHeight
      );

      // Trigger button when user scrolls down (> 300px) or reaches near the end of the page (within 800px of bottom)
      const isScrolledDown = scrollTop > 300;
      const isNearEnd = (scrollTop + windowHeight >= documentHeight - 800);

      setShowScrollTop(isScrolledDown || isNearEnd);
    };

    window.addEventListener('scroll', handleScroll, { passive: true });
    handleScroll();
    return () => window.removeEventListener('scroll', handleScroll);
  }, [activePage, activePropertyId]);

  useEffect(() => {
    loadProperties();
    
    getSiteConfigAdmin().then(res => {
      if (res && res.success && res.config && Object.keys(res.config).length > 0) {
        setSiteConfig(prev => mockApi.mergeSiteConfigWithDefaults({ ...prev, ...res.config }));
        if (res.config.theme) applySiteTheme(res.config.theme);
      }
    }).catch(err => console.warn('Live CMS config fetch warning:', err));

    // Real-time synchronization of active promoted properties across all users and accounts
    const unsubscribePromos = subscribeToSitePromotions((featuredData) => {
      if (!featuredData || !Array.isArray(featuredData.featuredPropertyIds)) return;
      setSiteConfig((prev) => {
        const updated = {
          ...(prev || {}),
          featuredListings: {
            ...(prev?.featuredListings || {}),
            ...featuredData,
            showOnlyFeatured: true
          }
        };
        const merged = mockApi.mergeSiteConfigWithDefaults(updated);
        try {
          localStorage.setItem('easeland_site_config', JSON.stringify(merged));
        } catch (e) {}
        return merged;
      });
      loadProperties();
    });

    if (siteConfig && siteConfig.theme) {
      applySiteTheme(siteConfig.theme);
    }
    if (typeof document !== 'undefined' && activePage === 'home' && !window.location.search) {
      const legacyTitle = 'EaseLand (easeland.in) — Satellite-Verified Plots, Homes & Land in India';
      const legacyDesc = 'Buy land and homes in India without guesswork. Inspect surveyed GPS plot borders, legal document audits & owner-direct deals on EaseLand.';
      if (siteConfig?.seo?.metaTitle && siteConfig.seo.metaTitle !== legacyTitle) {
        document.title = siteConfig.seo.metaTitle;
      }
      if (siteConfig?.seo?.metaDescription && siteConfig.seo.metaDescription !== legacyDesc) {
        const metaDesc = document.querySelector('meta[name="description"]');
        if (metaDesc) metaDesc.setAttribute('content', siteConfig.seo.metaDescription);
      }
    }
    const handleApproved = () => loadProperties();
    const handleConfigUpdated = (e) => {
      const detail = e?.detail || mockApi.getSiteConfig();
      if (!detail || typeof detail !== 'object') return;

      setSiteConfig((prev) => {
        let merged = { ...prev };
        if (detail.featuredPropertyIds && !detail.featuredListings) {
          merged.featuredListings = {
            ...(prev?.featuredListings || {}),
            ...detail,
            showOnlyFeatured: true
          };
        } else {
          merged = { ...merged, ...detail };
        }
        return mockApi.mergeSiteConfigWithDefaults(merged);
      });

      const themeToApply = detail?.theme || (detail?.branding ? detail : null);
      if (themeToApply) {
        applySiteTheme(themeToApply);
      }
      if (typeof document !== 'undefined' && activePage === 'home' && !window.location.search) {
        const seoData = detail?.seo || detail;
        if (seoData?.metaTitle) document.title = seoData.metaTitle;
        if (seoData?.metaDescription) {
          const metaDesc = document.querySelector('meta[name="description"]');
          if (metaDesc) metaDesc.setAttribute('content', seoData.metaDescription);
        }
      }
    };

    const handleStorageUpdate = (e) => {
      if (e.key === 'easeland_site_config' && e.newValue) {
        try {
          const parsed = JSON.parse(e.newValue);
          if (parsed && typeof parsed === 'object') {
            const merged = mockApi.mergeSiteConfigWithDefaults(parsed);
            setSiteConfig(merged);
          }
        } catch (err) {}
      }
    };

    window.addEventListener('easeland-property-approved', handleApproved);
    window.addEventListener('easeland-site-config-updated', handleConfigUpdated);
    window.addEventListener('storage', handleStorageUpdate);

    return () => {
      if (typeof unsubscribePromos === 'function') unsubscribePromos();
      window.removeEventListener('easeland-property-approved', handleApproved);
      window.removeEventListener('easeland-site-config-updated', handleConfigUpdated);
      window.removeEventListener('storage', handleStorageUpdate);
    };
  }, [filters, activePage, currentUser?.uid]);

  const handleHeroSearch = (searchPayload) => {
    let propType = searchPayload?.propertyType || 'ALL';
    let purp = searchPayload?.purpose || 'ALL';

    const catStr = String(searchPayload?.category || '').toLowerCase();
    if (catStr.includes('amaravathi') || catStr.includes('lps')) propType = 'OPEN_PLOT';
    else if (catStr.includes('agricultural') || catStr.includes('farm')) propType = 'LAND';
    else if (catStr.includes('commercial') || catStr.includes('commeric')) propType = 'COMMERCIAL';
    else if (catStr.includes('apartment') || catStr.includes('flat')) propType = 'APARTMENT';
    else if (catStr.includes('house') || catStr.includes('villa') || catStr.includes('independent')) propType = 'HOUSE';
    else if (catStr.includes('city') && catStr.includes('plot')) propType = 'OPEN_PLOT';
    else if (catStr.includes('venture') || catStr.includes('plot')) propType = 'OPEN_PLOT';
    else if (catStr.includes('other')) propType = 'OTHER';
    else if (catStr.includes('rent')) { purp = 'RENT'; propType = 'ALL'; }

    const newFilters = createDefaultFilterState({
      ...searchPayload,
      propertyType: propType !== 'ALL' ? propType : (searchPayload?.propertyType || 'ALL'),
      purpose: purp !== 'ALL' ? purp : (searchPayload?.purpose || 'ALL')
    });

    setFilters(newFilters);

    try {
      const searchString = searchStateToUrlParams(newFilters);
      if (window.location.pathname + window.location.search !== searchString) {
        window.history.pushState(null, '', searchString);
      }
    } catch (e) {}

    setActivePage('map');
  };

  const handleCategorySelect = (catTitle) => {
    let propType = 'ALL';
    let purp = 'ALL';

    const catStr = String(catTitle || '').toLowerCase();
    if (catStr.includes('amaravathi') || catStr.includes('lps')) propType = 'OPEN_PLOT';
    else if (catStr.includes('agricultural') || catStr.includes('farm')) propType = 'LAND';
    else if (catStr.includes('commercial') || catStr.includes('commeric')) propType = 'COMMERCIAL';
    else if (catStr.includes('apartment') || catStr.includes('flat')) propType = 'APARTMENT';
    else if (catStr.includes('house') || catStr.includes('villa') || catStr.includes('independent')) propType = 'HOUSE';
    else if (catStr.includes('city') && catStr.includes('plot')) propType = 'OPEN_PLOT';
    else if (catStr.includes('venture') || catStr.includes('plot')) propType = 'OPEN_PLOT';
    else if (catStr.includes('other')) propType = 'OTHER';
    else if (catStr.includes('rent')) { purp = 'RENT'; propType = 'ALL'; }

    const updatedFilters = createDefaultFilterState({
      purpose: purp,
      propertyType: propType,
      category: catTitle
    });

    setFilters(updatedFilters);

    try {
      const cleanCorridorPath = resolveCleanPropertiesCanonicalPath({ category: catTitle });
      const searchString = cleanCorridorPath !== '/properties' ? cleanCorridorPath : searchStateToUrlParams(updatedFilters);
      if (window.location.pathname + window.location.search !== searchString) {
        window.history.pushState(null, '', searchString);
      }
    } catch (e) {}

    setActivePage('map');
  };

  const handleCitySelect = (cityName) => {
    const updatedFilters = createDefaultFilterState({
      city: cityName || '',
      search: cityName || ''
    });
    setFilters(updatedFilters);
    try {
      const cleanCorridorPath = cityName ? resolveCleanPropertiesCanonicalPath({ city: cityName }) : '/properties';
      const searchString = cleanCorridorPath !== '/properties' ? cleanCorridorPath : searchStateToUrlParams(updatedFilters);
      if (window.location.pathname + window.location.search !== searchString) {
        window.history.pushState(null, '', searchString);
      }
    } catch (e) {}
    setActivePage('map');
    if (typeof window !== 'undefined') {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  const handleSelectProperty = (prop) => {
    const propId = prop.propertyId || prop.id;
    setSelectedProperty(prop);
    setActivePropertyId(propId);
    changeActivePage('property-detail', propId);
  };

  const handleWishlistToggle = (propertyId) => {
    mockApi.toggleWishlist(propertyId);
    setWishlistCount(mockApi.getWishlist().length);
    loadProperties();
  };

  const handlePostPropertyClick = (propParam = null) => {
    let targetPropId = null;
    let targetPropObj = null;
    if (propParam !== null && propParam !== undefined) {
      if (typeof propParam === 'string' || typeof propParam === 'number') {
        targetPropId = String(propParam).trim();
      } else if (typeof propParam === 'object') {
        targetPropObj = propParam;
        targetPropId = String(propParam.propertyId || propParam.id || propParam.referenceId || '').trim();
        try {
          sessionStorage.setItem('easeland_editing_property', JSON.stringify(propParam));
        } catch (e) {}
      }
    } else {
      try {
        sessionStorage.removeItem('easeland_editing_property');
      } catch (e) {}
    }
    setEditingPropertyId(targetPropId || null);

    if (!currentUser) {
      setAuthIntent('post-property');
      setIsAuthModalOpen(true);
      return;
    }

    // Editing existing property: NEVER block with profile criteria warning modal!
    if (targetPropId || targetPropObj) {
      setIsProfileWarningOpen(false);
      changeActivePage('post-property', targetPropId);
      return;
    }

    if (authUser && isProfileIncomplete) {
      return;
    }

    const missingFields = checkProfileComplete(currentUser, authProfile);
    if (missingFields.length > 0) {
      setIncompleteProfileFields(missingFields);
      navigateToAccountSettings('dashboard');
      setIsProfileWarningOpen(true);
      return;
    }

    changeActivePage('post-property');
  };

  const handleAuthSuccess = (authenticatedUser, intent) => {
    if (isProfileIncomplete) {
      return;
    }
    if (intent === 'security') {
      setPendingSecuritySettingsOpen(false);
      setDashboardTab('account');
      setDashboardTabKey(Date.now());
      changeActivePage('dashboard', { tab: 'account' });
      openProfileSettings('security');
    } else if (intent === 'post-property') {
      const missingFields = checkProfileComplete(authenticatedUser, authProfile);
      if (missingFields.length > 0) {
        setIncompleteProfileFields(missingFields);
        navigateToAccountSettings('dashboard');
        setIsProfileWarningOpen(true);
      } else {
        changeActivePage('post-property');
      }
    } else {
      changeActivePage('home');
    }
  };

  const handleLogout = async () => {
    await logoutUser();
    try { localStorage.removeItem('easeland_admin_authenticated'); } catch(e){}
    changeActivePage('home');
  };

  const handleGeneralContactSubmit = async (e) => {
    e.preventDefault();
    setGeneralContactError('');
    setGeneralContactLoading(true);
    try {
      const res = await fetch('/api/contact', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...generalContact,
          recipientEmail: siteConfig?.contact?.recipientEmail || '',
          supportPhone: siteConfig?.footer?.supportPhone || ''
        })
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        setGeneralContactError(json?.error || `Unable to submit inquiry (HTTP ${res.status}). Please try again.`);
        return;
      }

      const fallbackFmt = buildGeneralContactWhatsAppUrl(
        { ...generalContact, inquiryId: json.inquiryId },
        siteConfig?.footer?.supportPhone || ''
      );

      setGeneralContactReceipt({
        inquiryId: json.inquiryId,
        inquiry: json.inquiry || { ...generalContact, createdAt: new Date().toISOString() },
        formattedWhatsAppText: json.formattedWhatsAppText || fallbackFmt.formattedText,
        whatsappUrl: json.whatsappUrl || fallbackFmt.whatsappUrl,
        mailNotification: json.mailNotification || { ok: false }
      });
      setGeneralContactSubmitted(true);
      setGeneralContactCopied(false);
    } catch (err) {
      setGeneralContactError(err?.message || 'Network error sending your message. Please check your connection.');
    } finally {
      setGeneralContactLoading(false);
    }
  };

  const handleCopyFormattedContact = async () => {
    if (!generalContactReceipt?.formattedWhatsAppText) return;
    try {
      await navigator.clipboard.writeText(generalContactReceipt.formattedWhatsAppText);
      setGeneralContactCopied(true);
      setTimeout(() => setGeneralContactCopied(false), 2500);
    } catch (e) {}
  };

  const handleResetGeneralContact = () => {
    setGeneralContact({ name: '', email: '', phone: '', subject: '', message: '' });
    setGeneralContactReceipt(null);
    setGeneralContactSubmitted(false);
    setGeneralContactError('');
    setGeneralContactCopied(false);
  };

  const faqs = safeArray(siteConfig?.faqs || siteConfig?.faq).map(f => ({
    q: f?.question || f?.q || f?.title || '',
    a: f?.answer || f?.a || f?.desc || ''
  }));

  return (
    <div className={'bg-brand-offwhite text-brand-charcoal font-sans flex flex-col w-full max-w-full overflow-x-clip ' + (
      (activePage === 'map' || activePage === 'properties') ? 'h-[100dvh] max-h-[100dvh] overflow-hidden' : `min-h-screen ${isHighEndEdgeDevice ? 'pb-20' : 'pb-16'} md:pb-0`
    )}>
      
      {/* PWA STATUS & PROMPTS */}
      <OfflineIndicator />
      <PwaUpdatePrompt />
      <PwaInstallBanner />

      {/* EMERGENCY MAINTENANCE BANNER */}
      {siteConfig?.overview?.emergencyMaintenance && (
        <div className="bg-amber-500 text-slate-950 font-black text-xs py-2 px-4 text-center shadow-md border-b border-amber-600 flex items-center justify-center gap-2">
          <ShieldCheck className="w-4 h-4 text-slate-950" />
          <span>Scheduled System Maintenance Mode is Active. Read-only platform exploration enabled.</span>
        </div>
      )}

      {/* NAVBAR */}
      {!((activePage === 'map' || activePage === 'properties') && isMapPropertyPopupOpen) && (
        <Navbar
          activePage={activePage}
          setActivePage={changeActivePage}
          wishlistCount={wishlistCount}
          user={currentUser}
          onLoginClick={() => {
            setAuthIntent(null);
            setIsAuthModalOpen(true);
          }}
          onLogoutClick={handleLogout}
          onPostPropertyClick={handlePostPropertyClick}
          onOpenProfileSettings={openProfileSettings}
          onPwaSearch={handleHeroSearch}
          initialSearchState={filters}
        />
      )}

      {/* ADMIN LIVE SITE INSPECTION MODE BAR */}
      {currentUser && currentUser.role === 'ADMIN' && activePage !== 'admin' && (
        <div className="bg-emerald-700 text-white px-4 py-2 text-xs font-bold flex items-center justify-between shadow-md border-b border-emerald-600">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-emerald-300 animate-pulse" />
            <span>YOU ARE VIEWING THE LIVE SITE (ADMIN PREVIEW MODE). All text, colors & elements match your Admin Studio edits.</span>
          </div>
          <button
            onClick={() => changeActivePage('admin')}
            className="bg-emerald-900 hover:bg-emerald-950 text-emerald-200 font-extrabold px-3 py-1 rounded-lg border border-emerald-500/40 text-[11px] transition-colors"
          >
            RETURN TO ADMIN STUDIO →
          </button>
        </div>
      )}

      {/* PAGE ROUTING BODY */}
      <main className={'w-full max-w-full min-w-0 ' + (
        (activePage === 'map' || activePage === 'properties') ? 'flex-1 min-h-0 flex flex-col overflow-hidden' : 'flex-1 min-h-[calc(100dvh-4rem)] sm:min-h-[calc(100dvh-5rem)] flex flex-col'
      )}>

        {/* PAGE 1: HOME */}
        {(activePage === 'home' || !['map', 'properties', 'property-detail', 'buy', 'rent', 'sell', 'post-property', 'admin', 'crm', 'dashboard', 'wishlist', 'privacy-policy', 'privacy'].includes(activePage)) && (
          <div>
            <HeroSearch onSearch={handleHeroSearch} />
            
            <PropertyCategoryCards onSelectCategory={handleCategorySelect} />            {/* PAID PROMOTIONS / FEATURED VERIFIED SHOWCASE */}
            {(() => {
              // 1. Authoritative TV Broadcast: Use live siteConfig broadcast from central server
              let featuredConfig = siteConfig?.featuredListings || {};

              // Only fall back to local storage if siteConfig is completely offline/empty
              if (!siteConfig || Object.keys(siteConfig).length === 0) {
                if (typeof window !== 'undefined') {
                  try {
                    const storedConfigRaw = localStorage.getItem('easeland_site_config');
                    if (storedConfigRaw) {
                      const parsedStoredConfig = JSON.parse(storedConfigRaw);
                      if (parsedStoredConfig?.featuredListings) {
                        featuredConfig = parsedStoredConfig.featuredListings;
                      }
                    }
                  } catch (e) {}
                }
              }

              let featuredIds = safeArray(featuredConfig.featuredPropertyIds).map(String).filter(Boolean);
              
              // Secondary fallback: ONLY if featuredPropertyIds was completely omitted (undefined)
              // If featuredPropertyIds was explicitly provided (e.g. empty array []), never resurrect fallback!
              if (featuredConfig.featuredPropertyIds === undefined && Array.isArray(featuredConfig.promotedProperties) && featuredConfig.promotedProperties.length > 0) {
                featuredIds = featuredConfig.promotedProperties.map(p => String(p.id || p.propertyId || p.referenceId || '')).filter(Boolean);
              }

              const parsedDisplay = Number(featuredConfig.displayCount);
              const displayCount = isNaN(parsedDisplay) ? 6 : Math.max(1, Math.min(24, Math.floor(parsedDisplay)));

              // 2. Build comprehensive candidate pool from all property data sources
              const candidatePool = [];
              const seenPoolKeys = new Set();
              const addToPool = (items) => {
                if (!Array.isArray(items)) return;
                items.forEach((p) => {
                  if (!p || isPropertyDeleted(p) || isFakeProperty(p)) return;
                  const k1 = String(p.id || '').trim().toLowerCase();
                  const k2 = String(p.propertyId || '').trim().toLowerCase();
                  const ref = String(p.referenceId || '').trim().toLowerCase();
                  const primaryKey = k1 || k2 || ref;
                  if (primaryKey && !seenPoolKeys.has(primaryKey)) {
                    seenPoolKeys.add(primaryKey);
                    candidatePool.push(p);
                  }
                });
              };

              // Prioritize embedded broadcast properties from the admin's live server config
              if (Array.isArray(featuredConfig.promotedProperties)) {
                addToPool(featuredConfig.promotedProperties);
              }
              addToPool(properties);

              // 3. Match properties in exact slot order defined by Admin
              const explicitlyFeatured = [];
              featuredIds.forEach((fId) => {
                const target = String(fId).trim().toLowerCase();
                // 3a. Authoritative match: Server broadcast promotedProperties
                let matched = null;
                if (Array.isArray(featuredConfig.promotedProperties)) {
                  matched = featuredConfig.promotedProperties.find((p) => {
                    if (!p) return false;
                    const id1 = String(p.id || '').trim().toLowerCase();
                    const id2 = String(p.propertyId || '').trim().toLowerCase();
                    const ref = String(p.referenceId || '').trim().toLowerCase();
                    return id1 === target || id2 === target || ref === target;
                  });
                }
                // 3b. Pool match (all properties)
                if (!matched) {
                  matched = candidatePool.find((p) => {
                    if (!p) return false;
                    const id1 = String(p.id || '').trim().toLowerCase();
                    const id2 = String(p.propertyId || '').trim().toLowerCase();
                    const ref = String(p.referenceId || '').trim().toLowerCase();
                    return id1 === target || id2 === target || ref === target;
                  });
                }
                // 3c. Fallback across all stores
                if (!matched) {
                  try {
                    matched = mockApi.getPropertyById(fId);
                  } catch (e) {}
                }

                if (matched && !isPropertyDeleted(matched) && !isFakeProperty(matched)) {
                  // Hydrate with latest live property data from candidatePool to ensure freshest photos & media
                  const liveMatch = candidatePool.find((p) => {
                    if (!p) return false;
                    const id1 = String(p.id || '').trim().toLowerCase();
                    const id2 = String(p.propertyId || '').trim().toLowerCase();
                    const ref = String(p.referenceId || '').trim().toLowerCase();
                    return id1 === target || id2 === target || ref === target;
                  });
                  const resolvedProp = liveMatch ? { ...matched, ...liveMatch } : matched;

                  const mKey = String(resolvedProp.id || resolvedProp.propertyId || resolvedProp.referenceId || '').trim().toLowerCase();
                  if (!explicitlyFeatured.some((ef) => String(ef.id || ef.propertyId || ef.referenceId || '').trim().toLowerCase() === mKey)) {
                    explicitlyFeatured.push(resolvedProp);
                  }
                }
              });

              // 4. In case featuredPropertyIds was completely omitted (undefined) but promotedProperties were provided by broadcast:
              if (featuredConfig.featuredPropertyIds === undefined && explicitlyFeatured.length === 0 && Array.isArray(featuredConfig.promotedProperties) && featuredConfig.promotedProperties.length > 0) {
                featuredConfig.promotedProperties.forEach((p) => {
                  if (p && !isPropertyDeleted(p) && !isFakeProperty(p)) {
                    const mKey = String(p.id || p.propertyId || p.referenceId || '').trim().toLowerCase();
                    if (!explicitlyFeatured.some((ef) => String(ef.id || ef.propertyId || ef.referenceId || '').trim().toLowerCase() === mKey)) {
                      explicitlyFeatured.push(p);
                    }
                  }
                });
              }

              // Strictly only show properties explicitly added to paid promotions by admin, capped by dynamic displayCount
              const homepageProperties = explicitlyFeatured.slice(0, displayCount);
              const count = homepageProperties.length;

              // If admin has not added properties to promotion, show Animated Text!
              if (count === 0) {
                return (
                  <AnimatedPromotionBanner
                    adminPhone={siteConfig?.footer?.supportPhone}
                    onExploreMap={() => changeActivePage('map', { clean: true })}
                  />
                );
              }

              // Dynamic container width & vertical padding: shrink or expand based on property count
              const containerWidthClass =
                count === 1 ? 'max-w-4xl' :
                count === 2 ? 'max-w-5xl' :
                count === 3 ? 'max-w-6xl' :
                'max-w-7xl';

              const sectionPaddingClass =
                count === 1 ? 'py-8 sm:py-10' :
                count === 2 ? 'py-10 sm:py-12' :
                'py-12 sm:py-16';

              const gridLayoutClass =
                count === 1 ? 'grid-cols-1' :
                count === 2 ? 'grid-cols-1 sm:grid-cols-2' :
                count === 3 ? 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3' :
                count === 4 ? 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-4' :
                (count === 5 || count === 6) ? 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3' :
                'grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4';

              return (
                <section className={'px-4 sm:px-6 lg:px-8 mx-auto transition-all duration-500 ease-in-out ' + containerWidthClass + ' ' + sectionPaddingClass}>
                  <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 mb-6 sm:mb-8 transition-all duration-300">
                    <div>
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-xs font-extrabold uppercase tracking-widest text-emerald-800 bg-emerald-100 px-3 py-1 rounded-md">
                          {featuredConfig.badgeText || 'VERIFIED LISTINGS'}
                        </span>
                        <span className="text-[11px] font-extrabold text-amber-800 bg-amber-50 border border-amber-200 px-2.5 py-0.5 rounded-full flex items-center gap-1">
                          <Sparkles className="w-3 h-3 text-amber-500 fill-amber-400" />
                          <span>{count} {count === 1 ? 'Showcase Property' : 'Showcase Properties'}</span>
                        </span>
                      </div>
                      <h2 className="text-2xl sm:text-4xl font-extrabold text-brand-charcoal tracking-tight mt-3">
                        {featuredConfig.sectionTitle || 'Featured & Recent Verified Properties'}
                      </h2>
                    </div>
                    <button
                      onClick={() => changeActivePage('map', { clean: true })}
                      className="text-sm font-bold text-brand-charcoal hover:text-brand-yellowHover flex items-center gap-1 cursor-pointer shrink-0"
                    >
                      <span>Explore All Properties on Map</span>
                      <ChevronRight className="w-4 h-4" />
                    </button>
                  </div>

                  {count === 1 ? (
                    <a
                      href={`/property/${encodeURIComponent(String(homepageProperties[0].propertyId || homepageProperties[0].id || ''))}`}
                      onClick={(e) => {
                        if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) {
                          e.preventDefault();
                          handleSelectProperty(homepageProperties[0]);
                        }
                      }}
                      className="group bg-white rounded-3xl border border-amber-300 ring-2 ring-amber-400/30 shadow-md hover:shadow-2xl transition-all duration-300 cursor-pointer overflow-hidden flex flex-col md:flex-row transform hover:-translate-y-1 no-underline"
                    >
                      <div className="relative md:w-1/2 h-64 md:h-auto min-h-[260px] bg-slate-900 overflow-hidden shrink-0">
                        <img
                          src={getFirstUploadedImage(homepageProperties[0])}
                          alt={homepageProperties[0].title || 'Showcase Property'}
                          onError={(e) => {
                            e.target.onerror = null;
                            e.target.src = getCategoryFallbackImage(homepageProperties[0]);
                          }}
                          className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500"
                          loading="lazy"
                        />
                        <div className="absolute inset-x-0 bottom-0 h-24 bg-gradient-to-t from-slate-950/85 via-slate-950/40 to-transparent pointer-events-none" />
                        <div className="absolute top-3 left-3 z-10 bg-gradient-to-r from-amber-500 to-amber-600 text-white text-[11px] font-black uppercase tracking-wider px-3 py-1 rounded-lg flex items-center gap-1.5 shadow-md border border-amber-300">
                          <Sparkles className="w-3.5 h-3.5 text-brand-yellow fill-brand-yellow" />
                          <span>FEATURED SPOTLIGHT PROMOTION</span>
                        </div>
                        <div className="absolute bottom-3 left-3 z-10 bg-slate-950/95 backdrop-blur-md text-white text-[11px] font-black px-3 py-1 rounded-lg border border-slate-700/80 shadow-lg tracking-wide">
                          {homepageProperties[0].category || 'Open Plot'}
                        </div>
                      </div>

                      <div className="p-6 md:p-8 flex-1 flex flex-col justify-between">
                        <div className="space-y-3">
                          <div className="flex items-center justify-between text-xs text-gray-500 font-bold">
                            <span className="flex items-center gap-1 text-slate-700">
                              <MapPin className="w-3.5 h-3.5 text-emerald-600" />
                              {[homepageProperties[0].location?.locality, homepageProperties[0].location?.city].map(s => typeof s === 'string' ? s.trim() : '').filter(Boolean).join(', ') || homepageProperties[0].location?.city || homepageProperties[0].location?.state || 'India'}
                            </span>
                            <span className="bg-emerald-50 text-emerald-800 border border-emerald-200 text-[10px] font-extrabold px-2 py-0.5 rounded-md">
                              100% VERIFIED
                            </span>
                          </div>

                          <h3 className="text-xl md:text-2xl font-black text-brand-charcoal line-clamp-2 leading-tight">
                            {homepageProperties[0].title}
                          </h3>

                          {homepageProperties[0].description && (
                            <p className="text-xs text-gray-500 line-clamp-2 font-medium leading-relaxed">
                              {homepageProperties[0].description}
                            </p>
                          )}

                          <div className="flex items-center gap-3 text-xs font-bold text-gray-600 pt-1">
                            {homepageProperties[0].area && (
                              <span className="bg-gray-100 px-2.5 py-1 rounded-md">
                                {homepageProperties[0].areaDisplay || (homepageProperties[0].area + ' sq ft')}
                              </span>
                            )}
                            {homepageProperties[0].propertyType && (
                              <span className="bg-gray-100 px-2.5 py-1 rounded-md">
                                {homepageProperties[0].propertyType}
                              </span>
                            )}
                          </div>
                        </div>

                        <div className="pt-5 mt-4 border-t border-gray-100 flex items-center justify-between">
                          <div>
                            <span className="text-xs text-gray-400 block font-semibold uppercase tracking-wider">Listed Price</span>
                            <span className="text-2xl font-black text-emerald-700">
                              {homepageProperties[0].priceDisplay || homepageProperties[0].price}
                            </span>
                          </div>
                          <button
                            type="button"
                            className="bg-brand-charcoal hover:bg-slate-800 text-white font-extrabold text-xs px-4 py-2.5 rounded-xl shadow transition-all flex items-center gap-1.5 cursor-pointer"
                          >
                            <span>View Verified Listing</span>
                            <ChevronRight className="w-4 h-4 text-brand-yellow" />
                          </button>
                        </div>
                      </div>
                    </a>
                  ) : (
                    <div className={'grid ' + gridLayoutClass + ' gap-6 transition-all duration-500'}>
                      {homepageProperties.map((prop) => {
                        const propId = String(prop.id || prop.propertyId);
                        const isFeatured = featuredIds.includes(propId);

                        return (
                          <a
                            key={prop.id || prop.propertyId}
                            href={`/property/${encodeURIComponent(propId)}`}
                            onClick={(e) => {
                              if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) {
                                e.preventDefault();
                                handleSelectProperty(prop);
                              }
                            }}
                            className={'group bg-white rounded-2xl border shadow-sm hover:shadow-xl transition-all cursor-pointer overflow-hidden flex flex-col transform hover:-translate-y-1 no-underline ' + (
                              isFeatured ? 'border-amber-300 ring-2 ring-amber-400/30' : 'border-brand-bordergray'
                            )}
                          >
                            <div className="relative h-52 sm:h-56 bg-slate-900 overflow-hidden">
                              <img
                                src={getFirstUploadedImage(prop)}
                                alt={prop.title || 'Promoted Property'}
                                onError={(e) => {
                                  e.target.onerror = null;
                                  e.target.src = getCategoryFallbackImage(prop);
                                }}
                                className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500"
                                loading="lazy"
                              />
                              <div className="absolute inset-x-0 bottom-0 h-24 bg-gradient-to-t from-slate-950/85 via-slate-950/40 to-transparent pointer-events-none" />
                              <div className="absolute top-3 left-3 z-10 bg-gradient-to-r from-amber-500 to-amber-600 text-white text-[10px] font-black uppercase tracking-wider px-2.5 py-1 rounded-md flex items-center gap-1 shadow-md border border-amber-300">
                                <Sparkles className="w-3 h-3 text-brand-yellow fill-brand-yellow" />
                                <span>FEATURED PROMOTION</span>
                              </div>
                              {prop.category && (
                                <div className="absolute bottom-3 left-3 z-10 bg-slate-950/95 backdrop-blur-md text-white text-[10px] font-black px-2.5 py-1 rounded-lg border border-slate-700/80 shadow-lg tracking-wide flex items-center gap-1">
                                  <span>{prop.category}</span>
                                </div>
                              )}
                            </div>

                            <div className="p-5 flex-1 flex flex-col justify-between">
                              <div>
                                <div className="flex items-center justify-between gap-2 text-xs text-gray-500 font-bold mb-1.5">
                                  <span className="truncate flex items-center gap-1 text-slate-600">
                                    <MapPin className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                                    <span className="truncate">
                                      {[prop.location?.locality, prop.location?.city].map(s => typeof s === 'string' ? s.trim() : '').filter(Boolean).join(', ') || prop.location?.city || prop.location?.state || 'India'}
                                    </span>
                                  </span>
                                  <span className="text-[10px] font-extrabold uppercase px-2 py-0.5 rounded bg-emerald-50 text-emerald-800 border border-emerald-200 shrink-0">
                                    100% VERIFIED
                                  </span>
                                </div>
                                <h3 className="text-base font-bold text-brand-charcoal line-clamp-1 mb-3">
                                  {prop.title}
                                </h3>
                              </div>

                              <div className="pt-3 border-t border-gray-100 flex items-center justify-between">
                                <div>
                                  <span className="text-xs text-gray-400 block font-medium">Listed Price</span>
                                  <span className="text-lg font-extrabold text-emerald-700">{prop.priceDisplay || prop.price}</span>
                                </div>
                                <span className="text-xs font-bold text-brand-charcoal">{prop.areaDisplay || prop.area}</span>
                              </div>
                            </div>
                          </a>
                        );
                      })}
                    </div>
                  )}
                </section>
              );
            })()}

            {/* PLATFORM INFORMATION SECTION WITH BACKGROUND IMAGE */}
            <section className="relative bg-brand-charcoal text-white py-20 px-4 sm:px-6 lg:px-8 my-12 overflow-hidden">
              <div className="absolute inset-0 opacity-15 bg-cover bg-center" style={{ backgroundImage: "url('https://images.unsplash.com/photo-1500382017468-9049fed747ef?auto=format&fit=crop&w=2000&q=80')" }}></div>
              
              <div className="max-w-5xl mx-auto relative z-10 text-center">
                <span className="text-xs font-extrabold uppercase tracking-widest text-brand-yellow bg-white/10 px-3 py-1 rounded-full border border-white/15">
                  A Simpler Way to Find Property
                </span>

                <h2 className="text-3xl sm:text-5xl font-extrabold tracking-tight text-white mt-4 mb-6">
                  Empowering Pan-India Property Discovery
                </h2>

                <p className="text-base sm:text-lg text-gray-300 max-w-3xl mx-auto leading-relaxed font-medium mb-8">
                  Search across any state, district, city, locality, road, or village in India. Explore property coordinates visually on an interactive map, inspect surrounding infrastructure, view walkthrough and drone footage, and connect directly with verified property owners.
                </p>

                <div className="inline-flex flex-wrap justify-center gap-6 text-xs font-bold text-brand-yellow">
                  <span className="flex items-center gap-1.5"><ShieldCheck className="w-4 h-4" /> 100% Admin Verified</span>
                  <span className="flex items-center gap-1.5"><Building2 className="w-4 h-4" /> Transparent & Safe Transactions</span>
                  <span className="flex items-center gap-1.5"><MapPin className="w-4 h-4" /> Deep Pan-India Geospatial Engine</span>
                </div>
              </div>
            </section>

            {/* FAQ ACCORDION SECTION */}
            <section className="py-16 px-4 sm:px-6 lg:px-8 max-w-4xl mx-auto">
              <div className="text-center mb-10">
                <span className="text-xs font-extrabold uppercase tracking-widest text-slate-950 bg-metallic-gold px-3 py-1 rounded-md shadow-md border border-amber-300">
                  Frequently Asked Questions
                </span>
                <h2 className="text-2xl sm:text-4xl font-extrabold text-slate-900 tracking-tight mt-3">
                  Everything You Need to Know About EaseLand
                </h2>
              </div>

              <div className="space-y-4">
                {faqs.map((faq, idx) => (
                  <div key={idx} className="bg-white rounded-2xl border border-slate-300 overflow-hidden shadow-lg">
                    <button
                      onClick={() => setFaqOpenIndex(faqOpenIndex === idx ? null : idx)}
                      className="w-full p-5 text-left font-bold text-sm sm:text-base text-slate-900 hover:text-amber-600 flex items-center justify-between gap-4 transition-colors"
                    >
                      <span className="text-slate-900 font-bold">{faq.q}</span>
                      <ChevronDown className={`w-5 h-5 text-slate-500 shrink-0 transition-transform ${faqOpenIndex === idx ? 'rotate-180 text-amber-500' : ''}`} />
                    </button>
                    {faqOpenIndex === idx && (
                      <div className="px-5 pb-5 text-xs sm:text-sm text-slate-700 font-medium leading-relaxed border-t border-slate-200 pt-3">
                        {faq.a}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </section>

            {/* GENERAL CONTACT FORM */}
            <section className="py-16 px-4 sm:px-6 lg:px-8 max-w-3xl mx-auto">
              <div className="bg-white rounded-2xl p-6 sm:p-8 border border-slate-300 shadow-xl text-slate-900">
                <h3 className="text-xl font-extrabold text-slate-900 mb-1">{siteConfig?.contact?.heading || 'Have Questions? Contact EaseLand Admin'}</h3>
                <p className="text-xs text-slate-600 font-medium mb-6">{siteConfig?.contact?.subheading || 'Website inquiries, platform feedback, or support assistance.'}</p>

                {generalContactSubmitted && generalContactReceipt ? (
                  <div className="bg-emerald-50/70 border border-emerald-200 rounded-2xl p-5 sm:p-6 text-slate-900 space-y-5">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-emerald-200/80 pb-4">
                      <div className="flex items-start gap-3">
                        <div className="w-10 h-10 rounded-xl bg-emerald-100 text-emerald-700 flex items-center justify-center shrink-0">
                          <CheckCircle2 className="w-6 h-6" />
                        </div>
                        <div>
                          <div className="flex items-center gap-2 flex-wrap">
                            <h4 className="text-base font-extrabold text-emerald-950">
                              {generalContactReceipt.mailNotification?.ok
                                ? 'Formatted Inquiry Emailed to EaseLand!'
                                : 'Formatted Inquiry Saved — Send on WhatsApp'}
                            </h4>
                            <span className="px-2 py-0.5 rounded-full bg-slate-900 text-amber-300 text-[10px] font-black tracking-wider">
                              {generalContactReceipt.inquiryId}
                            </span>
                          </div>
                          <p className="text-xs text-emerald-900/90 mt-0.5 font-medium">
                            {generalContactReceipt.mailNotification?.ok
                              ? 'Your formatted message was delivered to EaseLand Mail & CRM. You can also send it directly to EaseLand WhatsApp below.'
                              : 'Your inquiry was saved to EaseLand CRM. Click below to send this formatted message straight to EaseLand WhatsApp.'}
                          </p>
                        </div>
                      </div>
                    </div>

                    {/* CLEAN FORMATTED MESSAGE PREVIEW CARD */}
                    <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
                      <div className="bg-slate-900 text-white px-4 py-2.5 flex items-center justify-between">
                        <span className="text-[11px] font-black uppercase tracking-wider text-amber-300">
                          Formatted Inquiry Summary
                        </span>
                        <span className="text-[10px] font-semibold text-slate-300">
                          {formatInquiryTimestamp(generalContactReceipt.inquiry?.createdAt)}
                        </span>
                      </div>
                      <div className="p-4 text-xs space-y-2.5">
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pb-2.5 border-b border-slate-100">
                          <div>
                            <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">From</span>
                            <span className="font-extrabold text-slate-900">{generalContactReceipt.inquiry?.name}</span>
                          </div>
                          <div>
                            <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">Email</span>
                            <span className="font-bold text-slate-800">{generalContactReceipt.inquiry?.email}</span>
                          </div>
                          {generalContactReceipt.inquiry?.phone && (
                            <div>
                              <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">Mobile / WhatsApp</span>
                              <span className="font-bold text-slate-800">{generalContactReceipt.inquiry.phone}</span>
                            </div>
                          )}
                          <div>
                            <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">Subject</span>
                            <span className="font-extrabold text-slate-900">{generalContactReceipt.inquiry?.subject}</span>
                          </div>
                        </div>
                        <div>
                          <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block mb-1">Message</span>
                          <p className="text-slate-700 font-medium whitespace-pre-line leading-relaxed bg-slate-50 rounded-lg p-3 border border-slate-100">
                            {generalContactReceipt.inquiry?.message}
                          </p>
                        </div>
                      </div>
                    </div>

                    {/* ACTION ROW: SEND ON WHATSAPP + COPY + NEW INQUIRY */}
                    <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
                      <a
                        href={generalContactReceipt.whatsappUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="flex-1 bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold text-xs py-3.5 px-5 rounded-xl shadow-md flex items-center justify-center gap-2 transition-all"
                      >
                        <MessageCircle className="w-4 h-4 fill-current" />
                        <span>Send Formatted Inquiry to WhatsApp →</span>
                      </a>

                      <button
                        type="button"
                        onClick={handleCopyFormattedContact}
                        className="px-4 py-3.5 bg-white hover:bg-slate-50 text-slate-800 font-extrabold text-xs rounded-xl border border-slate-300 flex items-center justify-center gap-1.5 transition-all cursor-pointer"
                      >
                        {generalContactCopied ? <Check className="w-4 h-4 text-emerald-600" /> : <Copy className="w-4 h-4 text-slate-500" />}
                        <span>{generalContactCopied ? 'Copied!' : 'Copy Text'}</span>
                      </button>

                      <button
                        type="button"
                        onClick={handleResetGeneralContact}
                        className="px-4 py-3.5 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-xs rounded-xl transition-all cursor-pointer"
                      >
                        New Message
                      </button>
                    </div>
                  </div>
                ) : (
                  <form onSubmit={handleGeneralContactSubmit} className="space-y-4">
                    {generalContactError && (
                      <div className="p-3 bg-red-50 border border-red-200 text-red-700 text-xs font-bold rounded-xl flex items-center gap-2">
                        <AlertTriangle className="w-4 h-4 shrink-0" />
                        <span>{generalContactError}</span>
                      </div>
                    )}

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div>
                        <label className="block text-xs font-bold text-slate-700 mb-1">Your Name</label>
                        <input
                          type="text"
                          required
                          placeholder="Enter Your Name"
                          value={generalContact.name}
                          onChange={(e) => setGeneralContact({ ...generalContact, name: e.target.value })}
                          className="w-full p-3 bg-gray-50 border border-gray-300 rounded-xl text-xs font-bold text-slate-900 focus:bg-white focus:ring-2 focus:ring-amber-400 focus:outline-none"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-bold text-slate-700 mb-1">Email Address</label>
                        <input
                          type="email"
                          required
                          placeholder="Enter Your Email Address"
                          value={generalContact.email}
                          onChange={(e) => setGeneralContact({ ...generalContact, email: e.target.value })}
                          className="w-full p-3 bg-gray-50 border border-gray-300 rounded-xl text-xs font-bold text-slate-900 focus:bg-white focus:ring-2 focus:ring-amber-400 focus:outline-none"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div>
                        <label className="block text-xs font-bold text-slate-700 mb-1">Subject</label>
                        <input
                          type="text"
                          required
                          placeholder="Inquiry about platform verification"
                          value={generalContact.subject}
                          onChange={(e) => setGeneralContact({ ...generalContact, subject: e.target.value })}
                          className="w-full p-3 bg-gray-50 border border-gray-300 rounded-xl text-xs font-bold text-slate-900 focus:bg-white focus:ring-2 focus:ring-amber-400 focus:outline-none"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-bold text-slate-700 mb-1">
                          Phone / WhatsApp <span className="text-slate-400 font-normal">(Optional)</span>
                        </label>
                        <div className="relative">
                          <Phone className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-3.5" />
                          <input
                            type="tel"
                            placeholder="10-digit mobile number"
                            value={generalContact.phone}
                            onChange={(e) => setGeneralContact({ ...generalContact, phone: e.target.value })}
                            className="w-full pl-8 pr-3 py-3 bg-gray-50 border border-gray-300 rounded-xl text-xs font-bold text-slate-900 focus:bg-white focus:ring-2 focus:ring-amber-400 focus:outline-none"
                          />
                        </div>
                      </div>
                    </div>

                    <div>
                      <label className="block text-xs font-bold text-slate-700 mb-1">Message</label>
                      <textarea
                        rows={3}
                        required
                        placeholder="Enter your message here..."
                        value={generalContact.message}
                        onChange={(e) => setGeneralContact({ ...generalContact, message: e.target.value })}
                        className="w-full p-3 bg-gray-50 border border-gray-300 rounded-xl text-xs font-bold text-slate-900 focus:bg-white focus:ring-2 focus:ring-amber-400 focus:outline-none resize-none"
                      ></textarea>
                    </div>

                    <button
                      type="submit"
                      disabled={generalContactLoading}
                      className="w-full bg-metallic-gold hover:bg-amber-400 text-slate-950 font-extrabold text-sm py-3.5 rounded-xl shadow-lg flex items-center justify-center gap-2 transition-all border border-amber-300 cursor-pointer disabled:opacity-60"
                    >
                      <Send className="w-4 h-4 text-slate-950" />
                      <span>{generalContactLoading ? 'Formatting & Sending to Mail...' : 'Send Message to Mail & WhatsApp'}</span>
                    </button>
                  </form>
                )}
              </div>
            </section>

            {/* STRATEGIC REGIONAL INVESTMENT HUBS (GEO & SEO CORRIDORS) */}
            <RegionalHubsSection onSelectCity={handleCitySelect} onSelectCategory={handleCategorySelect} />
          </div>
        )}

        <Suspense fallback={null}>
        {/* PAGE 2: PRIMARY MARKETPLACE SEARCH & MAP DISCOVERY (BLOCK 17) */}
        {(activePage === 'map' || activePage === 'properties') && (
          <PropertiesSearchPage
            initialFilters={filters}
            onNavigateToProperty={(pId) => changeActivePage('property-detail', pId)}
            onOpenAuthModal={() => {
              setAuthIntent('login');
              setIsAuthModalOpen(true);
            }}
            onPropertyPreviewChange={setIsMapPropertyPopupOpen}
          />
        )}

        {/* PAGE 3: PUBLIC PROPERTY DETAIL PAGE (BLOCK 15) */}
        {activePage === 'property-detail' && (
          <PropertyDetailPage
            propertyId={activePropertyId || selectedProperty?.propertyId || selectedProperty?.id}
            onNavigateHome={() => changeActivePage('home')}
            onNavigateMap={(navFilters, targetProperty) => {
              if (targetProperty) {
                setSelectedProperty(targetProperty);
                setActivePropertyId(targetProperty.propertyId || targetProperty.id);
              }
              changeActivePage('map', navFilters || (targetProperty ? { viewMode: 'map', focusedPropertyId: targetProperty?.propertyId || targetProperty?.id } : null));
            }}
          />
        )}

        {/* INFORMATIONAL PAGES */}
        {activePage === 'buy' && <BuyInfoPage onExploreClick={(targetFilter) => changeActivePage('map', targetFilter || { purpose: 'SALE' })} />}
        {activePage === 'rent' && <RentInfoPage onExploreClick={(targetFilter) => changeActivePage('map', targetFilter || { purpose: 'RENT' })} />}
        {activePage === 'sell' && <SellInfoPage onPostPropertyClick={handlePostPropertyClick} />}

        {/* PRIVACY POLICY PAGE */}
        {(activePage === 'privacy-policy' || activePage === 'privacy') && (
          <PrivacyPolicyPage onBackToHome={() => changeActivePage('home')} />
        )}

        {/* WIZARD & DASHBOARDS */}
        {activePage === 'post-property' && (
          <PostPropertyWizard
            resumePropertyId={editingPropertyId}
            onComplete={() => {
              setEditingPropertyId(null);
              try { sessionStorage.removeItem('easeland_editing_property'); } catch (e) {}
              changeActivePage('dashboard');
            }}
            onCancel={() => {
              setEditingPropertyId(null);
              try { sessionStorage.removeItem('easeland_editing_property'); } catch (e) {}
              changeActivePage('dashboard');
            }}
            onGoToAccountSettings={() => {
              setEditingPropertyId(null);
              try { sessionStorage.removeItem('easeland_editing_property'); } catch (e) {}
              navigateToAccountSettings('dashboard');
            }}
          />
        )}

        {activePage === 'admin' && <AdminPortal onNavigate={(page) => changeActivePage(page)} />}

        {/* EASELAND CRM STUDIO & ENTERPRISE SUITE */}
        {activePage === 'crm' && (
          <EaseLandCRM
            currentUser={currentUser}
            authLoading={authLoading}
            onReturnToAdmin={() => changeActivePage('admin')}
            onNavigateToMarketplace={() => changeActivePage('home')}
            onNavigateToDashboard={() => changeActivePage('dashboard')}
            onNavigateToLogin={() => setIsAuthModalOpen(true)}
          />
        )}

        {/* USER DASHBOARD (COVERING ALL 7 BLOCKS) */}
        {activePage === 'dashboard' && (
          <UserDashboard
            user={currentUser}
            initialTab={dashboardTab}
            tabKey={dashboardTabKey}
            onTabChange={(newTab) => {
              setDashboardTab(newTab);
            }}
            properties={properties}
            wishlist={wishlistProperties}
            onWishlistToggle={handleWishlistToggle}
            onNavigate={(page, propId) => changeActivePage(page, propId)}
            onPostProperty={handlePostPropertyClick}
            onOpenSecuritySettings={() => openProfileSettings('security')}
          />
        )}
        </Suspense>

        {/* WISHLIST VIEW */}
        {activePage === 'wishlist' && (
          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-12 min-h-[calc(100dvh-4rem)] sm:min-h-[calc(100dvh-5rem)] flex-1 flex flex-col w-full page-viewport-fill">
            <h2 className="text-xl sm:text-2xl font-extrabold text-brand-charcoal mb-4 sm:mb-6">My Saved Wishlist Properties ({wishlistProperties.length})</h2>
            {wishlistProperties.length === 0 ? (
              <div className="flex-1 flex flex-col items-center justify-center text-center py-12 sm:py-16 px-4 bg-white rounded-2xl border border-gray-200 text-gray-500 shadow-sm w-full my-auto">
                <Heart className="w-12 h-12 text-gray-300 mx-auto mb-3" />
                <h3 className="text-base font-bold text-brand-charcoal">No saved properties yet</h3>
                <p className="text-xs text-gray-400 mt-1 max-w-sm mx-auto">Explore verified properties on our interactive map and tap the heart icon to save your favorites.</p>
                <button onClick={() => changeActivePage('map')} className="mt-5 bg-brand-yellow hover:bg-brand-yellowHover text-brand-charcoal font-extrabold text-xs px-5 py-3 rounded-xl shadow-md border border-yellow-400/40 transition-all">
                  Explore Map to Save Properties
                </button>
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6">
                {wishlistProperties.map((prop) => {
                  const pId = prop.propertyId || prop.id;
                  const firstPhoto = getFirstUploadedImage(prop);
                  return (
                    <div key={pId} className="bg-white rounded-2xl border border-gray-200 overflow-hidden shadow-sm hover:shadow-md transition-shadow flex flex-col justify-between">
                      <div>
                        <div className="relative h-48 w-full bg-gray-100">
                          <img
                            src={firstPhoto}
                            alt={prop.title}
                            onError={(e) => {
                              e.target.onerror = null;
                              e.target.src = getCategoryFallbackImage(prop);
                            }}
                            className="w-full h-full object-cover"
                          />
                          <span className="absolute top-3 left-3 bg-slate-900/90 text-white text-[11px] font-extrabold px-2.5 py-1 rounded-full uppercase border border-slate-700">
                            {prop.propertyType || prop.type || 'Property'}
                          </span>
                          <button
                            onClick={async (e) => {
                              e.stopPropagation();
                              await removeWishlistProperty(currentUser?.uid, pId);
                              refreshWishlist();
                            }}
                            className="absolute top-3 right-3 p-2 bg-white/90 hover:bg-white text-rose-500 rounded-full shadow-md transition-all border border-gray-100"
                            title="Remove from Wishlist"
                          >
                            <Heart className="w-4 h-4 fill-rose-500" />
                          </button>
                        </div>
                        <div className="p-5">
                          <span className="text-xs text-brand-yellow font-extrabold uppercase tracking-wider block mb-1">
                            {prop.purpose === 'RENT' ? 'For Rent' : 'For Sale'} • Ref: {prop.referenceId || `EL-PROP-${pId}`}
                          </span>
                          <h3 className="text-base font-extrabold text-slate-900 line-clamp-1">{prop.title}</h3>
                          <p className="text-xs text-gray-500 mt-1 flex items-center gap-1 font-medium">
                            <MapPin className="w-3.5 h-3.5 text-gray-400 shrink-0" />
                            <span>{prop.location?.locality || prop.location?.city || prop.location?.district || 'India'}, {prop.location?.state || ''}</span>
                          </p>
                          <div className="mt-4 pt-3 border-t border-gray-100 flex items-center justify-between">
                            <div>
                              <span className="text-[10px] text-gray-400 block font-bold uppercase">Listed Price</span>
                              <span className="text-base font-extrabold text-emerald-700">{prop.priceDisplay || `Rs. ${prop.price}`}</span>
                            </div>
                            <span className="text-xs font-bold text-slate-700">{prop.areaDisplay || (prop.area ? `${prop.area} sq ft` : '')}</span>
                          </div>
                        </div>
                      </div>
                      <div className="p-4 bg-gray-50 border-t border-gray-100 flex gap-2">
                        <button
                          onClick={() => changeActivePage('property-detail', pId)}
                          className="w-full bg-slate-900 hover:bg-slate-800 text-white font-extrabold text-xs py-2.5 rounded-xl transition-all flex items-center justify-center gap-1"
                        >
                          <span>View Property Details</span>
                          <ChevronRight className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

      </main>

      {/* AUTH MODAL */}
      <AuthModal
        isOpen={isAuthModalOpen}
        onClose={() => setIsAuthModalOpen(false)}
        onAuthSuccess={handleAuthSuccess}
        initialIntent={authIntent}
      />

      {/* FOOTER (Hidden on Map, Admin Portal & CRM Studio for clean full height canvas) */}
      {activePage !== 'map' && activePage !== 'admin' && activePage !== 'crm' && (
        <footer className="bg-brand-charcoal text-white pt-12 pb-8 border-t border-white/10 mt-auto">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
            <div className="grid grid-cols-1 md:grid-cols-4 gap-8 mb-8 pb-8 border-b border-white/10 text-xs">
              <div>
                <div className="flex items-center gap-3 mb-3">
                  <img
                    src={siteConfig?.navbar?.logoEmblemUrl || siteConfig?.branding?.emblemUrl || siteConfig?.branding?.logoUrl || "/easeland_emblem.svg"}
                    alt="EaseLand Logo"
                    className="h-10 sm:h-11 w-auto object-contain select-none"
                    loading="eager"
                    decoding="async"
                  />
                <div>
                  <span className="text-xl font-extrabold tracking-tight text-white font-sans">
                    Ease<span className="text-brand-yellow">Land</span>
                  </span>
                  <span className="block text-[9px] uppercase tracking-widest text-gray-400 font-semibold">
                    Direct Property Platform
                  </span>
                </div>
              </div>
              <p className="text-gray-400 leading-relaxed font-medium">
                {(() => {
                  const tag = siteConfig?.footer?.tagline;
                  if (!tag || tag.includes('Zero brokerage') || tag.includes('zero brokerage') || tag.includes('precise plot boundaries') || tag.includes("premier property discovery")) {
                    return 'Discover verified plots, homes, villas, and farmlands across India with interactive satellite map boundaries and direct owner connections.';
                  }
                  return tag;
                })()}
              </p>
            </div>

            <div>
              <h4 className="font-extrabold text-brand-yellow uppercase tracking-wider mb-3">Explore</h4>
              <ul className="space-y-2 text-gray-300 font-semibold">
                <li><a href="/buy" onClick={(e) => { if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) { e.preventDefault(); changeActivePage('buy'); } }} className="hover:text-white">Buy Property Info</a></li>
                <li><a href="/rent" onClick={(e) => { if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) { e.preventDefault(); changeActivePage('rent'); } }} className="hover:text-white">Rent Property Info</a></li>
                <li><a href="/sell" onClick={(e) => { if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) { e.preventDefault(); changeActivePage('sell'); } }} className="hover:text-white">Sell Property Info</a></li>
                <li><a href="/properties" onClick={(e) => { if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) { e.preventDefault(); changeActivePage('map', { clean: true }); } }} className="hover:text-white">Explore Universal Map</a></li>
              </ul>
            </div>

            <div>
              <h4 className="font-extrabold text-brand-yellow uppercase tracking-wider mb-3">For Owners</h4>
              <ul className="space-y-2 text-gray-300 font-semibold">
                <li><button onClick={handlePostPropertyClick} className="hover:text-white">Post Free Listing</button></li>
                <li><a href="/sell" onClick={(e) => { if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) { e.preventDefault(); changeActivePage('sell'); } }} className="hover:text-white">Verification Process</a></li>
              </ul>
            </div>

            <div>
              <h4 className="font-extrabold text-brand-yellow uppercase tracking-wider mb-3">Legal & Support</h4>
              <ul className="space-y-2.5 text-gray-300 text-xs">
                <li>
                  <a
                    href="/privacy-policy"
                    onClick={(e) => { if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) { e.preventDefault(); changeActivePage('privacy-policy'); } }}
                    className="inline-flex items-center gap-1.5 hover:text-white font-bold text-brand-yellow underline cursor-pointer"
                  >
                    <ShieldCheck className="w-3.5 h-3.5 text-brand-yellow shrink-0" />
                    <span>Privacy Policy</span>
                  </a>
                </li>
                <li className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                  <a
                    href={getEaselandTelHref(siteConfig?.footer?.supportPhone)}
                    className="inline-flex items-center gap-1.5 hover:text-white font-semibold transition-colors"
                    aria-label="Call EaseLand Support"
                  >
                    <Phone className="w-3.5 h-3.5 text-brand-yellow shrink-0" />
                    <span className="underline">{formatEaselandFooterPhoneDisplay(siteConfig?.footer?.supportPhone)}</span>
                  </a>
                  <a
                    href={getEaselandWhatsAppHref('Hello EaseLand Team, I need assistance on EaseLand.', siteConfig?.footer?.supportPhone)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 hover:text-emerald-300 font-semibold transition-colors"
                    aria-label="WhatsApp EaseLand Support"
                  >
                    <MessageCircle className="w-3.5 h-3.5 text-[#25D366] shrink-0" />
                    <span className="underline">WhatsApp</span>
                  </a>
                </li>
                <li>
                  <a
                    href={`mailto:${siteConfig?.footer?.supportEmail || 'support@easeland.in'}`}
                    className="inline-flex items-center gap-1.5 hover:text-white font-semibold transition-colors"
                    aria-label="Email EaseLand Support"
                  >
                    <Mail className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                    <span className="underline">{siteConfig?.footer?.supportEmail || 'support@easeland.in'}</span>
                  </a>
                </li>
              </ul>
            </div>
          </div>

          {((siteConfig?.footer?.socialFacebook ?? 'https://www.facebook.com/easeland.in') || (siteConfig?.footer?.socialInstagram ?? 'https://www.instagram.com/easeland.in')) && (
            <div className="flex items-center justify-center gap-6 mb-4 text-xs font-bold text-gray-400">
              {(siteConfig?.footer?.socialFacebook || 'https://www.facebook.com/easeland.in') && (
                <a
                  href={siteConfig?.footer?.socialFacebook || 'https://www.facebook.com/easeland.in'}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-2 hover:text-white transition-colors"
                  aria-label="EaseLand on Facebook"
                >
                  <Facebook className="w-4 h-4 text-[#1877F2]" />
                  <span>Facebook</span>
                </a>
              )}
              {(siteConfig?.footer?.socialInstagram || 'https://www.instagram.com/easeland.in') && (
                <a
                  href={siteConfig?.footer?.socialInstagram || 'https://www.instagram.com/easeland.in'}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-2 hover:text-white transition-colors"
                  aria-label="EaseLand on Instagram"
                >
                  <Instagram className="w-4 h-4 text-[#E1306C]" />
                  <span>Instagram</span>
                </a>
              )}
            </div>
          )}

          <div className="text-center text-[11px] text-gray-500 font-semibold">
            {siteConfig?.footer?.copyrightText || '© 2026 EaseLand Platform India Private Limited. All Rights Reserved.'}
          </div>
        </div>
      </footer>
      )}

      {/* MANDATORY PROFILE COMPLETION MODAL FOR MOBILE NUMBER SIGNUP */}
      <MandatoryProfileModal
        isOpen={Boolean(authUser && isProfileIncomplete)}
        onComplete={() => {
          setProfileRefreshTick((prev) => prev + 1);
        }}
      />

      {/* PROFILE & SECURITY SETTINGS MODAL */}
      <ProfileSettingsModal
        isOpen={isProfileModalOpen}
        onClose={() => setIsProfileModalOpen(false)}
        onUserUpdated={() => setIsProfileWarningOpen(false)}
        initialTab={profileModalInitialTab}
      />

      {/* INCOMPLETE PROFILE CRITERIA WARNING MODAL FOR POST PROPERTY */}
      {isProfileWarningOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-brand-charcoal/80 backdrop-blur-sm animate-in fade-in">
          <div className="bg-white w-full max-w-md rounded-2xl shadow-2xl border border-amber-200 overflow-hidden space-y-5 p-6">
            <div className="flex items-center justify-between pb-3 border-b border-gray-100">
              <div className="flex items-center gap-2.5">
                <div className="w-10 h-10 rounded-xl bg-amber-100 text-amber-700 flex items-center justify-center font-black">
                  <AlertTriangle className="w-5 h-5 text-amber-600" />
                </div>
                <div>
                  <h3 className="font-extrabold text-base text-brand-charcoal">Profile Criteria Required</h3>
                  <span className="text-xs text-amber-700 font-semibold">Account Setup Incomplete</span>
                </div>
              </div>
              <button
                onClick={() => setIsProfileWarningOpen(false)}
                className="text-gray-400 hover:text-gray-600 p-1 rounded-lg"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <p className="text-xs text-gray-600 leading-relaxed font-medium">
              Before posting a property listing on EaseLand, all 4 Account &amp; Profile fields must be completed. Please fill out the missing required fields below:
            </p>

            <div className="bg-amber-50/80 rounded-xl p-4 border border-amber-200 space-y-2">
              <span className="text-[11px] font-black text-amber-900 uppercase tracking-wider block">
                Missing Required Fields ({incompleteProfileFields.length}):
              </span>
              <ul className="space-y-1.5">
                {incompleteProfileFields.map((fieldLabel) => (
                  <li key={fieldLabel} className="text-xs font-extrabold text-amber-800 flex items-center gap-2">
                    <span className="w-2 h-2 rounded-full bg-amber-500 shrink-0"></span>
                    <span>{fieldLabel}</span>
                  </li>
                ))}
              </ul>
            </div>

            <div className="space-y-3 pt-3">
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => navigateToAccountSettings('dashboard')}
                  className="flex-1 bg-brand-charcoal hover:bg-black text-white font-extrabold text-xs py-3.5 px-4 rounded-xl shadow-md flex items-center justify-center gap-2 transition-all cursor-pointer"
                  title="Redirect to Account & Profile Settings in Dashboard"
                >
                  <Settings className="w-4 h-4 text-brand-yellow" />
                  <span>Fill Account Settings</span>
                </button>
                <button
                  type="button"
                  onClick={() => setIsProfileWarningOpen(false)}
                  className="px-5 py-3.5 bg-gray-100 hover:bg-gray-200 text-gray-700 font-extrabold text-xs rounded-xl transition-all text-center cursor-pointer"
                >
                  Cancel
                </button>
              </div>

              <div className="text-center pt-0.5">
                <button
                  type="button"
                  onClick={() => navigateToAccountSettings('popup')}
                  className="text-[11px] font-bold text-amber-800 hover:text-amber-950 hover:underline inline-flex items-center gap-1.5 cursor-pointer"
                  title="Quick Fill Required Details via Profile Popup Modal"
                >
                  <User className="w-3.5 h-3.5 text-amber-600" />
                  <span>Prefer a quick popup instead? Click here</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TWO FACTOR OTP VERIFICATION MODAL */}
      <TwoFactorModal
        isOpen={!!pending2FASession}
        userEmail={pending2FASession?.email || ''}
        userPhone={pending2FASession?.phone || ''}
        totpSecret={pending2FASession?.twoFactorType === 'EMAIL' ? null : (pending2FASession?.totpSecret || pending2FASession?.profile?.security?.totpSecret || null)}
        twoFactorType={pending2FASession?.twoFactorType || pending2FASession?.profile?.security?.twoFactorType || 'AUTHENTICATOR_APP'}
        onVerifySuccess={() => {
          complete2FASession();
          changeActivePage('home');
        }}
        onClose={cancel2FASession}
      />

      {/* FIRST-PARTY AUTH ACTION MODAL (PASSWORD RESET & EMAIL VERIFICATION) */}
      <AuthActionModal
        actionState={authActionState}
        onClose={() => setAuthActionState(null)}
        onOpenLogin={() => setIsAuthModalOpen(true)}
        onVerificationSuccess={() => window.dispatchEvent(new Event('easeland-user-profile-updated'))}
      />

      {/* ENGAGEMENT VISITOR LEAD POPUP MODAL (SUPPRESSED DURING LOGIN / REGISTER / 2FA / ONBOARDING) */}
      <VisitorLeadModal
        currentUser={currentUser}
        isAuthFlowActive={Boolean(authLoading || isAuthModalOpen || pending2FASession || authActionState || (authUser && isProfileIncomplete))}
      />

      {/* SCROLL TO TOP ARROW HEAD BUTTON (Hidden on Map Page & Post-Property Wizard to avoid CTA collision) */}
      {activePage !== 'map' && activePage !== 'properties' && activePage !== 'post-property' && (
        <button
          id="scroll-to-top-btn"
          onClick={scrollToTop}
          aria-label="Scroll to top of current page"
          title="Scroll to top of page"
          className={`fixed ${(activePage === 'admin' || activePage === 'crm') ? 'bottom-5' : (isHighEndEdgeDevice ? 'bottom-24' : 'bottom-20')} sm:bottom-6 right-4 sm:right-6 z-40 w-9 h-9 sm:w-10 sm:h-10 rounded-xl bg-gradient-to-tr from-amber-500 via-amber-400 to-yellow-300 hover:from-amber-400 hover:to-yellow-200 text-slate-950 shadow-lg shadow-amber-500/25 hover:shadow-amber-500/40 border border-amber-200/90 flex items-center justify-center transition-all duration-300 transform group cursor-pointer ${
            showScrollTop
              ? 'opacity-100 translate-y-0 scale-100 pointer-events-auto'
              : 'opacity-0 translate-y-8 scale-75 pointer-events-none'
          }`}
        >
          <ChevronUp className="w-4 h-4 sm:w-5 sm:h-5 stroke-[2.5] group-hover:-translate-y-0.5 transition-transform duration-200" />
        </button>
      )}

      {/* MOBILE PWA BOTTOM APP BAR (Hidden on desktop md:flex, and hidden in wizard/property-detail/admin/crm or full-screen map property preview) */}
      {activePage !== 'post-property' && activePage !== 'property-detail' && activePage !== 'admin' && activePage !== 'crm' && !((activePage === 'map' || activePage === 'properties') && isMapPropertyPopupOpen) && (
        <nav
          aria-label="Mobile Bottom App Bar"
          className={`md:hidden fixed bottom-0 left-0 right-0 z-40 bg-white/95 backdrop-blur-xl border-t border-slate-200/90 shadow-[0_-4px_20px_rgba(0,0,0,0.06)] px-2 transition-all flex items-center justify-around mobile-bottom-nav-edge ${
            isHighEndEdgeDevice
              ? 'py-2 pb-[max(1.15rem,calc(0.65rem+env(safe-area-inset-bottom)))] min-h-[4.15rem]'
              : 'py-1.5 pb-[calc(0.45rem+env(safe-area-inset-bottom))]'
          }`}
        >
          {/* HOME */}
          <button
            onClick={() => changeActivePage('home')}
            className={`flex flex-col items-center justify-center py-1 px-3 rounded-xl transition-all cursor-pointer mobile-nav-btn ${
              activePage === 'home' ? 'text-amber-600 font-black' : 'text-slate-500 hover:text-slate-800 font-semibold'
            }`}
          >
            <Building2 className={`w-5 h-5 ${activePage === 'home' ? 'stroke-[2.5] text-amber-500' : 'text-slate-500'}`} />
            <span className="text-[10px] mt-0.5 tracking-tight mobile-nav-label">Home</span>
          </button>

          {/* EXPLORE / MAP */}
          <button
            onClick={() => changeActivePage('map')}
            className={`flex flex-col items-center justify-center py-1 px-3 rounded-xl transition-all cursor-pointer mobile-nav-btn ${
              activePage === 'map' || activePage === 'properties' ? 'text-amber-600 font-black' : 'text-slate-500 hover:text-slate-800 font-semibold'
            }`}
          >
            <Search className={`w-5 h-5 ${activePage === 'map' || activePage === 'properties' ? 'stroke-[2.5] text-amber-500' : 'text-slate-500'}`} />
            <span className="text-[10px] mt-0.5 tracking-tight mobile-nav-label">Explore</span>
          </button>

          {/* POST (+ CTA) */}
          <button
            onClick={handlePostPropertyClick}
            className="flex flex-col items-center justify-center -mt-3.5 group cursor-pointer mobile-nav-btn mobile-nav-post-btn"
            aria-label="Post Property"
          >
            <div className="w-12 h-12 rounded-full bg-gradient-to-tr from-amber-500 to-amber-300 text-slate-950 flex items-center justify-center shadow-lg shadow-amber-500/35 border-2 border-white group-active:scale-95 transition-transform">
              <PlusCircle className="w-6 h-6 stroke-[2.5]" />
            </div>
            <span className="text-[10px] font-black text-slate-900 mt-0.5 mobile-nav-label">Post</span>
          </button>

          {/* SAVED WISHLIST */}
          <button
            onClick={() => changeActivePage('wishlist')}
            className={`relative flex flex-col items-center justify-center py-1 px-3 rounded-xl transition-all cursor-pointer mobile-nav-btn ${
              activePage === 'wishlist' ? 'text-amber-600 font-black' : 'text-slate-500 hover:text-slate-800 font-semibold'
            }`}
          >
            <div className="relative">
              <Heart className={`w-5 h-5 ${activePage === 'wishlist' ? 'fill-current text-rose-500' : 'text-slate-500'}`} />
              {wishlistCount > 0 && (
                <span className="absolute -top-1.5 -right-2 bg-rose-500 text-white text-[9px] font-black w-4 h-4 rounded-full flex items-center justify-center shadow-sm">
                  {wishlistCount}
                </span>
              )}
            </div>
            <span className="text-[10px] mt-0.5 tracking-tight mobile-nav-label">Saved</span>
          </button>

          {/* DASHBOARD / ACCOUNT */}
          <button
            onClick={() => {
              if (currentUser) {
                changeActivePage('dashboard');
              } else {
                setAuthIntent(null);
                setIsAuthModalOpen(true);
              }
            }}
            className={`flex flex-col items-center justify-center py-1 px-3 rounded-xl transition-all cursor-pointer mobile-nav-btn ${
              activePage === 'dashboard' ? 'text-amber-600 font-black' : 'text-slate-500 hover:text-slate-800 font-semibold'
            }`}
          >
            <User className={`w-5 h-5 ${activePage === 'dashboard' ? 'stroke-[2.5] text-amber-500' : 'text-slate-500'}`} />
            <span className="text-[10px] mt-0.5 tracking-tight mobile-nav-label">{currentUser ? 'Account' : 'Login'}</span>
          </button>
        </nav>
      )}

    </div>
  );
}
