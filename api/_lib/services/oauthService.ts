import crypto from 'node:crypto';
import {
  generateOpaqueId,
  hashSecretToken,
  storeFindOAuthTokenByHash,
  storeGetMcpClientById,
  storeGetMcpClientByUserAndClientId,
  storeGetRegisteredOAuthApp,
  storeListMcpClientsByUser,
  storeRevokeOAuthTokensForClient,
  storeSaveOAuthToken,
  storeSaveRegisteredOAuthApp,
  storeUpdateOAuthToken,
  storeUpsertMcpClient,
} from './platformStore.ts';
import { assertServiceOwnership, recordAuditEvent } from './revisionsService.ts';
import type {
  McpCapability,
  McpClientRecord,
  PermissionLevel,
  ServiceActorContext,
  ServiceResult,
} from './types.ts';
import { ALL_MCP_CAPABILITIES, DEFAULT_MCP_PERMISSIONS } from './types.ts';

const AUTH_CODE_TTL_MS = 10 * 60 * 1000; // 10 min
const ACCESS_TOKEN_TTL_MS = 60 * 60 * 1000; // 1 hour
const REFRESH_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const VALID_PERMISSION_LEVELS = new Set<PermissionLevel>(['off', 'read', 'ask', 'allow']);

function generateRawToken(prefix: string): string {
  return `${prefix}${crypto.randomBytes(32).toString('base64url')}`;
}

export function computePkceS256(codeVerifier: string): string {
  return crypto.createHash('sha256').update(codeVerifier, 'utf8').digest('base64url');
}

function timingSafeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

const ALLOWED_DESKTOP_REDIRECT_SCHEMES = new Set([
  'cursor:',
  'vscode:',
  'vscode-insiders:',
  'claude:',
  'raycast:',
]);

export function isValidRedirectUri(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === 'https:') return true;
    // Allow loopback HTTP for desktop MCP clients (Claude Desktop, Cursor, local CLI)
    if (
      parsed.protocol === 'http:' &&
      (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost' || parsed.hostname === '[::1]')
    ) {
      return true;
    }
    if (ALLOWED_DESKTOP_REDIRECT_SCHEMES.has(parsed.protocol)) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function sanitizePermissionsMap(
  raw?: Partial<Record<string, unknown>>
): Record<McpCapability, PermissionLevel> {
  const result: Record<McpCapability, PermissionLevel> = { ...DEFAULT_MCP_PERMISSIONS };
  if (!raw || typeof raw !== 'object') return result;
  for (const cap of ALL_MCP_CAPABILITIES) {
    const val = raw[cap];
    if (typeof val === 'string' && VALID_PERMISSION_LEVELS.has(val as PermissionLevel)) {
      result[cap] = val as PermissionLevel;
    }
  }
  return result;
}

export function getAuthorizationServerMetadata(origin: string) {
  const cleanOrigin = origin.replace(/\/+$/, '');
  return {
    issuer: cleanOrigin,
    authorization_endpoint: `${cleanOrigin}/oauth/consent`,
    token_endpoint: `${cleanOrigin}/oauth/token`,
    registration_endpoint: `${cleanOrigin}/oauth/register`,
    revocation_endpoint: `${cleanOrigin}/oauth/revoke`,
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    token_endpoint_auth_methods_supported: ['none'],
    code_challenge_methods_supported: ['S256'],
    scopes_supported: ['mcp:read', 'mcp:write', 'offline_access'],
  };
}

export function getProtectedResourceMetadata(origin: string, resourcePath = '/mcp') {
  const cleanOrigin = origin.replace(/\/+$/, '');
  const cleanPath = resourcePath.startsWith('/') ? resourcePath : `/${resourcePath}`;
  return {
    resource: `${cleanOrigin}${cleanPath}`,
    authorization_servers: [cleanOrigin],
    bearer_methods_supported: ['header'],
    scopes_supported: ['mcp:read', 'mcp:write', 'offline_access'],
  };
}

export async function registerDynamicOAuthClient(input: {
  client_name?: string;
  redirect_uris?: unknown;
  grant_types?: unknown;
  response_types?: unknown;
  scope?: string;
  client_uri?: string;
}): Promise<ServiceResult<{
  client_id: string;
  client_id_issued_at: number;
  client_name: string;
  redirect_uris: string[];
  grant_types: string[];
  response_types: string[];
  token_endpoint_auth_method: 'none';
  scope: string;
}>> {
  const clientName = String(input?.client_name || 'AI Assistant').trim().slice(0, 100) || 'AI Assistant';
  if (!Array.isArray(input?.redirect_uris) || input.redirect_uris.length === 0) {
    return {
      ok: false,
      status: 400,
      error: 'validation_error',
      message: 'redirect_uris must be a non-empty array of HTTPS, localhost, or desktop app callback URLs.',
    };
  }
  const cleanUris: string[] = [];
  for (const raw of input.redirect_uris.slice(0, 10)) {
    const uri = String(raw || '').trim();
    if (!isValidRedirectUri(uri)) {
      return {
        ok: false,
        status: 400,
        error: 'validation_error',
        message: `Invalid redirect_uri: ${uri}. Must use https://, http://localhost, or an allowed desktop callback scheme.`,
      };
    }
    cleanUris.push(uri);
  }

  const scope = String(input?.scope || 'mcp:read mcp:write offline_access').trim().slice(0, 256) || 'mcp:read mcp:write offline_access';
  const clientId = generateOpaqueId('iveo_cli');
  const nowSec = Math.floor(Date.now() / 1000);
  await storeSaveRegisteredOAuthApp({
    clientId,
    clientName,
    redirectUris: cleanUris,
    createdAt: new Date().toISOString(),
  });

  return {
    ok: true,
    data: {
      client_id: clientId,
      client_id_issued_at: nowSec,
      client_name: clientName,
      redirect_uris: cleanUris,
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
      scope,
    },
  };
}

export async function resolveOAuthClientInfo(clientId: string, redirectUri?: string) {
  const cleanClientId = String(clientId || '').trim();
  if (!cleanClientId) {
    return { ok: false as const, status: 400, error: 'invalid_client', message: 'client_id is required.' };
  }
  const registered = await storeGetRegisteredOAuthApp(cleanClientId);
  if (registered) {
    if (redirectUri && !registered.redirectUris.includes(redirectUri)) {
      return { ok: false as const, status: 400, error: 'invalid_redirect_uri', message: 'redirect_uri is not registered for this client.' };
    }
    return {
      ok: true as const,
      clientId: registered.clientId,
      clientName: registered.clientName,
      redirectUris: registered.redirectUris,
      registered: true,
    };
  }

  // Allow well-known self-described clients (for manual testing / local MCP clients) only with valid redirect_uri
  if (redirectUri && !isValidRedirectUri(redirectUri)) {
    return { ok: false as const, status: 400, error: 'invalid_redirect_uri', message: 'Invalid redirect_uri.' };
  }
  return {
    ok: true as const,
    clientId: cleanClientId,
    clientName: cleanClientId.slice(0, 48),
    redirectUris: redirectUri ? [redirectUri] : [],
    registered: false,
  };
}

export async function createAuthorizationCode(params: {
  actor: ServiceActorContext;
  username: string;
  clientId: string;
  clientName?: string;
  redirectUri: string;
  scope?: string;
  codeChallenge: string;
  codeChallengeMethod: string;
  permissions?: Partial<Record<string, unknown>>;
}): Promise<ServiceResult<{ code: string; redirectUrl: string; client: McpClientRecord }>> {
  const auth = await assertServiceOwnership(params.actor, params.username);
  if (!auth.ok) return auth;

  if (!params.codeChallenge || params.codeChallenge.length < 32 || params.codeChallengeMethod !== 'S256') {
    return {
      ok: false,
      status: 400,
      error: 'validation_error',
      message: 'PKCE with code_challenge_method=S256 is required.',
    };
  }
  if (!isValidRedirectUri(params.redirectUri)) {
    return {
      ok: false,
      status: 400,
      error: 'validation_error',
      message: 'Invalid redirect_uri.',
    };
  }

  const clientInfo = await resolveOAuthClientInfo(params.clientId, params.redirectUri);
  if (!clientInfo.ok) {
    return { ok: false, status: clientInfo.status, error: 'validation_error', message: clientInfo.message };
  }

  const existingClient = await storeGetMcpClientByUserAndClientId(params.actor.userId, clientInfo.clientId);
  const nowIso = new Date().toISOString();
  const permissions = sanitizePermissionsMap(params.permissions);
  const clientRecord: McpClientRecord = {
    id: existingClient?.id || generateOpaqueId('mcl'),
    userId: params.actor.userId,
    username: auth.username,
    clientId: clientInfo.clientId,
    clientName: (params.clientName || clientInfo.clientName || 'AI Assistant').trim().slice(0, 100),
    redirectUris: Array.from(new Set([...(existingClient?.redirectUris || []), params.redirectUri])),
    status: 'active',
    permissions,
    lastUsedAt: existingClient?.lastUsedAt || null,
    createdAt: existingClient?.createdAt || nowIso,
    revokedAt: null,
  };
  await storeUpsertMcpClient(clientRecord);

  const rawCode = generateRawToken('iveo_code_');
  const codeHash = hashSecretToken(rawCode);
  const scope = String(params.scope || 'mcp:read mcp:write offline_access').trim().slice(0, 256);

  await storeSaveOAuthToken({
    id: generateOpaqueId('oat'),
    userId: params.actor.userId,
    username: auth.username,
    clientId: clientRecord.clientId,
    tokenType: 'auth_code',
    tokenHash: codeHash,
    scope,
    codeChallenge: params.codeChallenge,
    codeChallengeMethod: 'S256',
    redirectUri: params.redirectUri,
    expiresAt: new Date(Date.now() + AUTH_CODE_TTL_MS).toISOString(),
    consumedAt: null,
    revokedAt: null,
    createdAt: nowIso,
  });

  await recordAuditEvent({
    actor: { ...params.actor, source: 'oauth' },
    username: auth.username,
    action: 'oauth.authorize',
    targetType: 'mcp_client',
    targetId: clientRecord.id,
    status: 'success',
    metadata: { clientName: clientRecord.clientName, scope, permissions },
  });

  const redirect = new URL(params.redirectUri);
  redirect.searchParams.set('code', rawCode);
  return {
    ok: true,
    data: {
      code: rawCode,
      redirectUrl: redirect.toString(),
      client: clientRecord,
    },
  };
}

export async function issueTokenPair(params: {
  userId: string;
  username: string;
  clientId: string;
  scope: string;
}) {
  const nowIso = new Date().toISOString();
  const rawAccess = generateRawToken('iveo_mcp_at_');
  const rawRefresh = generateRawToken('iveo_mcp_rt_');

  await storeSaveOAuthToken({
    id: generateOpaqueId('oat'),
    userId: params.userId,
    username: params.username,
    clientId: params.clientId,
    tokenType: 'access',
    tokenHash: hashSecretToken(rawAccess),
    scope: params.scope,
    codeChallenge: null,
    codeChallengeMethod: null,
    redirectUri: null,
    expiresAt: new Date(Date.now() + ACCESS_TOKEN_TTL_MS).toISOString(),
    consumedAt: null,
    revokedAt: null,
    createdAt: nowIso,
  });

  await storeSaveOAuthToken({
    id: generateOpaqueId('oat'),
    userId: params.userId,
    username: params.username,
    clientId: params.clientId,
    tokenType: 'refresh',
    tokenHash: hashSecretToken(rawRefresh),
    scope: params.scope,
    codeChallenge: null,
    codeChallengeMethod: null,
    redirectUri: null,
    expiresAt: new Date(Date.now() + REFRESH_TOKEN_TTL_MS).toISOString(),
    consumedAt: null,
    revokedAt: null,
    createdAt: nowIso,
  });

  return {
    access_token: rawAccess,
    token_type: 'Bearer',
    expires_in: Math.floor(ACCESS_TOKEN_TTL_MS / 1000),
    refresh_token: rawRefresh,
    scope: params.scope,
  };
}

export async function exchangeAuthorizationCode(params: {
  code: string;
  codeVerifier: string;
  redirectUri: string;
  clientId?: string;
}): Promise<ServiceResult<ReturnType<typeof issueTokenPair> extends Promise<infer R> ? R : never>> {
  const rawCode = String(params.code || '').trim();
  const verifier = String(params.codeVerifier || '').trim();
  if (!rawCode || !verifier) {
    return { ok: false, status: 400, error: 'validation_error', message: 'code and code_verifier are required.' };
  }

  const codeHash = hashSecretToken(rawCode);
  const record = await storeFindOAuthTokenByHash(codeHash);
  if (!record || record.tokenType !== 'auth_code') {
    return { ok: false, status: 400, error: 'unauthorized', message: 'Invalid authorization code.' };
  }
  if (record.consumedAt || record.revokedAt) {
    return { ok: false, status: 400, error: 'unauthorized', message: 'Authorization code has already been used or revoked.' };
  }
  if (new Date(record.expiresAt).getTime() <= Date.now()) {
    return { ok: false, status: 400, error: 'unauthorized', message: 'Authorization code expired.' };
  }
  if (params.clientId && params.clientId !== record.clientId) {
    return { ok: false, status: 400, error: 'unauthorized', message: 'client_id mismatch.' };
  }
  if (params.redirectUri && record.redirectUri && params.redirectUri !== record.redirectUri) {
    return { ok: false, status: 400, error: 'unauthorized', message: 'redirect_uri mismatch.' };
  }
  if (!record.codeChallenge || record.codeChallengeMethod !== 'S256') {
    return { ok: false, status: 400, error: 'unauthorized', message: 'Missing PKCE S256 challenge.' };
  }

  const computed = computePkceS256(verifier);
  if (!timingSafeStringEqual(computed, record.codeChallenge)) {
    return { ok: false, status: 400, error: 'unauthorized', message: 'PKCE verification failed.' };
  }

  // Mark code consumed (single-use)
  await storeUpdateOAuthToken(codeHash, { consumedAt: new Date().toISOString() });

  const pair = await issueTokenPair({
    userId: record.userId,
    username: record.username,
    clientId: record.clientId,
    scope: record.scope,
  });
  return { ok: true, data: pair };
}

export async function refreshOAuthToken(params: {
  refreshToken: string;
  clientId?: string;
}): Promise<ServiceResult<ReturnType<typeof issueTokenPair> extends Promise<infer R> ? R : never>> {
  const raw = String(params.refreshToken || '').trim();
  if (!raw) {
    return { ok: false, status: 400, error: 'validation_error', message: 'refresh_token is required.' };
  }
  const hash = hashSecretToken(raw);
  const record = await storeFindOAuthTokenByHash(hash);
  if (!record || record.tokenType !== 'refresh' || record.consumedAt || record.revokedAt) {
    return { ok: false, status: 401, error: 'unauthorized', message: 'Invalid refresh token.' };
  }
  if (new Date(record.expiresAt).getTime() <= Date.now()) {
    return { ok: false, status: 401, error: 'unauthorized', message: 'Refresh token expired.' };
  }
  if (params.clientId && params.clientId !== record.clientId) {
    return { ok: false, status: 401, error: 'unauthorized', message: 'client_id mismatch.' };
  }

  const client = await storeGetMcpClientByUserAndClientId(record.userId, record.clientId);
  if (!client || client.status !== 'active') {
    return { ok: false, status: 401, error: 'unauthorized', message: 'MCP client has been revoked.' };
  }

  // Rotate refresh token
  const nowIso = new Date().toISOString();
  await storeUpdateOAuthToken(hash, { consumedAt: nowIso, revokedAt: nowIso });

  const pair = await issueTokenPair({
    userId: record.userId,
    username: record.username,
    clientId: record.clientId,
    scope: record.scope,
  });
  return { ok: true, data: pair };
}

export async function revokeOAuthToken(rawToken: string): Promise<boolean> {
  const clean = String(rawToken || '').trim();
  if (!clean) return false;
  const hash = hashSecretToken(clean);
  return storeUpdateOAuthToken(hash, { revokedAt: new Date().toISOString() });
}

export async function authenticateOAuthBearer(
  authorizationHeader: string | undefined | null
): Promise<{ ok: true; actor: ServiceActorContext; username: string; client: McpClientRecord } | { ok: false; status: number; message: string }> {
  const header = String(authorizationHeader || '').trim();
  if (!header.toLowerCase().startsWith('bearer ')) {
    return { ok: false, status: 401, message: 'Missing Bearer OAuth token.' };
  }
  const rawToken = header.slice(7).trim();
  if (!rawToken) {
    return { ok: false, status: 401, message: 'Empty Bearer OAuth token.' };
  }
  const record = await storeFindOAuthTokenByHash(hashSecretToken(rawToken));
  if (!record || record.tokenType !== 'access' || record.revokedAt) {
    return { ok: false, status: 401, message: 'Invalid or revoked access token.' };
  }
  if (new Date(record.expiresAt).getTime() <= Date.now()) {
    return { ok: false, status: 401, message: 'Access token expired.' };
  }

  const client = await storeGetMcpClientByUserAndClientId(record.userId, record.clientId);
  if (!client || client.status !== 'active') {
    return { ok: false, status: 401, message: 'Connected AI assistant has been revoked.' };
  }

  const nowIso = new Date().toISOString();
  await storeUpsertMcpClient({ ...client, lastUsedAt: nowIso });

  return {
    ok: true,
    username: record.username,
    client: { ...client, lastUsedAt: nowIso },
    actor: {
      userId: record.userId,
      email: null,
      emailVerified: false,
      source: 'mcp',
      actorId: client.id,
      actorLabel: client.clientName,
      scopes: record.scope.split(/\s+/).filter(Boolean),
      clientId: client.clientId,
    },
  };
}

export async function listMcpClientsForActor(
  actor: ServiceActorContext
): Promise<ServiceResult<McpClientRecord[]>> {
  if (!actor?.userId) {
    return { ok: false, status: 401, error: 'unauthorized', message: 'Authentication required.' };
  }
  const clients = await storeListMcpClientsByUser(actor.userId);
  return { ok: true, data: clients };
}

export async function updateMcpClientPermissions(
  actor: ServiceActorContext,
  clientRecordId: string,
  permissionsPatch: Partial<Record<string, unknown>>
): Promise<ServiceResult<McpClientRecord>> {
  if (!actor?.userId) {
    return { ok: false, status: 401, error: 'unauthorized', message: 'Authentication required.' };
  }
  const existing = await storeGetMcpClientById(actor.userId, clientRecordId);
  if (!existing) {
    return { ok: false, status: 404, error: 'not_found', message: 'Connected assistant not found.' };
  }
  const mergedPermissions = sanitizePermissionsMap({ ...existing.permissions, ...permissionsPatch });
  const updated = await storeUpsertMcpClient({ ...existing, permissions: mergedPermissions });

  await recordAuditEvent({
    actor,
    username: existing.username,
    action: 'mcp_client.permissions_update',
    targetType: 'mcp_client',
    targetId: existing.id,
    status: 'success',
    metadata: { clientName: existing.clientName, permissions: mergedPermissions },
  });

  return { ok: true, data: updated };
}

export async function revokeMcpClient(
  actor: ServiceActorContext,
  clientRecordId: string
): Promise<ServiceResult<{ revokedId: string; revokedTokens: number }>> {
  if (!actor?.userId) {
    return { ok: false, status: 401, error: 'unauthorized', message: 'Authentication required.' };
  }
  const existing = await storeGetMcpClientById(actor.userId, clientRecordId);
  if (!existing) {
    return { ok: false, status: 404, error: 'not_found', message: 'Connected assistant not found.' };
  }
  const nowIso = new Date().toISOString();
  await storeUpsertMcpClient({ ...existing, status: 'revoked', revokedAt: nowIso });
  const revokedTokens = await storeRevokeOAuthTokensForClient(actor.userId, existing.clientId);

  await recordAuditEvent({
    actor,
    username: existing.username,
    action: 'mcp_client.revoke',
    targetType: 'mcp_client',
    targetId: existing.id,
    status: 'success',
    metadata: { clientName: existing.clientName, revokedTokens },
  });

  return { ok: true, data: { revokedId: existing.id, revokedTokens } };
}
