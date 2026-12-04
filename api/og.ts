import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import satori from 'satori';
import { initWasm, Resvg } from '@resvg/resvg-wasm';
import { getSiteOrigin } from './_lib/env.ts';
import { normalizeUsername } from './_lib/usernames.ts';
import { loadPublicPage, isAllowedAvatarHost } from './_lib/publicPage.ts';
import { getServerVibe } from './_lib/vibes.ts';
import { truncate } from './_lib/html.ts';
import { SITE_SEO_PAGES, type PublicSiteSeoSlug } from '../src/lib/siteSeo.ts';

const OG_WIDTH = 1200;
const OG_HEIGHT = 630;
const OG_CACHE_CONTROL = 'public, max-age=3600, s-maxage=86400, stale-while-revalidate=604800';

let resvgInitPromise: Promise<void> | null = null;
let cachedFontBuffer: ArrayBuffer | null = null;

function resolveAssetPath(pkgSpecifier: string, fallbackRelativePath: string): string {
  try {
    const req = createRequire(import.meta.url);
    return req.resolve(pkgSpecifier);
  } catch {
    return path.resolve(process.cwd(), 'node_modules', fallbackRelativePath);
  }
}

async function ensureOgRendererReady(): Promise<ArrayBuffer> {
  if (!resvgInitPromise) {
    resvgInitPromise = (async () => {
      const wasmPath = resolveAssetPath('@resvg/resvg-wasm/index_bg.wasm', '@resvg/resvg-wasm/index_bg.wasm');
      const wasmBytes = fs.readFileSync(wasmPath);
      await initWasm(wasmBytes);
    })().catch((err) => {
      resvgInitPromise = null;
      throw err;
    });
  }
  await resvgInitPromise;

  if (!cachedFontBuffer) {
    const fontPath = resolveAssetPath('@vercel/og/dist/Geist-Regular.ttf', '@vercel/og/dist/Geist-Regular.ttf');
    const buf = fs.readFileSync(fontPath);
    cachedFontBuffer = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  }
  return cachedFontBuffer;
}

async function renderElementToPngResponse(rootElement: any): Promise<Response> {
  const fontData = await ensureOgRendererReady();
  const svg = await satori(rootElement, {
    width: OG_WIDTH,
    height: OG_HEIGHT,
    fonts: [
      { name: 'Geist', data: fontData, weight: 400, style: 'normal' },
      { name: 'Geist', data: fontData, weight: 700, style: 'normal' },
    ],
  });
  const resvg = new Resvg(svg, {
    fitTo: { mode: 'width', value: OG_WIDTH },
  });
  const pngBytes = resvg.render().asPng();
  return new Response(Buffer.from(pngBytes), {
    status: 200,
    headers: {
      'Content-Type': 'image/png',
      'Cache-Control': OG_CACHE_CONTROL,
    },
  });
}

// Strip emojis and check if string contains only Latin script, numbers, punctuation, spaces, math/currency symbols
function isRenderableLatin(text: string): boolean {
  if (!text) return true;
  // Remove emoji ranges
  const noEmoji = text.replace(/[\p{Extended_Pictographic}\uFE0F\u200D]/gu, '');
  const trimmed = noEmoji.trim();
  if (!trimmed) return false;
  return /^[\p{Script=Latin}\p{N}\p{P}\p{Zs}\p{Sc}\p{Sm}]+$/u.test(trimmed);
}

async function fetchAvatarAsDataUrl(avatarUrl: string | null, username?: string): Promise<string | null> {
  if (!avatarUrl && !username) return null;

  if (avatarUrl && avatarUrl.startsWith('data:image/') && avatarUrl.length < 1_000_000) {
    return avatarUrl;
  }

  if ((!avatarUrl || avatarUrl.startsWith('/api/avatar/')) && username) {
    try {
      const fs = await import('node:fs');
      const path = await import('node:path');
      const clean = username.replace(/^@+/, '').toLowerCase().trim();
      const avatarFile = path.resolve(process.cwd(), 'data', 'avatars', `${clean}.jpg`);
      if (fs.existsSync(avatarFile)) {
        const buf = fs.readFileSync(avatarFile);
        if (buf.byteLength > 0 && buf.byteLength < 1_000_000) {
          return `data:image/jpeg;base64,${buf.toString('base64')}`;
        }
      }
    } catch {}
  }

  if (!avatarUrl || !isAllowedAvatarHost(avatarUrl) || !/^https?:\/\//i.test(avatarUrl)) {
    return null;
  }

  try {
    const res = await fetch(avatarUrl, {
      redirect: 'manual',
      signal: AbortSignal.timeout(2500),
    });

    if (!res.ok) return null;

    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('image/png') && !contentType.includes('image/jpeg')) {
      return null;
    }

    const contentLength = res.headers.get('content-length');
    if (contentLength && parseInt(contentLength, 10) > 1000000) {
      return null;
    }

    const buffer = await res.arrayBuffer();
    if (buffer.byteLength > 1000000) {
      return null;
    }

    const base64 = Buffer.from(buffer).toString('base64');
    const mime = contentType.includes('image/png') ? 'image/png' : 'image/jpeg';
    return `data:${mime};base64,${base64}`;
  } catch {
    return null;
  }
}

const SITE_OG_COPY: Record<
  string,
  { eyebrow: string; headline: string; subtitle: string; bg: string; fg: string; muted: string; accent: string }
> = {
  home: {
    eyebrow: '2027 EDITION - LINK IN BIO',
    headline: 'Best Link in Bio for Creators & Brands.',
    subtitle: 'Unlimited links, embeds, QR cards, and privacy-first analytics - free forever.',
    bg: '#FAFAFA',
    fg: '#0A0A0A',
    muted: '#525252',
    accent: '#E5E5E5',
  },
  about: {
    eyebrow: 'ABOUT IVEO',
    headline: 'The 2027 new link in bio built for calm identity.',
    subtitle: 'Designed without clutter, tracking cookies, or paywalled essentials.',
    bg: '#FAFAFA',
    fg: '#0A0A0A',
    muted: '#525252',
    accent: '#E5E5E5',
  },
  faq: {
    eyebrow: 'FREQUENTLY ASKED QUESTIONS',
    headline: 'Everything about Iveo plans & features.',
    subtitle: 'Free forever essentials, custom handles, analytics privacy, and Pro tools.',
    bg: '#FAFAFA',
    fg: '#0A0A0A',
    muted: '#525252',
    accent: '#E5E5E5',
  },
  pricing: {
    eyebrow: 'SIMPLE PRICING',
    headline: 'Free forever for links. Pro when you grow.',
    subtitle: 'Start free with unlimited links and QR codes, or unlock custom fonts & analytics.',
    bg: '#0A0A0A',
    fg: '#FAFAFA',
    muted: '#A3A3A3',
    accent: '#262626',
  },
  discover: {
    eyebrow: 'CREATOR DIRECTORY',
    headline: 'Discover Creators & Link Pages on Iveo.',
    subtitle: 'Browse designers, musicians, writers, and independent brands worldwide.',
    bg: '#FAFAFA',
    fg: '#0A0A0A',
    muted: '#525252',
    accent: '#E5E5E5',
  },
  privacy: {
    eyebrow: 'PRIVACY POLICY',
    headline: 'Built privacy-first from day one.',
    subtitle: 'Cookie-free visitor analytics, encrypted tokens, and instant data export.',
    bg: '#FAFAFA',
    fg: '#0A0A0A',
    muted: '#525252',
    accent: '#E5E5E5',
  },
  terms: {
    eyebrow: 'TERMS OF SERVICE',
    headline: 'Clear, transparent creator terms.',
    subtitle: 'Community standards, handle policies, and platform guidelines for Iveo.',
    bg: '#FAFAFA',
    fg: '#0A0A0A',
    muted: '#525252',
    accent: '#E5E5E5',
  },
};

function renderSitePageCard(pageParam: string | null, host: string): Promise<Response> {
  const slug = String(pageParam || 'home').toLowerCase().trim();
  const card = SITE_OG_COPY[slug] || SITE_OG_COPY.home;
  const pageConfig = SITE_SEO_PAGES[slug as PublicSiteSeoSlug];
  const pathSuffix = pageConfig && pageConfig.path !== '/' ? pageConfig.path : '';
  const safeSubtitle = truncate(isRenderableLatin(card.subtitle) ? card.subtitle : SITE_OG_COPY.home.subtitle, 120);

  const rootElement: any = {
    type: 'div',
    key: null,
    props: {
      style: {
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
        width: '100%',
        height: '100%',
        backgroundColor: card.bg,
        padding: '72px',
        fontFamily: 'Geist',
      },
      children: [
        {
          type: 'div',
          props: {
            style: {
              display: 'flex',
              flexDirection: 'column',
              gap: '24px',
            },
            children: [
              {
                type: 'div',
                props: {
                  style: {
                    display: 'flex',
                    alignItems: 'center',
                    fontSize: 22,
                    fontWeight: 700,
                    letterSpacing: 2,
                    color: card.muted,
                  },
                  children: card.eyebrow,
                },
              },
              {
                type: 'div',
                props: {
                  style: {
                    fontSize: 64,
                    fontWeight: 700,
                    color: card.fg,
                    lineHeight: 1.12,
                    letterSpacing: -2,
                    maxWidth: '980px',
                  },
                  children: card.headline,
                },
              },
              {
                type: 'div',
                props: {
                  style: {
                    fontSize: 32,
                    color: card.muted,
                    lineHeight: 1.38,
                    maxWidth: '940px',
                  },
                  children: safeSubtitle,
                },
              },
            ],
          },
        },
        {
          type: 'div',
          props: {
            style: {
              display: 'flex',
              flexDirection: 'row',
              justifyContent: 'space-between',
              alignItems: 'center',
              width: '100%',
              paddingTop: '28px',
              borderTop: `2px solid ${card.accent}`,
            },
            children: [
              {
                type: 'div',
                props: {
                  style: {
                    fontSize: 28,
                    color: card.muted,
                  },
                  children: `${host}${pathSuffix}`,
                },
              },
              {
                type: 'div',
                props: {
                  style: {
                    fontSize: 48,
                    fontWeight: 700,
                    color: card.fg,
                    letterSpacing: -2,
                  },
                  children: 'iveo',
                },
              },
            ],
          },
        },
      ],
    },
  };
  return renderElementToPngResponse(rootElement);
}

export async function GET(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const rawUser = url.searchParams.get('u');
  const rawPage = url.searchParams.get('page');
  const origin = getSiteOrigin(request);
  const host = new URL(origin).host;

  const username = normalizeUsername(rawUser);
  if (!username) {
    return renderSitePageCard(rawPage, host);
  }

  try {
    const page = await loadPublicPage(username);
    if (!page) {
      return renderSitePageCard(rawPage, host);
    }

    const vibe = getServerVibe(page.vibeId);

    // Text safety checks
    let displayName = page.displayName || `@${page.username}`;
    if (!isRenderableLatin(displayName)) {
      displayName = `@${page.username}`;
    }
    displayName = truncate(displayName, 40);

    let bio = page.bio || '';
    if (!isRenderableLatin(bio)) {
      bio = '';
    }
    bio = truncate(bio, 120);

    const avatarDataUrl = await fetchAvatarAsDataUrl(page.avatarUrl, page.username);

    // Avatar element: <img> if dataUrl available, else Monogram circle
    const avatarElement = avatarDataUrl
      ? {
          type: 'img',
          props: {
            src: avatarDataUrl,
            width: 200,
            height: 200,
            style: {
              width: 200,
              height: 200,
              borderRadius: 100,
              objectFit: 'cover',
            },
          },
        }
      : {
          type: 'div',
          props: {
            style: {
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              width: 200,
              height: 200,
              borderRadius: 100,
              backgroundColor: vibe.avatarBg,
            },
            children: {
              type: 'div',
              props: {
                style: {
                  fontSize: 88,
                  fontWeight: 700,
                  color: vibe.text,
                },
                children: displayName.charAt(0).toUpperCase() || '?',
              },
            },
          },
        };

    const textChildren: unknown[] = [
      {
        type: 'div',
        props: {
          style: {
            fontSize: 68,
            fontWeight: 700,
            color: vibe.text,
            lineHeight: 1.1,
          },
          children: displayName,
        },
      },
      {
        type: 'div',
        props: {
          style: {
            fontSize: 36,
            color: vibe.muted,
          },
          children: `@${page.username}`,
        },
      },
    ];

    if (bio) {
      textChildren.push({
        type: 'div',
        props: {
          style: {
            fontSize: 32,
            color: vibe.text,
            lineHeight: 1.35,
            marginTop: 12,
          },
          children: bio,
        },
      });
    }

    const rootElement: any = {
      type: 'div',
      key: null,
      props: {
          style: {
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'space-between',
            width: '100%',
            height: '100%',
            backgroundColor: vibe.bg,
            padding: '72px',
            fontFamily: 'Geist',
          },
          children: [
            // Top Block
            {
              type: 'div',
              props: {
                style: {
                  display: 'flex',
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: '48px',
                },
                children: [
                  avatarElement,
                  {
                    type: 'div',
                    props: {
                      style: {
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '12px',
                        maxWidth: '800px',
                      },
                      children: textChildren,
                    },
                  },
                ],
              },
            },
            // Bottom Row
            {
              type: 'div',
              props: {
                style: {
                  display: 'flex',
                  flexDirection: 'row',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  width: '100%',
                },
                children: [
                  {
                    type: 'div',
                    props: {
                      style: {
                        fontSize: 30,
                        color: vibe.muted,
                      },
                      children: `${host}/@${page.username}`,
                    },
                  },
                  {
                    type: 'div',
                    props: {
                      style: {
                        fontSize: 44,
                        fontWeight: 700,
                        color: vibe.text,
                        letterSpacing: -2,
                      },
                      children: 'iveo',
                    },
                  },
                ],
              },
            },
          ],
        },
      };

    return await renderElementToPngResponse(rootElement);
  } catch {
    return await renderSitePageCard(rawPage, host);
  }
}

export default async function handler(req: any, res?: any): Promise<Response | void> {
  if (req instanceof Request || (req && typeof req.text === 'function' && !res)) {
    return GET(req);
  }

  try {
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

    const webRequest = new Request(url, {
      method: req.method || 'GET',
      headers,
    });

    const webResponse = await GET(webRequest);

    if (res && typeof res.status === 'function') {
      res.status(webResponse.status);
      webResponse.headers.forEach((val: string, key: string) => {
        res.setHeader(key, val);
      });
      const buffer = await webResponse.arrayBuffer();
      return res.send(Buffer.from(buffer));
    }

    return webResponse;
  } catch {
    if (res && typeof res.status === 'function') {
      return res.status(500).send('Error generating OG image');
    }
    return new Response('Error generating OG image', { status: 500 });
  }
}

