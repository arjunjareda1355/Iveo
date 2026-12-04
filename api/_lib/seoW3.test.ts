import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TEMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'iveo-seo-w3-test-'));
process.env.IVEO_DATA_DIR = TEMP_DIR;
process.env.LOCAL_DATA_DIR = TEMP_DIR;
process.env.IVEO_DISABLE_REMOTE_DB = '1';

const { buildProfileSeoTitle: sharedTitle, buildProfileSeoDescription: sharedDesc, truncateAtWord } = await import(
  '../../src/lib/seoMeta.ts'
);
const { SITE_SEO_PAGES } = await import('../../src/lib/siteSeo.ts');
const { getSiteOrigin, getCanonicalSiteOrigin, getIndexNowKey } = await import('./env.ts');
const {
  buildProfileSeoTitle,
  buildProfileSeoDescription,
  buildRobotsTxt,
  buildMainDomainHeadTags,
  buildLandingSsrHtml,
  evaluateProfileIndexability,
  notifyProfileSeoChanged,
  flushPendingIndexNowQueue,
  clearPendingIndexNowQueueForTests,
  generatePagesSitemapXml,
  generateSitemapXml,
  buildLlmsTxt,
} = await import('./seoService.ts');
const { resolveSeoHeadForSegment, GET: pageGetHandler } = await import('../page.ts');
const { notifyIndexNow, clearGscCachesForTest } = await import('./searchEngines.ts');

const ENV_KEYS = [
  'SITE_URL',
  'VITE_SITE_ORIGIN',
  'APP_URL',
  'GSC_SITE_URL',
  'GOOGLE_SITE_VERIFICATION',
  'INDEXNOW_KEY',
  'BING_WEBMASTER_API_KEY',
] as const;
const savedEnv: Record<string, string | undefined> = {};
const originalFetch = globalThis.fetch;

describe('W3: Unified SEO metadata, canonical domain, SSR, IndexNow batching & 429 cooldown', () => {
  beforeEach(() => {
    for (const k of ENV_KEYS) {
      savedEnv[k] = process.env[k];
      delete process.env[k];
    }
    clearPendingIndexNowQueueForTests();
    clearGscCachesForTest();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    clearPendingIndexNowQueueForTests();
    for (const k of ENV_KEYS) {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    }
    clearGscCachesForTest();
  });

  it('truncates on word boundaries without ugly mid-word cuts', () => {
    const res = truncateAtWord('Digital product designer crafting simple everyday tools', 34);
    assert.ok(res.length <= 34);
    assert.ok(res.endsWith('…'));
    assert.ok(!res.endsWith('simp…'));
  });

  it('matches client seoMeta and server seoService title as "Name (@username) | Iveo" and clean bio description', () => {
    const bio = 'Independent filmmaker & colorist sharing short films and presets.';
    const sample = {
      username: 'maya',
      displayName: 'Maya Lin',
      bio,
      customSeoTitle: null,
      customSeoDescription: null,
    };

    const clientT = sharedTitle(sample);
    const serverT = buildProfileSeoTitle(sample as any);
    assert.equal(clientT, serverT);
    assert.equal(clientT, 'Maya Lin (@maya) | Iveo');
    assert.ok(clientT.length <= 65);

    const sameHandleTitle = sharedTitle({ username: 'maya', displayName: '@maya' });
    assert.equal(sameHandleTitle, '@maya | Iveo');

    const clientD = sharedDesc(sample);
    const serverD = buildProfileSeoDescription(sample as any);
    assert.equal(clientD, serverD);
    assert.equal(clientD, bio);
    assert.ok(!clientD.includes('— Discover'));
    assert.ok(clientD.length <= 160);

    // Strips HTML and respects custom overrides
    const customSample = {
      username: 'maya',
      displayName: 'Maya',
      customSeoTitle: '<b>Maya Custom</b> ' + 'A'.repeat(80),
      customSeoDescription: '<script>x</script>Custom bio summary ' + 'word '.repeat(40),
    };
    assert.ok(!buildProfileSeoTitle(customSample as any).includes('<b>'));
    assert.ok(buildProfileSeoTitle(customSample as any).length <= 70);
    assert.ok(!buildProfileSeoDescription(customSample as any).includes('<script>'));
    assert.ok(buildProfileSeoDescription(customSample as any).length <= 160);
  });

  it('prefers SITE_URL and strips www.iveo.site to canonical apex https://iveo.site', () => {
    process.env.SITE_URL = 'https://creator.iveo.site/';
    assert.equal(getSiteOrigin(), 'https://creator.iveo.site');
    assert.equal(getCanonicalSiteOrigin(), 'https://creator.iveo.site');

    delete process.env.SITE_URL;
    process.env.GSC_SITE_URL = 'https://www.iveo.site/';
    assert.equal(getCanonicalSiteOrigin(), 'https://iveo.site');
  });

  it('generates valid robots.txt without blocking noindex routes, clean sitemaps, and llms.txt', async () => {
    const robots = buildRobotsTxt('https://iveo.site');
    assert.ok(robots.includes('Allow: /@*'));
    assert.ok(robots.includes('Allow: /api/og'));
    assert.ok(robots.includes('Allow: /assets/'));
    assert.ok(robots.includes('Disallow: /api/'));
    assert.ok(!robots.includes('Disallow: /dashboard'));
    assert.ok(!robots.includes('Disallow: /admin'));
    assert.ok(!robots.includes('Disallow: /login'));
    assert.ok(robots.includes('Sitemap: https://iveo.site/sitemap.xml'));

    const pages = await generatePagesSitemapXml('https://iveo.site');
    assert.ok(pages.totalUrls >= 6);
    assert.ok(pages.xml.includes('<loc>https://iveo.site/</loc>'));
    assert.ok(pages.xml.includes('<loc>https://iveo.site/about</loc>'));
    assert.ok(pages.xml.includes('<loc>https://iveo.site/faq</loc>'));
    assert.ok(!pages.xml.includes('/embed'));
    assert.ok(!pages.xml.includes('/report'));

    const indexXml = await generateSitemapXml('https://iveo.site');
    assert.ok(indexXml.xml.includes('sitemap-pages.xml'));
    assert.ok(indexXml.xml.includes('sitemap-profiles.xml'));

    const llms = await buildLlmsTxt('https://iveo.site');
    assert.ok(llms.includes('# Iveo'));
  });

  it('marks empty or unpublished profiles as noindex and resolves homepage/FAQ/404 SSR accurately', async () => {
    process.env.GOOGLE_SITE_VERIFICATION = 'mocIHTvuxAAkMgQgFfQqRVfAo-g-t9YeN6O-Gn9PByg';

    const emptyDecision = evaluateProfileIndexability({
      username: 'emptycreator',
      bio: '',
      socials: {},
      activeBlockCount: 0,
      status: 'active',
      isPublished: true,
    });
    assert.equal(emptyDecision.indexable, false);
    assert.equal(emptyDecision.reason, 'empty_profile');
    assert.equal(emptyDecision.robotsDirective, 'noindex, nofollow');

    const activeDecision = evaluateProfileIndexability({
      username: 'maya',
      bio: '',
      socials: { instagram: 'maya' },
      activeBlockCount: 0,
      status: 'active',
      isPublished: true,
    });
    assert.equal(activeDecision.indexable, true);

    const homeTags = buildMainDomainHeadTags('https://iveo.site');
    assert.ok(homeTags.includes('content="mocIHTvuxAAkMgQgFfQqRVfAo-g-t9YeN6O-Gn9PByg"'));
    assert.ok(homeTags.includes('"@type":"Organization"'));
    assert.ok(homeTags.includes('"@type":"WebSite"'));
    assert.ok(!homeTags.includes('"@type":"FAQPage"'));

    const homeSsr = buildLandingSsrHtml('https://iveo.site');
    assert.equal((homeSsr.match(/<h1[\s>]/gi) || []).length, 1);
    assert.ok(homeSsr.includes('/about'));
    assert.ok(homeSsr.includes('/faq'));
    assert.ok(!homeSsr.includes('Simple. Connected. Personal.'));

    const faqResolved = await resolveSeoHeadForSegment('https://iveo.site', 'faq');
    assert.equal(faqResolved.httpStatus, 200);
    assert.ok(faqResolved.tags.includes('"@type":"FAQPage"'));
    assert.ok(faqResolved.ssrBodyHtml.includes('<h1>Frequently Asked Questions</h1>'));

    const missingResolved = await resolveSeoHeadForSegment('https://iveo.site', '@definitely-missing-handle-999');
    assert.equal(missingResolved.httpStatus, 404);
    assert.equal(missingResolved.xRobotsTag, 'noindex, nofollow');
    assert.ok(missingResolved.tags.includes('noindex, nofollow'));
  });

  it('batches rapid profile edits into one trailing IndexNow submission instead of sending per keystroke', async () => {
    process.env.SITE_URL = 'https://iveo.site';
    process.env.INDEXNOW_KEY = 'iveotestkey123456';

    const submittedBatches: string[][] = [];
    globalThis.fetch = (async (input: any, init?: any) => {
      const url = typeof input === 'string' ? input : String(input?.url || '');
      if (url === 'https://api.indexnow.org/IndexNow') {
        const body = JSON.parse(String(init?.body || '{}'));
        submittedBatches.push(body.urlList || []);
        return new Response('', { status: 202 });
      }
      return new Response('Unexpected URL', { status: 404 });
    }) as typeof fetch;

    await notifyProfileSeoChanged('updated', 'maya', null, { debounceMs: 5000 });
    await notifyProfileSeoChanged('updated', 'maya', null, { debounceMs: 5000 });
    await notifyProfileSeoChanged('renamed', 'maya-studio', 'maya', { debounceMs: 5000 });
    assert.equal(submittedBatches.length, 0);

    const flushed = await flushPendingIndexNowQueue();
    assert.equal(flushed.flushedCount, 2);
    assert.equal(submittedBatches.length, 1);
    assert.deepEqual(submittedBatches[0].sort(), [
      'https://iveo.site/@maya',
      'https://iveo.site/@maya-studio',
    ]);
  });

  it('calls capitalized https://api.indexnow.org/IndexNow and obeys 429 Retry-After cooldown', async () => {
    process.env.SITE_URL = 'https://iveo.site';
    process.env.INDEXNOW_KEY = 'iveotestkey123456';
    assert.equal(getIndexNowKey(), 'iveotestkey123456');

    const requestedUrls: string[] = [];
    globalThis.fetch = (async (input: any, init?: any) => {
      const url = typeof input === 'string' ? input : String(input?.url || '');
      requestedUrls.push(url);
      if (url === 'https://api.indexnow.org/IndexNow') {
        const body = JSON.parse(String(init?.body || '{}'));
        assert.equal(body.keyLocation, 'https://iveo.site/iveotestkey123456.txt');
        return new Response('Too Many Requests', {
          status: 429,
          headers: { 'Retry-After': '120' },
        });
      }
      return new Response('Unexpected URL', { status: 404 });
    }) as typeof fetch;

    const first = await notifyIndexNow(['https://iveo.site/@maya']);
    assert.equal(first.attempted, true);
    assert.equal(first.ok, false);
    assert.equal(first.status, 'indexnow_err_429');
    assert.deepEqual(requestedUrls, ['https://api.indexnow.org/IndexNow']);

    // Second immediate call should respect Retry-After cooldown without hitting network
    const second = await notifyIndexNow(['https://iveo.site/@maya']);
    assert.equal(second.attempted, false);
    assert.equal(second.ok, false);
    assert.equal(second.status, 'indexnow_cooldown');
    assert.equal(requestedUrls.length, 1);
  });

  it('enforces site-wide SEO registry length hygiene, 2027 JSON-LD, search noindex, private sub-routes, and Link canonical headers', async () => {
    for (const [slug, cfg] of Object.entries(SITE_SEO_PAGES)) {
      assert.ok(cfg.title.length > 0 && cfg.title.length <= 65, `${slug} title too long: ${cfg.title.length}`);
      assert.ok(
        cfg.description.length > 0 && cfg.description.length <= 165,
        `${slug} description too long: ${cfg.description.length}`
      );
    }

    const homeTags = buildMainDomainHeadTags('https://iveo.site');
    assert.ok(homeTags.includes('"@type":"WebApplication"'));
    assert.ok(homeTags.includes('2027'));

    const pricingResolved = await resolveSeoHeadForSegment('https://iveo.site', 'pricing');
    assert.equal(pricingResolved.httpStatus, 200);
    assert.equal(pricingResolved.canonicalUrl, 'https://iveo.site/pricing');
    assert.ok(pricingResolved.tags.includes('"@type":"BreadcrumbList"'));
    assert.ok(pricingResolved.tags.includes('"@type":"SoftwareApplication"'));
    assert.ok(pricingResolved.tags.includes('/api/og?page=pricing'));

    const discoverSearchResolved = await resolveSeoHeadForSegment('https://iveo.site', 'discover', {
      pageNum: 1,
      searchQuery: 'music',
    });
    assert.equal(discoverSearchResolved.httpStatus, 200);
    assert.equal(discoverSearchResolved.xRobotsTag, 'noindex, follow');
    assert.ok(discoverSearchResolved.tags.includes('content="noindex, follow"'));
    assert.ok(discoverSearchResolved.tags.includes('<link rel="canonical" href="https://iveo.site/discover" />'));

    for (const privatePath of [
      'dashboard/appearance/vibe',
      'dashboard/analytics',
      'admin/seo',
      'login/sso-callback',
      'account/billing',
    ]) {
      const priv = await resolveSeoHeadForSegment('https://iveo.site', privatePath);
      assert.equal(priv.httpStatus, 200);
      assert.equal(priv.xRobotsTag, 'noindex, nofollow');
      assert.ok(priv.tags.includes('content="noindex, nofollow"'), `${privatePath} missing noindex`);
    }

    const pricingRes = await pageGetHandler(new Request('https://iveo.site/pricing'));
    assert.equal(pricingRes.status, 200);
    assert.equal(pricingRes.headers.get('link'), '<https://iveo.site/pricing>; rel="canonical"');
    assert.equal(pricingRes.headers.get('x-robots-tag'), null);

    const privateRes = await pageGetHandler(new Request('https://iveo.site/dashboard/appearance/vibe'));
    assert.equal(privateRes.status, 200);
    assert.equal(privateRes.headers.get('x-robots-tag'), 'noindex, nofollow');
    assert.equal(privateRes.headers.get('link'), null);
  });
});

process.on('exit', () => {
  try {
    fs.rmSync(TEMP_DIR, { recursive: true, force: true });
  } catch {}
});
