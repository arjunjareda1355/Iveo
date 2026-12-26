import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFile } from 'node:fs/promises';
import { getCanonicalSiteOrigin, getSiteOrigin } from './_lib/env.ts';
import { classifySegment, normalizeUsername } from './_lib/usernames.ts';
import { escapeHtml, injectHead, injectRootSsr } from './_lib/html.ts';
import { loadPublicPage, type PublicPageServerData } from './_lib/publicPage.ts';
import { dbGetRedirectTarget } from './_lib/azureSql.ts';
import { getPlatformSubdomainFromHost, ogImageAddress, pageAddress, type ServerPlatformSubdomain } from './_lib/site.ts';
import { getPublicSiteSeoConfig } from '../src/lib/siteSeo.ts';
import {
  buildAboutSsrHtml,
  buildDiscoverSsrData,
  buildFaqSsrHtml,
  buildInfoPageStructuredData,
  buildLandingSsrHtml,
  buildLegalSsrHtml,
  buildMainDomainHeadTags,
  buildNotFoundProfileResult,
  buildPricingSsrHtml,
  buildProfileSeoPayload,
  MAIN_SEO_DESCRIPTION,
  MAIN_SEO_TITLE,
} from './_lib/seoService.ts';

const PRIVATE_ROUTE_LABELS: Record<string, string> = {
  login: 'Log in',
  'login/sso-callback': 'Signing in',
  signup: 'Create your account',
  'signup/sso-callback': 'Completing sign up',
  'sso-callback': 'Signing in',
  dashboard: 'Dashboard',
  'dashboard/profiles': 'Profiles | Dashboard',
  'dashboard/appearance': 'Appearance | Dashboard',
  'dashboard/appearance/vibe': 'Vibes | Appearance',
  'dashboard/appearance/background': 'Backgrounds | Appearance',
  'dashboard/appearance/typography': 'Typography | Appearance',
  'dashboard/appearance/buttons': 'Buttons | Appearance',
  'dashboard/appearance/layout': 'Layout | Appearance',
  'dashboard/contacts': 'Contacts | Dashboard',
  'dashboard/analytics': 'Analytics | Dashboard',
  'dashboard/settings': 'Settings | Dashboard',
  onboarding: 'Welcome',
  account: 'Account',
  admin: 'Admin',
  'admin/seo': 'SEO Health & Search Console',
  seo: 'SEO Admin',
};

function resolvePrivateRouteLabel(cleanFull: string, firstSegment: string): string {
  if (PRIVATE_ROUTE_LABELS[cleanFull]) {
    return PRIVATE_ROUTE_LABELS[cleanFull];
  }
  if (cleanFull.startsWith('account/')) {
    return 'Account';
  }
  if (cleanFull.startsWith('login/')) {
    return 'Log in';
  }
  if (cleanFull.startsWith('signup/')) {
    return 'Create your account';
  }
  if (cleanFull.startsWith('dashboard/')) {
    return 'Dashboard';
  }
  return PRIVATE_ROUTE_LABELS[firstSegment] || 'Dashboard';
}

async function getShellTemplate(
  origin: string,
  requestOrigin?: string
): Promise<{ template: string; isFallback: boolean }> {
  const candidatePaths = [
    path.join(process.cwd(), 'dist', 'index.html'),
    fileURLToPath(new URL('../dist/index.html', import.meta.url)),
  ];
  for (const distPath of candidatePaths) {
    try {
      const content = await readFile(distPath, 'utf8');
      if (content && content.includes('</head>')) {
        return { template: content, isFallback: false };
      }
    } catch {}
  }

  const fetchOrigins = Array.from(new Set([requestOrigin, origin].filter(Boolean) as string[]));
  for (const baseOrigin of fetchOrigins) {
    try {
      const res = await fetch(`${baseOrigin}/index.html`, {
        signal: AbortSignal.timeout(2500),
      });
      if (res.ok) {
        const text = await res.text();
        if (text && text.includes('</head>') && /\/assets\/index-[^"']+\.js/i.test(text)) {
          return { template: text, isFallback: false };
        }
      }
    } catch {}
  }

  const fallback = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(MAIN_SEO_TITLE)}</title>
</head>
<body>
  <div id="root"></div>
</body>
</html>`;

  return { template: fallback, isFallback: true };
}

export async function GET(request: Request): Promise<Response> {
  return handleRequest(request, false);
}

export async function HEAD(request: Request): Promise<Response> {
  return handleRequest(request, true);
}

export async function POST(): Promise<Response> {
  return new Response(null, {
    status: 405,
    headers: { Allow: 'GET, HEAD' },
  });
}

export default async function handler(req: any, res?: any): Promise<Response | void> {
  if (req instanceof Request || (req && typeof req.text === 'function' && !res)) {
    const isHead = (req.method || '').toUpperCase() === 'HEAD';
    return handleRequest(req, isHead);
  }

  try {
    const method = (req.method || 'GET').toUpperCase();
    if (method === 'POST') {
      if (res && typeof res.status === 'function') {
        res.setHeader('Allow', 'GET, HEAD');
        return res.status(405).end();
      }
      return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD' } });
    }

    const isHead = method === 'HEAD';
    const protocol = (req.headers && req.headers['x-forwarded-proto']) || 'https';
    const host = (req.headers && (req.headers['x-forwarded-host'] || req.headers.host)) || 'iveo.site';
    const url = `${protocol}://${host}${req.url || '/'}`;

    const headers = new Headers();
    if (req.headers) {
      for (const [key, value] of Object.entries(req.headers)) {
        if (value) {
          if (Array.isArray(value)) {
            value.forEach((v) => headers.append(key, v));
          } else {
            headers.set(key, String(value));
          }
        }
      }
    }

    const webRequest = new Request(url, { method, headers });
    const webResponse = await handleRequest(webRequest, isHead);

    if (res && typeof res.status === 'function') {
      res.status(webResponse.status);
      webResponse.headers.forEach((val: string, key: string) => {
        res.setHeader(key, val);
      });
      if (isHead || !webResponse.body) {
        return res.end();
      }
      const text = await webResponse.text();
      return res.send(text);
    }

    return webResponse;
  } catch {
    if (res && typeof res.status === 'function') {
      return res.status(500).send('Internal Server Error');
    }
    return new Response('Internal Server Error', { status: 500 });
  }
}

export async function resolveSeoHeadForSegment(
  origin: string,
  rawSegment: string,
  options?: { pageNum?: number; searchQuery?: string; platformSubdomain?: ServerPlatformSubdomain | null }
): Promise<{
  tags: string;
  ssrBodyHtml: string;
  cacheControl: string;
  failed: boolean;
  foundProfile: boolean;
  httpStatus: 200 | 404 | 301;
  redirectLocation?: string;
  xRobotsTag?: string;
  canonicalUrl?: string;
}> {
  const canonicalOrigin = getCanonicalSiteOrigin();
  const cleanFull = (rawSegment || '').replace(/^\/+|\/+$/g, '').toLowerCase();
  const firstSegment = cleanFull.split('/')[0] || '';
  const platformSub = options?.platformSubdomain || null;

  if (platformSub === 'mcp' || platformSub === 'api' || platformSub === 'auth') {
    const title =
      platformSub === 'mcp'
        ? 'Iveo MCP Server'
        : platformSub === 'api'
          ? 'Iveo Developer API'
          : 'Sign in | Iveo';
    const tags = `<title>${escapeHtml(title)}</title>
    <meta name="robots" content="noindex, nofollow" />`;
    return {
      tags,
      ssrBodyHtml: '',
      cacheControl: 'no-store',
      failed: false,
      foundProfile: false,
      httpStatus: 200,
      xRobotsTag: 'noindex, nofollow',
    };
  }

  if (firstSegment === 'embed') {
    const rawUser = cleanFull.split('/')[1] || '';
    const cleanUser = rawUser.replace(/^@+/, '');
    const title = cleanUser ? `@${cleanUser} Embed | Iveo` : 'Iveo Profile Embed';
    const ogImg = cleanUser ? `${origin}/api/og?u=${encodeURIComponent(cleanUser)}` : ogImageAddress(origin);
    const tags = `<title>${escapeHtml(title)}</title>
    <meta name="robots" content="noindex, nofollow" />
    <meta property="og:title" content="${escapeHtml(title)}" />
    <meta property="og:image" content="${escapeHtml(ogImg)}" />`;
    return {
      tags,
      ssrBodyHtml: '',
      cacheControl: 'public, s-maxage=120, stale-while-revalidate=600',
      failed: false,
      foundProfile: false,
      httpStatus: 200,
      xRobotsTag: 'noindex, nofollow',
    };
  }

  if (!cleanFull || ['@vite', '@react-refresh', '@fs', '@id'].includes(firstSegment)) {
    if (platformSub === 'profile') {
      return {
        tags: `<title>Profiles | Iveo</title>\n    <meta name="robots" content="noindex, nofollow" />`,
        ssrBodyHtml: '',
        cacheControl: 'no-store',
        failed: false,
        foundProfile: false,
        httpStatus: 200,
        xRobotsTag: 'noindex, nofollow',
      };
    }
    return {
      tags: buildMainDomainHeadTags(origin),
      ssrBodyHtml: buildLandingSsrHtml(origin),
      cacheControl: 'public, s-maxage=300, stale-while-revalidate=3600',
      failed: false,
      foundProfile: false,
      httpStatus: 200,
      canonicalUrl: `${canonicalOrigin}/`,
    };
  }

  const hasAtPrefix = firstSegment.startsWith('@');
  const segmentKind = classifySegment(firstSegment);
  const allowProfileLookup =
    (hasAtPrefix || platformSub === 'profile') &&
    (segmentKind === 'username' || (hasAtPrefix && segmentKind === 'reserved')) &&
    !cleanFull.includes('/');
  let pageData: PublicPageServerData | null = null;
  let failed = false;

  if (allowProfileLookup) {
    const cleanUser = normalizeUsername(firstSegment);
    if (cleanUser) {
      try {
        pageData = await loadPublicPage(cleanUser);
      } catch {
        failed = true;
      }

      if (!pageData && !failed) {
        const redirectTarget = await dbGetRedirectTarget(cleanUser).catch(() => null);
        if (redirectTarget) {
          return {
            tags: '',
            ssrBodyHtml: '',
            cacheControl: 'public, max-age=300',
            failed: false,
            foundProfile: false,
            httpStatus: 301,
            redirectLocation: `/@${encodeURIComponent(redirectTarget.replace(/^@+/, ''))}`,
          };
        }
      }
    }
  }

  if (pageData) {
    const { headTags, ssrBodyHtml, decision } = await buildProfileSeoPayload(origin, pageData);
    return {
      tags: headTags,
      ssrBodyHtml,
      cacheControl: decision.indexable
        ? 'public, s-maxage=60, stale-while-revalidate=600'
        : 'no-store',
      failed,
      foundProfile: true,
      httpStatus: decision.httpStatus,
      xRobotsTag: decision.indexable ? undefined : 'noindex, nofollow',
      canonicalUrl: decision.indexable ? pageAddress(canonicalOrigin, pageData.username) : undefined,
    };
  }

  if (segmentKind === 'private') {
    const routeLabel = resolvePrivateRouteLabel(cleanFull, firstSegment);
    const title = `${routeLabel} | Iveo`;
    const ogImg = ogImageAddress(origin, undefined, undefined, 'home');
    const tags = `<title>${escapeHtml(title)}</title>
    <meta name="description" content="${escapeHtml(MAIN_SEO_DESCRIPTION)}" />
    <meta name="robots" content="noindex, nofollow" />
    <meta property="og:type" content="website" />
    <meta property="og:site_name" content="Iveo" />
    <meta property="og:title" content="${escapeHtml(title)}" />
    <meta property="og:image" content="${escapeHtml(ogImg)}" />`;
    return {
      tags,
      ssrBodyHtml: '',
      cacheControl: 'no-store',
      failed,
      foundProfile: false,
      httpStatus: 200,
      xRobotsTag: 'noindex, nofollow',
    };
  }

  if (segmentKind === 'info') {
    const isReport = firstSegment === 'report';
    const pageNum = Math.max(1, Number(options?.pageNum || 1) || 1);
    const searchQuery = String(options?.searchQuery || '').trim();
    const isDiscoverSearch = firstSegment === 'discover' && searchQuery.length > 0;
    const seoInfo = getPublicSiteSeoConfig(firstSegment, {
      origin: canonicalOrigin,
      pageNum: isDiscoverSearch ? 1 : pageNum,
    });

    const canonical = seoInfo.canonical;
    const ogImg = ogImageAddress(origin, undefined, undefined, seoInfo.config.ogPageParam || firstSegment);

    let ssrBodyHtml = '';
    let discoverProfiles: Array<{ username: string; displayName: string }> | undefined;
    let paginationLinks = '';

    if (firstSegment === 'discover') {
      const discoverData = await buildDiscoverSsrData(origin, isDiscoverSearch ? 1 : pageNum);
      ssrBodyHtml = discoverData.ssrBodyHtml;
      discoverProfiles = discoverData.eligible;
      if (!isDiscoverSearch) {
        const navParts: string[] = [];
        if (discoverData.safePage > 1) {
          const prevHref =
            discoverData.safePage === 2
              ? `${canonicalOrigin}/discover`
              : `${canonicalOrigin}/discover?page=${discoverData.safePage - 1}`;
          navParts.push(`<link rel="prev" href="${escapeHtml(prevHref)}" />`);
        }
        if (discoverData.safePage < discoverData.totalPages) {
          navParts.push(
            `<link rel="next" href="${escapeHtml(`${canonicalOrigin}/discover?page=${discoverData.safePage + 1}`)}" />`
          );
        }
        paginationLinks = navParts.length > 0 ? `\n    ${navParts.join('\n    ')}` : '';
      }
    } else if (firstSegment === 'about') {
      ssrBodyHtml = buildAboutSsrHtml(origin);
    } else if (firstSegment === 'faq') {
      ssrBodyHtml = buildFaqSsrHtml(origin);
    } else if (firstSegment === 'pricing') {
      ssrBodyHtml = buildPricingSsrHtml(origin);
    } else if (firstSegment === 'privacy' || firstSegment === 'terms' || firstSegment === 'legal') {
      ssrBodyHtml = buildLegalSsrHtml(origin, firstSegment);
    }

    const robotsDirective = isReport
      ? 'noindex, nofollow'
      : isDiscoverSearch
        ? 'noindex, follow'
        : seoInfo.config.robots;

    const structuredDataTags = isReport
      ? ''
      : buildInfoPageStructuredData(
          firstSegment,
          canonical,
          seoInfo.title,
          seoInfo.description,
          canonicalOrigin,
          discoverProfiles
        );

    const tags = `<title>${escapeHtml(seoInfo.title)}</title>
    <meta name="description" content="${escapeHtml(seoInfo.description)}" />
    <meta name="robots" content="${robotsDirective}" />
    <link rel="canonical" href="${escapeHtml(canonical)}" />${paginationLinks}
    <meta property="og:type" content="website" />
    <meta property="og:locale" content="en_US" />
    <meta property="og:site_name" content="Iveo" />
    <meta property="og:title" content="${escapeHtml(seoInfo.title)}" />
    <meta property="og:description" content="${escapeHtml(seoInfo.description)}" />
    <meta property="og:url" content="${escapeHtml(canonical)}" />
    <meta property="og:image" content="${escapeHtml(ogImg)}" />
    <meta property="og:image:width" content="1200" />
    <meta property="og:image:height" content="630" />
    <meta property="og:image:type" content="image/png" />
    <meta property="og:image:alt" content="${escapeHtml(seoInfo.config.ogImageAlt)}" />
    <meta name="twitter:card" content="summary_large_image" />
    <meta name="twitter:site" content="@iveosite" />
    <meta name="twitter:title" content="${escapeHtml(seoInfo.title)}" />
    <meta name="twitter:description" content="${escapeHtml(seoInfo.description)}" />
    <meta name="twitter:image" content="${escapeHtml(ogImg)}" />${
      structuredDataTags ? `\n    ${structuredDataTags}` : ''
    }`;

    return {
      tags,
      ssrBodyHtml,
      cacheControl: isReport || isDiscoverSearch ? 'no-store' : 'public, s-maxage=300, stale-while-revalidate=3600',
      failed,
      foundProfile: false,
      httpStatus: 200,
      xRobotsTag: isReport ? 'noindex, nofollow' : isDiscoverSearch ? 'noindex, follow' : undefined,
      canonicalUrl: isReport ? undefined : canonical,
    };
  }

  // Nonexistent / deleted / suspended / invalid profile route -> proper HTTP 404 + noindex
  const notFound = buildNotFoundProfileResult(origin, cleanFull);
  return {
    tags: notFound.tags,
    ssrBodyHtml: notFound.ssrBodyHtml,
    cacheControl: 'no-store',
    failed,
    foundProfile: false,
    httpStatus: 404,
    xRobotsTag: 'noindex, nofollow',
  };
}

async function handleRequest(request: Request, isHead: boolean): Promise<Response> {
  const origin = getSiteOrigin(request);
  const url = new URL(request.url);
  const querySeg = url.searchParams.get('u');
  const rawSegment =
    querySeg !== null
      ? querySeg
      : url.pathname.startsWith('/api/page')
        ? ''
        : url.pathname;
  const pageParam = parseInt(url.searchParams.get('page') || '1', 10);
  const searchQuery = url.searchParams.get('q') || '';
  const incomingHost = request.headers.get('x-forwarded-host') || request.headers.get('host') || url.hostname;
  const platformSubdomain = getPlatformSubdomainFromHost(incomingHost);

  const resolved = await resolveSeoHeadForSegment(origin, rawSegment, {
    pageNum: Number.isFinite(pageParam) && pageParam > 0 ? pageParam : 1,
    searchQuery,
    platformSubdomain,
  });
  if (resolved.httpStatus === 301 && resolved.redirectLocation) {
    return new Response(null, {
      status: 301,
      headers: {
        Location: resolved.redirectLocation,
        'Cache-Control': 'public, max-age=300',
      },
    });
  }

  const { template, isFallback } = await getShellTemplate(origin, url.origin);
  const cacheControl = isFallback || resolved.failed ? 'no-store' : resolved.cacheControl;

  let finalHtml = injectHead(template, resolved.tags);
  if (resolved.ssrBodyHtml) {
    finalHtml = injectRootSsr(finalHtml, resolved.ssrBodyHtml);
  }

  const responseHeaders: Record<string, string> = {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': cacheControl,
  };
  if (resolved.xRobotsTag) {
    responseHeaders['X-Robots-Tag'] = resolved.xRobotsTag;
  }
  if (resolved.canonicalUrl && !resolved.xRobotsTag) {
    responseHeaders['Link'] = `<${resolved.canonicalUrl}>; rel="canonical"`;
  }

  return new Response(isHead ? null : finalHtml, {
    status: resolved.httpStatus,
    headers: responseHeaders,
  });
}

