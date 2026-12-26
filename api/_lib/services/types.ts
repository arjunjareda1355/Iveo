export type ChangeSource = 'dashboard' | 'mcp' | 'api' | 'oauth' | 'restore' | 'snapshot' | 'system';

export type PermissionLevel = 'off' | 'read' | 'ask' | 'allow';

export type McpCapability =
  | 'profile'
  | 'blocks'
  | 'appearance'
  | 'socials'
  | 'seo'
  | 'analytics'
  | 'contacts'
  | 'revisions'
  | 'snapshots';

export const ALL_MCP_CAPABILITIES: readonly McpCapability[] = [
  'profile',
  'blocks',
  'appearance',
  'socials',
  'seo',
  'analytics',
  'contacts',
  'revisions',
  'snapshots',
] as const;

export const DEFAULT_MCP_PERMISSIONS: Record<McpCapability, PermissionLevel> = {
  profile: 'ask',
  blocks: 'ask',
  appearance: 'ask',
  socials: 'ask',
  seo: 'read',
  analytics: 'read',
  contacts: 'off',
  revisions: 'read',
  snapshots: 'ask',
};

export const VALID_BLOCK_KINDS: readonly string[] = [
  'link',
  'header',
  'divider',
  'embed',
  'signup',
  'tip_jar',
  'faq',
  'vcard',
  'coffee',
  'instagram',
  'youtube',
  'product',
  'booking',
  'countdown',
  'promo',
  'location',
  'download',
  'bluesky',
] as const;

export const ALL_API_SCOPES: readonly string[] = [
  'profile:read',
  'profile:write',
  'blocks:read',
  'blocks:write',
  'appearance:read',
  'appearance:write',
  'analytics:read',
  'contacts:read',
  'revisions:read',
  'revisions:write',
  'snapshots:read',
  'snapshots:write',
  'webhooks:manage',
] as const;

export const ALL_WEBHOOK_EVENTS: readonly string[] = [
  'profile.updated',
  'block.created',
  'block.updated',
  'block.deleted',
  'blocks.reordered',
  'appearance.updated',
  'revision.restored',
  'snapshot.created',
  'contact.created',
  'mcp.action_pending',
] as const;

export interface ServiceActorContext {
  userId: string;
  email: string | null;
  emailVerified: boolean;
  source: ChangeSource;
  actorId: string;
  actorLabel: string;
  scopes?: string[];
  clientId?: string | null;
  tokenId?: string | null;
}

export type ServiceErrorCode =
  | 'unauthorized'
  | 'forbidden'
  | 'not_found'
  | 'validation_error'
  | 'conflict'
  | 'storage_error';

export type ServiceResult<T> =
  | { ok: true; data: T; revisionId?: string | null }
  | { ok: false; status: number; error: ServiceErrorCode; message: string; details?: Record<string, unknown> };

export interface PageSnapshot {
  username: string;
  capturedAt: string;
  profile: Record<string, any> | null;
  blocks: Record<string, any>[];
  appearance: Record<string, any> | null;
}

export interface RevisionDiffSummary {
  profileFields: string[];
  appearanceFields: string[];
  addedBlockIds: string[];
  removedBlockIds: string[];
  updatedBlockIds: string[];
  reordered: boolean;
}

export interface RevisionRecord {
  id: string;
  userId: string;
  username: string;
  versionNumber: number;
  source: ChangeSource;
  actorId: string;
  actorLabel: string;
  summary: string;
  diff: RevisionDiffSummary;
  snapshot?: PageSnapshot;
  restoredFromId: string | null;
  createdAt: string;
}

export type AuditTargetType =
  | 'profile'
  | 'block'
  | 'appearance'
  | 'revision'
  | 'mcp_client'
  | 'api_token'
  | 'webhook'
  | 'snapshot'
  | 'oauth'
  | 'notification_prefs';

export type AuditStatus = 'success' | 'pending_review' | 'denied' | 'failed';

export interface AuditLogEntry {
  id: string;
  userId: string;
  username: string;
  source: ChangeSource;
  actorId: string;
  actorLabel: string;
  action: string;
  targetType: AuditTargetType;
  targetId: string | null;
  status: AuditStatus;
  revisionId: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface McpClientRecord {
  id: string;
  userId: string;
  username: string;
  clientId: string;
  clientName: string;
  redirectUris: string[];
  status: 'active' | 'revoked';
  permissions: Record<McpCapability, PermissionLevel>;
  lastUsedAt: string | null;
  createdAt: string;
  revokedAt: string | null;
}

export interface OAuthTokenRecord {
  id: string;
  userId: string;
  username: string;
  clientId: string;
  tokenType: 'auth_code' | 'access' | 'refresh';
  tokenHash: string;
  scope: string;
  codeChallenge: string | null;
  codeChallengeMethod: string | null;
  redirectUri: string | null;
  expiresAt: string;
  consumedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

export interface PendingActionRecord {
  id: string;
  userId: string;
  username: string;
  clientId: string;
  clientName: string;
  toolName: string;
  capability: McpCapability;
  summary: string;
  payload: Record<string, unknown>;
  preview: Record<string, unknown> | null;
  status: 'pending' | 'approved' | 'rejected' | 'expired';
  decidedAt: string | null;
  createdAt: string;
  expiresAt: string;
}

export interface ApiTokenRecord {
  id: string;
  userId: string;
  username: string;
  name: string;
  tokenPrefix: string;
  tokenLast4: string;
  tokenHash: string;
  scopes: string[];
  status: 'active' | 'revoked';
  lastUsedAt: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

export interface WebhookRecord {
  id: string;
  userId: string;
  username: string;
  url: string;
  events: string[];
  secretCiphertext: string;
  status: 'active' | 'paused' | 'disabled';
  failureCount: number;
  lastDeliveryAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface WebhookDeliveryRecord {
  id: string;
  webhookId: string;
  userId: string;
  eventType: string;
  eventId: string;
  requestBody: Record<string, unknown>;
  responseStatus: number | null;
  responseBody: string | null;
  attempt: number;
  status: 'pending' | 'delivered' | 'failed';
  nextRetryAt: string | null;
  deliveredAt: string | null;
  createdAt: string;
}

export interface SnapshotRecord {
  id: string;
  userId: string;
  username: string;
  name: string;
  description: string | null;
  snapshot?: PageSnapshot;
  revisionId: string | null;
  source: ChangeSource;
  createdAt: string;
}

export interface NotificationPrefsRecord {
  userId: string;
  username: string;
  email: string | null;
  digestFrequency: 'off' | 'daily' | 'weekly';
  notifyPendingApprovals: boolean;
  notifyApiErrors: boolean;
  notifyWebhookFailures: boolean;
  lastDigestSentAt: string | null;
  updatedAt: string;
}

export interface PaginatedResult<T> {
  items: T[];
  total: number;
  limit: number;
  offset: number;
  hasMore: boolean;
}
