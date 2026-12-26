import type { Request as ExpressReq, Response as ExpressRes } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import {
  ACCOUNT_DELETE_GRACE_DAYS,
  checkDatabaseReadiness,
  dbClaimUsername,
  dbGetProfileByUserId,
  dbVerifyOwnership,
  dbSaveProfile,
  dbGetProfile,
  dbSaveBlocks,
  dbGetBlocks,
  dbSaveContact,
  dbGetContacts,
  dbDeleteContact,
  dbDeleteAllContacts,
  dbSoftDeleteAccount,
  dbReactivateAccount,
  dbPurgeAccountPermanently,
  dbSetLinkPassword,
  dbClearLinkPassword,
  dbVerifyLinkPassword,
  dbFindBlockForUnlock,
  dbGetProtectedLinkIds,
  dbRecordAnalyticsEvent,
  dbGetAnalytics,
  dbGetRedirectTarget,
  dbReadAppearanceState,
  dbWriteAppearanceState,
} from './azureSql.ts';
import { normalizeAnalyticsSource } from '../../src/lib/analytics/sources.ts';
import { detectDevice } from '../../src/lib/analytics/device.ts';
import { capturePageSnapshot, recordRevisionAndAudit } from './services/revisionsService.ts';
import {
  saveUploadedBackgroundImage,
  resolveBackgroundFilePath,
  deleteUserUploadedBackgrounds,
  pruneOrphanedUserBackgrounds,
} from './backgroundUpload.ts';
import { cleanupUnreferencedUserCardBanners } from './cardBannerUpload.ts';
import {
  collectReferencedCardBannerUrls,
  sanitizeEmbedMetaBannerForSave,
} from '../../src/lib/cardBanner.ts';
import {
  DEFAULT_BACKGROUND_CONFIG,
  parseBackgroundConfig,
} from '../../src/lib/preferences.ts';
import { isAllowedAvatarHost, loadPublicPage } from './publicPage.ts';
import { resolveAuthoritativeBlocks } from './blockSync.ts';
import { isDeletedPurgeExpired, selectFresherProfile } from './profileMerge.ts';
import { RESERVED, isPrivilegedEmailServer } from './usernames.ts';
import { getCanonicalSiteOrigin, getSiteOrigin } from './env.ts';
import {
  FirebasePersistError,
  firebaseIsUsernameClaimed,
  firebaseGetProfile,
  firebaseGetProfileByUserId,
  firebaseGetBlocks,
  firebaseGetContacts,
  firebaseDeleteContact,
  firebaseDeleteAllContacts,
  firebaseMigrateUsernameData,
  firebaseSaveProfile,
  firebaseSaveBlocks,
  firebaseSaveContact,
  firebaseSaveRedirect,
  firebaseReleaseUsername,
  firebaseSoftDeleteAccount,
  firebaseReactivateAccount,
  firebasePurgeAccountPermanently,
  firebaseSaveAppearanceState,
} from './firebaseServer.ts';
import { resolveVerifiedRequestActor, verifyClerkRequest } from './clerkAuth.ts';
import { fetchBuyMeACoffeeProfile } from './buymeacoffee.ts';
import {
  buildYouTubeOAuthUrl,
  exchangeYouTubeOAuthCode,
  fetchYouTubeShowcase,
} from './youtube.ts';
import {
  buildUserSeoOverview,
  evaluateProfileIndexability,
  generateSitemapXml,
  getAllUnifiedProfiles,
  getSeoHealthReport,
  invalidateSitemapCache,
  isSyntheticTestHandle,
  notifyProfileSeoChanged,
  regenerateAndPingSitemap,
  validateProfileSeo,
} from './seoService.ts';
import {
  clearGscRuntimeConfigAsync,
  fetchBingWebmasterStats,
  getGscSafeConfigSummaryAsync,
  inspectUrlWithGsc,
  notifyIndexNow,
  saveGscRuntimeConfigAsync,
  submitSitemapsToSearchEngines,
  testGscConnection,
} from './searchEngines.ts';
import { appendSeoIntegrationEvent } from './seoIntegrationsStore.ts';
import {
  EARLY_BIRD_PRO_DEADLINE_ISO,
  resolveEffectivePlan,
  type SubscriptionRecord,
} from '../../src/lib/plan.ts';
import {
  adminInspectBilling,
  adminReconcileBilling,
  cancelBillingSubscription,
  getBillingSnapshot,
  getVerifiedInvoice,
  reactivateBillingSubscription,
  switchBillingCycle,
} from './billingService.ts';
import {
  buildSocialOAuthUrl,
  checkBlockRefreshCooldown,
  checkEmbedLookupRateLimit,
  exchangeSocialOAuthCode,
  fetchPinterestAccountFromToken,
  fetchSocialEmbedMetadata,
  fetchUniversalSocialLinkMetadata,
  getOAuthAvailability,
  isPinterestOAuthEnabled,
  isValidSocialOAuthProvider,
  extractProviderFromOAuthState,
  resolveEpidemicSoundStream,
  searchEpidemicSoundTracks,
  validateExternalFetchUrl,
} from './socialIntegrations.ts';
import {
  consumeOAuthPollResult,
  consumeOAuthRedirectResult,
  consumeOAuthState,
  sanitizeOAuthPollId,
  sanitizeOAuthReturnTo,
  storeOAuthPollResult,
  storeOAuthRedirectResult,
} from './oauthStateStore.ts';
import { redactSecrets } from './serverConfig.ts';
import {
  BlueskyProxyError,
  checkBlueskyRateLimit,
  getBlueskyFeed,
  getBlueskyProfile,
  getBlueskySinglePost,
} from './bluesky.ts';

function getBlueskyClientIp(req: ExpressReq): string {
  const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return fwd || String(req.ip || req.socket?.remoteAddress || 'anon');
}

export async function handleBlueskyProfile(req: ExpressReq, res: ExpressRes) {
  const rate = checkBlueskyRateLimit(getBlueskyClientIp(req));
  if (!rate.allowed) {
    if (rate.retryAfterSec) res.setHeader('Retry-After', String(rate.retryAfterSec));
    return res.status(429).json({ error: 'rate_limited', message: 'Bluesky is slow right now, try again' });
  }
  const actor = typeof req.query.actor === 'string' ? req.query.actor.trim() : '';
  if (!actor) {
    return res.status(400).json({ error: 'missing_actor', message: 'Enter a Bluesky handle or profile link.' });
  }
  try {
    const profile = await getBlueskyProfile(actor);
    res.setHeader('Cache-Control', 'public, max-age=60, s-maxage=900, stale-while-revalidate=86400');
    return res.status(200).json({ ok: true, profile });
  } catch (err: any) {
    const status = err instanceof BlueskyProxyError ? err.status : 502;
    return res.status(status).json({
      ok: false,
      error: err?.code || 'bluesky_error',
      message: err?.message || 'Bluesky is slow right now, try again',
    });
  }
}

export async function handleBlueskyFeed(req: ExpressReq, res: ExpressRes) {
  const rate = checkBlueskyRateLimit(getBlueskyClientIp(req));
  if (!rate.allowed) {
    if (rate.retryAfterSec) res.setHeader('Retry-After', String(rate.retryAfterSec));
    return res.status(429).json({ error: 'rate_limited', message: 'Bluesky is slow right now, try again' });
  }
  const actor = typeof req.query.actor === 'string' ? req.query.actor.trim() : '';
  if (!actor) {
    return res.status(400).json({ error: 'missing_actor', message: 'Enter a Bluesky handle or profile link.' });
  }
  const limit = Number(req.query.limit || 3);
  const filter = typeof req.query.filter === 'string' ? req.query.filter.trim() : 'posts_no_replies';
  const includeReposts = req.query.reposts === '1' || req.query.reposts === 'true';

  try {
    const feed = await getBlueskyFeed({ actor, limit, filter, includeReposts });
    res.setHeader('Cache-Control', 'public, max-age=60, s-maxage=300, stale-while-revalidate=86400');
    return res.status(200).json({ ok: true, ...feed });
  } catch (err: any) {
    const status = err instanceof BlueskyProxyError ? err.status : 502;
    return res.status(status).json({
      ok: false,
      error: err?.code || 'bluesky_error',
      message: err?.message || 'Bluesky is slow right now, try again',
    });
  }
}

export async function handleBlueskyPost(req: ExpressReq, res: ExpressRes) {
  const rate = checkBlueskyRateLimit(getBlueskyClientIp(req));
  if (!rate.allowed) {
    if (rate.retryAfterSec) res.setHeader('Retry-After', String(rate.retryAfterSec));
    return res.status(429).json({ error: 'rate_limited', message: 'Bluesky is slow right now, try again' });
  }
  const uri = typeof req.query.uri === 'string' ? req.query.uri.trim() : '';
  if (!uri) {
    return res.status(400).json({ error: 'missing_uri', message: 'Paste a bsky.app post link or at:// URI.' });
  }
  try {
    const data = await getBlueskySinglePost(uri);
    res.setHeader('Cache-Control', 'public, max-age=60, s-maxage=600, stale-while-revalidate=86400');
    return res.status(200).json({ ok: true, ...data });
  } catch (err: any) {
    const status = err instanceof BlueskyProxyError ? err.status : 502;
    return res.status(status).json({
      ok: false,
      error: err?.code || 'bluesky_error',
      message: err?.message || 'Bluesky is slow right now, try again',
    });
  }
}

/**
 * GET /api/db/readiness
 * Secure readiness diagnostic for Azure SQL and backend persistence
 */
export async function handleDbReadiness(_req: ExpressReq, res: ExpressRes) {
  try {
    const result = await checkDatabaseReadiness();
    res.status(200).json(result);
  } catch (err: any) {
    res.status(500).json({
      ok: false,
      status: 'error',
      error: err?.message || 'Readiness check failed',
    });
  }
}

interface CachedPublicPageEntry {
  status: number;
  payload: Record<string, any>;
  expiresAt: number;
}

const PUBLIC_PAGE_CACHE_TTL_MS = 20_000;
const DISCOVER_CACHE_TTL_MS = 30_000;
const FIREBASE_TIMEOUT_MS = 6_000;
const publicPageCache = new Map<string, CachedPublicPageEntry>();
const discoverCache = new Map<string, { payload: Record<string, any>; expiresAt: number }>();

function withTimeout<T>(promise: Promise<T>, fallback: T, ms = FIREBASE_TIMEOUT_MS): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeoutPromise = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback), ms);
  });
  return Promise.race([
    promise.catch(() => fallback),
    timeoutPromise,
  ]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

async function awaitFirebaseWrite<T>(
  promise: Promise<T>,
  operation: string,
  ms = FIREBASE_TIMEOUT_MS
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new FirebasePersistError(operation, new Error(`Timed out after ${ms}ms`)));
    }, ms);
  });
  try {
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function sendMutationError(res: ExpressRes, err: unknown, fallbackCode: string) {
  if (err instanceof FirebasePersistError) {
    return res.status(502).json({
      ok: false,
      error: 'firebase_sync_failed',
      message: err.message,
    });
  }
  const msg = err instanceof Error ? err.message : String(err || 'Operation failed');
  return res.status(500).json({ ok: false, error: fallbackCode, message: msg });
}

export function invalidatePublicPageCache(username?: string | null) {
  if (username) {
    publicPageCache.delete(username.replace(/^@+/, '').toLowerCase().trim());
  } else {
    publicPageCache.clear();
  }
  discoverCache.clear();
}

/**
 * GET /api/public-page?u=username
 * Returns public page data for any browser / visitor
 */
export async function handleGetPublicPage(req: ExpressReq, res: ExpressRes) {
  let raw = ((req.query.u || req.query.username) as string) || '';

  // If not provided in query param, extract from Host header subdomain
  if (!raw) {
    const host = (req.headers.host || req.hostname || '').toLowerCase().split(':')[0];
    if (host.endsWith('.iveo.site')) {
      const sub = host.slice(0, -'.iveo.site'.length);
      if (sub && !RESERVED.has(sub)) {
        raw = sub;
      }
    } else if (host.endsWith('.localhost')) {
      const sub = host.slice(0, -'.localhost'.length);
      if (sub && !RESERVED.has(sub)) {
        raw = sub;
      }
    }
  }

  const clean = raw.replace(/^@+/, '').toLowerCase().trim();
  if (!clean) {
    return res.status(400).json({ error: 'missing_username' });
  }

  const bypassCache = Boolean(
    req.query?._t ||
    String(req.headers['cache-control'] || '').toLowerCase().includes('no-cache')
  );
  const cached = !bypassCache ? publicPageCache.get(clean) : undefined;
  if (cached && cached.expiresAt > Date.now()) {
    res.setHeader('Cache-Control', 'no-store, max-age=0, must-revalidate');
    return res.status(cached.status).json(cached.payload);
  }

  try {
    // Query local SQL/isolated profile & blocks in parallel with bounded Firebase profile check
    let fbTimedOut = false;
    const [dbProf, dbBlocksInitial, fbProf] = await Promise.all([
      dbGetProfile(clean).catch(() => null),
      dbGetBlocks(clean).catch(() => []),
      Promise.race([
        firebaseGetProfile(clean).catch(() => null),
        new Promise<null>((resolve) =>
          setTimeout(() => {
            fbTimedOut = true;
            resolve(null);
          }, FIREBASE_TIMEOUT_MS)
        ),
      ]),
    ]);

    const merged = selectFresherProfile(dbProf, fbProf);
    let profile = merged.profile;
    const cameFromFirebase = merged.cameFromFirebase;

    if (!profile) {
      const redirectTo = await dbGetRedirectTarget(clean).catch(() => null);
      if (redirectTo && redirectTo !== clean) {
        return res.status(200).json({ profile: null, links: [], redirectTo });
      }
      if (!fbTimedOut) {
        publicPageCache.set(clean, {
          status: 404,
          payload: { error: 'not_found', confirmed: true },
          expiresAt: Date.now() + 1_500,
        });
      }
      return res.status(404).json({ error: 'not_found', confirmed: !fbTimedOut });
    }

    const effectiveStatus = profile.status || (profile.isPublished === false ? 'unpublished' : 'active');
    if (
      effectiveStatus === 'deleted' ||
      effectiveStatus === 'deleted_pending' ||
      effectiveStatus === 'suspended' ||
      effectiveStatus === 'private' ||
      effectiveStatus === 'unpublished'
    ) {
      if (effectiveStatus === 'deleted_pending' && isDeletedPurgeExpired(profile)) {
        dbPurgeAccountPermanently(clean, profile.userId, profile.primaryEmail).catch(() => {});
        firebasePurgeAccountPermanently(clean, profile.userId).catch(() => {});
      }
      const terminal = effectiveStatus === 'deleted' || effectiveStatus === 'deleted_pending';
      res.setHeader('Cache-Control', 'no-store, max-age=0, must-revalidate');
      return res.status(404).json({ error: 'not_found', status: effectiveStatus, confirmed: terminal });
    }

    if (cameFromFirebase && !dbProf && profile.username) {
      dbSaveProfile({ ...profile, username: clean }, { allowPrivilegedFields: true }).catch(() => {});
    }

    let allBlocks = await resolveAuthoritativeBlocks({
      username: clean,
      initialBlocks: dbBlocksInitial,
      profile,
      fbProf,
      cameFromFirebase,
    });
    const now = new Date();

    // Map public blocks (strip URLs from protected links until unlocked)
    const filteredBlocks = allBlocks
      .filter((b) => {
        if (b.isActive === false || b.isArchived) return false;
        if (b.startAt && new Date(b.startAt) > now) return false;
        if (b.endAt && new Date(b.endAt) <= now) return false;
        return true;
      })
      .map((b) => ({
        id: b.id,
        kind: b.kind,
        title: b.title || '',
        url: b.isProtected ? null : (b.url || null),
        icon: b.icon || null,
        thumbnailPath: b.thumbnailPath || null,
        thumbnailUrl: b.thumbnailUrl || null,
        layout: b.layout || 'classic',
        embedProvider: b.embedProvider || null,
        embedMeta: b.embedMeta || null,
        isProtected: Boolean(b.isProtected),
        signup: b.signup || null,
        tipJar: b.tipJar || null,
        coffee: b.coffee || null,
        faq: b.faq || null,
        vcard: b.vcard || null,
        animation: b.animation || null,
        badge: b.badge || null,
        youtube: b.youtube || null,
        product: b.product || null,
        booking: b.booking || null,
        countdown: b.countdown || null,
        promo: b.promo || null,
        location: b.location || null,
        download: b.download || null,
        bluesky: b.bluesky || null,
        headerStyle: b.headerStyle || null,
      }));

    const resolvedPlan = resolveEffectivePlan({
      email: profile.primaryEmail,
      storedPlan: profile.plan,
      isProFlag: profile.isPro,
      createdAt: profile.createdAt || profile.claimedAt || null,
      subscription: profile.subscription || null,
    });
    const isPro = resolvedPlan.isPro;
    const rawAvatar = isAllowedAvatarHost(profile.avatarUrl) ? profile.avatarUrl : null;
    const resolvedAvatarUrl =
      rawAvatar || (profile.avatarData ? `/api/avatar/${encodeURIComponent(clean)}` : null);

    const responsePayload = {
      profile: {
        username: profile.username,
        displayName: profile.displayName || profile.username,
        bio: profile.bio || '',
        avatarUrl: resolvedAvatarUrl,
        avatarType: profile.avatarType || (profile.avatarId ? 'default' : (resolvedAvatarUrl ? 'uploaded' : 'default')),
        avatarId: profile.avatarId || null,
        vibeId: profile.vibeId || 'clean',
        plan: resolvedPlan.plan,
        isPro,
        planSource: resolvedPlan.planSource,
        isVerified: isPro,
        isOwnerProfile: isPrivilegedEmailServer(profile.primaryEmail),
        buttonShape: profile.buttonShape ?? null,
        socials: profile.socials || {},
        socialsPosition: profile.socialsPosition || 'top',
        hideFromSearch: Boolean(profile.hideFromSearch),
        hideFooter: Boolean(profile.hideFooter),
        background: parseBackgroundConfig(profile.background) || { ...DEFAULT_BACKGROUND_CONFIG },
        googleAnalyticsId: profile.googleAnalyticsId || null,
        metaPixelId: profile.metaPixelId || null,
        whatsappNumber: profile.whatsappNumber || null,
        customSeoTitle: profile.customSeoTitle || null,
        customSeoDescription: profile.customSeoDescription || null,
        fontSettings: profile.fontSettings || null,
        buttonColors: profile.buttonColors || null,
        businessCard: profile.businessCard || null,
        layoutSettings: profile.layoutSettings || null,
        appearance: profile.appearance || null,
        updatedAt: profile.updatedAt || null,
      },
      links: filteredBlocks,
    };

    publicPageCache.set(clean, {
      status: 200,
      payload: responsePayload,
      expiresAt: Date.now() + PUBLIC_PAGE_CACHE_TTL_MS,
    });
    res.setHeader('Cache-Control', 'no-store, max-age=0, must-revalidate');
    return res.status(200).json(responsePayload);
  } catch (err: any) {
    return res.status(500).json({ error: 'server_error', message: err?.message });
  }
}

/**
 * POST /api/claim-username
 * Atomically validates, reserves, and claims a username in the database
 */
export async function handleClaimUsername(req: ExpressReq, res: ExpressRes) {
  const actor = await resolveVerifiedRequestActor(req);
  if (!actor.authenticated || !actor.userId) {
    return res.status(401).json({ error: 'unauthorized', message: 'You must be signed in to claim an address.' });
  }

  const body = req.body || {};
  const userId = actor.userId;
  const username = (body.username as string || '').replace(/^@+/, '').toLowerCase().trim();
  const previousUsernameHint = (body.previousUsername as string || '').replace(/^@+/, '').toLowerCase().trim() || null;
  // Never trust client-sent email, plan, subscription, or createdAt
  const verifiedEmail = actor.emailVerified ? actor.email : null;
  const rawProfile = body.profile || body.profileData || body;
  const sanitizedProfileData: Record<string, any> = {
    displayName: rawProfile?.displayName,
    bio: rawProfile?.bio,
    avatarUrl: rawProfile?.avatarUrl,
    avatarType: rawProfile?.avatarType,
    avatarId: rawProfile?.avatarId,
    vibeId: rawProfile?.vibeId,
    buttonShape: rawProfile?.buttonShape,
    socials: rawProfile?.socials,
    socialsPosition: rawProfile?.socialsPosition,
    hideFooter: rawProfile?.hideFooter,
    hideFromSearch: rawProfile?.hideFromSearch,
    background: rawProfile?.background,
    googleAnalyticsId: rawProfile?.googleAnalyticsId,
    metaPixelId: rawProfile?.metaPixelId,
    whatsappNumber: rawProfile?.whatsappNumber,
    customSeoTitle: rawProfile?.customSeoTitle,
    customSeoDescription: rawProfile?.customSeoDescription,
    fontSettings: rawProfile?.fontSettings,
    buttonColors: rawProfile?.buttonColors,
    businessCard: rawProfile?.businessCard,
    layoutSettings: rawProfile?.layoutSettings,
    appearance: rawProfile?.appearance,
  };

  if (!username) {
    return res.status(400).json({ error: 'missing_username', message: 'Username is required.' });
  }

  try {
    // Check Firebase Cloud claims first so cross-instance usernames cannot be double-claimed
    try {
      const fbClaim = await withTimeout(
        firebaseIsUsernameClaimed(username, userId),
        { claimed: false }
      );
      if (fbClaim.claimed && !fbClaim.isOwn && !isPrivilegedEmailServer(verifiedEmail)) {
        return res.status(409).json({
          ok: false,
          error: 'already_claimed',
          message: `iveo.site/@${username} is already claimed by another creator. Please pick another address.`,
        });
      }
    } catch {
      return res.status(503).json({
        ok: false,
        error: 'check_failed',
        message: 'Could not verify username availability right now. Please try again.',
      });
    }

    const result = await dbClaimUsername(userId, username, sanitizedProfileData, verifiedEmail, previousUsernameHint);
    if (!result.ok) {
      const statusCode = result.error === 'already_claimed' ? 409 : 400;
      return res.status(statusCode).json({
        ok: false,
        error: result.error,
        message: result.message || 'That address is unavailable.',
      });
    }

    const releasedOld = result.previousUsername || (previousUsernameHint && previousUsernameHint !== result.username ? previousUsernameHint : null);

    if (result.username) {
      if (releasedOld) {
        await awaitFirebaseWrite(firebaseMigrateUsernameData(releasedOld, result.username, userId), 'migrateUsernameData');
        await awaitFirebaseWrite(firebaseSaveRedirect(releasedOld, result.username), 'saveRedirect');
        await awaitFirebaseWrite(firebaseReleaseUsername(releasedOld, userId), 'releaseUsername');
      }
      const existingAfterClaim = await dbGetProfile(result.username).catch(() => null);
      const claimCreatedAt = existingAfterClaim?.createdAt || new Date().toISOString();
      const resolvedClaimPlan = resolveEffectivePlan({
        email: verifiedEmail || existingAfterClaim?.primaryEmail || null,
        storedPlan: existingAfterClaim?.plan || 'free',
        createdAt: claimCreatedAt,
        subscription: existingAfterClaim?.subscription || null,
      });
      await awaitFirebaseWrite(
        firebaseSaveProfile(
          result.username,
          {
            ...sanitizedProfileData,
            createdAt: claimCreatedAt,
            primaryEmail: verifiedEmail || existingAfterClaim?.primaryEmail || null,
            plan: resolvedClaimPlan.plan,
          },
          userId
        ),
        'saveProfile'
      );

      notifyProfileSeoChanged(releasedOld ? 'renamed' : 'created', result.username, releasedOld).catch(() => {});
      invalidatePublicPageCache(result.username);
      if (releasedOld) invalidatePublicPageCache(releasedOld);
    }

    return res.status(200).json({
      ok: true,
      username: result.username,
      releasedUsername: releasedOld,
      profileUrl: result.profileUrl,
      message: `iveo.site/@${result.username} successfully claimed!`,
    });
  } catch (err: any) {
    return sendMutationError(res, err, 'claim_failed');
  }
}

/**
 * GET /api/me
 * Retrieves user's claimed username and settings across any browser/device
 */
export async function handleGetMe(req: ExpressReq, res: ExpressRes) {
  const actor = await resolveVerifiedRequestActor(req);
  if (!actor.authenticated || !actor.userId) {
    return res.status(401).json({ error: 'unauthorized', message: 'Valid session required.' });
  }
  const userId = actor.userId;
  const email = actor.emailVerified ? actor.email : null;

  try {
    const [dbProf, fbProf] = await Promise.all([
      dbGetProfileByUserId(userId, email).catch(() => null),
      withTimeout(firebaseGetProfileByUserId(userId, email, { includePendingDelete: true }), null),
    ]);

    const merged = selectFresherProfile(dbProf, fbProf);
    let profile = merged.profile;
    const cameFromFirebase = merged.cameFromFirebase;

    if (!profile || profile.status === 'deleted') {
      res.setHeader('Cache-Control', 'no-store, max-age=0, must-revalidate');
      return res.status(200).json({ ok: true, claimed: false });
    }

    let cleanUname = String(profile.username || '').replace(/^@+/, '').toLowerCase().trim();
    let reactivated = false;

    if (profile.status === 'deleted_pending') {
      if (isDeletedPurgeExpired(profile)) {
        if (cleanUname) {
          await Promise.all([
            dbPurgeAccountPermanently(cleanUname, profile.userId || userId, profile.primaryEmail || email).catch(() => {}),
            withTimeout(firebasePurgeAccountPermanently(cleanUname, profile.userId || userId), undefined),
          ]);
          invalidatePublicPageCache(cleanUname);
        }
        res.setHeader('Cache-Control', 'no-store, max-age=0, must-revalidate');
        return res.status(200).json({ ok: true, claimed: false, purgedExpired: true });
      }

      if (cleanUname) {
        const [restoredDb] = await Promise.all([
          dbReactivateAccount(cleanUname, profile.userId || userId).catch(() => ({ ok: false, profile: null })),
          withTimeout(firebaseReactivateAccount(cleanUname, profile.userId || userId), undefined),
        ]);
        profile = {
          ...profile,
          ...(restoredDb?.profile || {}),
          status: 'active',
          isPublished: true,
          hideFromSearch: false,
          deletedAt: null,
          purgeAt: null,
        };
        reactivated = true;
        invalidatePublicPageCache(cleanUname);
        notifyProfileSeoChanged('created', cleanUname).catch(() => {});
      }
    }

    const createdAt = profile.createdAt || profile.claimedAt || null;
    const resolvedPlan = resolveEffectivePlan({
      email: email || profile.primaryEmail,
      storedPlan: profile.plan,
      isProFlag: profile.isPro,
      createdAt,
      subscription: profile.subscription || null,
    });
    cleanUname = String(profile.username || '').replace(/^@+/, '').toLowerCase().trim();
    const resolvedAvatarUrl =
      profile.avatarUrl || (profile.avatarData && cleanUname ? `/api/avatar/${encodeURIComponent(cleanUname)}` : null);
    const { avatarData: _omittedAvatarData, ...profileWithoutRawData } = profile;
    profile = {
      ...profileWithoutRawData,
      username: cleanUname || profile.username,
      avatarUrl: resolvedAvatarUrl,
      plan: resolvedPlan.plan,
      isPro: resolvedPlan.isPro,
      planSource: resolvedPlan.planSource,
      createdAt,
      subscription: profile.subscription || null,
      isVerified: resolvedPlan.isPro,
    };

    const blocks = await resolveAuthoritativeBlocks({
      username: profile.username,
      initialBlocks: await dbGetBlocks(profile.username).catch(() => []),
      profile,
      fbProf,
      cameFromFirebase,
    });

    res.setHeader('Cache-Control', 'no-store, max-age=0, must-revalidate');
    return res.status(200).json({
      ok: true,
      claimed: true,
      reactivated,
      username: profile.username,
      profile,
      blocks,
      updatedAt: profile.updatedAt || null,
    });
  } catch (err: any) {
    return res.status(500).json({ error: 'fetch_failed', message: err?.message });
  }
}

/**
 * POST /api/migrate-legacy
 * Safely migrates legacy local storage data into centralized database
 */
export async function handleMigrateLegacy(req: ExpressReq, res: ExpressRes) {
  const actor = await resolveVerifiedRequestActor(req);
  if (!actor.authenticated || !actor.userId) {
    return res.status(401).json({ error: 'unauthorized', message: 'Valid session required to migrate data.' });
  }

  const body = req.body || {};
  const userId = actor.userId;
  const username = (body.username as string || '').replace(/^@+/, '').toLowerCase().trim();
  const verifiedEmail = actor.emailVerified ? actor.email : null;
  const profileData = body.profile || {};
  const blocks = Array.isArray(body.blocks) ? body.blocks : [];

  if (!username) {
    return res.status(400).json({ error: 'invalid_migration_payload' });
  }

  try {
    const existing = await dbGetProfile(username).catch(() => null);
    if (existing) {
      const authorized = await dbVerifyOwnership(username, userId, verifiedEmail);
      if (!authorized) {
        return res.status(403).json({ ok: false, error: 'unauthorized' });
      }
    } else {
      const claimRes = await dbClaimUsername(userId, username, {
        displayName: profileData?.displayName,
        bio: profileData?.bio,
        vibeId: profileData?.vibeId,
      }, verifiedEmail);
      if (!claimRes.ok && claimRes.error === 'already_claimed') {
        return res.status(409).json({ ok: false, error: 'already_claimed' });
      }
    }

    if (blocks.length > 0) {
      const saveRes = await dbSaveBlocks(username, blocks, userId, verifiedEmail);
      if (saveRes && !saveRes.ok) {
        return res.status(saveRes.error === 'unauthorized' ? 403 : 400).json({ ok: false, error: saveRes.error });
      }
    }

    return res.status(200).json({ ok: true, migrated: true, username });
  } catch (err: any) {
    return res.status(500).json({ error: 'migration_failed', message: err?.message });
  }
}

/**
 * POST /api/profile
 * Saves or updates profile in database with server-side ownership verification
 */
export async function handleSaveProfile(req: ExpressReq, res: ExpressRes) {
  const actor = await resolveVerifiedRequestActor(req);
  if (!actor.authenticated || !actor.userId) {
    return res.status(401).json({ error: 'unauthorized', message: 'Valid session required to save profile.' });
  }

  const body = req.body || {};
  const username = (body.username as string || '').replace(/^@+/, '').toLowerCase().trim();
  if (!username) {
    return res.status(400).json({ error: 'missing_username' });
  }
  const actorUserId = actor.userId;
  const verifiedEmail = actor.emailVerified ? actor.email : null;

  try {
    const existing = await dbGetProfile(username).catch(() => null);
    if (existing) {
      const authorized = await dbVerifyOwnership(username, actorUserId, verifiedEmail);
      if (!authorized) {
        return res.status(403).json({ error: 'unauthorized', message: 'You are not authorized to edit this page.' });
      }
    }

    // Never accept client-sent email, userId, plan, subscription, createdAt, or restricted status values
    const authoritativeEmail = existing?.primaryEmail ?? verifiedEmail ?? null;
    const resolvedPlanInfo = resolveEffectivePlan({
      email: authoritativeEmail,
      storedPlan: existing?.plan || 'free',
      createdAt: existing?.createdAt ?? null,
      subscription: existing?.subscription ?? null,
    });
    const resolvedPlan = resolvedPlanInfo.plan;

    const allowedClientStatuses = new Set(['active', 'private', 'unpublished']);
    const safeStatus =
      typeof body.status === 'string' && allowedClientStatuses.has(body.status)
        ? (body.status as 'active' | 'private' | 'unpublished')
        : undefined;

    const beforeSnapshot = await capturePageSnapshot(username).catch(() => null);
    const saveResult = await dbSaveProfile(
      {
        userId: actorUserId,
        username,
        displayName: body.displayName,
        bio: body.bio,
        avatarUrl: body.avatarUrl,
        avatarType: body.avatarType,
        avatarId: body.avatarId,
        vibeId: body.vibeId,
        buttonShape: body.buttonShape,
        socials: body.socials,
        socialsPosition: body.socialsPosition,
        primaryEmail: verifiedEmail ?? undefined,
        status: safeStatus,
        isPublished: body.isPublished,
        hideFooter: body.hideFooter,
        hideFromSearch: body.hideFromSearch,
        background:
          body.background === undefined
            ? undefined
            : body.background === null
              ? null
              : parseBackgroundConfig(body.background) || { ...DEFAULT_BACKGROUND_CONFIG },
        googleAnalyticsId: body.googleAnalyticsId,
        metaPixelId: body.metaPixelId,
        whatsappNumber: body.whatsappNumber,
        customSeoTitle: body.customSeoTitle,
        customSeoDescription: body.customSeoDescription,
        fontSettings: body.fontSettings,
        buttonColors: body.buttonColors,
        businessCard: body.businessCard,
        layoutSettings: body.layoutSettings,
        appearance: body.appearance,
      },
      { allowPrivilegedFields: false }
    );

    if (saveResult && !saveResult.ok) {
      if (saveResult.error === 'unauthorized') {
        return res.status(403).json({ error: 'unauthorized', message: 'You are not authorized to edit this page.' });
      }
      return res.status(400).json({ error: saveResult.error });
    }

    const savedAt = saveResult?.updatedAt || new Date().toISOString();
    const firebasePayload = saveResult?.profile
      ? {
          ...saveResult.profile,
          primaryEmail: authoritativeEmail,
          plan: resolvedPlan,
          subscription: existing?.subscription ?? null,
          updatedAt: savedAt,
        }
      : {
          username,
          displayName: body.displayName ?? existing?.displayName ?? username,
          bio: body.bio ?? existing?.bio ?? '',
          avatarUrl: body.avatarUrl ?? existing?.avatarUrl ?? null,
          vibeId: body.vibeId ?? existing?.vibeId ?? 'clean',
          socials: body.socials ?? existing?.socials ?? {},
          socialsPosition: body.socialsPosition ?? existing?.socialsPosition ?? 'top',
          isPublished: body.isPublished ?? existing?.isPublished ?? true,
          primaryEmail: authoritativeEmail,
          plan: resolvedPlan,
          subscription: existing?.subscription ?? null,
          updatedAt: savedAt,
        };

    await awaitFirebaseWrite(
      firebaseSaveProfile(username, firebasePayload, actorUserId),
      'saveProfile'
    );

    if (body.background !== undefined) {
      try {
        const keepUrls = new Set<string>();
        const savedBg = parseBackgroundConfig(firebasePayload.background ?? body.background);
        if (savedBg && 'imageUrl' in savedBg && typeof savedBg.imageUrl === 'string' && savedBg.imageUrl) {
          keepUrls.add(savedBg.imageUrl);
        }
        const appRef = firebasePayload.appearance || existing?.appearance;
        if (appRef?.background?.type === 'image' && appRef.background.assetId) {
          keepUrls.add(appRef.background.assetId);
        }
        const appState = await dbReadAppearanceState(username).catch(() => null);
        if (appState?.themes) {
          for (const t of appState.themes) {
            if (t?.data?.background?.type === 'image' && t.data.background.assetId) {
              keepUrls.add(t.data.background.assetId);
            }
          }
        }
        pruneOrphanedUserBackgrounds(username, Array.from(keepUrls));
      } catch {}
    }

    notifyProfileSeoChanged('updated', username).catch(() => {});
    invalidatePublicPageCache(username);
    recordRevisionAndAudit({
      actor: {
        userId: actorUserId,
        email: verifiedEmail,
        emailVerified: actor.emailVerified,
        source: 'dashboard',
        actorId: actorUserId,
        actorLabel: 'Dashboard',
      },
      username,
      before: beforeSnapshot,
      summary: 'Updated profile from dashboard',
      action: 'profile.update',
      targetType: 'profile',
      targetId: username,
    }).catch(() => {});

    return res.status(200).json({
      ok: true,
      plan: resolvedPlan,
      isPro: resolvedPlanInfo.isPro,
      planSource: resolvedPlanInfo.planSource,
      updatedAt: savedAt,
    });
  } catch (err: any) {
    return sendMutationError(res, err, 'save_failed');
  }
}

const AVATAR_DIR = path.resolve(process.cwd(), 'data', 'avatars');

/**
 * POST /api/avatar
 * Securely uploads and stores user avatar on server disk + durable DB/Firestore fallback
 */
export async function handleUploadAvatar(req: ExpressReq, res: ExpressRes) {
  const actor = await resolveVerifiedRequestActor(req);
  if (!actor.authenticated || !actor.userId) {
    return res.status(401).json({ error: 'unauthorized', message: 'Valid session required to update avatar.' });
  }

  const body = req.body || {};
  const username = (body.username as string || '').replace(/^@+/, '').toLowerCase().trim();
  const dataUrl = body.dataUrl as string;
  const userId = actor.userId;
  const verifiedEmail = actor.emailVerified ? actor.email : null;

  if (!username || !/^[a-z0-9._-]+$/.test(username)) {
    return res.status(400).json({ error: 'missing_username' });
  }

  if (!dataUrl || typeof dataUrl !== 'string') {
    return res.status(400).json({ error: 'missing_data_url' });
  }

  try {
    // Verify ownership strictly against authenticated caller identity
    const existing = await dbGetProfile(username);
    if (!existing) {
      return res.status(404).json({ error: 'profile_not_found', message: 'Profile not found.' });
    }
    const authorized = await dbVerifyOwnership(username, userId, verifiedEmail);
    if (!authorized) {
      return res.status(403).json({ error: 'unauthorized', message: 'You are not authorized to update this avatar.' });
    }

    const matches = dataUrl.match(/^data:(image\/[a-z0-9+.-]+);base64,(.+)$/i);
    if (!matches || matches.length !== 3) {
      return res.status(400).json({ error: 'invalid_data_url' });
    }

    const buffer = Buffer.from(matches[2], 'base64');
    if (buffer.length > 300_000) {
      return res.status(400).json({ error: 'avatar_too_large', message: 'Please upload a smaller image (under 300 KB).' });
    }

    if (!fs.existsSync(AVATAR_DIR)) {
      fs.mkdirSync(AVATAR_DIR, { recursive: true });
    }

    const avatarFile = path.join(AVATAR_DIR, `${username}.jpg`);
    fs.writeFileSync(avatarFile, buffer);

    const avatarUrl = `/api/avatar/${username}?v=${Date.now()}`;

    const updatedAvatarProfile = {
      userId,
      username,
      avatarUrl,
      avatarData: dataUrl,
      avatarType: 'uploaded' as const,
      avatarId: null,
      primaryEmail: verifiedEmail ?? undefined,
    };
    const saveRes = await dbSaveProfile(updatedAvatarProfile, { allowPrivilegedFields: false });
    if (saveRes && !saveRes.ok) {
      return res.status(saveRes.error === 'unauthorized' ? 403 : 400).json({ error: saveRes.error });
    }
    await awaitFirebaseWrite(
      firebaseSaveProfile(username, saveRes?.profile || { ...existing, ...updatedAvatarProfile }, existing.userId || userId),
      'saveProfile'
    );

    invalidatePublicPageCache(username);
    notifyProfileSeoChanged('updated', username).catch(() => {});
    return res.status(200).json({ ok: true, avatarUrl, avatarType: 'uploaded', avatarId: null });
  } catch (err: any) {
    return sendMutationError(res, err, 'upload_failed');
  }
}

/**
 * GET /api/avatar/:username
 * Serves user avatar image with disk cache and durable DB/Firestore avatarData fallback
 */
export async function handleServeAvatar(req: ExpressReq, res: ExpressRes) {
  const username = (req.params.username as string || '').replace(/^@+/, '').toLowerCase().trim();
  if (!username || !/^[a-z0-9._-]+$/.test(username)) {
    return res.status(400).end();
  }

  const avatarFile = path.join(AVATAR_DIR, `${username}.jpg`);
  if (fs.existsSync(avatarFile)) {
    const stats = fs.statSync(avatarFile);
    const etag = `"${Math.floor(stats.mtimeMs).toString(36)}-${stats.size.toString(36)}"`;
    res.setHeader('Content-Type', 'image/jpeg');
    res.setHeader('Cache-Control', 'public, max-age=120, stale-while-revalidate=86400');
    res.setHeader('ETag', etag);

    if (req.headers['if-none-match'] === etag) {
      return res.status(304).end();
    }
    return res.sendFile(avatarFile);
  }

  // Fallback to durable avatarData stored in DB/Firestore when container disk is ephemeral
  try {
    let prof = await dbGetProfile(username).catch(() => null);
    if (!prof?.avatarData) {
      prof = await withTimeout(firebaseGetProfile(username), null);
    }
    if (prof?.avatarData && typeof prof.avatarData === 'string') {
      const matches = prof.avatarData.match(/^data:(image\/[a-z0-9+.-]+);base64,(.+)$/i);
      if (matches && matches.length === 3) {
        const mime = matches[1].toLowerCase();
        const buffer = Buffer.from(matches[2], 'base64');
        try {
          if (!fs.existsSync(AVATAR_DIR)) {
            fs.mkdirSync(AVATAR_DIR, { recursive: true });
          }
          fs.writeFileSync(avatarFile, buffer);
        } catch {}
        res.setHeader('Content-Type', mime);
        res.setHeader('Cache-Control', 'public, max-age=120, stale-while-revalidate=86400');
        return res.status(200).send(buffer);
      }
    }
  } catch {}

  return res.status(404).end();
}

/**
 * POST /api/background/upload
 * Validates & stores custom uploaded background image (PNG/JPG/WebP/AVIF <= 5MB)
 */
export async function handleUploadBackground(req: ExpressReq, res: ExpressRes) {
  const actor = await resolveVerifiedRequestActor(req);
  if (!actor.authenticated || !actor.userId) {
    return res.status(401).json({ ok: false, error: 'unauthorized', message: 'Valid session required to upload background.' });
  }

  const body = req.body || {};
  const username = (body.username as string || '').replace(/^@+/, '').toLowerCase().trim();
  const dataUrl = body.dataUrl as string;
  const userId = actor.userId;
  const verifiedEmail = actor.emailVerified ? actor.email : null;

  if (!username) {
    return res.status(400).json({ ok: false, error: 'missing_username' });
  }
  if (!dataUrl || typeof dataUrl !== 'string') {
    return res.status(400).json({ ok: false, error: 'missing_data_url' });
  }

  try {
    const existing = await dbGetProfile(username).catch(() => null);
    if (!existing) {
      return res.status(404).json({ ok: false, error: 'profile_not_found' });
    }
    const authorized = await dbVerifyOwnership(username, userId, verifiedEmail);
    if (!authorized) {
      return res.status(403).json({ ok: false, error: 'unauthorized', message: 'Not authorized to upload background for this profile.' });
    }

    const saved = saveUploadedBackgroundImage(username, dataUrl);
    if (!saved.ok) {
      return res.status(saved.status).json({ ok: false, error: saved.error });
    }
    return res.status(200).json({ ok: true, url: saved.url, mime: saved.mime, size: saved.size });
  } catch (err: any) {
    return res.status(500).json({ ok: false, error: 'upload_failed', message: err?.message });
  }
}

/**
 * GET /api/backgrounds/:username/:file
 * Securely serves uploaded profile background image
 */
export async function handleServeBackground(req: ExpressReq, res: ExpressRes) {
  const username = (req.params.username as string || '').replace(/^@+/, '').toLowerCase().trim();
  const file = String(req.params.file || '').trim();
  if (!username || !file) {
    return res.status(400).end();
  }

  const found = resolveBackgroundFilePath(username, file);
  if (!found) {
    return res.status(404).end();
  }

  const stats = fs.statSync(found.filePath);
  const etag = `"${Math.floor(stats.mtimeMs).toString(36)}-${stats.size.toString(36)}"`;
  res.setHeader('Content-Type', found.mime);
  res.setHeader('Cache-Control', 'public, max-age=3600, stale-while-revalidate=86400');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('ETag', etag);

  if (req.headers['if-none-match'] === etag) {
    return res.status(304).end();
  }
  return res.sendFile(found.filePath);
}

/**
 * GET /api/blocks?username=...
 * Retrieves owner's blocks
 */
export async function handleGetBlocks(req: ExpressReq, res: ExpressRes) {
  res.setHeader('Cache-Control', 'no-store, max-age=0, must-revalidate');
  const username = (req.query.username as string || '').replace(/^@+/, '').toLowerCase().trim();
  if (!username) {
    return res.status(400).json({ error: 'missing_username' });
  }

  try {
    const synced = await resolveAuthoritativeBlocks({ username });
    return res.status(200).json(synced);
  } catch (err: any) {
    return res.status(500).json({ error: 'fetch_failed', message: err?.message });
  }
}

/**
 * POST /api/blocks
 * Saves owner's blocks
 */
export async function handleSaveBlocks(req: ExpressReq, res: ExpressRes) {
  res.setHeader('Cache-Control', 'no-store, max-age=0, must-revalidate');
  const actor = await resolveVerifiedRequestActor(req);
  if (!actor.authenticated || !actor.userId) {
    return res.status(401).json({ error: 'unauthorized', message: 'Valid session required to save blocks.' });
  }

  const body = req.body || {};
  const username = (body.username as string || '').replace(/^@+/, '').toLowerCase().trim();
  const blocks = Array.isArray(body.blocks) ? body.blocks : [];
  const userId = actor.userId;
  const primaryEmail = actor.emailVerified ? actor.email : null;

  if (!username) {
    return res.status(400).json({ error: 'missing_username' });
  }

  const sanitizedBlocks = blocks.map((b: any, idx: number) => {
    if (!b || typeof b !== 'object') return b;
    const base = {
      ...b,
      position: idx,
      isActive: b.isActive !== false,
      isArchived: Boolean(b.isArchived),
    };
    if (!base.embedMeta) return base;
    const explicitLook =
      typeof base.embedMeta.lookStyle === 'string' && base.embedMeta.lookStyle
        ? base.embedMeta.lookStyle
        : null;
    return {
      ...base,
      embedMeta: sanitizeEmbedMetaBannerForSave(base.embedMeta, explicitLook, {
        allowDataUrl: false,
      }),
    };
  });

  try {
    const beforeBlocksSnapshot = await capturePageSnapshot(username).catch(() => null);
    const prevBlocks = await dbGetBlocks(username).catch(() => []);
    const prevBannerUrls = Array.from(collectReferencedCardBannerUrls(prevBlocks));
    const savedAt = new Date().toISOString();

    const result = await dbSaveBlocks(username, sanitizedBlocks, userId || undefined, primaryEmail, savedAt);
    if (result && !result.ok) {
      if (result.error === 'unauthorized') {
        return res.status(403).json({ error: 'unauthorized', message: 'You are not authorized to edit this page.' });
      }
      return res.status(400).json({ error: result.error });
    }
    try {
      await awaitFirebaseWrite(firebaseSaveBlocks(username, sanitizedBlocks, userId || undefined, savedAt), 'saveBlocks');
    } catch (fbErr) {
      await dbSaveBlocks(username, prevBlocks, userId || undefined, primaryEmail).catch(() => {});
      throw fbErr;
    }
    try {
      cleanupUnreferencedUserCardBanners(username, sanitizedBlocks, prevBannerUrls);
    } catch {}
    invalidatePublicPageCache(username);
    notifyProfileSeoChanged('updated', username).catch(() => {});
    recordRevisionAndAudit({
      actor: {
        userId,
        email: primaryEmail,
        emailVerified: actor.emailVerified,
        source: 'dashboard',
        actorId: userId,
        actorLabel: 'Dashboard',
      },
      username,
      before: beforeBlocksSnapshot,
      summary: `Saved ${sanitizedBlocks.length} blocks from dashboard`,
      action: 'blocks.save',
      targetType: 'block',
      targetId: username,
      metadata: { count: sanitizedBlocks.length },
    }).catch(() => {});

    const protectedSet = new Set(await dbGetProtectedLinkIds(username).catch(() => []));
    const authoritativeBlocks = sanitizedBlocks.map((b: any) =>
      protectedSet.has(String(b?.id || '')) && !b?.isProtected ? { ...b, isProtected: true } : b
    );
    return res.status(200).json({ ok: true, blocks: authoritativeBlocks, updatedAt: savedAt });
  } catch (err: any) {
    return sendMutationError(res, err, 'save_failed');
  }
}

/**
 * POST /api/contacts
 * Visitor submits contact details
 */
export async function handleSaveContact(req: ExpressReq, res: ExpressRes) {
  const body = req.body || {};
  const username = (body.username as string || '').toLowerCase().trim();
  const linkId = body.linkId as string;

  if (!username || !linkId) {
    return res.status(400).json({ error: 'invalid_request' });
  }

  if (body.hp) {
    // Honeypot caught spam bot
    return res.status(200).json({ ok: true });
  }

  try {
    const id = `c_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const contactData = {
      id,
      userId: body.userId || 'owner',
      username,
      linkId,
      email: body.email || null,
      phone: body.phone || null,
      consentText: body.consentText || null,
      source: body.source || null,
      formTitle: body.formTitle || body.source || null,
    };
    await dbSaveContact(contactData);
    await awaitFirebaseWrite(firebaseSaveContact(username, contactData), 'saveContact');

    return res.status(200).json({ ok: true });
  } catch (err: any) {
    return sendMutationError(res, err, 'submit_failed');
  }
}

/**
 * GET /api/contacts?username=...
 * Owner retrieves collected contacts (strictly scoped to username)
 */
export async function handleGetContacts(req: ExpressReq, res: ExpressRes) {
  const actor = await resolveVerifiedRequestActor(req);
  if (!actor.authenticated || !actor.userId) {
    return res.status(401).json({ error: 'unauthorized', message: 'Sign in required to view contacts.' });
  }

  const username = (req.query.username as string || '').replace(/^@+/, '').toLowerCase().trim();
  const search = (req.query.search as string || '').toLowerCase().trim();
  const page = Math.max(1, parseInt(req.query.page as string, 10) || 1);
  const pageSize = Math.max(1, parseInt(req.query.pageSize as string, 10) || 20);

  if (!username) {
    return res.status(400).json({ error: 'missing_username' });
  }

  const authorized = await dbVerifyOwnership(username, actor.userId, actor.emailVerified ? actor.email : null);
  if (!authorized) {
    return res.status(403).json({ error: 'unauthorized', message: 'You are not authorized to view these contacts.' });
  }

  try {
    let contacts = await dbGetContacts(username);
    if (!contacts || contacts.length === 0) {
      const fbContacts = await Promise.race([
        firebaseGetContacts(username).catch(() => []),
        new Promise<any[]>((resolve) => setTimeout(() => resolve([]), 1800)),
      ]);
      if (fbContacts && fbContacts.length > 0) {
        contacts = fbContacts;
      }
    }
    if (search) {
      contacts = contacts.filter((c: any) =>
        (c.email && c.email.toLowerCase().includes(search)) ||
        (c.phone && c.phone.toLowerCase().includes(search)) ||
        (c.formTitle && c.formTitle.toLowerCase().includes(search))
      );
    }
    const total = contacts.length;
    const from = (page - 1) * pageSize;
    const rows = contacts.slice(from, from + pageSize);
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    return res.status(200).json({ rows, total });
  } catch (err: any) {
    return res.status(500).json({ error: 'fetch_failed', message: err?.message });
  }
}

/**
 * DELETE /api/contacts
 * Owner deletes contact(s)
 */
export async function handleDeleteContacts(req: ExpressReq, res: ExpressRes) {
  const actor = await resolveVerifiedRequestActor(req);
  if (!actor.authenticated || !actor.userId) {
    return res.status(401).json({ error: 'unauthorized', message: 'Sign in required to delete contacts.' });
  }

  const body = req.body || {};
  const username = (req.query.username as string || body.username as string || '').replace(/^@+/, '').toLowerCase().trim();
  const contactId = (req.query.id as string || req.query.contactId as string || body.contactId as string || body.id as string || '').trim();
  const all = Boolean(req.query.all === 'true' || body.all);

  if (!username) {
    return res.status(400).json({ error: 'missing_username', message: 'Username is required.' });
  }

  const authorized = await dbVerifyOwnership(username, actor.userId, actor.emailVerified ? actor.email : null);
  if (!authorized) {
    return res.status(403).json({ error: 'unauthorized', message: 'You are not authorized to delete these contacts.' });
  }

  try {
    if (all) {
      await dbDeleteAllContacts(username);
      await awaitFirebaseWrite(firebaseDeleteAllContacts(username), 'deleteAllContacts');
    } else if (contactId) {
      await dbDeleteContact(username, contactId);
      await awaitFirebaseWrite(firebaseDeleteContact(username, contactId), 'deleteContact');
    }
    return res.status(200).json({ ok: true });
  } catch (err: any) {
    return sendMutationError(res, err, 'delete_failed');
  }
}

/**
 * POST /api/unlock-link
 * Visitor provides password to unlock a link
 */
export async function handleUnlockLink(req: ExpressReq, res: ExpressRes) {
  const { linkId, password, username } = req.body || {};
  const cleanLinkId = typeof linkId === 'string' ? linkId.trim() : '';
  const cleanPwd = typeof password === 'string' ? password.trim() : '';
  const cleanUser = typeof username === 'string' ? username.replace(/^@+/, '').toLowerCase().trim() : '';

  if (!cleanLinkId || !cleanPwd) {
    return res.status(400).json({ ok: false, reason: 'wrong_password' });
  }

  try {
    const isMatch = await dbVerifyLinkPassword(cleanLinkId, cleanPwd, cleanUser || undefined);
    if (!isMatch) {
      return res.status(200).json({ ok: false, reason: 'wrong_password' });
    }

    // Locate real target URL across local per-user store and Firebase fallback
    const localFound = await dbFindBlockForUnlock(cleanLinkId, cleanUser || undefined);
    let realUrl: string | null = localFound.block?.url || null;
    const ownerUsername = localFound.username || cleanUser || null;

    if (!realUrl && ownerUsername) {
      const fbBlocks = await Promise.race([
        firebaseGetBlocks(ownerUsername).catch(() => []),
        new Promise<any[]>((resolve) => setTimeout(() => resolve([]), 2500)),
      ]);
      const fbTarget = fbBlocks.find((b) => b.id === cleanLinkId);
      if (fbTarget?.url) {
        realUrl = fbTarget.url;
      }
    }

    if (!realUrl) {
      return res.status(200).json({ ok: false, reason: 'not_found' });
    }

    return res.status(200).json({ ok: true, url: realUrl });
  } catch {
    return res.status(500).json({ ok: false, reason: 'network' });
  }
}

/**
 * POST /api/link-password
 * Owner sets or removes password on a link and syncs block.isProtected state
 */
export async function handleSetLinkPassword(req: ExpressReq, res: ExpressRes) {
  const actor = await resolveVerifiedRequestActor(req);
  if (!actor.authenticated || !actor.userId) {
    return res.status(401).json({ ok: false, error: 'unauthorized', message: 'Sign in required to manage link passwords.' });
  }

  const { linkId, password, remove, username } = req.body || {};
  const cleanLinkId = typeof linkId === 'string' ? linkId.trim() : '';
  const cleanUser = typeof username === 'string' ? username.replace(/^@+/, '').toLowerCase().trim() : '';
  if (!cleanLinkId) {
    return res.status(400).json({ ok: false, error: 'missing_link_id' });
  }

  try {
    const verifiedEmail = actor.emailVerified ? actor.email : null;
    const ownerProfile = cleanUser
      ? await dbGetProfile(cleanUser).catch(() => null)
      : await dbGetProfileByUserId(actor.userId, verifiedEmail).catch(() => null);
    if (!ownerProfile || !ownerProfile.username) {
      return res.status(404).json({ ok: false, error: 'profile_not_found' });
    }
    const targetUsername = String(ownerProfile.username).replace(/^@+/, '').toLowerCase().trim();
    const authorized = await dbVerifyOwnership(targetUsername, actor.userId, verifiedEmail);
    if (!authorized) {
      return res.status(403).json({ ok: false, error: 'unauthorized', message: 'You are not authorized to manage passwords for this page.' });
    }

    const ownerBlocks = await dbGetBlocks(targetUsername).catch(() => []);
    if (!ownerBlocks.some((b: any) => String(b?.id || '') === cleanLinkId)) {
      return res.status(404).json({ ok: false, error: 'link_not_found', message: 'Link does not belong to this profile.' });
    }

    if (remove) {
      await dbClearLinkPassword(cleanLinkId, targetUsername);
    } else {
      if (!password || typeof password !== 'string' || password.trim().length < 4 || password.trim().length > 64) {
        return res.status(400).json({ ok: false, error: 'invalid_password' });
      }
      await dbSetLinkPassword(cleanLinkId, password.trim(), targetUsername);
    }

    const updatedBlocks = await dbGetBlocks(targetUsername).catch(() => []);
    if (updatedBlocks.length > 0) {
      await Promise.race([
        firebaseSaveBlocks(targetUsername, updatedBlocks).catch(() => {}),
        new Promise((resolve) => setTimeout(resolve, 1800)),
      ]);
    }
    invalidatePublicPageCache(targetUsername);

    return res.status(200).json({ ok: true, isProtected: !remove });
  } catch (err: any) {
    return res.status(500).json({ ok: false, error: 'password_failed', message: err?.message });
  }
}

/**
 * GET /api/link-password/status?username=...
 * Returns list of block IDs currently password-protected for the authenticated owner
 */
export async function handleGetProtectedLinkIds(req: ExpressReq, res: ExpressRes) {
  const actor = await resolveVerifiedRequestActor(req);
  if (!actor.authenticated || !actor.userId) {
    return res.status(401).json({ ok: false, error: 'unauthorized', protectedIds: [] });
  }

  const username = String(req.query.username || '').replace(/^@+/, '').toLowerCase().trim();
  if (!username) {
    return res.status(400).json({ ok: false, error: 'missing_username', protectedIds: [] });
  }

  const authorized = await dbVerifyOwnership(username, actor.userId, actor.emailVerified ? actor.email : null);
  if (!authorized) {
    return res.status(403).json({ ok: false, error: 'unauthorized', protectedIds: [] });
  }

  try {
    const protectedIds = await dbGetProtectedLinkIds(username);
    return res.status(200).json({ ok: true, protectedIds });
  } catch {
    return res.status(200).json({ ok: true, protectedIds: [] });
  }
}

/**
 * POST /api/account/delete
 * Soft-deletes account for 3-day grace window (takes page offline, locks username, preserves data until expiry or re-login)
 */
export async function handleDeleteAccount(req: ExpressReq, res: ExpressRes) {
  const actor = await resolveVerifiedRequestActor(req);
  if (!actor.authenticated || !actor.userId) {
    return res.status(401).json({ error: 'unauthorized', message: 'Valid session required to delete account.' });
  }

  const body = req.body || {};
  const username = (body.username as string || '').replace(/^@+/, '').toLowerCase().trim();
  const userId = actor.userId;
  const primaryEmail = actor.emailVerified ? actor.email : null;

  if (!username) {
    return res.status(400).json({ error: 'missing_username' });
  }

  try {
    const result = await dbSoftDeleteAccount(username, userId || undefined, primaryEmail);
    if (result && !result.ok) {
      if (result.error === 'unauthorized') {
        return res.status(403).json({ error: 'unauthorized', message: 'You are not authorized to delete this page.' });
      }
      return res.status(400).json({ error: result.error });
    }
    await awaitFirebaseWrite(
      firebaseSoftDeleteAccount(username, userId || undefined, result.deletedAt, result.purgeAt),
      'softDeleteAccount'
    );
    notifyProfileSeoChanged('deleted', username).catch(() => {});
    invalidatePublicPageCache(username);
    return res.status(200).json({
      ok: true,
      status: 'deleted_pending',
      deletedAt: result.deletedAt,
      purgeAt: result.purgeAt,
      gracePeriodDays: ACCOUNT_DELETE_GRACE_DAYS,
    });
  } catch (err: any) {
    return sendMutationError(res, err, 'delete_failed');
  }
}

/**
 * POST /api/analytics/event
 * Persists page view & link click analytics events cross-device
 */
export async function handleRecordAnalyticsEvent(req: ExpressReq, res: ExpressRes) {
  const body = req.body || {};
  const username = (body.username as string || '').replace(/^@+/, '').toLowerCase().trim();
  const isClick =
    body.eventType === 'link_click' ||
    body.eventType === 'click' ||
    body.type === 'click' ||
    body.type === 'link_click';
  const eventType = isClick ? 'link_click' : 'page_view';
  if (!username) {
    return res.status(400).json({ error: 'missing_username' });
  }

  try {
    const ua = String(req.headers['user-agent'] || '');
    const rawDev = typeof body.device === 'string' ? body.device.trim().toLowerCase() : '';
    const uaDevice = detectDevice(ua);
    const device =
      rawDev === 'mobile' || rawDev === 'tablet' || rawDev === 'desktop'
        ? rawDev
        : uaDevice !== 'other'
          ? uaDevice
          : rawDev === 'other'
            ? 'other'
            : 'desktop';

    const rawSource = typeof (body.referrer ?? body.source) === 'string'
      ? String(body.referrer ?? body.source)
      : '';
    const normSource = normalizeAnalyticsSource(rawSource, 'iveo.site');
    const referrer = normSource === '' ? 'direct' : normSource;

    const country = body.country || String(req.headers['x-vercel-ip-country'] || req.headers['cf-ipcountry'] || 'IN');

    await dbRecordAnalyticsEvent({
      username,
      eventType,
      blockId: body.blockId || null,
      country,
      referrer,
      device,
    });
    return res.status(200).json({ ok: true });
  } catch (err: any) {
    return res.status(500).json({ error: 'analytics_record_failed', message: err?.message });
  }
}

/**
 * GET /api/analytics?username=...&from=...&to=...&isPro=...
 */
export async function handleGetAnalytics(req: ExpressReq, res: ExpressRes) {
  const actor = await resolveVerifiedRequestActor(req);
  if (!actor.authenticated || !actor.userId) {
    return res.status(401).json({ error: 'unauthorized', message: 'Sign in required to view analytics.' });
  }

  const username = (req.query.username as string || '').replace(/^@+/, '').toLowerCase().trim();
  if (!username) {
    return res.status(400).json({ error: 'missing_username' });
  }

  const verifiedEmail = actor.emailVerified ? actor.email : null;
  const authorized = await dbVerifyOwnership(username, actor.userId, verifiedEmail);
  if (!authorized) {
    return res.status(403).json({ error: 'unauthorized', message: 'You are not authorized to view analytics for this page.' });
  }

  const now = new Date();
  const defaultFrom = new Date(now);
  defaultFrom.setDate(defaultFrom.getDate() - 7);
  const rawFrom = req.query.from ? String(req.query.from).trim() : '';
  const rawTo = req.query.to ? String(req.query.to).trim() : '';
  const fromDate = rawFrom ? new Date(rawFrom) : defaultFrom;
  const toDate = rawTo ? new Date(rawTo) : now;
  if (/^\d{4}-\d{2}-\d{2}$/.test(rawTo) && !Number.isNaN(toDate.getTime())) {
    toDate.setUTCHours(23, 59, 59, 999);
  }

  try {
    // Always compute Pro status server-side — never trust req.query.isPro
    const profile = await dbGetProfile(username).catch(() => null);
    const planInfo = resolveEffectivePlan({
      email: profile?.primaryEmail || verifiedEmail,
      storedPlan: profile?.plan || 'free',
      createdAt: profile?.createdAt ?? null,
      subscription: profile?.subscription ?? null,
    });

    const data = await dbGetAnalytics(
      username,
      Number.isNaN(fromDate.getTime()) ? defaultFrom : fromDate,
      Number.isNaN(toDate.getTime()) ? now : toDate,
      planInfo.isPro
    );
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    return res.status(200).json({ ...data, isPro: planInfo.isPro });
  } catch (err: any) {
    return res.status(500).json({ error: 'analytics_fetch_failed', message: err?.message });
  }
}

/**
 * GET /api/integrations/buymeacoffee?url=...
 * Server-side Buy Me a Coffee profile & live Creator API fetcher (token stays server-only)
 */
export async function handleBuyMeACoffee(req: ExpressReq, res: ExpressRes) {
  const rawUrl = String(req.query.url || req.query.slug || '').trim();
  if (!rawUrl) {
    return res.status(400).json({ ok: false, error: 'missing_url' });
  }

  try {
    const profile = await fetchBuyMeACoffeeProfile(rawUrl);
    if (!profile) {
      return res.status(400).json({
        ok: false,
        error: 'invalid_buymeacoffee_url',
        message: 'Enter a valid buymeacoffee.com/username link.',
      });
    }
    return res.status(200).json({ ok: true, profile });
  } catch (err: any) {
    return res.status(500).json({ ok: false, error: 'bmc_fetch_failed', message: err?.message });
  }
}

function normalizeOriginProtocol(rawOrigin: string): string {
  try {
    const parsed = new URL(rawOrigin);
    const host = parsed.hostname.toLowerCase();
    const isLocal = host === 'localhost' || host === '127.0.0.1' || host.endsWith('.localhost');
    if (!isLocal) parsed.protocol = 'https:';
    return parsed.origin;
  } catch {
    return getCanonicalSiteOrigin();
  }
}

function getExpressRequestOrigin(req: ExpressReq): string {
  const rawHost = String(req.get?.('x-forwarded-host') || req.get?.('host') || req.headers?.host || 'iveo.site');
  const host = rawHost.split(',')[0].trim();
  const protoHeader = String(req.headers?.['x-forwarded-proto'] || req.protocol || 'https');
  const proto = protoHeader.split(',')[0].trim().toLowerCase() === 'http' ? 'http' : 'https';
  const isLocal = host.includes('localhost') || host.startsWith('127.');
  const effectiveProto = isLocal ? proto : 'https';
  return `${effectiveProto}://${host}`;
}

/**
 * GET /api/integrations/youtube?url=...
 */
export async function handleYouTubeShowcase(req: ExpressReq, res: ExpressRes) {
  const rawUrl = String(req.query.url || req.query.channel || '').trim();
  if (!rawUrl) {
    return res.status(400).json({ ok: false, error: 'missing_url', message: 'Enter a YouTube channel or @handle.' });
  }

  try {
    const channel = await fetchYouTubeShowcase(rawUrl);
    if (!channel) {
      return res.status(400).json({
        ok: false,
        error: 'invalid_youtube_url',
        message: 'Enter a valid YouTube @handle, channel URL, or video URL.',
      });
    }
    return res.status(200).json({ ok: true, channel });
  } catch (err: any) {
    return res.status(500).json({ ok: false, error: 'youtube_fetch_failed', message: err?.message });
  }
}

/**
 * GET /api/oauth/youtube/url?origin=...
 * Builds Google OAuth URL pointing to /api/oauth/youtube/callback
 */
export async function handleYouTubeOAuthUrl(req: ExpressReq, res: ExpressRes) {
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  const clientOrigin = typeof req.query.origin === 'string' ? req.query.origin.trim() : '';
  const origin = /^https?:\/\//i.test(clientOrigin)
    ? normalizeOriginProtocol(clientOrigin)
    : getExpressRequestOrigin(req);
  const mode = req.query.mode === 'redirect' ? 'redirect' : 'popup';
  const returnTo =
    typeof req.query.returnTo === 'string' ? sanitizeOAuthReturnTo(req.query.returnTo) : null;
  const pollId =
    typeof req.query.pollId === 'string' ? sanitizeOAuthPollId(req.query.pollId) : null;
  const ownerKey = String(
    req.query.username || req.query.userId || req.headers['x-user-id'] || ''
  ).trim() || null;

  const built = buildYouTubeOAuthUrl(origin, { mode, returnTo, ownerKey, pollId });
  if (!built) {
    return res.status(503).json({
      ok: false,
      error: 'oauth_not_configured',
      message: 'Google YouTube OAuth is not configured on the server.',
    });
  }
  return res.status(200).json({ ok: true, url: built.url, redirectUri: built.redirectUri, pollId });
}

/**
 * GET /api/oauth/youtube/callback (and trailing slash)
 * Exchanges Google OAuth code for tokens & returns popup HTML or safe redirect token
 */
export async function handleYouTubeOAuthCallback(req: ExpressReq, res: ExpressRes) {
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  const code = typeof req.query.code === 'string' ? req.query.code.trim() : '';
  const oauthError = typeof req.query.error === 'string' ? req.query.error.trim() : '';
  const stateParam = typeof req.query.state === 'string' ? req.query.state : undefined;

  const sendPopupHtml = (payload: Record<string, any>) => {
    const safeJson = JSON.stringify(payload).replace(/</g, '\\u003c').replace(/>/g, '\\u003e');
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    return res.status(200).send(`<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><title>YouTube Connection</title></head>
<body style="font-family:system-ui,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;background:#fafafa;color:#111;">
  <div style="text-align:center;padding:24px;">
    <p style="font-size:15px;font-weight:600;margin:0 0 8px;">${payload.type === 'IVEO_YOUTUBE_OAUTH_SUCCESS' ? 'YouTube connected to Iveo' : 'Could not connect YouTube'}</p>
    <p style="font-size:13px;color:#666;margin:0 0 12px;">This window will close automatically.</p>
    <a href="/dashboard" style="font-size:12px;color:#555;text-decoration:underline;">Return to dashboard</a>
  </div>
  <script>
    (function(){
      var data = ${safeJson};
      try {
        if (window.opener) {
          window.opener.postMessage(data, '*');
        }
      } catch (e) {}
      try {
        if (typeof BroadcastChannel !== 'undefined') {
          var bc = new BroadcastChannel('iveo_yt_oauth');
          bc.postMessage(data);
          bc.close();
        }
      } catch (e) {}
      try {
        localStorage.setItem('iveo_yt_oauth_result', JSON.stringify(data));
      } catch (e) {}
      setTimeout(function(){ window.close(); }, 350);
    })();
  </script>
</body>
</html>`);
  };

  const consumed = consumeOAuthState(stateParam, 'youtube');
  if (consumed.ok === false) {
    return sendPopupHtml({
      type: 'IVEO_YOUTUBE_OAUTH_ERROR',
      error: 'Authorization session expired or invalid. Try connecting again.',
    });
  }

  const sendResult = (payload: Record<string, any>) => {
    if (consumed.record.pollId) {
      storeOAuthPollResult(consumed.record.pollId, payload);
    }
    if (consumed.record.mode === 'redirect') {
      const targetPath = sanitizeOAuthReturnTo(consumed.record.returnTo) || '/dashboard';
      const sep = targetPath.includes('?') ? '&' : '?';
      if (payload.type === 'IVEO_YOUTUBE_OAUTH_ERROR') {
        return res.redirect(
          302,
          `${targetPath}${sep}iveo_oauth_error=${encodeURIComponent(String(payload.error || 'Authorization failed.'))}`
        );
      }
      const token = storeOAuthRedirectResult(payload);
      return res.redirect(302, `${targetPath}${sep}iveo_oauth_result=${encodeURIComponent(token)}`);
    }
    return sendPopupHtml(payload);
  };

  if (oauthError || !code) {
    return sendResult({
      type: 'IVEO_YOUTUBE_OAUTH_ERROR',
      error: oauthError || 'Authorization was cancelled.',
    });
  }

  try {
    const channel = await exchangeYouTubeOAuthCode(
      code,
      consumed.record.redirectUri,
      consumed.record.ownerKey
    );
    return sendResult({
      type: 'IVEO_YOUTUBE_OAUTH_SUCCESS',
      channel,
    });
  } catch (err: any) {
    return sendResult({
      type: 'IVEO_YOUTUBE_OAUTH_ERROR',
      error: redactSecrets(err?.message || 'Failed to read YouTube channel details.'),
    });
  }
}

/**
 * GET /api/integrations/embed?url=...&forceRefresh=1&blockId=...
 * Server-side metadata enrichment for social & media links via APIs and OpenGraph
 */
export async function handleSocialEmbedLookup(req: ExpressReq, res: ExpressRes) {
  const rawUrl = String(req.query.url || '').trim();
  if (!rawUrl) {
    return res.status(400).json({ ok: false, error: 'missing_url', message: 'Paste a link to inspect.' });
  }

  if (/^https?:\/\//i.test(rawUrl)) {
    const ssrf = await validateExternalFetchUrl(rawUrl);
    if (ssrf.ok === false) {
      return res.status(400).json({
        ok: false,
        error: 'forbidden_url',
        message: 'That URL cannot be inspected.',
      });
    }
  }

  const rateKey =
    String(req.headers['x-user-id'] || req.ip || req.socket?.remoteAddress || 'anon').trim();
  const rate = checkEmbedLookupRateLimit(rateKey, 20);
  if (!rate.allowed) {
    if (rate.retryAfterSec) res.setHeader('Retry-After', String(rate.retryAfterSec));
    return res.status(429).json({
      ok: false,
      error: 'rate_limited',
      message: 'Too many lookups right now. Wait a moment and try again.',
    });
  }

  const forceRefresh = req.query.forceRefresh === '1' || req.query.forceRefresh === 'true';
  const blockId = String(req.query.blockId || '').trim();
  if (forceRefresh && blockId) {
    const cooldown = checkBlockRefreshCooldown(blockId);
    if (!cooldown.allowed) {
      if (cooldown.retryAfterSec) res.setHeader('Retry-After', String(cooldown.retryAfterSec));
      return res.status(429).json({
        ok: false,
        error: 'refresh_cooldown',
        message: `Wait ${cooldown.retryAfterSec || 60} seconds before refreshing this card again.`,
      });
    }
  }

  try {
    const result = await fetchSocialEmbedMetadata(rawUrl, { forceRefresh });
    if (result) {
      return res.status(200).json({
        ok: true,
        provider: result.parsed.provider,
        canonicalUrl: result.parsed.canonicalUrl,
        suggestedTitle: result.suggestedTitle,
        embed: result.embedMeta,
        embedMeta: result.embedMeta,
      });
    }

    const universal = await fetchUniversalSocialLinkMetadata(rawUrl, { forceRefresh });
    if (universal) {
      return res.status(200).json({
        ok: true,
        provider: universal.provider,
        canonicalUrl: universal.canonicalUrl,
        suggestedTitle: universal.suggestedTitle,
        embed: universal.embedMeta,
        embedMeta: universal.embedMeta,
        isGenericLink: Boolean(universal.isGenericLink),
      });
    }

    return res.status(400).json({
      ok: false,
      error: 'unsupported_embed_url',
      message: 'Paste a valid web link (for example https://example.com).',
    });
  } catch (err: any) {
    return res.status(500).json({
      ok: false,
      error: 'embed_lookup_failed',
      message: redactSecrets(err?.message || 'Could not inspect link.'),
    });
  }
}

/**
 * GET /api/integrations/pinterest/me
 * Owner-only development helper for importing the owner's configured Pinterest token profile.
 * Never serves the owner's token to other creators or public visitors.
 */
export async function handlePinterestTokenProfile(req: ExpressReq, res: ExpressRes) {
  const adminActor = await requireVerifiedAdmin(req, res);
  if (!adminActor) return;

  try {
    const connection = await fetchPinterestAccountFromToken();
    return res.status(200).json({
      ok: true,
      provider: connection.provider,
      url: connection.url,
      title: connection.title,
      embed: connection.embedMeta,
      embedMeta: connection.embedMeta,
    });
  } catch (err: any) {
    return res.status(502).json({
      ok: false,
      error: 'pinterest_token_failed',
      message: redactSecrets(err?.message || 'Could not read Pinterest account from configured access token.'),
    });
  }
}

/**
 * GET /api/oauth/status
 * Reports which OAuth providers have valid credentials configured on the server
 */
export async function handleOAuthStatus(_req: ExpressReq, res: ExpressRes) {
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  return res.status(200).json({
    ok: true,
    providers: getOAuthAvailability(),
  });
}

/**
 * GET /api/oauth/:provider/url?origin=...
 * Generates authorization URL for creator page card connections (Discord, GitHub, LinkedIn, X, etc.)
 */
export async function handleSocialOAuthUrl(req: ExpressReq, res: ExpressRes) {
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  const providerRaw = String(req.params?.provider || req.query?.provider || '').toLowerCase().trim();
  if (!isValidSocialOAuthProvider(providerRaw)) {
    return res.status(400).json({ ok: false, error: 'unsupported_provider' });
  }
  if (providerRaw === 'pinterest' && !isPinterestOAuthEnabled()) {
    return res.status(503).json({
      ok: false,
      error: 'pinterest_oauth_disabled',
      message: 'Pinterest account connection is not enabled yet. Paste a public Pinterest link instead.',
    });
  }
  try {
    const clientOrigin = typeof req.query.origin === 'string' ? req.query.origin.trim() : '';
    const origin = /^https?:\/\//i.test(clientOrigin)
      ? normalizeOriginProtocol(clientOrigin)
      : getExpressRequestOrigin(req);
    const mode = req.query.mode === 'redirect' ? 'redirect' : 'popup';
    const returnTo =
      typeof req.query.returnTo === 'string' ? sanitizeOAuthReturnTo(req.query.returnTo) : null;
    const pollId =
      typeof req.query.pollId === 'string' ? sanitizeOAuthPollId(req.query.pollId) : null;
    const ownerKey = String(
      req.query.username || req.query.userId || req.headers['x-user-id'] || ''
    ).trim() || null;

    const built = buildSocialOAuthUrl(providerRaw, origin, { mode, returnTo, ownerKey, pollId });
    return res.status(200).json({
      ok: true,
      provider: providerRaw,
      url: built.url,
      redirectUri: built.redirectUri,
      pollId,
    });
  } catch (err: any) {
    return res.status(503).json({
      ok: false,
      error: 'oauth_not_configured',
      message: redactSecrets(err?.message || `${providerRaw} connection is not configured.`),
    });
  }
}

/**
 * GET /api/oauth/:provider/callback (and trailing slash, plus /callback)
 */
export async function handleSocialOAuthCallback(req: ExpressReq, res: ExpressRes) {
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  const stateParam = typeof req.query.state === 'string' ? req.query.state : undefined;
  const providerParam = String(req.params?.provider || req.query?.provider || '').toLowerCase().trim();
  const providerRaw = providerParam || extractProviderFromOAuthState(stateParam) || '';
  const code = typeof req.query.code === 'string' ? req.query.code.trim() : '';
  const oauthError = typeof req.query.error === 'string' ? req.query.error.trim() : '';

  const sendPopupHtml = (payload: Record<string, any>) => {
    const safeJson = JSON.stringify(payload).replace(/</g, '\\u003c').replace(/>/g, '\\u003e');
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    return res.status(200).send(`<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><title>Account connection · iveo</title></head>
<body style="font-family:system-ui,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;background:#fafafa;color:#111;">
  <div style="text-align:center;padding:24px;">
    <p style="font-size:15px;font-weight:600;margin:0 0 8px;">${payload.type === 'IVEO_SOCIAL_OAUTH_SUCCESS' ? 'Account connected to iveo' : 'Could not connect account'}</p>
    <p style="font-size:13px;color:#666;margin:0 0 12px;">This window will close automatically.</p>
    <a href="/dashboard" style="font-size:12px;color:#555;text-decoration:underline;">Return to dashboard</a>
  </div>
  <script>
    (function(){
      var data = ${safeJson};
      try { if (window.opener) { window.opener.postMessage(data, '*'); } } catch (e) {}
      try {
        if (typeof BroadcastChannel !== 'undefined') {
          var bc = new BroadcastChannel('iveo_social_oauth');
          bc.postMessage(data);
          bc.close();
        }
      } catch (e) {}
      try { localStorage.setItem('iveo_social_oauth_result', JSON.stringify(data)); } catch (e) {}
      setTimeout(function(){ window.close(); }, 350);
    })();
  </script>
</body>
</html>`);
  };

  if (!isValidSocialOAuthProvider(providerRaw)) {
    return sendPopupHtml({
      type: 'IVEO_SOCIAL_OAUTH_ERROR',
      error: 'Unsupported provider.',
    });
  }

  const consumed = consumeOAuthState(stateParam, providerRaw);
  if (consumed.ok === false) {
    return sendPopupHtml({
      type: 'IVEO_SOCIAL_OAUTH_ERROR',
      provider: providerRaw,
      error: 'Authorization session expired or invalid. Try connecting again.',
    });
  }

  const sendResult = (payload: Record<string, any>) => {
    if (consumed.record.pollId) {
      storeOAuthPollResult(consumed.record.pollId, payload);
    }
    if (consumed.record.mode === 'redirect') {
      const targetPath = sanitizeOAuthReturnTo(consumed.record.returnTo) || '/dashboard';
      const sep = targetPath.includes('?') ? '&' : '?';
      if (payload.type === 'IVEO_SOCIAL_OAUTH_ERROR') {
        return res.redirect(
          302,
          `${targetPath}${sep}iveo_oauth_error=${encodeURIComponent(String(payload.error || 'Authorization failed.'))}`
        );
      }
      const token = storeOAuthRedirectResult(payload);
      return res.redirect(302, `${targetPath}${sep}iveo_oauth_result=${encodeURIComponent(token)}`);
    }
    return sendPopupHtml(payload);
  };

  const oauthErrorDesc =
    typeof req.query.error_description === 'string' ? req.query.error_description.trim() : '';

  if (oauthError || !code) {
    const redirectUri = consumed.record.redirectUri;
    const readableErr = redactSecrets(oauthErrorDesc || oauthError || 'Authorization was cancelled.');
    return sendResult({
      type: 'IVEO_SOCIAL_OAUTH_ERROR',
      provider: providerRaw,
      redirectUri,
      error: /redirect_uri/i.test(readableErr)
        ? `${readableErr} (Callback URL: ${redirectUri})`
        : readableErr,
    });
  }

  try {
    const connected = await exchangeSocialOAuthCode(
      providerRaw,
      code,
      consumed.record.redirectUri,
      consumed.record.codeVerifier,
      consumed.record.ownerKey
    );
    return sendResult({
      type: 'IVEO_SOCIAL_OAUTH_SUCCESS',
      provider: providerRaw,
      profile: {
        displayName: connected.title || connected.embedMeta?.title || null,
        handle: connected.embedMeta?.handle || connected.embedMeta?.subtitle || null,
        avatarUrl: connected.embedMeta?.avatarUrl || null,
        coverUrl: connected.embedMeta?.coverUrl || null,
        bio: connected.embedMeta?.description || null,
        statsLabel: connected.embedMeta?.statsLabel || null,
        url: connected.url || null,
      },
      embed: {
        ...connected.embedMeta,
        url: connected.url,
        title: connected.title,
      },
      connection: connected,
    });
  } catch (err: any) {
    return sendResult({
      type: 'IVEO_SOCIAL_OAUTH_ERROR',
      provider: providerRaw,
      error: redactSecrets(err?.message || 'Failed to read profile details.'),
    });
  }
}

/**
 * GET /api/oauth/result?token=...
 * Consumes a single-use server-stored OAuth result after a mobile redirect fallback.
 */
export async function handleConsumeOAuthResult(req: ExpressReq, res: ExpressRes) {
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  const token = typeof req.query.token === 'string' ? req.query.token.trim() : '';
  const result = consumeOAuthRedirectResult(token);
  if (!result) {
    return res.status(404).json({ ok: false, error: 'oauth_result_not_found' });
  }
  return res.status(200).json({ ok: true, result });
}

/**
 * GET /api/oauth/poll?pollId=...
 * Long-lived server-side result polling so cross-origin/iframe popups never lose OAuth results.
 */
export async function handlePollOAuthResult(req: ExpressReq, res: ExpressRes) {
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  const pollId = typeof req.query.pollId === 'string' ? sanitizeOAuthPollId(req.query.pollId) : null;
  if (!pollId) {
    return res.status(400).json({ ok: false, error: 'invalid_poll_id' });
  }
  const result = consumeOAuthPollResult(pollId);
  if (!result) {
    return res.status(200).json({ ok: true, pending: true });
  }
  return res.status(200).json({ ok: true, pending: false, result });
}

/**
 * GET /api/integrations/epidemic/search?q=...
 * Searches tracks via the server-configured Epidemic Sound API key (never exposed to browser).
 */
export async function handleEpidemicSearch(req: ExpressReq, res: ExpressRes) {
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  if (q.length < 2) {
    return res.status(200).json({ ok: true, tracks: [] });
  }
  const rateKey = String(req.headers['x-user-id'] || req.ip || req.socket?.remoteAddress || 'anon').trim();
  const rate = checkEmbedLookupRateLimit(`epi:${rateKey}`, 30);
  if (!rate.allowed) {
    if (rate.retryAfterSec) res.setHeader('Retry-After', String(rate.retryAfterSec));
    return res.status(429).json({ ok: false, error: 'rate_limited', tracks: [] });
  }
  try {
    const tracks = await searchEpidemicSoundTracks(q, 10);
    return res.status(200).json({ ok: true, tracks });
  } catch (err: any) {
    return res.status(502).json({
      ok: false,
      error: 'epidemic_search_failed',
      message: redactSecrets(err?.message || 'Could not search Epidemic Sound tracks.'),
      tracks: [],
    });
  }
}

/**
 * GET /api/integrations/epidemic/stream?trackId=...&url=...
 * Resolves & safely streams Epidemic Sound track audio (with HTTP Range support) for inline playback.
 */
export async function handleEpidemicStream(req: ExpressReq, res: ExpressRes) {
  const trackId = typeof req.query.trackId === 'string' ? req.query.trackId.trim() : '';
  const url = typeof req.query.url === 'string' ? req.query.url.trim() : '';
  if (!trackId && !url) {
    return res.status(400).json({ ok: false, error: 'missing_track' });
  }
  if (url && /^https?:\/\//i.test(url)) {
    const ssrf = await validateExternalFetchUrl(url);
    if (ssrf.ok === false) {
      return res.status(400).json({ ok: false, error: 'forbidden_url' });
    }
  }
  try {
    const resolved = await resolveEpidemicSoundStream({ trackId, url });
    if (!resolved?.url) {
      return res.status(404).json({ ok: false, error: 'stream_unavailable' });
    }
    const ssrfStream = await validateExternalFetchUrl(resolved.url);
    if (ssrfStream.ok === false) {
      return res.status(403).json({ ok: false, error: 'forbidden_stream_url' });
    }
    const headers: Record<string, string> = {
      'User-Agent': 'iveo-audio/1.0',
    };
    const range = typeof req.headers.range === 'string' ? req.headers.range : '';
    if (range) headers.Range = range;

    const upstream = await fetch(ssrfStream.url.toString(), {
      headers,
      signal: AbortSignal.timeout(12000),
    });
    if (!upstream.ok && upstream.status !== 206) {
      return res.status(502).json({ ok: false, error: 'upstream_audio_failed', status: upstream.status });
    }
    const ct = upstream.headers.get('content-type') || 'audio/mpeg';
    const cl = upstream.headers.get('content-length');
    const cr = upstream.headers.get('content-range');
    const ar = upstream.headers.get('accept-ranges') || 'bytes';
    res.setHeader('Content-Type', ct);
    res.setHeader('Accept-Ranges', ar);
    res.setHeader('Cache-Control', 'public, max-age=1800');
    if (cl) res.setHeader('Content-Length', cl);
    if (cr) res.setHeader('Content-Range', cr);

    const buf = Buffer.from(await upstream.arrayBuffer());
    return res.status(upstream.status === 206 ? 206 : 200).send(buf);
  } catch (err: any) {
    return res.status(502).json({
      ok: false,
      error: 'stream_error',
      message: redactSecrets(err?.message || 'Could not stream audio.'),
    });
  }
}

/**
 * GET /api/subscription
 * POST /api/subscription/cancel
 * POST /api/subscription/reactivate
 * POST /api/subscription/switch-cycle
 * GET /api/subscription/history
 * GET /api/subscription/invoice
 */
export async function handleGetSubscription(req: ExpressReq, res: ExpressRes) {
  const actor = await resolveVerifiedRequestActor(req);
  if (!actor.authenticated || !actor.userId) {
    return res.status(401).json({ ok: false, error: 'unauthorized', message: 'Authentication required to view billing details.' });
  }
  const rawUsername = String(req.query.username || '').replace(/^@+/, '').toLowerCase().trim();
  const userId = actor.userId;
  const verifiedEmail = actor.emailVerified ? actor.email : null;
  const limitRaw = parseInt(String(req.query.limit || '10'), 10);
  const offsetRaw = parseInt(String(req.query.offset || '0'), 10);

  try {
    if (rawUsername && !isPrivilegedEmailServer(verifiedEmail)) {
      const existing = await dbGetProfile(rawUsername).catch(() => null);
      if (existing) {
        const authorized = await dbVerifyOwnership(existing.username, userId, verifiedEmail);
        if (!authorized) {
          return res.status(403).json({ ok: false, error: 'unauthorized', message: 'Not authorized to view billing details for this account.' });
        }
      }
    }

    const snapshot = await getBillingSnapshot({
      username: rawUsername || null,
      userId,
      email: verifiedEmail,
      limit: Number.isFinite(limitRaw) ? limitRaw : 10,
      offset: Number.isFinite(offsetRaw) ? offsetRaw : 0,
    });

    res.setHeader('Cache-Control', 'no-store, max-age=0');
    return res.status(200).json(snapshot);
  } catch (err: any) {
    return res.status(500).json({ ok: false, error: 'subscription_fetch_failed', message: err?.message });
  }
}

export async function handleCancelSubscription(req: ExpressReq, res: ExpressRes) {
  const actor = await resolveVerifiedRequestActor(req);
  if (!actor.authenticated || !actor.userId) {
    return res.status(401).json({ ok: false, error: 'unauthorized' });
  }
  const body = req.body || {};
  const rawUsername = String(body.username || '').replace(/^@+/, '').toLowerCase().trim();
  const userId = actor.userId;
  const verifiedEmail = actor.emailVerified ? actor.email : null;
  const mode = body.mode === 'immediate' ? 'immediate' : 'end_of_period';
  const reason = typeof body.reason === 'string' ? body.reason : null;

  try {
    if (rawUsername && !(await dbVerifyOwnership(rawUsername, userId, verifiedEmail))) {
      return res.status(403).json({ ok: false, error: 'unauthorized' });
    }
    const result = await cancelBillingSubscription({
      username: rawUsername || null,
      userId,
      email: verifiedEmail,
      mode,
      reason,
      actor: 'user',
    });

    if (!result.ok) {
      return res.status(result.status).json({ ok: false, error: result.error });
    }

    if (result.username) {
      invalidatePublicPageCache(result.username);
    }

    return res.status(200).json(result);
  } catch (err: any) {
    return res.status(500).json({ ok: false, error: 'subscription_cancel_failed', message: err?.message });
  }
}

export async function handleReactivateSubscription(req: ExpressReq, res: ExpressRes) {
  const actor = await resolveVerifiedRequestActor(req);
  if (!actor.authenticated || !actor.userId) {
    return res.status(401).json({ ok: false, error: 'unauthorized' });
  }
  const body = req.body || {};
  const rawUsername = String(body.username || '').replace(/^@+/, '').toLowerCase().trim();
  const userId = actor.userId;
  const verifiedEmail = actor.emailVerified ? actor.email : null;

  try {
    if (rawUsername && !(await dbVerifyOwnership(rawUsername, userId, verifiedEmail))) {
      return res.status(403).json({ ok: false, error: 'unauthorized' });
    }
    const result = await reactivateBillingSubscription({
      username: rawUsername || null,
      userId,
      email: verifiedEmail,
    });

    if (!result.ok) {
      return res.status(result.status).json({ ok: false, error: result.error, message: (result as any).message });
    }

    if (result.username) {
      invalidatePublicPageCache(result.username);
    }

    return res.status(200).json(result);
  } catch (err: any) {
    return res.status(500).json({ ok: false, error: 'subscription_reactivate_failed', message: err?.message });
  }
}

export async function handleSwitchSubscriptionCycle(req: ExpressReq, res: ExpressRes) {
  const actor = await resolveVerifiedRequestActor(req);
  if (!actor.authenticated || !actor.userId) {
    return res.status(401).json({ ok: false, error: 'unauthorized' });
  }
  const body = req.body || {};
  const rawUsername = String(body.username || '').replace(/^@+/, '').toLowerCase().trim();
  const userId = actor.userId;
  const verifiedEmail = actor.emailVerified ? actor.email : null;
  const targetCycle = body.cycle === 'yearly' || body.period === 'yearly' ? 'yearly' : 'monthly';

  try {
    if (rawUsername && !(await dbVerifyOwnership(rawUsername, userId, verifiedEmail))) {
      return res.status(403).json({ ok: false, error: 'unauthorized' });
    }
    const result = await switchBillingCycle({
      username: rawUsername || null,
      userId,
      email: verifiedEmail,
      targetCycle,
    });

    if (!result.ok) {
      return res.status(result.status).json({
        ok: false,
        error: result.error,
        message: (result as any).message,
      });
    }

    if (result.username) {
      invalidatePublicPageCache(result.username);
    }

    return res.status(200).json(result);
  } catch (err: any) {
    return res.status(500).json({ ok: false, error: 'cycle_switch_failed', message: err?.message });
  }
}

export async function handleGetSubscriptionHistory(req: ExpressReq, res: ExpressRes) {
  const actor = await resolveVerifiedRequestActor(req);
  if (!actor.authenticated || !actor.userId) {
    return res.status(401).json({ ok: false, error: 'unauthorized', message: 'Authentication required to access billing history.' });
  }
  const rawUsername = String(req.query.username || '').replace(/^@+/, '').toLowerCase().trim();
  const userId = actor.userId;
  const verifiedEmail = actor.emailVerified ? actor.email : null;
  const limitRaw = parseInt(String(req.query.limit || '10'), 10);
  const offsetRaw = parseInt(String(req.query.offset || '0'), 10);

  try {
    const target = rawUsername
      ? await dbGetProfile(rawUsername).catch(() => null)
      : await dbGetProfileByUserId(userId, verifiedEmail).catch(() => null);
    if (!target) {
      return res.status(200).json({ ok: true, billingHistory: [], historyTotal: 0, hasMoreHistory: false });
    }

    const authorized =
      isPrivilegedEmailServer(verifiedEmail) ||
      (await dbVerifyOwnership(target.username, userId, verifiedEmail));
    if (!authorized) {
      return res.status(403).json({ ok: false, error: 'unauthorized' });
    }

    const snapshot = await getBillingSnapshot({
      username: target.username,
      userId: target.userId,
      email: target.primaryEmail,
      limit: Number.isFinite(limitRaw) ? limitRaw : 10,
      offset: Number.isFinite(offsetRaw) ? offsetRaw : 0,
    });

    res.setHeader('Cache-Control', 'no-store, max-age=0');
    return res.status(200).json({
      ok: true,
      username: snapshot.username,
      billingHistory: snapshot.billingHistory,
      historyTotal: snapshot.historyTotal,
      hasMoreHistory: snapshot.hasMoreHistory,
      invoices: snapshot.invoices,
      notifications: snapshot.notifications,
    });
  } catch (err: any) {
    return res.status(500).json({ ok: false, error: 'history_fetch_failed', message: err?.message });
  }
}

export async function handleGetSubscriptionInvoice(req: ExpressReq, res: ExpressRes) {
  const actor = await resolveVerifiedRequestActor(req);
  if (!actor.authenticated || !actor.userId) {
    return res.status(401).json({ ok: false, error: 'unauthorized', message: 'Authentication required to download invoices.' });
  }
  const rawUsername = String(req.query.username || '').replace(/^@+/, '').toLowerCase().trim();
  const invoiceId = String(req.query.invoiceId || req.query.id || '').trim();
  const userId = actor.userId;
  const verifiedEmail = actor.emailVerified ? actor.email : null;

  try {
    if (rawUsername && !(await dbVerifyOwnership(rawUsername, userId, verifiedEmail))) {
      return res.status(403).json({ ok: false, error: 'unauthorized' });
    }
    if (!invoiceId) {
      return res.status(400).json({ ok: false, error: 'missing_invoice_id' });
    }
    const result = await getVerifiedInvoice({
      username: rawUsername || null,
      userId,
      email: verifiedEmail,
      invoiceId,
    });
    if (!result.ok) {
      return res.status(result.status).json({ ok: false, error: result.error, message: result.message });
    }
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    return res.status(200).json({ ok: true, invoice: result.invoice });
  } catch (err: any) {
    return res.status(500).json({ ok: false, error: 'invoice_fetch_failed', message: err?.message });
  }
}

export async function handleAdminBillingInspect(req: ExpressReq, res: ExpressRes) {
  const adminActor = await requireVerifiedAdmin(req, res);
  if (!adminActor) return;

  const rawUsername = String(req.query.username || req.query.u || '').replace(/^@+/, '').toLowerCase().trim();
  if (!rawUsername) {
    return res.status(400).json({ ok: false, error: 'missing_username' });
  }

  try {
    const result = await adminInspectBilling(rawUsername);
    return res.status(result.status).json(result);
  } catch (err: any) {
    return res.status(500).json({ ok: false, error: 'admin_inspect_failed', message: err?.message });
  }
}

export async function handleAdminBillingReconcile(req: ExpressReq, res: ExpressRes) {
  const adminActor = await requireVerifiedAdmin(req, res);
  if (!adminActor) return;

  const body = req.body || {};
  const adminEmail = adminActor.email || 'admin';
  const rawUsername = String(body.username || '').replace(/^@+/, '').toLowerCase().trim();
  const action = String(body.action || '').trim() as any;

  if (!rawUsername) {
    return res.status(400).json({ ok: false, error: 'missing_username' });
  }
  if (!['activate_paid', 'grant_grace_period', 'expire_now', 'cancel_immediate'].includes(action)) {
    return res.status(400).json({ ok: false, error: 'invalid_action' });
  }

  try {
    const result = await adminReconcileBilling({
      adminEmail,
      username: rawUsername,
      action,
      period: body.period === 'yearly' ? 'yearly' : 'monthly',
      paymentId: typeof body.paymentId === 'string' ? body.paymentId : null,
      orderId: typeof body.orderId === 'string' ? body.orderId : null,
      note: typeof body.note === 'string' ? body.note : null,
    });
    if (result.ok) {
      invalidatePublicPageCache(rawUsername);
    }
    return res.status(result.status).json(result);
  } catch (err: any) {
    return res.status(500).json({ ok: false, error: 'admin_reconcile_failed', message: err?.message });
  }
}

/**
 * GET /api/discover
 * Returns public indexable creator profiles for crawlable internal linking & search discovery
 */
export async function handleDiscoverProfiles(req: ExpressReq, res: ExpressRes) {
  const q = String(req.query.q || '').toLowerCase().trim();
  const pageRaw = parseInt(String(req.query.page || '1'), 10);
  const page = Number.isFinite(pageRaw) && pageRaw >= 1 ? pageRaw : 1;
  const pageSize = 24;
  const origin = getCanonicalSiteOrigin();
  const cacheKey = `${q || '__all__'}::p${page}`;
  const cachedDiscover = discoverCache.get(cacheKey);
  if (cachedDiscover && cachedDiscover.expiresAt > Date.now()) {
    res.setHeader('Cache-Control', 'public, max-age=20, stale-while-revalidate=60');
    return res.status(200).json(cachedDiscover.payload);
  }

  try {
    const all = await getAllUnifiedProfiles();
    const allIndexable = all
      .filter((p) => !isSyntheticTestHandle(p.username) && evaluateProfileIndexability(p).indexable);

    const matching = q
      ? allIndexable.filter((p) =>
          p.username.includes(q) ||
          (p.displayName || '').toLowerCase().includes(q) ||
          (p.bio || '').toLowerCase().includes(q)
        )
      : allIndexable;

    const totalCount = matching.length;
    const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
    const safePage = Math.min(page, totalPages);
    const startIdx = (safePage - 1) * pageSize;

    const sliced = matching.slice(startIdx, startIdx + pageSize).map((p) => ({
      username: p.username,
      displayName: p.displayName || p.username,
      bio: p.bio || '',
      avatarUrl: isAllowedAvatarHost(p.avatarUrl) ? p.avatarUrl : null,
      vibeId: p.vibeId || 'clean',
      isPro: Boolean(p.isPro || p.plan === 'pro'),
      isVerified: Boolean(p.isPro || p.plan === 'pro'),
      url: `${origin}/@${encodeURIComponent(p.username.replace(/^@+/, ''))}`,
      updatedAt: p.updatedAt,
    }));

    const payload = {
      ok: true,
      profiles: sliced,
      totalCount,
      page: safePage,
      totalPages,
      pageSize,
    };
    discoverCache.set(cacheKey, { payload, expiresAt: Date.now() + DISCOVER_CACHE_TTL_MS });
    res.setHeader('Cache-Control', 'public, max-age=20, stale-while-revalidate=60');
    return res.status(200).json(payload);
  } catch (err: any) {
    return res.status(500).json({ ok: false, error: 'discover_failed', message: err?.message });
  }
}

const adminGscMutationRate = new Map<string, { count: number; resetAt: number }>();
const userSeoSubmitCooldown = new Map<string, number>();

function isSafeSameOriginMutation(req: ExpressReq): boolean {
  const originHeader = String(req.headers.origin || '').trim();
  const refererHeader = String(req.headers.referer || '').trim();
  const checkHeader = originHeader || refererHeader;
  if (!checkHeader) return true;
  try {
    const parsed = new URL(checkHeader);
    const reqHost = String(req.get('host') || '').toLowerCase().split(':')[0];
    const hdrHost = parsed.hostname.toLowerCase();
    if (hdrHost === reqHost) return true;
    if (hdrHost === 'iveo.site' || hdrHost.endsWith('.iveo.site')) return true;
    if (hdrHost === 'localhost' || hdrHost === '127.0.0.1') return true;
    return false;
  } catch {
    return false;
  }
}

function checkAdminGscRateLimit(key: string): boolean {
  const now = Date.now();
  const cur = adminGscMutationRate.get(key);
  if (!cur || cur.resetAt <= now) {
    adminGscMutationRate.set(key, { count: 1, resetAt: now + 60 * 60_000 });
    return true;
  }
  if (cur.count >= 30) return false;
  cur.count += 1;
  return true;
}

async function requireVerifiedAdmin(req: ExpressReq, res: ExpressRes) {
  const actor = await resolveVerifiedRequestActor(req);
  const emailAllowed = actor.enforced
    ? actor.emailVerified && isPrivilegedEmailServer(actor.email)
    : isPrivilegedEmailServer(actor.email);
  if (!actor.authenticated || !emailAllowed) {
    res.status(403).json({
      ok: false,
      error: 'forbidden',
      message: 'Admin access required.',
    });
    return null;
  }
  return actor;
}

async function resolveVerifiedCreatorScope(
  req: ExpressReq,
  res: ExpressRes,
  requestedUsernameRaw?: string | null
): Promise<{
  username: string;
  isAdmin: boolean;
  actorUserId: string | null;
  actorEmail: string | null;
} | null> {
  const actor = await resolveVerifiedRequestActor(req);
  if (!actor.authenticated || !actor.userId) {
    res.status(401).json({
      ok: false,
      error: actor.error || 'unauthorized',
      message: actor.error === 'clerk_not_configured'
        ? 'Authentication is not configured on the server.'
        : 'Sign in required.',
    });
    return null;
  }

  const verifiedEmail = actor.emailVerified ? actor.email : null;
  const isAdmin = isPrivilegedEmailServer(verifiedEmail);
  let ownedProfile: any = null;
  ownedProfile = await dbGetProfileByUserId(actor.userId).catch(() => null);
  if (!ownedProfile) {
    ownedProfile = await withTimeout(firebaseGetProfileByUserId(actor.userId), null);
  }

  const ownUsername = ownedProfile?.username
    ? String(ownedProfile.username).replace(/^@+/, '').toLowerCase().trim()
    : '';

  const requested = String(requestedUsernameRaw || '')
    .replace(/^@+/, '')
    .toLowerCase()
    .trim();

  if (requested) {
    if (isAdmin) {
      return {
        username: requested,
        isAdmin: true,
        actorUserId: actor.userId,
        actorEmail: verifiedEmail,
      };
    }
    if (ownUsername && requested !== ownUsername) {
      res.status(403).json({
        ok: false,
        error: 'forbidden',
        message: 'You can only access SEO controls for your own profile.',
      });
      return null;
    }
    if (!ownUsername) {
      let targetProf = await dbGetProfile(requested).catch(() => null);
      if (!targetProf) {
        targetProf = await withTimeout(firebaseGetProfile(requested), null);
      }
      const ownsTarget = Boolean(
        targetProf &&
          targetProf.userId &&
          targetProf.userId !== 'owner' &&
          targetProf.userId === actor.userId
      );
      if (!ownsTarget) {
        res.status(403).json({
          ok: false,
          error: 'forbidden',
          message: 'You can only access SEO controls for your own profile.',
        });
        return null;
      }
      return {
        username: requested,
        isAdmin: false,
        actorUserId: actor.userId,
        actorEmail: verifiedEmail,
      };
    }
  }

  if (!ownUsername) {
    res.status(404).json({
      ok: false,
      error: 'profile_not_found',
      message: 'Claim your Iveo username first to use Search Console.',
    });
    return null;
  }

  return {
    username: ownUsername,
    isAdmin,
    actorUserId: actor.userId,
    actorEmail: actor.email,
  };
}

/**
 * GET /api/seo/me/overview
 * Creator-scoped SEO overview strictly limited to the signed-in user's own @username.
 */
export async function handleSeoMeOverview(req: ExpressReq, res: ExpressRes) {
  const requested = String(req.query.u || req.query.username || '').trim() || null;
  const scope = await resolveVerifiedCreatorScope(req, res, requested);
  if (!scope) return;

  try {
    const overview = await buildUserSeoOverview(getCanonicalSiteOrigin(), scope.username, scope.isAdmin);
    const nextAllowedMs = userSeoSubmitCooldown.get(scope.username) || 0;
    const submitCooldownRemainingSec = Math.max(0, Math.ceil((nextAllowedMs - Date.now()) / 1000));
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    return res.status(200).json({
      ok: true,
      overview: {
        ...overview,
        submitCooldownRemainingSec,
        nextAllowedAt: submitCooldownRemainingSec > 0 ? new Date(nextAllowedMs).toISOString() : null,
      },
    });
  } catch (err: any) {
    return res.status(500).json({ ok: false, error: 'seo_me_overview_failed', message: err?.message });
  }
}

/**
 * GET /api/seo/me/validate
 * Creator-scoped profile SEO validation (only own handle unless admin).
 */
export async function handleSeoMeValidate(req: ExpressReq, res: ExpressRes) {
  const requested = String(req.query.u || req.query.username || '').trim() || null;
  const scope = await resolveVerifiedCreatorScope(req, res, requested);
  if (!scope) return;

  try {
    const validation = await validateProfileSeo(getCanonicalSiteOrigin(), scope.username);
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    return res.status(200).json({ ok: true, validation });
  } catch (err: any) {
    return res.status(500).json({ ok: false, error: 'validate_failed', message: err?.message });
  }
}

/**
 * POST /api/seo/me/inspect
 * Creator-scoped live URL inspect (only own handle unless admin).
 */
export async function handleSeoMeInspect(req: ExpressReq, res: ExpressRes) {
  if (!isSafeSameOriginMutation(req)) {
    return res.status(403).json({ ok: false, error: 'forbidden_origin' });
  }
  const requested = String(req.body?.username || req.query.u || '').trim() || null;
  const scope = await resolveVerifiedCreatorScope(req, res, requested);
  if (!scope) return;

  try {
    const canonicalOrigin = getCanonicalSiteOrigin();
    const canonical = `${canonicalOrigin}/@${encodeURIComponent(scope.username)}`;
    const [localValidation, gscRaw] = await Promise.all([
      validateProfileSeo(canonicalOrigin, scope.username),
      inspectUrlWithGsc(canonical),
    ]);
    const gsc = gscRaw
      ? {
          ...gscRaw,
          ...(gscRaw.error ? { error: redactSecrets(gscRaw.error) } : {}),
        }
      : { configured: false, ok: false, error: 'GSC status unavailable.' };

    await appendSeoIntegrationEvent({
      type: 'url_inspect',
      scope: scope.username,
      provider: gsc.ok ? 'gsc' : 'seo',
      targetUrl: canonical,
      httpStatus: 200,
      outcome: gsc.ok ? 'success' : gsc.configured ? 'info' : 'not_configured',
      detail: redactSecrets(
        gsc.ok
          ? `${gsc.verdict || 'UNKNOWN'} (${gsc.coverageState || 'Unknown'})`
          : localValidation.indexable
            ? `local indexable (${gsc.error || 'GSC standby'})`
            : `not indexable (${localValidation.reason})`
      ),
    }).catch(() => {});

    return res.status(200).json({
      ok: true,
      targetUrl: canonical,
      sitemapUrl: `${canonicalOrigin}/sitemap-profiles.xml`,
      sitemapIncluded: Boolean(localValidation.found && localValidation.indexable),
      localValidation,
      gsc,
    });
  } catch (err: any) {
    return res.status(500).json({ ok: false, error: 'inspect_failed', message: err?.message });
  }
}

/**
 * POST /api/seo/me/submit
 * Creator-scoped sitemap entry refresh & search ping (rate limited 1 per 10 min per handle).
 */
export async function handleSeoMeSubmit(req: ExpressReq, res: ExpressRes) {
  if (!isSafeSameOriginMutation(req)) {
    return res.status(403).json({ ok: false, error: 'forbidden_origin' });
  }
  const requested = String(req.body?.username || req.query.u || '').trim() || null;
  const scope = await resolveVerifiedCreatorScope(req, res, requested);
  if (!scope) return;

  try {
    const page = await loadPublicPage(scope.username);
    if (!page) {
      return res.status(404).json({
        ok: false,
        error: 'profile_not_found',
        message: `Public profile @${scope.username} could not be found. Save your profile first.`,
      });
    }

    const blocks = await resolveAuthoritativeBlocks({ username: page.username, profile: page }).catch(() => []);
    const nowTs = Date.now();
    const activePublicCount = (blocks || []).filter((b: any) => {
      if (!b || b.isActive === false || b.isArchived || b.isProtected) return false;
      if (b.startAt && Date.parse(b.startAt) > nowTs) return false;
      if (b.endAt && Date.parse(b.endAt) <= nowTs) return false;
      return true;
    }).length;

    const decision = evaluateProfileIndexability({
      username: page.username,
      bio: page.bio ?? undefined,
      socials: page.socials,
      activeBlockCount: activePublicCount,
      status: page.status || 'active',
      isPublished: page.isPublished !== false,
      hideFromSearch: page.hideFromSearch,
    });

    if (!decision.indexable) {
      return res.status(400).json({
        ok: false,
        error: 'profile_not_indexable',
        reason: decision.reason,
        message:
          decision.reason === 'hide_from_search_enabled'
            ? 'Search indexing is turned off for your profile. Turn on "Allow search engines to index my page" first.'
            : decision.reason === 'empty_profile'
              ? 'Add a bio, social profile, or active link before submitting your page for search indexing.'
              : `Profile is not eligible for search indexing (${decision.reason}).`,
      });
    }

    const now = Date.now();
    const nextAllowedAt = userSeoSubmitCooldown.get(scope.username) || 0;
    if (nextAllowedAt > now) {
      const retryAfterSec = Math.max(1, Math.ceil((nextAllowedAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      return res.status(429).json({
        ok: false,
        error: 'rate_limited',
        retryAfterSec,
        nextAllowedAt: new Date(nextAllowedAt).toISOString(),
        message: `Please wait ${Math.ceil(retryAfterSec / 60)} minute(s) before submitting @${scope.username} again.`,
      });
    }

    const cooldownUntil = now + 10 * 60_000;
    userSeoSubmitCooldown.set(scope.username, cooldownUntil);
    invalidateSitemapCache(`user_submit:${scope.username}`);
    const origin = getCanonicalSiteOrigin();
    const canonical = `${origin}/@${encodeURIComponent(scope.username)}`;

    const [, pingResult, sitemapSubmission] = await Promise.all([
      generateSitemapXml(origin).catch(() => null),
      notifyIndexNow([canonical], {
        scope: scope.username,
        bypassDedup: true,
      }),
      submitSitemapsToSearchEngines({ force: false }).catch(() => null),
    ]);

    await appendSeoIntegrationEvent({
      type: 'creator_ping',
      scope: scope.username,
      provider: 'seo',
      targetUrl: canonical,
      httpStatus: 200,
      outcome: 'success',
      detail: redactSecrets(
        [pingResult.status, pingResult.bingBatchStatus].filter(Boolean).join(' · ')
      ),
    });

    return res.status(200).json({
      ok: true,
      targetUrl: canonical,
      sitemapUrl: `${origin}/sitemap-profiles.xml`,
      ping: pingResult,
      sitemapSubmission,
      cooldownSeconds: 600,
      nextAllowedAt: new Date(cooldownUntil).toISOString(),
    });
  } catch (err: any) {
    return res.status(500).json({ ok: false, error: 'submit_failed', message: err?.message });
  }
}

/**
 * GET /api/seo/admin/overview
 */
export async function handleSeoAdminOverview(req: ExpressReq, res: ExpressRes) {
  const adminActor = await requireVerifiedAdmin(req, res);
  if (!adminActor) return;

  try {
    const origin = getSiteOrigin({
      headers: {
        get: (name: string) => {
          const val = req.headers[name.toLowerCase()];
          return Array.isArray(val) ? val[0] : (val ? String(val) : null);
        },
      },
    } as any);
    const q = typeof req.query.q === 'string' ? req.query.q : undefined;
    const rawFilter = typeof req.query.filter === 'string' ? req.query.filter : 'all';
    const filter = (
      ['all', 'indexable', 'excluded', 'missing_bio', 'missing_avatar', 'custom_seo'].includes(rawFilter)
        ? rawFilter
        : 'all'
    ) as 'all' | 'indexable' | 'excluded' | 'missing_bio' | 'missing_avatar' | 'custom_seo';
    const page = Number(req.query.page || '1') || 1;
    const pageSize = Number(req.query.pageSize || '25') || 25;
    const report = await getSeoHealthReport(origin, { q, filter, page, pageSize });
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    return res.status(200).json({ ok: true, report });
  } catch (err: any) {
    return res.status(500).json({ ok: false, error: 'seo_overview_failed', message: err?.message });
  }
}

/**
 * POST /api/seo/admin/regenerate-sitemap
 */
export async function handleSeoAdminRegenerate(req: ExpressReq, res: ExpressRes) {
  const adminActor = await requireVerifiedAdmin(req, res);
  if (!adminActor) return;

  try {
    const result = await regenerateAndPingSitemap(getCanonicalSiteOrigin());
    return res.status(200).json(result);
  } catch (err: any) {
    return res.status(500).json({ ok: false, error: 'regenerate_failed', message: err?.message });
  }
}

/**
 * GET /api/seo/admin/validate?u=username
 */
export async function handleSeoAdminValidate(req: ExpressReq, res: ExpressRes) {
  const adminActor = await requireVerifiedAdmin(req, res);
  if (!adminActor) return;

  const username = String(req.query.u || req.query.username || '').trim();
  if (!username) {
    return res.status(400).json({ ok: false, error: 'missing_username' });
  }

  try {
    const result = await validateProfileSeo(getCanonicalSiteOrigin(), username);
    return res.status(200).json({ ok: true, validation: result });
  } catch (err: any) {
    return res.status(500).json({ ok: false, error: 'validate_failed', message: err?.message });
  }
}

/**
 * POST /api/seo/admin/inspect
 */
export async function handleSeoAdminInspect(req: ExpressReq, res: ExpressRes) {
  const adminActor = await requireVerifiedAdmin(req, res);
  if (!adminActor) return;

  const rawUsername = String(req.body?.username || '').replace(/^@+/, '').toLowerCase().trim();
  if (!rawUsername) {
    return res.status(400).json({ ok: false, error: 'missing_username' });
  }

  try {
    const canonical = `${getCanonicalSiteOrigin()}/@${encodeURIComponent(rawUsername)}`;
    const [localValidation, gsc] = await Promise.all([
      validateProfileSeo(getCanonicalSiteOrigin(), rawUsername),
      inspectUrlWithGsc(canonical),
    ]);
    return res.status(200).json({ ok: true, targetUrl: canonical, localValidation, gsc });
  } catch (err: any) {
    return res.status(500).json({ ok: false, error: 'inspect_failed', message: err?.message });
  }
}

/**
 * POST /api/seo/admin/submit
 * Owner-only single profile URL ping & sitemap refresh (bypasses creator cooldown).
 */
export async function handleSeoAdminSubmit(req: ExpressReq, res: ExpressRes) {
  if (!isSafeSameOriginMutation(req)) {
    return res.status(403).json({ ok: false, error: 'forbidden_origin' });
  }
  const adminActor = await requireVerifiedAdmin(req, res);
  if (!adminActor) return;

  const rawUsername = String(req.body?.username || req.query.u || '').replace(/^@+/, '').toLowerCase().trim();
  if (!rawUsername) {
    return res.status(400).json({ ok: false, error: 'missing_username', message: 'Enter a creator handle to submit.' });
  }

  try {
    const page = await loadPublicPage(rawUsername);
    if (!page) {
      return res.status(404).json({
        ok: false,
        error: 'profile_not_found',
        message: `No public profile found for @${rawUsername}.`,
      });
    }

    const blocks = await resolveAuthoritativeBlocks({ username: page.username, profile: page }).catch(() => []);
    const nowTs = Date.now();
    const activePublicCount = (blocks || []).filter((b: any) => {
      if (!b || b.isActive === false || b.isArchived || b.isProtected) return false;
      if (b.startAt && Date.parse(b.startAt) > nowTs) return false;
      if (b.endAt && Date.parse(b.endAt) <= nowTs) return false;
      return true;
    }).length;

    const decision = evaluateProfileIndexability({
      username: page.username,
      bio: page.bio ?? undefined,
      socials: page.socials,
      activeBlockCount: activePublicCount,
      status: page.status || 'active',
      isPublished: page.isPublished !== false,
      hideFromSearch: page.hideFromSearch,
    });

    if (!decision.indexable) {
      return res.status(400).json({
        ok: false,
        error: 'profile_not_indexable',
        reason: decision.reason,
        message: `@${page.username} is not indexable (${decision.reason}).`,
      });
    }

    invalidateSitemapCache(`admin_submit:${page.username}`);
    const origin = getCanonicalSiteOrigin();
    const canonical = `${origin}/@${encodeURIComponent(page.username)}`;

    const [, pingResult] = await Promise.all([
      generateSitemapXml(origin).catch(() => null),
      notifyIndexNow([canonical], {
        scope: page.username,
        bypassDedup: true,
      }),
    ]);

    await appendSeoIntegrationEvent({
      type: 'admin_ping',
      scope: page.username,
      provider: 'seo',
      targetUrl: canonical,
      httpStatus: 200,
      outcome: pingResult.ok ? 'success' : 'info',
      detail: redactSecrets(
        [pingResult.status, pingResult.bingBatchStatus].filter(Boolean).join(' · ')
      ),
    }).catch(() => {});

    return res.status(200).json({
      ok: true,
      username: page.username,
      targetUrl: canonical,
      sitemapUrl: `${origin}/sitemap-profiles.xml`,
      ping: pingResult,
    });
  } catch (err: any) {
    return res.status(500).json({ ok: false, error: 'admin_submit_failed', message: err?.message });
  }
}

/**
 * POST /api/seo/admin/moderate-background
 * Allows SEO/Platform admin to reset a user's custom/uploaded background to Pure White default
 */
export async function handleSeoAdminModerateBackground(req: ExpressReq, res: ExpressRes) {
  const adminActor = await requireVerifiedAdmin(req, res);
  if (!adminActor) return;

  const username = String(req.body?.username || '').replace(/^@+/, '').toLowerCase().trim();
  if (!username) {
    return res.status(400).json({ ok: false, error: 'missing_username' });
  }

  try {
    let existing = await dbGetProfile(username);
    if (!existing) {
      existing = await withTimeout(firebaseGetProfile(username), null);
    }
    if (!existing) {
      return res.status(404).json({ ok: false, error: 'profile_not_found' });
    }
    deleteUserUploadedBackgrounds(username);
    const updatedAt = new Date().toISOString();
    const resetBg = { ...DEFAULT_BACKGROUND_CONFIG };
    const nextAppearance =
      existing.appearance && existing.appearance.schemaVersion === 2
        ? {
            ...existing.appearance,
            background: { type: 'solid', color: '#FFFFFF' },
            updatedAt,
          }
        : existing.appearance ?? null;

    if (nextAppearance) {
      await dbWriteAppearanceState(username, (cur) => ({
        nextProfile: {
          ...(cur.profile || existing),
          background: resetBg,
          appearance: nextAppearance,
          updatedAt,
        },
        result: true,
      }));
    }

    const saveRes = await dbSaveProfile({
      userId: existing.userId || 'owner',
      username,
      primaryEmail: existing.primaryEmail,
      background: resetBg,
      ...(nextAppearance !== null ? { appearance: nextAppearance } : {}),
      updatedAt,
    });

    await Promise.all([
      awaitFirebaseWrite(
        firebaseSaveProfile(
          username,
          saveRes?.profile || {
            ...existing,
            background: resetBg,
            ...(nextAppearance !== null ? { appearance: nextAppearance } : {}),
            updatedAt,
          },
          existing.userId
        ),
        'saveProfile'
      ),
      nextAppearance
        ? awaitFirebaseWrite(
            firebaseSaveAppearanceState(
              username,
              { appearance: nextAppearance },
              existing.userId
            ),
            'saveAppearanceState'
          )
        : Promise.resolve(),
    ]);

    invalidatePublicPageCache(username);
    return res.status(200).json({ ok: true, username, background: resetBg });
  } catch (err: any) {
    return sendMutationError(res, err, 'moderate_failed');
  }
}

/**
 * GET /api/seo/admin/gsc-config
 * Returns redacted GSC service account summary (never returns private_key)
 */
export async function handleSeoAdminGetGscConfig(req: ExpressReq, res: ExpressRes) {
  const adminActor = await requireVerifiedAdmin(req, res);
  if (!adminActor) return;
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  const gsc = await getGscSafeConfigSummaryAsync();
  return res.status(200).json({ ok: true, gsc });
}

/**
 * POST /api/seo/admin/gsc-config
 * Validates, AES-256-GCM encrypts, persists GSC credentials to Firebase, and optionally tests live.
 */
export async function handleSeoAdminSaveGscConfig(req: ExpressReq, res: ExpressRes) {
  const adminActor = await requireVerifiedAdmin(req, res);
  if (!adminActor) return;
  if (!isSafeSameOriginMutation(req)) {
    return res.status(403).json({ ok: false, error: 'invalid_origin', message: 'Cross-origin mutation blocked.' });
  }
  const rateKey = adminActor.email || adminActor.userId || getBlueskyClientIp(req);
  if (!checkAdminGscRateLimit(rateKey)) {
    return res.status(429).json({ ok: false, error: 'rate_limited', message: 'Too many GSC config attempts. Try again later.' });
  }

  try {
    const body = req.body || {};
    const rawJson =
      typeof body.json === 'string'
        ? body.json
        : typeof body.rawJson === 'string'
          ? body.rawJson
          : body.json && typeof body.json === 'object'
            ? JSON.stringify(body.json)
            : undefined;
    const propertyUrl = typeof body.propertyUrl === 'string' ? body.propertyUrl : undefined;

    if (rawJson && Buffer.byteLength(rawJson, 'utf8') > 25 * 1024) {
      return res.status(413).json({
        ok: false,
        error: 'Service Account JSON exceeds the 25 KB limit.',
      });
    }

    const saved = await saveGscRuntimeConfigAsync({
      rawJson,
      propertyUrl,
      updatedBy: adminActor.email || adminActor.userId || 'admin',
    });
    if (!saved.ok) {
      return res.status(saved.status).json({
        ok: false,
        error: saved.error,
        gsc: saved.summary,
      });
    }
    const connection = body.test === false ? null : await testGscConnection();
    const freshSummary = await getGscSafeConfigSummaryAsync();
    return res.status(200).json({
      ok: true,
      warning: saved.warning || null,
      gsc: freshSummary,
      connection,
    });
  } catch (err: any) {
    return res.status(500).json({
      ok: false,
      error: redactSecrets(err?.message || 'Failed to save GSC configuration.'),
    });
  }
}

/**
 * DELETE /api/seo/admin/gsc-config
 * Clears the stored encrypted GSC service account configuration
 */
export async function handleSeoAdminDeleteGscConfig(req: ExpressReq, res: ExpressRes) {
  const adminActor = await requireVerifiedAdmin(req, res);
  if (!adminActor) return;
  if (!isSafeSameOriginMutation(req)) {
    return res.status(403).json({ ok: false, error: 'invalid_origin', message: 'Cross-origin mutation blocked.' });
  }
  const summary = await clearGscRuntimeConfigAsync();
  return res.status(200).json({ ok: true, gsc: summary });
}

/**
 * POST /api/seo/admin/gsc-test
 * Tests live OAuth JWT exchange and Google Search Console /sites access
 */
export async function handleSeoAdminTestGsc(req: ExpressReq, res: ExpressRes) {
  const adminActor = await requireVerifiedAdmin(req, res);
  if (!adminActor) return;
  const rateKey = adminActor.email || adminActor.userId || getBlueskyClientIp(req);
  if (!checkAdminGscRateLimit(rateKey)) {
    return res.status(429).json({ ok: false, error: 'rate_limited', message: 'Too many GSC test requests. Try again later.' });
  }
  try {
    const result = await testGscConnection();
    const gsc = await getGscSafeConfigSummaryAsync();
    return res.status(200).json({
      ok: result.ok,
      connection: result,
      gsc,
    });
  } catch (err: any) {
    return res.status(500).json({
      ok: false,
      error: redactSecrets(err?.message || 'GSC connection test failed.'),
    });
  }
}

/**
 * GET /api/seo/admin/bing-stats
 * Returns Bing Webmaster sitemap/crawl/traffic stats using server-only BING_WEBMASTER_API_KEY
 */
export async function handleSeoAdminBingStats(req: ExpressReq, res: ExpressRes) {
  const adminActor = await requireVerifiedAdmin(req, res);
  if (!adminActor) return;
  try {
    const stats = await fetchBingWebmasterStats();
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    return res.status(200).json({ ok: stats.ok, stats });
  } catch (err: any) {
    return res.status(500).json({
      ok: false,
      error: redactSecrets(err?.message || 'Failed to fetch Bing Webmaster stats.'),
    });
  }
}
