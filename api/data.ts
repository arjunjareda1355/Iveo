import {
  handleDbReadiness,
  handleGetPublicPage,
  handleClaimUsername,
  handleGetMe,
  handleMigrateLegacy,
  handleSaveProfile,
  handleUploadAvatar,
  handleUploadBackground,
  handleGetBlocks,
  handleSaveBlocks,
  handleSaveContact,
  handleGetContacts,
  handleDeleteContacts,
  handleUnlockLink,
  handleSetLinkPassword,
  handleGetProtectedLinkIds,
  handleDeleteAccount,
  handleRecordAnalyticsEvent,
  handleGetAnalytics,
  handleBuyMeACoffee,
  handleYouTubeShowcase,
  handleYouTubeOAuthUrl,
  handleYouTubeOAuthCallback,
  handleSocialEmbedLookup,
  handleEpidemicSearch,
  handleEpidemicStream,
  handlePinterestTokenProfile,
  handleOAuthStatus,
  handlePollOAuthResult,
  handleConsumeOAuthResult,
  handleSocialOAuthUrl,
  handleSocialOAuthCallback,
  handleGetSubscription,
  handleCancelSubscription,
  handleReactivateSubscription,
  handleSwitchSubscriptionCycle,
  handleGetSubscriptionHistory,
  handleGetSubscriptionInvoice,
  handleAdminBillingInspect,
  handleAdminBillingReconcile,
  handleDiscoverProfiles,
  handleSeoMeOverview,
  handleSeoMeValidate,
  handleSeoMeInspect,
  handleSeoMeSubmit,
  handleSeoAdminOverview,
  handleSeoAdminRegenerate,
  handleSeoAdminValidate,
  handleSeoAdminInspect,
  handleSeoAdminSubmit,
  handleSeoAdminModerateBackground,
  handleSeoAdminBingStats,
  handleSeoAdminGetGscConfig,
  handleSeoAdminSaveGscConfig,
  handleSeoAdminDeleteGscConfig,
  handleSeoAdminTestGsc,
  handleBlueskyProfile,
  handleBlueskyFeed,
  handleBlueskyPost,
} from './_lib/db-handlers.ts';
import { getOrCreateIndexNowKey } from './_lib/seoIntegrationsStore.ts';
import {
  handleGetAppearance,
  handlePatchAppearance,
  handleSurpriseAppearance,
  handleAppearanceSuggestions,
  handleRegenerateAppearance,
  handleUndoAppearance,
  handleRedoAppearance,
  handleListThemes,
  handleCreateTheme,
  handleRenameTheme,
  handleApplyTheme,
  handleDeleteTheme,
  handleUploadAppearanceBgImage,
} from './_lib/appearance-handlers.ts';
import {
  handleUploadCardBanner,
  handleServeCardBanner,
  handleDeleteCardBanner,
} from './_lib/cardBannerUpload.ts';
import { getCanonicalSiteOrigin } from './_lib/env.ts';
import {
  buildLlmsTxt,
  buildRobotsTxt,
  generatePagesSitemapXml,
  generateProfilesSitemapXml,
  generateSitemapPageXml,
  generateSitemapXml,
} from './_lib/seoService.ts';
import {
  handleDeveloperNotificationsGet,
  handleDeveloperNotificationsUpdate,
  handleDeveloperTokenCreate,
  handleDeveloperTokenRevoke,
  handleDeveloperTokensList,
  handleDeveloperWebhookCreate,
  handleDeveloperWebhookDelete,
  handleDeveloperWebhookDeliveries,
  handleDeveloperWebhookTest,
  handleDeveloperWebhookUpdate,
  handleDeveloperWebhooksList,
  handleMcpActivityList,
  handleMcpClientRevoke,
  handleMcpClientUpdate,
  handleMcpClientsList,
  handleMcpEndpoint,
  handleMcpOverview,
  handleMcpPendingDecide,
  handleMcpPendingList,
  handleMcpRevisionRestore,
  handleMcpRevisionsList,
  handleMcpSnapshotCreate,
  handleMcpSnapshotDelete,
  handleMcpSnapshotRestore,
  handleMcpSnapshotsList,
  handleOAuthAuthorizationServerMeta,
  handleOAuthAuthorize,
  handleOAuthClientInfo,
  handleOAuthProtectedResourceMeta,
  handleOAuthRegister,
  handleOAuthRevoke,
  handleOAuthToken,
  handleOpenApiSpec,
  handlePublicApiV1,
} from './_lib/platform-handlers.ts';

export const dynamic = 'force-dynamic';

function getActionFromUrl(urlStr: string, queryAction?: string): string {
  if (queryAction) return queryAction.toLowerCase().trim();
  try {
    const url = new URL(urlStr, 'http://localhost');
    const param = url.searchParams.get('action') || url.searchParams.get('route');
    if (param) return param.toLowerCase().trim();
    const parts = url.pathname.split('/').filter(Boolean);
    const last = parts.pop() || '';
    if (parts.length > 0 && parts[parts.length - 1] === 'account' && last === 'delete') {
      return 'account-delete';
    }
    return last.toLowerCase().trim();
  } catch {
    return (queryAction || '').toLowerCase().trim();
  }
}

async function dispatchNode(action: string, req: any, res: any) {
  const method = (req.method || 'GET').toUpperCase();
  req.params = { ...(req.query || {}), ...(req.params || {}) };

  switch (action) {
    case 'public-page':
      return handleGetPublicPage(req, res);
    case 'claim-username':
      return handleClaimUsername(req, res);
    case 'me':
      return handleGetMe(req, res);
    case 'migrate-legacy':
      return handleMigrateLegacy(req, res);
    case 'profile':
      return handleSaveProfile(req, res);
    case 'appearance':
      return method === 'PATCH' ? handlePatchAppearance(req, res) : handleGetAppearance(req, res);
    case 'appearance-surprise':
      return handleSurpriseAppearance(req, res);
    case 'appearance-suggestions':
      return handleAppearanceSuggestions(req, res);
    case 'appearance-regenerate':
      return handleRegenerateAppearance(req, res);
    case 'appearance-undo':
      return handleUndoAppearance(req, res);
    case 'appearance-redo':
      return handleRedoAppearance(req, res);
    case 'appearance-themes':
      if (method === 'POST') return handleCreateTheme(req, res);
      if (method === 'PATCH') return handleRenameTheme(req, res);
      if (method === 'DELETE') return handleDeleteTheme(req, res);
      return handleListThemes(req, res);
    case 'appearance-theme-apply':
      return handleApplyTheme(req, res);
    case 'appearance-background-image':
      return handleUploadAppearanceBgImage(req, res);
    case 'avatar-upload':
      return handleUploadAvatar(req, res);
    case 'background-upload':
      return handleUploadBackground(req, res);
    case 'card-banner':
      if (method === 'POST') return handleUploadCardBanner(req, res);
      if (method === 'DELETE') return handleDeleteCardBanner(req, res);
      return handleServeCardBanner(req, res);
    case 'blocks':
      return method === 'POST' ? handleSaveBlocks(req, res) : handleGetBlocks(req, res);
    case 'contacts':
      if (method === 'DELETE') return handleDeleteContacts(req, res);
      if (method === 'POST') return handleSaveContact(req, res);
      return handleGetContacts(req, res);
    case 'analytics-event':
      return handleRecordAnalyticsEvent(req, res);
    case 'analytics':
      return method === 'POST' ? handleRecordAnalyticsEvent(req, res) : handleGetAnalytics(req, res);
    case 'buymeacoffee':
      return handleBuyMeACoffee(req, res);
    case 'youtube':
      return handleYouTubeShowcase(req, res);
    case 'embed':
      return handleSocialEmbedLookup(req, res);
    case 'epidemic-search':
      return handleEpidemicSearch(req, res);
    case 'epidemic-stream':
      return handleEpidemicStream(req, res);
    case 'pinterest-me':
      return handlePinterestTokenProfile(req, res);
    case 'oauth-status':
      return handleOAuthStatus(req, res);
    case 'oauth-poll':
      return handlePollOAuthResult(req, res);
    case 'oauth-result':
      return handleConsumeOAuthResult(req, res);
    case 'oauth-youtube-url':
      return handleYouTubeOAuthUrl(req, res);
    case 'oauth-youtube-callback':
      return handleYouTubeOAuthCallback(req, res);
    case 'oauth-social-url':
      return handleSocialOAuthUrl(req, res);
    case 'oauth-social-callback':
      return handleSocialOAuthCallback(req, res);
    case 'bluesky-profile':
      return handleBlueskyProfile(req, res);
    case 'bluesky-feed':
      return handleBlueskyFeed(req, res);
    case 'bluesky-post':
      return handleBlueskyPost(req, res);
    case 'subscription':
      return handleGetSubscription(req, res);
    case 'subscription-cancel':
      return handleCancelSubscription(req, res);
    case 'subscription-reactivate':
      return handleReactivateSubscription(req, res);
    case 'subscription-switch-cycle':
      return handleSwitchSubscriptionCycle(req, res);
    case 'subscription-history':
      return handleGetSubscriptionHistory(req, res);
    case 'subscription-invoice':
      return handleGetSubscriptionInvoice(req, res);
    case 'admin-billing-inspect':
      return handleAdminBillingInspect(req, res);
    case 'admin-billing-reconcile':
      return handleAdminBillingReconcile(req, res);
    case 'discover':
      return handleDiscoverProfiles(req, res);
    case 'seo-me-overview':
      return handleSeoMeOverview(req, res);
    case 'seo-me-validate':
      return handleSeoMeValidate(req, res);
    case 'seo-me-inspect':
      return handleSeoMeInspect(req, res);
    case 'seo-me-submit':
      return handleSeoMeSubmit(req, res);
    case 'seo-overview':
      return handleSeoAdminOverview(req, res);
    case 'seo-regenerate':
      return handleSeoAdminRegenerate(req, res);
    case 'seo-validate':
      return handleSeoAdminValidate(req, res);
    case 'seo-inspect':
      return handleSeoAdminInspect(req, res);
    case 'seo-admin-submit':
      return handleSeoAdminSubmit(req, res);
    case 'seo-moderate-background':
      return handleSeoAdminModerateBackground(req, res);
    case 'seo-bing-stats':
      return handleSeoAdminBingStats(req, res);
    case 'seo-gsc-config':
      if (method === 'POST') return handleSeoAdminSaveGscConfig(req, res);
      if (method === 'DELETE') return handleSeoAdminDeleteGscConfig(req, res);
      return handleSeoAdminGetGscConfig(req, res);
    case 'seo-gsc-test':
      return handleSeoAdminTestGsc(req, res);
    case 'indexnow-key': {
      const requestedKey = String(req.query?.key || '').trim();
      const configuredKey = await getOrCreateIndexNowKey().catch(() => null);
      if (!configuredKey || !requestedKey || requestedKey !== configuredKey) {
        return res.status(404).send('Not found');
      }
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Cache-Control', 'public, max-age=3600');
      return res.status(200).send(configuredKey);
    }
    case 'unlock-link':
      return handleUnlockLink(req, res);
    case 'link-password':
      return handleSetLinkPassword(req, res);
    case 'link-password-status':
      return handleGetProtectedLinkIds(req, res);
    case 'account-delete':
      return handleDeleteAccount(req, res);
    case 'readiness':
      return handleDbReadiness(req, res);
    case 'robots': {
      const host = String(req.headers?.['x-forwarded-host'] || req.headers?.host || 'iveo.site');
      const proto = String(req.headers?.['x-forwarded-proto'] || req.protocol || 'https');
      const origin = host.includes('localhost') || host.startsWith('127.') ? `${proto}://${host}` : getCanonicalSiteOrigin();
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Cache-Control', 'public, max-age=300, s-maxage=3600');
      return res.status(200).send(buildRobotsTxt(origin));
    }
    case 'llms': {
      const host = String(req.headers?.['x-forwarded-host'] || req.headers?.host || 'iveo.site');
      const proto = String(req.headers?.['x-forwarded-proto'] || req.protocol || 'https');
      const origin = host.includes('localhost') || host.startsWith('127.') ? `${proto}://${host}` : getCanonicalSiteOrigin();
      const txt = await buildLlmsTxt(origin).catch(() => '# Iveo\n');
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Cache-Control', 'public, max-age=300, s-maxage=1800');
      return res.status(200).send(txt);
    }
    case 'sitemap': {
      const host = String(req.headers?.['x-forwarded-host'] || req.headers?.host || 'iveo.site');
      const proto = String(req.headers?.['x-forwarded-proto'] || req.protocol || 'https');
      const origin = host.includes('localhost') || host.startsWith('127.') ? `${proto}://${host}` : getCanonicalSiteOrigin();
      const { xml } = await generateSitemapXml(origin);
      res.setHeader('Content-Type', 'application/xml; charset=utf-8');
      res.setHeader('Cache-Control', 'public, max-age=300, s-maxage=600');
      return res.status(200).send(xml);
    }
    case 'sitemap-pages': {
      const host = String(req.headers?.['x-forwarded-host'] || req.headers?.host || 'iveo.site');
      const proto = String(req.headers?.['x-forwarded-proto'] || req.protocol || 'https');
      const origin = host.includes('localhost') || host.startsWith('127.') ? `${proto}://${host}` : getCanonicalSiteOrigin();
      const { xml } = await generatePagesSitemapXml(origin);
      res.setHeader('Content-Type', 'application/xml; charset=utf-8');
      res.setHeader('Cache-Control', 'public, max-age=300, s-maxage=600');
      return res.status(200).send(xml);
    }
    case 'sitemap-profiles': {
      const host = String(req.headers?.['x-forwarded-host'] || req.headers?.host || 'iveo.site');
      const proto = String(req.headers?.['x-forwarded-proto'] || req.protocol || 'https');
      const origin = host.includes('localhost') || host.startsWith('127.') ? `${proto}://${host}` : getCanonicalSiteOrigin();
      const pageRaw = req.query?.page || req.params?.page || '1';
      const pageNum = parseInt(String(pageRaw), 10);
      if (!Number.isFinite(pageNum) || pageNum < 1) {
        return res.status(404).send('Not found');
      }
      const { xml, found } = await generateProfilesSitemapXml(origin, pageNum);
      if (!found) {
        return res.status(404).send('Profiles sitemap page not found');
      }
      res.setHeader('Content-Type', 'application/xml; charset=utf-8');
      res.setHeader('Cache-Control', 'public, max-age=300, s-maxage=600');
      return res.status(200).send(xml);
    }
    case 'sitemap-page': {
      const host = String(req.headers?.['x-forwarded-host'] || req.headers?.host || 'iveo.site');
      const proto = String(req.headers?.['x-forwarded-proto'] || req.protocol || 'https');
      const origin = host.includes('localhost') || host.startsWith('127.') ? `${proto}://${host}` : getCanonicalSiteOrigin();
      const pageRaw = req.query?.page || req.params?.page || '1';
      const pageNum = parseInt(String(pageRaw), 10);
      if (!Number.isFinite(pageNum) || pageNum < 1) {
        return res.status(404).send('Not found');
      }
      const { xml, found } = await generateSitemapPageXml(origin, pageNum);
      if (!found) {
        return res.status(404).send('Sitemap page not found');
      }
      res.setHeader('Content-Type', 'application/xml; charset=utf-8');
      res.setHeader('Cache-Control', 'public, max-age=300, s-maxage=600');
      return res.status(200).send(xml);
    }
    case 'oauth-as-meta':
      return handleOAuthAuthorizationServerMeta(req, res);
    case 'oauth-pr-meta':
      return handleOAuthProtectedResourceMeta(req, res);
    case 'oauth-register':
      return handleOAuthRegister(req, res);
    case 'oauth-client-info':
      return handleOAuthClientInfo(req, res);
    case 'oauth-authorize':
      return handleOAuthAuthorize(req, res);
    case 'oauth-token':
      return handleOAuthToken(req, res);
    case 'oauth-revoke':
      return handleOAuthRevoke(req, res);
    case 'mcp':
      return handleMcpEndpoint(req, res);
    case 'mcp-overview':
      return handleMcpOverview(req, res);
    case 'mcp-clients':
      if (method === 'PATCH') return handleMcpClientUpdate(req, res);
      return handleMcpClientsList(req, res);
    case 'mcp-client-revoke':
      return handleMcpClientRevoke(req, res);
    case 'mcp-pending':
      return handleMcpPendingList(req, res);
    case 'mcp-pending-decide':
      return handleMcpPendingDecide(req, res);
    case 'mcp-activity':
      return handleMcpActivityList(req, res);
    case 'mcp-revisions':
      return handleMcpRevisionsList(req, res);
    case 'mcp-revision-restore':
      return handleMcpRevisionRestore(req, res);
    case 'mcp-snapshots':
      if (method === 'POST') return handleMcpSnapshotCreate(req, res);
      if (method === 'DELETE') return handleMcpSnapshotDelete(req, res);
      return handleMcpSnapshotsList(req, res);
    case 'mcp-snapshot-restore':
      return handleMcpSnapshotRestore(req, res);
    case 'developer-openapi':
      return handleOpenApiSpec(req, res);
    case 'developer-tokens':
      if (method === 'POST') return handleDeveloperTokenCreate(req, res);
      if (method === 'DELETE') return handleDeveloperTokenRevoke(req, res);
      return handleDeveloperTokensList(req, res);
    case 'developer-webhooks':
      if (method === 'POST') return handleDeveloperWebhookCreate(req, res);
      if (method === 'PATCH') return handleDeveloperWebhookUpdate(req, res);
      if (method === 'DELETE') return handleDeveloperWebhookDelete(req, res);
      return handleDeveloperWebhooksList(req, res);
    case 'developer-webhook-test':
      return handleDeveloperWebhookTest(req, res);
    case 'developer-webhook-deliveries':
      return handleDeveloperWebhookDeliveries(req, res);
    case 'developer-notifications':
      if (method === 'PATCH') return handleDeveloperNotificationsUpdate(req, res);
      return handleDeveloperNotificationsGet(req, res);
    case 'api-v1':
      return handlePublicApiV1(req, res);
    default:
      if (typeof res.status === 'function') {
        return res.status(404).json({ error: 'not_found', message: `Unknown data route: ${action}` });
      }
  }
}

async function dispatchWeb(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const action = getActionFromUrl(request.url);

  const query: Record<string, string> = {};
  url.searchParams.forEach((v, k) => {
    query[k] = v;
  });

  let body: any = {};
  if (request.method !== 'GET' && request.method !== 'HEAD' && request.method !== 'OPTIONS') {
    const contentType = String(request.headers.get('content-type') || '').toLowerCase();
    try {
      const rawText = await request.text();
      if (rawText) {
        if (contentType.includes('application/x-www-form-urlencoded')) {
          const params = new URLSearchParams(rawText);
          body = Object.fromEntries(params.entries());
        } else {
          body = JSON.parse(rawText);
        }
      }
    } catch {
      body = {};
    }
  }

  const headers: Record<string, string> = {};
  request.headers.forEach((v, k) => {
    headers[k.toLowerCase()] = v;
  });

  let resStatus = 200;
  const resHeaders = new Headers();
  let resBody: any = null;

  const mockReq: any = {
    method: request.method,
    url: request.url,
    headers,
    query,
    params: { ...query },
    body,
    protocol: url.protocol.replace(':', ''),
    hostname: url.hostname,
    get: (name: string) => headers[name.toLowerCase()] || undefined,
  };

  const mockRes: any = {
    status(code: number) {
      resStatus = code;
      return mockRes;
    },
    setHeader(key: string, val: string) {
      resHeaders.set(key, val);
      return mockRes;
    },
    json(data: any) {
      resHeaders.set('Content-Type', 'application/json');
      resBody = JSON.stringify(data);
      return mockRes;
    },
    send(data: any) {
      resBody = data;
      return mockRes;
    },
    end() {
      return mockRes;
    },
  };

  await dispatchNode(action, mockReq, mockRes);

  return new Response(resBody, {
    status: resStatus,
    headers: resHeaders,
  });
}

export async function GET(request: Request): Promise<Response> {
  return dispatchWeb(request);
}

export async function POST(request: Request): Promise<Response> {
  return dispatchWeb(request);
}

export async function DELETE(request: Request): Promise<Response> {
  return dispatchWeb(request);
}

export async function PATCH(request: Request): Promise<Response> {
  return dispatchWeb(request);
}

export async function OPTIONS(request: Request): Promise<Response> {
  return dispatchWeb(request);
}

export default async function handler(req: any, res?: any): Promise<Response | void> {
  if (req instanceof Request || (req && typeof req.text === 'function' && !res)) {
    return dispatchWeb(req);
  }

  try {
    const action = getActionFromUrl(req.url, req.query?.action || req.query?.route);
    return await dispatchNode(action, req, res);
  } catch (err: any) {
    if (res && typeof res.status === 'function') {
      return res.status(500).json({ error: 'internal_error', message: err?.message });
    }
    return Response.json({ error: 'internal_error' }, { status: 500 });
  }
}
