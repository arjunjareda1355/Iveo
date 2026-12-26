import crypto from 'node:crypto';
import {
  generateOpaqueId,
  hashSecretToken,
  storeFindApiTokenByHash,
  storeInsertApiToken,
  storeListApiTokensByUser,
  storeUpdateApiToken,
} from './platformStore.ts';
import { assertServiceOwnership, recordAuditEvent } from './revisionsService.ts';
import type { ApiTokenRecord, ServiceActorContext, ServiceResult } from './types.ts';
import { ALL_API_SCOPES } from './types.ts';

const API_TOKEN_PREFIX = 'iveo_pat_';
const VALID_SCOPES_SET = new Set<string>(ALL_API_SCOPES);

export function hasApiScope(actor: ServiceActorContext, requiredScope: string): boolean {
  if (actor.source === 'dashboard') return true;
  const scopes = actor.scopes || [];
  if (scopes.includes('*')) return true;
  if (scopes.includes(requiredScope)) return true;
  // Write scope implies read scope on the same resource
  if (requiredScope.endsWith(':read')) {
    const resource = requiredScope.slice(0, -5);
    if (scopes.includes(`${resource}:write`)) return true;
  }
  return false;
}

export async function createApiToken(
  actor: ServiceActorContext,
  username: string,
  input: { name: string; scopes: string[]; expiresInDays?: number | null }
): Promise<ServiceResult<{ token: Omit<ApiTokenRecord, 'tokenHash'>; secret: string }>> {
  const auth = await assertServiceOwnership(actor, username);
  if (!auth.ok) return auth;

  const name = String(input.name || '').trim().slice(0, 100);
  if (!name) {
    return { ok: false, status: 400, error: 'validation_error', message: 'Token name is required.' };
  }
  if (!Array.isArray(input.scopes) || input.scopes.length === 0) {
    return { ok: false, status: 400, error: 'validation_error', message: 'Select at least one scope.' };
  }
  const cleanScopes = Array.from(
    new Set(input.scopes.map((s) => String(s).trim()).filter((s) => VALID_SCOPES_SET.has(s)))
  );
  if (cleanScopes.length === 0) {
    return { ok: false, status: 400, error: 'validation_error', message: 'No valid scopes provided.' };
  }

  let expiresAt: string | null = null;
  if (typeof input.expiresInDays === 'number' && Number.isFinite(input.expiresInDays) && input.expiresInDays > 0) {
    const days = Math.min(365, Math.max(1, Math.trunc(input.expiresInDays)));
    expiresAt = new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
  }

  const rawSecret = `${API_TOKEN_PREFIX}${crypto.randomBytes(24).toString('base64url')}`;
  const tokenLast4 = rawSecret.slice(-4);
  const record: ApiTokenRecord = {
    id: generateOpaqueId('pat'),
    userId: actor.userId,
    username: auth.username,
    name,
    tokenPrefix: API_TOKEN_PREFIX,
    tokenLast4,
    tokenHash: hashSecretToken(rawSecret),
    scopes: cleanScopes,
    status: 'active',
    lastUsedAt: null,
    expiresAt,
    revokedAt: null,
    createdAt: new Date().toISOString(),
  };

  await storeInsertApiToken(record);
  await recordAuditEvent({
    actor,
    username: auth.username,
    action: 'api_token.create',
    targetType: 'api_token',
    targetId: record.id,
    status: 'success',
    metadata: { name: record.name, scopes: cleanScopes, tokenLast4 },
  });

  const { tokenHash: _omit, ...safeToken } = record;
  return {
    ok: true,
    data: {
      token: safeToken,
      secret: rawSecret,
    },
  };
}

export async function listApiTokensForActor(
  actor: ServiceActorContext
): Promise<ServiceResult<Array<Omit<ApiTokenRecord, 'tokenHash'>>>> {
  if (!actor?.userId) {
    return { ok: false, status: 401, error: 'unauthorized', message: 'Authentication required.' };
  }
  const tokens = await storeListApiTokensByUser(actor.userId);
  return { ok: true, data: tokens };
}

export async function revokeApiTokenForActor(
  actor: ServiceActorContext,
  username: string,
  tokenId: string
): Promise<ServiceResult<{ revokedId: string }>> {
  const auth = await assertServiceOwnership(actor, username);
  if (!auth.ok) return auth;
  const updated = await storeUpdateApiToken(actor.userId, tokenId, {
    status: 'revoked',
    revokedAt: new Date().toISOString(),
  });
  if (!updated) {
    return { ok: false, status: 404, error: 'not_found', message: 'API token not found.' };
  }
  await recordAuditEvent({
    actor,
    username: auth.username,
    action: 'api_token.revoke',
    targetType: 'api_token',
    targetId: tokenId,
    status: 'success',
  });
  return { ok: true, data: { revokedId: tokenId } };
}

export async function authenticateApiToken(
  authorizationHeader: string | undefined | null
): Promise<{ ok: true; actor: ServiceActorContext; username: string; token: Omit<ApiTokenRecord, 'tokenHash'> } | { ok: false; status: number; message: string }> {
  const header = String(authorizationHeader || '').trim();
  if (!header.toLowerCase().startsWith('bearer ')) {
    return { ok: false, status: 401, message: 'Missing Bearer API token.' };
  }
  const raw = header.slice(7).trim();
  if (!raw.startsWith(API_TOKEN_PREFIX)) {
    return { ok: false, status: 401, message: 'Invalid API token format.' };
  }
  const found = await storeFindApiTokenByHash(hashSecretToken(raw));
  if (!found || found.status !== 'active' || found.revokedAt) {
    return { ok: false, status: 401, message: 'Invalid or revoked API token.' };
  }
  if (found.expiresAt && new Date(found.expiresAt).getTime() <= Date.now()) {
    return { ok: false, status: 401, message: 'API token expired.' };
  }

  const nowIso = new Date().toISOString();
  await storeUpdateApiToken(found.userId, found.id, { lastUsedAt: nowIso }).catch(() => {});

  const { tokenHash: _omit, ...safeToken } = found;
  return {
    ok: true,
    username: found.username,
    token: { ...safeToken, lastUsedAt: nowIso },
    actor: {
      userId: found.userId,
      email: null,
      emailVerified: false,
      source: 'api',
      actorId: found.id,
      actorLabel: found.name,
      scopes: found.scopes,
      tokenId: found.id,
    },
  };
}
