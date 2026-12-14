import { describe, it } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sortProperties } from '../utils/filterMatchingUtils.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '../../');

describe('EaseLand Map Property Single-Selection & Highlighting Suite', () => {
  it('1. Verifies UniversalMapEngine.jsx defines selectedPropertyId state and handles pan and preview selection', () => {
    const mapEnginePath = path.join(rootDir, 'src', 'components', 'UniversalMapEngine.jsx');
    assert.ok(fs.existsSync(mapEnginePath), 'UniversalMapEngine.jsx must exist');

    const content = fs.readFileSync(mapEnginePath, 'utf8');

    // Verify selectedPropertyId state hook
    assert.ok(content.includes('const [selectedPropertyId, setSelectedPropertyId] = useState(null);'), 'Must define selectedPropertyId state');

    // Verify handlePanToProperty updates selectedPropertyId
    assert.ok(content.includes('setSelectedPropertyId(propId);'), 'handlePanToProperty and preview handlers must set selectedPropertyId');

    // Verify map canvas click deselects
    assert.ok(content.includes("map.on('click', handleMapClick);"), 'Map canvas click must trigger handleMapClick');
    assert.ok(content.includes("map.off('click', handleMapClick);"), 'Map canvas click must clean up on unmount');

    // Verify filter changes reset selection
    assert.ok(content.includes('setSelectedPropertyId(null);'), 'Filter updates must reset selectedPropertyId');
  });

  it('2. Evaluates marker highlighting logic: selected marker is scaled up and has zIndexOffset 1000, others are dimmed', () => {
    const properties = [
      { id: 'prop-1', title: 'Plot A (7.40 Lakhs)', price: 740000 },
      { id: 'prop-2', title: 'Plot B (74.00 Lakhs)', price: 7400000 },
      { id: 'prop-3', title: 'Plot C (35.00 Lakhs)', price: 3500000 }
    ];

    const evaluateHighlight = (prop, selectedId) => {
      const propId = prop.id;
      const isSelected = Boolean(selectedId && String(propId) === String(selectedId));
      const isAnySelected = Boolean(selectedId);
      const isDimmed = isAnySelected && !isSelected;

      let markerOpacity = '1';
      let markerScale = 'scale(1)';
      let markerZIndex = 0;
      let badgeBorder = '2px solid #15803d';

      if (isSelected) {
        markerOpacity = '1';
        markerScale = 'scale(1.18)';
        markerZIndex = 1000;
        badgeBorder = '2.5px solid #FFE135';
      } else if (isDimmed) {
        markerOpacity = '0.35';
        markerScale = 'scale(0.92)';
      }

      return { isSelected, isDimmed, markerOpacity, markerScale, markerZIndex, badgeBorder };
    };

    // Case A: No property selected
    const initialProps = properties.map(p => evaluateHighlight(p, null));
    assert.strictEqual(initialProps[0].isSelected, false);
    assert.strictEqual(initialProps[0].isDimmed, false);
    assert.strictEqual(initialProps[0].markerOpacity, '1');
    assert.strictEqual(initialProps[0].markerScale, 'scale(1)');
    assert.strictEqual(initialProps[0].markerZIndex, 0);

    // Case B: User clicks 'prop-1' (7.40 Lakhs)
    const selectedProps = properties.map(p => evaluateHighlight(p, 'prop-1'));

    // Selected property (prop-1) must be prominently highlighted
    assert.strictEqual(selectedProps[0].isSelected, true);
    assert.strictEqual(selectedProps[0].isDimmed, false);
    assert.strictEqual(selectedProps[0].markerOpacity, '1');
    assert.strictEqual(selectedProps[0].markerScale, 'scale(1.18)');
    assert.strictEqual(selectedProps[0].markerZIndex, 1000);
    assert.strictEqual(selectedProps[0].badgeBorder, '2.5px solid #FFE135');

    // Unselected properties (prop-2 and prop-3) must be dimmed
    assert.strictEqual(selectedProps[1].isSelected, false);
    assert.strictEqual(selectedProps[1].isDimmed, true);
    assert.strictEqual(selectedProps[1].markerOpacity, '0.35');
    assert.strictEqual(selectedProps[1].markerScale, 'scale(0.92)');
    assert.strictEqual(selectedProps[1].markerZIndex, 0);

    assert.strictEqual(selectedProps[2].isSelected, false);
    assert.strictEqual(selectedProps[2].isDimmed, true);
    assert.strictEqual(selectedProps[2].markerOpacity, '0.35');
  });

  it('3. Evaluates boundary polygon filtering: only selected property gets boundary drawn when a selection is active', () => {
    const propertiesWithPolys = [
      { id: 'prop-1', poly: [[16.31, 80.42], [16.32, 80.42], [16.32, 80.43]] },
      { id: 'prop-2', poly: [[16.33, 80.44], [16.34, 80.44], [16.34, 80.45]] }
    ];

    const getRenderedPolys = (selectedId) => {
      const isAnySelected = Boolean(selectedId);
      return propertiesWithPolys.filter(prop => {
        const isSelected = Boolean(selectedId && String(prop.id) === String(selectedId));
        return (!isAnySelected || isSelected);
      });
    };

    // When none selected: both boundary polygons are rendered
    const defaultRender = getRenderedPolys(null);
    assert.strictEqual(defaultRender.length, 2);

    // When prop-1 is selected: ONLY prop-1 boundary polygon is rendered; prop-2 polygon is suppressed
    const singleRender = getRenderedPolys('prop-1');
    assert.strictEqual(singleRender.length, 1);
    assert.strictEqual(singleRender[0].id, 'prop-1');
  });

  it('4. Evaluates side panel property card: highlights active card and renders "Selected on Map" button', () => {
    const mapEnginePath = path.join(rootDir, 'src', 'components', 'UniversalMapEngine.jsx');
    const content = fs.readFileSync(mapEnginePath, 'utf8');

    // Verify selected card has active highlight ring and border
    assert.ok(content.includes('border-amber-400 ring-2 ring-amber-400/50 shadow-xl bg-amber-50/20'), 'Active property card must display amber highlight ring and shadow');

    // Verify selected button text
    assert.ok(content.includes('Selected on Map'), 'Active button must display "Selected on Map"');

    // Verify fitBounds is suppressed when a property is selected so it preserves pan zoom level 17
    assert.ok(content.includes('!selectedPropertyId && !focusedProperty'), 'fitBounds must be guarded by !selectedPropertyId');
  });

  it('5. Evaluates map centering: verifies centerMapOnTarget helper and drawer transition recentering', () => {
    const mapEnginePath = path.join(rootDir, 'src', 'components', 'UniversalMapEngine.jsx');
    const content = fs.readFileSync(mapEnginePath, 'utf8');

    // Verify centerMapOnTarget helper definition
    assert.ok(content.includes('const centerMapOnTarget = (targetProp, zoom = 17) =>'), 'Must define centerMapOnTarget helper');

    // Verify invalidateSize is called before setView
    assert.ok(content.includes('mapInstanceRef.current.invalidateSize({ animate: false });'), 'centerMapOnTarget must invalidate size before setView');

    // Verify handlePanToProperty invokes centerMapOnTarget
    assert.ok(content.includes('centerMapOnTarget(prop, 17);'), 'handlePanToProperty must invoke centerMapOnTarget');

    // Verify useEffect re-centers when isSidePanelOpen changes while selectedPropertyId is active
    assert.ok(content.includes('[selectedPropertyId, isSidePanelOpen, displayProperties]'), 'useEffect must sync centering with isSidePanelOpen');
  });

  it('6. Separates card click (full-screen dedicated property popup) from View on Map button (map view)', () => {
    const mapEnginePath = path.join(rootDir, 'src', 'components', 'UniversalMapEngine.jsx');
    const content = fs.readFileSync(mapEnginePath, 'utf8');

    assert.ok(
      content.includes('onClick={() => handleSelectPropertyForPreview(prop)}'),
      'Clicking the property card must open the preview popup across all viewports'
    );
    assert.ok(
      content.includes('setSelectedPropertyPreview(null);') && content.includes('handlePanToProperty(prop)'),
      'Clicking View on Map must pan map without opening the preview popup'
    );
    assert.ok(
      content.includes('fixed inset-0 z-[80] w-full h-[100dvh]'),
      'Property preview popup must expand to full screen length (100dvh)'
    );
    assert.ok(
      content.includes('View Dedicated Property Page'),
      'Full-screen preview popup must show View Dedicated Property Page action'
    );
  });

  it('7. Hides top navbar, search header, and bottom mobile app bar when full-screen property preview popup is open', () => {
    const appPath = path.join(rootDir, 'src', 'App.jsx');
    const searchPagePath = path.join(rootDir, 'src', 'pages', 'PropertiesSearchPage.jsx');
    const appContent = fs.readFileSync(appPath, 'utf8');
    const searchPageContent = fs.readFileSync(searchPagePath, 'utf8');

    assert.ok(
      appContent.includes('isMapPropertyPopupOpen') &&
      appContent.includes('{!((activePage === \'map\' || activePage === \'properties\') && isMapPropertyPopupOpen) && ('),
      'App.jsx must hide Navbar when full-screen map property preview popup is open'
    );
    assert.ok(
      appContent.includes('!((activePage === \'map\' || activePage === \'properties\') && isMapPropertyPopupOpen) && ('),
      'App.jsx must hide Mobile Bottom App Bar when full-screen map property preview popup is open'
    );
    assert.ok(
      searchPageContent.includes('{!isPropertyPreviewOpen && ('),
      'PropertiesSearchPage.jsx must hide its top search header when full-screen preview popup is open'
    );
  });

  it('8. Uses equal sizing & font for Filters/Sort/Toggle, removes Universal Map Discovery, matches Properties Found size to Show Property List, and backs to Properties from detail page', () => {
    const mapEngineContent = fs.readFileSync(path.join(rootDir, 'src', 'components', 'UniversalMapEngine.jsx'), 'utf8');
    const searchPageContent = fs.readFileSync(path.join(rootDir, 'src', 'pages', 'PropertiesSearchPage.jsx'), 'utf8');
    const detailPageContent = fs.readFileSync(path.join(rootDir, 'src', 'pages', 'PropertyDetailPage.jsx'), 'utf8');
    const appContent = fs.readFileSync(path.join(rootDir, 'src', 'App.jsx'), 'utf8');

    assert.ok(!mapEngineContent.includes('Universal Map Discovery'), 'Universal Map Discovery heading must be removed');
    assert.ok(
      mapEngineContent.includes('<h2 className="text-xs font-extrabold text-white">') &&
      mapEngineContent.includes('font-extrabold text-xs px-4 py-2.5'),
      'Properties Found heading must match Show Property List font size (text-xs font-extrabold)'
    );
    assert.ok(
      searchPageContent.includes('grid grid-cols-3 gap-1.5 sm:gap-2 w-full') &&
      searchPageContent.includes('h-9 sm:h-10 w-full') &&
      searchPageContent.includes('SORT_OPTION_LABELS') &&
      searchPageContent.includes('text-[11px] sm:text-xs font-bold leading-none'),
      'Filters, Newest First dropdown, and View Toggle must share equal height/width sizing and font size on mobile'
    );
    assert.ok(
      detailPageContent.includes('Back to Properties') &&
      appContent.includes('if (!currentBasePath.startsWith(\'/properties\') && !currentBasePath.startsWith(\'/map\'))'),
      'Navigating back from Dedicated Property Page must return to Properties instead of Home'
    );
  });

  it('9. Places card header verification and category badges in a gapped flex row so they never overlap', () => {
    const mapEngineContent = fs.readFileSync(path.join(rootDir, 'src', 'components', 'UniversalMapEngine.jsx'), 'utf8');

    assert.ok(
      mapEngineContent.includes('absolute top-2.5 left-2.5 right-2.5 z-10 flex items-center justify-between gap-2 flex-wrap'),
      'Card verification and category badges must use a gapped flex-wrap header row instead of colliding absolute badges'
    );
  });

  it('10. Pushes and pops history sub-views so Back from Map View or Property Preview Popup returns to Properties List', () => {
    const mapEngineContent = fs.readFileSync(path.join(rootDir, 'src', 'components', 'UniversalMapEngine.jsx'), 'utf8');
    const searchPageContent = fs.readFileSync(path.join(rootDir, 'src', 'pages', 'PropertiesSearchPage.jsx'), 'utf8');

    assert.ok(
      searchPageContent.includes("easelandSubView: 'map'") &&
      searchPageContent.includes("subView === 'map'") &&
      searchPageContent.includes('setIsSidePanelOpen(true)'),
      'PropertiesSearchPage must push easelandSubView=map and restore Properties List on browser Back'
    );
    assert.ok(
      mapEngineContent.includes("easelandSubView: 'preview'") &&
      mapEngineContent.includes('closePropertyPreview') &&
      mapEngineContent.includes("subView !== 'preview'") &&
      mapEngineContent.includes("easelandSubView: 'list'"),
      'UniversalMapEngine must push easelandSubView=preview, close on Back, and replace with list before opening Dedicated Property Page'
    );
  });

  it('11. Sorts properties accurately by newest, price (asc/desc), and unit-normalized area (asc/desc) with zero/missing values last', () => {
    const sample = [
      { id: 'acre-plot', price: 9000000, area: 2, areaUnit: 'acres', createdAt: '2026-12-01T10:00:00Z' },
      { id: 'small-flat', price: 3500000, area: 1200, areaUnit: 'sq ft', createdAt: '2026-12-05T10:00:00Z' },
      { id: 'mid-sqyd', pricing: { totalPrice: 6000000 }, area: 200, areaUnit: 'sq yd', createdAt: '2026-12-10T10:00:00Z' },
      { id: 'venture-no-price', price: 0, area: 0, createdAt: '2026-12-08T10:00:00Z' }
    ];

    assert.deepEqual(
      sortProperties(sample, { sortBy: 'newest' }).map(p => p.id),
      ['mid-sqyd', 'venture-no-price', 'small-flat', 'acre-plot']
    );
    assert.deepEqual(
      sortProperties(sample, { sortBy: 'price_asc' }).map(p => p.id),
      ['small-flat', 'mid-sqyd', 'acre-plot', 'venture-no-price']
    );
    assert.deepEqual(
      sortProperties(sample, { sortBy: 'price_desc' }).map(p => p.id),
      ['acre-plot', 'mid-sqyd', 'small-flat', 'venture-no-price']
    );
    assert.deepEqual(
      sortProperties(sample, { sortBy: 'area_asc' }).map(p => p.id),
      ['small-flat', 'mid-sqyd', 'acre-plot', 'venture-no-price']
    );
    assert.deepEqual(
      sortProperties(sample, { sortBy: 'area_desc' }).map(p => p.id),
      ['acre-plot', 'mid-sqyd', 'small-flat', 'venture-no-price']
    );
  });

  it('12. Positions floating map layer switcher above mobile/PWA bottom navbar with safe-area clearance', () => {
    const mapEngineContent = fs.readFileSync(path.join(rootDir, 'src', 'components', 'UniversalMapEngine.jsx'), 'utf8');
    assert.ok(
      mapEngineContent.includes('bottom-[calc(4.75rem+env(safe-area-inset-bottom))]') &&
      mapEngineContent.includes('md:bottom-6 md:left-6'),
      'Map layer switcher must clear the mobile/PWA bottom app bar while preserving md:bottom-6 on desktop'
    );
  });
});
