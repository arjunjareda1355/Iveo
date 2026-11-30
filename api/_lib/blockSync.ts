import {
  dbGetBlocks,
  dbGetBlockSyncMeta,
  dbGetProfile,
  dbGetProtectedLinkIds,
  dbSaveBlocks,
} from './azureSql.ts';
import { firebaseGetBlocks, firebaseGetProfile } from './firebaseServer.ts';
import { isNewerTimestamp } from './profileMerge.ts';

const FIREBASE_BLOCK_SYNC_TIMEOUT_MS = 6_000;

function withTimeout<T>(promise: Promise<T>, fallback: T, ms = FIREBASE_BLOCK_SYNC_TIMEOUT_MS): Promise<T> {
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

export interface ResolveAuthoritativeBlocksOptions {
  username: string;
  initialBlocks?: any[];
  profile?: any | null;
  fbProf?: any | null;
  cameFromFirebase?: boolean;
  fetchFbProfile?: (username: string) => Promise<any | null>;
  fetchFbBlocks?: (username: string, userId?: string | null) => Promise<any[]>;
}

/**
 * Authoritatively resolves a user's blocks across local SQL/disk store and Firestore,
 * comparing block-specific `blocksUpdatedAt` timestamps so newer Firebase block edits
 * (including intentional empty `[]` lists) win even if the local profile was touched later.
 */
export async function resolveAuthoritativeBlocks(
  opts: ResolveAuthoritativeBlocksOptions
): Promise<any[]> {
  const clean = (opts.username || '').replace(/^@+/, '').toLowerCase().trim();
  if (!clean) return [];

  const initialBlocks = Array.isArray(opts.initialBlocks)
    ? opts.initialBlocks
    : await dbGetBlocks(clean).catch(() => []);

  const syncMeta = await dbGetBlockSyncMeta(clean).catch(() => ({
    blocksInitialized: false,
    blocksUpdatedAt: null as string | null,
    deletedBlockIds: new Set<string>(),
  }));

  const fbProf =
    opts.fbProf !== undefined
      ? opts.fbProf
      : await withTimeout(
          (opts.fetchFbProfile || firebaseGetProfile)(clean),
          null
        );

  const profile =
    opts.profile !== undefined
      ? opts.profile
      : await dbGetProfile(clean).catch(() => null);

  const localBlocksTs =
    syncMeta.blocksUpdatedAt ||
    profile?.blocksUpdatedAt ||
    (syncMeta.blocksInitialized ? profile?.updatedAt : null) ||
    null;

  const firebaseBlocksNewer = Boolean(
    fbProf?.blocksUpdatedAt &&
      (!localBlocksTs || isNewerTimestamp(fbProf.blocksUpdatedAt, localBlocksTs))
  );

  const cameFromFirebase = Boolean(opts.cameFromFirebase);
  const shouldTryFirebaseBlocks =
    cameFromFirebase ||
    firebaseBlocksNewer ||
    (!syncMeta.blocksInitialized && (!initialBlocks || initialBlocks.length === 0));

  let allBlocks = initialBlocks;

  if (shouldTryFirebaseBlocks) {
    const fbBlocks = await withTimeout(
      (opts.fetchFbBlocks || firebaseGetBlocks)(clean, fbProf?.userId || profile?.userId),
      null as any[] | null
    );
    if (Array.isArray(fbBlocks)) {
      const trustFirebaseList = cameFromFirebase || firebaseBlocksNewer;
      const filteredFb = fbBlocks.filter(
        (b) => trustFirebaseList || !syncMeta.deletedBlockIds.has(String(b?.id || ''))
      );
      const firebaseAuthoritativeEmpty = Boolean(
        fbProf?.blocksInitialized && (firebaseBlocksNewer || initialBlocks.length === 0)
      );
      if (
        (trustFirebaseList && (filteredFb.length > 0 || firebaseAuthoritativeEmpty)) ||
        (filteredFb.length > 0 && initialBlocks.length === 0)
      ) {
        allBlocks = filteredFb;
        const backfillTs =
          typeof fbProf?.blocksUpdatedAt === 'string' && fbProf.blocksUpdatedAt
            ? fbProf.blocksUpdatedAt
            : typeof fbProf?.updatedAt === 'string' && fbProf.updatedAt
              ? fbProf.updatedAt
              : undefined;
        dbSaveBlocks(
          clean,
          filteredFb,
          fbProf?.userId || profile?.userId,
          fbProf?.primaryEmail ?? profile?.primaryEmail ?? null,
          backfillTs
        ).catch(() => {});
      }
    }
  }

  const protectedIdsSet = new Set(await dbGetProtectedLinkIds(clean).catch(() => []));
  return allBlocks.map((b) =>
    protectedIdsSet.has(String(b?.id || '')) && !b?.isProtected ? { ...b, isProtected: true } : b
  );
}
