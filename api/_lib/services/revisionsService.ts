import {
  dbGetProfile,
  dbGetBlocks,
  dbSaveProfile,
  dbSaveBlocks,
  dbVerifyOwnership,
  dbWriteAppearanceState,
} from '../azureSql.ts';
import { firebaseSaveProfile, firebaseSaveBlocks } from '../firebaseServer.ts';
import {
  generateOpaqueId,
  storeGetNextRevisionVersion,
  storeGetRevisionById,
  storeInsertAuditLog,
  storeInsertRevision,
  storeListAuditLog,
  storeListRevisions,
} from './platformStore.ts';
import type {
  AuditLogEntry,
  AuditStatus,
  AuditTargetType,
  ChangeSource,
  PageSnapshot,
  PaginatedResult,
  RevisionDiffSummary,
  RevisionRecord,
  ServiceActorContext,
  ServiceResult,
} from './types.ts';

function normalizeUsername(username: string): string {
  return String(username || '').replace(/^@+/, '').toLowerCase().trim();
}

function stableJson(val: unknown): string {
  if (val === null || val === undefined) return 'null';
  if (typeof val !== 'object') return JSON.stringify(val);
  if (Array.isArray(val)) return `[${val.map(stableJson).join(',')}]`;
  const entries = Object.entries(val as Record<string, unknown>)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${JSON.stringify(k)}:${stableJson(v)}`);
  return `{${entries.join(',')}}`;
}

export function sanitizeSnapshotProfile(profile: Record<string, any> | null): Record<string, any> | null {
  if (!profile || typeof profile !== 'object') return null;
  const copy: Record<string, any> = { ...profile };
  // Never store sensitive/internal fields or large binary blobs in revision snapshots
  delete copy.avatarData;
  delete copy.backgroundData;
  return copy;
}

export function computePageDiff(
  before: PageSnapshot | null,
  after: PageSnapshot
): RevisionDiffSummary {
  const diff: RevisionDiffSummary = {
    profileFields: [],
    appearanceFields: [],
    addedBlockIds: [],
    removedBlockIds: [],
    updatedBlockIds: [],
    reordered: false,
  };

  if (!before) {
    if (after.profile) diff.profileFields = ['initial'];
    if (after.appearance) diff.appearanceFields = ['initial'];
    diff.addedBlockIds = after.blocks.map((b) => String(b?.id || '')).filter(Boolean);
    return diff;
  }

  const prevProf = before.profile || {};
  const nextProf = after.profile || {};
  const profKeys = new Set([
    ...Object.keys(prevProf),
    ...Object.keys(nextProf),
  ]);
  for (const key of profKeys) {
    if (key === 'updatedAt' || key === 'appearance' || key === 'subscription' || key === 'plan' || key === 'avatarData') continue;
    if (stableJson(prevProf[key]) !== stableJson(nextProf[key])) {
      diff.profileFields.push(key);
    }
  }

  const prevApp = before.appearance || {};
  const nextApp = after.appearance || {};
  const appKeys = new Set([...Object.keys(prevApp), ...Object.keys(nextApp)]);
  for (const key of appKeys) {
    if (key === 'updatedAt') continue;
    if (stableJson(prevApp[key]) !== stableJson(nextApp[key])) {
      diff.appearanceFields.push(key);
    }
  }

  const prevBlocksById = new Map<string, Record<string, any>>();
  const prevOrder: string[] = [];
  for (const b of before.blocks || []) {
    if (b?.id) {
      prevBlocksById.set(String(b.id), b);
      prevOrder.push(String(b.id));
    }
  }

  const nextBlocksById = new Map<string, Record<string, any>>();
  const nextOrder: string[] = [];
  for (const b of after.blocks || []) {
    if (b?.id) {
      nextBlocksById.set(String(b.id), b);
      nextOrder.push(String(b.id));
    }
  }

  for (const [id, block] of nextBlocksById.entries()) {
    const prev = prevBlocksById.get(id);
    if (!prev) {
      diff.addedBlockIds.push(id);
    } else if (stableJson(prev) !== stableJson(block)) {
      diff.updatedBlockIds.push(id);
    }
  }

  for (const id of prevBlocksById.keys()) {
    if (!nextBlocksById.has(id)) {
      diff.removedBlockIds.push(id);
    }
  }

  const commonPrev = prevOrder.filter((id) => nextBlocksById.has(id));
  const commonNext = nextOrder.filter((id) => prevBlocksById.has(id));
  if (commonPrev.length === commonNext.length && commonPrev.some((id, idx) => id !== commonNext[idx])) {
    diff.reordered = true;
  }

  return diff;
}

export async function capturePageSnapshot(username: string): Promise<PageSnapshot> {
  const clean = normalizeUsername(username);
  const [profile, blocks] = await Promise.all([
    dbGetProfile(clean).catch(() => null),
    dbGetBlocks(clean).catch(() => []),
  ]);
  const cleanProfile = sanitizeSnapshotProfile(profile);
  const cleanAppearance =
    profile?.appearance && typeof profile.appearance === 'object'
      ? JSON.parse(JSON.stringify(profile.appearance))
      : null;

  return {
    username: clean,
    capturedAt: new Date().toISOString(),
    profile: cleanProfile,
    blocks: Array.isArray(blocks) ? JSON.parse(JSON.stringify(blocks)) : [],
    appearance: cleanAppearance,
  };
}

export async function recordAuditEvent(params: {
  actor: ServiceActorContext;
  username: string;
  action: string;
  targetType: AuditTargetType;
  targetId?: string | null;
  status?: AuditStatus;
  revisionId?: string | null;
  metadata?: Record<string, unknown>;
}): Promise<AuditLogEntry> {
  const entry: AuditLogEntry = {
    id: generateOpaqueId('aud'),
    userId: params.actor.userId,
    username: normalizeUsername(params.username),
    source: params.actor.source,
    actorId: params.actor.actorId || params.actor.userId,
    actorLabel: params.actor.actorLabel || params.actor.source,
    action: params.action,
    targetType: params.targetType,
    targetId: params.targetId || null,
    status: params.status || 'success',
    revisionId: params.revisionId || null,
    metadata: params.metadata || {},
    createdAt: new Date().toISOString(),
  };
  return storeInsertAuditLog(entry);
}

export async function recordRevisionAndAudit(params: {
  actor: ServiceActorContext;
  username: string;
  before: PageSnapshot | null;
  after?: PageSnapshot | null;
  summary: string;
  action: string;
  targetType: AuditTargetType;
  targetId?: string | null;
  restoredFromId?: string | null;
  metadata?: Record<string, unknown>;
}): Promise<{ revision: RevisionRecord; audit: AuditLogEntry }> {
  const clean = normalizeUsername(params.username);
  const afterSnapshot = params.after || (await capturePageSnapshot(clean));
  const diff = computePageDiff(params.before, afterSnapshot);
  const versionNumber = await storeGetNextRevisionVersion(clean);
  const nowIso = new Date().toISOString();

  const revision: RevisionRecord = {
    id: generateOpaqueId('rev'),
    userId: params.actor.userId,
    username: clean,
    versionNumber,
    source: params.actor.source,
    actorId: params.actor.actorId || params.actor.userId,
    actorLabel: params.actor.actorLabel || params.actor.source,
    summary: params.summary.slice(0, 500),
    diff,
    snapshot: afterSnapshot,
    restoredFromId: params.restoredFromId || null,
    createdAt: nowIso,
  };

  await storeInsertRevision(revision);
  const audit = await recordAuditEvent({
    actor: params.actor,
    username: clean,
    action: params.action,
    targetType: params.targetType,
    targetId: params.targetId || revision.id,
    status: 'success',
    revisionId: revision.id,
    metadata: {
      ...(params.metadata || {}),
      versionNumber,
      summary: revision.summary,
      diff,
    },
  });

  return { revision, audit };
}

export async function assertServiceOwnership(
  actor: ServiceActorContext,
  username: string
): Promise<{ ok: true; username: string } | { ok: false; status: number; error: 'unauthorized' | 'forbidden' | 'validation_error'; message: string }> {
  if (!actor?.userId) {
    return { ok: false, status: 401, error: 'unauthorized', message: 'Authentication required.' };
  }
  const clean = normalizeUsername(username);
  if (!clean) {
    return { ok: false, status: 400, error: 'validation_error', message: 'Username is required.' };
  }
  const authorized = await dbVerifyOwnership(clean, actor.userId, actor.emailVerified ? actor.email : null);
  if (!authorized) {
    return { ok: false, status: 403, error: 'forbidden', message: 'You are not authorized to access this page.' };
  }
  return { ok: true, username: clean };
}

export async function listRevisions(
  actor: ServiceActorContext,
  username: string,
  opts?: { limit?: number; offset?: number; includeSnapshot?: boolean }
): Promise<ServiceResult<PaginatedResult<RevisionRecord>>> {
  const auth = await assertServiceOwnership(actor, username);
  if (!auth.ok) return auth;
  const page = await storeListRevisions(auth.username, opts);
  return { ok: true, data: page };
}

export async function getRevision(
  actor: ServiceActorContext,
  username: string,
  revisionId: string
): Promise<ServiceResult<RevisionRecord>> {
  const auth = await assertServiceOwnership(actor, username);
  if (!auth.ok) return auth;
  const rev = await storeGetRevisionById(auth.username, revisionId);
  if (!rev) {
    return { ok: false, status: 404, error: 'not_found', message: 'Revision not found.' };
  }
  return { ok: true, data: rev };
}

export async function restorePageFromSnapshot(params: {
  actor: ServiceActorContext;
  username: string;
  targetSnapshot: PageSnapshot;
  summary: string;
  action: string;
  targetType: AuditTargetType;
  targetId?: string | null;
  restoredFromId?: string | null;
  onCacheInvalidate?: (username: string) => void;
}): Promise<ServiceResult<{ snapshot: PageSnapshot; revision: RevisionRecord }>> {
  const auth = await assertServiceOwnership(params.actor, params.username);
  if (!auth.ok) return auth;
  const clean = auth.username;
  const before = await capturePageSnapshot(clean);
  const existingProfile = await dbGetProfile(clean);
  const verifiedEmail = params.actor.emailVerified ? params.actor.email : null;
  const snapProfile = params.targetSnapshot.profile || {};
  const snapBlocks = Array.isArray(params.targetSnapshot.blocks) ? params.targetSnapshot.blocks : [];
  const snapAppearance = params.targetSnapshot.appearance ?? null;
  const nowIso = new Date().toISOString();

  // Restore profile without ever overwriting privileged fields (plan, subscription, createdAt, primaryEmail, deleted status)
  if (existingProfile) {
    const saveRes = await dbSaveProfile(
      {
        userId: existingProfile.userId || params.actor.userId,
        username: clean,
        displayName: snapProfile.displayName ?? existingProfile.displayName,
        bio: snapProfile.bio ?? existingProfile.bio,
        avatarUrl: snapProfile.avatarUrl !== undefined ? snapProfile.avatarUrl : existingProfile.avatarUrl,
        avatarType: snapProfile.avatarType ?? existingProfile.avatarType,
        avatarId: snapProfile.avatarId !== undefined ? snapProfile.avatarId : existingProfile.avatarId,
        vibeId: snapProfile.vibeId ?? existingProfile.vibeId,
        buttonShape: snapProfile.buttonShape ?? existingProfile.buttonShape,
        socials: snapProfile.socials ?? existingProfile.socials,
        socialsPosition: snapProfile.socialsPosition ?? existingProfile.socialsPosition,
        hideFooter: snapProfile.hideFooter !== undefined ? snapProfile.hideFooter : existingProfile.hideFooter,
        hideFromSearch: snapProfile.hideFromSearch !== undefined ? snapProfile.hideFromSearch : existingProfile.hideFromSearch,
        background: snapProfile.background !== undefined ? snapProfile.background : existingProfile.background,
        fontSettings: snapProfile.fontSettings !== undefined ? snapProfile.fontSettings : existingProfile.fontSettings,
        buttonColors: snapProfile.buttonColors !== undefined ? snapProfile.buttonColors : existingProfile.buttonColors,
        layoutSettings: snapProfile.layoutSettings !== undefined ? snapProfile.layoutSettings : existingProfile.layoutSettings,
        businessCard: snapProfile.businessCard !== undefined ? snapProfile.businessCard : existingProfile.businessCard,
        customSeoTitle: snapProfile.customSeoTitle !== undefined ? snapProfile.customSeoTitle : existingProfile.customSeoTitle,
        customSeoDescription: snapProfile.customSeoDescription !== undefined ? snapProfile.customSeoDescription : existingProfile.customSeoDescription,
        whatsappNumber: snapProfile.whatsappNumber !== undefined ? snapProfile.whatsappNumber : existingProfile.whatsappNumber,
        googleAnalyticsId: snapProfile.googleAnalyticsId !== undefined ? snapProfile.googleAnalyticsId : existingProfile.googleAnalyticsId,
        metaPixelId: snapProfile.metaPixelId !== undefined ? snapProfile.metaPixelId : existingProfile.metaPixelId,
        appearance: snapAppearance,
        updatedAt: nowIso,
      },
      { allowPrivilegedFields: false }
    );
    if (saveRes && !saveRes.ok) {
      return { ok: false, status: 403, error: 'forbidden', message: saveRes.error || 'Could not restore profile.' };
    }
    if (saveRes?.profile) {
      await firebaseSaveProfile(clean, saveRes.profile, existingProfile.userId || params.actor.userId).catch(() => {});
    }
  }

  if (snapAppearance) {
    await dbWriteAppearanceState(clean, (state) => ({
      nextProfile: state.profile
        ? {
            ...state.profile,
            appearance: { ...snapAppearance, updatedAt: nowIso },
            updatedAt: nowIso,
          }
        : null,
      nextHistory: state.history,
      nextThemes: state.themes,
      result: true,
    })).catch(() => {});
  }

  const blockSave = await dbSaveBlocks(clean, snapBlocks, params.actor.userId, verifiedEmail, nowIso);
  if (!blockSave.ok) {
    return { ok: false, status: 403, error: 'forbidden', message: blockSave.error || 'Could not restore blocks.' };
  }
  await firebaseSaveBlocks(clean, snapBlocks, existingProfile?.userId || params.actor.userId).catch(() => {});

  params.onCacheInvalidate?.(clean);

  const after = await capturePageSnapshot(clean);
  const { revision } = await recordRevisionAndAudit({
    actor: {
      ...params.actor,
      source: params.actor.source === 'dashboard' ? 'restore' : params.actor.source,
    },
    username: clean,
    before,
    after,
    summary: params.summary,
    action: params.action,
    targetType: params.targetType,
    targetId: params.targetId || params.restoredFromId || null,
    restoredFromId: params.restoredFromId || null,
  });

  return { ok: true, data: { snapshot: after, revision }, revisionId: revision.id };
}

export async function restoreRevision(
  actor: ServiceActorContext,
  username: string,
  revisionId: string,
  onCacheInvalidate?: (username: string) => void
): Promise<ServiceResult<{ snapshot: PageSnapshot; revision: RevisionRecord }>> {
  const auth = await assertServiceOwnership(actor, username);
  if (!auth.ok) return auth;
  const rev = await storeGetRevisionById(auth.username, revisionId);
  if (!rev || !rev.snapshot) {
    return { ok: false, status: 404, error: 'not_found', message: 'Revision snapshot not found.' };
  }
  return restorePageFromSnapshot({
    actor,
    username: auth.username,
    targetSnapshot: rev.snapshot,
    summary: `Restored page to version ${rev.versionNumber}`,
    action: 'revision.restore',
    targetType: 'revision',
    targetId: revisionId,
    restoredFromId: revisionId,
    onCacheInvalidate,
  });
}

export async function listAuditLog(
  actor: ServiceActorContext,
  username: string,
  opts?: {
    limit?: number;
    offset?: number;
    source?: ChangeSource;
    action?: string;
    targetType?: AuditTargetType;
    status?: AuditStatus;
  }
): Promise<ServiceResult<PaginatedResult<AuditLogEntry>>> {
  const auth = await assertServiceOwnership(actor, username);
  if (!auth.ok) return auth;
  const page = await storeListAuditLog(auth.username, opts);
  return { ok: true, data: page };
}
