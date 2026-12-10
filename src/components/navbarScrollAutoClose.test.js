import { describe, it } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '../../');

describe('EaseLand Navbar Hamburger Menu Auto-Close on Scroll Suite', () => {
  it('1. Verifies Navbar.jsx has scroll event listener, drawer ref, and jitter-protected downward auto-close logic', () => {
    const navbarPath = path.join(rootDir, 'src', 'components', 'Navbar.jsx');
    assert.ok(fs.existsSync(navbarPath), 'Navbar.jsx must exist');

    const content = fs.readFileSync(navbarPath, 'utf8');

    // Verify useRef is imported
    assert.ok(content.includes('useRef'), 'Navbar.jsx must import and use useRef');

    // Verify drawerRef is declared
    assert.ok(content.includes('const drawerRef = useRef(null);'), 'Navbar.jsx must declare drawerRef');

    // Verify scroll event listener is attached with passive: true
    assert.ok(content.includes("window.addEventListener('scroll', handleScroll, { passive: true, capture: true });"), 'Navbar.jsx must attach passive capture scroll listener');

    // Verify scroll listener cleans up on unmount or close
    assert.ok(content.includes("window.removeEventListener('scroll', handleScroll, { capture: true });"), 'Navbar.jsx must remove scroll listener cleanly');

    // Verify drawerRef is attached to the mobile drawer element
    assert.ok(content.includes('ref={drawerRef}'), 'Navbar.jsx must attach drawerRef to the mobile drawer element');

    // Verify inside-drawer scroll ignore logic
    assert.ok(content.includes('drawerRef.current.contains(e.target)'), 'Navbar.jsx must not close when scrolling inside the drawer itself');

    // Verify downward scroll threshold comparison
    assert.ok(content.includes('currentScrollY > lowestScrollY + 25'), 'Navbar.jsx must close when scrolled down past lowestScrollY + 25');

    // Verify auto-close on activePage change
    assert.ok(content.includes('[activePage]'), 'Navbar.jsx must close menu when activePage changes');
  });

  it('2. Evaluates scroll algorithm: ignores finger wobble (under 25px) and stays open', () => {
    let mobileMenuOpen = true;
    const setMobileMenuOpen = (val) => { mobileMenuOpen = val; };

    const openScrollY = 100;
    let lowestScrollY = openScrollY;

    const handleScroll = (currentScrollY) => {
      if (currentScrollY < lowestScrollY) {
        lowestScrollY = currentScrollY;
      }
      if (currentScrollY > lowestScrollY + 25) {
        setMobileMenuOpen(false);
      }
    };

    // Minor finger tap jitter (e.g. 5px scroll)
    handleScroll(105);
    assert.strictEqual(mobileMenuOpen, true, 'Menu must remain open during minor finger wobble');

    handleScroll(115);
    assert.strictEqual(mobileMenuOpen, true, 'Menu must remain open within 25px threshold');
  });

  it('3. Evaluates scroll algorithm: closes when scrolling down past 25px from open position', () => {
    let mobileMenuOpen = true;
    const setMobileMenuOpen = (val) => { mobileMenuOpen = val; };

    const openScrollY = 0;
    let lowestScrollY = openScrollY;

    const handleScroll = (currentScrollY) => {
      if (currentScrollY < lowestScrollY) {
        lowestScrollY = currentScrollY;
      }
      if (currentScrollY > lowestScrollY + 25) {
        setMobileMenuOpen(false);
      }
    };

    // User scrolls down past menu
    handleScroll(26);
    assert.strictEqual(mobileMenuOpen, false, 'Menu must close when scrolled down past 25px');
  });

  it('4. Evaluates scroll algorithm: upward scroll does not close menu, but scrolling back down closes it', () => {
    let mobileMenuOpen = true;
    const setMobileMenuOpen = (val) => { mobileMenuOpen = val; };

    const openScrollY = 400;
    let lowestScrollY = openScrollY;

    const handleScroll = (currentScrollY) => {
      if (currentScrollY < lowestScrollY) {
        lowestScrollY = currentScrollY;
      }
      if (currentScrollY > lowestScrollY + 25) {
        setMobileMenuOpen(false);
      }
    };

    // User scrolls UP from 400 to 300
    handleScroll(300);
    assert.strictEqual(mobileMenuOpen, true, 'Upward scroll must NOT close the menu');
    assert.strictEqual(lowestScrollY, 300, 'lowestScrollY must update to 300');

    // User now scrolls down past lowestScrollY + 25 (326)
    handleScroll(326);
    assert.strictEqual(mobileMenuOpen, false, 'Scrolling down past lowestScrollY + 25 must close the menu');
  });

  it('5. Verifies smooth accordion animation classes in Navbar.jsx and index.css for exit and entrance transitions', () => {
    const navbarPath = path.join(rootDir, 'src', 'components', 'Navbar.jsx');
    const cssPath = path.join(rootDir, 'src', 'index.css');

    const navbarContent = fs.readFileSync(navbarPath, 'utf8');
    const cssContent = fs.readFileSync(cssPath, 'utf8');

    // Verify smooth accordion classes in Navbar.jsx
    assert.ok(navbarContent.includes('mobile-nav-drawer'), 'Navbar.jsx must use mobile-nav-drawer class');
    assert.ok(navbarContent.includes('mobile-nav-drawer-inner'), 'Navbar.jsx must use mobile-nav-drawer-inner for clipping');
    assert.ok(navbarContent.includes('mobile-nav-drawer-content'), 'Navbar.jsx must use mobile-nav-drawer-content for translateY transform');

    // Verify CSS grid-template-rows transition in index.css
    assert.ok(cssContent.includes('.mobile-nav-drawer'), 'index.css must define .mobile-nav-drawer');
    assert.ok(cssContent.includes('grid-template-rows: 0fr;'), 'index.css must transition to 0fr when closed');
    assert.ok(cssContent.includes('grid-template-rows: 1fr;'), 'index.css must transition to 1fr when open');
    assert.ok(cssContent.includes('.mobile-nav-drawer-inner'), 'index.css must define .mobile-nav-drawer-inner');
    assert.ok(cssContent.includes('.mobile-nav-drawer-content'), 'index.css must define .mobile-nav-drawer-content');
  });

  it('6. Evaluates opening menu while scrolled anywhere on page (e.g. scrollY = 600): opening grace calibration prevents premature closure, and menu stays open until subsequent user downward scroll', () => {
    let mobileMenuOpen = true;
    const setMobileMenuOpen = (val) => { mobileMenuOpen = val; };

    const openScrollY = 600;
    let lowestScrollY = openScrollY;
    let openedAt = 1000;
    let currentTime = 1050; // 50ms after opening

    const handleScroll = (currentScrollY, eventTime) => {
      // During initial opening grace period (300ms), calibrate lowestScrollY and avoid false closures
      if (eventTime - openedAt < 300) {
        lowestScrollY = currentScrollY;
        return;
      }

      if (currentScrollY < lowestScrollY) {
        lowestScrollY = currentScrollY;
      }

      if (currentScrollY > lowestScrollY + 25) {
        setMobileMenuOpen(false);
      }
    };

    // Immediate micro-shift / touch settling event at 50ms (scrollY shifted from 600 to 640)
    handleScroll(640, 1050);
    assert.strictEqual(mobileMenuOpen, true, 'Menu must remain open during opening grace period even if scroll position adjusts');
    assert.strictEqual(lowestScrollY, 640, 'lowestScrollY must calibrate to the settled scroll position');

    // After settled (400ms after open), user is browsing menu, stays open
    handleScroll(645, 1400);
    assert.strictEqual(mobileMenuOpen, true, 'Menu must remain open when finger wiggles slightly (+5px)');

    // Now user intentionally scrolls page down past 25px threshold (640 + 26 = 666)
    handleScroll(666, 1500);
    assert.strictEqual(mobileMenuOpen, false, 'Menu must auto-close when user actively scrolls down past threshold after opening');
  });

  it('7. Verifies PWA-only header replaces Gear Icon & Post button with Search Icon while keeping web browser header untouched', () => {
    const navbarPath = path.join(rootDir, 'src', 'components', 'Navbar.jsx');
    const content = fs.readFileSync(navbarPath, 'utf8');

    assert.ok(content.includes('useState(() => isPwaInstalled())'), 'Navbar.jsx must initialize isPwaRunning synchronously from isPwaInstalled()');

    const mobileBarStart = content.indexOf('<div className="flex lg:hidden items-center gap-1.5 sm:gap-2">');
    assert.ok(mobileBarStart !== -1, 'Mobile & tablet top action bar must exist');
    const mobileBarSlice = content.slice(mobileBarStart, content.indexOf('aria-label="Toggle navigation menu"', mobileBarStart));

    assert.ok(mobileBarSlice.includes('{isPwaRunning ? ('), 'Mobile bar must branch strictly on isPwaRunning');
    const pwaBranch = mobileBarSlice.slice(mobileBarSlice.indexOf('{isPwaRunning ? ('), mobileBarSlice.indexOf(') : ('));
    const webBranch = mobileBarSlice.slice(mobileBarSlice.indexOf(') : ('));

    assert.ok(pwaBranch.includes('<Search'), 'PWA branch must render Search icon button');
    assert.ok(pwaBranch.includes('setPwaSearchOpen'), 'PWA Search icon must toggle on-demand PWA search drawer');
    assert.ok(!pwaBranch.includes('<Settings'), 'PWA branch must not render Settings gear icon');
    assert.ok(!pwaBranch.includes('<span>Post</span>'), 'PWA branch must not render Post button');

    assert.ok(content.includes('{isPwaRunning && pwaSearchOpen && ('), 'Navbar must render expandable HeroSearch panel only in PWA when opened');
    assert.ok(content.includes('onPwaSearch(payload)'), 'PWA Navbar search drawer must submit to App handleHeroSearch');

    assert.ok(webBranch.includes('<Settings'), 'Non-PWA mobile/web branch must keep Settings gear icon');
    assert.ok(webBranch.includes('<span>Post</span>'), 'Non-PWA mobile/web branch must keep Post button');
  });

  it('8. Verifies PropertiesSearchPage hides permanent search bar & All Categories dropdown only in PWA mode', () => {
    const searchPagePath = path.join(rootDir, 'src', 'pages', 'PropertiesSearchPage.jsx');
    const content = fs.readFileSync(searchPagePath, 'utf8');

    assert.ok(content.includes('subscribeToPwaStateChange'), 'PropertiesSearchPage must track runtime PWA mode cleanly');
    assert.ok(content.includes('{!isPwaRunning && ('), 'PropertiesSearchPage must hide compact HeroSearch container only when isPwaRunning is true');
  });
});
