import type { Request as ExpressReq } from 'express';
import { verifyToken } from '@clerk/backend';

export interface VerifiedClerkActor {
  enforced: boolean;
  userId: string | null;
  verifiedByJwt: boolean;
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
    const payload = await verifyToken(token, { secretKey });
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
    const secretKey = (process.env.CLERK_SECRET_KEY || '').trim();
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

