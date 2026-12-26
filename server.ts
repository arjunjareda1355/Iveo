import dotenv from 'dotenv';
dotenv.config({ override: true });
import express from 'express';
type ExpressReq = express.Request;
type ExpressRes = express.Response;
import path from 'node:path';
import fs from 'node:fs';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
app.set('trust proxy', true);
const port = parseInt(process.env.PORT || '3000', 10);
const distPath = path.resolve(__dirname, 'dist');
const hasBuiltDist = fs.existsSync(path.resolve(distPath, 'index.html'));
const isProd =
  process.env.NODE_ENV === 'production' ||
  Boolean(process.env.K_SERVICE) ||
  Boolean(process.env.K_REVISION) ||
  Boolean(process.env.CLOUD_RUN_JOB) ||
  hasBuiltDist;

// Built-in gzip compression for text/JSON/JS/CSS/SVG responses (>= 1KB)
app.use((req, res, next) => {
  const acceptEncoding = String(req.headers['accept-encoding'] || '');
  if (req.method === 'HEAD' || !/\bgzip\b/i.test(acceptEncoding)) {
    return next();
  }

  const origSend = res.send.bind(res);
  res.send = ((body?: any) => {
    if (
      res.headersSent ||
      res.getHeader('Content-Encoding') ||
      body === undefined ||
      body === null
    ) {
      return origSend(body);
    }

    const ct = String(res.getHeader('Content-Type') || '').toLowerCase();
    const isCompressibleType =
      !ct ||
      ct.includes('text/') ||
      ct.includes('json') ||
      ct.includes('javascript') ||
      ct.includes('xml') ||
      ct.includes('svg');

    if (!isCompressibleType) {
      return origSend(body);
    }

    const buf = Buffer.isBuffer(body)
      ? body
      : typeof body === 'string'
        ? Buffer.from(body)
        : Buffer.from(JSON.stringify(body));

    if (buf.byteLength < 1024) {
      return origSend(body);
    }

    try {
      if (!ct && typeof body === 'object' && !Buffer.isBuffer(body)) {
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
      }
      const compressed = zlib.gzipSync(buf, { level: 6 });
      res.setHeader('Content-Encoding', 'gzip');
      res.setHeader('Vary', 'Accept-Encoding');
      res.removeHeader('Content-Length');
      return origSend(compressed);
    } catch {
      return origSend(body);
    }
  }) as any;

  next();
});

// Support JSON bodies (including up to 5MB base64 background uploads) and capture exact rawBody for HMAC webhook verification
app.use(express.json({
  limit: '10mb',
  verify: (req: any, _res, buf) => {
    req.rawBody = buf.toString('utf8');
  },
}));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

// Allow WebAuthn passkey creation/get in top-level and self-origin contexts (skip /embed widgets)
app.use((req, res, next) => {
  if (!req.path.startsWith('/embed')) {
    res.setHeader(
      'Permissions-Policy',
      'publickey-credentials-create=(self), publickey-credentials-get=(self)'
    );
  }
  next();
});

/**
 * Adapts standard Web Request/Response handlers for Express
 */
function adaptWebHandler(
  handler: (request: Request) => Promise<Response>
) {
  return async (req: ExpressReq, res: ExpressRes) => {
    try {
      const rawProto = String(req.headers['x-forwarded-proto'] || req.protocol || 'http').split(',')[0].trim().toLowerCase();
      const host = req.get('host') || `localhost:${port}`;
      const isLocalHost = /^((?:[a-z0-9-]+\.)*localhost|127\.0\.0\.1)(:\d+)?$/i.test(host);
      const protocol = isLocalHost ? rawProto : 'https';
      const url = `${protocol}://${host}${req.originalUrl}`;

      const headers = new Headers();
      for (const [key, value] of Object.entries(req.headers)) {
        if (value) {
          if (Array.isArray(value)) {
            value.forEach((v) => headers.append(key, v));
          } else {
            headers.set(key, value);
          }
        }
      }

      let body: any = undefined;
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        body = (req as any).rawBody !== undefined
          ? (req as any).rawBody
          : (typeof req.body === 'object' ? JSON.stringify(req.body) : req.body);
      }

      const webRequest = new Request(url, {
        method: req.method,
        headers,
        body,
      });

      const webResponse = await handler(webRequest);

      res.status(webResponse.status);
      webResponse.headers.forEach((value, key) => {
        res.setHeader(key, value);
      });

      if (webResponse.body) {
        const buffer = await webResponse.arrayBuffer();
        res.send(Buffer.from(buffer));
      } else {
        res.end();
      }
    } catch (err: any) {
      const { redactSecrets } = await import('./api/_lib/serverConfig.ts');
      const safeMsg = redactSecrets(String(err?.message || 'Internal error'));
      console.error('API handler error:', safeMsg);
      res.status(500).json({ error: 'internal_server_error', message: safeMsg });
    }
  };
}

async function startServer() {
  const { assertProductionConfig } = await import('./api/_lib/serverConfig.ts');
  assertProductionConfig();

  // 0. Container Health Checks
  app.get('/_health', (_req, res) => res.status(200).send('ok'));
  app.get('/healthz', (_req, res) => res.status(200).send('ok'));

  // 0.5 Canonical Host + HTTPS Redirect (www/http -> https://iveo.site) + API X-Robots-Tag
  app.use((req, res, next) => {
    const rawHost = String(req.headers['x-forwarded-host'] || req.get('host') || '').split(',')[0].trim();
    const host = rawHost.toLowerCase().split(':')[0];
    const forwardedProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();

    if (host === 'www.iveo.site') {
      return res.redirect(301, `https://iveo.site${req.originalUrl || '/'}`);
    }
    if ((host === 'iveo.site' || host.endsWith('.iveo.site')) && forwardedProto === 'http') {
      return res.redirect(301, `https://${host}${req.originalUrl || '/'}`);
    }

    if (req.path.startsWith('/api/')) {
      const allowIndexApi =
        req.path === '/api/og' ||
        req.path.startsWith('/api/avatar/') ||
        req.path.startsWith('/api/cards/banner/') ||
        req.path.startsWith('/api/backgrounds/');
      if (!allowIndexApi) {
        res.setHeader('X-Robots-Tag', 'noindex, nofollow');
      }
    }
    next();
  });

  // 1. Razorpay API routes
  const razorpayModule = await import('./api/razorpay.ts');
  const clerkWebhookModule = await import('./api/clerk-webhook.ts');
  const checkUsernameModule = await import('./api/check-username.ts');

  app.post('/api/razorpay/create-order', adaptWebHandler(razorpayModule.handleCreateOrder));
  app.post('/api/razorpay/verify-payment', adaptWebHandler(razorpayModule.handleVerifyPayment));
  app.post('/api/razorpay/webhook', adaptWebHandler(razorpayModule.handleWebhook));
  app.post('/api/clerk-webhook', adaptWebHandler(clerkWebhookModule.POST));
  app.get('/api/check-username', adaptWebHandler(checkUsernameModule.GET));
  app.post('/api/check-username', adaptWebHandler(checkUsernameModule.POST));

  // 2. OpenGraph dynamic image (1200x630 PNG from api/og.ts with SVG fallback)
  app.get('/api/og', async (req, res) => {
    try {
      const ogModule = await import('./api/og.ts');
      const rawProto = String(req.headers['x-forwarded-proto'] || req.protocol || 'http').split(',')[0].trim().toLowerCase();
      const host = req.get('host') || `localhost:${port}`;
      const isLocalHost = /^((?:[a-z0-9-]+\.)*localhost|127\.0\.0\.1)(:\d+)?$/i.test(host);
      const protocol = isLocalHost ? rawProto : 'https';
      const webReq = new Request(`${protocol}://${host}${req.originalUrl}`, { method: 'GET' });
      const webRes = await ogModule.GET(webReq);
      res.status(webRes.status);
      webRes.headers.forEach((value, key) => {
        res.setHeader(key, value);
      });
      if (webRes.body) {
        const buffer = await webRes.arrayBuffer();
        return res.send(Buffer.from(buffer));
      }
    } catch {
      // Fallback to inline SVG below if PNG generator fails
    }

    const escapeXml = (str: string) =>
      String(str || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&apos;');

    const loadAvatarDataUri = async (avatarUrl: string | null, username: string): Promise<string | null> => {
      if (!avatarUrl) return null;
      if (avatarUrl.startsWith('data:image/') && avatarUrl.length < 1_500_000) {
        return avatarUrl;
      }
      if (avatarUrl.startsWith('/api/avatar/')) {
        try {
          const avatarFile = path.resolve(process.cwd(), 'data', 'avatars', `${username}.jpg`);
          if (fs.existsSync(avatarFile)) {
            const buf = fs.readFileSync(avatarFile);
            if (buf.byteLength < 1_200_000) {
              return `data:image/jpeg;base64,${buf.toString('base64')}`;
            }
          }
        } catch {}
      }
      if (/^https?:\/\//i.test(avatarUrl)) {
        try {
          const parsed = new URL(avatarUrl);
          const hn = parsed.hostname.toLowerCase();
          if (hn === 'localhost' || hn.startsWith('127.') || hn.startsWith('10.') || hn.startsWith('192.168.') || hn.startsWith('169.254.')) {
            return null;
          }
          const imgRes = await fetch(parsed.toString(), { signal: AbortSignal.timeout(2500) });
          if (!imgRes.ok) return null;
          const ct = (imgRes.headers.get('content-type') || '').toLowerCase();
          if (!ct.startsWith('image/')) return null;
          const buf = Buffer.from(await imgRes.arrayBuffer());
          if (buf.byteLength > 1_200_000) return null;
          const mime = ct.split(';')[0] || 'image/jpeg';
          return `data:${mime};base64,${buf.toString('base64')}`;
        } catch {
          return null;
        }
      }
      return null;
    };

    try {
      const { normalizeUsername } = await import('./api/_lib/usernames.ts');
      const { loadPublicPage } = await import('./api/_lib/publicPage.ts');
      const { getServerVibe } = await import('./api/_lib/vibes.ts');

      const rawUser = typeof req.query.u === 'string' ? req.query.u : '';
      const username = normalizeUsername(rawUser);
      const page = username ? await loadPublicPage(username) : null;

      res.setHeader('Content-Type', 'image/svg+xml; charset=utf-8');
      res.setHeader('Cache-Control', 'public, max-age=600, s-maxage=3600');

      if (!page) {
        return res.status(200).send(
          `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630"><rect width="1200" height="630" fill="#FAFAFA"/><text x="96" y="290" font-family="Inter,system-ui,sans-serif" font-size="112" font-weight="700" letter-spacing="-4" fill="#0A0A0A">iveo</text><text x="96" y="365" font-family="Inter,system-ui,sans-serif" font-size="38" fill="#666666">One link for everything you create.</text></svg>`
        );
      }

      const vibe = getServerVibe(page.vibeId);
      const safeName = escapeXml((page.displayName || `@${page.username}`).slice(0, 36));
      const safeHandle = escapeXml(`@${page.username}`);
      const safeBio = escapeXml((page.bio || `Links & projects by @${page.username}`).slice(0, 88));
      const initials = escapeXml((page.displayName || page.username).slice(0, 2).toUpperCase());
      const avatarDataUri = await loadAvatarDataUri(page.avatarUrl, page.username);

      const avatarMarkup = avatarDataUri
        ? `<defs><clipPath id="ogAvatarClip"><circle cx="176" cy="216" r="88"/></clipPath></defs><circle cx="176" cy="216" r="90" fill="${escapeXml(vibe.avatarBg)}"/><image href="${escapeXml(avatarDataUri)}" x="88" y="128" width="176" height="176" clip-path="url(#ogAvatarClip)" preserveAspectRatio="xMidYMid slice"/>`
        : `<circle cx="176" cy="216" r="88" fill="${escapeXml(vibe.avatarBg)}"/><text x="176" y="236" text-anchor="middle" font-family="Inter,system-ui,sans-serif" font-size="60" font-weight="700" fill="${escapeXml(vibe.text)}">${initials}</text>`;

      return res.status(200).send(
        `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
          <rect width="1200" height="630" fill="${escapeXml(vibe.bg)}"/>
          ${avatarMarkup}
          <text x="304" y="198" font-family="Inter,system-ui,sans-serif" font-size="60" font-weight="700" fill="${escapeXml(vibe.text)}">${safeName}</text>
          <text x="304" y="252" font-family="ui-monospace,monospace" font-size="30" fill="${escapeXml(vibe.muted)}">${safeHandle}</text>
          <text x="96" y="395" font-family="Inter,system-ui,sans-serif" font-size="30" fill="${escapeXml(vibe.muted)}">${safeBio}</text>
          <line x1="96" y1="496" x2="1104" y2="496" stroke="${escapeXml(vibe.muted)}" stroke-opacity="0.22" stroke-width="2"/>
          <text x="96" y="556" font-family="ui-monospace,monospace" font-size="26" fill="${escapeXml(vibe.muted)}">iveo.site/@${escapeXml(page.username)}</text>
          <text x="1104" y="556" text-anchor="end" font-family="Inter,system-ui,sans-serif" font-size="36" font-weight="700" letter-spacing="-1.5" fill="${escapeXml(vibe.text)}">iveo</text>
        </svg>`
      );
    } catch {
      res.setHeader('Content-Type', 'image/svg+xml; charset=utf-8');
      return res.status(200).send(
        `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630"><rect width="1200" height="630" fill="#FAFAFA"/><text x="100" y="300" font-family="sans-serif" font-size="72" font-weight="bold" fill="#0A0A0A">iveo</text><text x="100" y="380" font-family="sans-serif" font-size="36" fill="#666666">One link for everything you create.</text></svg>`
      );
    }
  });

  // 3. SSR Page metadata
  app.get('/api/page', async (req, res) => {
    try {
      const pageModule = await import('./api/page.ts');
      const handler = adaptWebHandler(pageModule.GET);
      return handler(req, res);
    } catch (err: any) {
      res.status(500).json({ error: 'page_error', message: err?.message });
    }
  });

  // 4. Azure SQL & Backend Persistence Routes
  const dbHandlers = await import('./api/_lib/db-handlers.ts');
  const appearanceHandlers = await import('./api/_lib/appearance-handlers.ts');
  const cardBannerHandlers = await import('./api/_lib/cardBannerUpload.ts');
  const dataHandlerModule = await import('./api/data.ts');
  app.all('/api/data', (req, res) => dataHandlerModule.default(req, res));
  app.get('/api/db/readiness', dbHandlers.handleDbReadiness);
  app.get('/api/public-page', dbHandlers.handleGetPublicPage);
  app.post('/api/claim-username', dbHandlers.handleClaimUsername);
  app.get('/api/me', dbHandlers.handleGetMe);
  app.post('/api/migrate-legacy', dbHandlers.handleMigrateLegacy);
  app.post('/api/profile', dbHandlers.handleSaveProfile);
  app.get('/api/appearance', appearanceHandlers.handleGetAppearance);
  app.patch('/api/appearance', appearanceHandlers.handlePatchAppearance);
  app.all('/api/appearance/surprise', appearanceHandlers.handleSurpriseAppearance);
  app.all('/api/appearance/suggestions', appearanceHandlers.handleAppearanceSuggestions);
  app.post('/api/appearance/regenerate', appearanceHandlers.handleRegenerateAppearance);
  app.post('/api/appearance/undo', appearanceHandlers.handleUndoAppearance);
  app.post('/api/appearance/redo', appearanceHandlers.handleRedoAppearance);
  app.get('/api/appearance/themes', appearanceHandlers.handleListThemes);
  app.post('/api/appearance/themes', appearanceHandlers.handleCreateTheme);
  app.post('/api/appearance/themes/:id/apply', appearanceHandlers.handleApplyTheme);
  app.patch('/api/appearance/themes/:id', appearanceHandlers.handleRenameTheme);
  app.delete('/api/appearance/themes/:id', appearanceHandlers.handleDeleteTheme);
  app.post('/api/appearance/background-image', appearanceHandlers.handleUploadAppearanceBgImage);
  app.post('/api/cards/banner', cardBannerHandlers.handleUploadCardBanner);
  app.delete('/api/cards/banner', cardBannerHandlers.handleDeleteCardBanner);
  app.get('/api/cards/banner/:username/:file', cardBannerHandlers.handleServeCardBanner);
  app.post('/api/avatar', dbHandlers.handleUploadAvatar);
  app.get('/api/avatar/:username', dbHandlers.handleServeAvatar);
  app.post('/api/background/upload', dbHandlers.handleUploadBackground);
  app.get('/api/backgrounds/:username/:file', dbHandlers.handleServeBackground);
  app.get('/api/blocks', dbHandlers.handleGetBlocks);
  app.post('/api/blocks', dbHandlers.handleSaveBlocks);
  app.post('/api/contacts', dbHandlers.handleSaveContact);
  app.get('/api/contacts', dbHandlers.handleGetContacts);
  app.delete('/api/contacts', dbHandlers.handleDeleteContacts);
  app.post('/api/analytics/event', dbHandlers.handleRecordAnalyticsEvent);
  app.get('/api/analytics', dbHandlers.handleGetAnalytics);
  app.get('/api/integrations/buymeacoffee', dbHandlers.handleBuyMeACoffee);
  app.get('/api/integrations/youtube', dbHandlers.handleYouTubeShowcase);
  app.get('/api/integrations/embed', dbHandlers.handleSocialEmbedLookup);
  app.get('/api/integrations/epidemic/search', dbHandlers.handleEpidemicSearch);
  app.get('/api/integrations/epidemic/stream', dbHandlers.handleEpidemicStream);
  app.get('/api/integrations/pinterest/me', dbHandlers.handlePinterestTokenProfile);
  app.get('/api/oauth/status', dbHandlers.handleOAuthStatus);
  app.get('/api/oauth/poll', dbHandlers.handlePollOAuthResult);
  app.get('/api/oauth/result', dbHandlers.handleConsumeOAuthResult);
  app.get('/api/oauth/youtube/url', dbHandlers.handleYouTubeOAuthUrl);
  app.get(['/api/oauth/youtube/callback', '/api/oauth/youtube/callback/'], dbHandlers.handleYouTubeOAuthCallback);
  app.get('/api/oauth/:provider/url', dbHandlers.handleSocialOAuthUrl);
  app.get(['/api/oauth/:provider/callback', '/api/oauth/:provider/callback/'], dbHandlers.handleSocialOAuthCallback);
  app.get(['/callback', '/callback/'], (req, res) => {
    // Spotify and root OAuth callbacks infer provider from signed state payload (defaulting to spotify)
    req.params.provider = req.params.provider || '';
    return dbHandlers.handleSocialOAuthCallback(req, res);
  });
  app.get('/api/bluesky/profile', dbHandlers.handleBlueskyProfile);
  app.get('/api/bluesky/feed', dbHandlers.handleBlueskyFeed);
  app.get('/api/bluesky/post', dbHandlers.handleBlueskyPost);
  app.get('/api/subscription', dbHandlers.handleGetSubscription);
  app.post('/api/subscription/cancel', dbHandlers.handleCancelSubscription);
  app.post('/api/subscription/reactivate', dbHandlers.handleReactivateSubscription);
  app.post('/api/subscription/switch-cycle', dbHandlers.handleSwitchSubscriptionCycle);
  app.get('/api/subscription/history', dbHandlers.handleGetSubscriptionHistory);
  app.get('/api/subscription/invoice', dbHandlers.handleGetSubscriptionInvoice);
  app.get('/api/admin/billing/inspect', dbHandlers.handleAdminBillingInspect);
  app.post('/api/admin/billing/reconcile', dbHandlers.handleAdminBillingReconcile);
  app.get('/api/discover', dbHandlers.handleDiscoverProfiles);
  app.get('/api/seo/me/overview', dbHandlers.handleSeoMeOverview);
  app.get('/api/seo/me/validate', dbHandlers.handleSeoMeValidate);
  app.post('/api/seo/me/inspect', dbHandlers.handleSeoMeInspect);
  app.post('/api/seo/me/submit', dbHandlers.handleSeoMeSubmit);
  app.get('/api/seo/admin/overview', dbHandlers.handleSeoAdminOverview);
  app.post('/api/seo/admin/regenerate-sitemap', dbHandlers.handleSeoAdminRegenerate);
  app.get('/api/seo/admin/validate', dbHandlers.handleSeoAdminValidate);
  app.post('/api/seo/admin/inspect', dbHandlers.handleSeoAdminInspect);
  app.post('/api/seo/admin/submit', dbHandlers.handleSeoAdminSubmit);
  app.post('/api/seo/admin/moderate-background', dbHandlers.handleSeoAdminModerateBackground);
  app.get('/api/seo/admin/bing-stats', dbHandlers.handleSeoAdminBingStats);
  app.get('/api/seo/admin/gsc-config', dbHandlers.handleSeoAdminGetGscConfig);
  app.post('/api/seo/admin/gsc-config', dbHandlers.handleSeoAdminSaveGscConfig);
  app.delete('/api/seo/admin/gsc-config', dbHandlers.handleSeoAdminDeleteGscConfig);
  app.post('/api/seo/admin/gsc-test', dbHandlers.handleSeoAdminTestGsc);
  app.post('/api/unlock-link', dbHandlers.handleUnlockLink);
  app.post('/api/link-password', dbHandlers.handleSetLinkPassword);
  app.get('/api/link-password/status', dbHandlers.handleGetProtectedLinkIds);
  app.post('/api/account/delete', dbHandlers.handleDeleteAccount);

  // 4.05 MCP Server, OAuth 2.1, Revisions, Snapshots, API Tokens, Webhooks & Developer API v1
  const platformHandlers = await import('./api/_lib/platform-handlers.ts');
  app.options(
    [
      '/.well-known/oauth-authorization-server',
      '/.well-known/oauth-authorization-server/*',
      '/.well-known/oauth-protected-resource',
      '/.well-known/oauth-protected-resource/*',
      '/.well-known/openid-configuration',
      '/oauth/*',
      '/mcp',
      '/mcp/',
      '/api/mcp',
      '/api/mcp/',
    ],
    platformHandlers.handleMcpCorsPreflight
  );
  app.get(
    [
      '/.well-known/oauth-authorization-server',
      '/.well-known/oauth-authorization-server/mcp',
      '/.well-known/oauth-authorization-server/api/mcp',
      '/.well-known/openid-configuration',
      '/.well-known/openid-configuration/mcp',
    ],
    platformHandlers.handleOAuthAuthorizationServerMeta
  );
  app.get(
    [
      '/.well-known/oauth-protected-resource',
      '/.well-known/oauth-protected-resource/mcp',
      '/.well-known/oauth-protected-resource/api/mcp',
    ],
    platformHandlers.handleOAuthProtectedResourceMeta
  );
  app.post('/oauth/register', platformHandlers.handleOAuthRegister);
  app.get('/oauth/client-info', platformHandlers.handleOAuthClientInfo);
  app.post('/oauth/authorize', platformHandlers.handleOAuthAuthorize);
  app.post('/oauth/token', platformHandlers.handleOAuthToken);
  app.post('/oauth/revoke', platformHandlers.handleOAuthRevoke);
  app.all(['/mcp', '/mcp/'], platformHandlers.handleMcpEndpoint);
  app.all(['/api/mcp', '/api/mcp/'], platformHandlers.handleMcpEndpoint);

  app.get('/api/mcp/overview', platformHandlers.handleMcpOverview);
  app.get('/api/mcp/clients', platformHandlers.handleMcpClientsList);
  app.patch('/api/mcp/clients/:id', platformHandlers.handleMcpClientUpdate);
  app.post('/api/mcp/clients/:id/revoke', platformHandlers.handleMcpClientRevoke);
  app.get('/api/mcp/pending', platformHandlers.handleMcpPendingList);
  app.post('/api/mcp/pending/:id/decide', platformHandlers.handleMcpPendingDecide);
  app.get('/api/mcp/activity', platformHandlers.handleMcpActivityList);
  app.get('/api/mcp/revisions', platformHandlers.handleMcpRevisionsList);
  app.post('/api/mcp/revisions/:id/restore', platformHandlers.handleMcpRevisionRestore);
  app.get('/api/mcp/snapshots', platformHandlers.handleMcpSnapshotsList);
  app.post('/api/mcp/snapshots', platformHandlers.handleMcpSnapshotCreate);
  app.post('/api/mcp/snapshots/:id/restore', platformHandlers.handleMcpSnapshotRestore);
  app.delete('/api/mcp/snapshots/:id', platformHandlers.handleMcpSnapshotDelete);

  app.options(
    ['/v1', '/v1/*', '/api/v1/*', '/openapi.json', '/api/developer/openapi.json'],
    platformHandlers.handleApiCorsPreflight
  );
  app.get(['/openapi.json', '/api/developer/openapi.json'], platformHandlers.handleOpenApiSpec);
  app.get('/api/developer/tokens', platformHandlers.handleDeveloperTokensList);
  app.post('/api/developer/tokens', platformHandlers.handleDeveloperTokenCreate);
  app.delete('/api/developer/tokens/:id', platformHandlers.handleDeveloperTokenRevoke);
  app.get('/api/developer/webhooks', platformHandlers.handleDeveloperWebhooksList);
  app.post('/api/developer/webhooks', platformHandlers.handleDeveloperWebhookCreate);
  app.patch('/api/developer/webhooks/:id', platformHandlers.handleDeveloperWebhookUpdate);
  app.delete('/api/developer/webhooks/:id', platformHandlers.handleDeveloperWebhookDelete);
  app.post('/api/developer/webhooks/:id/test', platformHandlers.handleDeveloperWebhookTest);
  app.get('/api/developer/webhooks/:id/deliveries', platformHandlers.handleDeveloperWebhookDeliveries);
  app.get('/api/developer/notifications', platformHandlers.handleDeveloperNotificationsGet);
  app.patch('/api/developer/notifications', platformHandlers.handleDeveloperNotificationsUpdate);

  app.all('/v1', (req, _res, next) => {
    req.params = { ...(req.params || {}), subpath: '' };
    next();
  }, platformHandlers.handlePublicApiV1);
  app.all('/v1/*', (req, _res, next) => {
    const wildcard = (req.params as Record<string, string | undefined>)?.[0] || '';
    req.params = { ...(req.params || {}), subpath: wildcard };
    next();
  }, platformHandlers.handlePublicApiV1);
  app.all('/api/v1/*', platformHandlers.handlePublicApiV1);

  // Allow MCP protocol requests directly at root "/" when hitting mcp.iveo.site or mcp.localhost
  app.use((req, res, next) => {
    const rawHost = String(req.headers['x-forwarded-host'] || req.get('host') || '');
    const host = rawHost.toLowerCase().split(',')[0].split(':')[0];
    if ((host === 'mcp.iveo.site' || host === 'mcp.localhost') && req.path === '/') {
      const accept = String(req.headers.accept || '').toLowerCase();
      if (
        req.method !== 'GET' ||
        (accept.includes('text/event-stream') && !accept.includes('text/html')) ||
        (accept.includes('application/json') && !accept.includes('text/html'))
      ) {
        return platformHandlers.handleMcpEndpoint(req, res);
      }
    }
    next();
  });

  // 4.1 Safe CORS image proxy for HD Canvas business card export (external avatars)
  app.get('/api/proxy-image', async (req, res) => {
    const rawUrl = typeof req.query.url === 'string' ? req.query.url.trim() : '';
    if (!rawUrl) {
      return res.status(400).json({ error: 'missing_url' });
    }
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      return res.status(400).json({ error: 'invalid_url' });
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return res.status(400).json({ error: 'invalid_protocol' });
    }
    const hostname = parsed.hostname.toLowerCase();
    // SSRF protections: block localhost, link-local, metadata, and private IPv4/IPv6 ranges
    if (
      hostname === 'localhost' ||
      hostname === '127.0.0.1' ||
      hostname === '0.0.0.0' ||
      hostname === '::1' ||
      hostname.endsWith('.localhost') ||
      hostname.endsWith('.local') ||
      hostname.endsWith('.internal') ||
      /^10\./.test(hostname) ||
      /^127\./.test(hostname) ||
      /^169\.254\./.test(hostname) ||
      /^192\.168\./.test(hostname) ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(hostname) ||
      /^fc00:|^fe80:/i.test(hostname)
    ) {
      return res.status(403).json({ error: 'forbidden_host' });
    }

    try {
      const upstream = await fetch(parsed.toString(), {
        signal: AbortSignal.timeout(4500),
        headers: {
          Accept: 'image/png,image/jpeg,image/webp,image/gif,image/svg+xml,image/*;q=0.8',
        },
      });
      if (!upstream.ok) {
        return res.status(502).json({ error: 'upstream_failed', status: upstream.status });
      }
      const contentType = (upstream.headers.get('content-type') || '').toLowerCase();
      if (!contentType.startsWith('image/')) {
        return res.status(415).json({ error: 'not_an_image' });
      }
      const contentLength = Number(upstream.headers.get('content-length') || '0');
      if (contentLength > 2 * 1024 * 1024) {
        return res.status(413).json({ error: 'image_too_large' });
      }
      const buf = Buffer.from(await upstream.arrayBuffer());
      if (buf.byteLength > 2 * 1024 * 1024) {
        return res.status(413).json({ error: 'image_too_large' });
      }
      res.setHeader('Content-Type', contentType);
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Cache-Control', 'public, max-age=3600');
      return res.status(200).send(buf);
    } catch {
      return res.status(504).json({ error: 'proxy_timeout' });
    }
  });

  // 4.5 Canonical host redirect (www -> apex) + Subdomain to Path Redirect + Handle Canonicalization
  const { RESERVED, USERNAME_PATTERN } = await import('./api/_lib/usernames.ts');
  app.use((req, res, next) => {
    const host = (req.get('host') || '').toLowerCase().split(':')[0];
    if (host === 'www.iveo.site') {
      return res.redirect(301, `https://iveo.site${req.originalUrl || '/'}`);
    }
    if (host.endsWith('.iveo.site') && host !== 'iveo.site') {
      const candidate = host.slice(0, -'.iveo.site'.length);
      if (!RESERVED.has(candidate) && USERNAME_PATTERN.test(candidate)) {
        const queryString = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
        const pathSuffix = req.path === '/' ? '' : req.path;
        return res.redirect(301, `https://iveo.site/@${candidate}${pathSuffix}${queryString}`);
      }
    }
    if (
      (req.method === 'GET' || req.method === 'HEAD') &&
      req.path &&
      req.path.length > 1 &&
      req.path.endsWith('/') &&
      !req.path.startsWith('/api/') &&
      !req.path.startsWith('/callback') &&
      !req.path.startsWith('/@vite') &&
      !req.path.startsWith('/@react-refresh') &&
      !req.path.startsWith('/@fs') &&
      !req.path.startsWith('/@id') &&
      !req.path.includes('.')
    ) {
      const trimmedPath = req.path.replace(/\/+$/, '') || '/';
      const finalPath = trimmedPath.startsWith('/@')
        ? `/@${trimmedPath.slice(2).toLowerCase()}`
        : trimmedPath;
      const queryString = req.originalUrl.includes('?')
        ? req.originalUrl.slice(req.originalUrl.indexOf('?'))
        : '';
      return res.redirect(301, `${finalPath}${queryString}`);
    }
    if ((req.method === 'GET' || req.method === 'HEAD') && req.path && req.path.startsWith('/@')) {
      const p = req.path;
      if (
        !p.startsWith('/@vite') &&
        !p.startsWith('/@react-refresh') &&
        !p.startsWith('/@fs') &&
        !p.startsWith('/@id') &&
        !p.includes('.')
      ) {
        const withoutSlash = p.endsWith('/') && p.length > 2 ? p.slice(0, -1) : p;
        const inner = withoutSlash.slice(2);
        if (!inner.includes('/') && inner.length >= 2) {
          const canonicalPath = `/@${inner.toLowerCase()}`;
          if (p !== canonicalPath) {
            const queryString = req.originalUrl.includes('?')
              ? req.originalUrl.slice(req.originalUrl.indexOf('?'))
              : '';
            return res.redirect(301, `${canonicalPath}${queryString}`);
          }
        }
      }
    }
    next();
  });

  // 4.6 SEO: robots.txt, categorized sitemaps, llms.txt, and IndexNow verification file
  const { getCanonicalSiteOrigin } = await import('./api/_lib/env.ts');
  const { getOrCreateIndexNowKey } = await import('./api/_lib/seoIntegrationsStore.ts');
  const {
    buildLlmsTxt,
    buildRobotsTxt,
    generatePagesSitemapXml,
    generateProfilesSitemapXml,
    generateSitemapPageXml,
    generateSitemapXml,
  } = await import('./api/_lib/seoService.ts');

  const resolveRequestOrigin = (req: ExpressReq) => {
    const host = String(req.get('x-forwarded-host') || req.get('host') || 'iveo.site').split(',')[0].trim();
    const rawProto = String(req.headers['x-forwarded-proto'] || req.protocol || 'https').split(',')[0].trim().toLowerCase();
    const isLocalHost = /^((?:[a-z0-9-]+\.)*localhost|127\.0\.0\.1)(:\d+)?$/i.test(host);
    if (isLocalHost) {
      return `${rawProto === 'https' ? 'https' : 'http'}://${host}`;
    }
    if (/^(www\.)?iveo\.site$/i.test(host) || host.endsWith('.iveo.site')) {
      return getCanonicalSiteOrigin();
    }
    return `https://${host}`;
  };

  app.get('/robots.txt', (req, res) => {
    const origin = resolveRequestOrigin(req);
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=300, s-maxage=3600');
    res.status(200).send(buildRobotsTxt(origin));
  });

  app.get('/llms.txt', async (req, res) => {
    try {
      const origin = resolveRequestOrigin(req);
      const txt = await buildLlmsTxt(origin);
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Cache-Control', 'public, max-age=300, s-maxage=1800');
      res.status(200).send(txt);
    } catch {
      res.status(500).send('# Iveo\n');
    }
  });

  app.get('/sitemap.xml', async (req, res) => {
    try {
      const origin = resolveRequestOrigin(req);
      const { xml } = await generateSitemapXml(origin);
      res.setHeader('Content-Type', 'application/xml; charset=utf-8');
      res.setHeader('Cache-Control', 'public, max-age=300, s-maxage=600');
      res.status(200).send(xml);
    } catch {
      res.status(500).send('Sitemap generation error');
    }
  });

  app.get('/sitemap-pages.xml', async (req, res) => {
    try {
      const origin = resolveRequestOrigin(req);
      const { xml } = await generatePagesSitemapXml(origin);
      res.setHeader('Content-Type', 'application/xml; charset=utf-8');
      res.setHeader('Cache-Control', 'public, max-age=300, s-maxage=600');
      return res.status(200).send(xml);
    } catch {
      return res.status(500).send('Pages sitemap error');
    }
  });

  app.get('/sitemap-profiles.xml', async (req, res) => {
    try {
      const origin = resolveRequestOrigin(req);
      const { xml } = await generateProfilesSitemapXml(origin, 1);
      res.setHeader('Content-Type', 'application/xml; charset=utf-8');
      res.setHeader('Cache-Control', 'public, max-age=300, s-maxage=600');
      return res.status(200).send(xml);
    } catch {
      return res.status(500).send('Profiles sitemap error');
    }
  });

  app.get('/sitemap-profiles-:page.xml', async (req, res) => {
    const pageNum = parseInt(req.params.page, 10);
    if (!Number.isFinite(pageNum) || pageNum < 1) {
      return res.status(404).send('Not found');
    }
    try {
      const origin = resolveRequestOrigin(req);
      const { xml, found } = await generateProfilesSitemapXml(origin, pageNum);
      if (!found) {
        return res.status(404).send('Profiles sitemap page not found');
      }
      res.setHeader('Content-Type', 'application/xml; charset=utf-8');
      res.setHeader('Cache-Control', 'public, max-age=300, s-maxage=600');
      return res.status(200).send(xml);
    } catch {
      return res.status(500).send('Profiles sitemap error');
    }
  });

  app.get('/sitemap-:page.xml', async (req, res) => {
    const pageNum = parseInt(req.params.page, 10);
    if (!Number.isFinite(pageNum) || pageNum < 1) {
      return res.status(404).send('Not found');
    }
    try {
      const origin = resolveRequestOrigin(req);
      const { xml, found } = await generateSitemapPageXml(origin, pageNum);
      if (!found) {
        return res.status(404).send('Sitemap page not found');
      }
      res.setHeader('Content-Type', 'application/xml; charset=utf-8');
      res.setHeader('Cache-Control', 'public, max-age=300, s-maxage=600');
      return res.status(200).send(xml);
    } catch {
      return res.status(500).send('Sitemap page error');
    }
  });

  app.get('/:verificationKey.txt', async (req, res, next) => {
    try {
      const configuredKey = await getOrCreateIndexNowKey().catch(() => null);
      if (configuredKey && req.params.verificationKey === configuredKey) {
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        res.setHeader('Cache-Control', 'public, max-age=3600');
        return res.status(200).send(configuredKey);
      }
    } catch {}
    return next();
  });

  const { resolveSeoHeadForSegment } = await import('./api/page.ts');
  const { injectHead, injectRootSsr } = await import('./api/_lib/html.ts');
  const { getPlatformSubdomainFromHost } = await import('./api/_lib/site.ts');

  const applySsrSeoTags = async (
    req: ExpressReq,
    html: string
  ): Promise<{
    html: string;
    status: number;
    redirectLocation?: string;
    xRobotsTag?: string;
    canonicalUrl?: string;
  }> => {
    const cleanPath = (req.path || '/').replace(/^\/+|\/+$/g, '');

    // Ignore static asset requests containing file extensions (e.g. .svg, .js, .css, .png)
    if (cleanPath && cleanPath.includes('.')) {
      return { html, status: 200 };
    }

    const origin = resolveRequestOrigin(req);
    const pageNum = Math.max(1, parseInt(String(req.query?.page || '1'), 10) || 1);
    const searchQuery = typeof req.query?.q === 'string' ? req.query.q : '';
    const rawHost = String(req.headers['x-forwarded-host'] || req.get('host') || '');
    const platformSubdomain = getPlatformSubdomainFromHost(rawHost);
    const resolved = await resolveSeoHeadForSegment(origin, cleanPath, {
      pageNum,
      searchQuery,
      platformSubdomain,
    });

    if (resolved.httpStatus === 301 && resolved.redirectLocation) {
      return { html, status: 301, redirectLocation: resolved.redirectLocation };
    }

    let resultHtml = html;
    if (resolved.tags) {
      resultHtml = injectHead(resultHtml, resolved.tags);
    }
    if (resolved.ssrBodyHtml) {
      resultHtml = injectRootSsr(resultHtml, resolved.ssrBodyHtml);
    }

    return {
      html: resultHtml,
      status: resolved.httpStatus,
      xRobotsTag: resolved.xRobotsTag,
      canonicalUrl: resolved.canonicalUrl,
    };
  };

  app.use('/embed', (_req, res, next) => {
    res.setHeader('Content-Security-Policy', 'frame-ancestors *;');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    next();
  });

  const STATIC_ASSET_EXT_RE =
    /\.(?:js|mjs|cjs|css|map|png|jpe?g|webp|gif|svg|ico|woff2?|ttf|eot|otf|json|xml|txt|webmanifest|pdf|mp3|mp4|wav)$/i;
  const isMissingStaticAssetPath = (reqPath: string): boolean => {
    if (!reqPath) return false;
    if (reqPath.startsWith('/assets/')) return true;
    if (!reqPath.startsWith('/@') && STATIC_ASSET_EXT_RE.test(reqPath)) return true;
    return false;
  };

  // 5. Vite Dev Server / Static SPA Fallback
  if (!isProd || !hasBuiltDist) {
    const { createServer } = await import('vite');
    const vite = await createServer({
      server: { middlewareMode: true },
      appType: 'custom',
    });
    app.use(vite.middlewares);

    app.use('*', async (req, res, next) => {
      const url = req.originalUrl;
      if (url.startsWith('/api/')) return next();
      if (isMissingStaticAssetPath(req.path)) {
        return res.status(404).type('text/plain').send('Asset not found');
      }
      try {
        let template = fs.readFileSync(path.resolve(__dirname, 'index.html'), 'utf-8');
        template = await vite.transformIndexHtml(url, template);
        const ssr = await applySsrSeoTags(req, template);
        if (ssr.status === 301 && ssr.redirectLocation) {
          return res.redirect(301, ssr.redirectLocation);
        }
        const headers: Record<string, string> = {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-cache, no-store, must-revalidate',
        };
        if (ssr.xRobotsTag) {
          headers['X-Robots-Tag'] = ssr.xRobotsTag;
        }
        if (ssr.canonicalUrl && !ssr.xRobotsTag) {
          headers['Link'] = `<${ssr.canonicalUrl}>; rel="canonical"`;
        }
        return res.status(ssr.status).set(headers).end(ssr.html);
      } catch (e: any) {
        vite.ssrFixStacktrace(e);
        next(e);
      }
    });
  } else {
    const prodIndexPath = path.resolve(distPath, 'index.html');
    let cachedProdHtml = '';
    let cachedProdMtimeMs = -1;
    const getProdIndexHtml = (): string => {
      if (!fs.existsSync(prodIndexPath)) return '';
      const stat = fs.statSync(prodIndexPath);
      if (!cachedProdHtml || stat.mtimeMs !== cachedProdMtimeMs) {
        cachedProdHtml = fs.readFileSync(prodIndexPath, 'utf-8');
        cachedProdMtimeMs = stat.mtimeMs;
      }
      return cachedProdHtml;
    };

    // Cache hashed JS/CSS/SVG bundle files with gzip compression + 7-day immutable cache
    const assetsDir = path.resolve(distPath, 'assets');
    const gzipAssetCache = new Map<string, { gz: Buffer; contentType: string; etag: string }>();
    const ASSET_MIME: Record<string, string> = {
      '.js': 'application/javascript; charset=UTF-8',
      '.mjs': 'application/javascript; charset=UTF-8',
      '.css': 'text/css; charset=UTF-8',
      '.svg': 'image/svg+xml; charset=utf-8',
      '.json': 'application/json; charset=utf-8',
    };

    app.use('/assets', (req, res, next) => {
      if (req.method !== 'GET') return next();
      const acceptEncoding = String(req.headers['accept-encoding'] || '');
      if (!/\bgzip\b/i.test(acceptEncoding)) return next();

      const relPath = req.path.replace(/^\/+/, '');
      if (!relPath || relPath.includes('..') || relPath.includes('\0')) return next();
      const ext = path.extname(relPath).toLowerCase();
      const contentType = ASSET_MIME[ext];
      if (!contentType) return next();

      const fullPath = path.resolve(assetsDir, relPath);
      if (!fullPath.startsWith(assetsDir + path.sep) && fullPath !== assetsDir) return next();

      let cached = gzipAssetCache.get(relPath);
      if (!cached) {
        if (!fs.existsSync(fullPath)) return next();
        try {
          const stat = fs.statSync(fullPath);
          if (!stat.isFile() || stat.size < 1024) return next();
          const raw = fs.readFileSync(fullPath);
          const gz = zlib.gzipSync(raw, { level: 6 });
          const etag = `W/"${stat.size}-${stat.mtimeMs}-gz"`;
          cached = { gz, contentType, etag };
          gzipAssetCache.set(relPath, cached);
        } catch {
          return next();
        }
      }

      if (req.headers['if-none-match'] === cached.etag) {
        return res.status(304).end();
      }

      res.setHeader('Content-Type', cached.contentType);
      res.setHeader('Content-Encoding', 'gzip');
      res.setHeader('Vary', 'Accept-Encoding');
      res.setHeader('Cache-Control', 'public, max-age=604800, immutable');
      res.setHeader('ETag', cached.etag);
      return res.status(200).end(cached.gz);
    });

    app.use(
      '/assets',
      express.static(assetsDir, {
        index: false,
        maxAge: '7d',
        immutable: true,
      })
    );
    app.use('/assets', (_req, res) => {
      return res.status(404).type('text/plain').send('Asset not found');
    });
    app.use(express.static(distPath, { index: false, maxAge: '1h' }));

    app.get('*', async (req, res) => {
      if (isMissingStaticAssetPath(req.path)) {
        return res.status(404).type('text/plain').send('Asset not found');
      }
      try {
        const template = getProdIndexHtml();
        if (!template) {
          return res.status(503).type('text/plain').send('Application build not found.');
        }
        const ssr = await applySsrSeoTags(req, template);
        if (ssr.status === 301 && ssr.redirectLocation) {
          return res.redirect(301, ssr.redirectLocation);
        }
        const headers: Record<string, string> = {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-cache, no-store, must-revalidate',
        };
        if (ssr.xRobotsTag) {
          headers['X-Robots-Tag'] = ssr.xRobotsTag;
        }
        if (ssr.canonicalUrl && !ssr.xRobotsTag) {
          headers['Link'] = `<${ssr.canonicalUrl}>; rel="canonical"`;
        }
        return res.status(ssr.status).set(headers).send(ssr.html);
      } catch {
        if (fs.existsSync(prodIndexPath)) {
          res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
          return res.sendFile(prodIndexPath);
        }
        return res.status(503).type('text/plain').send('Application build not found.');
      }
    });
  }

  const { purgeExpiredDeletedAccounts } = await import('./api/_lib/azureSql.ts');
  purgeExpiredDeletedAccounts().catch(() => {});
  setInterval(() => {
    purgeExpiredDeletedAccounts().catch(() => {});
  }, 15 * 60_000).unref();

  app.listen(port, '0.0.0.0', () => {
    console.log(
      `iveo server running on http://0.0.0.0:${port} (${isProd && hasBuiltDist ? 'prod' : 'dev'})`
    );
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
