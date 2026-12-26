import { dbGetProfile, dbSaveProfile } from '../azureSql.ts';
import { firebaseSaveProfile } from '../firebaseServer.ts';
import {
  assertServiceOwnership,
  capturePageSnapshot,
  recordRevisionAndAudit,
  sanitizeSnapshotProfile,
} from './revisionsService.ts';
import type { ServiceActorContext, ServiceResult } from './types.ts';

export interface ProfilePatchInput {
  displayName?: string;
  bio?: string;
  avatarUrl?: string | null;
  avatarType?: 'default' | 'uploaded';
  avatarId?: string | null;
  socials?: Record<string, string>;
  socialsPosition?: 'top' | 'bottom' | 'both';
  hideFooter?: boolean;
  hideFromSearch?: boolean;
  googleAnalyticsId?: string | null;
  metaPixelId?: string | null;
  whatsappNumber?: string | null;
  customSeoTitle?: string | null;
  customSeoDescription?: string | null;
  status?: 'active' | 'private' | 'unpublished';
}

const ALLOWED_CLIENT_STATUSES = new Set(['active', 'private', 'unpublished']);

export function validateWhatsAppWithCountryCode(raw: string | null | undefined): string | null | undefined {
  if (raw === undefined) return undefined;
  if (raw === null) return null;
  const trimmed = String(raw).trim();
  if (!trimmed) return null;
  // Normalize whitespace/hyphens/parens while keeping leading +
  const normalized = trimmed.replace(/[\s\-().]/g, '');
  if (!/^\+[1-9]\d{6,14}$/.test(normalized)) {
    return undefined;
  }
  return normalized;
}

export async function getProfileForActor(
  actor: ServiceActorContext,
  username: string
): Promise<ServiceResult<Record<string, any>>> {
  const auth = await assertServiceOwnership(actor, username);
  if (!auth.ok) return auth;
  const profile = await dbGetProfile(auth.username);
  if (!profile) {
    return { ok: false, status: 404, error: 'not_found', message: 'Profile not found.' };
  }
  return { ok: true, data: sanitizeSnapshotProfile(profile) || profile };
}

export async function updateProfileForActor(
  actor: ServiceActorContext,
  username: string,
  patch: ProfilePatchInput,
  opts?: { onCacheInvalidate?: (username: string) => void }
): Promise<ServiceResult<Record<string, any>>> {
  const auth = await assertServiceOwnership(actor, username);
  if (!auth.ok) return auth;
  const clean = auth.username;
  const existing = await dbGetProfile(clean);
  if (!existing) {
    return { ok: false, status: 404, error: 'not_found', message: 'Profile not found.' };
  }

  if (patch.displayName !== undefined && String(patch.displayName).length > 120) {
    return { ok: false, status: 400, error: 'validation_error', message: 'Display name must be 120 characters or fewer.' };
  }
  if (patch.bio !== undefined && String(patch.bio).length > 500) {
    return { ok: false, status: 400, error: 'validation_error', message: 'Bio must be 500 characters or fewer.' };
  }
  if (patch.customSeoTitle !== undefined && patch.customSeoTitle !== null && String(patch.customSeoTitle).length > 120) {
    return { ok: false, status: 400, error: 'validation_error', message: 'SEO title must be 120 characters or fewer.' };
  }
  if (patch.customSeoDescription !== undefined && patch.customSeoDescription !== null && String(patch.customSeoDescription).length > 320) {
    return { ok: false, status: 400, error: 'validation_error', message: 'SEO description must be 320 characters or fewer.' };
  }
  if (patch.whatsappNumber !== undefined && patch.whatsappNumber !== null && String(patch.whatsappNumber).trim() !== '') {
    const validatedWa = validateWhatsAppWithCountryCode(patch.whatsappNumber);
    if (!validatedWa) {
      return {
        ok: false,
        status: 400,
        error: 'validation_error',
        message: 'WhatsApp number must be in E.164 format with country code (e.g. +14155550123).',
      };
    }
    patch = { ...patch, whatsappNumber: validatedWa };
  }
  if (patch.status !== undefined && !ALLOWED_CLIENT_STATUSES.has(patch.status)) {
    return {
      ok: false,
      status: 400,
      error: 'validation_error',
      message: 'Status must be active, private, or unpublished.',
    };
  }

  const before = await capturePageSnapshot(clean);
  const nowIso = new Date().toISOString();

  const saveRes = await dbSaveProfile(
    {
      userId: existing.userId || actor.userId,
      username: clean,
      displayName: patch.displayName,
      bio: patch.bio,
      avatarUrl: patch.avatarUrl,
      avatarType: patch.avatarType,
      avatarId: patch.avatarId,
      socials: patch.socials,
      socialsPosition: patch.socialsPosition,
      hideFooter: patch.hideFooter,
      hideFromSearch: patch.hideFromSearch,
      googleAnalyticsId: patch.googleAnalyticsId,
      metaPixelId: patch.metaPixelId,
      whatsappNumber: patch.whatsappNumber,
      customSeoTitle: patch.customSeoTitle,
      customSeoDescription: patch.customSeoDescription,
      status: patch.status,
      updatedAt: nowIso,
    },
    { allowPrivilegedFields: false }
  );

  if (!saveRes.ok || !saveRes.profile) {
    return {
      ok: false,
      status: saveRes.error === 'unauthorized' ? 403 : 400,
      error: saveRes.error === 'unauthorized' ? 'forbidden' : 'validation_error',
      message: saveRes.error || 'Failed to save profile.',
    };
  }

  await firebaseSaveProfile(clean, saveRes.profile, existing.userId || actor.userId).catch(() => {});
  opts?.onCacheInvalidate?.(clean);

  const after = await capturePageSnapshot(clean);
  const changedKeys = Object.keys(patch).filter((k) => (patch as Record<string, unknown>)[k] !== undefined);
  const { revision } = await recordRevisionAndAudit({
    actor,
    username: clean,
    before,
    after,
    summary: changedKeys.length > 0 ? `Updated profile (${changedKeys.join(', ')})` : 'Updated profile',
    action: 'profile.update',
    targetType: 'profile',
    targetId: clean,
    metadata: { changedKeys },
  });

  return {
    ok: true,
    data: sanitizeSnapshotProfile(saveRes.profile) || saveRes.profile,
    revisionId: revision.id,
  };
}
