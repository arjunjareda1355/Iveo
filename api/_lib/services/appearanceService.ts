import { dbGetProfile, dbWriteAppearanceState } from '../azureSql.ts';
import { firebaseSaveProfile } from '../firebaseServer.ts';
import {
  assertServiceOwnership,
  capturePageSnapshot,
  recordRevisionAndAudit,
} from './revisionsService.ts';
import type { ServiceActorContext, ServiceResult } from './types.ts';

export async function getAppearanceForActor(
  actor: ServiceActorContext,
  username: string
): Promise<ServiceResult<Record<string, any>>> {
  const auth = await assertServiceOwnership(actor, username);
  if (!auth.ok) return auth;
  const profile = await dbGetProfile(auth.username);
  if (!profile) {
    return { ok: false, status: 404, error: 'not_found', message: 'Profile not found.' };
  }
  return {
    ok: true,
    data: {
      vibeId: profile.vibeId || 'clean',
      buttonShape: profile.buttonShape || 'rounded',
      background: profile.background || null,
      fontSettings: profile.fontSettings || null,
      buttonColors: profile.buttonColors || null,
      layoutSettings: profile.layoutSettings || null,
      appearance: profile.appearance || null,
      updatedAt: profile.updatedAt || null,
    },
  };
}

export async function updateAppearanceForActor(
  actor: ServiceActorContext,
  username: string,
  patch: Record<string, any>,
  opts?: { onCacheInvalidate?: (username: string) => void }
): Promise<ServiceResult<Record<string, any>>> {
  const auth = await assertServiceOwnership(actor, username);
  if (!auth.ok) return auth;
  const clean = auth.username;
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    return { ok: false, status: 400, error: 'validation_error', message: 'Appearance patch must be an object.' };
  }

  const existing = await dbGetProfile(clean);
  if (!existing) {
    return { ok: false, status: 404, error: 'not_found', message: 'Profile not found.' };
  }

  const before = await capturePageSnapshot(clean);
  const nowIso = new Date().toISOString();

  const writeRes = await dbWriteAppearanceState(clean, (state) => {
    const baseProfile = state.profile || existing;
    const prevApp =
      baseProfile.appearance && typeof baseProfile.appearance === 'object'
        ? baseProfile.appearance
        : { schemaVersion: 2 };
    const nextApp = {
      ...prevApp,
      ...patch,
      updatedAt: nowIso,
    };
    const nextProfile = {
      ...baseProfile,
      ...(typeof patch.vibeId === 'string' ? { vibeId: patch.vibeId } : {}),
      ...(typeof patch.buttonShape === 'string' ? { buttonShape: patch.buttonShape } : {}),
      ...(patch.background !== undefined ? { background: patch.background } : {}),
      appearance: nextApp,
      updatedAt: nowIso,
    };
    return {
      nextProfile,
      nextHistory: state.history,
      nextThemes: state.themes,
      result: nextProfile,
    };
  });

  if (!writeRes) {
    return { ok: false, status: 500, error: 'storage_error', message: 'Failed to persist appearance update.' };
  }

  await firebaseSaveProfile(clean, writeRes, existing.userId || actor.userId).catch(() => {});
  opts?.onCacheInvalidate?.(clean);

  const after = await capturePageSnapshot(clean);
  const changedKeys = Object.keys(patch).filter((k) => patch[k] !== undefined);
  const { revision } = await recordRevisionAndAudit({
    actor,
    username: clean,
    before,
    after,
    summary: changedKeys.length > 0 ? `Updated appearance (${changedKeys.join(', ')})` : 'Updated appearance',
    action: 'appearance.update',
    targetType: 'appearance',
    targetId: clean,
    metadata: { changedKeys },
  });

  return { ok: true, data: writeRes.appearance || {}, revisionId: revision.id };
}
