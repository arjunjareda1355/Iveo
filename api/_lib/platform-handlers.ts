import { dbGetAnalytics, dbGetProfileByUserId } from './azureSql.ts';
import { firebaseGetProfileByUserId } from './firebaseServer.ts';
import { resolveVerifiedRequestActor } from './clerkAuth.ts';
import {
  authenticateApiToken,
  authenticateOAuthBearer,
  buildOpenApiSpec,
  createApiToken,
  createAuthorizationCode,
  createBlockForActor,
  createNamedSnapshot,
  createWebhook,
  decidePendingAction,
  deleteBlockForActor,
  deleteNamedSnapshot,
  deleteWebhookForActor,
  exchangeAuthorizationCode,
  getAppearanceForActor,
  getAuthorizationServerMetadata,
  getNotificationPrefsForActor,
  getProfileForActor,
  getProtectedResourceMetadata,
  handleMcpRpc,
  hasApiScope,
  listApiTokensForActor,
  listAuditLog,
  listBlocksForActor,
  listMcpClientsForActor,
  listNamedSnapshots,
  listPendingActionsForActor,
  listRevisions,
  listWebhookDeliveriesForActor,
  listWebhooksForActor,
  refreshOAuthToken,
  registerDynamicOAuthClient,
  reorderBlocksForActor,
  resolveOAuthClientInfo,
  restoreNamedSnapshot,
  restoreRevision,
  revokeApiTokenForActor,
  revokeMcpClient,
  revokeOAuthToken,
  sendTestWebhook,
  updateAppearanceForActor,
  updateBlockForActor,
  updateMcpClientPermissions,
  updateNotificationPrefsForActor,
  updateProfileForActor,
  updateWebhookForActor,
} from './services/index.ts';
import { resolveRequestSubdomainEndpoints } from './site.ts';
import type { ServiceActorContext } from './services/index.ts';

export function applyMcpCors(res: any): void {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
  res.setHeader(
    'Access-Control-Allow-Headers',
    'Content-Type, Authorization, Accept, Mcp-Session-Id, MCP-Protocol-Version, Last-Event-ID'
  );
  res.setHeader('Access-Control-Expose-Headers', 'WWW-Authenticate, Mcp-Session-Id');
  res.setHeader('Access-Control-Max-Age', '86400');
}

export async function handleMcpCorsPreflight(_req: any, res: any) {
  applyMcpCors(res);
  return res.status(204).end();
}

export function applyApiCors(res: any): void {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, PUT, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, Accept');
  res.setHeader('Access-Control-Max-Age', '86400');
}

export async function handleApiCorsPreflight(_req: any, res: any) {
  applyApiCors(res);
  return res.status(204).end();
}

function resolveOrigin(req: any): string {
  return resolveRequestSubdomainEndpoints(req).origin;
}

async function resolveClerkDashboardActor(
  req: any
): Promise<{ ok: true; actor: ServiceActorContext; username: string } | { ok: false; status: number; error: string; message: string }> {
  const verified = await resolveVerifiedRequestActor(req);
  if (!verified.authenticated || !verified.userId) {
    return {
      ok: false,
      status: 401,
      error: verified.error || 'unauthorized',
      message: verified.error === 'clerk_not_configured'
        ? 'Authentication is not configured on the server.'
        : 'Sign in required.',
    };
  }
  const verifiedEmail = verified.emailVerified ? verified.email : null;
  let profile: any = await dbGetProfileByUserId(verified.userId, verifiedEmail).catch(() => null);
  if (!profile) {
    profile = await Promise.race([
      firebaseGetProfileByUserId(verified.userId, verifiedEmail).catch(() => null),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 4000)),
    ]);
  }
  const ownUsername = String(profile?.username || '').replace(/^@+/, '').toLowerCase().trim();
  const requested = String(req.query?.username || req.body?.username || '').replace(/^@+/, '').toLowerCase().trim();
  if (!ownUsername) {
    return { ok: false, status: 404, error: 'profile_not_found', message: 'Claim your Iveo handle first.' };
  }
  if (requested && requested !== ownUsername) {
    return { ok: false, status: 403, error: 'forbidden', message: 'You can only manage your own Iveo page.' };
  }
  const username = ownUsername;
  return {
    ok: true,
    username,
    actor: {
      userId: verified.userId,
      email: verifiedEmail,
      emailVerified: Boolean(verified.emailVerified),
      source: 'dashboard',
      actorId: verified.userId,
      actorLabel: 'Dashboard',
    },
  };
}

function sendResult(res: any, result: any, successStatus = 200) {
  if (!result.ok) {
    return res.status(result.status || 400).json({ error: result.error, message: result.message });
  }
  return res.status(successStatus).json({ ok: true, data: result.data, ...(result.revisionId ? { revisionId: result.revisionId } : {}) });
}

// =====================================================================
// OAuth 2.1 Discovery, Registration, Consent, Token & Revoke
// =====================================================================

export async function handleOAuthAuthorizationServerMeta(req: any, res: any) {
  applyMcpCors(res);
  if ((req.method || '').toUpperCase() === 'OPTIONS') return res.status(204).end();
  res.setHeader('Cache-Control', 'public, max-age=300');
  return res.status(200).json(getAuthorizationServerMetadata(resolveOrigin(req)));
}

export async function handleOAuthProtectedResourceMeta(req: any, res: any) {
  applyMcpCors(res);
  if ((req.method || '').toUpperCase() === 'OPTIONS') return res.status(204).end();
  res.setHeader('Cache-Control', 'public, max-age=300');
  const rawPath = String(req.query?.resourcePath || req.url || '').toLowerCase();
  const resourcePath = rawPath.includes('/api/mcp') ? '/api/mcp' : '/mcp';
  return res.status(200).json(getProtectedResourceMetadata(resolveOrigin(req), resourcePath));
}

export async function handleOAuthRegister(req: any, res: any) {
  applyMcpCors(res);
  if ((req.method || '').toUpperCase() === 'OPTIONS') return res.status(204).end();
  const result = await registerDynamicOAuthClient(req.body || {});
  if (!result.ok) {
    const oauthErr = /redirect_uri/i.test(result.message) ? 'invalid_redirect_uri' : 'invalid_client_metadata';
    return res.status(result.status).json({ error: oauthErr, error_description: result.message });
  }
  return res.status(201).json(result.data);
}

export async function handleOAuthClientInfo(req: any, res: any) {
  applyMcpCors(res);
  if ((req.method || '').toUpperCase() === 'OPTIONS') return res.status(204).end();
  const clientId = String(req.query?.client_id || '');
  const redirectUri = req.query?.redirect_uri ? String(req.query.redirect_uri) : undefined;
  const info = await resolveOAuthClientInfo(clientId, redirectUri);
  if (!info.ok) return res.status(info.status).json({ error: info.error, message: info.message });
  return res.status(200).json({ ok: true, data: info });
}

export async function handleOAuthAuthorize(req: any, res: any) {
  applyMcpCors(res);
  if ((req.method || '').toUpperCase() === 'OPTIONS') return res.status(204).end();
  const auth = await resolveClerkDashboardActor(req);
  if (!auth.ok) return res.status(auth.status).json({ error: auth.error, message: auth.message });
  const body = req.body || {};
  const result = await createAuthorizationCode({
    actor: auth.actor,
    username: auth.username,
    clientId: String(body.client_id || body.clientId || ''),
    clientName: body.client_name || body.clientName,
    redirectUri: String(body.redirect_uri || body.redirectUri || ''),
    scope: body.scope ? String(body.scope) : undefined,
    codeChallenge: String(body.code_challenge || body.codeChallenge || ''),
    codeChallengeMethod: String(body.code_challenge_method || body.codeChallengeMethod || ''),
    permissions: body.permissions,
  });
  return sendResult(res, result);
}

function extractClientIdFromBasicAuth(authHeader: unknown): string | undefined {
  const raw = String(authHeader || '').trim();
  const match = raw.match(/^Basic\s+([A-Za-z0-9+/=]+)$/i);
  if (!match) return undefined;
  try {
    const decoded = Buffer.from(match[1], 'base64').toString('utf8');
    const idx = decoded.indexOf(':');
    const id = (idx >= 0 ? decoded.slice(0, idx) : decoded).trim();
    return id ? decodeURIComponent(id) : undefined;
  } catch {
    return undefined;
  }
}

export async function handleOAuthToken(req: any, res: any) {
  applyMcpCors(res);
  if ((req.method || '').toUpperCase() === 'OPTIONS') return res.status(204).end();
  const body = req.body || {};
  const grantType = String(body.grant_type || '').trim();
  const clientId = body.client_id
    ? String(body.client_id).trim()
    : extractClientIdFromBasicAuth(req.headers?.authorization);
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Pragma', 'no-cache');

  if (grantType === 'authorization_code') {
    const result = await exchangeAuthorizationCode({
      code: String(body.code || ''),
      codeVerifier: String(body.code_verifier || ''),
      redirectUri: String(body.redirect_uri || ''),
      clientId,
    });
    if (!result.ok) {
      return res.status(result.status).json({ error: 'invalid_grant', error_description: result.message });
    }
    return res.status(200).json(result.data);
  }

  if (grantType === 'refresh_token') {
    const result = await refreshOAuthToken({
      refreshToken: String(body.refresh_token || ''),
      clientId,
    });
    if (!result.ok) {
      return res.status(result.status).json({ error: 'invalid_grant', error_description: result.message });
    }
    return res.status(200).json(result.data);
  }

  return res.status(400).json({ error: 'unsupported_grant_type', error_description: 'Supported grants: authorization_code, refresh_token.' });
}

export async function handleOAuthRevoke(req: any, res: any) {
  applyMcpCors(res);
  if ((req.method || '').toUpperCase() === 'OPTIONS') return res.status(204).end();
  const token = String(req.body?.token || '').trim();
  if (token) await revokeOAuthToken(token);
  return res.status(200).json({ ok: true });
}

// =====================================================================
// MCP Streamable HTTP Endpoint (/mcp & /api/mcp)
// =====================================================================

export async function handleMcpEndpoint(req: any, res: any) {
  applyMcpCors(res);
  const method = (req.method || '').toUpperCase();
  if (method === 'OPTIONS') {
    return res.status(204).end();
  }

  const endpoints = resolveRequestSubdomainEndpoints(req);
  const origin = endpoints.origin;
  const reqPath = String(req.path || req.url || '').toLowerCase();
  const prMetaUrl = reqPath.startsWith('/api/mcp')
    ? `${origin}/.well-known/oauth-protected-resource/api/mcp`
    : `${origin}/.well-known/oauth-protected-resource/mcp`;

  if (method === 'DELETE') {
    return res.status(204).end();
  }

  if (method === 'GET') {
    const accept = String(req.headers?.accept || '').toLowerCase();
    const hasAuth = Boolean(String(req.headers?.authorization || '').trim());
    if (!hasAuth && accept.includes('text/event-stream')) {
      res.setHeader('WWW-Authenticate', `Bearer resource_metadata="${prMetaUrl}"`);
      return res.status(401).json({ error: 'unauthorized', message: 'OAuth Bearer token required.' });
    }
    return res.status(200).json({
      name: 'iveo-mcp',
      protocol: 'MCP Streamable HTTP (JSON-RPC 2.0)',
      oauthMetadata: `${origin}/.well-known/oauth-authorization-server`,
      protectedResource: prMetaUrl,
      endpoint: endpoints.mcpUrl,
    });
  }

  const auth = await authenticateOAuthBearer(req.headers?.authorization);
  if (!auth.ok) {
    res.setHeader('WWW-Authenticate', `Bearer resource_metadata="${prMetaUrl}"`);
    return res.status(auth.status).json({ error: 'unauthorized', message: auth.message });
  }

  if (Array.isArray(req.body)) {
    const responses: any[] = [];
    for (const item of req.body) {
      const rpc = await handleMcpRpc({
        body: item,
        actor: auth.actor,
        username: auth.username,
        client: auth.client,
        origin,
      });
      if (rpc.payload !== null) responses.push(rpc.payload);
    }
    if (responses.length === 0) return res.status(202).end();
    return res.status(200).json(responses);
  }

  const rpc = await handleMcpRpc({
    body: req.body,
    actor: auth.actor,
    username: auth.username,
    client: auth.client,
    origin,
  });

  if (rpc.payload === null) {
    return res.status(rpc.status === 202 ? 202 : 204).end();
  }
  return res.status(rpc.status).json(rpc.payload);
}

// =====================================================================
// Dashboard Management Endpoints (/api/mcp/* and /api/developer/*)
// =====================================================================

export async function handleMcpOverview(req: any, res: any) {
  const auth = await resolveClerkDashboardActor(req);
  if (!auth.ok) return res.status(auth.status).json({ error: auth.error, message: auth.message });
  const endpoints = resolveRequestSubdomainEndpoints(req);

  const [clientsRes, pendingRes, tokensRes, webhooksRes, revisionsRes, snapshotsRes, auditRes] = await Promise.all([
    listMcpClientsForActor(auth.actor),
    listPendingActionsForActor(auth.actor, 'pending'),
    listApiTokensForActor(auth.actor),
    listWebhooksForActor(auth.actor),
    listRevisions(auth.actor, auth.username, { limit: 1 }),
    listNamedSnapshots(auth.actor, auth.username, { limit: 1 }),
    listAuditLog(auth.actor, auth.username, { limit: 10 }),
  ]);

  return res.status(200).json({
    ok: true,
    data: {
      username: auth.username,
      mcpUrl: endpoints.mcpUrl,
      apiBaseUrl: endpoints.apiBaseUrl,
      openApiUrl: endpoints.openApiUrl,
      activeClients: clientsRes.ok ? clientsRes.data.filter((c) => c.status === 'active').length : 0,
      pendingCount: pendingRes.ok ? pendingRes.data.length : 0,
      activeTokens: tokensRes.ok ? tokensRes.data.filter((t) => t.status === 'active').length : 0,
      webhookCount: webhooksRes.ok ? webhooksRes.data.length : 0,
      revisionCount: revisionsRes.ok ? revisionsRes.data.total : 0,
      snapshotCount: snapshotsRes.ok ? snapshotsRes.data.total : 0,
      recentActivity: auditRes.ok ? auditRes.data.items : [],
    },
  });
}

export async function handleMcpClientsList(req: any, res: any) {
  const auth = await resolveClerkDashboardActor(req);
  if (!auth.ok) return res.status(auth.status).json({ error: auth.error, message: auth.message });
  return sendResult(res, await listMcpClientsForActor(auth.actor));
}

export async function handleMcpClientUpdate(req: any, res: any) {
  const auth = await resolveClerkDashboardActor(req);
  if (!auth.ok) return res.status(auth.status).json({ error: auth.error, message: auth.message });
  const id = String(req.params?.id || req.query?.id || req.body?.id || '');
  return sendResult(res, await updateMcpClientPermissions(auth.actor, id, req.body?.permissions || {}));
}

export async function handleMcpClientRevoke(req: any, res: any) {
  const auth = await resolveClerkDashboardActor(req);
  if (!auth.ok) return res.status(auth.status).json({ error: auth.error, message: auth.message });
  const id = String(req.params?.id || req.query?.id || req.body?.id || '');
  return sendResult(res, await revokeMcpClient(auth.actor, id));
}

export async function handleMcpPendingList(req: any, res: any) {
  const auth = await resolveClerkDashboardActor(req);
  if (!auth.ok) return res.status(auth.status).json({ error: auth.error, message: auth.message });
  const status = req.query?.status ? (String(req.query.status) as any) : 'pending';
  return sendResult(res, await listPendingActionsForActor(auth.actor, status === 'all' ? undefined : status));
}

export async function handleMcpPendingDecide(req: any, res: any) {
  const auth = await resolveClerkDashboardActor(req);
  if (!auth.ok) return res.status(auth.status).json({ error: auth.error, message: auth.message });
  const id = String(req.params?.id || req.query?.id || req.body?.id || '');
  const decision = req.body?.decision === 'approve' ? 'approve' : req.body?.decision === 'reject' ? 'reject' : null;
  if (!decision) return res.status(400).json({ error: 'validation_error', message: 'decision must be approve or reject.' });
  return sendResult(res, await decidePendingAction(auth.actor, id, decision));
}

export async function handleMcpActivityList(req: any, res: any) {
  const auth = await resolveClerkDashboardActor(req);
  if (!auth.ok) return res.status(auth.status).json({ error: auth.error, message: auth.message });
  return sendResult(
    res,
    await listAuditLog(auth.actor, auth.username, {
      limit: Number(req.query?.limit) || 50,
      offset: Number(req.query?.offset) || 0,
      source: req.query?.source ? (String(req.query.source) as any) : undefined,
      targetType: req.query?.targetType ? (String(req.query.targetType) as any) : undefined,
      status: req.query?.status ? (String(req.query.status) as any) : undefined,
      action: req.query?.action ? String(req.query.action) : undefined,
    })
  );
}

export async function handleMcpRevisionsList(req: any, res: any) {
  const auth = await resolveClerkDashboardActor(req);
  if (!auth.ok) return res.status(auth.status).json({ error: auth.error, message: auth.message });
  return sendResult(
    res,
    await listRevisions(auth.actor, auth.username, {
      limit: Number(req.query?.limit) || 30,
      offset: Number(req.query?.offset) || 0,
    })
  );
}

export async function handleMcpRevisionRestore(req: any, res: any) {
  const auth = await resolveClerkDashboardActor(req);
  if (!auth.ok) return res.status(auth.status).json({ error: auth.error, message: auth.message });
  const id = String(req.params?.id || req.query?.id || req.body?.id || '');
  return sendResult(res, await restoreRevision(auth.actor, auth.username, id));
}

export async function handleMcpSnapshotsList(req: any, res: any) {
  const auth = await resolveClerkDashboardActor(req);
  if (!auth.ok) return res.status(auth.status).json({ error: auth.error, message: auth.message });
  return sendResult(
    res,
    await listNamedSnapshots(auth.actor, auth.username, {
      limit: Number(req.query?.limit) || 30,
      offset: Number(req.query?.offset) || 0,
    })
  );
}

export async function handleMcpSnapshotCreate(req: any, res: any) {
  const auth = await resolveClerkDashboardActor(req);
  if (!auth.ok) return res.status(auth.status).json({ error: auth.error, message: auth.message });
  return sendResult(
    res,
    await createNamedSnapshot(auth.actor, auth.username, {
      name: String(req.body?.name || ''),
      description: req.body?.description ? String(req.body.description) : null,
    }),
    201
  );
}

export async function handleMcpSnapshotRestore(req: any, res: any) {
  const auth = await resolveClerkDashboardActor(req);
  if (!auth.ok) return res.status(auth.status).json({ error: auth.error, message: auth.message });
  const id = String(req.params?.id || req.query?.id || req.body?.id || '');
  return sendResult(res, await restoreNamedSnapshot(auth.actor, auth.username, id));
}

export async function handleMcpSnapshotDelete(req: any, res: any) {
  const auth = await resolveClerkDashboardActor(req);
  if (!auth.ok) return res.status(auth.status).json({ error: auth.error, message: auth.message });
  const id = String(req.params?.id || req.query?.id || req.body?.id || '');
  return sendResult(res, await deleteNamedSnapshot(auth.actor, auth.username, id));
}

export async function handleDeveloperTokensList(req: any, res: any) {
  const auth = await resolveClerkDashboardActor(req);
  if (!auth.ok) return res.status(auth.status).json({ error: auth.error, message: auth.message });
  return sendResult(res, await listApiTokensForActor(auth.actor));
}

export async function handleDeveloperTokenCreate(req: any, res: any) {
  const auth = await resolveClerkDashboardActor(req);
  if (!auth.ok) return res.status(auth.status).json({ error: auth.error, message: auth.message });
  return sendResult(
    res,
    await createApiToken(auth.actor, auth.username, {
      name: String(req.body?.name || ''),
      scopes: Array.isArray(req.body?.scopes) ? req.body.scopes : [],
      expiresInDays: req.body?.expiresInDays ? Number(req.body.expiresInDays) : null,
    }),
    201
  );
}

export async function handleDeveloperTokenRevoke(req: any, res: any) {
  const auth = await resolveClerkDashboardActor(req);
  if (!auth.ok) return res.status(auth.status).json({ error: auth.error, message: auth.message });
  const id = String(req.params?.id || req.query?.id || req.body?.id || '');
  return sendResult(res, await revokeApiTokenForActor(auth.actor, auth.username, id));
}

export async function handleDeveloperWebhooksList(req: any, res: any) {
  const auth = await resolveClerkDashboardActor(req);
  if (!auth.ok) return res.status(auth.status).json({ error: auth.error, message: auth.message });
  return sendResult(res, await listWebhooksForActor(auth.actor));
}

export async function handleDeveloperWebhookCreate(req: any, res: any) {
  const auth = await resolveClerkDashboardActor(req);
  if (!auth.ok) return res.status(auth.status).json({ error: auth.error, message: auth.message });
  return sendResult(
    res,
    await createWebhook(auth.actor, auth.username, {
      url: String(req.body?.url || ''),
      events: Array.isArray(req.body?.events) ? req.body.events : [],
    }),
    201
  );
}

export async function handleDeveloperWebhookUpdate(req: any, res: any) {
  const auth = await resolveClerkDashboardActor(req);
  if (!auth.ok) return res.status(auth.status).json({ error: auth.error, message: auth.message });
  const id = String(req.params?.id || req.query?.id || req.body?.id || '');
  return sendResult(res, await updateWebhookForActor(auth.actor, auth.username, id, req.body || {}));
}

export async function handleDeveloperWebhookDelete(req: any, res: any) {
  const auth = await resolveClerkDashboardActor(req);
  if (!auth.ok) return res.status(auth.status).json({ error: auth.error, message: auth.message });
  const id = String(req.params?.id || req.query?.id || req.body?.id || '');
  return sendResult(res, await deleteWebhookForActor(auth.actor, auth.username, id));
}

export async function handleDeveloperWebhookTest(req: any, res: any) {
  const auth = await resolveClerkDashboardActor(req);
  if (!auth.ok) return res.status(auth.status).json({ error: auth.error, message: auth.message });
  const id = String(req.params?.id || req.query?.id || req.body?.id || '');
  return sendResult(res, await sendTestWebhook(auth.actor, id));
}

export async function handleDeveloperWebhookDeliveries(req: any, res: any) {
  const auth = await resolveClerkDashboardActor(req);
  if (!auth.ok) return res.status(auth.status).json({ error: auth.error, message: auth.message });
  const id = String(req.params?.id || req.query?.id || '');
  return sendResult(res, await listWebhookDeliveriesForActor(auth.actor, id, Number(req.query?.limit) || 25));
}

export async function handleDeveloperNotificationsGet(req: any, res: any) {
  const auth = await resolveClerkDashboardActor(req);
  if (!auth.ok) return res.status(auth.status).json({ error: auth.error, message: auth.message });
  return sendResult(res, await getNotificationPrefsForActor(auth.actor, auth.username));
}

export async function handleDeveloperNotificationsUpdate(req: any, res: any) {
  const auth = await resolveClerkDashboardActor(req);
  if (!auth.ok) return res.status(auth.status).json({ error: auth.error, message: auth.message });
  return sendResult(res, await updateNotificationPrefsForActor(auth.actor, auth.username, req.body || {}));
}

export async function handleOpenApiSpec(req: any, res: any) {
  applyApiCors(res);
  if ((req.method || '').toUpperCase() === 'OPTIONS') return res.status(204).end();
  res.setHeader('Cache-Control', 'public, max-age=300');
  return res.status(200).json(buildOpenApiSpec(resolveOrigin(req)));
}

// =====================================================================
// Developer REST API v1 (/api/v1/* and api.iveo.site/v1/*)
// =====================================================================

export async function handlePublicApiV1(req: any, res: any) {
  applyApiCors(res);
  const method = (req.method || 'GET').toUpperCase();
  if (method === 'OPTIONS') {
    return res.status(204).end();
  }
  const auth = await authenticateApiToken(req.headers?.authorization);
  if (!auth.ok) {
    return res.status(auth.status).json({ error: 'unauthorized', message: auth.message });
  }
  const { actor, username } = auth;
  const rawSub = String(req.params?.subpath || req.params?.[0] || req.query?.subpath || '');
  const segments = rawSub.split('/').map((s) => s.trim()).filter(Boolean);

  const requireScope = (scope: string): boolean => {
    if (!hasApiScope(actor, scope)) {
      res.status(403).json({ error: 'insufficient_scope', message: `Missing required scope: ${scope}` });
      return false;
    }
    return true;
  };

  if (segments[0] === 'profile' && segments.length === 1) {
    if (method === 'GET') {
      if (!requireScope('profile:read')) return;
      return sendResult(res, await getProfileForActor(actor, username));
    }
    if (method === 'PATCH') {
      if (!requireScope('profile:write')) return;
      return sendResult(res, await updateProfileForActor(actor, username, req.body || {}));
    }
  }

  if (segments[0] === 'blocks') {
    if (segments.length === 1 && method === 'GET') {
      if (!requireScope('blocks:read')) return;
      return sendResult(res, await listBlocksForActor(actor, username, { includeArchived: req.query?.includeArchived === 'true' }));
    }
    if (segments.length === 1 && method === 'POST') {
      if (!requireScope('blocks:write')) return;
      return sendResult(res, await createBlockForActor(actor, username, req.body || {}), 201);
    }
    if (segments.length === 2 && segments[1] === 'reorder' && method === 'POST') {
      if (!requireScope('blocks:write')) return;
      return sendResult(res, await reorderBlocksForActor(actor, username, req.body?.orderedIds));
    }
    if (segments.length === 2 && method === 'PATCH') {
      if (!requireScope('blocks:write')) return;
      return sendResult(res, await updateBlockForActor(actor, username, segments[1], req.body || {}));
    }
    if (segments.length === 2 && method === 'DELETE') {
      if (!requireScope('blocks:write')) return;
      return sendResult(res, await deleteBlockForActor(actor, username, segments[1]));
    }
  }

  if (segments[0] === 'appearance' && segments.length === 1) {
    if (method === 'GET') {
      if (!requireScope('appearance:read')) return;
      return sendResult(res, await getAppearanceForActor(actor, username));
    }
    if (method === 'PATCH') {
      if (!requireScope('appearance:write')) return;
      return sendResult(res, await updateAppearanceForActor(actor, username, req.body || {}));
    }
  }

  if (segments[0] === 'analytics' && segments.length === 1 && method === 'GET') {
    if (!requireScope('analytics:read')) return;
    const to = req.query?.to ? new Date(String(req.query.to)) : new Date();
    const from = req.query?.from ? new Date(String(req.query.from)) : new Date(to.getTime() - 30 * 24 * 60 * 60 * 1000);
    const data = await dbGetAnalytics(username, from, to, true);
    return res.status(200).json({ ok: true, data: data || {} });
  }

  if (segments[0] === 'revisions') {
    if (segments.length === 1 && method === 'GET') {
      if (!requireScope('revisions:read')) return;
      return sendResult(res, await listRevisions(actor, username, { limit: Number(req.query?.limit) || 25, offset: Number(req.query?.offset) || 0 }));
    }
    if (segments.length === 3 && segments[2] === 'restore' && method === 'POST') {
      if (!requireScope('revisions:write')) return;
      return sendResult(res, await restoreRevision(actor, username, segments[1]));
    }
  }

  if (segments[0] === 'audit' && segments.length === 1 && method === 'GET') {
    if (!requireScope('revisions:read')) return;
    return sendResult(res, await listAuditLog(actor, username, { limit: Number(req.query?.limit) || 25, offset: Number(req.query?.offset) || 0 }));
  }

  if (segments[0] === 'snapshots') {
    if (segments.length === 1 && method === 'GET') {
      if (!requireScope('snapshots:read')) return;
      return sendResult(res, await listNamedSnapshots(actor, username, { limit: Number(req.query?.limit) || 25 }));
    }
    if (segments.length === 1 && method === 'POST') {
      if (!requireScope('snapshots:write')) return;
      return sendResult(res, await createNamedSnapshot(actor, username, req.body || {}), 201);
    }
    if (segments.length === 2 && method === 'DELETE') {
      if (!requireScope('snapshots:write')) return;
      return sendResult(res, await deleteNamedSnapshot(actor, username, segments[1]));
    }
    if (segments.length === 3 && segments[2] === 'restore' && method === 'POST') {
      if (!requireScope('snapshots:write')) return;
      return sendResult(res, await restoreNamedSnapshot(actor, username, segments[1]));
    }
  }

  if (segments[0] === 'webhooks') {
    if (!requireScope('webhooks:manage')) return;
    if (segments.length === 1 && method === 'GET') {
      return sendResult(res, await listWebhooksForActor(actor));
    }
    if (segments.length === 1 && method === 'POST') {
      return sendResult(res, await createWebhook(actor, username, req.body || {}), 201);
    }
    if (segments.length === 2 && method === 'DELETE') {
      return sendResult(res, await deleteWebhookForActor(actor, username, segments[1]));
    }
    if (segments.length === 3 && segments[2] === 'test' && method === 'POST') {
      return sendResult(res, await sendTestWebhook(actor, segments[1]));
    }
    if (segments.length === 3 && segments[2] === 'deliveries' && method === 'GET') {
      return sendResult(res, await listWebhookDeliveriesForActor(actor, segments[1], Number(req.query?.limit) || 25));
    }
  }

  return res.status(404).json({ error: 'not_found', message: `Unknown API v1 endpoint: ${method} /${segments.join('/')}` });
}
