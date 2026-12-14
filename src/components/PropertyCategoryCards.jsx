import React, { useState, useEffect, useMemo } from 'react';
import { LandPlot, Home, Building2, Store, Trees, MapPin, Sparkles, Compass, ArrowRight } from 'lucide-react';
import { mockApi } from '../services/mockApi';

const DEFAULT_CATEGORIES = [
  {
    id: 'open-plot-ventures',
    name: 'Open Plot Ventures',
    category: 'Open Plot Ventures',
    count: 'Layout & Gated Ventures',
    icon: LandPlot,
    description: 'DTCP & RERA approved venture plots, gated layouts, and highway-facing projects.',
    badge: 'High Demand'
  },
  {
    id: 'open-plot-city',
    name: 'Open Plot (City)',
    category: 'Open Plot (City)',
    count: 'In-City Residential Plots',
    icon: MapPin,
    description: 'Individual residential plots within city limits, established colonies, and municipal layouts.',
    badge: 'Prime Location'
  },
  {
    id: 'apartments-flat',
    name: 'Apartments/Flat',
    category: 'Apartments/Flat',
    count: 'Gated Flats & High-Rises',
    icon: Building2,
    description: '2 BHK, 3 BHK luxury flats and apartments in modern residential towers with amenities.',
    badge: 'Khata Verified'
  },
  {
    id: 'independent-house-villa',
    name: 'Independent House/Villa',
    category: 'Independent House/Villa',
    count: 'Independent Houses & Villas',
    icon: Home,
    description: 'Standalone G+1/G+2 individual houses, duplex villas, and family homes.',
    badge: 'Direct Owner'
  },
  {
    id: 'commercial-property',
    name: 'Commercial Property',
    category: 'Commercial Property',
    count: 'Shops & Office Spaces',
    icon: Store,
    description: 'Commercial plots, main-road retail shop spaces, complexes, and office floors.',
    badge: 'High ROI'
  },
  {
    id: 'agricultural-lands',
    name: 'Agricultural Lands',
    category: 'Agricultural Lands',
    count: 'Farmlands & Agri Acreages',
    icon: Trees,
    description: 'Fertile agricultural lands, farm plots, and greenery directly from farmers.',
    badge: 'Direct Farmer'
  },
  {
    id: 'amaravathi-lps',
    name: 'Amaravathi LPS layout plots',
    category: 'Amaravathi LPS layout plots',
    count: 'CRDA Amaravathi LPS Plots',
    icon: Sparkles,
    description: 'Government-allotted CRDA Land Pooling Scheme (LPS) residential and commercial plots.',
    badge: 'CRDA Approved'
  },
  {
    id: 'others',
    name: 'Others',
    category: 'Others',
    count: 'Warehouses & Mixed Use',
    icon: Compass,
    description: 'Warehouses, industrial plots, farmhouses, and miscellaneous property listings.',
    badge: 'Verified'
  }
];

export default function PropertyCategoryCards({ onSelectCategory }) {
  const [siteConfig, setSiteConfig] = useState(mockApi.getSiteConfig());

  useEffect(() => {
    const handleConfigUpdated = (e) => setSiteConfig(e.detail || mockApi.getSiteConfig());
    window.addEventListener('easeland-site-config-updated', handleConfigUpdated);
    return () => window.removeEventListener('easeland-site-config-updated', handleConfigUpdated);
  }, []);

  const categories = useMemo(() => {
    const cmsCats = Array.isArray(siteConfig?.categories) ? siteConfig.categories : [];
    if (cmsCats.length === 0) return DEFAULT_CATEGORIES;

    return DEFAULT_CATEGORIES.map(def => {
      const match = cmsCats.find(c => {
        if (!c) return false;
        const cTitle = String(c.title || '').trim().toLowerCase();
        const defName = String(def.name).trim().toLowerCase();
        const cId = String(c.id || '').trim().toLowerCase();
        const defId = String(def.id).trim().toLowerCase();
        return cTitle === defName || cId === defId || defId.includes(cId);
      });

      if (!match) return def;
      return {
        ...def,
        name: match.title || def.name,
        category: match.title || def.category,
        count: match.countText || def.count,
        imageUrl: match.imageUrl || def.imageUrl
      };
    });
  }, [siteConfig?.categories]);

  return (
    <section className="py-10 sm:py-16 px-4 sm:px-6 lg:px-8 max-w-7xl mx-auto">
      
      <div className="flex flex-col md:flex-row md:items-end justify-between mb-6 sm:mb-10">
        <div>
          <span className="text-xs font-extrabold uppercase tracking-widest text-slate-950 bg-metallic-gold px-3.5 py-1.5 rounded-md shadow-md border border-amber-300 inline-block">
            Property Categories
          </span>
          <h2 className="text-2xl sm:text-4xl font-extrabold text-slate-900 tracking-tight mt-3">
            Explore Properties by Category
          </h2>
        </div>
        <p className="text-xs sm:text-sm text-slate-600 font-medium max-w-md mt-2 md:mt-0 leading-relaxed">
          All property categories utilize our single Universal Map Discovery Engine with verified listings and direct owner contacts.
        </p>
      </div>

      {/* SINGLE SEMANTIC CATEGORY LIST (Horizontal swipe on mobile <640px, responsive grid on sm+) */}
      <div className="flex overflow-x-auto no-scrollbar gap-3.5 pb-3 -mx-4 px-4 snap-x snap-mandatory sm:grid sm:grid-cols-2 lg:grid-cols-4 sm:gap-5 sm:overflow-visible sm:pb-0 sm:mx-0 sm:px-0">
        {categories.map((cat) => {
          const IconComponent = cat.icon;
          return (
            <a
              key={cat.id}
              href={`/properties/${encodeURIComponent(cat.id)}`}
              onClick={(e) => {
                if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) {
                  e.preventDefault();
                  onSelectCategory(cat.category);
                }
              }}
              className="group w-[260px] shrink-0 snap-start sm:w-auto sm:shrink bg-white rounded-2xl p-5 sm:p-6 border border-slate-200 shadow-md sm:shadow-lg hover:shadow-2xl hover:border-amber-400 transition-all cursor-pointer flex flex-col justify-between active:scale-98 sm:hover:-translate-y-1 no-underline"
            >
              <div>
                <div className="flex items-center justify-between mb-3.5 sm:mb-5">
                  <div className="w-11 h-11 sm:w-12 sm:h-12 rounded-xl bg-slate-950 text-amber-400 group-hover:bg-metallic-gold group-hover:text-slate-950 flex items-center justify-center transition-all shadow-md border border-slate-800">
                    <IconComponent className="w-5 h-5 sm:w-6 sm:h-6 stroke-[2]" />
                  </div>
                  <span className="text-[10px] sm:text-[11px] font-extrabold bg-slate-950 text-white group-hover:bg-amber-500 group-hover:text-slate-950 px-2.5 sm:px-3 py-0.5 sm:py-1 rounded-full shadow-sm border border-slate-800 transition-colors tracking-wide">
                    {cat.badge}
                  </span>
                </div>

                <h3 className="text-base sm:text-lg font-extrabold text-slate-900 group-hover:text-amber-600 mb-1.5 sm:mb-2 transition-colors">
                  {cat.name}
                </h3>

                <p className="text-xs text-slate-600 sm:text-slate-700 font-medium sm:font-semibold line-clamp-3 sm:line-clamp-none leading-relaxed mb-3 sm:mb-4">
                  {cat.description}
                </p>
              </div>

              <div className="pt-3 sm:pt-4 border-t border-slate-100 sm:border-slate-200 flex items-center justify-between text-xs font-extrabold text-amber-600 sm:text-slate-900 sm:group-hover:text-amber-600 transition-colors">
                <span>Explore Map</span>
                <ArrowRight className="w-3.5 h-3.5 sm:w-4 sm:h-4 transform sm:group-hover:translate-x-1 transition-transform" />
              </div>
            </a>
          );
        })}
      </div>

    </section>
  );
}
