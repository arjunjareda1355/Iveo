import crypto from 'node:crypto';
import { dbGetBlocks, dbGetProfile, dbSaveBlocks } from '../azureSql.ts';
import { firebaseSaveBlocks } from '../firebaseServer.ts';
import {
  assertServiceOwnership,
  capturePageSnapshot,
  recordRevisionAndAudit,
} from './revisionsService.ts';
import type { ServiceActorContext, ServiceResult } from './types.ts';
import { VALID_BLOCK_KINDS } from './types.ts';

const BLOCK_KINDS_SET = new Set<string>(VALID_BLOCK_KINDS);

function isSafeBlockUrl(raw: string | null | undefined): boolean {
  if (!raw) return true;
  const trimmed = String(raw).trim();
  if (!trimmed) return true;
  if (trimmed.startsWith('/')) return true;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' || parsed.protocol === 'mailto:' || parsed.protocol === 'tel:';
  } catch {
    return false;
  }
}

function normalizeBlockPositions(blocks: any[]): any[] {
  return blocks.map((b, idx) => ({
    ...b,
    position: idx,
  }));
}

export async function listBlocksForActor(
  actor: ServiceActorContext,
  username: string,
  opts?: { includeArchived?: boolean }
): Promise<ServiceResult<any[]>> {
  const auth = await assertServiceOwnership(actor, username);
  if (!auth.ok) return auth;
  const all = await dbGetBlocks(auth.username);
  const filtered = opts?.includeArchived ? all : all.filter((b: any) => !b?.isArchived);
  return { ok: true, data: filtered };
}

export async function createBlockForActor(
  actor: ServiceActorContext,
  username: string,
  input: Record<string, any>,
  opts?: { onCacheInvalidate?: (username: string) => void }
): Promise<ServiceResult<any>> {
  const auth = await assertServiceOwnership(actor, username);
  if (!auth.ok) return auth;
  const clean = auth.username;

  const kind = String(input.kind || 'link').trim().toLowerCase();
  if (!BLOCK_KINDS_SET.has(kind)) {
    return { ok: false, status: 400, error: 'validation_error', message: `Unsupported block kind: ${kind}` };
  }
  const title = String(input.title ?? '').trim().slice(0, 256);
  if (!title && kind !== 'divider') {
    return { ok: false, status: 400, error: 'validation_error', message: 'Block title is required.' };
  }
  if (input.url !== undefined && input.url !== null && !isSafeBlockUrl(input.url)) {
    return { ok: false, status: 400, error: 'validation_error', message: 'Invalid or unsafe block URL protocol.' };
  }

  const profile = await dbGetProfile(clean);
  const before = await capturePageSnapshot(clean);
  const existing = await dbGetBlocks(clean);

  const newBlock: Record<string, any> = {
    ...input,
    id: typeof input.id === 'string' && input.id.trim() ? input.id.trim() : crypto.randomUUID(),
    userId: profile?.userId || actor.userId,
    kind,
    title,
    url: input.url ?? null,
    icon: input.icon ?? null,
    thumbnailPath: input.thumbnailPath ?? null,
    thumbnailUrl: input.thumbnailUrl ?? null,
    layout: input.layout === 'featured' ? 'featured' : 'classic',
    embedProvider: input.embedProvider ?? null,
    startAt: input.startAt ?? null,
    endAt: input.endAt ?? null,
    isActive: input.isActive !== undefined ? Boolean(input.isActive) : true,
    isArchived: Boolean(input.isArchived),
  };

  const insertAt =
    typeof input.position === 'number' && Number.isFinite(input.position)
      ? Math.max(0, Math.min(existing.length, Math.trunc(input.position)))
      : 0;

  const nextBlocks = [...existing];
  nextBlocks.splice(insertAt, 0, newBlock);
  const ordered = normalizeBlockPositions(nextBlocks);

  const nowIso = new Date().toISOString();
  const saveRes = await dbSaveBlocks(clean, ordered, actor.userId, actor.emailVerified ? actor.email : null, nowIso);
  if (!saveRes.ok) {
    return { ok: false, status: 403, error: 'forbidden', message: saveRes.error || 'Could not create block.' };
  }
  await firebaseSaveBlocks(clean, ordered, profile?.userId || actor.userId).catch(() => {});
  opts?.onCacheInvalidate?.(clean);

  const after = await capturePageSnapshot(clean);
  const savedBlock = ordered.find((b) => b.id === newBlock.id) || newBlock;
  const { revision } = await recordRevisionAndAudit({
    actor,
    username: clean,
    before,
    after,
    summary: `Added ${kind} block "${title || 'Divider'}"`,
    action: 'block.create',
    targetType: 'block',
    targetId: savedBlock.id,
    metadata: { kind, title },
  });

  return { ok: true, data: savedBlock, revisionId: revision.id };
}

export async function updateBlockForActor(
  actor: ServiceActorContext,
  username: string,
  blockId: string,
  patch: Record<string, any>,
  opts?: { onCacheInvalidate?: (username: string) => void }
): Promise<ServiceResult<any>> {
  const auth = await assertServiceOwnership(actor, username);
  if (!auth.ok) return auth;
  const clean = auth.username;

  if (patch.kind !== undefined && !BLOCK_KINDS_SET.has(String(patch.kind).toLowerCase())) {
    return { ok: false, status: 400, error: 'validation_error', message: `Unsupported block kind: ${patch.kind}` };
  }
  if (patch.url !== undefined && patch.url !== null && !isSafeBlockUrl(patch.url)) {
    return { ok: false, status: 400, error: 'validation_error', message: 'Invalid or unsafe block URL protocol.' };
  }

  const profile = await dbGetProfile(clean);
  const before = await capturePageSnapshot(clean);
  const existing = await dbGetBlocks(clean);
  const idx = existing.findIndex((b: any) => b?.id === blockId);
  if (idx < 0) {
    return { ok: false, status: 404, error: 'not_found', message: 'Block not found.' };
  }

  const current = existing[idx];
  const updated: Record<string, any> = {
    ...current,
    ...patch,
    id: current.id,
    userId: current.userId || profile?.userId || actor.userId,
    title: patch.title !== undefined ? String(patch.title).trim().slice(0, 256) : current.title,
  };

  const nextBlocks = [...existing];
  nextBlocks[idx] = updated;

  const nowIso = new Date().toISOString();
  const saveRes = await dbSaveBlocks(clean, nextBlocks, actor.userId, actor.emailVerified ? actor.email : null, nowIso);
  if (!saveRes.ok) {
    return { ok: false, status: 403, error: 'forbidden', message: saveRes.error || 'Could not update block.' };
  }
  await firebaseSaveBlocks(clean, nextBlocks, profile?.userId || actor.userId).catch(() => {});
  opts?.onCacheInvalidate?.(clean);

  const after = await capturePageSnapshot(clean);
  const { revision } = await recordRevisionAndAudit({
    actor,
    username: clean,
    before,
    after,
    summary: `Updated block "${updated.title || updated.kind}"`,
    action: 'block.update',
    targetType: 'block',
    targetId: blockId,
    metadata: { changedKeys: Object.keys(patch) },
  });

  return { ok: true, data: updated, revisionId: revision.id };
}

export async function deleteBlockForActor(
  actor: ServiceActorContext,
  username: string,
  blockId: string,
  opts?: { onCacheInvalidate?: (username: string) => void }
): Promise<ServiceResult<{ deletedId: string; remainingCount: number }>> {
  const auth = await assertServiceOwnership(actor, username);
  if (!auth.ok) return auth;
  const clean = auth.username;

  const profile = await dbGetProfile(clean);
  const before = await capturePageSnapshot(clean);
  const existing = await dbGetBlocks(clean);
  const target = existing.find((b: any) => b?.id === blockId);
  if (!target) {
    return { ok: false, status: 404, error: 'not_found', message: 'Block not found.' };
  }

  const nextBlocks = normalizeBlockPositions(existing.filter((b: any) => b?.id !== blockId));
  const nowIso = new Date().toISOString();
  const saveRes = await dbSaveBlocks(clean, nextBlocks, actor.userId, actor.emailVerified ? actor.email : null, nowIso);
  if (!saveRes.ok) {
    return { ok: false, status: 403, error: 'forbidden', message: saveRes.error || 'Could not delete block.' };
  }
  await firebaseSaveBlocks(clean, nextBlocks, profile?.userId || actor.userId).catch(() => {});
  opts?.onCacheInvalidate?.(clean);

  const after = await capturePageSnapshot(clean);
  const { revision } = await recordRevisionAndAudit({
    actor,
    username: clean,
    before,
    after,
    summary: `Deleted block "${target.title || target.kind}"`,
    action: 'block.delete',
    targetType: 'block',
    targetId: blockId,
    metadata: { kind: target.kind, title: target.title },
  });

  return {
    ok: true,
    data: { deletedId: blockId, remainingCount: nextBlocks.length },
    revisionId: revision.id,
  };
}

export async function reorderBlocksForActor(
  actor: ServiceActorContext,
  username: string,
  orderedIds: string[],
  opts?: { onCacheInvalidate?: (username: string) => void }
): Promise<ServiceResult<any[]>> {
  const auth = await assertServiceOwnership(actor, username);
  if (!auth.ok) return auth;
  const clean = auth.username;

  if (!Array.isArray(orderedIds) || orderedIds.length === 0) {
    return { ok: false, status: 400, error: 'validation_error', message: 'orderedIds must be a non-empty array.' };
  }

  const profile = await dbGetProfile(clean);
  const before = await capturePageSnapshot(clean);
  const existing = await dbGetBlocks(clean);
  const byId = new Map<string, any>();
  for (const b of existing) {
    if (b?.id) byId.set(String(b.id), b);
  }

  const placed = new Set<string>();
  const reordered: any[] = [];
  for (const rawId of orderedIds) {
    const id = String(rawId || '').trim();
    const block = byId.get(id);
    if (!block) {
      return { ok: false, status: 400, error: 'validation_error', message: `Unknown block id: ${id}` };
    }
    if (!placed.has(id)) {
      placed.add(id);
      reordered.push(block);
    }
  }
  // Keep any blocks omitted from orderedIds at the end instead of silently deleting them
  for (const b of existing) {
    if (b?.id && !placed.has(String(b.id))) {
      reordered.push(b);
    }
  }

  const ordered = normalizeBlockPositions(reordered);
  const nowIso = new Date().toISOString();
  const saveRes = await dbSaveBlocks(clean, ordered, actor.userId, actor.emailVerified ? actor.email : null, nowIso);
  if (!saveRes.ok) {
    return { ok: false, status: 403, error: 'forbidden', message: saveRes.error || 'Could not reorder blocks.' };
  }
  await firebaseSaveBlocks(clean, ordered, profile?.userId || actor.userId).catch(() => {});
  opts?.onCacheInvalidate?.(clean);

  const after = await capturePageSnapshot(clean);
  const { revision } = await recordRevisionAndAudit({
    actor,
    username: clean,
    before,
    after,
    summary: `Reordered ${orderedIds.length} blocks`,
    action: 'blocks.reorder',
    targetType: 'block',
    targetId: clean,
    metadata: { count: orderedIds.length },
  });

  return { ok: true, data: ordered, revisionId: revision.id };
}
