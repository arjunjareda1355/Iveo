import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sql from 'mssql';
import { getAzureSqlPool } from '../azureSql.ts';
import type {
  ApiTokenRecord,
  AuditLogEntry,
  AuditStatus,
  AuditTargetType,
  ChangeSource,
  McpClientRecord,
  NotificationPrefsRecord,
  OAuthTokenRecord,
  PaginatedResult,
  PendingActionRecord,
  RevisionDiffSummary,
  RevisionRecord,
  SnapshotRecord,
  WebhookDeliveryRecord,
  WebhookRecord,
} from './types.ts';
import { DEFAULT_MCP_PERMISSIONS } from './types.ts';

let platformSchemaEnsured = false;

export const MAX_REVISIONS_PER_USER = 100;
export const MAX_AUDIT_ENTRIES_PER_USER = 500;
export const MAX_SNAPSHOTS_PER_USER = 50;

// In-memory mirrors keep serverless read-only environments functional and enforce
// immediate single-use / revocation within warm instances even if Azure SQL is unset.
const memoryStore = new Map<string, string>();
const memoryTokenPatches = new Map<string, { consumedAt?: string | null; revokedAt?: string | null }>();
const memoryRevokedClients = new Set<string>();
let fallbackTmpDirActive = false;

export function getMemoryTokenPatch(tokenHash: string): { consumedAt?: string | null; revokedAt?: string | null } | null {
  return memoryTokenPatches.get(tokenHash) || null;
}

export function setMemoryTokenPatch(
  tokenHash: string,
  patch: { consumedAt?: string | null; revokedAt?: string | null }
): void {
  const prev = memoryTokenPatches.get(tokenHash) || {};
  memoryTokenPatches.set(tokenHash, {
    ...prev,
    ...(patch.consumedAt !== undefined ? { consumedAt: patch.consumedAt } : {}),
    ...(patch.revokedAt !== undefined ? { revokedAt: patch.revokedAt } : {}),
  });
  if (memoryTokenPatches.size > 5000) {
    const oldestKey = memoryTokenPatches.keys().next().value;
    if (oldestKey) memoryTokenPatches.delete(oldestKey);
  }
}

export function isMemoryClientRevoked(userId: string, clientId: string): boolean {
  return memoryRevokedClients.has(`${userId}::${clientId}`);
}

function markMemoryClientStatus(userId: string, clientId: string, status: 'active' | 'revoked'): void {
  const key = `${userId}::${clientId}`;
  if (status === 'revoked') {
    memoryRevokedClients.add(key);
  } else {
    memoryRevokedClients.delete(key);
  }
}

function getDataDir(): string {
  const custom = process.env.IVEO_DATA_DIR?.trim() || process.env.LOCAL_DATA_DIR?.trim();
  return custom ? path.resolve(custom) : path.resolve(process.cwd(), 'data');
}

function getPlatformDir(): string {
  if (fallbackTmpDirActive) {
    const tmpDir = path.join(os.tmpdir(), 'iveo-platform');
    if (!fs.existsSync(tmpDir)) {
      fs.mkdirSync(tmpDir, { recursive: true });
    }
    return tmpDir;
  }
  const dir = path.join(getDataDir(), 'platform');
  try {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    return dir;
  } catch {
    fallbackTmpDirActive = true;
    const tmpDir = path.join(os.tmpdir(), 'iveo-platform');
    if (!fs.existsSync(tmpDir)) {
      fs.mkdirSync(tmpDir, { recursive: true });
    }
    return tmpDir;
  }
}

function readStoreFile<T>(fileName: string, fallback: T): T {
  const cached = memoryStore.get(fileName);
  if (cached !== undefined) {
    try {
      return JSON.parse(cached) as T;
    } catch {
      return fallback;
    }
  }
  try {
    const file = path.join(getPlatformDir(), fileName);
    if (!fs.existsSync(file)) return fallback;
    const raw = fs.readFileSync(file, 'utf8');
    memoryStore.set(fileName, raw);
    const parsed = JSON.parse(raw);
    return parsed as T;
  } catch {
    return fallback;
  }
}

function writeStoreFileAtomic<T>(fileName: string, data: T): void {
  const serialized = JSON.stringify(data, null, 2);
  memoryStore.set(fileName, serialized);

  const attemptWrite = (dir: string) => {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const target = path.join(dir, fileName);
    const tmp = `${target}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    fs.writeFileSync(tmp, serialized, { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, target);
  };

  try {
    attemptWrite(getPlatformDir());
  } catch (err: any) {
    const code = String(err?.code || '');
    if (code === 'EROFS' || code === 'EACCES' || code === 'EPERM' || code === 'ENOENT') {
      fallbackTmpDirActive = true;
      try {
        attemptWrite(path.join(os.tmpdir(), 'iveo-platform'));
      } catch {
        // Keep in-memory copy so serverless read-only environments never return 500
      }
      return;
    }
    try {
      attemptWrite(path.join(os.tmpdir(), 'iveo-platform'));
    } catch {
      // Keep in-memory copy
    }
  }
}

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw || typeof raw !== 'string') return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function safeUsername(username: string): string {
  return String(username || '').replace(/^@+/, '').toLowerCase().trim();
}

function clampPagination(opts?: { limit?: number; offset?: number }): { limit: number; offset: number } {
  const rawLimit = Number(opts?.limit);
  const rawOffset = Number(opts?.offset);
  const limit = Number.isFinite(rawLimit) ? Math.min(100, Math.max(1, Math.trunc(rawLimit))) : 25;
  const offset = Number.isFinite(rawOffset) ? Math.max(0, Math.trunc(rawOffset)) : 0;
  return { limit, offset };
}

export function hashSecretToken(rawToken: string): string {
  return crypto.createHash('sha256').update(String(rawToken || ''), 'utf8').digest('hex');
}

export function generateOpaqueId(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(12).toString('hex')}`;
}

const SENSITIVE_KEY_PATTERN = /(token|secret|password|authorization|cookie|api[-_]?key|private[-_]?key|hash|credential)/i;

/**
 * Recursively redacts sensitive keys so secrets/tokens/passwords never reach audit logs.
 */
export function sanitizeAuditMetadata(input: unknown, depth = 0): Record<string, unknown> {
  if (depth > 4 || !input || typeof input !== 'object' || Array.isArray(input)) {
    return {};
  }
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    if (SENSITIVE_KEY_PATTERN.test(key)) {
      out[key] = '[redacted]';
      continue;
    }
    if (value === null || value === undefined) {
      out[key] = null;
    } else if (typeof value === 'string') {
      out[key] = value.slice(0, 500);
    } else if (typeof value === 'number' || typeof value === 'boolean') {
      out[key] = value;
    } else if (Array.isArray(value)) {
      out[key] = value.slice(0, 50).map((item) => {
        if (typeof item === 'string') return item.slice(0, 200);
        if (typeof item === 'number' || typeof item === 'boolean' || item === null) return item;
        if (typeof item === 'object') return sanitizeAuditMetadata(item, depth + 1);
        return String(item).slice(0, 200);
      });
    } else if (typeof value === 'object') {
      out[key] = sanitizeAuditMetadata(value, depth + 1);
    }
  }
  return out;
}

/**
 * Idempotent Azure SQL migration for Phase 2–7 platform tables.
 * Called from azureSql.ts ensureSchema() and safely no-ops when already ensured.
 */
export async function ensurePlatformSchema(pool: sql.ConnectionPool): Promise<void> {
  if (platformSchemaEnsured) return;
  const migrationSql = `
    -- Revisions (immutable page snapshots for undo & history)
    IF NOT EXISTS (SELECT * FROM sysobjects WHERE name='iveo_revisions' AND xtype='U')
    BEGIN
      CREATE TABLE iveo_revisions (
        id NVARCHAR(128) NOT NULL PRIMARY KEY,
        user_id NVARCHAR(128) NOT NULL,
        username NVARCHAR(64) NOT NULL,
        version_number INT NOT NULL,
        source NVARCHAR(32) NOT NULL,
        actor_id NVARCHAR(128) NOT NULL,
        actor_label NVARCHAR(128) NOT NULL,
        summary NVARCHAR(500) NOT NULL,
        snapshot_json NVARCHAR(MAX) NOT NULL,
        diff_json NVARCHAR(MAX) NOT NULL,
        restored_from_id NVARCHAR(128) NULL,
        created_at DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME()
      );
      CREATE INDEX IX_iveo_revisions_username_created ON iveo_revisions(username, created_at DESC);
      CREATE INDEX IX_iveo_revisions_user_id ON iveo_revisions(user_id);
    END

    -- Audit Log (append-only activity trail across dashboard, MCP, and API)
    IF NOT EXISTS (SELECT * FROM sysobjects WHERE name='iveo_audit_log' AND xtype='U')
    BEGIN
      CREATE TABLE iveo_audit_log (
        id NVARCHAR(128) NOT NULL PRIMARY KEY,
        user_id NVARCHAR(128) NOT NULL,
        username NVARCHAR(64) NOT NULL,
        source NVARCHAR(32) NOT NULL,
        actor_id NVARCHAR(128) NOT NULL,
        actor_label NVARCHAR(128) NOT NULL,
        action NVARCHAR(128) NOT NULL,
        target_type NVARCHAR(64) NOT NULL,
        target_id NVARCHAR(128) NULL,
        status NVARCHAR(32) NOT NULL,
        revision_id NVARCHAR(128) NULL,
        metadata_json NVARCHAR(MAX) NOT NULL,
        created_at DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME()
      );
      CREATE INDEX IX_iveo_audit_log_username_created ON iveo_audit_log(username, created_at DESC);
      CREATE INDEX IX_iveo_audit_log_user_id ON iveo_audit_log(user_id);
    END

    -- MCP Clients (OAuth 2.1 AI assistants & per-user permissions)
    IF NOT EXISTS (SELECT * FROM sysobjects WHERE name='iveo_mcp_clients' AND xtype='U')
    BEGIN
      CREATE TABLE iveo_mcp_clients (
        id NVARCHAR(128) NOT NULL PRIMARY KEY,
        user_id NVARCHAR(128) NOT NULL,
        username NVARCHAR(64) NOT NULL,
        client_id NVARCHAR(512) NOT NULL,
        client_name NVARCHAR(128) NOT NULL,
        redirect_uris_json NVARCHAR(MAX) NOT NULL,
        status NVARCHAR(32) NOT NULL DEFAULT 'active',
        permissions_json NVARCHAR(MAX) NOT NULL,
        last_used_at DATETIME2 NULL,
        created_at DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME(),
        revoked_at DATETIME2 NULL
      );
      CREATE INDEX IX_iveo_mcp_clients_user_id ON iveo_mcp_clients(user_id);
      CREATE INDEX IX_iveo_mcp_clients_client_id ON iveo_mcp_clients(client_id);
    END

    -- OAuth Dynamic Client Registrations (site-owned OAuth 2.1)
    IF NOT EXISTS (SELECT * FROM sysobjects WHERE name='iveo_oauth_registered_apps' AND xtype='U')
    BEGIN
      CREATE TABLE iveo_oauth_registered_apps (
        client_id_hash NVARCHAR(64) NOT NULL PRIMARY KEY,
        client_id NVARCHAR(MAX) NOT NULL,
        client_name NVARCHAR(128) NOT NULL,
        redirect_uris_json NVARCHAR(MAX) NOT NULL,
        created_at DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME()
      );
    END

    -- OAuth Tokens (SHA-256 hashes only; never raw tokens)
    IF NOT EXISTS (SELECT * FROM sysobjects WHERE name='iveo_oauth_tokens' AND xtype='U')
    BEGIN
      CREATE TABLE iveo_oauth_tokens (
        id NVARCHAR(128) NOT NULL PRIMARY KEY,
        user_id NVARCHAR(128) NOT NULL,
        username NVARCHAR(64) NOT NULL,
        client_id NVARCHAR(512) NOT NULL,
        token_type NVARCHAR(32) NOT NULL,
        token_hash NVARCHAR(128) NOT NULL UNIQUE,
        scope NVARCHAR(512) NOT NULL,
        code_challenge NVARCHAR(256) NULL,
        code_challenge_method NVARCHAR(32) NULL,
        redirect_uri NVARCHAR(1024) NULL,
        expires_at DATETIME2 NOT NULL,
        consumed_at DATETIME2 NULL,
        revoked_at DATETIME2 NULL,
        created_at DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME()
      );
      CREATE INDEX IX_iveo_oauth_tokens_user_id ON iveo_oauth_tokens(user_id);
      CREATE INDEX IX_iveo_oauth_tokens_client_id ON iveo_oauth_tokens(client_id);
    END

    -- Pending Actions (MCP Review Queue for 'ask' permissions)
    IF NOT EXISTS (SELECT * FROM sysobjects WHERE name='iveo_pending_actions' AND xtype='U')
    BEGIN
      CREATE TABLE iveo_pending_actions (
        id NVARCHAR(128) NOT NULL PRIMARY KEY,
        user_id NVARCHAR(128) NOT NULL,
        username NVARCHAR(64) NOT NULL,
        client_id NVARCHAR(512) NOT NULL,
        client_name NVARCHAR(128) NOT NULL,
        tool_name NVARCHAR(128) NOT NULL,
        capability NVARCHAR(64) NOT NULL,
        summary NVARCHAR(500) NOT NULL,
        payload_json NVARCHAR(MAX) NOT NULL,
        preview_json NVARCHAR(MAX) NULL,
        status NVARCHAR(32) NOT NULL DEFAULT 'pending',
        decided_at DATETIME2 NULL,
        created_at DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME(),
        expires_at DATETIME2 NOT NULL
      );
      CREATE INDEX IX_iveo_pending_actions_user_status ON iveo_pending_actions(user_id, status, created_at DESC);
    END

    -- Personal Access Tokens (API tokens — hashed only)
    IF NOT EXISTS (SELECT * FROM sysobjects WHERE name='iveo_api_tokens' AND xtype='U')
    BEGIN
      CREATE TABLE iveo_api_tokens (
        id NVARCHAR(128) NOT NULL PRIMARY KEY,
        user_id NVARCHAR(128) NOT NULL,
        username NVARCHAR(64) NOT NULL,
        name NVARCHAR(128) NOT NULL,
        token_prefix NVARCHAR(32) NOT NULL,
        token_last4 NVARCHAR(8) NOT NULL,
        token_hash NVARCHAR(128) NOT NULL UNIQUE,
        scopes_json NVARCHAR(MAX) NOT NULL,
        status NVARCHAR(32) NOT NULL DEFAULT 'active',
        last_used_at DATETIME2 NULL,
        expires_at DATETIME2 NULL,
        revoked_at DATETIME2 NULL,
        created_at DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME()
      );
      CREATE INDEX IX_iveo_api_tokens_user_id ON iveo_api_tokens(user_id);
    END

    -- Outbound Webhooks
    IF NOT EXISTS (SELECT * FROM sysobjects WHERE name='iveo_webhooks' AND xtype='U')
    BEGIN
      CREATE TABLE iveo_webhooks (
        id NVARCHAR(128) NOT NULL PRIMARY KEY,
        user_id NVARCHAR(128) NOT NULL,
        username NVARCHAR(64) NOT NULL,
        url NVARCHAR(1024) NOT NULL,
        events_json NVARCHAR(MAX) NOT NULL,
        secret_ciphertext NVARCHAR(1024) NOT NULL,
        status NVARCHAR(32) NOT NULL DEFAULT 'active',
        failure_count INT NOT NULL DEFAULT 0,
        last_delivery_at DATETIME2 NULL,
        created_at DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME(),
        updated_at DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME()
      );
      CREATE INDEX IX_iveo_webhooks_user_id ON iveo_webhooks(user_id);
    END

    -- Webhook Deliveries
    IF NOT EXISTS (SELECT * FROM sysobjects WHERE name='iveo_webhook_deliveries' AND xtype='U')
    BEGIN
      CREATE TABLE iveo_webhook_deliveries (
        id NVARCHAR(128) NOT NULL PRIMARY KEY,
        webhook_id NVARCHAR(128) NOT NULL,
        user_id NVARCHAR(128) NOT NULL,
        event_type NVARCHAR(128) NOT NULL,
        event_id NVARCHAR(128) NOT NULL,
        request_body_json NVARCHAR(MAX) NOT NULL,
        response_status INT NULL,
        response_body NVARCHAR(2048) NULL,
        attempt INT NOT NULL DEFAULT 1,
        status NVARCHAR(32) NOT NULL DEFAULT 'pending',
        next_retry_at DATETIME2 NULL,
        delivered_at DATETIME2 NULL,
        created_at DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME()
      );
      CREATE INDEX IX_iveo_webhook_deliveries_webhook ON iveo_webhook_deliveries(webhook_id, created_at DESC);
    END

    -- Named Snapshots (explicit user checkpoints; exempt from rolling revision prune)
    IF NOT EXISTS (SELECT * FROM sysobjects WHERE name='iveo_snapshots' AND xtype='U')
    BEGIN
      CREATE TABLE iveo_snapshots (
        id NVARCHAR(128) NOT NULL PRIMARY KEY,
        user_id NVARCHAR(128) NOT NULL,
        username NVARCHAR(64) NOT NULL,
        name NVARCHAR(128) NOT NULL,
        description NVARCHAR(500) NULL,
        snapshot_json NVARCHAR(MAX) NOT NULL,
        revision_id NVARCHAR(128) NULL,
        source NVARCHAR(32) NOT NULL DEFAULT 'dashboard',
        created_at DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME()
      );
      CREATE INDEX IX_iveo_snapshots_username_created ON iveo_snapshots(username, created_at DESC);
    END

    -- Notification Preferences (email digests & alerts)
    IF NOT EXISTS (SELECT * FROM sysobjects WHERE name='iveo_notification_prefs' AND xtype='U')
    BEGIN
      CREATE TABLE iveo_notification_prefs (
        user_id NVARCHAR(128) NOT NULL PRIMARY KEY,
        username NVARCHAR(64) NOT NULL,
        email NVARCHAR(320) NULL,
        digest_frequency NVARCHAR(16) NOT NULL DEFAULT 'off',
        notify_pending_approvals BIT NOT NULL DEFAULT 1,
        notify_api_errors BIT NOT NULL DEFAULT 1,
        notify_webhook_failures BIT NOT NULL DEFAULT 1,
        last_digest_sent_at DATETIME2 NULL,
        updated_at DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME()
      );
    END
  `;

  await pool.request().query(migrationSql);
  platformSchemaEnsured = true;
}

export function resetPlatformSchemaCacheForTests(): void {
  platformSchemaEnsured = false;
  memoryStore.clear();
  memoryTokenPatches.clear();
  memoryRevokedClients.clear();
  fallbackTmpDirActive = false;
}

// =====================================================================
// Revisions CRUD
// =====================================================================

export async function storeInsertRevision(record: RevisionRecord): Promise<RevisionRecord> {
  const cleanUser = safeUsername(record.username);
  const pool = await getAzureSqlPool();

  if (pool) {
    await ensurePlatformSchema(pool);
    const req = pool.request();
    req.input('id', sql.NVarChar(128), record.id);
    req.input('userId', sql.NVarChar(128), record.userId);
    req.input('username', sql.NVarChar(64), cleanUser);
    req.input('versionNumber', sql.Int, record.versionNumber);
    req.input('source', sql.NVarChar(32), record.source);
    req.input('actorId', sql.NVarChar(128), record.actorId);
    req.input('actorLabel', sql.NVarChar(128), record.actorLabel);
    req.input('summary', sql.NVarChar(500), record.summary.slice(0, 500));
    req.input('snapshotJson', sql.NVarChar(sql.MAX), JSON.stringify(record.snapshot || {}));
    req.input('diffJson', sql.NVarChar(sql.MAX), JSON.stringify(record.diff));
    req.input('restoredFromId', sql.NVarChar(128), record.restoredFromId);
    req.input('createdAt', sql.DateTime2, new Date(record.createdAt));

    await req.query(`
      INSERT INTO iveo_revisions
        (id, user_id, username, version_number, source, actor_id, actor_label, summary, snapshot_json, diff_json, restored_from_id, created_at)
      VALUES
        (@id, @userId, @username, @versionNumber, @source, @actorId, @actorLabel, @summary, @snapshotJson, @diffJson, @restoredFromId, @createdAt)
    `);

    const pruneReq = pool.request();
    pruneReq.input('username', sql.NVarChar(64), cleanUser);
    pruneReq.input('keep', sql.Int, MAX_REVISIONS_PER_USER);
    await pruneReq.query(`
      DELETE FROM iveo_revisions
      WHERE username = @username
        AND id NOT IN (
          SELECT TOP (@keep) id FROM iveo_revisions
          WHERE username = @username
          ORDER BY version_number DESC, created_at DESC
        )
    `);
    return { ...record, username: cleanUser };
  }

  const file = `revisions_${cleanUser}.json`;
  const existing = readStoreFile<RevisionRecord[]>(file, []);
  const next = [{ ...record, username: cleanUser }, ...existing].slice(0, MAX_REVISIONS_PER_USER);
  writeStoreFileAtomic(file, next);
  return { ...record, username: cleanUser };
}

export async function storeGetNextRevisionVersion(username: string): Promise<number> {
  const cleanUser = safeUsername(username);
  const pool = await getAzureSqlPool();

  if (pool) {
    await ensurePlatformSchema(pool);
    const req = pool.request();
    req.input('username', sql.NVarChar(64), cleanUser);
    const res = await req.query('SELECT ISNULL(MAX(version_number), 0) AS max_ver FROM iveo_revisions WHERE username = @username');
    return Number(res.recordset[0]?.max_ver || 0) + 1;
  }

  const existing = readStoreFile<RevisionRecord[]>(`revisions_${cleanUser}.json`, []);
  const maxVer = existing.reduce((max, item) => Math.max(max, item.versionNumber || 0), 0);
  return maxVer + 1;
}

export async function storeListRevisions(
  username: string,
  opts?: { limit?: number; offset?: number; includeSnapshot?: boolean }
): Promise<PaginatedResult<RevisionRecord>> {
  const cleanUser = safeUsername(username);
  const { limit, offset } = clampPagination(opts);
  const includeSnapshot = Boolean(opts?.includeSnapshot);
  const pool = await getAzureSqlPool();

  if (pool) {
    await ensurePlatformSchema(pool);
    const countReq = pool.request();
    countReq.input('username', sql.NVarChar(64), cleanUser);
    const countRes = await countReq.query('SELECT COUNT(1) AS cnt FROM iveo_revisions WHERE username = @username');
    const total = Number(countRes.recordset[0]?.cnt || 0);

    const req = pool.request();
    req.input('username', sql.NVarChar(64), cleanUser);
    req.input('offset', sql.Int, offset);
    req.input('limit', sql.Int, limit);
    const cols = includeSnapshot
      ? 'id, user_id, username, version_number, source, actor_id, actor_label, summary, snapshot_json, diff_json, restored_from_id, created_at'
      : 'id, user_id, username, version_number, source, actor_id, actor_label, summary, diff_json, restored_from_id, created_at';
    const res = await req.query(`
      SELECT ${cols}
      FROM iveo_revisions
      WHERE username = @username
      ORDER BY version_number DESC, created_at DESC
      OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY
    `);

    const items: RevisionRecord[] = (res.recordset || []).map((row: any) => ({
      id: row.id,
      userId: row.user_id,
      username: row.username,
      versionNumber: Number(row.version_number || 0),
      source: row.source as ChangeSource,
      actorId: row.actor_id,
      actorLabel: row.actor_label,
      summary: row.summary,
      diff: safeJsonParse<RevisionDiffSummary>(row.diff_json, {
        profileFields: [],
        appearanceFields: [],
        addedBlockIds: [],
        removedBlockIds: [],
        updatedBlockIds: [],
        reordered: false,
      }),
      ...(includeSnapshot ? { snapshot: safeJsonParse(row.snapshot_json, undefined) } : {}),
      restoredFromId: row.restored_from_id || null,
      createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
    }));

    return { items, total, limit, offset, hasMore: offset + items.length < total };
  }

  const all = readStoreFile<RevisionRecord[]>(`revisions_${cleanUser}.json`, []);
  const slice = all.slice(offset, offset + limit).map((item) => {
    if (includeSnapshot) return item;
    const { snapshot: _omit, ...rest } = item;
    return rest;
  });
  return { items: slice, total: all.length, limit, offset, hasMore: offset + slice.length < all.length };
}

export async function storeGetRevisionById(username: string, revisionId: string): Promise<RevisionRecord | null> {
  const cleanUser = safeUsername(username);
  const pool = await getAzureSqlPool();

  if (pool) {
    await ensurePlatformSchema(pool);
    const req = pool.request();
    req.input('username', sql.NVarChar(64), cleanUser);
    req.input('id', sql.NVarChar(128), revisionId);
    const res = await req.query(`
      SELECT TOP 1 id, user_id, username, version_number, source, actor_id, actor_label, summary, snapshot_json, diff_json, restored_from_id, created_at
      FROM iveo_revisions
      WHERE username = @username AND id = @id
    `);
    const row = res.recordset?.[0];
    if (!row) return null;
    return {
      id: row.id,
      userId: row.user_id,
      username: row.username,
      versionNumber: Number(row.version_number || 0),
      source: row.source as ChangeSource,
      actorId: row.actor_id,
      actorLabel: row.actor_label,
      summary: row.summary,
      diff: safeJsonParse<RevisionDiffSummary>(row.diff_json, {
        profileFields: [],
        appearanceFields: [],
        addedBlockIds: [],
        removedBlockIds: [],
        updatedBlockIds: [],
        reordered: false,
      }),
      snapshot: safeJsonParse(row.snapshot_json, undefined),
      restoredFromId: row.restored_from_id || null,
      createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
    };
  }

  const all = readStoreFile<RevisionRecord[]>(`revisions_${cleanUser}.json`, []);
  return all.find((r) => r.id === revisionId) || null;
}

// =====================================================================
// Audit Log CRUD (append-only)
// =====================================================================

export async function storeInsertAuditLog(entry: AuditLogEntry): Promise<AuditLogEntry> {
  const cleanUser = safeUsername(entry.username);
  const cleanMetadata = sanitizeAuditMetadata(entry.metadata);
  const sanitized: AuditLogEntry = {
    ...entry,
    username: cleanUser,
    metadata: cleanMetadata,
  };

  const pool = await getAzureSqlPool();
  if (pool) {
    await ensurePlatformSchema(pool);
    const req = pool.request();
    req.input('id', sql.NVarChar(128), sanitized.id);
    req.input('userId', sql.NVarChar(128), sanitized.userId);
    req.input('username', sql.NVarChar(64), cleanUser);
    req.input('source', sql.NVarChar(32), sanitized.source);
    req.input('actorId', sql.NVarChar(128), sanitized.actorId);
    req.input('actorLabel', sql.NVarChar(128), sanitized.actorLabel);
    req.input('action', sql.NVarChar(128), sanitized.action);
    req.input('targetType', sql.NVarChar(64), sanitized.targetType);
    req.input('targetId', sql.NVarChar(128), sanitized.targetId);
    req.input('status', sql.NVarChar(32), sanitized.status);
    req.input('revisionId', sql.NVarChar(128), sanitized.revisionId);
    req.input('metadataJson', sql.NVarChar(sql.MAX), JSON.stringify(cleanMetadata));
    req.input('createdAt', sql.DateTime2, new Date(sanitized.createdAt));

    await req.query(`
      INSERT INTO iveo_audit_log
        (id, user_id, username, source, actor_id, actor_label, action, target_type, target_id, status, revision_id, metadata_json, created_at)
      VALUES
        (@id, @userId, @username, @source, @actorId, @actorLabel, @action, @targetType, @targetId, @status, @revisionId, @metadataJson, @createdAt)
    `);
    return sanitized;
  }

  const file = `audit_${cleanUser}.json`;
  const existing = readStoreFile<AuditLogEntry[]>(file, []);
  const next = [sanitized, ...existing].slice(0, MAX_AUDIT_ENTRIES_PER_USER);
  writeStoreFileAtomic(file, next);
  return sanitized;
}

export async function storeListAuditLog(
  username: string,
  opts?: {
    limit?: number;
    offset?: number;
    source?: ChangeSource;
    action?: string;
    targetType?: AuditTargetType;
    status?: AuditStatus;
  }
): Promise<PaginatedResult<AuditLogEntry>> {
  const cleanUser = safeUsername(username);
  const { limit, offset } = clampPagination(opts);
  const pool = await getAzureSqlPool();

  if (pool) {
    await ensurePlatformSchema(pool);
    const where: string[] = ['username = @username'];
    const bindFilters = (req: sql.Request) => {
      req.input('username', sql.NVarChar(64), cleanUser);
      if (opts?.source) {
        where.push('source = @source');
        req.input('source', sql.NVarChar(32), opts.source);
      }
      if (opts?.action) {
        where.push('action = @action');
        req.input('action', sql.NVarChar(128), opts.action);
      }
      if (opts?.targetType) {
        where.push('target_type = @targetType');
        req.input('targetType', sql.NVarChar(64), opts.targetType);
      }
      if (opts?.status) {
        where.push('status = @status');
        req.input('status', sql.NVarChar(32), opts.status);
      }
    };

    const countReq = pool.request();
    bindFilters(countReq);
    const whereClause = where.join(' AND ');
    const countRes = await countReq.query(`SELECT COUNT(1) AS cnt FROM iveo_audit_log WHERE ${whereClause}`);
    const total = Number(countRes.recordset[0]?.cnt || 0);

    where.length = 0;
    const listReq = pool.request();
    bindFilters(listReq);
    listReq.input('offset', sql.Int, offset);
    listReq.input('limit', sql.Int, limit);
    const res = await listReq.query(`
      SELECT id, user_id, username, source, actor_id, actor_label, action, target_type, target_id, status, revision_id, metadata_json, created_at
      FROM iveo_audit_log
      WHERE ${where.join(' AND ')}
      ORDER BY created_at DESC
      OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY
    `);

    const items: AuditLogEntry[] = (res.recordset || []).map((row: any) => ({
      id: row.id,
      userId: row.user_id,
      username: row.username,
      source: row.source as ChangeSource,
      actorId: row.actor_id,
      actorLabel: row.actor_label,
      action: row.action,
      targetType: row.target_type as AuditTargetType,
      targetId: row.target_id || null,
      status: row.status as AuditStatus,
      revisionId: row.revision_id || null,
      metadata: safeJsonParse(row.metadata_json, {}),
      createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
    }));

    return { items, total, limit, offset, hasMore: offset + items.length < total };
  }

  let all = readStoreFile<AuditLogEntry[]>(`audit_${cleanUser}.json`, []);
  if (opts?.source) all = all.filter((e) => e.source === opts.source);
  if (opts?.action) all = all.filter((e) => e.action === opts.action);
  if (opts?.targetType) all = all.filter((e) => e.targetType === opts.targetType);
  if (opts?.status) all = all.filter((e) => e.status === opts.status);
  const items = all.slice(offset, offset + limit);
  return { items, total: all.length, limit, offset, hasMore: offset + items.length < all.length };
}

// =====================================================================
// Named Snapshots CRUD
// =====================================================================

export async function storeInsertSnapshot(record: SnapshotRecord): Promise<SnapshotRecord> {
  const cleanUser = safeUsername(record.username);
  const pool = await getAzureSqlPool();

  if (pool) {
    await ensurePlatformSchema(pool);
    const req = pool.request();
    req.input('id', sql.NVarChar(128), record.id);
    req.input('userId', sql.NVarChar(128), record.userId);
    req.input('username', sql.NVarChar(64), cleanUser);
    req.input('name', sql.NVarChar(128), record.name.slice(0, 128));
    req.input('description', sql.NVarChar(500), record.description ? record.description.slice(0, 500) : null);
    req.input('snapshotJson', sql.NVarChar(sql.MAX), JSON.stringify(record.snapshot || {}));
    req.input('revisionId', sql.NVarChar(128), record.revisionId);
    req.input('source', sql.NVarChar(32), record.source);
    req.input('createdAt', sql.DateTime2, new Date(record.createdAt));

    await req.query(`
      INSERT INTO iveo_snapshots
        (id, user_id, username, name, description, snapshot_json, revision_id, source, created_at)
      VALUES
        (@id, @userId, @username, @name, @description, @snapshotJson, @revisionId, @source, @createdAt)
    `);
    return { ...record, username: cleanUser };
  }

  const file = `snapshots_${cleanUser}.json`;
  const existing = readStoreFile<SnapshotRecord[]>(file, []);
  const next = [{ ...record, username: cleanUser }, ...existing].slice(0, MAX_SNAPSHOTS_PER_USER);
  writeStoreFileAtomic(file, next);
  return { ...record, username: cleanUser };
}

export async function storeListSnapshots(
  username: string,
  opts?: { limit?: number; offset?: number; includeSnapshot?: boolean }
): Promise<PaginatedResult<SnapshotRecord>> {
  const cleanUser = safeUsername(username);
  const { limit, offset } = clampPagination(opts);
  const includeSnapshot = Boolean(opts?.includeSnapshot);
  const pool = await getAzureSqlPool();

  if (pool) {
    await ensurePlatformSchema(pool);
    const countReq = pool.request();
    countReq.input('username', sql.NVarChar(64), cleanUser);
    const countRes = await countReq.query('SELECT COUNT(1) AS cnt FROM iveo_snapshots WHERE username = @username');
    const total = Number(countRes.recordset[0]?.cnt || 0);

    const req = pool.request();
    req.input('username', sql.NVarChar(64), cleanUser);
    req.input('offset', sql.Int, offset);
    req.input('limit', sql.Int, limit);
    const cols = includeSnapshot
      ? 'id, user_id, username, name, description, snapshot_json, revision_id, source, created_at'
      : 'id, user_id, username, name, description, revision_id, source, created_at';
    const res = await req.query(`
      SELECT ${cols}
      FROM iveo_snapshots
      WHERE username = @username
      ORDER BY created_at DESC
      OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY
    `);

    const items: SnapshotRecord[] = (res.recordset || []).map((row: any) => ({
      id: row.id,
      userId: row.user_id,
      username: row.username,
      name: row.name,
      description: row.description || null,
      ...(includeSnapshot ? { snapshot: safeJsonParse(row.snapshot_json, undefined) } : {}),
      revisionId: row.revision_id || null,
      source: row.source as ChangeSource,
      createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
    }));
    return { items, total, limit, offset, hasMore: offset + items.length < total };
  }

  const all = readStoreFile<SnapshotRecord[]>(`snapshots_${cleanUser}.json`, []);
  const slice = all.slice(offset, offset + limit).map((item) => {
    if (includeSnapshot) return item;
    const { snapshot: _omit, ...rest } = item;
    return rest;
  });
  return { items: slice, total: all.length, limit, offset, hasMore: offset + slice.length < all.length };
}

export async function storeGetSnapshotById(username: string, snapshotId: string): Promise<SnapshotRecord | null> {
  const cleanUser = safeUsername(username);
  const pool = await getAzureSqlPool();

  if (pool) {
    await ensurePlatformSchema(pool);
    const req = pool.request();
    req.input('username', sql.NVarChar(64), cleanUser);
    req.input('id', sql.NVarChar(128), snapshotId);
    const res = await req.query(`
      SELECT TOP 1 id, user_id, username, name, description, snapshot_json, revision_id, source, created_at
      FROM iveo_snapshots
      WHERE username = @username AND id = @id
    `);
    const row = res.recordset?.[0];
    if (!row) return null;
    return {
      id: row.id,
      userId: row.user_id,
      username: row.username,
      name: row.name,
      description: row.description || null,
      snapshot: safeJsonParse(row.snapshot_json, undefined),
      revisionId: row.revision_id || null,
      source: row.source as ChangeSource,
      createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
    };
  }

  const all = readStoreFile<SnapshotRecord[]>(`snapshots_${cleanUser}.json`, []);
  return all.find((s) => s.id === snapshotId) || null;
}

export async function storeDeleteSnapshot(username: string, snapshotId: string): Promise<boolean> {
  const cleanUser = safeUsername(username);
  const pool = await getAzureSqlPool();

  if (pool) {
    await ensurePlatformSchema(pool);
    const req = pool.request();
    req.input('username', sql.NVarChar(64), cleanUser);
    req.input('id', sql.NVarChar(128), snapshotId);
    const res = await req.query('DELETE FROM iveo_snapshots WHERE username = @username AND id = @id');
    return Number(res.rowsAffected?.[0] || 0) > 0;
  }

  const file = `snapshots_${cleanUser}.json`;
  const all = readStoreFile<SnapshotRecord[]>(file, []);
  const next = all.filter((s) => s.id !== snapshotId);
  if (next.length === all.length) return false;
  writeStoreFileAtomic(file, next);
  return true;
}

// =====================================================================
// MCP Clients CRUD
// =====================================================================

export async function storeUpsertMcpClient(record: McpClientRecord): Promise<McpClientRecord> {
  const cleanUser = safeUsername(record.username);
  const normalized: McpClientRecord = {
    ...record,
    username: cleanUser,
    permissions: { ...DEFAULT_MCP_PERMISSIONS, ...record.permissions },
  };
  markMemoryClientStatus(normalized.userId, normalized.clientId, normalized.status);
  const pool = await getAzureSqlPool();

  if (pool) {
    await ensurePlatformSchema(pool);
    const req = pool.request();
    req.input('id', sql.NVarChar(128), normalized.id);
    req.input('userId', sql.NVarChar(128), normalized.userId);
    req.input('username', sql.NVarChar(64), cleanUser);
    req.input('clientId', sql.NVarChar(512), normalized.clientId.slice(0, 512));
    req.input('clientName', sql.NVarChar(128), normalized.clientName.slice(0, 128));
    req.input('redirectUrisJson', sql.NVarChar(sql.MAX), JSON.stringify(normalized.redirectUris));
    req.input('status', sql.NVarChar(32), normalized.status);
    req.input('permissionsJson', sql.NVarChar(sql.MAX), JSON.stringify(normalized.permissions));
    req.input('lastUsedAt', sql.DateTime2, normalized.lastUsedAt ? new Date(normalized.lastUsedAt) : null);
    req.input('createdAt', sql.DateTime2, new Date(normalized.createdAt));
    req.input('revokedAt', sql.DateTime2, normalized.revokedAt ? new Date(normalized.revokedAt) : null);

    await req.query(`
      IF EXISTS (SELECT 1 FROM iveo_mcp_clients WHERE id = @id)
        UPDATE iveo_mcp_clients
        SET client_name = @clientName,
            redirect_uris_json = @redirectUrisJson,
            status = @status,
            permissions_json = @permissionsJson,
            last_used_at = @lastUsedAt,
            revoked_at = @revokedAt
        WHERE id = @id AND user_id = @userId
      ELSE
        INSERT INTO iveo_mcp_clients
          (id, user_id, username, client_id, client_name, redirect_uris_json, status, permissions_json, last_used_at, created_at, revoked_at)
        VALUES
          (@id, @userId, @username, @clientId, @clientName, @redirectUrisJson, @status, @permissionsJson, @lastUsedAt, @createdAt, @revokedAt)
    `);
    return normalized;
  }

  const all = readStoreFile<McpClientRecord[]>('mcp_clients.json', []);
  const idx = all.findIndex((c) => c.id === normalized.id && c.userId === normalized.userId);
  if (idx >= 0) all[idx] = normalized;
  else all.unshift(normalized);
  writeStoreFileAtomic('mcp_clients.json', all);
  return normalized;
}

export async function storeListMcpClientsByUser(userId: string): Promise<McpClientRecord[]> {
  const pool = await getAzureSqlPool();
  if (pool) {
    await ensurePlatformSchema(pool);
    const req = pool.request();
    req.input('userId', sql.NVarChar(128), userId);
    const res = await req.query('SELECT * FROM iveo_mcp_clients WHERE user_id = @userId ORDER BY created_at DESC');
    return (res.recordset || []).map((row: any) => ({
      id: row.id,
      userId: row.user_id,
      username: row.username,
      clientId: row.client_id,
      clientName: row.client_name,
      redirectUris: safeJsonParse(row.redirect_uris_json, []),
      status: row.status,
      permissions: { ...DEFAULT_MCP_PERMISSIONS, ...safeJsonParse(row.permissions_json, {}) },
      lastUsedAt: row.last_used_at ? new Date(row.last_used_at).toISOString() : null,
      createdAt: new Date(row.created_at).toISOString(),
      revokedAt: row.revoked_at ? new Date(row.revoked_at).toISOString() : null,
    }));
  }

  const all = readStoreFile<McpClientRecord[]>('mcp_clients.json', []);
  return all.filter((c) => c.userId === userId);
}

// =====================================================================
// OAuth Tokens CRUD (SHA-256 hash stored only — never raw tokens)
// =====================================================================

export async function storeSaveOAuthToken(record: OAuthTokenRecord): Promise<OAuthTokenRecord> {
  const pool = await getAzureSqlPool();
  if (pool) {
    await ensurePlatformSchema(pool);
    const req = pool.request();
    req.input('id', sql.NVarChar(128), record.id);
    req.input('userId', sql.NVarChar(128), record.userId);
    req.input('username', sql.NVarChar(64), safeUsername(record.username));
    req.input('clientId', sql.NVarChar(512), record.clientId.slice(0, 512));
    req.input('tokenType', sql.NVarChar(32), record.tokenType);
    req.input('tokenHash', sql.NVarChar(128), record.tokenHash);
    req.input('scope', sql.NVarChar(512), record.scope);
    req.input('codeChallenge', sql.NVarChar(256), record.codeChallenge);
    req.input('codeChallengeMethod', sql.NVarChar(32), record.codeChallengeMethod);
    req.input('redirectUri', sql.NVarChar(1024), record.redirectUri);
    req.input('expiresAt', sql.DateTime2, new Date(record.expiresAt));
    req.input('consumedAt', sql.DateTime2, record.consumedAt ? new Date(record.consumedAt) : null);
    req.input('revokedAt', sql.DateTime2, record.revokedAt ? new Date(record.revokedAt) : null);
    req.input('createdAt', sql.DateTime2, new Date(record.createdAt));

    await req.query(`
      INSERT INTO iveo_oauth_tokens
        (id, user_id, username, client_id, token_type, token_hash, scope, code_challenge, code_challenge_method, redirect_uri, expires_at, consumed_at, revoked_at, created_at)
      VALUES
        (@id, @userId, @username, @clientId, @tokenType, @tokenHash, @scope, @codeChallenge, @codeChallengeMethod, @redirectUri, @expiresAt, @consumedAt, @revokedAt, @createdAt)
    `);
    return record;
  }

  const all = readStoreFile<OAuthTokenRecord[]>('oauth_tokens_store.json', []);
  all.unshift(record);
  writeStoreFileAtomic('oauth_tokens_store.json', all);
  return record;
}

export async function storeFindOAuthTokenByHash(tokenHash: string): Promise<OAuthTokenRecord | null> {
  const pool = await getAzureSqlPool();
  if (pool) {
    await ensurePlatformSchema(pool);
    const req = pool.request();
    req.input('tokenHash', sql.NVarChar(128), tokenHash);
    const res = await req.query('SELECT TOP 1 * FROM iveo_oauth_tokens WHERE token_hash = @tokenHash');
    const row = res.recordset?.[0];
    if (!row) return null;
    return {
      id: row.id,
      userId: row.user_id,
      username: row.username,
      clientId: row.client_id,
      tokenType: row.token_type,
      tokenHash: row.token_hash,
      scope: row.scope,
      codeChallenge: row.code_challenge || null,
      codeChallengeMethod: row.code_challenge_method || null,
      redirectUri: row.redirect_uri || null,
      expiresAt: new Date(row.expires_at).toISOString(),
      consumedAt: row.consumed_at ? new Date(row.consumed_at).toISOString() : null,
      revokedAt: row.revoked_at ? new Date(row.revoked_at).toISOString() : null,
      createdAt: new Date(row.created_at).toISOString(),
    };
  }

  const all = readStoreFile<OAuthTokenRecord[]>('oauth_tokens_store.json', []);
  return all.find((t) => t.tokenHash === tokenHash) || null;
}

// =====================================================================
// Pending Actions (MCP Review Queue)
// =====================================================================

export async function storeInsertPendingAction(record: PendingActionRecord): Promise<PendingActionRecord> {
  const normalized: PendingActionRecord = { ...record, username: safeUsername(record.username) };
  const pool = await getAzureSqlPool();
  if (pool) {
    await ensurePlatformSchema(pool);
    const req = pool.request();
    req.input('id', sql.NVarChar(128), normalized.id);
    req.input('userId', sql.NVarChar(128), normalized.userId);
    req.input('username', sql.NVarChar(64), normalized.username);
    req.input('clientId', sql.NVarChar(512), normalized.clientId.slice(0, 512));
    req.input('clientName', sql.NVarChar(128), normalized.clientName);
    req.input('toolName', sql.NVarChar(128), normalized.toolName);
    req.input('capability', sql.NVarChar(64), normalized.capability);
    req.input('summary', sql.NVarChar(500), normalized.summary.slice(0, 500));
    req.input('payloadJson', sql.NVarChar(sql.MAX), JSON.stringify(normalized.payload));
    req.input('previewJson', sql.NVarChar(sql.MAX), normalized.preview ? JSON.stringify(normalized.preview) : null);
    req.input('status', sql.NVarChar(32), normalized.status);
    req.input('decidedAt', sql.DateTime2, normalized.decidedAt ? new Date(normalized.decidedAt) : null);
    req.input('createdAt', sql.DateTime2, new Date(normalized.createdAt));
    req.input('expiresAt', sql.DateTime2, new Date(normalized.expiresAt));

    await req.query(`
      INSERT INTO iveo_pending_actions
        (id, user_id, username, client_id, client_name, tool_name, capability, summary, payload_json, preview_json, status, decided_at, created_at, expires_at)
      VALUES
        (@id, @userId, @username, @clientId, @clientName, @toolName, @capability, @summary, @payloadJson, @previewJson, @status, @decidedAt, @createdAt, @expiresAt)
    `);
    return normalized;
  }

  const all = readStoreFile<PendingActionRecord[]>('pending_actions.json', []);
  all.unshift(normalized);
  writeStoreFileAtomic('pending_actions.json', all);
  return normalized;
}

export async function storeListPendingActionsByUser(
  userId: string,
  status?: PendingActionRecord['status']
): Promise<PendingActionRecord[]> {
  const pool = await getAzureSqlPool();
  if (pool) {
    await ensurePlatformSchema(pool);
    const req = pool.request();
    req.input('userId', sql.NVarChar(128), userId);
    const filter = status ? 'AND status = @status' : '';
    if (status) req.input('status', sql.NVarChar(32), status);
    const res = await req.query(`
      SELECT * FROM iveo_pending_actions
      WHERE user_id = @userId ${filter}
      ORDER BY created_at DESC
    `);
    return (res.recordset || []).map((row: any) => ({
      id: row.id,
      userId: row.user_id,
      username: row.username,
      clientId: row.client_id,
      clientName: row.client_name,
      toolName: row.tool_name,
      capability: row.capability,
      summary: row.summary,
      payload: safeJsonParse(row.payload_json, {}),
      preview: row.preview_json ? safeJsonParse(row.preview_json, null) : null,
      status: row.status,
      decidedAt: row.decided_at ? new Date(row.decided_at).toISOString() : null,
      createdAt: new Date(row.created_at).toISOString(),
      expiresAt: new Date(row.expires_at).toISOString(),
    }));
  }

  const all = readStoreFile<PendingActionRecord[]>('pending_actions.json', []);
  return all.filter((a) => a.userId === userId && (!status || a.status === status));
}

// =====================================================================
// API Tokens CRUD (SHA-256 hash stored only — never raw tokens)
// =====================================================================

export async function storeInsertApiToken(record: ApiTokenRecord): Promise<ApiTokenRecord> {
  const normalized: ApiTokenRecord = { ...record, username: safeUsername(record.username) };
  const pool = await getAzureSqlPool();
  if (pool) {
    await ensurePlatformSchema(pool);
    const req = pool.request();
    req.input('id', sql.NVarChar(128), normalized.id);
    req.input('userId', sql.NVarChar(128), normalized.userId);
    req.input('username', sql.NVarChar(64), normalized.username);
    req.input('name', sql.NVarChar(128), normalized.name.slice(0, 128));
    req.input('tokenPrefix', sql.NVarChar(32), normalized.tokenPrefix);
    req.input('tokenLast4', sql.NVarChar(8), normalized.tokenLast4);
    req.input('tokenHash', sql.NVarChar(128), normalized.tokenHash);
    req.input('scopesJson', sql.NVarChar(sql.MAX), JSON.stringify(normalized.scopes));
    req.input('status', sql.NVarChar(32), normalized.status);
    req.input('lastUsedAt', sql.DateTime2, normalized.lastUsedAt ? new Date(normalized.lastUsedAt) : null);
    req.input('expiresAt', sql.DateTime2, normalized.expiresAt ? new Date(normalized.expiresAt) : null);
    req.input('revokedAt', sql.DateTime2, normalized.revokedAt ? new Date(normalized.revokedAt) : null);
    req.input('createdAt', sql.DateTime2, new Date(normalized.createdAt));

    await req.query(`
      INSERT INTO iveo_api_tokens
        (id, user_id, username, name, token_prefix, token_last4, token_hash, scopes_json, status, last_used_at, expires_at, revoked_at, created_at)
      VALUES
        (@id, @userId, @username, @name, @tokenPrefix, @tokenLast4, @tokenHash, @scopesJson, @status, @lastUsedAt, @expiresAt, @revokedAt, @createdAt)
    `);
    return normalized;
  }

  const all = readStoreFile<ApiTokenRecord[]>('api_tokens.json', []);
  all.unshift(normalized);
  writeStoreFileAtomic('api_tokens.json', all);
  return normalized;
}

export async function storeFindApiTokenByHash(tokenHash: string): Promise<ApiTokenRecord | null> {
  const pool = await getAzureSqlPool();
  if (pool) {
    await ensurePlatformSchema(pool);
    const req = pool.request();
    req.input('tokenHash', sql.NVarChar(128), tokenHash);
    const res = await req.query('SELECT TOP 1 * FROM iveo_api_tokens WHERE token_hash = @tokenHash');
    const row = res.recordset?.[0];
    if (!row) return null;
    return {
      id: row.id,
      userId: row.user_id,
      username: row.username,
      name: row.name,
      tokenPrefix: row.token_prefix,
      tokenLast4: row.token_last4,
      tokenHash: row.token_hash,
      scopes: safeJsonParse(row.scopes_json, []),
      status: row.status,
      lastUsedAt: row.last_used_at ? new Date(row.last_used_at).toISOString() : null,
      expiresAt: row.expires_at ? new Date(row.expires_at).toISOString() : null,
      revokedAt: row.revoked_at ? new Date(row.revoked_at).toISOString() : null,
      createdAt: new Date(row.created_at).toISOString(),
    };
  }

  const all = readStoreFile<ApiTokenRecord[]>('api_tokens.json', []);
  return all.find((t) => t.tokenHash === tokenHash) || null;
}

export async function storeListApiTokensByUser(userId: string): Promise<Array<Omit<ApiTokenRecord, 'tokenHash'>>> {
  const pool = await getAzureSqlPool();
  if (pool) {
    await ensurePlatformSchema(pool);
    const req = pool.request();
    req.input('userId', sql.NVarChar(128), userId);
    const res = await req.query(`
      SELECT id, user_id, username, name, token_prefix, token_last4, scopes_json, status, last_used_at, expires_at, revoked_at, created_at
      FROM iveo_api_tokens
      WHERE user_id = @userId
      ORDER BY created_at DESC
    `);
    return (res.recordset || []).map((row: any) => ({
      id: row.id,
      userId: row.user_id,
      username: row.username,
      name: row.name,
      tokenPrefix: row.token_prefix,
      tokenLast4: row.token_last4,
      scopes: safeJsonParse(row.scopes_json, []),
      status: row.status,
      lastUsedAt: row.last_used_at ? new Date(row.last_used_at).toISOString() : null,
      expiresAt: row.expires_at ? new Date(row.expires_at).toISOString() : null,
      revokedAt: row.revoked_at ? new Date(row.revoked_at).toISOString() : null,
      createdAt: new Date(row.created_at).toISOString(),
    }));
  }

  const all = readStoreFile<ApiTokenRecord[]>('api_tokens.json', []);
  return all
    .filter((t) => t.userId === userId)
    .map(({ tokenHash: _omit, ...rest }) => rest);
}

// =====================================================================
// Webhooks & Deliveries CRUD
// =====================================================================

export async function storeUpsertWebhook(record: WebhookRecord): Promise<WebhookRecord> {
  const normalized: WebhookRecord = { ...record, username: safeUsername(record.username) };
  const pool = await getAzureSqlPool();
  if (pool) {
    await ensurePlatformSchema(pool);
    const req = pool.request();
    req.input('id', sql.NVarChar(128), normalized.id);
    req.input('userId', sql.NVarChar(128), normalized.userId);
    req.input('username', sql.NVarChar(64), normalized.username);
    req.input('url', sql.NVarChar(1024), normalized.url);
    req.input('eventsJson', sql.NVarChar(sql.MAX), JSON.stringify(normalized.events));
    req.input('secretCiphertext', sql.NVarChar(1024), normalized.secretCiphertext);
    req.input('status', sql.NVarChar(32), normalized.status);
    req.input('failureCount', sql.Int, normalized.failureCount);
    req.input('lastDeliveryAt', sql.DateTime2, normalized.lastDeliveryAt ? new Date(normalized.lastDeliveryAt) : null);
    req.input('createdAt', sql.DateTime2, new Date(normalized.createdAt));
    req.input('updatedAt', sql.DateTime2, new Date(normalized.updatedAt));

    await req.query(`
      IF EXISTS (SELECT 1 FROM iveo_webhooks WHERE id = @id)
        UPDATE iveo_webhooks
        SET url = @url,
            events_json = @eventsJson,
            status = @status,
            failure_count = @failureCount,
            last_delivery_at = @lastDeliveryAt,
            updated_at = @updatedAt
        WHERE id = @id AND user_id = @userId
      ELSE
        INSERT INTO iveo_webhooks
          (id, user_id, username, url, events_json, secret_ciphertext, status, failure_count, last_delivery_at, created_at, updated_at)
        VALUES
          (@id, @userId, @username, @url, @eventsJson, @secretCiphertext, @status, @failureCount, @lastDeliveryAt, @createdAt, @updatedAt)
    `);
    return normalized;
  }

  const all = readStoreFile<WebhookRecord[]>('webhooks.json', []);
  const idx = all.findIndex((w) => w.id === normalized.id && w.userId === normalized.userId);
  if (idx >= 0) all[idx] = normalized;
  else all.unshift(normalized);
  writeStoreFileAtomic('webhooks.json', all);
  return normalized;
}

export async function storeInsertWebhookDelivery(record: WebhookDeliveryRecord): Promise<WebhookDeliveryRecord> {
  const pool = await getAzureSqlPool();
  if (pool) {
    await ensurePlatformSchema(pool);
    const req = pool.request();
    req.input('id', sql.NVarChar(128), record.id);
    req.input('webhookId', sql.NVarChar(128), record.webhookId);
    req.input('userId', sql.NVarChar(128), record.userId);
    req.input('eventType', sql.NVarChar(128), record.eventType);
    req.input('eventId', sql.NVarChar(128), record.eventId);
    req.input('requestBodyJson', sql.NVarChar(sql.MAX), JSON.stringify(record.requestBody));
    req.input('responseStatus', sql.Int, record.responseStatus);
    req.input('responseBody', sql.NVarChar(2048), record.responseBody ? record.responseBody.slice(0, 2048) : null);
    req.input('attempt', sql.Int, record.attempt);
    req.input('status', sql.NVarChar(32), record.status);
    req.input('nextRetryAt', sql.DateTime2, record.nextRetryAt ? new Date(record.nextRetryAt) : null);
    req.input('deliveredAt', sql.DateTime2, record.deliveredAt ? new Date(record.deliveredAt) : null);
    req.input('createdAt', sql.DateTime2, new Date(record.createdAt));

    await req.query(`
      INSERT INTO iveo_webhook_deliveries
        (id, webhook_id, user_id, event_type, event_id, request_body_json, response_status, response_body, attempt, status, next_retry_at, delivered_at, created_at)
      VALUES
        (@id, @webhookId, @userId, @eventType, @eventId, @requestBodyJson, @responseStatus, @responseBody, @attempt, @status, @nextRetryAt, @deliveredAt, @createdAt)
    `);
    return record;
  }

  const all = readStoreFile<WebhookDeliveryRecord[]>('webhook_deliveries.json', []);
  all.unshift(record);
  writeStoreFileAtomic('webhook_deliveries.json', all.slice(0, 500));
  return record;
}

// =====================================================================
// Notification Preferences CRUD
// =====================================================================

export async function storeUpsertNotificationPrefs(record: NotificationPrefsRecord): Promise<NotificationPrefsRecord> {
  const normalized: NotificationPrefsRecord = { ...record, username: safeUsername(record.username) };
  const pool = await getAzureSqlPool();
  if (pool) {
    await ensurePlatformSchema(pool);
    const req = pool.request();
    req.input('userId', sql.NVarChar(128), normalized.userId);
    req.input('username', sql.NVarChar(64), normalized.username);
    req.input('email', sql.NVarChar(320), normalized.email);
    req.input('digestFrequency', sql.NVarChar(16), normalized.digestFrequency);
    req.input('notifyPendingApprovals', sql.Bit, normalized.notifyPendingApprovals ? 1 : 0);
    req.input('notifyApiErrors', sql.Bit, normalized.notifyApiErrors ? 1 : 0);
    req.input('notifyWebhookFailures', sql.Bit, normalized.notifyWebhookFailures ? 1 : 0);
    req.input('lastDigestSentAt', sql.DateTime2, normalized.lastDigestSentAt ? new Date(normalized.lastDigestSentAt) : null);
    req.input('updatedAt', sql.DateTime2, new Date(normalized.updatedAt));

    await req.query(`
      IF EXISTS (SELECT 1 FROM iveo_notification_prefs WHERE user_id = @userId)
        UPDATE iveo_notification_prefs
        SET username = @username,
            email = @email,
            digest_frequency = @digestFrequency,
            notify_pending_approvals = @notifyPendingApprovals,
            notify_api_errors = @notifyApiErrors,
            notify_webhook_failures = @notifyWebhookFailures,
            last_digest_sent_at = @lastDigestSentAt,
            updated_at = @updatedAt
        WHERE user_id = @userId
      ELSE
        INSERT INTO iveo_notification_prefs
          (user_id, username, email, digest_frequency, notify_pending_approvals, notify_api_errors, notify_webhook_failures, last_digest_sent_at, updated_at)
        VALUES
          (@userId, @username, @email, @digestFrequency, @notifyPendingApprovals, @notifyApiErrors, @notifyWebhookFailures, @lastDigestSentAt, @updatedAt)
    `);
    return normalized;
  }

  const all = readStoreFile<Record<string, NotificationPrefsRecord>>('notification_prefs.json', {});
  all[normalized.userId] = normalized;
  writeStoreFileAtomic('notification_prefs.json', all);
  return normalized;
}

export async function storeGetNotificationPrefs(userId: string): Promise<NotificationPrefsRecord | null> {
  const pool = await getAzureSqlPool();
  if (pool) {
    await ensurePlatformSchema(pool);
    const req = pool.request();
    req.input('userId', sql.NVarChar(128), userId);
    const res = await req.query('SELECT TOP 1 * FROM iveo_notification_prefs WHERE user_id = @userId');
    const row = res.recordset?.[0];
    if (!row) return null;
    return {
      userId: row.user_id,
      username: row.username,
      email: row.email || null,
      digestFrequency: row.digest_frequency,
      notifyPendingApprovals: Boolean(row.notify_pending_approvals),
      notifyApiErrors: Boolean(row.notify_api_errors),
      notifyWebhookFailures: Boolean(row.notify_webhook_failures),
      lastDigestSentAt: row.last_digest_sent_at ? new Date(row.last_digest_sent_at).toISOString() : null,
      updatedAt: new Date(row.updated_at).toISOString(),
    };
  }

  const all = readStoreFile<Record<string, NotificationPrefsRecord>>('notification_prefs.json', {});
  return all[userId] || null;
}

// =====================================================================
// Additional Phase 3–7 Helpers (lookup, update, revoke, delete)
// =====================================================================

export async function storeGetMcpClientById(userId: string, id: string): Promise<McpClientRecord | null> {
  const all = await storeListMcpClientsByUser(userId);
  return all.find((c) => c.id === id) || null;
}

export async function storeGetMcpClientByUserAndClientId(
  userId: string,
  clientId: string
): Promise<McpClientRecord | null> {
  const all = await storeListMcpClientsByUser(userId);
  return all.find((c) => c.clientId === clientId) || null;
}

export async function storeUpdateOAuthToken(
  tokenHash: string,
  patch: { consumedAt?: string | null; revokedAt?: string | null }
): Promise<boolean> {
  setMemoryTokenPatch(tokenHash, patch);
  const pool = await getAzureSqlPool();
  if (pool) {
    await ensurePlatformSchema(pool);
    const sets: string[] = [];
    const req = pool.request();
    req.input('tokenHash', sql.NVarChar(128), tokenHash);
    if (patch.consumedAt !== undefined) {
      sets.push('consumed_at = @consumedAt');
      req.input('consumedAt', sql.DateTime2, patch.consumedAt ? new Date(patch.consumedAt) : null);
    }
    if (patch.revokedAt !== undefined) {
      sets.push('revoked_at = @revokedAt');
      req.input('revokedAt', sql.DateTime2, patch.revokedAt ? new Date(patch.revokedAt) : null);
    }
    if (sets.length === 0) return false;
    const res = await req.query(`UPDATE iveo_oauth_tokens SET ${sets.join(', ')} WHERE token_hash = @tokenHash`);
    return Number(res.rowsAffected?.[0] || 0) > 0;
  }

  const all = readStoreFile<OAuthTokenRecord[]>('oauth_tokens_store.json', []);
  const idx = all.findIndex((t) => t.tokenHash === tokenHash);
  if (idx < 0) return true;
  all[idx] = {
    ...all[idx],
    ...(patch.consumedAt !== undefined ? { consumedAt: patch.consumedAt } : {}),
    ...(patch.revokedAt !== undefined ? { revokedAt: patch.revokedAt } : {}),
  };
  writeStoreFileAtomic('oauth_tokens_store.json', all);
  return true;
}

export async function storeRevokeOAuthTokensForClient(userId: string, clientId: string): Promise<number> {
  markMemoryClientStatus(userId, clientId, 'revoked');
  const nowIso = new Date().toISOString();
  const pool = await getAzureSqlPool();
  if (pool) {
    await ensurePlatformSchema(pool);
    const req = pool.request();
    req.input('userId', sql.NVarChar(128), userId);
    req.input('clientId', sql.NVarChar(512), clientId.slice(0, 512));
    req.input('revokedAt', sql.DateTime2, new Date(nowIso));
    const res = await req.query(`
      UPDATE iveo_oauth_tokens
      SET revoked_at = @revokedAt
      WHERE user_id = @userId AND client_id = @clientId AND revoked_at IS NULL
    `);
    return Number(res.rowsAffected?.[0] || 0);
  }

  const all = readStoreFile<OAuthTokenRecord[]>('oauth_tokens_store.json', []);
  let count = 0;
  for (let i = 0; i < all.length; i++) {
    if (all[i].userId === userId && all[i].clientId === clientId && !all[i].revokedAt) {
      all[i] = { ...all[i], revokedAt: nowIso };
      setMemoryTokenPatch(all[i].tokenHash, { revokedAt: nowIso });
      count++;
    }
  }
  if (count > 0) writeStoreFileAtomic('oauth_tokens_store.json', all);
  return count;
}

export async function storeGetPendingActionById(
  userId: string,
  actionId: string
): Promise<PendingActionRecord | null> {
  const all = await storeListPendingActionsByUser(userId);
  return all.find((a) => a.id === actionId) || null;
}

export async function storeUpdatePendingAction(
  userId: string,
  actionId: string,
  status: PendingActionRecord['status'],
  decidedAt: string
): Promise<PendingActionRecord | null> {
  const pool = await getAzureSqlPool();
  if (pool) {
    await ensurePlatformSchema(pool);
    const req = pool.request();
    req.input('userId', sql.NVarChar(128), userId);
    req.input('id', sql.NVarChar(128), actionId);
    req.input('status', sql.NVarChar(32), status);
    req.input('decidedAt', sql.DateTime2, new Date(decidedAt));
    await req.query(`
      UPDATE iveo_pending_actions
      SET status = @status, decided_at = @decidedAt
      WHERE user_id = @userId AND id = @id
    `);
    return storeGetPendingActionById(userId, actionId);
  }

  const all = readStoreFile<PendingActionRecord[]>('pending_actions.json', []);
  const idx = all.findIndex((a) => a.userId === userId && a.id === actionId);
  if (idx < 0) return null;
  all[idx] = { ...all[idx], status, decidedAt };
  writeStoreFileAtomic('pending_actions.json', all);
  return all[idx];
}

export async function storeUpdateApiToken(
  userId: string,
  tokenId: string,
  patch: { status?: 'active' | 'revoked'; lastUsedAt?: string | null; revokedAt?: string | null }
): Promise<boolean> {
  const pool = await getAzureSqlPool();
  if (pool) {
    await ensurePlatformSchema(pool);
    const sets: string[] = [];
    const req = pool.request();
    req.input('userId', sql.NVarChar(128), userId);
    req.input('id', sql.NVarChar(128), tokenId);
    if (patch.status !== undefined) {
      sets.push('status = @status');
      req.input('status', sql.NVarChar(32), patch.status);
    }
    if (patch.lastUsedAt !== undefined) {
      sets.push('last_used_at = @lastUsedAt');
      req.input('lastUsedAt', sql.DateTime2, patch.lastUsedAt ? new Date(patch.lastUsedAt) : null);
    }
    if (patch.revokedAt !== undefined) {
      sets.push('revoked_at = @revokedAt');
      req.input('revokedAt', sql.DateTime2, patch.revokedAt ? new Date(patch.revokedAt) : null);
    }
    if (sets.length === 0) return false;
    const res = await req.query(`
      UPDATE iveo_api_tokens SET ${sets.join(', ')} WHERE user_id = @userId AND id = @id
    `);
    return Number(res.rowsAffected?.[0] || 0) > 0;
  }

  const all = readStoreFile<ApiTokenRecord[]>('api_tokens.json', []);
  const idx = all.findIndex((t) => t.userId === userId && t.id === tokenId);
  if (idx < 0) return false;
  all[idx] = {
    ...all[idx],
    ...(patch.status !== undefined ? { status: patch.status } : {}),
    ...(patch.lastUsedAt !== undefined ? { lastUsedAt: patch.lastUsedAt } : {}),
    ...(patch.revokedAt !== undefined ? { revokedAt: patch.revokedAt } : {}),
  };
  writeStoreFileAtomic('api_tokens.json', all);
  return true;
}

export async function storeListWebhooksByUser(userId: string): Promise<WebhookRecord[]> {
  const pool = await getAzureSqlPool();
  if (pool) {
    await ensurePlatformSchema(pool);
    const req = pool.request();
    req.input('userId', sql.NVarChar(128), userId);
    const res = await req.query('SELECT * FROM iveo_webhooks WHERE user_id = @userId ORDER BY created_at DESC');
    return (res.recordset || []).map((row: any) => ({
      id: row.id,
      userId: row.user_id,
      username: row.username,
      url: row.url,
      events: safeJsonParse(row.events_json, []),
      secretCiphertext: row.secret_ciphertext,
      status: row.status,
      failureCount: Number(row.failure_count || 0),
      lastDeliveryAt: row.last_delivery_at ? new Date(row.last_delivery_at).toISOString() : null,
      createdAt: new Date(row.created_at).toISOString(),
      updatedAt: new Date(row.updated_at).toISOString(),
    }));
  }

  const all = readStoreFile<WebhookRecord[]>('webhooks.json', []);
  return all.filter((w) => w.userId === userId);
}

export async function storeGetWebhookById(userId: string, webhookId: string): Promise<WebhookRecord | null> {
  const all = await storeListWebhooksByUser(userId);
  return all.find((w) => w.id === webhookId) || null;
}

export async function storeDeleteWebhook(userId: string, webhookId: string): Promise<boolean> {
  const pool = await getAzureSqlPool();
  if (pool) {
    await ensurePlatformSchema(pool);
    const req = pool.request();
    req.input('userId', sql.NVarChar(128), userId);
    req.input('id', sql.NVarChar(128), webhookId);
    const res = await req.query('DELETE FROM iveo_webhooks WHERE user_id = @userId AND id = @id');
    return Number(res.rowsAffected?.[0] || 0) > 0;
  }

  const all = readStoreFile<WebhookRecord[]>('webhooks.json', []);
  const next = all.filter((w) => !(w.userId === userId && w.id === webhookId));
  if (next.length === all.length) return false;
  writeStoreFileAtomic('webhooks.json', next);
  return true;
}

export async function storeListWebhookDeliveries(
  userId: string,
  webhookId: string,
  limit = 25
): Promise<WebhookDeliveryRecord[]> {
  const safeLimit = Math.min(100, Math.max(1, Math.trunc(limit)));
  const pool = await getAzureSqlPool();
  if (pool) {
    await ensurePlatformSchema(pool);
    const req = pool.request();
    req.input('userId', sql.NVarChar(128), userId);
    req.input('webhookId', sql.NVarChar(128), webhookId);
    req.input('limit', sql.Int, safeLimit);
    const res = await req.query(`
      SELECT TOP (@limit) *
      FROM iveo_webhook_deliveries
      WHERE user_id = @userId AND webhook_id = @webhookId
      ORDER BY created_at DESC
    `);
    return (res.recordset || []).map((row: any) => ({
      id: row.id,
      webhookId: row.webhook_id,
      userId: row.user_id,
      eventType: row.event_type,
      eventId: row.event_id,
      requestBody: safeJsonParse(row.request_body_json, {}),
      responseStatus: row.response_status !== null && row.response_status !== undefined ? Number(row.response_status) : null,
      responseBody: row.response_body || null,
      attempt: Number(row.attempt || 1),
      status: row.status,
      nextRetryAt: row.next_retry_at ? new Date(row.next_retry_at).toISOString() : null,
      deliveredAt: row.delivered_at ? new Date(row.delivered_at).toISOString() : null,
      createdAt: new Date(row.created_at).toISOString(),
    }));
  }

  const all = readStoreFile<WebhookDeliveryRecord[]>('webhook_deliveries.json', []);
  return all.filter((d) => d.userId === userId && d.webhookId === webhookId).slice(0, safeLimit);
}

// Dynamic OAuth client registrations (stored separately from per-user approved clients)
export interface RegisteredOAuthApp {
  clientId: string;
  clientName: string;
  redirectUris: string[];
  createdAt: string;
}

export async function storeSaveRegisteredOAuthApp(app: RegisteredOAuthApp): Promise<RegisteredOAuthApp> {
  const pool = await getAzureSqlPool();
  if (pool) {
    await ensurePlatformSchema(pool);
    const req = pool.request();
    const clientIdHash = hashSecretToken(app.clientId);
    req.input('clientIdHash', sql.NVarChar(64), clientIdHash);
    req.input('clientId', sql.NVarChar(sql.MAX), app.clientId);
    req.input('clientName', sql.NVarChar(128), app.clientName.slice(0, 128));
    req.input('redirectUrisJson', sql.NVarChar(sql.MAX), JSON.stringify(app.redirectUris));
    req.input('createdAt', sql.DateTime2, new Date(app.createdAt));
    await req.query(`
      IF EXISTS (SELECT 1 FROM iveo_oauth_registered_apps WHERE client_id_hash = @clientIdHash)
        UPDATE iveo_oauth_registered_apps
        SET client_name = @clientName,
            redirect_uris_json = @redirectUrisJson
        WHERE client_id_hash = @clientIdHash
      ELSE
        INSERT INTO iveo_oauth_registered_apps
          (client_id_hash, client_id, client_name, redirect_uris_json, created_at)
        VALUES
          (@clientIdHash, @clientId, @clientName, @redirectUrisJson, @createdAt)
    `);
    return app;
  }

  const all = readStoreFile<Record<string, RegisteredOAuthApp>>('oauth_registered_apps.json', {});
  all[app.clientId] = app;
  writeStoreFileAtomic('oauth_registered_apps.json', all);
  return app;
}

export async function storeGetRegisteredOAuthApp(clientId: string): Promise<RegisteredOAuthApp | null> {
  const pool = await getAzureSqlPool();
  if (pool) {
    await ensurePlatformSchema(pool);
    const req = pool.request();
    req.input('clientIdHash', sql.NVarChar(64), hashSecretToken(clientId));
    const res = await req.query('SELECT TOP 1 * FROM iveo_oauth_registered_apps WHERE client_id_hash = @clientIdHash');
    const row = res.recordset?.[0];
    if (!row) return null;
    return {
      clientId: row.client_id,
      clientName: row.client_name,
      redirectUris: safeJsonParse(row.redirect_uris_json, []),
      createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
    };
  }

  const all = readStoreFile<Record<string, RegisteredOAuthApp>>('oauth_registered_apps.json', {});
  return all[clientId] || null;
}

