/**
 * Shared Site-Wide SEO Configuration Registry
 * Single source of truth for page titles, meta descriptions, canonicals,
 * Open Graph image keys, and breadcrumb labels across backend SSR & React SPA.
 * Pure TypeScript — safe in both Node server and browser bundles.
 */

export type PublicSiteSeoSlug =
  | 'home'
  | 'about'
  | 'faq'
  | 'pricing'
  | 'discover'
  | 'privacy'
  | 'terms'
  | 'legal'
  | 'report';

export interface SiteSeoPageConfig {
  slug: PublicSiteSeoSlug;
  path: string;
  breadcrumbLabel: string;
  title: string;
  description: string;
  robots: 'index, follow' | 'noindex, nofollow';
  ogPageParam?: string;
  ogImageAlt: string;
  keywords: readonly string[];
  sitemapPriority?: string;
  sitemapChangefreq?: 'daily' | 'weekly';
}

export const STATIC_SEO_LASTMOD = '2026-12-03';

export const MAIN_SEO_TITLE = 'Iveo – Best Link in Bio 2027 | Free Creator Link Page';
export const MAIN_SEO_DESCRIPTION =
  'Built as the 2027 new link in bio platform. Share unlimited links, music, video embeds, QR codes, and digital business cards in one fast page—free forever.';

export const SITE_SEO_PAGES: Record<PublicSiteSeoSlug, SiteSeoPageConfig> = {
  home: {
    slug: 'home',
    path: '/',
    breadcrumbLabel: 'Home',
    title: MAIN_SEO_TITLE,
    description: MAIN_SEO_DESCRIPTION,
    robots: 'index, follow',
    ogPageParam: 'home',
    ogImageAlt: 'Iveo – Best Link in Bio 2027 for Creators and Brands',
    keywords: [
      'best link in bio 2027',
      '2027 new link in bio',
      'free link in bio platform',
      'creator bio link page',
      'digital business card',
      'linktree alternative',
    ],
    sitemapPriority: '1.0',
    sitemapChangefreq: 'daily',
  },
  about: {
    slug: 'about',
    path: '/about',
    breadcrumbLabel: 'About',
    title: 'About Iveo – The 2027 New Link in Bio Platform | Iveo',
    description:
      'Why Iveo is built as the best link in bio for creators, musicians, writers, and brands in 2027: instant speed, zero clutter, and privacy-first analytics.',
    robots: 'index, follow',
    ogPageParam: 'about',
    ogImageAlt: 'About Iveo – The 2027 New Link in Bio Platform',
    keywords: [
      '2027 new link in bio',
      'about iveo',
      'best link in bio for creators',
      'fast link in bio tool',
    ],
    sitemapPriority: '0.8',
    sitemapChangefreq: 'weekly',
  },
  faq: {
    slug: 'faq',
    path: '/faq',
    breadcrumbLabel: 'FAQ',
    title: 'Link in Bio FAQ – Plans, Setup & 2027 Features | Iveo',
    description:
      'Answers about Iveo: free link in bio plan limits, 2027 creator features, custom @usernames, privacy-first analytics, music & video embeds, and Pro tools.',
    robots: 'index, follow',
    ogPageParam: 'faq',
    ogImageAlt: 'Iveo Link in Bio Frequently Asked Questions',
    keywords: [
      'best free link in bio faq',
      'iveo pricing faq',
      'link in bio analytics privacy',
      '2027 link in bio comparison',
    ],
    sitemapPriority: '0.8',
    sitemapChangefreq: 'weekly',
  },
  pricing: {
    slug: 'pricing',
    path: '/pricing',
    breadcrumbLabel: 'Pricing',
    title: 'Pricing – Free & Pro Link in Bio Plans (2027) | Iveo',
    description:
      'Compare Iveo Free and Pro plans. Get the best free link in bio with unlimited links and QR codes, or upgrade for custom fonts, embeds, scheduling, and analytics.',
    robots: 'index, follow',
    ogPageParam: 'pricing',
    ogImageAlt: 'Iveo Free & Pro Link in Bio Pricing Plans',
    keywords: [
      'free link in bio',
      'best link in bio pricing 2027',
      'creator bio link plans',
      'iveo pro',
    ],
    sitemapPriority: '0.8',
    sitemapChangefreq: 'weekly',
  },
  discover: {
    slug: 'discover',
    path: '/discover',
    breadcrumbLabel: 'Discover',
    title: 'Discover Top Creators & Best Link in Bio Pages | Iveo',
    description:
      'Explore live creator bio pages, musicians, designers, and indie brands on Iveo—the fast 2027 link in bio platform built for personal identity.',
    robots: 'index, follow',
    ogPageParam: 'discover',
    ogImageAlt: 'Discover Creators & Link in Bio Pages on Iveo',
    keywords: [
      'best link in bio examples',
      'creator directory',
      '2027 link in bio showcase',
      'discover iveo creators',
    ],
    sitemapPriority: '0.9',
    sitemapChangefreq: 'weekly',
  },
  privacy: {
    slug: 'privacy',
    path: '/privacy',
    breadcrumbLabel: 'Privacy Policy',
    title: 'Privacy Policy | Iveo',
    description:
      'Read how Iveo protects creator and visitor data, cookie-free analytics privacy, and full account data export and ownership rights.',
    robots: 'index, follow',
    ogPageParam: 'privacy',
    ogImageAlt: 'Iveo Privacy Policy',
    keywords: ['iveo privacy policy', 'cookie-free link analytics'],
    sitemapPriority: '0.5',
    sitemapChangefreq: 'weekly',
  },
  terms: {
    slug: 'terms',
    path: '/terms',
    breadcrumbLabel: 'Terms of Service',
    title: 'Terms of Service | Iveo',
    description:
      'Terms of Service and acceptable use guidelines for Iveo personal link pages, custom handles, and creator tools.',
    robots: 'index, follow',
    ogPageParam: 'terms',
    ogImageAlt: 'Iveo Terms of Service',
    keywords: ['iveo terms of service'],
    sitemapPriority: '0.5',
    sitemapChangefreq: 'weekly',
  },
  legal: {
    slug: 'legal',
    path: '/legal',
    breadcrumbLabel: 'Legal',
    title: 'Legal Information | Iveo',
    description: 'Legal notices, ownership, and compliance details for Iveo (iveo.site).',
    robots: 'index, follow',
    ogPageParam: 'privacy',
    ogImageAlt: 'Iveo Legal Information',
    keywords: ['iveo legal'],
  },
  report: {
    slug: 'report',
    path: '/report',
    breadcrumbLabel: 'Report',
    title: 'Report a Page | Iveo',
    description:
      'Report a suspicious, impersonating, or policy-violating Iveo profile page for Trust & Safety review.',
    robots: 'noindex, nofollow',
    ogPageParam: 'home',
    ogImageAlt: 'Report a Page on Iveo',
    keywords: [],
  },
};

export function getPublicSiteSeoConfig(
  slug: string,
  options?: { origin?: string; pageNum?: number }
): {
  config: SiteSeoPageConfig;
  title: string;
  description: string;
  canonical: string;
} {
  const key = (slug || 'home').toLowerCase().trim() as PublicSiteSeoSlug;
  const config = SITE_SEO_PAGES[key] || SITE_SEO_PAGES.home;
  const origin = (options?.origin || 'https://iveo.site').replace(/\/+$/, '');
  const pageNum = Math.max(1, Number(options?.pageNum || 1) || 1);

  if (config.slug === 'discover' && pageNum > 1) {
    const title = config.title.includes(' | Iveo')
      ? config.title.replace(' | Iveo', ` (Page ${pageNum}) | Iveo`)
      : `${config.title} (Page ${pageNum})`;
    return {
      config,
      title,
      description: config.description,
      canonical: `${origin}/discover?page=${pageNum}`,
    };
  }

  return {
    config,
    title: config.title,
    description: config.description,
    canonical: `${origin}${config.path}`,
  };
}
