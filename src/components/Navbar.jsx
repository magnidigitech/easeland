import React, { useState, useEffect, useRef } from 'react';
import { Building2, Heart, PlusCircle, User, ShieldCheck, LogOut, Settings, Briefcase, Search, Key, Tag, Sparkles, CheckCircle2, ArrowRight, Download, X } from 'lucide-react';
import { mockApi } from '../services/mockApi';
import { promptPwaInstall, isPwaInstalled, isIOSDevice, hasDeferredPrompt, subscribeToPwaStateChange } from '../utils/pwaManager';
import HeroSearch from './HeroSearch';

export default function Navbar({ activePage, setActivePage, wishlistCount, user, onLoginClick, onLogoutClick, onPostPropertyClick, onOpenProfileSettings, onPwaSearch, initialSearchState = null }) {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [pwaSearchOpen, setPwaSearchOpen] = useState(false);
  const [siteConfig, setSiteConfig] = useState(mockApi.getSiteConfig());
  const [hoveredNav, setHoveredNav] = useState(null);
  const [canInstallPwa, setCanInstallPwa] = useState(false);
  const [isPwaRunning, setIsPwaRunning] = useState(() => isPwaInstalled());
  const drawerRef = useRef(null);

  // Auto-close mobile menu when scrolling past down it
  useEffect(() => {
    if (!mobileMenuOpen) return;

    const getScrollY = () => window.scrollY || window.pageYOffset || document.documentElement.scrollTop || 0;
    const openScrollY = getScrollY();
    let lowestScrollY = openScrollY;
    const openedAt = Date.now();

    const handleScroll = (e) => {
      // If scrolling inside the drawer itself, allow normal browsing of drawer content
      if (e && e.target && drawerRef.current && drawerRef.current.contains(e.target)) {
        return;
      }

      const currentScrollY = getScrollY();

      // During initial opening grace period (300ms), calibrate lowestScrollY and avoid false closures
      if (Date.now() - openedAt < 300) {
        lowestScrollY = currentScrollY;
        return;
      }

      if (currentScrollY < lowestScrollY) {
        lowestScrollY = currentScrollY;
      }

      // Close automatically when user scrolls down past the opening position (with 25px jitter buffer)
      if (currentScrollY > lowestScrollY + 25) {
        setMobileMenuOpen(false);
      }
    };

    window.addEventListener('scroll', handleScroll, { passive: true, capture: true });
    return () => {
      window.removeEventListener('scroll', handleScroll, { capture: true });
    };
  }, [mobileMenuOpen]);

  // Auto-close mobile menu and PWA search drawer on active page change
  useEffect(() => {
    setMobileMenuOpen(false);
    setPwaSearchOpen(false);
  }, [activePage]);

  useEffect(() => {
    const handleConfigUpdated = (e) => setSiteConfig(e.detail || mockApi.getSiteConfig());
    window.addEventListener('easeland-site-config-updated', handleConfigUpdated);
    return () => window.removeEventListener('easeland-site-config-updated', handleConfigUpdated);
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const syncInstallUi = (installed) => {
      setIsPwaRunning(installed);
      if (!installed && (hasDeferredPrompt() || isIOSDevice())) {
        setCanInstallPwa(true);
      } else if (installed) {
        setCanInstallPwa(false);
      }
    };
    const unsubscribePwa = subscribeToPwaStateChange(syncInstallUi);
    const handleInstallable = () => {
      if (!isPwaInstalled()) setCanInstallPwa(true);
    };
    window.addEventListener('easeland-pwa-installable', handleInstallable);
    return () => {
      unsubscribePwa();
      window.removeEventListener('easeland-pwa-installable', handleInstallable);
    };
  }, []);

  const handleInstallPwa = async () => {
    if (isIOSDevice()) {
      window.dispatchEvent(new CustomEvent('easeland-open-ios-install'));
      return;
    }
    const res = await promptPwaInstall();
    if (res.outcome === 'accepted') {
      setCanInstallPwa(false);
    }
  };

  return (
    <header className="sticky top-0 z-50 bg-white/95 backdrop-blur-xl text-slate-900 border-b border-slate-200 shadow-sm">
      <div className="max-w-[1600px] mx-auto px-4 sm:px-6 lg:px-8">
        <div className="flex items-center justify-between h-16 sm:h-20 gap-3 sm:gap-4">

          {/* LOGO - Returns Admin to Admin Studio or Users to Homepage */}
          <div
            onClick={() => setActivePage(user?.role === 'ADMIN' ? 'admin' : 'home')}
            className="flex items-center gap-2 sm:gap-2.5 cursor-pointer group select-none shrink-0"
          >
            <img
              src={siteConfig?.navbar?.logoEmblemUrl || siteConfig?.branding?.emblemUrl || siteConfig?.branding?.logoUrl || "/easeland_emblem.svg"}
              alt="EaseLand Logo"
              className="h-9 sm:h-11 w-auto object-contain group-hover:scale-105 transition-transform"
            />
            <div className="flex flex-col justify-center">
              <span className="text-xl sm:text-2xl font-black tracking-tight text-slate-900 font-sans leading-tight">
                {siteConfig?.navbar?.logoTextPrefix || (siteConfig?.overview?.siteName ? siteConfig.overview.siteName : 'Ease')}<span className="text-amber-500">{siteConfig?.navbar?.logoTextSuffix || (siteConfig?.overview?.siteName ? '' : 'Land')}</span>
              </span>
              <span className="hidden sm:block text-[10px] uppercase tracking-widest text-slate-500 font-semibold whitespace-nowrap">
                {user?.role === 'ADMIN' ? 'Admin Site Control Studio' : (siteConfig?.navbar?.logoSubtext || siteConfig?.branding?.brandTagline || 'Direct Property Platform')}
              </span>
            </div>
          </div>

          {/* DESKTOP NAVIGATION (BUY, RENT, SELL WITH BOUNCING ANIMATION & 360° ROTATING GLOW BEAM BORDERS) */}
          <nav className="hidden md:flex items-center gap-3 sm:gap-4 relative shrink-0">

            {/* BUY BUTTON (TEAL BODY WITH ROTATING NEON GOLD/AMBER GLOW BEAM & GENTLE BOUNCE) */}
            <div
              className={`relative p-[2.5px] rounded-xl overflow-hidden group shrink-0 shadow-md transition-transform duration-200 ${hoveredNav === 'buy' || activePage === 'buy' ? '' : 'animate-gentle-bounce'
                }`}
              onMouseEnter={() => setHoveredNav('buy')}
              onMouseLeave={() => setHoveredNav(null)}
            >
              {/* Continuous 360-degree Rotating Neon Amber Conic Glow Beam */}
              <div className="absolute -inset-[150%] animate-rotate-glow bg-[conic-gradient(from_0deg,transparent_0_200deg,#f59e0b_280deg,#fef08a_360deg)] opacity-100 blur-[1px]" />

              <a
                href="/buy"
                onClick={(e) => {
                  if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) {
                    e.preventDefault();
                    setActivePage('buy');
                  }
                }}
                className={`relative z-10 px-4 sm:px-5 py-2 sm:py-2.5 rounded-[10px] text-xs font-black tracking-widest transition-all duration-200 transform select-none flex items-center gap-1.5 no-underline ${activePage === 'buy'
                    ? 'bg-gradient-to-b from-teal-800 to-slate-950 text-amber-300 shadow-lg shadow-amber-500/40 scale-105 ring-1 ring-amber-400/60'
                    : 'bg-gradient-to-b from-teal-900 to-slate-950 text-white shadow-md hover:brightness-125 hover:scale-105 active:scale-95'
                  }`}
              >
                <Search className="w-3.5 h-3.5 stroke-[2.5] text-amber-400" />
                <span>{siteConfig?.navbar?.buyLabel || 'BUY'}</span>
              </a>

              {/* POP-UP CARD FOR BUY */}
              {hoveredNav === 'buy' && (
                <div className="absolute top-full left-1/2 -translate-x-1/2 mt-3 w-72 bg-white/95 backdrop-blur-xl rounded-2xl p-4 shadow-[0_20px_50px_rgba(245,158,11,0.25)] border border-amber-200 z-50 animate-in fade-in zoom-in-95 duration-200 pointer-events-none">
                  <div className="absolute -top-2 left-1/2 -translate-x-1/2 w-4 h-4 bg-white border-t border-l border-amber-200 rotate-45" />
                  <div className="relative z-10 space-y-2">
                    <div className="flex items-center gap-2 text-amber-700 font-extrabold text-xs">
                      <div className="p-1.5 rounded-lg bg-amber-100 text-amber-700">
                        <Search className="w-4 h-4 stroke-[2.5]" />
                      </div>
                      <span>Buy Verified Properties</span>
                    </div>
                    <p className="text-[11px] text-slate-600 leading-snug">
                      Explore 100% owner-verified plots, residential homes, and commercial lands.
                    </p>
                    <div className="pt-2 border-t border-amber-100 flex flex-wrap gap-1.5">
                      <span className="text-[10px] font-bold bg-amber-50 text-amber-800 px-2 py-0.5 rounded-md border border-amber-200 flex items-center gap-1">
                        <CheckCircle2 className="w-3 h-3 text-amber-500" /> 100% Verified
                      </span>
                      <span className="text-[10px] font-bold bg-amber-50 text-amber-800 px-2 py-0.5 rounded-md border border-amber-200 flex items-center gap-1">
                        <Sparkles className="w-3 h-3 text-amber-500" /> Land Verified
                      </span>
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* RENT BUTTON (ROYAL PURPLE BODY WITH ROTATING NEON CYAN GLOW BEAM & STAGGERED GENTLE BOUNCE) */}
            <div
              className={`relative p-[2.5px] rounded-xl overflow-hidden group shrink-0 shadow-md transition-transform duration-200 ${hoveredNav === 'rent' || activePage === 'rent' ? '' : 'animate-gentle-bounce-delay-1'
                }`}
              onMouseEnter={() => setHoveredNav('rent')}
              onMouseLeave={() => setHoveredNav(null)}
            >
              {/* Continuous 360-degree Rotating Neon Cyan Conic Glow Beam */}
              <div className="absolute -inset-[150%] animate-rotate-glow bg-[conic-gradient(from_0deg,transparent_0_200deg,#06b6d4_280deg,#67e8f9_360deg)] opacity-100 blur-[1px]" />

              <a
                href="/rent"
                onClick={(e) => {
                  if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) {
                    e.preventDefault();
                    setActivePage('rent');
                  }
                }}
                className={`relative z-10 px-4 sm:px-5 py-2 sm:py-2.5 rounded-[10px] text-xs font-black tracking-widest transition-all duration-200 transform select-none flex items-center gap-1.5 no-underline ${activePage === 'rent'
                    ? 'bg-gradient-to-b from-indigo-900 to-purple-950 text-cyan-300 shadow-lg shadow-cyan-500/40 scale-105 ring-1 ring-cyan-400/60'
                    : 'bg-gradient-to-b from-indigo-950 to-purple-950 text-white shadow-md hover:brightness-125 hover:scale-105 active:scale-95'
                  }`}
              >
                <Key className="w-3.5 h-3.5 stroke-[2.5] text-cyan-400" />
                <span>{siteConfig?.navbar?.rentLabel || 'RENT'}</span>
              </a>

              {/* POP-UP CARD FOR RENT */}
              {hoveredNav === 'rent' && (
                <div className="absolute top-full left-1/2 -translate-x-1/2 mt-3 w-72 bg-white/95 backdrop-blur-xl rounded-2xl p-4 shadow-[0_20px_50px_rgba(6,182,212,0.25)] border border-cyan-200 z-50 animate-in fade-in zoom-in-95 duration-200 pointer-events-none">
                  <div className="absolute -top-2 left-1/2 -translate-x-1/2 w-4 h-4 bg-white border-t border-l border-cyan-200 rotate-45" />
                  <div className="relative z-10 space-y-2">
                    <div className="flex items-center gap-2 text-cyan-700 font-extrabold text-xs">
                      <div className="p-1.5 rounded-lg bg-cyan-100 text-cyan-700">
                        <Key className="w-4 h-4 stroke-[2.5]" />
                      </div>
                      <span>Direct Tenant Rental Connect</span>
                    </div>
                    <p className="text-[11px] text-slate-600 leading-snug">
                      Find rental homes, villas, and farmland leases directly from property owners.
                    </p>
                    <div className="pt-2 border-t border-cyan-100 flex flex-wrap gap-1.5">
                      <span className="text-[10px] font-bold bg-cyan-50 text-cyan-800 px-2 py-0.5 rounded-md border border-cyan-200 flex items-center gap-1">
                        <CheckCircle2 className="w-3 h-3 text-cyan-500" /> Direct Agreement
                      </span>
                      <span className="text-[10px] font-bold bg-cyan-50 text-cyan-800 px-2 py-0.5 rounded-md border border-cyan-200 flex items-center gap-1">
                        <Sparkles className="w-3 h-3 text-cyan-500" /> Deposit Safe
                      </span>
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* SELL BUTTON (AMBER GOLD BODY WITH ROTATING NEON MAGENTA/ROSE GLOW BEAM & STAGGERED GENTLE BOUNCE) */}
            <div
              className={`relative p-[2.5px] rounded-xl overflow-hidden group shrink-0 shadow-md transition-transform duration-200 ${hoveredNav === 'sell' || activePage === 'sell' ? '' : 'animate-gentle-bounce-delay-2'
                }`}
              onMouseEnter={() => setHoveredNav('sell')}
              onMouseLeave={() => setHoveredNav(null)}
            >
              {/* Continuous 360-degree Rotating Neon Rose/Magenta Conic Glow Beam */}
              <div className="absolute -inset-[150%] animate-rotate-glow bg-[conic-gradient(from_0deg,transparent_0_200deg,#e11d48_280deg,#f472b6_360deg)] opacity-100 blur-[1px]" />

              <a
                href="/sell"
                onClick={(e) => {
                  if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) {
                    e.preventDefault();
                    setActivePage('sell');
                  }
                }}
                className={`relative z-10 px-4 sm:px-5 py-2 sm:py-2.5 rounded-[10px] text-xs font-black tracking-widest transition-all duration-200 transform select-none flex items-center gap-1.5 no-underline ${activePage === 'sell'
                    ? 'bg-gradient-to-b from-amber-400 to-amber-500 text-slate-950 shadow-lg shadow-rose-500/40 scale-105 ring-1 ring-rose-400/60'
                    : 'bg-gradient-to-b from-amber-400 to-amber-500 text-slate-950 shadow-md hover:brightness-110 hover:scale-105 active:scale-95'
                  }`}
              >
                <Tag className="w-3.5 h-3.5 stroke-[2.5] text-rose-950" />
                <span>{siteConfig?.navbar?.sellLabel || 'SELL'}</span>
              </a>

              {/* POP-UP CARD FOR SELL */}
              {hoveredNav === 'sell' && (
                <div className="absolute top-full left-1/2 -translate-x-1/2 mt-3 w-72 bg-white/95 backdrop-blur-xl rounded-2xl p-4 shadow-[0_20px_50px_rgba(225,29,72,0.25)] border border-rose-200 z-50 animate-in fade-in zoom-in-95 duration-200 pointer-events-none">
                  <div className="absolute -top-2 left-1/2 -translate-x-1/2 w-4 h-4 bg-white border-t border-l border-rose-200 rotate-45" />
                  <div className="relative z-10 space-y-2">
                    <div className="flex items-center gap-2 text-rose-700 font-extrabold text-xs">
                      <div className="p-1.5 rounded-lg bg-rose-100 text-rose-700">
                        <Tag className="w-4 h-4 stroke-[2.5]" />
                      </div>
                      <span>List Property Free</span>
                    </div>
                    <p className="text-[11px] text-slate-600 leading-snug">
                      Reach 50,000+ verified buyers across South India with premium listing visibility.
                    </p>
                    <div className="pt-2 border-t border-rose-100 flex flex-wrap gap-1.5">
                      <span className="text-[10px] font-bold bg-rose-50 text-rose-800 px-2 py-0.5 rounded-md border border-rose-200 flex items-center gap-1">
                        <CheckCircle2 className="w-3 h-3 text-rose-500" /> Free Posting
                      </span>
                      <span className="text-[10px] font-bold bg-rose-50 text-rose-800 px-2 py-0.5 rounded-md border border-rose-200 flex items-center gap-1">
                        <Sparkles className="w-3 h-3 text-rose-500" /> Instant Buyer Leads
                      </span>
                    </div>
                  </div>
                </div>
              )}
            </div>

          </nav>

          {/* RIGHT ACTION CONTROLS */}
          <div className="hidden lg:flex items-center gap-4">

            {/* PWA INSTALL APP BUTTON (DESKTOP) */}
            {canInstallPwa && !isPwaRunning && (
              <button
                onClick={handleInstallPwa}
                className="flex items-center gap-1.5 px-3.5 py-2 text-xs font-black text-amber-950 bg-gradient-to-r from-amber-400 to-amber-500 hover:from-amber-300 hover:to-amber-400 border border-amber-300 rounded-xl transition-all shadow-md transform hover:scale-105 active:scale-95 select-none"
                title="Install EaseLand App on your device"
              >
                <Download className="w-4 h-4 stroke-[2.5]" />
                <span>INSTALL APP</span>
              </button>
            )}

            {/* WISHLIST BUTTON - ONLY SHOWN WHEN USER IS LOGGED IN */}
            {user && (
              <button
                onClick={() => setActivePage('wishlist')}
                className="relative p-2.5 text-slate-700 hover:text-slate-900 hover:bg-slate-100 rounded-xl transition-colors border border-transparent"
                title="My Saved Properties"
              >
                <Heart className="w-5 h-5" />
                {wishlistCount > 0 && (
                  <span className="absolute -top-1 -right-1 bg-metallic-gold text-slate-950 text-[11px] font-extrabold w-5 h-5 rounded-full flex items-center justify-center shadow-md border border-amber-300">
                    {wishlistCount}
                  </span>
                )}
              </button>
            )}

            {/* SPECIAL NAVBAR BOX FOR ADMIN: "ADMIN SITE STUDIO" & "CRM STUDIO" */}
            {user && user.role === 'ADMIN' && (
              <div className="flex items-center gap-2">
                {activePage !== 'admin' && (
                  <button
                    onClick={() => setActivePage('admin')}
                    className="bg-metallic-gold hover:bg-amber-400 text-slate-950 font-extrabold text-xs px-3.5 py-2 rounded-xl shadow-md flex items-center gap-1.5 transition-all transform hover:scale-105 border border-amber-300 select-none whitespace-nowrap"
                    title="Return to Admin Site Control Studio"
                  >
                    <ShieldCheck className="w-4 h-4 text-slate-950" />
                    <span className="whitespace-nowrap">ADMIN STUDIO</span>
                  </button>
                )}

                <button
                  onClick={() => setActivePage('crm')}
                  className={`font-extrabold text-xs px-3.5 py-2 rounded-xl shadow-md border flex items-center gap-1.5 transition-all select-none whitespace-nowrap ${activePage === 'crm'
                      ? 'bg-amber-400 text-slate-950 border-amber-300 ring-2 ring-amber-400/50'
                      : 'bg-slate-900 text-white border-slate-700 hover:bg-slate-800'
                    }`}
                  title="Open EaseLand CRM Studio"
                >
                  <Briefcase className={`w-3.5 h-3.5 ${activePage === 'crm' ? 'text-slate-950' : 'text-amber-400'}`} />
                  <span className="whitespace-nowrap">CRM STUDIO</span>
                </button>
              </div>
            )}

            {/* AUTHENTICATION STATE CONTROL */}
            {user ? (
              <div className="flex items-center gap-3">
                <button
                  onClick={() => setActivePage('dashboard')}
                  className={`flex items-center gap-2.5 px-3.5 py-2 rounded-xl border transition-all ${activePage === 'dashboard'
                      ? 'bg-slate-100 text-slate-900 border-2 border-amber-500 font-extrabold shadow-sm'
                      : 'bg-slate-50 text-slate-800 border border-slate-200 hover:bg-slate-100'
                    }`}
                  title="Open User Dashboard"
                >
                  <div className="w-7 h-7 rounded-lg bg-metallic-gold text-slate-950 font-black text-xs flex items-center justify-center shadow-md border border-amber-300 shrink-0">
                    {(user.name || user.displayName || user.email || 'u').charAt(0).toLowerCase()}
                  </div>
                  <div className="text-left">
                    <span className="block text-xs font-bold line-clamp-1 max-w-[110px] text-slate-900">
                      {user.name || user.displayName || 'EaseLand User'}
                    </span>
                    <span className={`block text-[9px] uppercase font-black tracking-wider ${activePage === 'dashboard' ? 'text-amber-600' : 'text-slate-500'
                      }`}>
                      {user.role === 'ADMIN' ? 'DASHBOARD' : 'Dashboard'}
                    </span>
                  </div>
                </button>

                <button
                  onClick={() => onOpenProfileSettings && onOpenProfileSettings('profile')}
                  className="p-2 text-slate-700 hover:text-amber-600 hover:bg-slate-100 rounded-xl transition-colors border border-transparent"
                  title="Profile & Security Settings"
                >
                  <Settings className="w-5 h-5" />
                </button>

                <button
                  onClick={onLogoutClick}
                  className="p-2 text-slate-500 hover:text-rose-600 hover:bg-slate-100 rounded-xl transition-colors border border-transparent"
                  title="Sign Out"
                >
                  <LogOut className="w-5 h-5" />
                </button>
              </div>
            ) : (
              <button
                onClick={onLoginClick}
                className="text-xs font-bold text-slate-800 hover:text-amber-600 flex items-center gap-1.5 px-3 py-2 rounded-xl hover:bg-slate-100 transition-colors border border-transparent"
              >
                <User className="w-4 h-4 text-slate-600" />
                <span>LOGIN / REGISTER</span>
              </button>
            )}

            {/* POST PROPERTY PRIMARY BUTTON */}
            <button
              onClick={onPostPropertyClick}
              className="bg-metallic-gold hover:bg-amber-400 text-slate-950 font-extrabold text-xs px-5 py-3 rounded-xl shadow-md flex items-center gap-1.5 transition-all transform hover:-translate-y-0.5 border border-amber-300"
            >
              <PlusCircle className="w-4 h-4 stroke-[2.5]" />
              <span>{siteConfig?.navbar?.postButtonLabel || 'POST PROPERTY'}</span>
            </button>
          </div>

          {/* MOBILE & TABLET PWA MENU TOGGLE */}
          <div className="flex lg:hidden items-center gap-1.5 sm:gap-2">
            {isPwaRunning ? (
              <button
                type="button"
                onClick={() => {
                  setMobileMenuOpen(false);
                  setPwaSearchOpen((prev) => !prev);
                }}
                className={'p-2 rounded-xl transition-colors cursor-pointer ' + (
                  pwaSearchOpen
                    ? 'bg-amber-100 text-amber-700'
                    : 'text-brand-charcoal hover:text-amber-600 hover:bg-slate-100'
                )}
                aria-label="Search properties"
                aria-expanded={pwaSearchOpen}
                title="Search Properties"
              >
                <Search className="w-5 h-5 stroke-[2.25]" />
              </button>
            ) : (
              <>
                {user && (
                  <button
                    type="button"
                    onClick={() => onOpenProfileSettings && onOpenProfileSettings('security')}
                    className="p-2 text-slate-700 hover:text-amber-600 hover:bg-slate-100 rounded-xl transition-colors cursor-pointer"
                    aria-label="Security & Password Settings"
                    title="Security & Password Settings"
                  >
                    <Settings className="w-5 h-5" />
                  </button>
                )}
                <button
                  onClick={onPostPropertyClick}
                  className="bg-brand-yellow hover:bg-brand-yellowHover text-brand-charcoal font-black text-xs px-3.5 py-2 rounded-xl shadow-sm border border-amber-300/80 shrink-0 whitespace-nowrap flex items-center gap-1.5 transition-all transform active:scale-95 cursor-pointer"
                >
                  <PlusCircle className="w-3.5 h-3.5 stroke-[2.5]" />
                  <span>Post</span>
                </button>
              </>
            )}
            <button
              onClick={() => {
                setPwaSearchOpen(false);
                setMobileMenuOpen(!mobileMenuOpen);
              }}
              className="p-2 text-brand-charcoal hover:text-slate-950 rounded-xl hover:bg-slate-100 transition-colors cursor-pointer"
              aria-label="Toggle navigation menu"
              aria-expanded={mobileMenuOpen}
            >
              <svg className={'w-6 h-6 transition-transform duration-300 ' + (mobileMenuOpen ? 'rotate-90' : 'rotate-0')} fill="none" viewBox="0 0 24 24" stroke="currentColor">
                {mobileMenuOpen ? (
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M6 18L18 6M6 6l12 12" />
                ) : (
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M4 6h16M4 12h16M4 18h16" />
                )}
              </svg>
            </button>
          </div>

        </div>
      </div>

      {/* PWA ON-DEMAND SEARCH DRAWER */}
      {isPwaRunning && pwaSearchOpen && (
        <div className="lg:hidden bg-brand-charcoal text-white border-t border-slate-800 px-3 py-2.5 shadow-xl animate-in fade-in slide-in-from-top-2 duration-200">
          <div className="flex items-center justify-between gap-2 mb-2">
            <span className="text-[11px] font-extrabold uppercase tracking-wider text-amber-400 flex items-center gap-1.5">
              <Search className="w-3.5 h-3.5" />
              <span>Search Verified Properties</span>
            </span>
            <button
              type="button"
              onClick={() => setPwaSearchOpen(false)}
              className="p-1 text-slate-400 hover:text-white rounded-lg hover:bg-slate-800 transition-colors cursor-pointer"
              aria-label="Close property search"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
          <HeroSearch
            initialState={initialSearchState}
            onSearch={(payload) => {
              setPwaSearchOpen(false);
              if (typeof onPwaSearch === 'function') {
                onPwaSearch(payload);
              } else {
                setActivePage('properties', payload);
              }
            }}
            isCompact={true}
          />
        </div>
      )}

      {/* MOBILE MENU DRAWER (SMOOTH ACCORDION EXIT & ENTRANCE) */}
      <div
        ref={drawerRef}
        aria-hidden={!mobileMenuOpen}
        className={'lg:hidden mobile-nav-drawer' + (mobileMenuOpen ? ' open' : '')}
      >
        <div className="mobile-nav-drawer-inner">
          <div className="mobile-nav-drawer-content bg-white border-b border-slate-200 px-4 pt-3 pb-6 space-y-3">
          {/* PWA INSTALL BUTTON (MOBILE) */}
          {canInstallPwa && !isPwaRunning && (
            <button
              onClick={() => {
                setMobileMenuOpen(false);
                handleInstallPwa();
              }}
              className="w-full text-left py-2.5 px-3 rounded-xl bg-gradient-to-r from-amber-400 via-amber-500 to-amber-400 text-slate-950 font-black text-xs flex items-center justify-between shadow-md mb-2 border border-amber-300 animate-pulse"
            >
              <div className="flex items-center gap-2">
                <Download className="w-4 h-4 stroke-[2.5]" />
                <span>INSTALL EASELAND APP</span>
              </div>
              <span className="text-[10px] bg-slate-950 text-amber-400 px-2 py-0.5 rounded-full font-bold">1-Tap Fast</span>
            </button>
          )}

          <button
            onClick={() => { onPostPropertyClick(); setMobileMenuOpen(false); }}
            className="w-full bg-metallic-gold text-slate-950 font-black text-xs py-3 rounded-xl shadow-md border border-amber-300 flex items-center justify-center gap-2 mb-2"
          >
            <PlusCircle className="w-4 h-4 stroke-[2.5]" />
            <span>POST PROPERTY LISTING</span>
          </button>
          <a
            href="/"
            onClick={(e) => {
              if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) {
                e.preventDefault();
                setActivePage('home');
                setMobileMenuOpen(false);
              }
            }}
            className="block w-full text-left py-2 text-slate-800 font-semibold no-underline"
          >
            Home
          </a>

          {/* BUY (EMERALD GLOW MOBILE) */}
          <a
            href="/buy"
            onClick={(e) => {
              if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) {
                e.preventDefault();
                setActivePage('buy');
                setMobileMenuOpen(false);
              }
            }}
            className="w-full text-left py-2.5 px-3 rounded-xl bg-emerald-50 text-emerald-900 border border-emerald-300 font-bold text-xs flex items-center justify-between shadow-[0_0_12px_rgba(16,185,129,0.2)] no-underline"
          >
            <div className="flex items-center gap-2">
              <Search className="w-4 h-4 text-emerald-600 stroke-[2.5]" />
              <span>BUY PROPERTIES</span>
            </div>
            <span className="text-[10px] bg-emerald-200 text-emerald-800 px-2 py-0.5 rounded-full font-extrabold">100% Verified</span>
          </a>

          {/* RENT (ROYAL PURPLE GLOW MOBILE) */}
          <a
            href="/rent"
            onClick={(e) => {
              if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) {
                e.preventDefault();
                setActivePage('rent');
                setMobileMenuOpen(false);
              }
            }}
            className="w-full text-left py-2.5 px-3 rounded-xl bg-purple-50 text-purple-900 border border-purple-300 font-bold text-xs flex items-center justify-between shadow-[0_0_12px_rgba(168,85,247,0.2)] no-underline"
          >
            <div className="flex items-center gap-2">
              <Key className="w-4 h-4 text-purple-600 stroke-[2.5]" />
              <span>RENT HOMES &amp; LAND</span>
            </div>
            <span className="text-[10px] bg-purple-200 text-purple-800 px-2 py-0.5 rounded-full font-extrabold">Direct Owners</span>
          </a>

          {/* SELL (AMBER GOLD GLOW MOBILE) */}
          <a
            href="/sell"
            onClick={(e) => {
              if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) {
                e.preventDefault();
                setActivePage('sell');
                setMobileMenuOpen(false);
              }
            }}
            className="w-full text-left py-2.5 px-3 rounded-xl bg-amber-50 text-amber-950 border border-amber-300 font-bold text-xs flex items-center justify-between shadow-[0_0_12px_rgba(245,158,11,0.25)] no-underline"
          >
            <div className="flex items-center gap-2">
              <Tag className="w-4 h-4 text-amber-600 stroke-[2.5]" />
              <span>SELL / POST LISTING</span>
            </div>
            <span className="text-[10px] bg-amber-300 text-slate-950 px-2 py-0.5 rounded-full font-black">Free Listing</span>
          </a>

          {user && (
            <button
              onClick={() => { setActivePage('wishlist'); setMobileMenuOpen(false); }}
              className="block w-full text-left py-2 text-amber-600 font-bold"
            >
              Saved Wishlist Properties ({wishlistCount})
            </button>
          )}

          {user && user.role === 'ADMIN' && (
            <div className="pt-2 border-t border-slate-200 space-y-2">
              <button
                onClick={() => { setActivePage('admin'); setMobileMenuOpen(false); }}
                className="w-full text-left py-2 px-3 rounded-lg bg-amber-400 text-slate-950 font-extrabold text-xs flex items-center gap-2"
              >
                <ShieldCheck className="w-4 h-4 text-slate-950" />
                <span>Admin Site Studio</span>
              </button>
              <button
                onClick={() => { setActivePage('crm'); setMobileMenuOpen(false); }}
                className="w-full text-left py-2 px-3 rounded-lg bg-slate-900 text-white font-extrabold text-xs flex items-center gap-2"
              >
                <Briefcase className="w-4 h-4 text-amber-400" />
                <span>EaseLand CRM Studio</span>
              </button>
            </div>
          )}

          {user ? (
            <div className="pt-2 border-t border-slate-200 space-y-2 text-xs">
              <button
                type="button"
                onClick={() => {
                  setActivePage('dashboard');
                  setMobileMenuOpen(false);
                }}
                className="w-full text-left py-2.5 px-3 rounded-xl bg-slate-50 hover:bg-slate-100 border border-slate-200 text-slate-900 font-bold flex items-center justify-between transition-colors cursor-pointer"
              >
                <div className="flex items-center gap-2">
                  <User className="w-4 h-4 text-amber-600" />
                  <span>My Account &amp; Dashboard</span>
                </div>
                <ArrowRight className="w-3.5 h-3.5 text-slate-400" />
              </button>

              <button
                type="button"
                onClick={() => {
                  setMobileMenuOpen(false);
                  onOpenProfileSettings && onOpenProfileSettings('security');
                }}
                className="w-full text-left py-2.5 px-3 rounded-xl bg-amber-50/90 hover:bg-amber-100/90 border border-amber-200 text-slate-900 font-bold flex items-center justify-between transition-colors cursor-pointer"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <ShieldCheck className="w-4 h-4 text-amber-600 shrink-0" />
                  <div className="min-w-0">
                    <span className="block truncate">Security &amp; Password Settings</span>
                    <span className="block text-[10px] font-semibold text-slate-600 truncate">2FA Authenticator, 4-Digit MPIN &amp; Password</span>
                  </div>
                </div>
                <ArrowRight className="w-3.5 h-3.5 text-amber-600 shrink-0" />
              </button>

              <div className="pt-1 flex items-center justify-between px-1">
                <span className="font-bold text-slate-900 truncate max-w-[180px]">{user.name || user.displayName || user.email}</span>
                <button onClick={onLogoutClick} className="text-rose-600 font-bold cursor-pointer">Log Out</button>
              </div>
            </div>
          ) : (
            <button
              onClick={() => { onLoginClick(); setMobileMenuOpen(false); }}
              className="block w-full text-left py-2 text-amber-600 font-bold border-t border-slate-200"
            >
              Login / Register Account
            </button>
          )}
          </div>
        </div>
      </div>
    </header>
  );
}
