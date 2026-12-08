import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { sanitizeSiteConfig, mergeSiteConfigWithDefaults, DEFAULT_SITE_CONFIG } from './mockApi.js';
import {
  EASELAND_SUPPORT_DISPLAY_LABEL,
  EASELAND_SUPPORT_PHONE_RAW,
  formatEaselandFooterPhoneDisplay,
  getEaselandTelHref,
  getEaselandWhatsAppHref,
  resolveEaselandSupportPhoneDigits
} from '../utils/easelandContact.js';

describe('EaseLand Site Config Sanitization & Zero-Claims Scrubbing Suite', () => {
  it('scrubs stale "Zero agents. Zero commission." hero subtitle and replaces with verified messaging', () => {
    const staleConfig = {
      homepage: {
        heroSubtitle: 'Zero agents. Zero commission. Explore land plots, houses, apartments, and commercial spaces on our interactive map across all of India.'
      }
    };

    const cleaned = sanitizeSiteConfig(staleConfig);
    assert.strictEqual(
      cleaned.homepage.heroSubtitle,
      '100% verified listings. Zero boundary disputes & crystal-clear titles. Explore land plots, houses, apartments, and commercial spaces on our interactive map across all of India.'
    );
  });

  it('scrubs zero-brokerage claims in footer tagline, sell page, and rent page', () => {
    const staleConfig = {
      footer: {
        tagline: 'EaseLand is India\'s premier direct property discovery and verification marketplace. Zero brokerage, 100% verified land titles and plot boundaries.'
      },
      rentPage: {
        subtitle: 'Save on high brokerage fees. EaseLand connects tenants directly with verified house owners and landlords across India.'
      },
      sellPage: {
        title: 'List Your Property Directly — Zero Brokerage Commission',
        subtitle: 'Receive direct customer enquiries with zero broker commission.'
      },
      branding: {
        slogan: 'Zero Brokerage. 100% Verified.'
      }
    };

    const cleaned = sanitizeSiteConfig(staleConfig);
    assert.strictEqual(cleaned.footer.tagline, DEFAULT_SITE_CONFIG.footer.tagline);
    assert.strictEqual(cleaned.rentPage.subtitle, DEFAULT_SITE_CONFIG.rentPage.subtitle);
    assert.strictEqual(cleaned.sellPage.title, DEFAULT_SITE_CONFIG.sellPage.title);
    assert.strictEqual(cleaned.sellPage.subtitle, DEFAULT_SITE_CONFIG.sellPage.subtitle);
    assert.strictEqual(cleaned.branding.slogan, DEFAULT_SITE_CONFIG.branding.slogan);
  });

  it('scrubs legacy FAQ referencing zero middleman commission', () => {
    const staleConfig = {
      faqs: [
        {
          id: 'faq-2',
          question: 'Are there any brokerage or hidden agent commissions?',
          answer: 'No. EaseLand is a 100% direct buyer-to-owner platform. Buyers contact property owners directly with zero middleman commissions.'
        }
      ]
    };

    const cleaned = sanitizeSiteConfig(staleConfig);
    assert.strictEqual(cleaned.faqs[0].id, 'faq-2');
    assert.strictEqual(cleaned.faqs[0].question, 'How does EaseLand ensure a safe and smooth property transaction?');
    assert.ok(cleaned.faqs[0].answer.includes('rigorous on-ground verification'));
  });

  it('preserves valid custom non-stale configuration values during merge', () => {
    const customConfig = {
      homepage: {
        heroTagline: 'Custom Verified Plots In Guntur',
        heroTitlePrefix: 'Explore Verified Properties '
      },
      navbar: {
        logoTextPrefix: 'Ease',
        logoTextSuffix: 'Land'
      }
    };

    const merged = mergeSiteConfigWithDefaults(customConfig);
    assert.strictEqual(merged.homepage.heroTagline, 'Custom Verified Plots In Guntur');
    assert.strictEqual(merged.homepage.heroTitlePrefix, 'Explore Verified Properties ');
    assert.strictEqual(merged.homepage.heroSubtitle, DEFAULT_SITE_CONFIG.homepage.heroSubtitle);
  });

  it('removes extra social media links and guarantees only Facebook and Instagram are present', () => {
    assert.strictEqual(DEFAULT_SITE_CONFIG.footer.socialFacebook, 'https://www.facebook.com/easeland.in');
    assert.strictEqual(DEFAULT_SITE_CONFIG.footer.socialInstagram, 'https://www.instagram.com/easeland.in');
    assert.strictEqual(DEFAULT_SITE_CONFIG.footer.socialTwitter, undefined);
    assert.strictEqual(DEFAULT_SITE_CONFIG.footer.socialLinkedin, undefined);
    assert.strictEqual(DEFAULT_SITE_CONFIG.footer.socialYoutube, undefined);

    const staleConfigWithExtraSocials = {
      footer: {
        socialTwitter: 'https://twitter.com/stale_handle',
        socialLinkedin: 'https://linkedin.com/company/stale_page',
        socialYoutube: 'https://youtube.com/@stale_channel'
      }
    };

    const sanitized = sanitizeSiteConfig(staleConfigWithExtraSocials);
    assert.strictEqual(sanitized.footer.socialTwitter, undefined);
    assert.strictEqual(sanitized.footer.socialLinkedin, undefined);
    assert.strictEqual(sanitized.footer.socialYoutube, undefined);
    assert.strictEqual(sanitized.footer.socialFacebook, 'https://www.facebook.com/easeland.in');
    assert.strictEqual(sanitized.footer.socialInstagram, 'https://www.instagram.com/easeland.in');
  });

  it('updates EaseLand contact to 9777044459 and displays visible number ONLY in the footer', () => {
    assert.strictEqual(EASELAND_SUPPORT_PHONE_RAW, '9777044459');
    assert.strictEqual(DEFAULT_SITE_CONFIG.footer.supportPhone, '9777044459');
    assert.strictEqual(DEFAULT_SITE_CONFIG.contact.phoneDisplay, EASELAND_SUPPORT_DISPLAY_LABEL);
    assert.strictEqual(formatEaselandFooterPhoneDisplay(''), '+91 97770 44459');
    assert.strictEqual(formatEaselandFooterPhoneDisplay('6300691560'), '+91 97770 44459');

    // Upgrades all legacy EaseLand contact numbers cleanly
    assert.strictEqual(resolveEaselandSupportPhoneDigits(''), '9777044459');
    assert.strictEqual(resolveEaselandSupportPhoneDigits('6300691560'), '9777044459');
    assert.strictEqual(resolveEaselandSupportPhoneDigits('+91 98765 43210'), '9777044459');
    assert.strictEqual(resolveEaselandSupportPhoneDigits('+91 98765 00000'), '9777044459');
    assert.strictEqual(getEaselandTelHref(''), 'tel:9777044459');
    assert.strictEqual(getEaselandWhatsAppHref('Hello'), 'https://wa.me/919777044459?text=Hello');

    const legacyCfg = {
      footer: { supportPhone: '+91 98765 43210' },
      contact: { phoneDisplay: '+91 98765 43210' }
    };
    const cleanedCfg = sanitizeSiteConfig(legacyCfg);
    assert.strictEqual(cleanedCfg.footer.supportPhone, '9777044459');
    assert.strictEqual(cleanedCfg.contact.phoneDisplay, EASELAND_SUPPORT_DISPLAY_LABEL);

    // Non-footer public components and index.html must never print legacy or new phone numbers directly
    const rootDir = process.cwd();
    const nonFooterFiles = [
      'index.html',
      'src/components/AnimatedPromotionBanner.jsx',
      'src/components/PropertyDetailsView.jsx',
      'src/pages/PropertyDetailPage.jsx'
    ];
    for (const rel of nonFooterFiles) {
      const content = fs.readFileSync(path.join(rootDir, rel), 'utf8');
      assert.ok(!content.includes('6300691560'), `${rel} must not contain stale 6300691560`);
      assert.ok(!content.includes('98765-43210'), `${rel} must not contain stale 98765-43210`);
      assert.ok(!content.includes('9777044459'), `${rel} must not expose raw 9777044459 directly`);
      assert.ok(!content.includes('formatEaselandFooterPhoneDisplay'), `${rel} must not display footer phone text`);
    }

    const appSource = fs.readFileSync(path.join(rootDir, 'src/App.jsx'), 'utf8');
    assert.ok(appSource.includes('formatEaselandFooterPhoneDisplay(siteConfig?.footer?.supportPhone)'));
    assert.ok(appSource.includes('getEaselandTelHref(siteConfig?.footer?.supportPhone)'));
    assert.ok(appSource.includes('<Phone className="w-3.5 h-3.5 text-brand-yellow shrink-0" />'));
    assert.ok(appSource.includes('<MessageCircle className="w-3.5 h-3.5 text-[#25D366] shrink-0" />'));
    assert.ok(appSource.includes('<Mail className="w-3.5 h-3.5 text-sky-400 shrink-0" />'));
  });

  it('removes officeAddress completely from footer UI and default CMS config', () => {
    assert.strictEqual(DEFAULT_SITE_CONFIG.footer.officeAddress, '');

    const staleAddrConfig = {
      footer: {
        officeAddress: 'Door No. 4-12-89, 4th Line Main, Brodipet, Guntur Central Mandal, Guntur, AP - 522002, India'
      }
    };
    const cleaned = sanitizeSiteConfig(staleAddrConfig);
    assert.strictEqual(cleaned.footer.officeAddress, '');

    const rootDir = process.cwd();
    const indexHtml = fs.readFileSync(path.join(rootDir, 'index.html'), 'utf8');
    const appSource = fs.readFileSync(path.join(rootDir, 'src/App.jsx'), 'utf8');
    assert.ok(!indexHtml.includes('4-12-89'));
    assert.ok(!indexHtml.includes('4th Line Main'));
    assert.ok(!indexHtml.includes('Guntur Central Mandal'));
    assert.ok(!appSource.includes('siteConfig?.footer?.officeAddress'));
  });
});
