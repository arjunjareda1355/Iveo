import type { Request as ExpressReq } from 'express';
import crypto from 'node:crypto';
import { verifyToken } from '@clerk/backend';

// Matches CLERK_PROD_KEY (pk_live_Y2xlcmsuaXZlby5zaXRlJA) and CLERK_DEV_KEY in src/lib/env.ts
const DEFAULT_CLERK_PROD_ISSUER = 'https://clerk.iveo.site';
const DEFAULT_CLERK_DEV_ISSUER = 'https://cosmic-anteater-1143.clerk.accounts.dev';

interface CachedJwks {
  keys: Array<Record<string, any>>;
  expiresAt: number;
}

const jwksCacheByIssuer = new Map<string, CachedJwks>();

function decodeBase64Url(input: string): Buffer {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(input.length / 4) * 4, '=');
  return Buffer.from(padded, 'base64');
}

function parseIssuerFromPublishableKey(rawKey: string | undefined): string | null {
  const key = (rawKey || '').trim();
  const match = key.match(/^pk_(?:live|test)_([A-Za-z0-9+/=_-]+)$/);
  if (!match) return null;
  try {
    const decoded = Buffer.from(match[1], 'base64').toString('utf8').replace(/\$$/, '').trim().toLowerCase();
    if (!decoded || !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(decoded)) return null;
    return `https://${decoded}`;
  } catch {
    return null;
  }
}

function getRequestHost(req: ExpressReq): string {
  const rawHost = String(req.headers['x-forwarded-host'] || req.headers.host || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  return rawHost.split(':')[0];
}

function isPreviewDevHost(req: ExpressReq): boolean {
  const vercelEnv = String(process.env.VERCEL_ENV || '').toLowerCase().trim();
  if (vercelEnv === 'production' || process.env.IVEO_AUTH_FAIL_CLOSED === '1') {
    return false;
  }
  const host = getRequestHost(req);
  if (!host || host === 'iveo.site' || host.endsWith('.iveo.site')) return false;
  return (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host.endsWith('.localhost') ||
    host.endsWith('.run.app')
  );
}

function getAllowedProdIssuer(): string {
  const fromEnv = parseIssuerFromPublishableKey(process.env.VITE_CLERK_PUBLISHABLE_KEY);
  if (fromEnv && !fromEnv.endsWith('.clerk.accounts.dev')) {
    return fromEnv;
  }
  return DEFAULT_CLERK_PROD_ISSUER;
}

function getAllowedDevIssuer(): string {
  const custom = (process.env.CLERK_DEV_ISSUER || '').trim().replace(/\/+$/, '');
  if (custom && /^https:\/\/[a-z0-9.-]+\.clerk\.accounts\.dev$/i.test(custom)) {
    return custom;
  }
  return DEFAULT_CLERK_DEV_ISSUER;
}

function getAllowedJwksIssuers(req: ExpressReq): { prodIssuer: string; devIssuer: string | null } {
  return {
    prodIssuer: getAllowedProdIssuer(),
    devIssuer: isPreviewDevHost(req) ? getAllowedDevIssuer() : null,
  };
}

async function fetchIssuerJwks(issuer: string, forceRefresh = false): Promise<Array<Record<string, any>>> {
  const cached = jwksCacheByIssuer.get(issuer);
  if (!forceRefresh && cached && cached.expiresAt > Date.now()) {
    return cached.keys;
  }
  const res = await fetch(`${issuer}/.well-known/jwks.json`, {
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) return [];
  const data = (await res.json()) as { keys?: Array<Record<string, any>> };
  const keys = Array.isArray(data?.keys) ? data.keys : [];
  jwksCacheByIssuer.set(issuer, { keys, expiresAt: Date.now() + 5 * 60_000 });
  return keys;
}

async function verifyClerkJwtViaJwks(
  token: string,
  req: ExpressReq
): Promise<{ userId: string; issuer: string; isDevInstance: boolean } | null> {
  const parts = token.split('.');
  if (parts.length !== 3) return null;

  let header: any;
  let payload: any;
  try {
    header = JSON.parse(decodeBase64Url(parts[0]).toString('utf8'));
    payload = JSON.parse(decodeBase64Url(parts[1]).toString('utf8'));
  } catch {
    return null;
  }
  if (!header || header.alg !== 'RS256' || !payload || typeof payload !== 'object') return null;

  const tokenIssuer = String(payload.iss || '').replace(/\/+$/, '');
  const { prodIssuer, devIssuer } = getAllowedJwksIssuers(req);
  const isProdMatch = tokenIssuer === prodIssuer;
  const isDevMatch = Boolean(devIssuer && tokenIssuer === devIssuer);
  if (!isProdMatch && !isDevMatch) return null;

  const nowSec = Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== 'number' || payload.exp <= nowSec - 10) return null;
  if (typeof payload.nbf === 'number' && payload.nbf > nowSec + 10) return null;

  const sub = typeof payload.sub === 'string' ? payload.sub.trim() : '';
  if (!sub) return null;

  try {
    let keys = await fetchIssuerJwks(tokenIssuer, false);
    let jwk = header.kid
      ? keys.find((k) => k && k.kid === header.kid && k.kty === 'RSA')
      : keys.find((k) => k && k.kty === 'RSA');

    // Retry once on cache miss to handle Clerk key rotation cleanly
    if (!jwk && header.kid) {
      keys = await fetchIssuerJwks(tokenIssuer, true);
      jwk = keys.find((k) => k && k.kid === header.kid && k.kty === 'RSA');
    }
    if (!jwk) return null;

    const publicKey = crypto.createPublicKey({ key: jwk as any, format: 'jwk' });
    const signingInput = Buffer.from(`${parts[0]}.${parts[1]}`, 'utf8');
    const signature = decodeBase64Url(parts[2]);
    const valid = crypto.verify('RSA-SHA256', signingInput, publicKey, signature);
    if (!valid) return null;
    return { userId: sub, issuer: tokenIssuer, isDevInstance: isDevMatch };
  } catch {
    return null;
  }
}

export interface VerifiedClerkActor {
  enforced: boolean;
  userId: string | null;
  verifiedByJwt: boolean;
  jwksOnly?: boolean;
  devPreviewInstance?: boolean;
  error?: string;
}

/**
 * Returns true when running in production (or when fail-closed mode is explicitly forced).
 * In production, missing CLERK_SECRET_KEY must NEVER fall back to client headers.
 */
export function isProductionAuthEnv(): boolean {
  const nodeEnv = String(process.env.NODE_ENV || '').toLowerCase().trim();
  const vercelEnv = String(process.env.VERCEL_ENV || '').toLowerCase().trim();
  return (
    nodeEnv === 'production' ||
    vercelEnv === 'production' ||
    process.env.IVEO_AUTH_FAIL_CLOSED === '1'
  );
}

/**
 * Verifies Clerk session JWT from `Authorization: Bearer <token>`.
 * - When `CLERK_SECRET_KEY` is configured: strictly verifies the JWT via Clerk; ignores all x-user-* headers.
 *   On non-Vercel preview hosts (*.run.app, localhost) where the frontend uses CLERK_DEV_KEY (pk_test_)
 *   while the container carries sk_live_, also accepts JWTs cryptographically verified against the
 *   Clerk dev instance's RS256 JWKS (or CLERK_DEV_SECRET_KEY if set).
 * - When `CLERK_SECRET_KEY` is missing:
 *   - In production: NEVER trusts client headers. If a Bearer JWT is present, verifies it
 *     cryptographically via `CLERK_JWT_KEY` or the official Clerk RS256 JWKS endpoint
 *     (https://clerk.iveo.site/.well-known/jwks.json). Missing/invalid tokens fail closed.
 *   - In local dev/test only: allows `x-user-id` / `x-iveo-user-id` with `verifiedByJwt: false`.
 */
export async function verifyClerkRequest(req: ExpressReq): Promise<VerifiedClerkActor> {
  const secretKey = (process.env.CLERK_SECRET_KEY || '').trim();
  const jwtKey = (process.env.CLERK_JWT_KEY || '').trim();
  const authHeader = String(req.headers.authorization || '').trim();
  const bearerMatch = authHeader.match(/^Bearer\s+(.+)$/i);
  const token = bearerMatch ? bearerMatch[1].trim() : '';

  if (!secretKey) {
    if (isProductionAuthEnv()) {
      if (token) {
        if (jwtKey) {
          try {
            const payload = await verifyToken(token, { jwtKey, clockSkewInMs: 10_000 });
            const sub = typeof payload?.sub === 'string' ? payload.sub.trim() : '';
            if (sub) {
              return {
                enforced: true,
                userId: sub,
                verifiedByJwt: true,
                jwksOnly: true,
              };
            }
          } catch {
            // fall through to JWKS check
          }
        }

        const jwksVerified = await verifyClerkJwtViaJwks(token, req);
        if (jwksVerified?.userId) {
          return {
            enforced: true,
            userId: jwksVerified.userId,
            verifiedByJwt: true,
            jwksOnly: true,
            devPreviewInstance: jwksVerified.isDevInstance,
          };
        }
      }

      return {
        enforced: true,
        userId: null,
        verifiedByJwt: false,
        error: 'clerk_not_configured',
      };
    }

    const fallbackHeaderUserId =
      String(req.headers['x-user-id'] || req.headers['x-iveo-user-id'] || '').trim() || null;

    return {
      enforced: false,
      userId: fallbackHeaderUserId,
      verifiedByJwt: false,
    };
  }

  if (!token) {
    return {
      enforced: true,
      userId: null,
      verifiedByJwt: false,
      error: 'missing_bearer_token',
    };
  }

  try {
    const payload = await verifyToken(token, { secretKey, clockSkewInMs: 10_000 });
    const sub = typeof payload?.sub === 'string' ? payload.sub.trim() : '';
    if (!sub) {
      return {
        enforced: true,
        userId: null,
        verifiedByJwt: false,
        error: 'invalid_token_subject',
      };
    }
    return {
      enforced: true,
      userId: sub,
      verifiedByJwt: true,
    };
  } catch {
    // Non-Vercel preview fallback: src/lib/env.ts uses CLERK_DEV_KEY (pk_test_) on *.run.app / localhost
    // even when CLERK_SECRET_KEY in the container is sk_live_. Verify strictly via Clerk dev secret or JWKS.
    if (secretKey.startsWith('sk_live_') && isPreviewDevHost(req)) {
      const devSecretKey = (process.env.CLERK_DEV_SECRET_KEY || '').trim();
      if (devSecretKey) {
        try {
          const payload = await verifyToken(token, { secretKey: devSecretKey, clockSkewInMs: 10_000 });
          const sub = typeof payload?.sub === 'string' ? payload.sub.trim() : '';
          if (sub) {
            return {
              enforced: true,
              userId: sub,
              verifiedByJwt: true,
              devPreviewInstance: true,
            };
          }
        } catch {
          // fall through to JWKS check
        }
      }

      const jwksVerified = await verifyClerkJwtViaJwks(token, req);
      if (jwksVerified?.userId) {
        return {
          enforced: true,
          userId: jwksVerified.userId,
          verifiedByJwt: true,
          jwksOnly: true,
          devPreviewInstance: jwksVerified.isDevInstance,
        };
      }
    }

    return {
      enforced: true,
      userId: null,
      verifiedByJwt: false,
      error: 'invalid_bearer_token',
    };
  }
}

export interface ResolvedRequestActor {
  enforced: boolean;
  authenticated: boolean;
  userId: string | null;
  email: string | null;
  verifiedByJwt: boolean;
  emailVerified: boolean;
  error?: string;
}

const clerkEmailCache = new Map<string, { email: string | null; emailVerified: boolean; expiresAt: number }>();

export function clearClerkActorCacheForTests(): void {
  clerkEmailCache.clear();
  jwksCacheByIssuer.clear();
}

/**
 * Resolves the caller identity from the verified Clerk session JWT and server-side Clerk API lookup.
 * When `enforced` is true (always in production, or whenever CLERK_SECRET_KEY is configured),
 * client-supplied userId/email/adminEmail headers, body fields, and query parameters are NEVER trusted.
 */
export async function resolveVerifiedRequestActor(req: ExpressReq): Promise<ResolvedRequestActor> {
  const jwtActor = await verifyClerkRequest(req);
  if (!jwtActor.enforced) {
    // Local dev/test mode ONLY (isProductionAuthEnv() === false and CLERK_SECRET_KEY unset).
    // Never grant admin or ownership bypass from untrusted emails in production.
    const rawHeaderEmail = String(req.headers['x-user-email'] || '')
      .toLowerCase()
      .trim();
    const email = rawHeaderEmail || null;
    return {
      enforced: false,
      authenticated: Boolean(jwtActor.userId),
      userId: jwtActor.userId,
      email,
      verifiedByJwt: false,
      emailVerified: false,
    };
  }

  if (!jwtActor.verifiedByJwt || !jwtActor.userId) {
    return {
      enforced: true,
      authenticated: false,
      userId: null,
      email: null,
      verifiedByJwt: false,
      emailVerified: false,
      error: jwtActor.error || 'unauthorized',
    };
  }

  // Without CLERK_SECRET_KEY (or on dev preview JWKS fallback), we cannot query Clerk's Users API.
  // Never grant emailVerified/admin privileges on a JWKS-only verification path.
  if (jwtActor.jwksOnly) {
    return {
      enforced: true,
      authenticated: true,
      userId: jwtActor.userId,
      email: null,
      verifiedByJwt: true,
      emailVerified: false,
    };
  }

  const cached = clerkEmailCache.get(jwtActor.userId);
  if (cached && cached.expiresAt > Date.now()) {
    return {
      enforced: true,
      authenticated: true,
      userId: jwtActor.userId,
      email: cached.email,
      verifiedByJwt: true,
      emailVerified: cached.emailVerified,
    };
  }

  let resolvedEmail: string | null = null;
  let emailVerified = false;
  try {
    const secretKey = jwtActor.devPreviewInstance
      ? (process.env.CLERK_DEV_SECRET_KEY || '').trim()
      : (process.env.CLERK_SECRET_KEY || '').trim();
    if (secretKey) {
      const { createClerkClient } = await import('@clerk/backend');
      const client = createClerkClient({ secretKey });
      const user = await client.users.getUser(jwtActor.userId);
      const primary =
        user.emailAddresses?.find((e) => e.id === user.primaryEmailAddressId) ||
        user.emailAddresses?.[0];
      if (primary?.emailAddress) {
        const verificationStatus = (primary as any)?.verification?.status;
        if (!verificationStatus || verificationStatus === 'verified') {
          resolvedEmail = primary.emailAddress.toLowerCase().trim();
          emailVerified = true;
        }
      }
    }
  } catch {
    resolvedEmail = null;
    emailVerified = false;
  }

  clerkEmailCache.set(jwtActor.userId, {
    email: resolvedEmail,
    emailVerified,
    expiresAt: Date.now() + 60_000,
  });

  return {
    enforced: true,
    authenticated: true,
    userId: jwtActor.userId,
    email: resolvedEmail,
    verifiedByJwt: true,
    emailVerified,
  };
}

/**
 * Convenience adapter for Web Standard `Request` handlers (Vercel Edge/Web API routes).
 */
export async function resolveVerifiedWebRequestActor(request: Request): Promise<ResolvedRequestActor> {
  const headers: Record<string, string> = {};
  request.headers.forEach((value, key) => {
    headers[key.toLowerCase()] = value;
  });
  return resolveVerifiedRequestActor({ headers } as unknown as ExpressReq);
}

