import { dbListAllProfiles } from './azureSql.ts';
import { resolveAuthoritativeBlocks } from './blockSync.ts';
import { getBingSiteVerification, getCanonicalSiteOrigin, getGoogleSiteVerification } from './env.ts';
import { firebaseGetAllProfiles } from './firebaseServer.ts';
import { escapeHtml, safeJsonLd, truncate } from './html.ts';
import { ogImageAddress, pageAddress } from './site.ts';
import { loadPublicPage, version, type PublicPageServerData } from './publicPage.ts';
import {
  getSearchEngineStatusAsync,
  notifyIndexNow,
  submitSitemapsIfDueAsync,
  submitSitemapsToSearchEngines,
} from './searchEngines.ts';
import { appendSeoIntegrationEvent, listSeoIntegrationEvents } from './seoIntegrationsStore.ts';
import { classifySegment, isPrivilegedEmailServer, PRIVATE_ROUTES } from './usernames.ts';
import { isNewerTimestamp } from './profileMerge.ts';
import { normalizeSocialUrl } from '../../src/lib/urls.ts';
import { copy } from '../../src/content/copy.ts';
import {
  buildProfileSeoDescription as buildSharedProfileSeoDescription,
  buildProfileSeoTitle as buildSharedProfileSeoTitle,
} from '../../src/lib/seoMeta.ts';
import {
  MAIN_SEO_DESCRIPTION,
  MAIN_SEO_TITLE,
  SITE_SEO_PAGES,
  STATIC_SEO_LASTMOD,
} from '../../src/lib/siteSeo.ts';

export { MAIN_SEO_TITLE, MAIN_SEO_DESCRIPTION };

export const DEFAULT_SITEMAP_PAGE_SIZE = 50000;

function ensureHttpsOrigin(origin: string): string {
  const raw = String(origin || '').trim().replace(/\/+$/, '');
  if (!raw) return getCanonicalSiteOrigin();
  try {
    const parsed = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
    const host = parsed.hostname.toLowerCase();
    const isLocal = host === 'localhost' || host === '127.0.0.1' || host.endsWith('.localhost');
    if (!isLocal) parsed.protocol = 'https:';
    const normalizedHost = parsed.host.toLowerCase() === 'www.iveo.site' ? 'iveo.site' : parsed.host;
    return `${parsed.protocol}//${normalizedHost}`;
  } catch {
    return getCanonicalSiteOrigin();
  }
}

export interface SeoUnifiedProfile {
  username: string;
  displayName: string;
  bio: string;
  avatarUrl: string | null;
  vibeId: string;
  plan: string;
  isPro?: boolean;
  status: 'active' | 'private' | 'unpublished' | 'deleted' | 'deleted_pending' | 'suspended';
  isPublished: boolean;
  hideFromSearch: boolean;
  customSeoTitle: string | null;
  customSeoDescription: string | null;
  socials: Record<string, string>;
  activeBlockCount?: number;
  updatedAt: string;
  source: 'database' | 'firebase';
}

const SYNTHETIC_TEST_HANDLE_PATTERNS: RegExp[] = [
  /^(test|demo)([_-].*|\d+)?$/i,
  /^(free|pro)user\d*$/i,
  /^tmp[_-]?banner/i,
  /^old-\d+$/i,
  /^seo-rename-(old|new)-\d+$/i,
  /^(verifytemp|themeverify|verif|renm)\d+$/i,
];

export function isSyntheticTestHandle(username: string | null | undefined): boolean {
  const clean = (username || '').toLowerCase().trim();
  if (!clean) return true;
  return SYNTHETIC_TEST_HANDLE_PATTERNS.some((rx) => rx.test(clean));
}

export interface IndexabilityDecision {
  indexable: boolean;
  reason: string;
  robotsDirective: 'index, follow' | 'noindex, nofollow';
  httpStatus: 200 | 404;
}

export interface ProfileSeoIssue {
  username: string;
  severity: 'error' | 'warning' | 'info';
  code: string;
  message: string;
}

interface SitemapState {
  lastGeneratedAt: string | null;
  lastInvalidatedAt: string | null;
  lastInvalidationReason: string | null;
  totalUrls: number;
  indexableProfiles: number;
  excludedProfiles: number;
  sitemapPages: number;
  cachedXml: Map<string, { xml: string; createdAt: number }>;
}

const sitemapState: SitemapState = {
  lastGeneratedAt: null,
  lastInvalidatedAt: null,
  lastInvalidationReason: null,
  totalUrls: 0,
  indexableProfiles: 0,
  excludedProfiles: 0,
  sitemapPages: 1,
  cachedXml: new Map(),
};

export function invalidateSitemapCache(reason: string): void {
  sitemapState.cachedXml.clear();
  sitemapState.lastInvalidatedAt = new Date().toISOString();
  sitemapState.lastInvalidationReason = reason;
}

const pendingIndexNowUrls = new Set<string>();
const pendingIndexNowScopes = new Set<string>();
let pendingIndexNowTimer: ReturnType<typeof setTimeout> | null = null;
const PROFILE_SEO_DEBOUNCE_MS = 10_000;

export function clearPendingIndexNowQueueForTests(): void {
  if (pendingIndexNowTimer) {
    clearTimeout(pendingIndexNowTimer);
    pendingIndexNowTimer = null;
  }
  pendingIndexNowUrls.clear();
  pendingIndexNowScopes.clear();
}

export async function flushPendingIndexNowQueue(): Promise<{
  flushedCount: number;
  urls: string[];
}> {
  if (pendingIndexNowTimer) {
    clearTimeout(pendingIndexNowTimer);
    pendingIndexNowTimer = null;
  }
  if (pendingIndexNowUrls.size === 0) {
    return { flushedCount: 0, urls: [] };
  }
  const batchUrls = Array.from(pendingIndexNowUrls);
  const scopes = Array.from(pendingIndexNowScopes);
  pendingIndexNowUrls.clear();
  pendingIndexNowScopes.clear();

  const scope = scopes.length === 1 ? scopes[0] : '__batch__';
  await notifyIndexNow(batchUrls, { scope }).catch(() => {});
  await submitSitemapsIfDueAsync().catch(() => {});
  return { flushedCount: batchUrls.length, urls: batchUrls };
}

export async function notifyProfileSeoChanged(
  action: 'created' | 'updated' | 'deleted' | 'renamed',
  username: string,
  previousUsername?: string | null,
  options?: { debounceMs?: number }
): Promise<void> {
  const clean = (username || '').replace(/^@+/, '').toLowerCase().trim();
  if (!clean) return;
  invalidateSitemapCache(`${action}:${clean}`);

  const origin = getCanonicalSiteOrigin();
  const urls: string[] = [`${origin}/@${encodeURIComponent(clean)}`];
  if (previousUsername && previousUsername !== clean) {
    const prevClean = previousUsername.replace(/^@+/, '').toLowerCase().trim();
    if (prevClean) {
      urls.push(`${origin}/@${encodeURIComponent(prevClean)}`);
    }
  }

  appendSeoIntegrationEvent({
    type: `profile_${action}`,
    scope: clean,
    provider: 'seo',
    targetUrl: urls[0],
    httpStatus: null,
    outcome: 'info',
    detail: previousUsername ? `renamed from @${previousUsername}` : 'queued for batched IndexNow & sitemap refresh',
  }).catch(() => {});

  for (const u of urls) {
    pendingIndexNowUrls.add(u);
  }
  pendingIndexNowScopes.add(clean);

  const delayMs = options?.debounceMs ?? PROFILE_SEO_DEBOUNCE_MS;
  if (pendingIndexNowTimer) {
    clearTimeout(pendingIndexNowTimer);
  }
  pendingIndexNowTimer = setTimeout(() => {
    void flushPendingIndexNowQueue();
  }, delayMs);
  pendingIndexNowTimer.unref?.();
}

export function hasProfilePublicContent(profile: Partial<SeoUnifiedProfile> | null | undefined): boolean {
  if (!profile) return false;
  const hasBio = typeof profile.bio === 'string' && profile.bio.trim().length > 0;
  if (hasBio) return true;
  const hasSocials = Boolean(
    profile.socials &&
      typeof profile.socials === 'object' &&
      Object.values(profile.socials).some((val) => typeof val === 'string' && val.trim().length > 0)
  );
  if (hasSocials) return true;
  if (typeof profile.activeBlockCount === 'number' && profile.activeBlockCount > 0) return true;
  return false;
}

export function evaluateProfileIndexability(profile: Partial<SeoUnifiedProfile> | null | undefined): IndexabilityDecision {
  if (!profile || !profile.username) {
    return {
      indexable: false,
      reason: 'profile_not_found',
      robotsDirective: 'noindex, nofollow',
      httpStatus: 404,
    };
  }

  const clean = profile.username.toLowerCase().trim();
  if (PRIVATE_ROUTES.includes(clean)) {
    return {
      indexable: false,
      reason: 'reserved_system_route',
      robotsDirective: 'noindex, nofollow',
      httpStatus: 404,
    };
  }

  const status = profile.status || 'active';
  if (status === 'deleted' || status === 'deleted_pending') {
    return {
      indexable: false,
      reason: 'deleted_profile',
      robotsDirective: 'noindex, nofollow',
      httpStatus: 404,
    };
  }
  if (status === 'suspended') {
    return {
      indexable: false,
      reason: 'suspended_profile',
      robotsDirective: 'noindex, nofollow',
      httpStatus: 404,
    };
  }
  if (status === 'private' || status === 'unpublished' || profile.isPublished === false) {
    return {
      indexable: false,
      reason: status === 'private' ? 'private_profile' : 'unpublished_profile',
      robotsDirective: 'noindex, nofollow',
      httpStatus: 200,
    };
  }
  if (profile.hideFromSearch) {
    return {
      indexable: false,
      reason: 'hide_from_search_enabled',
      robotsDirective: 'noindex, nofollow',
      httpStatus: 200,
    };
  }
  if (!hasProfilePublicContent(profile)) {
    return {
      indexable: false,
      reason: 'empty_profile',
      robotsDirective: 'noindex, nofollow',
      httpStatus: 200,
    };
  }

  return {
    indexable: true,
    reason: 'eligible_public_profile',
    robotsDirective: 'index, follow',
    httpStatus: 200,
  };
}

export async function getAllUnifiedProfiles(): Promise<SeoUnifiedProfile[]> {
  const byUsername = new Map<string, SeoUnifiedProfile>();
  const todayIso = new Date().toISOString();

  const upsertIfNewer = (candidate: SeoUnifiedProfile) => {
    if (isSyntheticTestHandle(candidate.username)) return;
    const existing = byUsername.get(candidate.username);
    if (!existing || isNewerTimestamp(candidate.updatedAt, existing.updatedAt)) {
      byUsername.set(candidate.username, candidate);
    }
  };

  // 1. Firebase profiles
  try {
    const fbProfiles = await firebaseGetAllProfiles();
    for (const prof of fbProfiles) {
      const uname = typeof prof?.username === 'string' ? prof.username.toLowerCase().trim() : '';
      if (!uname || prof?.status === 'deleted' || prof?.status === 'deleted_pending') continue;
      const isPro = Boolean(prof.isPro || prof.plan === 'pro' || isPrivilegedEmailServer(prof.primaryEmail));
      upsertIfNewer({
        username: uname,
        displayName: prof.displayName || uname,
        bio: prof.bio || '',
        avatarUrl: prof.avatarUrl || null,
        vibeId: prof.vibeId || 'clean',
        plan: isPro ? 'pro' : (prof.plan || 'free'),
        isPro,
        status: prof.status || (prof.isPublished === false ? 'unpublished' : 'active'),
        isPublished: prof.isPublished !== false,
        hideFromSearch: Boolean(prof.hideFromSearch),
        customSeoTitle: prof.customSeoTitle || null,
        customSeoDescription: prof.customSeoDescription || null,
        socials: prof.socials || {},
        activeBlockCount: typeof prof.activeBlockCount === 'number' ? prof.activeBlockCount : undefined,
        updatedAt: prof.updatedAt || todayIso,
        source: 'firebase',
      });
    }
  } catch {}

  // 2. Azure SQL + Server Store (merged by updatedAt so newest write wins)
  try {
    const dbProfiles = await dbListAllProfiles();
    for (const prof of dbProfiles) {
      const uname = typeof prof?.username === 'string' ? prof.username.toLowerCase().trim() : '';
      if (!uname || prof?.status === 'deleted' || prof?.status === 'deleted_pending') continue;
      const isPro = Boolean(prof.isPro || prof.plan === 'pro' || isPrivilegedEmailServer(prof.primaryEmail));
      upsertIfNewer({
        username: uname,
        displayName: prof.displayName || uname,
        bio: prof.bio || '',
        avatarUrl: prof.avatarUrl || null,
        vibeId: prof.vibeId || 'clean',
        plan: isPro ? 'pro' : (prof.plan || 'free'),
        isPro,
        status: prof.status || (prof.isPublished === false ? 'unpublished' : 'active'),
        isPublished: prof.isPublished !== false,
        hideFromSearch: Boolean(prof.hideFromSearch),
        customSeoTitle: prof.customSeoTitle || null,
        customSeoDescription: prof.customSeoDescription || null,
        socials: prof.socials || {},
        activeBlockCount: typeof prof.activeBlockCount === 'number' ? prof.activeBlockCount : undefined,
        updatedAt: prof.updatedAt || todayIso,
        source: 'database',
      });
    }
  } catch {}

  const list = Array.from(byUsername.values());
  const needsBlockCount = list.filter(
    (p) =>
      p.isPublished !== false &&
      p.status === 'active' &&
      !p.hideFromSearch &&
      typeof p.activeBlockCount !== 'number' &&
      !hasProfilePublicContent(p)
  );

  // Backfill block counts for legacy records lacking activeBlockCount/bio/socials so empty profiles are excluded cleanly
  const BATCH_SIZE = 6;
  for (let i = 0; i < needsBlockCount.length; i += BATCH_SIZE) {
    const chunk = needsBlockCount.slice(i, i + BATCH_SIZE);
    await Promise.all(
      chunk.map(async (p) => {
        try {
          const blocks = await resolveAuthoritativeBlocks({ username: p.username, profile: p });
          const now = Date.now();
          p.activeBlockCount = (blocks || []).filter((b: any) => {
            if (!b || b.isActive === false || b.isArchived || b.isProtected) return false;
            if (b.startAt && Date.parse(b.startAt) > now) return false;
            if (b.endAt && Date.parse(b.endAt) <= now) return false;
            return true;
          }).length;
        } catch {
          p.activeBlockCount = 0;
        }
      })
    );
  }

  return list.sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
}

export function buildProfileSeoTitle(page: PublicPageServerData): string {
  return buildSharedProfileSeoTitle({
    username: page.username,
    displayName: page.displayName,
    customSeoTitle: page.customSeoTitle,
  });
}

export function buildProfileSeoDescription(page: PublicPageServerData): string {
  return buildSharedProfileSeoDescription({
    username: page.username,
    displayName: page.displayName,
    bio: page.bio,
    customSeoDescription: page.customSeoDescription,
  });
}

export function buildVerificationMetaTags(): string {
  const lines: string[] = [];
  const google = getGoogleSiteVerification();
  const bing = getBingSiteVerification();
  if (google) {
    lines.push(`<meta name="google-site-verification" content="${escapeHtml(google)}" />`);
  }
  if (bing) {
    lines.push(`<meta name="msvalidate.01" content="${escapeHtml(bing)}" />`);
  }
  return lines.join('\n    ');
}

export function buildPageBreadcrumbJsonLd(
  items: Array<{ name: string; url: string }>
): string {
  const jsonLd = {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: items.map((item, idx) => ({
      '@type': 'ListItem',
      position: idx + 1,
      name: item.name,
      item: item.url,
    })),
  };
  return `<script type="application/ld+json">${safeJsonLd(jsonLd)}</script>`;
}

export function buildInfoPageStructuredData(
  slug: string,
  canonicalUrl: string,
  title: string,
  description: string,
  canonicalOrigin: string,
  discoverProfiles?: Array<{ username: string; displayName: string }>
): string {
  const cleanOrigin = canonicalOrigin.replace(/\/+$/, '');
  const config = SITE_SEO_PAGES[slug as keyof typeof SITE_SEO_PAGES];
  const label = config?.breadcrumbLabel || slug;

  const scripts: string[] = [];

  const webPageJsonLd: Record<string, unknown> = {
    '@context': 'https://schema.org',
    '@type': slug === 'discover' ? 'CollectionPage' : 'WebPage',
    name: title,
    description,
    url: canonicalUrl,
    inLanguage: 'en',
    isPartOf: {
      '@type': 'WebSite',
      name: 'Iveo',
      url: `${cleanOrigin}/`,
    },
  };
  if (config?.keywords?.length) {
    webPageJsonLd.keywords = config.keywords.join(', ');
  }
  scripts.push(`<script type="application/ld+json">${safeJsonLd(webPageJsonLd)}</script>`);

  scripts.push(
    buildPageBreadcrumbJsonLd([
      { name: 'Home', url: `${cleanOrigin}/` },
      { name: label, url: canonicalUrl },
    ])
  );

  if (slug === 'pricing') {
    const pricingAppJsonLd = {
      '@context': 'https://schema.org',
      '@type': 'SoftwareApplication',
      name: 'Iveo – Link in Bio Platform',
      applicationCategory: 'BusinessApplication',
      operatingSystem: 'All',
      url: canonicalUrl,
      description,
      offers: [
        {
          '@type': 'Offer',
          name: 'Iveo Free Plan',
          price: '0',
          priceCurrency: 'USD',
          description: 'Unlimited links, 15 showcase blocks, 6 vibes, QR code studio, and digital business card export.',
        },
        {
          '@type': 'Offer',
          name: 'Iveo Pro Monthly',
          price: '6',
          priceCurrency: 'USD',
          description: 'All 12 vibes, 19 fonts, embeds, scheduling, password links, signup forms, and advanced analytics.',
        },
        {
          '@type': 'Offer',
          name: 'Iveo Pro Yearly',
          price: '60',
          priceCurrency: 'USD',
          description: 'Annual Iveo Pro plan with two months free.',
        },
      ],
    };
    scripts.push(`<script type="application/ld+json">${safeJsonLd(pricingAppJsonLd)}</script>`);
  }

  if (slug === 'discover' && Array.isArray(discoverProfiles) && discoverProfiles.length > 0) {
    const directoryListJsonLd = {
      '@context': 'https://schema.org',
      '@type': 'ItemList',
      name: 'Featured Iveo Creator Link in Bio Pages',
      numberOfItems: Math.min(discoverProfiles.length, 24),
      itemListElement: discoverProfiles.slice(0, 24).map((p, idx) => ({
        '@type': 'ListItem',
        position: idx + 1,
        name: `${p.displayName || `@${p.username}`} (@${p.username})`,
        url: `${cleanOrigin}/@${encodeURIComponent(p.username.replace(/^@+/, ''))}`,
      })),
    };
    scripts.push(`<script type="application/ld+json">${safeJsonLd(directoryListJsonLd)}</script>`);
  }

  if (slug === 'faq') {
    scripts.push(buildFaqHeadJsonLd());
  }

  return scripts.join('\n    ');
}

export function buildMainDomainHeadTags(requestOrigin?: string): string {
  const canonicalOrigin = getCanonicalSiteOrigin();
  const assetOrigin = requestOrigin || canonicalOrigin;
  const canonicalUrl = `${canonicalOrigin}/`;
  const homeMeta = SITE_SEO_PAGES.home;
  const ogImg = ogImageAddress(assetOrigin, undefined, undefined, 'home');
  const verifications = buildVerificationMetaTags();

  const orgJsonLd = {
    '@context': 'https://schema.org',
    '@type': 'Organization',
    name: 'Iveo',
    url: canonicalUrl,
    email: 'help@iveo.site',
    logo: `${canonicalOrigin}/icon-512.png`,
    sameAs: [
      'https://www.instagram.com/iveo.site',
      'https://youtube.com/@iveosite',
      'https://x.com/@iveosite',
    ],
    description: MAIN_SEO_DESCRIPTION,
  };

  const websiteJsonLd = {
    '@context': 'https://schema.org',
    '@type': 'WebSite',
    name: 'Iveo',
    url: canonicalUrl,
    description: MAIN_SEO_DESCRIPTION,
    potentialAction: {
      '@type': 'SearchAction',
      target: `${canonicalOrigin}/discover?q={search_term_string}`,
      'query-input': 'required name=search_term_string',
    },
  };

  const webAppJsonLd = {
    '@context': 'https://schema.org',
    '@type': 'WebApplication',
    name: 'Iveo – Best Link in Bio Platform (2027)',
    applicationCategory: 'BusinessApplication',
    operatingSystem: 'All',
    browserRequirements: 'Requires JavaScript and modern web browser',
    url: canonicalUrl,
    description: MAIN_SEO_DESCRIPTION,
    keywords: homeMeta.keywords.join(', '),
    featureList: [
      'Unlimited links, headers, and dividers',
      '15+ creator showcase blocks including YouTube, Spotify, SoundCloud, Bluesky, and Epidemic Sound embeds',
      'Custom QR code studio and HD digital business card export',
      'Privacy-first analytics without tracking cookies',
      'Link scheduling, password protection, and email/phone signup blocks',
      'Automatic SEO metadata, Open Graph cards, and XML sitemaps',
    ],
    offers: [
      {
        '@type': 'Offer',
        name: 'Free Plan',
        price: '0',
        priceCurrency: 'USD',
      },
      {
        '@type': 'Offer',
        name: 'Pro Plan',
        price: '5',
        priceCurrency: 'USD',
      },
    ],
  };

  return `<title>${escapeHtml(MAIN_SEO_TITLE)}</title>
    <meta name="description" content="${escapeHtml(MAIN_SEO_DESCRIPTION)}" />
    <meta name="robots" content="index, follow" />
    ${verifications}
    <link rel="canonical" href="${escapeHtml(canonicalUrl)}" />
    <meta property="og:type" content="website" />
    <meta property="og:locale" content="en_US" />
    <meta property="og:site_name" content="Iveo" />
    <meta property="og:title" content="${escapeHtml(MAIN_SEO_TITLE)}" />
    <meta property="og:description" content="${escapeHtml(MAIN_SEO_DESCRIPTION)}" />
    <meta property="og:url" content="${escapeHtml(canonicalUrl)}" />
    <meta property="og:image" content="${escapeHtml(ogImg)}" />
    <meta property="og:image:width" content="1200" />
    <meta property="og:image:height" content="630" />
    <meta property="og:image:type" content="image/png" />
    <meta property="og:image:alt" content="${escapeHtml(homeMeta.ogImageAlt)}" />
    <meta name="twitter:card" content="summary_large_image" />
    <meta name="twitter:site" content="@iveosite" />
    <meta name="twitter:title" content="${escapeHtml(MAIN_SEO_TITLE)}" />
    <meta name="twitter:description" content="${escapeHtml(MAIN_SEO_DESCRIPTION)}" />
    <meta name="twitter:image" content="${escapeHtml(ogImg)}" />
    <script type="application/ld+json">${safeJsonLd(orgJsonLd)}</script>
    <script type="application/ld+json">${safeJsonLd(websiteJsonLd)}</script>
    <script type="application/ld+json">${safeJsonLd(webAppJsonLd)}</script>`;
}

export function buildFaqHeadJsonLd(): string {
  const faqJsonLd = {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: copy.faq.items.map((item) => ({
      '@type': 'Question',
      name: item.question,
      acceptedAnswer: {
        '@type': 'Answer',
        text: item.answer,
      },
    })),
  };
  return `<script id="iveo-faq-jsonld" type="application/ld+json">${safeJsonLd(faqJsonLd)}</script>`;
}

export function buildLandingSsrHtml(requestOrigin?: string): string {
  const canonicalOrigin = getCanonicalSiteOrigin();
  const base = requestOrigin ? ensureHttpsOrigin(requestOrigin) : canonicalOrigin;
  const howSteps = copy.howItWorks.steps
    .map((s) => `<li><strong>${escapeHtml(s.title)}</strong>: ${escapeHtml(s.body)}</li>`)
    .join('');
  const featureItems = Object.values(copy.features.cards)
    .map((c) => `<li><strong>${escapeHtml(c.title)}</strong>: ${escapeHtml(c.body)}</li>`)
    .join('');
  const faqPreview = copy.faq.items
    .slice(0, 4)
    .map((f) => `<dt>${escapeHtml(f.question)}</dt><dd>${escapeHtml(f.answer)}</dd>`)
    .join('');

  return `<main id="iveo-ssr-home" style="max-width:960px;margin:0 auto;padding:48px 24px;font-family:Inter,system-ui,-apple-system,sans-serif;color:#111111;">
    <header style="display:flex;align-items:center;justify-content:space-between;gap:16px;padding-bottom:32px;border-bottom:1px solid #e5e5e5;">
      <a href="${escapeHtml(base)}/" style="font-weight:700;font-size:20px;color:#111111;text-decoration:none;">iveo</a>
      <nav aria-label="Primary navigation" style="display:flex;flex-wrap:wrap;gap:16px;font-size:14px;">
        <a href="${escapeHtml(base)}/about">About</a>
        <a href="${escapeHtml(base)}/discover">Discover</a>
        <a href="${escapeHtml(base)}/pricing">Pricing</a>
        <a href="${escapeHtml(base)}/faq">FAQ</a>
        <a href="${escapeHtml(base)}/login">Log in</a>
        <a href="${escapeHtml(base)}/signup">Get started</a>
      </nav>
    </header>
    <section style="padding:48px 0 32px;">
      <h1 style="font-size:40px;line-height:1.15;margin:0 0 16px;">${escapeHtml(copy.hero.headingPart1)} ${escapeHtml(copy.hero.headingPart2)} ${escapeHtml(copy.hero.headingAccent)}</h1>
      <p style="font-size:18px;line-height:1.6;color:#444444;max-width:640px;">${escapeHtml(copy.hero.lead)}</p>
      <p style="margin-top:20px;"><a href="${escapeHtml(base)}/signup" style="display:inline-block;padding:12px 20px;background:#111111;color:#ffffff;text-decoration:none;border-radius:10px;">Claim your iveo.site/@username</a></p>
    </section>
    <section style="padding:24px 0;">
      <h2>${escapeHtml(copy.howItWorks.heading)}</h2>
      <p>${escapeHtml(copy.howItWorks.lead)}</p>
      <ol>${howSteps}</ol>
    </section>
    <section style="padding:24px 0;">
      <h2>${escapeHtml(copy.features.heading)}</h2>
      <p>${escapeHtml(copy.features.lead)}</p>
      <ul>${featureItems}</ul>
    </section>
    <section style="padding:24px 0;">
      <h2>${escapeHtml(copy.pricing.heading)}</h2>
      <p>${escapeHtml(copy.pricing.lead)}</p>
      <p><a href="${escapeHtml(base)}/pricing">Compare Free and Pro plans</a></p>
    </section>
    <section style="padding:24px 0;">
      <h2>${escapeHtml(copy.faq.heading)}</h2>
      <dl>${faqPreview}</dl>
      <p><a href="${escapeHtml(base)}/faq">Read all frequently asked questions</a></p>
    </section>
    <footer style="padding-top:32px;border-top:1px solid #e5e5e5;font-size:14px;color:#666666;">
      <a href="${escapeHtml(base)}/about">About</a> ·
      <a href="${escapeHtml(base)}/discover">Discover creators</a> ·
      <a href="${escapeHtml(base)}/pricing">Pricing</a> ·
      <a href="${escapeHtml(base)}/faq">FAQ</a> ·
      <a href="${escapeHtml(base)}/privacy">Privacy Policy</a> ·
      <a href="${escapeHtml(base)}/terms">Terms of Service</a>
    </footer>
  </main>`;
}

export function buildAboutSsrHtml(requestOrigin?: string): string {
  const base = requestOrigin ? ensureHttpsOrigin(requestOrigin) : getCanonicalSiteOrigin();
  const principles = copy.principles.items
    .map((p) => `<li><strong>${escapeHtml(p.title)}</strong>: ${escapeHtml(p.body)}</li>`)
    .join('');
  return `<main id="iveo-ssr-about" style="max-width:760px;margin:48px auto;padding:24px;font-family:Inter,system-ui,sans-serif;color:#111111;">
    <h1>One calm home for everything you share</h1>
    <p>${escapeHtml(copy.hero.lead)}</p>
    <section>
      <h2>${escapeHtml(copy.principles.heading)}</h2>
      <ul>${principles}</ul>
    </section>
    <footer><a href="${escapeHtml(base)}/">Back to Iveo home</a> · <a href="${escapeHtml(base)}/faq">FAQ</a> · <a href="${escapeHtml(base)}/discover">Discover creators</a></footer>
  </main>`;
}

export function buildFaqSsrHtml(requestOrigin?: string): string {
  const base = requestOrigin ? ensureHttpsOrigin(requestOrigin) : getCanonicalSiteOrigin();
  const items = copy.faq.items
    .map((item) => `<dt>${escapeHtml(item.question)}</dt><dd>${escapeHtml(item.answer)}</dd>`)
    .join('');
  return `<main id="iveo-ssr-faq" style="max-width:760px;margin:48px auto;padding:24px;font-family:Inter,system-ui,sans-serif;color:#111111;">
    <h1>Frequently Asked Questions</h1>
    <p>${escapeHtml(copy.faq.leadPrefix)} help@iveo.site ${escapeHtml(copy.faq.leadSuffix)}</p>
    <dl>${items}</dl>
    <footer><a href="${escapeHtml(base)}/">Back to Iveo home</a> · <a href="${escapeHtml(base)}/about">About Iveo</a> · <a href="${escapeHtml(base)}/pricing">Pricing</a></footer>
  </main>`;
}

export function buildPricingSsrHtml(requestOrigin?: string): string {
  const base = requestOrigin ? ensureHttpsOrigin(requestOrigin) : getCanonicalSiteOrigin();
  return `<main id="iveo-ssr-pricing" style="max-width:860px;margin:48px auto;padding:24px;font-family:Inter,system-ui,sans-serif;color:#111111;">
    <h1>Iveo Pricing – Free &amp; Pro Plans</h1>
    <p>${escapeHtml(copy.pricing.lead)}</p>
    <section>
      <h2>Free Plan</h2>
      <p>Includes one page at iveo.site/@username, unlimited links, 15 showcase blocks, 6 vibes, 8 fonts, QR code studio, and digital business card export.</p>
    </section>
    <section>
      <h2>Pro Plan</h2>
      <p>${escapeHtml(copy.plan.upgradeSubheading)}</p>
    </section>
    <footer><a href="${escapeHtml(base)}/">Back to Iveo home</a> · <a href="${escapeHtml(base)}/faq">FAQ</a> · <a href="${escapeHtml(base)}/signup">Get started free</a></footer>
  </main>`;
}

export function buildLegalSsrHtml(
  requestOrigin: string | undefined,
  kind: 'privacy' | 'terms' | 'legal'
): string {
  const base = requestOrigin ? ensureHttpsOrigin(requestOrigin) : getCanonicalSiteOrigin();
  const isTerms = kind === 'terms';
  return `<main id="iveo-ssr-legal" style="max-width:760px;margin:48px auto;padding:24px;font-family:Inter,system-ui,sans-serif;color:#111111;">
    <h1>${isTerms ? 'Terms of Service' : kind === 'privacy' ? 'Privacy Policy' : 'Legal Information'}</h1>
    <p>${
      isTerms
        ? 'These terms govern your access to and use of iveo websites, APIs, and creator tools.'
        : 'This policy explains what minimal data iveo collects, privacy-respecting analytics, and creator data ownership rights.'
    }</p>
    <footer><a href="${escapeHtml(base)}/">Back to Iveo home</a> · <a href="${escapeHtml(base)}/privacy">Privacy Policy</a> · <a href="${escapeHtml(base)}/terms">Terms of Service</a></footer>
  </main>`;
}

export async function buildProfileSeoPayload(
  requestOrigin: string,
  page: PublicPageServerData
): Promise<{
  headTags: string;
  ssrBodyHtml: string;
  decision: IndexabilityDecision;
  stats?: {
    activeBlockCount: number;
    publicLinkCount: number;
    socialCount: number;
  };
}> {
  const canonicalOrigin = getCanonicalSiteOrigin();
  const canonical = pageAddress(canonicalOrigin, page.username);
  const pageVersion = await version(page);
  const name = page.displayName || `@${page.username}`;
  const pageTitle = buildProfileSeoTitle(page);
  const pageDescription = buildProfileSeoDescription(page);

  const ogImg = ogImageAddress(requestOrigin, page.username, pageVersion);

  const blocks = await resolveAuthoritativeBlocks({ username: page.username, profile: page }).catch(() => []);
  const now = new Date();
  const activePublicBlocks = (blocks || []).filter((b: any) => {
    if (!b || b.isActive === false || b.isArchived) return false;
    if (b.isProtected) return false;
    if (b.startAt && new Date(b.startAt) > now) return false;
    if (b.endAt && new Date(b.endAt) <= now) return false;
    return true;
  });

  const decision = evaluateProfileIndexability({
    username: page.username,
    bio: page.bio ?? undefined,
    socials: page.socials,
    activeBlockCount: activePublicBlocks.length,
    status: page.status || 'active',
    isPublished: page.isPublished !== false,
    hideFromSearch: page.hideFromSearch,
  });

  const publicLinks = activePublicBlocks.filter((b: any) => b.url);

  // Build sameAs strictly from verified / user-provided social profile links + OAuth-connected embed profiles
  const verifiedSocialUrls: string[] = Object.entries(page.socials || {})
    .filter(([, u]) => typeof u === 'string' && u.trim().length > 0)
    .map(([plat, u]) => normalizeSocialUrl(plat.toLowerCase().trim(), String(u)));

  for (const b of activePublicBlocks) {
    if (
      b.url &&
      (b.embedMeta?.connectedViaOAuth === true ||
        b.kind === 'youtube' ||
        b.kind === 'bluesky')
    ) {
      const formatted = String(b.url).trim();
      if (/^https?:\/\//i.test(formatted)) {
        verifiedSocialUrls.push(formatted);
      }
    }
  }

  const sameAs = Array.from(
    new Set(verifiedSocialUrls.filter((u) => /^https?:\/\//i.test(u)))
  );

  const personEntity: Record<string, unknown> = {
    '@type': 'Person',
    '@id': `${canonical}#person`,
    name,
    alternateName: [page.username, `@${page.username}`],
    identifier: page.username,
    url: canonical,
  };
  const truthfulBio = page.bio?.trim() || '';
  if (truthfulBio || pageDescription) {
    personEntity.description = truthfulBio || pageDescription;
  }
  if (page.avatarUrl) {
    personEntity.image = page.avatarUrl.startsWith('/')
      ? `${canonicalOrigin}${page.avatarUrl}`
      : page.avatarUrl;
  }
  if (sameAs.length > 0) {
    personEntity.sameAs = sameAs;
  }

  const profilePageJsonLd: Record<string, unknown> = {
    '@context': 'https://schema.org',
    '@type': 'ProfilePage',
    '@id': `${canonical}#profile`,
    url: canonical,
    name: pageTitle,
    description: pageDescription,
    inLanguage: 'en',
    mainEntityOfPage: {
      '@type': 'WebPage',
      '@id': canonical,
    },
    mainEntity: personEntity,
  };
  if (page.updatedAt) {
    profilePageJsonLd.dateModified = page.updatedAt;
  }

  const linkListJsonLd =
    publicLinks.length > 0
      ? {
          '@context': 'https://schema.org',
          '@type': 'ItemList',
          name: `${name} links and projects`,
          numberOfItems: Math.min(publicLinks.length, 30),
          itemListElement: publicLinks.slice(0, 30).map((b: any, idx: number) => ({
            '@type': 'ListItem',
            position: idx + 1,
            name: String(b.title || b.url),
            url: String(b.url),
          })),
        }
      : null;

  const { buildProfileSsrHeadTags } = await import('../../src/lib/blockTheme.ts');
  const ssrThemeTags = buildProfileSsrHeadTags({
    vibeId: page.vibeId,
    buttonShape: page.buttonShape || null,
    buttonColors: page.buttonColors || null,
    background: page.background || null,
    layoutSettings: page.layoutSettings || null,
    fontSettings: page.fontSettings || null,
    appearance: page.appearance || null,
    isPro: Boolean(page.isPro),
  });

  const bootstrapLinks = (blocks || [])
    .filter((b: any) => {
      if (!b || b.isActive === false || b.isArchived) return false;
      if (b.startAt && new Date(b.startAt) > now) return false;
      if (b.endAt && new Date(b.endAt) <= now) return false;
      return true;
    })
    .map((b: any) => ({
      id: b.id,
      kind: b.kind,
      title: b.title || '',
      url: b.isProtected ? null : (b.url || null),
      icon: b.icon || null,
      thumbnailPath: b.thumbnailPath || null,
      thumbnailUrl: b.thumbnailUrl || null,
      layout: b.layout || 'classic',
      embedProvider: b.embedProvider || null,
      embedMeta: b.embedMeta || null,
      isProtected: Boolean(b.isProtected),
      signup: b.signup || null,
      tipJar: b.tipJar || null,
      coffee: b.coffee || null,
      faq: b.faq || null,
      vcard: b.vcard || null,
      animation: b.animation || null,
      badge: b.badge || null,
      youtube: b.youtube || null,
      product: b.product || null,
      booking: b.booking || null,
      countdown: b.countdown || null,
      promo: b.promo || null,
      location: b.location || null,
      download: b.download || null,
      bluesky: b.bluesky || null,
      headerStyle: b.headerStyle || null,
    }));

  const ssrBootstrapPayload = {
    profile: {
      username: page.username,
      displayName: page.displayName || `@${page.username}`,
      bio: page.bio || '',
      avatarUrl: page.avatarUrl || null,
      avatarType: page.avatarType,
      avatarId: page.avatarId || null,
      vibeId: page.vibeId || 'clean',
      plan: page.plan || (page.isPro ? 'pro' : 'free'),
      isPro: Boolean(page.isPro),
      isVerified: Boolean(page.isVerified ?? page.isPro),
      isOwnerProfile: Boolean(page.isOwnerProfile),
      buttonShape: page.buttonShape || null,
      socials: page.socials || {},
      socialsPosition: page.socialsPosition || 'top',
      hideFromSearch: Boolean(page.hideFromSearch),
      hideFooter: Boolean(page.hideFooter && page.isPro),
      background: page.background || null,
      whatsappNumber: page.whatsappNumber || null,
      customSeoTitle: page.customSeoTitle || null,
      customSeoDescription: page.customSeoDescription || null,
      fontSettings: page.fontSettings || null,
      buttonColors: page.buttonColors || null,
      layoutSettings: page.layoutSettings || null,
      businessCard: page.businessCard || null,
      appearance: page.appearance || null,
      updatedAt: page.updatedAt || null,
    },
    links: bootstrapLinks,
  };

  const profileBreadcrumbsJsonLd = {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'Home', item: `${canonicalOrigin}/` },
      { '@type': 'ListItem', position: 2, name: 'Discover', item: `${canonicalOrigin}/discover` },
      { '@type': 'ListItem', position: 3, name: `@${page.username}`, item: canonical },
    ],
  };

  const headTags = `${ssrThemeTags}
    <title>${escapeHtml(pageTitle)}</title>
    <meta name="description" content="${escapeHtml(pageDescription)}" />
    <meta name="robots" content="${escapeHtml(decision.robotsDirective)}" />
    <link rel="canonical" href="${escapeHtml(canonical)}" />
    <meta property="og:type" content="profile" />
    <meta property="og:locale" content="en_US" />
    <meta property="og:site_name" content="Iveo" />
    <meta property="og:title" content="${escapeHtml(pageTitle)}" />
    <meta property="og:description" content="${escapeHtml(pageDescription)}" />
    <meta property="og:url" content="${escapeHtml(canonical)}" />
    <meta property="og:image" content="${escapeHtml(ogImg)}" />
    <meta property="og:image:type" content="image/png" />
    <meta property="og:image:width" content="1200" />
    <meta property="og:image:height" content="630" />
    <meta property="og:image:alt" content="${escapeHtml(name)}'s personal profile on Iveo" />
    <meta property="profile:username" content="${escapeHtml(page.username)}" />
    <meta name="twitter:card" content="summary_large_image" />
    <meta name="twitter:site" content="@iveosite" />
    <meta name="twitter:title" content="${escapeHtml(pageTitle)}" />
    <meta name="twitter:description" content="${escapeHtml(pageDescription)}" />
    <meta name="twitter:image" content="${escapeHtml(ogImg)}" />
    <script id="iveo-profile-jsonld" type="application/ld+json">${safeJsonLd(profilePageJsonLd)}</script>
    <script type="application/ld+json">${safeJsonLd(profileBreadcrumbsJsonLd)}</script>${
    linkListJsonLd
      ? `\n    <script id="iveo-profile-links-jsonld" type="application/ld+json">${safeJsonLd(linkListJsonLd)}</script>`
      : ''
  }
    <script id="iveo-ssr-bootstrap" type="application/json">${safeJsonLd(ssrBootstrapPayload)}</script>`;

  const resolvedAvatar = page.avatarUrl
    ? (page.avatarUrl.startsWith('/') ? `${requestOrigin}${page.avatarUrl}` : page.avatarUrl)
    : null;

  const ssrLinksHtml = publicLinks
    .slice(0, 30)
    .map(
      (b: any) =>
        `<li><a href="${escapeHtml(String(b.url))}" rel="noopener noreferrer">${escapeHtml(String(b.title || b.url))}</a></li>`
    )
    .join('');

  // Semantic HTML for active non-link content blocks (headers, FAQs, products, locations, bookings)
  const ssrRichBlocksHtml = activePublicBlocks
    .slice(0, 30)
    .map((b: any) => {
      if (b.kind === 'header' && b.title) {
        return `<h3>${escapeHtml(String(b.title))}</h3>`;
      }
      if (b.kind === 'faq' && Array.isArray(b.faq?.items) && b.faq.items.length > 0) {
        const qa = b.faq.items
          .filter((item: any) => item && item.question && item.answer)
          .slice(0, 10)
          .map(
            (item: any) =>
              `<dt>${escapeHtml(String(item.question))}</dt><dd>${escapeHtml(String(item.answer))}</dd>`
          )
          .join('');
        return qa ? `<section><h3>${escapeHtml(String(b.title || 'FAQ'))}</h3><dl>${qa}</dl></section>` : '';
      }
      if (b.kind === 'product' && (b.title || b.product?.description)) {
        return `<article><h3>${escapeHtml(String(b.title || 'Featured item'))}</h3>${
          b.product?.description ? `<p>${escapeHtml(String(b.product.description))}</p>` : ''
        }</article>`;
      }
      if (b.kind === 'location' && (b.location?.address || b.title)) {
        return `<p>${escapeHtml(String(b.title || ''))}${
          b.location?.address ? ` — ${escapeHtml(String(b.location.address))}` : ''
        }</p>`;
      }
      if (b.kind === 'booking' && (b.title || b.booking?.description)) {
        return `<article><h3>${escapeHtml(String(b.title || 'Booking'))}</h3>${
          b.booking?.description ? `<p>${escapeHtml(String(b.booking.description))}</p>` : ''
        }</article>`;
      }
      return '';
    })
    .filter(Boolean)
    .join('');

  const ssrSocialsHtml = Object.entries(page.socials || {})
    .filter(([, val]) => typeof val === 'string' && val.trim().length > 0)
    .map(([plat, val]) => {
      const href = normalizeSocialUrl(plat.toLowerCase().trim(), String(val));
      return `<li><a href="${escapeHtml(href)}" rel="noopener noreferrer me">${escapeHtml(plat)}</a></li>`;
    })
    .join('');

  const ssrBodyHtml = `<main id="iveo-ssr-profile" class="iveo-ssr-only" data-username="${escapeHtml(page.username)}">
    <header>
      ${resolvedAvatar ? `<img src="${escapeHtml(resolvedAvatar)}" alt="${escapeHtml(name)} (@${escapeHtml(page.username)}) profile photo" width="96" height="96" />` : ''}
      <h1>${escapeHtml(name)}</h1>
      <p>@${escapeHtml(page.username)}</p>
      ${page.bio ? `<p>${escapeHtml(page.bio)}</p>` : ''}
    </header>
    ${ssrSocialsHtml ? `<nav aria-label="Social profiles"><ul>${ssrSocialsHtml}</ul></nav>` : ''}
    ${ssrLinksHtml ? `<section aria-label="Links"><h2>Links &amp; Projects</h2><ul>${ssrLinksHtml}</ul></section>` : ''}
    ${ssrRichBlocksHtml ? `<section aria-label="Featured content">${ssrRichBlocksHtml}</section>` : ''}
    <footer><a href="${escapeHtml(canonicalOrigin)}/">Create your own Iveo page</a> · <a href="${escapeHtml(canonicalOrigin)}/discover">Discover creators</a></footer>
  </main>`;

  return {
    headTags,
    ssrBodyHtml,
    decision,
    stats: {
      activeBlockCount: activePublicBlocks.length,
      publicLinkCount: publicLinks.length,
      socialCount: verifiedSocialUrls.length,
    },
  };
}

export async function buildDiscoverSsrData(
  requestOrigin: string,
  pageNum: number = 1
): Promise<{
  ssrBodyHtml: string;
  eligible: Array<{ username: string; displayName: string }>;
  totalPages: number;
  safePage: number;
}> {
  const canonicalOrigin = getCanonicalSiteOrigin();
  const profiles = await getAllUnifiedProfiles();
  const allEligible = profiles.filter((p) => evaluateProfileIndexability(p).indexable);
  const pageSize = 24;
  const totalPages = Math.max(1, Math.ceil(allEligible.length / pageSize));
  const safePage = Math.max(1, Math.min(pageNum, totalPages));
  const start = (safePage - 1) * pageSize;
  const eligible = allEligible.slice(start, start + pageSize);

  const items = eligible
    .map(
      (p) =>
        `<li><a href="${escapeHtml(pageAddress(requestOrigin, p.username))}">${escapeHtml(p.displayName || `@${p.username}`)} (@${escapeHtml(p.username)})</a>${p.bio ? ` — ${escapeHtml(truncate(p.bio, 110))}` : ''}</li>`
    )
    .join('');

  const navLinks: string[] = [];
  if (safePage > 1) {
    const prevHref = safePage === 2 ? '/discover' : `/discover?page=${safePage - 1}`;
    navLinks.push(`<a href="${escapeHtml(prevHref)}" rel="prev">Previous page</a>`);
  }
  if (safePage < totalPages) {
    navLinks.push(`<a href="/discover?page=${safePage + 1}" rel="next">Next page</a>`);
  }

  const ssrBodyHtml = `<main id="iveo-ssr-discover" style="max-width:860px;margin:48px auto;padding:24px;font-family:system-ui,sans-serif;">
    <h1>Discover Creators on Iveo</h1>
    <p>Browse public personal spaces, portfolios, and link hubs crafted by creators on Iveo.</p>
    <ul>${items}</ul>
    ${navLinks.length > 0 ? `<nav aria-label="Pagination">${navLinks.join(' · ')}</nav>` : ''}
    <footer><a href="${escapeHtml(canonicalOrigin)}/">Back to Iveo home</a> · <a href="${escapeHtml(canonicalOrigin)}/about">About</a> · <a href="${escapeHtml(canonicalOrigin)}/pricing">Pricing</a></footer>
  </main>`;

  return {
    ssrBodyHtml,
    eligible: eligible.map((p) => ({ username: p.username, displayName: p.displayName })),
    totalPages,
    safePage,
  };
}

export async function buildDiscoverSsrHtml(requestOrigin: string, pageNum: number = 1): Promise<string> {
  const { ssrBodyHtml } = await buildDiscoverSsrData(requestOrigin, pageNum);
  return ssrBodyHtml;
}

export function buildNotFoundProfileResult(origin: string, cleanSegment: string): {
  tags: string;
  ssrBodyHtml: string;
  httpStatus: 404;
} {
  const safeSeg = escapeHtml(cleanSegment.replace(/^@+/, ''));
  const ogImg = ogImageAddress(origin);
  const tags = `<title>Page not found (@${safeSeg}) | Iveo</title>
    <meta name="description" content="This Iveo profile could not be found." />
    <meta name="robots" content="noindex, nofollow" />
    <meta property="og:type" content="website" />
    <meta property="og:site_name" content="Iveo" />
    <meta property="og:title" content="Page not found | Iveo" />
    <meta property="og:image" content="${escapeHtml(ogImg)}" />`;

  const ssrBodyHtml = `<main id="iveo-ssr-404" style="max-width:560px;margin:64px auto;padding:24px;font-family:system-ui,sans-serif;text-align:center;">
    <h1>Profile not found</h1>
    <p>No active Iveo page exists at iveo.site/@${safeSeg}.</p>
    <p><a href="/">Claim iveo.site/@${safeSeg}</a> or <a href="/discover">discover creators on Iveo</a>.</p>
  </main>`;

  return { tags, ssrBodyHtml, httpStatus: 404 };
}

export function buildRobotsTxt(origin: string): string {
  const cleanOrigin = ensureHttpsOrigin(origin);
  return [
    'User-agent: *',
    'Allow: /',
    'Allow: /@*',
    'Allow: /about',
    'Allow: /faq',
    'Allow: /discover',
    'Allow: /pricing',
    'Allow: /assets/',
    'Allow: /api/og',
    'Disallow: /api/',
    '',
    `Sitemap: ${cleanOrigin}/sitemap.xml`,
  ].join('\n');
}

export interface SitemapEntry {
  loc: string;
  lastmod: string;
  changefreq: 'daily' | 'weekly';
  priority: string;
}

const INDEXABLE_STATIC_PATHS = ['about', 'faq', 'discover', 'pricing', 'privacy', 'terms'] as const;

export async function collectStaticSitemapEntries(origin: string): Promise<SitemapEntry[]> {
  const cleanOrigin = ensureHttpsOrigin(origin);
  const entries = new Map<string, SitemapEntry>();

  entries.set(`${cleanOrigin}/`, {
    loc: `${cleanOrigin}/`,
    lastmod: STATIC_SEO_LASTMOD,
    changefreq: SITE_SEO_PAGES.home.sitemapChangefreq || 'daily',
    priority: SITE_SEO_PAGES.home.sitemapPriority || '1.0',
  });

  for (const staticPath of INDEXABLE_STATIC_PATHS) {
    const meta = SITE_SEO_PAGES[staticPath];
    entries.set(`${cleanOrigin}/${staticPath}`, {
      loc: `${cleanOrigin}/${staticPath}`,
      lastmod: STATIC_SEO_LASTMOD,
      changefreq: meta?.sitemapChangefreq || 'weekly',
      priority:
        meta?.sitemapPriority ||
        (staticPath === 'discover' ? '0.9' : staticPath === 'about' || staticPath === 'faq' || staticPath === 'pricing' ? '0.8' : '0.5'),
    });
  }

  return Array.from(entries.values());
}

export async function collectProfileSitemapEntries(origin: string): Promise<{
  entries: SitemapEntry[];
  indexableProfiles: number;
  excludedProfiles: number;
}> {
  const cleanOrigin = ensureHttpsOrigin(origin);
  const today = new Date().toISOString().split('T')[0];
  const entries = new Map<string, SitemapEntry>();

  const allProfiles = await getAllUnifiedProfiles();
  let indexableProfiles = 0;
  let excludedProfiles = 0;

  for (const prof of allProfiles) {
    const decision = evaluateProfileIndexability(prof);
    if (!decision.indexable) {
      excludedProfiles += 1;
      continue;
    }

    indexableProfiles += 1;
    const loc = `${cleanOrigin}/@${encodeURIComponent(prof.username.replace(/^@+/, ''))}`;
    const lastmod =
      typeof prof.updatedAt === 'string' && prof.updatedAt.length >= 10
        ? prof.updatedAt.slice(0, 10)
        : today;

    entries.set(loc, {
      loc,
      lastmod,
      changefreq: 'daily',
      priority: '0.8',
    });
  }

  return {
    entries: Array.from(entries.values()),
    indexableProfiles,
    excludedProfiles,
  };
}

export async function collectSitemapEntries(origin: string): Promise<{
  entries: SitemapEntry[];
  indexableProfiles: number;
  excludedProfiles: number;
}> {
  const staticEntries = await collectStaticSitemapEntries(origin);
  const { entries: profileEntries, indexableProfiles, excludedProfiles } =
    await collectProfileSitemapEntries(origin);

  return {
    entries: [...staticEntries, ...profileEntries],
    indexableProfiles,
    excludedProfiles,
  };
}

function renderUrlsetXml(entries: SitemapEntry[]): string {
  const escXml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const body = entries
    .map(
      (e) =>
        `  <url>\n    <loc>${escXml(e.loc)}</loc>\n    <lastmod>${escXml(e.lastmod)}</lastmod>\n    <changefreq>${e.changefreq}</changefreq>\n    <priority>${e.priority}</priority>\n  </url>`
    )
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${body}\n</urlset>`;
}

export async function generatePagesSitemapXml(origin: string): Promise<{ xml: string; totalUrls: number }> {
  const cleanOrigin = ensureHttpsOrigin(origin);
  const entries = await collectStaticSitemapEntries(cleanOrigin);
  const xml = renderUrlsetXml(entries);
  sitemapState.cachedXml.set('pages', { xml, createdAt: Date.now() });
  return { xml, totalUrls: entries.length };
}

export async function generateProfilesSitemapXml(
  origin: string,
  pageNum: number = 1,
  pageSize: number = DEFAULT_SITEMAP_PAGE_SIZE
): Promise<{ xml: string; found: boolean; totalProfiles: number }> {
  const cleanOrigin = ensureHttpsOrigin(origin);
  const { entries } = await collectProfileSitemapEntries(cleanOrigin);
  const start = (pageNum - 1) * pageSize;
  if (pageNum < 1 || (entries.length > 0 && start >= entries.length) || (entries.length === 0 && pageNum > 1)) {
    return { xml: '', found: false, totalProfiles: entries.length };
  }
  const slice = entries.slice(start, start + pageSize);
  const xml = renderUrlsetXml(slice);
  return { xml, found: true, totalProfiles: entries.length };
}

export async function generateSitemapXml(
  origin: string,
  pageSize: number = DEFAULT_SITEMAP_PAGE_SIZE
): Promise<{ xml: string; totalUrls: number; pages: number; isIndex: boolean }> {
  const cleanOrigin = ensureHttpsOrigin(origin);
  const [staticEntries, profileResult] = await Promise.all([
    collectStaticSitemapEntries(cleanOrigin),
    collectProfileSitemapEntries(cleanOrigin),
  ]);
  const totalUrls = staticEntries.length + profileResult.entries.length;
  const profilePages = Math.max(1, Math.ceil(profileResult.entries.length / pageSize));
  const pages = 1 + profilePages;

  sitemapState.lastGeneratedAt = new Date().toISOString();
  sitemapState.totalUrls = totalUrls;
  sitemapState.indexableProfiles = profileResult.indexableProfiles;
  sitemapState.excludedProfiles = profileResult.excludedProfiles;
  sitemapState.sitemapPages = pages;

  const escXml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const today = new Date().toISOString().split('T')[0];
  const newestProfileLastmod = profileResult.entries.reduce(
    (latest, entry) => (entry.lastmod > latest ? entry.lastmod : latest),
    profileResult.entries[0]?.lastmod || today
  );

  const childSitemaps: string[] = [
    `  <sitemap>\n    <loc>${escXml(`${cleanOrigin}/sitemap-pages.xml`)}</loc>\n    <lastmod>${STATIC_SEO_LASTMOD}</lastmod>\n  </sitemap>`,
  ];

  if (profilePages === 1) {
    childSitemaps.push(
      `  <sitemap>\n    <loc>${escXml(`${cleanOrigin}/sitemap-profiles.xml`)}</loc>\n    <lastmod>${escXml(newestProfileLastmod)}</lastmod>\n  </sitemap>`
    );
  } else {
    for (let i = 1; i <= profilePages; i += 1) {
      childSitemaps.push(
        `  <sitemap>\n    <loc>${escXml(`${cleanOrigin}/sitemap-profiles-${i}.xml`)}</loc>\n    <lastmod>${escXml(newestProfileLastmod)}</lastmod>\n  </sitemap>`
      );
    }
  }

  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${childSitemaps.join('\n')}\n</sitemapindex>`;
  sitemapState.cachedXml.set('root', { xml, createdAt: Date.now() });
  return { xml, totalUrls, pages, isIndex: true };
}

export async function generateSitemapPageXml(
  origin: string,
  pageNum: number,
  pageSize: number = DEFAULT_SITEMAP_PAGE_SIZE
): Promise<{ xml: string; found: boolean }> {
  if (pageNum === 1) {
    const pagesRes = await generatePagesSitemapXml(origin);
    const profilesRes = await collectProfileSitemapEntries(origin);
    return {
      xml: renderUrlsetXml([...(await collectStaticSitemapEntries(origin)), ...profilesRes.entries.slice(0, pageSize)]),
      found: Boolean(pagesRes.xml),
    };
  }
  const { entries } = await collectSitemapEntries(origin);
  const start = (pageNum - 1) * pageSize;
  if (pageNum < 1 || start >= entries.length) {
    return { xml: '', found: false };
  }
  const slice = entries.slice(start, start + pageSize);
  return { xml: renderUrlsetXml(slice), found: true };
}

export async function buildLlmsTxt(origin: string): Promise<string> {
  const cleanOrigin = ensureHttpsOrigin(origin);
  const profiles = await getAllUnifiedProfiles();
  const eligible = profiles.filter((p) => evaluateProfileIndexability(p).indexable).slice(0, 50);

  const lines: string[] = [
    '# Iveo',
    '',
    '> Iveo is a personal link-in-bio, creator portfolio, and digital business card platform.',
    '',
    '## Core Pages',
    `- [Home](${cleanOrigin}/): Claim your Iveo @username page`,
    `- [Discover Creators](${cleanOrigin}/discover): Directory of public Iveo creator profiles`,
    `- [Pricing](${cleanOrigin}/pricing): Plans and creator features`,
    `- [Sitemap Index](${cleanOrigin}/sitemap.xml): XML sitemap index for pages and creator profiles`,
    `- [Pages Sitemap](${cleanOrigin}/sitemap-pages.xml): Platform marketing and legal URLs`,
    `- [Profiles Sitemap](${cleanOrigin}/sitemap-profiles.xml): Public iveo.site/@username profiles`,
    '',
    '## Public Creator Profiles',
    ...eligible.map(
      (p) =>
        `- [${p.displayName || `@${p.username}`} (@${p.username})](${cleanOrigin}/@${encodeURIComponent(
          p.username.replace(/^@+/, '')
        )})${p.bio ? `: ${p.bio.replace(/\s+/g, ' ').slice(0, 120)}` : ''}`
    ),
  ];

  return lines.join('\n');
}

export async function validateProfileSeo(origin: string, username: string) {
  const clean = (username || '').toLowerCase().trim();
  const canonicalOrigin = getCanonicalSiteOrigin();
  const segmentKind = classifySegment(clean);

  if (!clean || segmentKind === 'private' || segmentKind === 'invalid') {
    return {
      username: clean,
      found: false,
      indexable: false,
      httpStatus: 404,
      reason: segmentKind === 'private' ? 'private_route' : 'invalid_username',
      canonical: null,
      title: null,
      description: null,
      issues: [
        {
          username: clean,
          severity: 'error' as const,
          code: 'not_found_or_private',
          message: 'Username is invalid or reserved as a private application route.',
        },
      ],
    };
  }

  const page = await loadPublicPage(clean);
  if (!page) {
    return {
      username: clean,
      found: false,
      indexable: false,
      httpStatus: 404,
      reason: 'not_found',
      canonical: null,
      title: null,
      description: null,
      issues: [
        {
          username: clean,
          severity: 'error' as const,
          code: 'profile_not_found',
          message: 'No active public profile exists for this username (returns HTTP 404 + noindex).',
        },
      ],
    };
  }

  const payload = await buildProfileSeoPayload(origin, page);
  const title = buildProfileSeoTitle(page);
  const description = buildProfileSeoDescription(page);
  const canonical = pageAddress(canonicalOrigin, page.username);

  const issues: ProfileSeoIssue[] = [];
  if (!page.bio || page.bio.trim().length < 20) {
    issues.push({
      username: page.username,
      severity: 'warning',
      code: 'short_or_missing_bio',
      message: 'Bio is short or empty; fallback SEO description is used.',
    });
  }
  if (!page.avatarUrl) {
    issues.push({
      username: page.username,
      severity: 'info',
      code: 'default_avatar_og',
      message: 'Using dynamic monogram OG card because no custom avatar photo is uploaded.',
    });
  }
  if (!payload.decision.indexable) {
    issues.push({
      username: page.username,
      severity: 'warning',
      code: payload.decision.reason,
      message: `Profile is excluded from search indexing (${payload.decision.reason}).`,
    });
  }

  const pageVersion = await version(page);
  const bioTrimmed = (page.bio || '').trim();
  const hasCustomTitle = Boolean(page.customSeoTitle && page.customSeoTitle.trim());
  const hasCustomDescription = Boolean(page.customSeoDescription && page.customSeoDescription.trim());
  const stats = payload.stats || { activeBlockCount: 0, publicLinkCount: 0, socialCount: 0 };

  return {
    username: page.username,
    displayName: page.displayName,
    found: true,
    indexable: payload.decision.indexable,
    httpStatus: payload.decision.httpStatus,
    robotsDirective: payload.decision.robotsDirective,
    reason: payload.decision.reason,
    hideFromSearch: Boolean(page.hideFromSearch),
    customSeoTitle: page.customSeoTitle || null,
    customSeoDescription: page.customSeoDescription || null,
    canonical,
    title,
    description,
    ogImage: ogImageAddress(origin, page.username, pageVersion),
    checks: {
      bioLength: bioTrimmed.length,
      hasAvatar: Boolean(page.avatarUrl),
      hasCustomTitle,
      hasCustomDescription,
      titleLength: title.length,
      descriptionLength: description.length,
      activeBlockCount: stats.activeBlockCount,
      publicLinkCount: stats.publicLinkCount,
      socialCount: stats.socialCount,
      sitemapIncluded: Boolean(payload.decision.indexable),
      updatedAt: page.updatedAt || null,
    },
    issues,
  };
}

export async function getSeoHealthReport(
  origin: string,
  options?: {
    q?: string;
    filter?: 'all' | 'indexable' | 'excluded' | 'missing_bio' | 'missing_avatar' | 'custom_seo';
    page?: number;
    pageSize?: number;
  }
) {
  const allProfiles = await getAllUnifiedProfiles();
  await generateSitemapXml(origin);

  let indexableCount = 0;
  let nonIndexableCount = 0;
  let missingBioCount = 0;
  let missingAvatarCount = 0;
  let customSeoCount = 0;
  const issues: ProfileSeoIssue[] = [];
  const profileSummaries: Array<{
    username: string;
    displayName: string;
    status: string;
    indexable: boolean;
    reason: string;
    hasBio: boolean;
    hasAvatar: boolean;
    customSeo: boolean;
    updatedAt: string;
  }> = [];

  for (const prof of allProfiles) {
    const decision = evaluateProfileIndexability(prof);
    if (decision.indexable) {
      indexableCount += 1;
    } else {
      nonIndexableCount += 1;
    }

    const hasBio = Boolean(prof.bio && prof.bio.trim().length >= 15);
    const hasAvatar = Boolean(prof.avatarUrl);
    const hasCustomSeo = Boolean(prof.customSeoTitle || prof.customSeoDescription);
    if (!hasBio) {
      missingBioCount += 1;
      if (decision.indexable) {
        issues.push({
          username: prof.username,
          severity: 'warning',
          code: 'missing_bio',
          message: 'Public profile is missing a bio (recommended 50–150 characters for search snippets).',
        });
      }
    }
    if (!hasAvatar) {
      missingAvatarCount += 1;
    }
    if (hasCustomSeo) {
      customSeoCount += 1;
    }
    if (!decision.indexable) {
      issues.push({
        username: prof.username,
        severity: 'info',
        code: decision.reason,
        message: `Excluded from sitemap & Google Search (${decision.reason}).`,
      });
    }

    profileSummaries.push({
      username: prof.username,
      displayName: prof.displayName,
      status: prof.status,
      indexable: decision.indexable,
      reason: decision.reason,
      hasBio,
      hasAvatar,
      customSeo: hasCustomSeo,
      updatedAt: prof.updatedAt,
    });
  }

  const allowedFilters = new Set([
    'all',
    'indexable',
    'excluded',
    'missing_bio',
    'missing_avatar',
    'custom_seo',
  ]);
  const rawFilter = String(options?.filter || 'all').toLowerCase().trim();
  const activeFilter = allowedFilters.has(rawFilter)
    ? (rawFilter as 'all' | 'indexable' | 'excluded' | 'missing_bio' | 'missing_avatar' | 'custom_seo')
    : 'all';

  const byFilter = profileSummaries.filter((p) => {
    if (activeFilter === 'indexable') return p.indexable;
    if (activeFilter === 'excluded') return !p.indexable;
    if (activeFilter === 'missing_bio') return !p.hasBio;
    if (activeFilter === 'missing_avatar') return !p.hasAvatar;
    if (activeFilter === 'custom_seo') return p.customSeo;
    return true;
  });

  const q = String(options?.q || '').toLowerCase().trim();
  const filtered = q
    ? byFilter.filter(
        (p) =>
          p.username.includes(q) ||
          (p.displayName || '').toLowerCase().includes(q) ||
          (p.reason || '').toLowerCase().includes(q)
      )
    : byFilter;

  const pageSize = Math.max(1, Math.min(options?.pageSize ?? 25, 100));
  const totalFiltered = filtered.length;
  const totalPages = Math.max(1, Math.ceil(totalFiltered / pageSize));
  const safePage = Math.max(1, Math.min(options?.page ?? 1, totalPages));
  const start = (safePage - 1) * pageSize;

  const searchEngines = await getSearchEngineStatusAsync();
  const canonicalDomain = getCanonicalSiteOrigin();

  const allSitePages = Object.values(SITE_SEO_PAGES).map((p) => ({
    slug: p.slug,
    path: p.path,
    canonicalUrl: `${canonicalDomain}${p.path === '/' ? '/' : p.path}`,
    title: p.title,
    description: p.description,
    robots: p.robots,
    sitemapPriority: p.sitemapPriority || null,
    sitemapChangefreq: p.sitemapChangefreq || null,
    keywords: p.keywords,
  }));

  return {
    generatedAt: new Date().toISOString(),
    canonicalDomain,
    siteSeo: {
      indexablePages: allSitePages.filter((p) => p.robots === 'index, follow'),
      allPages: allSitePages,
      structuredDataTypes: [
        'Organization',
        'WebSite',
        'WebApplication',
        'SoftwareApplication',
        'CollectionPage',
        'FAQPage',
        'BreadcrumbList',
        'ProfilePage',
        'Person',
        'ItemList',
      ],
    },
    metrics: {
      totalProfiles: allProfiles.length,
      indexableProfiles: indexableCount,
      nonIndexableProfiles: nonIndexableCount,
      missingBioCount,
      missingAvatarCount,
      customSeoCount,
    },
    sitemap: {
      url: `${canonicalDomain}/sitemap.xml`,
      totalUrls: sitemapState.totalUrls,
      pages: sitemapState.sitemapPages,
      lastGeneratedAt: sitemapState.lastGeneratedAt,
      lastInvalidatedAt: sitemapState.lastInvalidatedAt,
      lastInvalidationReason: sitemapState.lastInvalidationReason,
    },
    searchEngines,
    issues: issues.slice(0, 50),
    profiles: filtered.slice(start, start + pageSize),
    profilesPagination: {
      page: safePage,
      pageSize,
      total: totalFiltered,
      totalPages,
      query: q,
      filter: activeFilter,
    },
  };
}

export async function buildUserSeoOverview(
  origin: string,
  username: string,
  isAdmin = false
) {
  const clean = (username || '').replace(/^@+/, '').toLowerCase().trim();
  const canonicalDomain = getCanonicalSiteOrigin();
  const [validation, events, engineStatus] = await Promise.all([
    validateProfileSeo(origin, clean),
    listSeoIntegrationEvents({ scope: clean, limit: 20 }),
    getSearchEngineStatusAsync(),
  ]);

  return {
    username: clean,
    isAdmin,
    canonicalDomain,
    publicUrl: pageAddress(canonicalDomain, clean),
    ogImageUrl: (validation as any).ogImage || ogImageAddress(canonicalDomain, clean),
    hideFromSearch: Boolean((validation as any).hideFromSearch),
    customSeoTitle: (validation as any).customSeoTitle || null,
    customSeoDescription: (validation as any).customSeoDescription || null,
    validation,
    sitemapIncluded: Boolean(validation.found && validation.indexable),
    sitemapUrl: `${canonicalDomain}/sitemap-profiles.xml`,
    engines: {
      gscActive: engineStatus.gscConfigured,
      bingActive: engineStatus.bingConfigured,
      indexNowActive: engineStatus.indexNowConfigured,
    },
    events: events.map((e) => ({
      id: e.id,
      at: e.at,
      type: e.type,
      provider: e.provider,
      targetUrl: e.targetUrl,
      httpStatus: e.httpStatus,
      outcome: e.outcome,
      detail: e.detail,
    })),
  };
}

export async function regenerateAndPingSitemap(origin: string) {
  invalidateSitemapCache('manual_admin_regenerate');
  const sitemapResult = await generateSitemapXml(origin);
  const submitResult = await submitSitemapsToSearchEngines({ force: true });
  return {
    ok: true,
    sitemap: {
      totalUrls: sitemapResult.totalUrls,
      pages: sitemapResult.pages,
      isIndex: sitemapResult.isIndex,
      generatedAt: sitemapState.lastGeneratedAt,
    },
    submission: submitResult,
  };
}
