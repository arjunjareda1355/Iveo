import crypto from 'node:crypto';
import {
  generateOpaqueId,
  storeDeleteWebhook,
  storeGetNotificationPrefs,
  storeGetWebhookById,
  storeInsertWebhookDelivery,
  storeListWebhookDeliveries,
  storeListWebhooksByUser,
  storeUpsertNotificationPrefs,
  storeUpsertWebhook,
} from './platformStore.ts';
import { assertServiceOwnership, recordAuditEvent } from './revisionsService.ts';
import type {
  NotificationPrefsRecord,
  ServiceActorContext,
  ServiceResult,
  WebhookDeliveryRecord,
  WebhookRecord,
} from './types.ts';
import { ALL_WEBHOOK_EVENTS } from './types.ts';

const VALID_EVENTS_SET = new Set<string>(ALL_WEBHOOK_EVENTS);
const MAX_CONSECUTIVE_FAILURES = 10;

// Ephemeral fallback key only for local dev/tests when no env encryption key is configured
const EPHEMERAL_FALLBACK_KEY = crypto.randomBytes(32);

function getEncryptionKey(): Buffer {
  const raw = process.env.IVEO_WEBHOOK_SECRET_KEY?.trim() || process.env.CLERK_SECRET_KEY?.trim();
  if (raw) {
    return crypto.createHash('sha256').update(raw, 'utf8').digest();
  }
  return EPHEMERAL_FALLBACK_KEY;
}

export function encryptWebhookSecret(plaintext: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', getEncryptionKey(), iv);
  const enc = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('base64url')}:${tag.toString('base64url')}:${enc.toString('base64url')}`;
}

export function decryptWebhookSecret(ciphertext: string): string | null {
  try {
    const parts = String(ciphertext || '').split(':');
    if (parts.length !== 4 || parts[0] !== 'v1') return null;
    const iv = Buffer.from(parts[1], 'base64url');
    const tag = Buffer.from(parts[2], 'base64url');
    const enc = Buffer.from(parts[3], 'base64url');
    const decipher = crypto.createDecipheriv('aes-256-gcm', getEncryptionKey(), iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}

export function signWebhookPayload(rawBody: string, timestamp: string, secret: string): string {
  const mac = crypto.createHmac('sha256', secret).update(`${timestamp}.${rawBody}`, 'utf8').digest('hex');
  return `sha256=${mac}`;
}

export function verifyWebhookSignature(
  rawBody: string,
  timestamp: string,
  secret: string,
  signatureHeader: string
): boolean {
  const expected = signWebhookPayload(rawBody, timestamp, secret);
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(String(signatureHeader || ''), 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function validateWebhookUrl(rawUrl: string): { ok: true; url: string } | { ok: false; message: string } {
  const trimmed = String(rawUrl || '').trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, message: 'Invalid webhook URL.' };
  }

  const host = parsed.hostname.toLowerCase();
  const isLocal = host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
  const allowLocal = process.env.IVEO_ALLOW_LOCAL_WEBHOOKS === '1';

  if (parsed.protocol !== 'https:' && !(allowLocal && isLocal && parsed.protocol === 'http:')) {
    return { ok: false, message: 'Webhook URL must use HTTPS.' };
  }

  // Block SSRF targets (loopback, metadata, link-local, private RFC1918 / ULA)
  if (!allowLocal || !isLocal) {
    if (
      isLocal ||
      host === '0.0.0.0' ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      host.endsWith('.localhost') ||
      /^10\./.test(host) ||
      /^127\./.test(host) ||
      /^169\.254\./.test(host) ||
      /^192\.168\./.test(host) ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
      /^fc00:|^fe80:|^\[fc00:|^\[fe80:/i.test(host)
    ) {
      return { ok: false, message: 'Webhook URL cannot target localhost or private network addresses.' };
    }
  }

  return { ok: true, url: parsed.toString() };
}

function toPublicWebhook(record: WebhookRecord): Omit<WebhookRecord, 'secretCiphertext'> {
  const { secretCiphertext: _omit, ...rest } = record;
  return rest;
}

export async function createWebhook(
  actor: ServiceActorContext,
  username: string,
  input: { url: string; events: string[] }
): Promise<ServiceResult<{ webhook: Omit<WebhookRecord, 'secretCiphertext'>; signingSecret: string }>> {
  const auth = await assertServiceOwnership(actor, username);
  if (!auth.ok) return auth;

  const urlCheck = validateWebhookUrl(input.url);
  if (!urlCheck.ok) {
    return { ok: false, status: 400, error: 'validation_error', message: urlCheck.message };
  }
  const cleanEvents = Array.isArray(input.events)
    ? Array.from(new Set(input.events.map((e) => String(e).trim()).filter((e) => VALID_EVENTS_SET.has(e))))
    : [];
  if (cleanEvents.length === 0) {
    return { ok: false, status: 400, error: 'validation_error', message: 'Select at least one webhook event.' };
  }

  const rawSecret = `whsec_${crypto.randomBytes(24).toString('base64url')}`;
  const nowIso = new Date().toISOString();
  const record: WebhookRecord = {
    id: generateOpaqueId('wh'),
    userId: actor.userId,
    username: auth.username,
    url: urlCheck.url,
    events: cleanEvents,
    secretCiphertext: encryptWebhookSecret(rawSecret),
    status: 'active',
    failureCount: 0,
    lastDeliveryAt: null,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  await storeUpsertWebhook(record);

  await recordAuditEvent({
    actor,
    username: auth.username,
    action: 'webhook.create',
    targetType: 'webhook',
    targetId: record.id,
    status: 'success',
    metadata: { url: record.url, events: cleanEvents },
  });

  return {
    ok: true,
    data: {
      webhook: toPublicWebhook(record),
      signingSecret: rawSecret,
    },
  };
}

export async function listWebhooksForActor(
  actor: ServiceActorContext
): Promise<ServiceResult<Array<Omit<WebhookRecord, 'secretCiphertext'>>>> {
  if (!actor?.userId) {
    return { ok: false, status: 401, error: 'unauthorized', message: 'Authentication required.' };
  }
  const list = await storeListWebhooksByUser(actor.userId);
  return { ok: true, data: list.map(toPublicWebhook) };
}

export async function updateWebhookForActor(
  actor: ServiceActorContext,
  username: string,
  webhookId: string,
  patch: { url?: string; events?: string[]; status?: 'active' | 'paused' }
): Promise<ServiceResult<Omit<WebhookRecord, 'secretCiphertext'>>> {
  const auth = await assertServiceOwnership(actor, username);
  if (!auth.ok) return auth;
  const existing = await storeGetWebhookById(actor.userId, webhookId);
  if (!existing) {
    return { ok: false, status: 404, error: 'not_found', message: 'Webhook not found.' };
  }

  let nextUrl = existing.url;
  if (patch.url !== undefined) {
    const check = validateWebhookUrl(patch.url);
    if (!check.ok) return { ok: false, status: 400, error: 'validation_error', message: check.message };
    nextUrl = check.url;
  }

  let nextEvents = existing.events;
  if (patch.events !== undefined) {
    nextEvents = Array.from(
      new Set(patch.events.map((e) => String(e).trim()).filter((e) => VALID_EVENTS_SET.has(e)))
    );
    if (nextEvents.length === 0) {
      return { ok: false, status: 400, error: 'validation_error', message: 'Select at least one webhook event.' };
    }
  }

  const nextStatus = patch.status === 'active' || patch.status === 'paused' ? patch.status : existing.status;
  const updated = await storeUpsertWebhook({
    ...existing,
    url: nextUrl,
    events: nextEvents,
    status: nextStatus,
    failureCount: nextStatus === 'active' ? 0 : existing.failureCount,
    updatedAt: new Date().toISOString(),
  });

  await recordAuditEvent({
    actor,
    username: auth.username,
    action: 'webhook.update',
    targetType: 'webhook',
    targetId: webhookId,
    status: 'success',
    metadata: { status: nextStatus, events: nextEvents },
  });

  return { ok: true, data: toPublicWebhook(updated) };
}

export async function deleteWebhookForActor(
  actor: ServiceActorContext,
  username: string,
  webhookId: string
): Promise<ServiceResult<{ deletedId: string }>> {
  const auth = await assertServiceOwnership(actor, username);
  if (!auth.ok) return auth;
  const deleted = await storeDeleteWebhook(actor.userId, webhookId);
  if (!deleted) {
    return { ok: false, status: 404, error: 'not_found', message: 'Webhook not found.' };
  }
  await recordAuditEvent({
    actor,
    username: auth.username,
    action: 'webhook.delete',
    targetType: 'webhook',
    targetId: webhookId,
    status: 'success',
  });
  return { ok: true, data: { deletedId: webhookId } };
}

export async function listWebhookDeliveriesForActor(
  actor: ServiceActorContext,
  webhookId: string,
  limit = 25
): Promise<ServiceResult<WebhookDeliveryRecord[]>> {
  if (!actor?.userId) {
    return { ok: false, status: 401, error: 'unauthorized', message: 'Authentication required.' };
  }
  const existing = await storeGetWebhookById(actor.userId, webhookId);
  if (!existing) {
    return { ok: false, status: 404, error: 'not_found', message: 'Webhook not found.' };
  }
  const deliveries = await storeListWebhookDeliveries(actor.userId, webhookId, limit);
  return { ok: true, data: deliveries };
}

async function deliverSingleWebhook(
  webhook: WebhookRecord,
  eventType: string,
  payload: Record<string, unknown>
): Promise<WebhookDeliveryRecord> {
  const eventId = generateOpaqueId('evt');
  const timestamp = String(Math.floor(Date.now() / 1000));
  const bodyObj = {
    id: eventId,
    type: eventType,
    username: webhook.username,
    createdAt: new Date().toISOString(),
    data: payload,
  };
  const rawBody = JSON.stringify(bodyObj);
  const secret = decryptWebhookSecret(webhook.secretCiphertext);
  const signature = secret ? signWebhookPayload(rawBody, timestamp, secret) : '';

  let responseStatus: number | null = null;
  let responseBody: string | null = null;
  let status: WebhookDeliveryRecord['status'] = 'failed';
  const nowIso = new Date().toISOString();

  // Re-validate SSRF guard immediately prior to outbound request
  const urlCheck = validateWebhookUrl(webhook.url);
  if (!urlCheck.ok) {
    responseBody = urlCheck.message;
  } else {
    try {
      const res = await fetch(urlCheck.url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': 'Iveo-Webhooks/1.0',
          'X-Iveo-Event': eventType,
          'X-Iveo-Event-Id': eventId,
          'X-Iveo-Timestamp': timestamp,
          'X-Iveo-Signature': signature,
        },
        body: rawBody,
        redirect: 'manual',
        signal: AbortSignal.timeout(5000),
      });
      responseStatus = res.status;
      responseBody = (await res.text().catch(() => '')).slice(0, 1000);
      status = res.ok ? 'delivered' : 'failed';
    } catch (err: any) {
      responseBody = String(err?.message || 'Delivery failed').slice(0, 500);
      status = 'failed';
    }
  }

  const delivery: WebhookDeliveryRecord = {
    id: generateOpaqueId('whd'),
    webhookId: webhook.id,
    userId: webhook.userId,
    eventType,
    eventId,
    requestBody: bodyObj,
    responseStatus,
    responseBody,
    attempt: 1,
    status,
    nextRetryAt: status === 'failed' ? new Date(Date.now() + 5 * 60_000).toISOString() : null,
    deliveredAt: status === 'delivered' ? nowIso : null,
    createdAt: nowIso,
  };
  await storeInsertWebhookDelivery(delivery);

  const nextFailures = status === 'delivered' ? 0 : webhook.failureCount + 1;
  const nextStatus = nextFailures >= MAX_CONSECUTIVE_FAILURES ? 'disabled' : webhook.status;
  await storeUpsertWebhook({
    ...webhook,
    failureCount: nextFailures,
    status: nextStatus,
    lastDeliveryAt: nowIso,
    updatedAt: nowIso,
  });

  return delivery;
}

export async function sendTestWebhook(
  actor: ServiceActorContext,
  webhookId: string
): Promise<ServiceResult<WebhookDeliveryRecord>> {
  if (!actor?.userId) {
    return { ok: false, status: 401, error: 'unauthorized', message: 'Authentication required.' };
  }
  const webhook = await storeGetWebhookById(actor.userId, webhookId);
  if (!webhook) {
    return { ok: false, status: 404, error: 'not_found', message: 'Webhook not found.' };
  }
  const delivery = await deliverSingleWebhook(webhook, 'webhook.test', {
    message: 'Test delivery from Iveo Developer API',
  });
  return { ok: true, data: delivery };
}

export async function dispatchWebhookEvent(
  userId: string,
  _username: string,
  eventType: string,
  payload: Record<string, unknown>
): Promise<void> {
  const hooks = await storeListWebhooksByUser(userId).catch(() => []);
  const matching = hooks.filter((h) => h.status === 'active' && h.events.includes(eventType));
  await Promise.allSettled(matching.map((hook) => deliverSingleWebhook(hook, eventType, payload)));
}

// =====================================================================
// Notification Preferences (Email digests & alert settings)
// =====================================================================

export async function getNotificationPrefsForActor(
  actor: ServiceActorContext,
  username: string
): Promise<ServiceResult<NotificationPrefsRecord>> {
  const auth = await assertServiceOwnership(actor, username);
  if (!auth.ok) return auth;
  const existing = await storeGetNotificationPrefs(actor.userId);
  if (existing) return { ok: true, data: existing };
  return {
    ok: true,
    data: {
      userId: actor.userId,
      username: auth.username,
      email: actor.email || null,
      digestFrequency: 'off',
      notifyPendingApprovals: true,
      notifyApiErrors: true,
      notifyWebhookFailures: true,
      lastDigestSentAt: null,
      updatedAt: new Date().toISOString(),
    },
  };
}

export async function updateNotificationPrefsForActor(
  actor: ServiceActorContext,
  username: string,
  patch: Partial<Pick<NotificationPrefsRecord, 'email' | 'digestFrequency' | 'notifyPendingApprovals' | 'notifyApiErrors' | 'notifyWebhookFailures'>>
): Promise<ServiceResult<NotificationPrefsRecord>> {
  const auth = await assertServiceOwnership(actor, username);
  if (!auth.ok) return auth;
  const existing = await storeGetNotificationPrefs(actor.userId);
  const digest =
    patch.digestFrequency === 'off' || patch.digestFrequency === 'daily' || patch.digestFrequency === 'weekly'
      ? patch.digestFrequency
      : existing?.digestFrequency || 'off';
  const emailVal =
    patch.email !== undefined
      ? patch.email
        ? String(patch.email).trim().slice(0, 320)
        : null
      : existing?.email ?? actor.email ?? null;

  const updated = await storeUpsertNotificationPrefs({
    userId: actor.userId,
    username: auth.username,
    email: emailVal,
    digestFrequency: digest,
    notifyPendingApprovals: patch.notifyPendingApprovals ?? existing?.notifyPendingApprovals ?? true,
    notifyApiErrors: patch.notifyApiErrors ?? existing?.notifyApiErrors ?? true,
    notifyWebhookFailures: patch.notifyWebhookFailures ?? existing?.notifyWebhookFailures ?? true,
    lastDigestSentAt: existing?.lastDigestSentAt || null,
    updatedAt: new Date().toISOString(),
  });

  await recordAuditEvent({
    actor,
    username: auth.username,
    action: 'notification_prefs.update',
    targetType: 'notification_prefs',
    targetId: actor.userId,
    status: 'success',
    metadata: { digestFrequency: updated.digestFrequency },
  });

  return { ok: true, data: updated };
}
