import type { Request as ExpressReq } from 'express';
import crypto from 'node:crypto';
import { verifyToken } from '@clerk/backend';

// Matches CLERK_DEV_KEY in src/lib/env.ts (pk_test_Y29zbWljLWFudGVhdGVyLTExNDMuY2xlcmsuYWNjb3VudHMuZGV2JA)
const DEFAULT_CLERK_DEV_ISSUER = 'https://cosmic-anteater-1143.clerk.accounts.dev';

interface CachedJwks {
  issuer: string;
  keys: Array<Record<string, any>>;
  expiresAt: number;
}

let cachedDevJwks: CachedJwks | null = null;

function decodeBase64Url(input: string): Buffer {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(input.length / 4) * 4, '=');
  return Buffer.from(padded, 'base64');
}

function isNonProdPreviewHost(req: ExpressReq): boolean {
  if (isProductionAuthEnv()) return false;
  const rawHost = String(req.headers['x-forwarded-host'] || req.headers.host || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  const host = rawHost.split(':')[0];
  if (!host || host === 'iveo.site' || host.endsWith('.iveo.site')) return false;
  return (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host.endsWith('.localhost') ||
    host.endsWith('.run.app')
  );
}

function getAllowedDevIssuer(): string {
  const custom = (process.env.CLERK_DEV_ISSUER || '').trim().replace(/\/+$/, '');
  if (custom && /^https:\/\/[a-z0-9.-]+\.clerk\.accounts\.dev$/i.test(custom)) {
    return custom;
  }
  return DEFAULT_CLERK_DEV_ISSUER;
}

async function fetchDevJwks(issuer: string): Promise<Array<Record<string, any>>> {
  if (cachedDevJwks && cachedDevJwks.issuer === issuer && cachedDevJwks.expiresAt > Date.now()) {
    return cachedDevJwks.keys;
  }
  const res = await fetch(`${issuer}/.well-known/jwks.json`, {
    signal: AbortSignal.timeout(4000),
  });
  if (!res.ok) return [];
  const data = (await res.json()) as { keys?: Array<Record<string, any>> };
  const keys = Array.isArray(data?.keys) ? data.keys : [];
  cachedDevJwks = { issuer, keys, expiresAt: Date.now() + 5 * 60_000 };
  return keys;
}

async function verifyClerkDevPreviewJwt(token: string): Promise<{ userId: string; issuer: string } | null> {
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

  const issuer = getAllowedDevIssuer();
  if (String(payload.iss || '').replace(/\/+$/, '') !== issuer) return null;

  const nowSec = Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== 'number' || payload.exp <= nowSec - 10) return null;
  if (typeof payload.nbf === 'number' && payload.nbf > nowSec + 10) return null;

  const sub = typeof payload.sub === 'string' ? payload.sub.trim() : '';
  if (!sub) return null;

  try {
    const keys = await fetchDevJwks(issuer);
    const jwk = header.kid
      ? keys.find((k) => k && k.kid === header.kid && k.kty === 'RSA')
      : keys.find((k) => k && k.kty === 'RSA');
    if (!jwk) return null;

    const publicKey = crypto.createPublicKey({ key: jwk as any, format: 'jwk' });
    const signingInput = Buffer.from(`${parts[0]}.${parts[1]}`, 'utf8');
    const signature = decodeBase64Url(parts[2]);
    const valid = crypto.verify('RSA-SHA256', signingInput, publicKey, signature);
    if (!valid) return null;
    return { userId: sub, issuer };
  } catch {
    return null;
  }
}

export interface VerifiedClerkActor {
  enforced: boolean;
  userId: string | null;
  verifiedByJwt: boolean;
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
 * - When `CLERK_SECRET_KEY` is configured: strictly verifies the JWT; ignores all x-user-* headers.
 *   On non-production preview hosts (*.run.app, localhost) where the frontend uses CLERK_DEV_KEY (pk_test_)
 *   while the container carries sk_live_, also accepts JWTs cryptographically verified against the
 *   Clerk dev instance's RS256 JWKS (or CLERK_DEV_SECRET_KEY if set).
 * - When `CLERK_SECRET_KEY` is missing:
 *   - In production: FAILS CLOSED (`enforced: true, userId: null, error: 'clerk_not_configured'`).
 *   - In local dev/test only: allows `x-user-id` / `x-iveo-user-id` with `verifiedByJwt: false`.
 */
export async function verifyClerkRequest(req: ExpressReq): Promise<VerifiedClerkActor> {
  const secretKey = (process.env.CLERK_SECRET_KEY || '').trim();
  const authHeader = String(req.headers.authorization || '').trim();
  const bearerMatch = authHeader.match(/^Bearer\s+(.+)$/i);
  const token = bearerMatch ? bearerMatch[1].trim() : '';

  if (!secretKey) {
    if (isProductionAuthEnv()) {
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
    // Non-production preview fallback: src/lib/env.ts uses CLERK_DEV_KEY (pk_test_) on *.run.app / localhost
    // even when CLERK_SECRET_KEY in the container is sk_live_. Verify strictly via Clerk dev secret or JWKS.
    if (secretKey.startsWith('sk_live_') && isNonProdPreviewHost(req)) {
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

      const devVerified = await verifyClerkDevPreviewJwt(token);
      if (devVerified?.userId) {
        return {
          enforced: true,
          userId: devVerified.userId,
          verifiedByJwt: true,
          devPreviewInstance: true,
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
  cachedDevJwks = null;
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

  // Dev preview tokens cannot be queried against the live CLERK_SECRET_KEY API.
  // Never grant emailVerified/admin privileges on the dev preview fallback path.
  if (jwtActor.devPreviewInstance) {
    const devSecretKey = (process.env.CLERK_DEV_SECRET_KEY || '').trim();
    if (!devSecretKey) {
      return {
        enforced: true,
        authenticated: true,
        userId: jwtActor.userId,
        email: null,
        verifiedByJwt: true,
        emailVerified: false,
      };
    }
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

