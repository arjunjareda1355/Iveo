import {
  generateOpaqueId,
  storeDeleteSnapshot,
  storeGetSnapshotById,
  storeInsertSnapshot,
  storeListSnapshots,
} from './platformStore.ts';
import {
  assertServiceOwnership,
  capturePageSnapshot,
  recordAuditEvent,
  restorePageFromSnapshot,
} from './revisionsService.ts';
import type {
  PageSnapshot,
  PaginatedResult,
  RevisionRecord,
  ServiceActorContext,
  ServiceResult,
  SnapshotRecord,
} from './types.ts';

export async function createNamedSnapshot(
  actor: ServiceActorContext,
  username: string,
  input: { name: string; description?: string | null; revisionId?: string | null }
): Promise<ServiceResult<SnapshotRecord>> {
  const auth = await assertServiceOwnership(actor, username);
  if (!auth.ok) return auth;
  const clean = auth.username;
  const name = String(input.name || '').trim().slice(0, 128);
  if (!name) {
    return { ok: false, status: 400, error: 'validation_error', message: 'Snapshot name is required.' };
  }

  const snapshot = await capturePageSnapshot(clean);
  const record: SnapshotRecord = {
    id: generateOpaqueId('snap'),
    userId: actor.userId,
    username: clean,
    name,
    description: input.description ? String(input.description).trim().slice(0, 500) : null,
    snapshot,
    revisionId: input.revisionId || null,
    source: actor.source,
    createdAt: new Date().toISOString(),
  };

  await storeInsertSnapshot(record);
  await recordAuditEvent({
    actor,
    username: clean,
    action: 'snapshot.create',
    targetType: 'snapshot',
    targetId: record.id,
    status: 'success',
    revisionId: record.revisionId,
    metadata: { name: record.name },
  });

  return { ok: true, data: record };
}

export async function listNamedSnapshots(
  actor: ServiceActorContext,
  username: string,
  opts?: { limit?: number; offset?: number; includeSnapshot?: boolean }
): Promise<ServiceResult<PaginatedResult<SnapshotRecord>>> {
  const auth = await assertServiceOwnership(actor, username);
  if (!auth.ok) return auth;
  const page = await storeListSnapshots(auth.username, opts);
  return { ok: true, data: page };
}

export async function restoreNamedSnapshot(
  actor: ServiceActorContext,
  username: string,
  snapshotId: string,
  onCacheInvalidate?: (username: string) => void
): Promise<ServiceResult<{ snapshot: PageSnapshot; revision: RevisionRecord }>> {
  const auth = await assertServiceOwnership(actor, username);
  if (!auth.ok) return auth;
  const saved = await storeGetSnapshotById(auth.username, snapshotId);
  if (!saved || !saved.snapshot) {
    return { ok: false, status: 404, error: 'not_found', message: 'Snapshot not found.' };
  }

  return restorePageFromSnapshot({
    actor,
    username: auth.username,
    targetSnapshot: saved.snapshot,
    summary: `Restored page from snapshot "${saved.name}"`,
    action: 'snapshot.restore',
    targetType: 'snapshot',
    targetId: saved.id,
    onCacheInvalidate,
  });
}

export async function deleteNamedSnapshot(
  actor: ServiceActorContext,
  username: string,
  snapshotId: string
): Promise<ServiceResult<{ deletedId: string }>> {
  const auth = await assertServiceOwnership(actor, username);
  if (!auth.ok) return auth;
  const deleted = await storeDeleteSnapshot(auth.username, snapshotId);
  if (!deleted) {
    return { ok: false, status: 404, error: 'not_found', message: 'Snapshot not found.' };
  }
  await recordAuditEvent({
    actor,
    username: auth.username,
    action: 'snapshot.delete',
    targetType: 'snapshot',
    targetId: snapshotId,
    status: 'success',
  });
  return { ok: true, data: { deletedId: snapshotId } };
}
