import { buildAuthHeaders } from './clerkTokenBridge';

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

export const MCP_CAPABILITY_LABELS: Array<{ key: McpCapability; label: string; desc: string }> = [
  { key: 'profile', label: 'Profile', desc: 'Display name, bio, handle, status, and WhatsApp' },
  { key: 'blocks', label: 'Links & blocks', desc: 'Create, edit, delete, and reorder page blocks' },
  { key: 'appearance', label: 'Appearance', desc: 'Theme, background, fonts, and button style' },
  { key: 'socials', label: 'Social icons', desc: 'Social icon links and placement' },
  { key: 'seo', label: 'SEO', desc: 'Custom title, description, and indexing visibility' },
  { key: 'analytics', label: 'Analytics', desc: 'Page views and link clicks summary' },
  { key: 'contacts', label: 'Contacts', desc: 'Submissions from contact and signup blocks' },
  { key: 'revisions', label: 'History', desc: 'View revisions and restore older versions' },
  { key: 'snapshots', label: 'Snapshots', desc: 'Create, view, and restore named checkpoints' },
];

export const API_SCOPE_OPTIONS: Array<{ key: string; label: string }> = [
  { key: 'profile:read', label: 'Read profile' },
  { key: 'profile:write', label: 'Edit profile' },
  { key: 'blocks:read', label: 'Read blocks' },
  { key: 'blocks:write', label: 'Edit blocks' },
  { key: 'appearance:read', label: 'Read appearance' },
  { key: 'appearance:write', label: 'Edit appearance' },
  { key: 'analytics:read', label: 'Read analytics' },
  { key: 'revisions:read', label: 'Read history & audit' },
  { key: 'revisions:write', label: 'Restore revisions' },
  { key: 'snapshots:read', label: 'Read snapshots' },
  { key: 'snapshots:write', label: 'Manage snapshots' },
  { key: 'webhooks:manage', label: 'Manage webhooks' },
];

export const WEBHOOK_EVENT_OPTIONS: string[] = [
  'profile.updated',
  'block.created',
  'block.updated',
  'block.deleted',
  'blocks.reordered',
  'appearance.updated',
  'revision.restored',
  'snapshot.created',
  'mcp.action_pending',
];

async function apiFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const authHeaders = await buildAuthHeaders();
  const res = await fetch(url, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...authHeaders,
      ...(init?.headers || {}),
    },
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(json?.message || json?.error_description || json?.error || `Request failed (${res.status})`);
  }
  return (json?.data !== undefined ? json.data : json) as T;
}

export const platformApi = {
  getOverview: () => apiFetch<any>('/api/mcp/overview'),
  listClients: () => apiFetch<any[]>('/api/mcp/clients'),
  updateClientPermissions: (id: string, permissions: Partial<Record<McpCapability, PermissionLevel>>) =>
    apiFetch<any>(`/api/mcp/clients/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ permissions }),
    }),
  revokeClient: (id: string) =>
    apiFetch<any>(`/api/mcp/clients/${encodeURIComponent(id)}/revoke`, { method: 'POST' }),
  listPending: (status = 'pending') =>
    apiFetch<any[]>(`/api/mcp/pending?status=${encodeURIComponent(status)}`),
  decidePending: (id: string, decision: 'approve' | 'reject') =>
    apiFetch<any>(`/api/mcp/pending/${encodeURIComponent(id)}/decide`, {
      method: 'POST',
      body: JSON.stringify({ decision }),
    }),
  listActivity: (params?: { source?: string; status?: string; limit?: number }) => {
    const qs = new URLSearchParams();
    if (params?.source) qs.set('source', params.source);
    if (params?.status) qs.set('status', params.status);
    qs.set('limit', String(params?.limit || 50));
    return apiFetch<{ items: any[]; total: number }>(`/api/mcp/activity?${qs.toString()}`);
  },
  listRevisions: () => apiFetch<{ items: any[]; total: number }>('/api/mcp/revisions?limit=30'),
  restoreRevision: (id: string) =>
    apiFetch<any>(`/api/mcp/revisions/${encodeURIComponent(id)}/restore`, { method: 'POST' }),
  listSnapshots: () => apiFetch<{ items: any[]; total: number }>('/api/mcp/snapshots?limit=30'),
  createSnapshot: (name: string, description?: string) =>
    apiFetch<any>('/api/mcp/snapshots', {
      method: 'POST',
      body: JSON.stringify({ name, description }),
    }),
  restoreSnapshot: (id: string) =>
    apiFetch<any>(`/api/mcp/snapshots/${encodeURIComponent(id)}/restore`, { method: 'POST' }),
  deleteSnapshot: (id: string) =>
    apiFetch<any>(`/api/mcp/snapshots/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  listTokens: () => apiFetch<any[]>('/api/developer/tokens'),
  createToken: (input: { name: string; scopes: string[]; expiresInDays?: number | null }) =>
    apiFetch<{ token: any; secret: string }>('/api/developer/tokens', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  revokeToken: (id: string) =>
    apiFetch<any>(`/api/developer/tokens/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  listWebhooks: () => apiFetch<any[]>('/api/developer/webhooks'),
  createWebhook: (input: { url: string; events: string[] }) =>
    apiFetch<{ webhook: any; signingSecret: string }>('/api/developer/webhooks', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  deleteWebhook: (id: string) =>
    apiFetch<any>(`/api/developer/webhooks/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  testWebhook: (id: string) =>
    apiFetch<any>(`/api/developer/webhooks/${encodeURIComponent(id)}/test`, { method: 'POST' }),
  listWebhookDeliveries: (id: string) =>
    apiFetch<any[]>(`/api/developer/webhooks/${encodeURIComponent(id)}/deliveries`),
  getNotificationPrefs: () => apiFetch<any>('/api/developer/notifications'),
  updateNotificationPrefs: (patch: any) =>
    apiFetch<any>('/api/developer/notifications', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  authorizeOAuth: (body: {
    client_id: string;
    client_name?: string;
    redirect_uri: string;
    scope?: string;
    code_challenge: string;
    code_challenge_method: string;
    permissions: Record<McpCapability, PermissionLevel>;
  }) =>
    apiFetch<{ code: string; redirectUrl: string }>('/oauth/authorize', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  getOAuthClientInfo: async (clientId: string, redirectUri?: string) => {
    const qs = new URLSearchParams({ client_id: clientId });
    if (redirectUri) qs.set('redirect_uri', redirectUri);
    const res = await fetch(`/oauth/client-info?${qs.toString()}`);
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json?.message || 'Invalid OAuth client');
    return json.data as { clientId: string; clientName: string; redirectUris: string[]; registered: boolean };
  },
  getOpenApiSpec: async () => {
    const res = await fetch('/api/developer/openapi.json');
    if (!res.ok) throw new Error('Could not load OpenAPI specification');
    return res.json();
  },
};
