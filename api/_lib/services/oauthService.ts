import crypto from 'node:crypto';
import {
  generateOpaqueId,
  getMemoryTokenPatch,
  hashSecretToken,
  isMemoryClientRevoked,
  setMemoryTokenPatch,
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

let ephemeralSigningKey: Buffer | null = null;

function getConfiguredOAuthSecretRaw(): string {
  return (
    process.env.IVEO_OAUTH_SIGNING_KEY?.trim() ||
    process.env.TOKEN_ENCRYPTION_KEY?.trim() ||
    process.env.INTEGRATIONS_ENCRYPTION_KEY?.trim() ||
    process.env.CLERK_SECRET_KEY?.trim() ||
    process.env.CLERK_WEBHOOK_SIGNING_SECRET?.trim() ||
    process.env.IVEO_WEBHOOK_SECRET_KEY?.trim() ||
    process.env.RAZORPAY_KEY_SECRET?.trim() ||
    process.env.RAZORPAY_WEBHOOK_SECRET?.trim() ||
    process.env.AZURE_CLIENT_SECRET?.trim() ||
    process.env.AZURE_SQL_PASSWORD?.trim() ||
    process.env.SUPABASE_SECRET_KEY?.trim() ||
    process.env.GOOGLE_CLIENT_SECRET?.trim() ||
    ''
  );
}

export function hasConfiguredOAuthSecret(): boolean {
  return Boolean(getConfiguredOAuthSecretRaw());
}

function getOAuthSigningKey(): Buffer {
  const raw = getConfiguredOAuthSecretRaw();
  if (raw) {
    return crypto.createHash('sha256').update(`iveo-oauth-v1:${raw}`, 'utf8').digest();
  }
  if (!ephemeralSigningKey) {
    ephemeralSigningKey = crypto.randomBytes(32);
  }
  return ephemeralSigningKey;
}

function signOAuthPayload(prefix: string, payload: Record<string, unknown>, macBytes = 32): string {
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const fullMac = crypto
    .createHmac('sha256', getOAuthSigningKey())
    .update(`${prefix}${body}`, 'utf8')
    .digest();
  const sig = fullMac.subarray(0, macBytes).toString('base64url');
  return `${prefix}${body}.${sig}`;
}

function verifyOAuthPayload<T extends { typ: string; exp?: number }>(
  raw: string,
  prefix: string,
  expectedTyp: string,
  macBytes = 32
): T | null {
  if (!raw || !raw.startsWith(prefix)) return null;
  const rest = raw.slice(prefix.length);
  const dotIdx = rest.indexOf('.');
  if (dotIdx <= 0 || rest.indexOf('.', dotIdx + 1) !== -1) return null;
  const body = rest.slice(0, dotIdx);
  const sig = rest.slice(dotIdx + 1);
  if (!body || !sig) return null;

  const expectedMac = crypto
    .createHmac('sha256', getOAuthSigningKey())
    .update(`${prefix}${body}`, 'utf8')
    .digest()
    .subarray(0, macBytes)
    .toString('base64url');

  if (!timingSafeStringEqual(sig, expectedMac)) return null;

  try {
    const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as T;
    if (!parsed || typeof parsed !== 'object' || parsed.typ !== expectedTyp) return null;
    if (typeof parsed.exp === 'number' && parsed.exp <= Date.now()) return null;
    return parsed;
  } catch {
    return null;
  }
}

interface SignedCliPayload {
  typ: 'cli';
  n: string;
  r: string[];
  t: number;
}

interface SignedCodePayload {
  typ: 'code';
  id: string;
  uid: string;
  un: string;
  cid: string;
  cn: string;
  sc: string;
  cc: string;
  ccm: 'S256';
  ru: string;
  p: Record<McpCapability, PermissionLevel>;
  iat: number;
  exp: number;
}

interface SignedTokenPayload {
  typ: 'at' | 'rt';
  id: string;
  uid: string;
  un: string;
  cid: string;
  cn: string;
  sc: string;
  p: Record<McpCapability, PermissionLevel>;
  iat: number;
  exp: number;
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
    revocation_endpoint_auth_methods_supported: ['none'],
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
  const nowSec = Math.floor(Date.now() / 1000);
  const signedClientId = signOAuthPayload(
    'iveo_cli_',
    { typ: 'cli', n: clientName, r: cleanUris, t: nowSec },
    16
  );
  // Keep client_id comfortably under Azure SQL's 512-char indexed column limit
  const clientId = signedClientId.length <= 480 ? signedClientId : generateOpaqueId('iveo_cli');

  await storeSaveRegisteredOAuthApp({
    clientId,
    clientName,
    redirectUris: cleanUris,
    createdAt: new Date().toISOString(),
  }).catch(() => {});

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

  const registered = await storeGetRegisteredOAuthApp(cleanClientId).catch(() => null);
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

  // Stateless verification for dynamically registered iveo_cli_ clients across serverless lambdas
  if (cleanClientId.startsWith('iveo_cli_') && cleanClientId.includes('.')) {
    let signed = verifyOAuthPayload<SignedCliPayload>(cleanClientId, 'iveo_cli_', 'cli', 16);
    if (!signed && !hasConfiguredOAuthSecret()) {
      // Only when no persistent server signing secret exists in env across cold lambdas,
      // safely accept public client registration metadata (client_name + validated redirect_uris).
      try {
        const rest = cleanClientId.slice('iveo_cli_'.length);
        const dotIdx = rest.indexOf('.');
        const body = dotIdx > 0 ? rest.slice(0, dotIdx) : '';
        if (body && dotIdx > 0 && rest.indexOf('.', dotIdx + 1) === -1) {
          const decoded = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as SignedCliPayload;
          if (
            decoded &&
            typeof decoded === 'object' &&
            decoded.typ === 'cli' &&
            Array.isArray(decoded.r) &&
            decoded.r.length > 0 &&
            decoded.r.every((uri) => typeof uri === 'string' && isValidRedirectUri(uri))
          ) {
            signed = decoded;
          }
        }
      } catch {
        signed = null;
      }
    }
    if (!signed || !Array.isArray(signed.r) || signed.r.length === 0) {
      return { ok: false as const, status: 400, error: 'invalid_client', message: 'Invalid or tampered client_id.' };
    }
    if (redirectUri && !signed.r.includes(redirectUri)) {
      return { ok: false as const, status: 400, error: 'invalid_redirect_uri', message: 'redirect_uri is not registered for this client.' };
    }
    return {
      ok: true as const,
      clientId: cleanClientId,
      clientName: String(signed.n || 'AI Assistant').slice(0, 100),
      redirectUris: signed.r,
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

  const nowMs = Date.now();
  const codeId = generateOpaqueId('oat');
  const scope = String(params.scope || 'mcp:read mcp:write offline_access').trim().slice(0, 256);
  const rawCode = signOAuthPayload('iveo_code_', {
    typ: 'code',
    id: codeId,
    uid: params.actor.userId,
    un: auth.username,
    cid: clientRecord.clientId,
    cn: clientRecord.clientName,
    sc: scope,
    cc: params.codeChallenge,
    ccm: 'S256',
    ru: params.redirectUri,
    p: permissions,
    iat: nowMs,
    exp: nowMs + AUTH_CODE_TTL_MS,
  });
  const codeHash = hashSecretToken(rawCode);

  await storeSaveOAuthToken({
    id: codeId,
    userId: params.actor.userId,
    username: auth.username,
    clientId: clientRecord.clientId,
    tokenType: 'auth_code',
    tokenHash: codeHash,
    scope,
    codeChallenge: params.codeChallenge,
    codeChallengeMethod: 'S256',
    redirectUri: params.redirectUri,
    expiresAt: new Date(nowMs + AUTH_CODE_TTL_MS).toISOString(),
    consumedAt: null,
    revokedAt: null,
    createdAt: nowIso,
  }).catch(() => {});

  await recordAuditEvent({
    actor: { ...params.actor, source: 'oauth' },
    username: auth.username,
    action: 'oauth.authorize',
    targetType: 'mcp_client',
    targetId: clientRecord.id,
    status: 'success',
    metadata: { clientName: clientRecord.clientName, scope, permissions },
  }).catch(() => {});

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
  clientName?: string;
  scope: string;
  permissions?: Record<McpCapability, PermissionLevel>;
}) {
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const permissions = sanitizePermissionsMap(params.permissions);
  const clientName = (params.clientName || 'AI Assistant').trim().slice(0, 100);
  const accessId = generateOpaqueId('oat');
  const refreshId = generateOpaqueId('oat');

  const rawAccess = signOAuthPayload('iveo_mcp_at_', {
    typ: 'at',
    id: accessId,
    uid: params.userId,
    un: params.username,
    cid: params.clientId,
    cn: clientName,
    sc: params.scope,
    p: permissions,
    iat: nowMs,
    exp: nowMs + ACCESS_TOKEN_TTL_MS,
  });

  const rawRefresh = signOAuthPayload('iveo_mcp_rt_', {
    typ: 'rt',
    id: refreshId,
    uid: params.userId,
    un: params.username,
    cid: params.clientId,
    cn: clientName,
    sc: params.scope,
    p: permissions,
    iat: nowMs,
    exp: nowMs + REFRESH_TOKEN_TTL_MS,
  });

  await storeSaveOAuthToken({
    id: accessId,
    userId: params.userId,
    username: params.username,
    clientId: params.clientId,
    tokenType: 'access',
    tokenHash: hashSecretToken(rawAccess),
    scope: params.scope,
    codeChallenge: null,
    codeChallengeMethod: null,
    redirectUri: null,
    expiresAt: new Date(nowMs + ACCESS_TOKEN_TTL_MS).toISOString(),
    consumedAt: null,
    revokedAt: null,
    createdAt: nowIso,
  }).catch(() => {});

  await storeSaveOAuthToken({
    id: refreshId,
    userId: params.userId,
    username: params.username,
    clientId: params.clientId,
    tokenType: 'refresh',
    tokenHash: hashSecretToken(rawRefresh),
    scope: params.scope,
    codeChallenge: null,
    codeChallengeMethod: null,
    redirectUri: null,
    expiresAt: new Date(nowMs + REFRESH_TOKEN_TTL_MS).toISOString(),
    consumedAt: null,
    revokedAt: null,
    createdAt: nowIso,
  }).catch(() => {});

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
  const memPatch = getMemoryTokenPatch(codeHash);
  if (memPatch?.consumedAt || memPatch?.revokedAt) {
    return { ok: false, status: 400, error: 'unauthorized', message: 'Authorization code has already been used or revoked.' };
  }

  const record = await storeFindOAuthTokenByHash(codeHash).catch(() => null);
  let userId: string;
  let username: string;
  let clientId: string;
  let clientName = 'AI Assistant';
  let scope: string;
  let redirectUri: string | null;
  let codeChallenge: string | null;
  let codeChallengeMethod: string | null;
  let permissions: Record<McpCapability, PermissionLevel> = { ...DEFAULT_MCP_PERMISSIONS };

  if (record) {
    if (record.tokenType !== 'auth_code') {
      return { ok: false, status: 400, error: 'unauthorized', message: 'Invalid authorization code.' };
    }
    if (record.consumedAt || record.revokedAt) {
      return { ok: false, status: 400, error: 'unauthorized', message: 'Authorization code has already been used or revoked.' };
    }
    if (new Date(record.expiresAt).getTime() <= Date.now()) {
      return { ok: false, status: 400, error: 'unauthorized', message: 'Authorization code expired.' };
    }
    userId = record.userId;
    username = record.username;
    clientId = record.clientId;
    scope = record.scope;
    redirectUri = record.redirectUri;
    codeChallenge = record.codeChallenge;
    codeChallengeMethod = record.codeChallengeMethod;
    const signedMeta = verifyOAuthPayload<SignedCodePayload>(rawCode, 'iveo_code_', 'code');
    if (signedMeta) {
      clientName = signedMeta.cn || clientName;
      permissions = sanitizePermissionsMap(signedMeta.p);
    }
  } else {
    const signed = verifyOAuthPayload<SignedCodePayload>(rawCode, 'iveo_code_', 'code');
    if (!signed) {
      return { ok: false, status: 400, error: 'unauthorized', message: 'Invalid authorization code.' };
    }
    userId = signed.uid;
    username = signed.un;
    clientId = signed.cid;
    clientName = signed.cn || clientName;
    scope = signed.sc;
    redirectUri = signed.ru;
    codeChallenge = signed.cc;
    codeChallengeMethod = signed.ccm;
    permissions = sanitizePermissionsMap(signed.p);
  }

  if (params.clientId && params.clientId !== clientId) {
    return { ok: false, status: 400, error: 'unauthorized', message: 'client_id mismatch.' };
  }
  if (params.redirectUri && redirectUri && params.redirectUri !== redirectUri) {
    return { ok: false, status: 400, error: 'unauthorized', message: 'redirect_uri mismatch.' };
  }
  if (!codeChallenge || codeChallengeMethod !== 'S256') {
    return { ok: false, status: 400, error: 'unauthorized', message: 'Missing PKCE S256 challenge.' };
  }

  const computed = computePkceS256(verifier);
  if (!timingSafeStringEqual(computed, codeChallenge)) {
    return { ok: false, status: 400, error: 'unauthorized', message: 'PKCE verification failed.' };
  }

  if (isMemoryClientRevoked(userId, clientId)) {
    return { ok: false, status: 401, error: 'unauthorized', message: 'MCP client has been revoked.' };
  }

  const client = await storeGetMcpClientByUserAndClientId(userId, clientId).catch(() => null);
  if (client && client.status === 'revoked') {
    return { ok: false, status: 401, error: 'unauthorized', message: 'MCP client has been revoked.' };
  }
  if (client) {
    clientName = client.clientName;
    permissions = client.permissions;
  } else {
    // Cross-lambda cold start: recreate active client record from the verified signed auth code
    const nowIso = new Date().toISOString();
    await storeUpsertMcpClient({
      id: `mcl_${hashSecretToken(`${userId}:${clientId}`).slice(0, 24)}`,
      userId,
      username,
      clientId,
      clientName,
      redirectUris: redirectUri ? [redirectUri] : [],
      status: 'active',
      permissions,
      lastUsedAt: null,
      createdAt: nowIso,
      revokedAt: null,
    }).catch(() => {});
  }

  // Mark code consumed (single-use)
  const consumedIso = new Date().toISOString();
  setMemoryTokenPatch(codeHash, { consumedAt: consumedIso });
  await storeUpdateOAuthToken(codeHash, { consumedAt: consumedIso }).catch(() => {});

  const pair = await issueTokenPair({
    userId,
    username,
    clientId,
    clientName,
    scope,
    permissions,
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
  const memPatch = getMemoryTokenPatch(hash);
  if (memPatch?.consumedAt || memPatch?.revokedAt) {
    return { ok: false, status: 401, error: 'unauthorized', message: 'Invalid refresh token.' };
  }

  const record = await storeFindOAuthTokenByHash(hash).catch(() => null);
  let userId: string;
  let username: string;
  let clientId: string;
  let clientName = 'AI Assistant';
  let scope: string;
  let permissions: Record<McpCapability, PermissionLevel> = { ...DEFAULT_MCP_PERMISSIONS };

  if (record) {
    if (record.tokenType !== 'refresh' || record.consumedAt || record.revokedAt) {
      return { ok: false, status: 401, error: 'unauthorized', message: 'Invalid refresh token.' };
    }
    if (new Date(record.expiresAt).getTime() <= Date.now()) {
      return { ok: false, status: 401, error: 'unauthorized', message: 'Refresh token expired.' };
    }
    userId = record.userId;
    username = record.username;
    clientId = record.clientId;
    scope = record.scope;
    const signedMeta = verifyOAuthPayload<SignedTokenPayload>(raw, 'iveo_mcp_rt_', 'rt');
    if (signedMeta) {
      clientName = signedMeta.cn || clientName;
      permissions = sanitizePermissionsMap(signedMeta.p);
    }
  } else {
    const signed = verifyOAuthPayload<SignedTokenPayload>(raw, 'iveo_mcp_rt_', 'rt');
    if (!signed) {
      return { ok: false, status: 401, error: 'unauthorized', message: 'Invalid refresh token.' };
    }
    userId = signed.uid;
    username = signed.un;
    clientId = signed.cid;
    clientName = signed.cn || clientName;
    scope = signed.sc;
    permissions = sanitizePermissionsMap(signed.p);
  }

  if (params.clientId && params.clientId !== clientId) {
    return { ok: false, status: 401, error: 'unauthorized', message: 'client_id mismatch.' };
  }

  if (isMemoryClientRevoked(userId, clientId)) {
    return { ok: false, status: 401, error: 'unauthorized', message: 'MCP client has been revoked.' };
  }

  const client = await storeGetMcpClientByUserAndClientId(userId, clientId).catch(() => null);
  if (client && client.status !== 'active') {
    return { ok: false, status: 401, error: 'unauthorized', message: 'MCP client has been revoked.' };
  }
  if (!client && record) {
    return { ok: false, status: 401, error: 'unauthorized', message: 'MCP client has been revoked.' };
  }
  if (client) {
    clientName = client.clientName;
    permissions = client.permissions;
  }

  // Rotate refresh token
  const nowIso = new Date().toISOString();
  setMemoryTokenPatch(hash, { consumedAt: nowIso, revokedAt: nowIso });
  await storeUpdateOAuthToken(hash, { consumedAt: nowIso, revokedAt: nowIso }).catch(() => {});

  const pair = await issueTokenPair({
    userId,
    username,
    clientId,
    clientName,
    scope,
    permissions,
  });
  return { ok: true, data: pair };
}

export async function revokeOAuthToken(rawToken: string): Promise<boolean> {
  const clean = String(rawToken || '').trim();
  if (!clean) return false;
  const hash = hashSecretToken(clean);
  const nowIso = new Date().toISOString();
  setMemoryTokenPatch(hash, { revokedAt: nowIso });
  return storeUpdateOAuthToken(hash, { revokedAt: nowIso }).catch(() => true);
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
  const hash = hashSecretToken(rawToken);
  const memPatch = getMemoryTokenPatch(hash);
  if (memPatch?.revokedAt) {
    return { ok: false, status: 401, message: 'Invalid or revoked access token.' };
  }

  const record = await storeFindOAuthTokenByHash(hash).catch(() => null);
  let userId: string;
  let username: string;
  let clientId: string;
  let clientName = 'AI Assistant';
  let scope: string;
  let permissions: Record<McpCapability, PermissionLevel> = { ...DEFAULT_MCP_PERMISSIONS };

  if (record) {
    if (record.tokenType !== 'access' || record.revokedAt) {
      return { ok: false, status: 401, message: 'Invalid or revoked access token.' };
    }
    if (new Date(record.expiresAt).getTime() <= Date.now()) {
      return { ok: false, status: 401, message: 'Access token expired.' };
    }
    userId = record.userId;
    username = record.username;
    clientId = record.clientId;
    scope = record.scope;
    const signedMeta = verifyOAuthPayload<SignedTokenPayload>(rawToken, 'iveo_mcp_at_', 'at');
    if (signedMeta) {
      clientName = signedMeta.cn || clientName;
      permissions = sanitizePermissionsMap(signedMeta.p);
    }
  } else {
    const signed = verifyOAuthPayload<SignedTokenPayload>(rawToken, 'iveo_mcp_at_', 'at');
    if (!signed) {
      return { ok: false, status: 401, message: 'Invalid or revoked access token.' };
    }
    userId = signed.uid;
    username = signed.un;
    clientId = signed.cid;
    clientName = signed.cn || clientName;
    scope = signed.sc;
    permissions = sanitizePermissionsMap(signed.p);
  }

  if (isMemoryClientRevoked(userId, clientId)) {
    return { ok: false, status: 401, message: 'Connected AI assistant has been revoked.' };
  }

  const nowIso = new Date().toISOString();
  const storedClient = await storeGetMcpClientByUserAndClientId(userId, clientId).catch(() => null);
  if (storedClient && storedClient.status !== 'active') {
    return { ok: false, status: 401, message: 'Connected AI assistant has been revoked.' };
  }
  if (!storedClient && record) {
    return { ok: false, status: 401, message: 'Connected AI assistant has been revoked.' };
  }

  const effectiveClient: McpClientRecord = storedClient
    ? { ...storedClient, lastUsedAt: nowIso }
    : {
        id: `mcl_${hashSecretToken(`${userId}:${clientId}`).slice(0, 24)}`,
        userId,
        username,
        clientId,
        clientName,
        redirectUris: [],
        status: 'active',
        permissions,
        lastUsedAt: nowIso,
        createdAt: nowIso,
        revokedAt: null,
      };

  await storeUpsertMcpClient(effectiveClient).catch(() => {});

  return {
    ok: true,
    username,
    client: effectiveClient,
    actor: {
      userId,
      email: null,
      emailVerified: false,
      source: 'mcp',
      actorId: effectiveClient.id,
      actorLabel: effectiveClient.clientName,
      scopes: scope.split(/\s+/).filter(Boolean),
      clientId: effectiveClient.clientId,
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
