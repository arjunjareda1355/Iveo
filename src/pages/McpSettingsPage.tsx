import React, { useCallback, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  ArrowLeft,
  Bot,
  Check,
  Clock,
  Copy,
  History,
  KeyRound,
  Loader2,
  Plus,
  RotateCcw,
  Send,
  ShieldCheck,
  Trash2,
  Webhook,
  X,
  ExternalLink,
  Bell,
} from 'lucide-react';
import { Card } from '../components/ui/Card';
import { Button } from '../components/ui/Button';
import { useToast } from '../components/ui/Toast';
import { useIveoSession } from '../auth/useIvioSession';
import {
  API_SCOPE_OPTIONS,
  MCP_CAPABILITY_LABELS,
  WEBHOOK_EVENT_OPTIONS,
  platformApi,
  type McpCapability,
  type PermissionLevel,
} from '../lib/platformApi';

type TabKey = 'assistants' | 'review' | 'activity' | 'history' | 'api';

const PERMISSION_OPTIONS: Array<{ value: PermissionLevel; label: string }> = [
  { value: 'off', label: 'Off' },
  { value: 'read', label: 'Read' },
  { value: 'ask', label: 'Ask' },
  { value: 'allow', label: 'Allow' },
];

export default function McpSettingsPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const { showToast } = useToast();
  const session = useIveoSession();
  const activeTab = (searchParams.get('tab') as TabKey) || 'assistants';

  const setTab = (tab: TabKey) => {
    const next = new URLSearchParams(searchParams);
    next.set('tab', tab);
    setSearchParams(next, { replace: true });
  };

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [overview, setOverview] = useState<any>(null);
  const [clients, setClients] = useState<any[]>([]);
  const [pending, setPending] = useState<any[]>([]);
  const [activity, setActivity] = useState<any[]>([]);
  const [activitySource, setActivitySource] = useState('');
  const [revisions, setRevisions] = useState<any[]>([]);
  const [snapshots, setSnapshots] = useState<any[]>([]);
  const [tokens, setTokens] = useState<any[]>([]);
  const [webhooks, setWebhooks] = useState<any[]>([]);
  const [notifPrefs, setNotifPrefs] = useState<any>(null);

  // Forms & one-time secrets
  const [snapName, setSnapName] = useState('');
  const [snapDesc, setSnapDesc] = useState('');
  const [creatingSnap, setCreatingSnap] = useState(false);

  const [tokName, setTokName] = useState('');
  const [tokScopes, setTokScopes] = useState<string[]>(['profile:read', 'blocks:read', 'blocks:write']);
  const [tokDays, setTokDays] = useState<string>('90');
  const [newTokenSecret, setNewTokenSecret] = useState<string | null>(null);
  const [creatingToken, setCreatingToken] = useState(false);

  const [whUrl, setWhUrl] = useState('');
  const [whEvents, setWhEvents] = useState<string[]>(['block.created', 'block.updated', 'profile.updated']);
  const [newWhSecret, setNewWhSecret] = useState<string | null>(null);
  const [creatingWh, setCreatingWh] = useState(false);
  const [deliveriesByHook, setDeliveriesByHook] = useState<Record<string, any[]>>({});

  const loadAll = useCallback(async () => {
    if (!session.isLoaded) return;
    if (!session.isSignedIn) {
      setLoading(false);
      setError(null);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const [ov, cls, pnd, act, revs, snaps, toks, whs, np] = await Promise.all([
        platformApi.getOverview(),
        platformApi.listClients(),
        platformApi.listPending('pending'),
        platformApi.listActivity({ source: activitySource || undefined, limit: 50 }),
        platformApi.listRevisions(),
        platformApi.listSnapshots(),
        platformApi.listTokens(),
        platformApi.listWebhooks(),
        platformApi.getNotificationPrefs(),
      ]);
      setOverview(ov);
      setClients(cls || []);
      setPending(pnd || []);
      setActivity(act?.items || []);
      setRevisions(revs?.items || []);
      setSnapshots(snaps?.items || []);
      setTokens(toks || []);
      setWebhooks(whs || []);
      setNotifPrefs(np);
    } catch (err: any) {
      setError(err?.message || 'Could not load AI assistant and API settings.');
    } finally {
      setLoading(false);
    }
  }, [activitySource, session.isLoaded, session.isSignedIn, session.userId]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const copyText = async (value: string, label = 'Copied') => {
    try {
      await navigator.clipboard.writeText(value);
      showToast(label);
    } catch {
      showToast('Copy failed');
    }
  };

  const handlePermissionChange = async (clientId: string, cap: McpCapability, level: PermissionLevel) => {
    try {
      const updated = await platformApi.updateClientPermissions(clientId, { [cap]: level });
      setClients((prev) => prev.map((c) => (c.id === clientId ? updated : c)));
      showToast('Permission updated');
    } catch (err: any) {
      showToast(err?.message || 'Update failed');
    }
  };

  const handleRevokeClient = async (id: string) => {
    try {
      await platformApi.revokeClient(id);
      showToast('Assistant disconnected');
      await loadAll();
    } catch (err: any) {
      showToast(err?.message || 'Failed to revoke');
    }
  };

  const handleDecidePending = async (id: string, decision: 'approve' | 'reject') => {
    try {
      await platformApi.decidePending(id, decision);
      showToast(decision === 'approve' ? 'Action approved & applied' : 'Action rejected');
      await loadAll();
    } catch (err: any) {
      showToast(err?.message || 'Could not process action');
    }
  };

  const handleRestoreRevision = async (id: string) => {
    try {
      await platformApi.restoreRevision(id);
      showToast('Page restored');
      await loadAll();
    } catch (err: any) {
      showToast(err?.message || 'Restore failed');
    }
  };

  const handleCreateSnapshot = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!snapName.trim()) return;
    setCreatingSnap(true);
    try {
      await platformApi.createSnapshot(snapName.trim(), snapDesc.trim() || undefined);
      setSnapName('');
      setSnapDesc('');
      showToast('Snapshot saved');
      await loadAll();
    } catch (err: any) {
      showToast(err?.message || 'Could not create snapshot');
    } finally {
      setCreatingSnap(false);
    }
  };

  const handleRestoreSnapshot = async (id: string) => {
    try {
      await platformApi.restoreSnapshot(id);
      showToast('Snapshot restored');
      await loadAll();
    } catch (err: any) {
      showToast(err?.message || 'Restore failed');
    }
  };

  const handleDeleteSnapshot = async (id: string) => {
    try {
      await platformApi.deleteSnapshot(id);
      showToast('Snapshot deleted');
      await loadAll();
    } catch (err: any) {
      showToast(err?.message || 'Delete failed');
    }
  };

  const handleCreateToken = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!tokName.trim() || tokScopes.length === 0) return;
    setCreatingToken(true);
    setNewTokenSecret(null);
    try {
      const expiresInDays = tokDays === 'never' ? null : Number(tokDays);
      const res = await platformApi.createToken({ name: tokName.trim(), scopes: tokScopes, expiresInDays });
      setNewTokenSecret(res.secret);
      setTokName('');
      showToast('API token created — copy it now');
      await loadAll();
    } catch (err: any) {
      showToast(err?.message || 'Could not create token');
    } finally {
      setCreatingToken(false);
    }
  };

  const handleRevokeToken = async (id: string) => {
    try {
      await platformApi.revokeToken(id);
      showToast('Token revoked');
      await loadAll();
    } catch (err: any) {
      showToast(err?.message || 'Failed to revoke token');
    }
  };

  const handleCreateWebhook = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!whUrl.trim() || whEvents.length === 0) return;
    setCreatingWh(true);
    setNewWhSecret(null);
    try {
      const res = await platformApi.createWebhook({ url: whUrl.trim(), events: whEvents });
      setNewWhSecret(res.signingSecret);
      setWhUrl('');
      showToast('Webhook created — copy the signing secret');
      await loadAll();
    } catch (err: any) {
      showToast(err?.message || 'Could not create webhook');
    } finally {
      setCreatingWh(false);
    }
  };

  const handleTestWebhook = async (id: string) => {
    try {
      const del = await platformApi.testWebhook(id);
      showToast(del.status === 'delivered' ? `Test delivered (${del.responseStatus})` : 'Test delivery failed');
      const list = await platformApi.listWebhookDeliveries(id);
      setDeliveriesByHook((prev) => ({ ...prev, [id]: list }));
    } catch (err: any) {
      showToast(err?.message || 'Test failed');
    }
  };

  const handleLoadDeliveries = async (id: string) => {
    try {
      const list = await platformApi.listWebhookDeliveries(id);
      setDeliveriesByHook((prev) => ({ ...prev, [id]: list }));
    } catch (err: any) {
      showToast(err?.message || 'Failed to load deliveries');
    }
  };

  const handleDeleteWebhook = async (id: string) => {
    try {
      await platformApi.deleteWebhook(id);
      showToast('Webhook deleted');
      await loadAll();
    } catch (err: any) {
      showToast(err?.message || 'Delete failed');
    }
  };

  const handleSaveNotifPrefs = async (patch: any) => {
    try {
      const updated = await platformApi.updateNotificationPrefs(patch);
      setNotifPrefs(updated);
      showToast('Preferences saved');
    } catch (err: any) {
      showToast(err?.message || 'Could not save preferences');
    }
  };

  const toggleInList = (list: string[], val: string, setter: (next: string[]) => void) => {
    setter(list.includes(val) ? list.filter((x) => x !== val) : [...list, val]);
  };

  return (
    <div className="min-h-screen bg-bg text-ink px-4 py-6 sm:px-8 sm:py-8">
      <div className="max-w-[920px] mx-auto flex flex-col gap-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <Link
              to="/dashboard/settings"
              className="inline-flex items-center gap-1.5 text-[13px] text-muted hover:text-ink mb-2"
            >
              <ArrowLeft size={14} />
              <span>Back to Settings</span>
            </Link>
            <h1 className="text-[22px] sm:text-[26px] font-semibold tracking-tight">
              AI assistants &amp; Developer API
            </h1>
            <p className="mt-1 text-[14px] text-muted">
              Connect AI tools via MCP, review proposed edits, restore history, and manage API tokens and webhooks. Free for every account.
            </p>
          </div>
          <Button as={Link} to="/developers" variant="secondary" size="sm" className="self-start shrink-0 gap-1.5">
            <span>API Docs</span>
            <ExternalLink size={13} />
          </Button>
        </div>

        {/* Summary strip */}
        {overview && (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <Card className="p-4">
              <div className="text-[12px] text-muted">Connected assistants</div>
              <div className="mt-1 text-[20px] font-semibold">{overview.activeClients}</div>
            </Card>
            <Card className="p-4">
              <div className="text-[12px] text-muted">Pending review</div>
              <div className="mt-1 text-[20px] font-semibold">{overview.pendingCount}</div>
            </Card>
            <Card className="p-4">
              <div className="text-[12px] text-muted">Active API tokens</div>
              <div className="mt-1 text-[20px] font-semibold">{overview.activeTokens}</div>
            </Card>
            <Card className="p-4">
              <div className="text-[12px] text-muted">Saved revisions</div>
              <div className="mt-1 text-[20px] font-semibold">{overview.revisionCount}</div>
            </Card>
          </div>
        )}

        {/* Tabs */}
        <div className="flex flex-wrap gap-1 border-b border-divider pb-2">
          {([
            ['assistants', 'Assistants', Bot],
            ['review', `Review${pending.length ? ` (${pending.length})` : ''}`, ShieldCheck],
            ['activity', 'Activity', Clock],
            ['history', 'History & Snapshots', History],
            ['api', 'API & Webhooks', KeyRound],
          ] as Array<[TabKey, string, any]>).map(([key, label, Icon]) => (
            <button
              key={key}
              type="button"
              onClick={() => setTab(key)}
              className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-[10px] text-[13px] font-medium transition-colors cursor-pointer ${
                activeTab === key
                  ? 'bg-ink text-bg'
                  : 'text-muted hover:text-ink hover:bg-surface-2'
              }`}
            >
              <Icon size={14} />
              <span>{label}</span>
            </button>
          ))}
        </div>

        {!session.isLoaded || loading ? (
          <div className="py-12 flex items-center justify-center text-muted gap-2 text-[14px]">
            <Loader2 size={16} className="animate-spin" />
            <span>Loading settings…</span>
          </div>
        ) : !session.isSignedIn ? (
          <Card className="p-6 flex flex-col items-start gap-3">
            <h2 className="text-[16px] font-semibold">Sign in required</h2>
            <p className="text-[14px] text-muted">
              Sign in with your Iveo account to manage connected AI assistants, review queue, API tokens, and webhooks.
            </p>
            <Button as={Link} to="/login" size="sm">
              Sign in
            </Button>
          </Card>
        ) : error ? (
          <Card className="p-5 border-red-200 bg-red-50/40">
            <p className="text-[14px] text-red-700">{error}</p>
            <Button variant="secondary" size="sm" className="mt-3" onClick={loadAll}>
              Retry
            </Button>
          </Card>
        ) : (
          <>
            {/* ASSISTANTS */}
            {activeTab === 'assistants' && (
              <div className="flex flex-col gap-5">
                <Card className="p-5 flex flex-col gap-3">
                  <h2 className="text-[16px] font-semibold">MCP Server URL</h2>
                  <p className="text-[13px] text-muted">
                    Add this endpoint to Claude, ChatGPT, Cursor, or any MCP-compatible assistant. Authentication uses OAuth 2.1 with PKCE.
                  </p>
                  <div className="flex items-center gap-2">
                    <code className="flex-1 min-w-0 truncate px-3 py-2.5 rounded-[10px] bg-surface-2 border border-border font-mono text-[13px]">
                      {overview?.mcpUrl || `${window.location.origin}/mcp`}
                    </code>
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => copyText(overview?.mcpUrl || `${window.location.origin}/mcp`, 'MCP URL copied')}
                    >
                      <Copy size={14} className="mr-1.5" />
                      Copy
                    </Button>
                  </div>
                </Card>

                {clients.length === 0 ? (
                  <Card className="p-8 text-center">
                    <Bot size={28} className="mx-auto text-muted mb-3" />
                    <h3 className="text-[15px] font-semibold">No assistants connected yet</h3>
                    <p className="mt-1 text-[13px] text-muted max-w-md mx-auto">
                      When you connect an AI tool using your MCP Server URL above, it will appear here so you can control exactly what it can read, ask, or edit.
                    </p>
                  </Card>
                ) : (
                  clients.map((client) => (
                    <Card key={client.id} className="p-5 flex flex-col gap-4">
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                        <div>
                          <div className="flex items-center gap-2">
                            <h3 className="text-[15px] font-semibold">{client.clientName}</h3>
                            <span
                              className={`text-[11px] font-medium px-2 py-0.5 rounded-full border ${
                                client.status === 'active'
                                  ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                  : 'bg-surface-2 text-muted border-border'
                              }`}
                            >
                              {client.status === 'active' ? 'Active' : 'Revoked'}
                            </span>
                          </div>
                          <p className="text-[12px] text-muted mt-0.5">
                            Connected {new Date(client.createdAt).toLocaleDateString()}
                            {client.lastUsedAt ? ` · Last used ${new Date(client.lastUsedAt).toLocaleString()}` : ''}
                          </p>
                        </div>
                        {client.status === 'active' && (
                          <Button variant="destructive" size="sm" onClick={() => handleRevokeClient(client.id)}>
                            Disconnect
                          </Button>
                        )}
                      </div>

                      {client.status === 'active' && (
                        <div className="divide-y divide-divider border border-border rounded-[12px] overflow-hidden">
                          {MCP_CAPABILITY_LABELS.map((cap) => {
                            const current = (client.permissions?.[cap.key] || 'off') as PermissionLevel;
                            return (
                              <div
                                key={cap.key}
                                className="px-3.5 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 bg-surface"
                              >
                                <div>
                                  <div className="text-[13px] font-medium">{cap.label}</div>
                                  <div className="text-[12px] text-muted">{cap.desc}</div>
                                </div>
                                <div className="inline-flex rounded-[8px] border border-border overflow-hidden shrink-0">
                                  {PERMISSION_OPTIONS.map((opt) => (
                                    <button
                                      key={opt.value}
                                      type="button"
                                      onClick={() => handlePermissionChange(client.id, cap.key, opt.value)}
                                      className={`px-2.5 py-1 text-[12px] font-medium transition-colors cursor-pointer ${
                                        current === opt.value
                                          ? 'bg-ink text-bg'
                                          : 'bg-surface text-muted hover:text-ink'
                                      }`}
                                    >
                                      {opt.label}
                                    </button>
                                  ))}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </Card>
                  ))
                )}
              </div>
            )}

            {/* REVIEW QUEUE */}
            {activeTab === 'review' && (
              <div className="flex flex-col gap-3">
                {pending.length === 0 ? (
                  <Card className="p-8 text-center">
                    <ShieldCheck size={28} className="mx-auto text-muted mb-3" />
                    <h3 className="text-[15px] font-semibold">Nothing waiting for review</h3>
                    <p className="mt-1 text-[13px] text-muted">
                      Actions from AI assistants with permission set to &ldquo;Ask&rdquo; appear here before touching your live page.
                    </p>
                  </Card>
                ) : (
                  pending.map((item) => (
                    <Card key={item.id} className="p-5 flex flex-col gap-3">
                      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                        <div>
                          <div className="text-[14px] font-semibold">{item.summary}</div>
                          <div className="text-[12px] text-muted mt-0.5">
                            {item.clientName} · {item.toolName} · {new Date(item.createdAt).toLocaleString()}
                          </div>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <Button variant="secondary" size="sm" onClick={() => handleDecidePending(item.id, 'reject')}>
                            <X size={14} className="mr-1" />
                            Reject
                          </Button>
                          <Button variant="primary" size="sm" onClick={() => handleDecidePending(item.id, 'approve')}>
                            <Check size={14} className="mr-1" />
                            Approve
                          </Button>
                        </div>
                      </div>
                      <pre className="p-3 rounded-[10px] bg-surface-2 border border-border text-[12px] font-mono overflow-x-auto">
                        {JSON.stringify(item.payload, null, 2)}
                      </pre>
                    </Card>
                  ))
                )}
              </div>
            )}

            {/* ACTIVITY LOG */}
            {activeTab === 'activity' && (
              <div className="flex flex-col gap-4">
                <div className="flex items-center gap-2">
                  <select
                    value={activitySource}
                    onChange={(e) => setActivitySource(e.target.value)}
                    className="h-9 px-3 rounded-[10px] bg-surface border border-border text-[13px]"
                  >
                    <option value="">All sources</option>
                    <option value="dashboard">Dashboard</option>
                    <option value="mcp">AI assistant (MCP)</option>
                    <option value="api">API token</option>
                    <option value="oauth">OAuth</option>
                    <option value="restore">Restore</option>
                  </select>
                </div>
                <Card className="p-0 overflow-hidden">
                  {activity.length === 0 ? (
                    <div className="p-8 text-center text-[13px] text-muted">No activity recorded yet.</div>
                  ) : (
                    <div className="divide-y divide-divider">
                      {activity.map((entry) => (
                        <div key={entry.id} className="px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                          <div className="min-w-0">
                            <div className="text-[13px] font-medium truncate">
                              {entry.metadata?.summary || entry.action}
                            </div>
                            <div className="text-[12px] text-muted">
                              {entry.actorLabel} ({entry.source}) · {entry.action} · {new Date(entry.createdAt).toLocaleString()}
                            </div>
                          </div>
                          <span
                            className={`text-[11px] font-medium px-2 py-0.5 rounded-full border shrink-0 self-start sm:self-center ${
                              entry.status === 'success'
                                ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                : entry.status === 'pending_review'
                                  ? 'bg-amber-50 text-amber-700 border-amber-200'
                                  : 'bg-red-50 text-red-700 border-red-200'
                            }`}
                          >
                            {entry.status}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </Card>
              </div>
            )}

            {/* HISTORY & SNAPSHOTS */}
            {activeTab === 'history' && (
              <div className="flex flex-col gap-5">
                <Card className="p-5">
                  <h2 className="text-[16px] font-semibold">Named snapshots</h2>
                  <p className="text-[13px] text-muted mt-0.5">
                    Save a permanent checkpoint before making big updates.
                  </p>
                  <form onSubmit={handleCreateSnapshot} className="mt-3 flex flex-col sm:flex-row gap-2">
                    <input
                      type="text"
                      value={snapName}
                      onChange={(e) => setSnapName(e.target.value)}
                      placeholder="Snapshot name (e.g. Launch page)"
                      className="flex-1 h-10 px-3 rounded-[10px] bg-surface border border-border text-[13px]"
                    />
                    <input
                      type="text"
                      value={snapDesc}
                      onChange={(e) => setSnapDesc(e.target.value)}
                      placeholder="Optional note"
                      className="flex-1 h-10 px-3 rounded-[10px] bg-surface border border-border text-[13px]"
                    />
                    <Button type="submit" variant="primary" size="sm" disabled={creatingSnap || !snapName.trim()}>
                      <Plus size={14} className="mr-1" />
                      Save
                    </Button>
                  </form>
                  {snapshots.length > 0 && (
                    <div className="mt-4 divide-y divide-divider border border-border rounded-[10px] overflow-hidden">
                      {snapshots.map((s) => (
                        <div key={s.id} className="px-3.5 py-2.5 flex items-center justify-between gap-2 bg-surface">
                          <div className="min-w-0">
                            <div className="text-[13px] font-medium truncate">{s.name}</div>
                            <div className="text-[12px] text-muted truncate">
                              {s.description ? `${s.description} · ` : ''}
                              {new Date(s.createdAt).toLocaleString()}
                            </div>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <Button variant="secondary" size="sm" onClick={() => handleRestoreSnapshot(s.id)}>
                              <RotateCcw size={13} className="mr-1" />
                              Restore
                            </Button>
                            <Button variant="destructive" size="sm" onClick={() => handleDeleteSnapshot(s.id)}>
                              <Trash2 size={13} />
                            </Button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </Card>

                <Card className="p-0 overflow-hidden">
                  <div className="px-5 py-4 border-b border-divider">
                    <h2 className="text-[16px] font-semibold">Page revisions</h2>
                    <p className="text-[13px] text-muted mt-0.5">Restore any previous state with one click.</p>
                  </div>
                  {revisions.length === 0 ? (
                    <div className="p-8 text-center text-[13px] text-muted">No revisions saved yet.</div>
                  ) : (
                    <div className="divide-y divide-divider">
                      {revisions.map((r) => (
                        <div key={r.id} className="px-5 py-3 flex items-center justify-between gap-3">
                          <div className="min-w-0">
                            <div className="text-[13px] font-medium truncate">
                              v{r.versionNumber} · {r.summary}
                            </div>
                            <div className="text-[12px] text-muted">
                              {r.actorLabel} ({r.source}) · {new Date(r.createdAt).toLocaleString()}
                            </div>
                          </div>
                          <Button variant="secondary" size="sm" onClick={() => handleRestoreRevision(r.id)}>
                            <RotateCcw size={13} className="mr-1" />
                            Undo to this
                          </Button>
                        </div>
                      ))}
                    </div>
                  )}
                </Card>
              </div>
            )}

            {/* API TOKENS, WEBHOOKS & NOTIFICATIONS */}
            {activeTab === 'api' && (
              <div className="flex flex-col gap-5">
                {/* Tokens */}
                <Card className="p-5 flex flex-col gap-4">
                  <div>
                    <h2 className="text-[16px] font-semibold">API tokens</h2>
                    <p className="text-[13px] text-muted mt-0.5">
                      Use with <code className="font-mono text-[12px]">{overview?.apiBaseUrl || `${window.location.origin}/api/v1`}</code>. Tokens are hashed and shown only once.
                    </p>
                  </div>
                  <form onSubmit={handleCreateToken} className="flex flex-col gap-3 p-4 rounded-[12px] bg-surface-2/60 border border-border">
                    <div className="flex flex-col sm:flex-row gap-2">
                      <input
                        type="text"
                        value={tokName}
                        onChange={(e) => setTokName(e.target.value)}
                        placeholder="Token name (e.g. Portfolio sync)"
                        className="flex-1 h-10 px-3 rounded-[10px] bg-surface border border-border text-[13px]"
                      />
                      <select
                        value={tokDays}
                        onChange={(e) => setTokDays(e.target.value)}
                        className="h-10 px-3 rounded-[10px] bg-surface border border-border text-[13px]"
                      >
                        <option value="30">Expires in 30 days</option>
                        <option value="90">Expires in 90 days</option>
                        <option value="365">Expires in 1 year</option>
                        <option value="never">Never expires</option>
                      </select>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {API_SCOPE_OPTIONS.map((sc) => {
                        const checked = tokScopes.includes(sc.key);
                        return (
                          <button
                            key={sc.key}
                            type="button"
                            onClick={() => toggleInList(tokScopes, sc.key, setTokScopes)}
                            className={`px-2.5 py-1 rounded-[8px] border text-[12px] font-medium cursor-pointer transition-colors ${
                              checked
                                ? 'bg-ink text-bg border-ink'
                                : 'bg-surface text-muted border-border hover:text-ink'
                            }`}
                          >
                            {sc.label}
                          </button>
                        );
                      })}
                    </div>
                    <div className="flex justify-end">
                      <Button type="submit" variant="primary" size="sm" disabled={creatingToken || !tokName.trim() || tokScopes.length === 0}>
                        Create token
                      </Button>
                    </div>
                  </form>

                  {newTokenSecret && (
                    <div className="p-3.5 rounded-[10px] bg-emerald-50 border border-emerald-200 flex flex-col gap-2">
                      <div className="text-[12px] font-semibold text-emerald-900">
                        Copy your new API token — it will not be shown again
                      </div>
                      <div className="flex items-center gap-2">
                        <code className="flex-1 min-w-0 truncate font-mono text-[12px] bg-white px-2.5 py-1.5 rounded border border-emerald-200">
                          {newTokenSecret}
                        </code>
                        <Button size="sm" variant="secondary" onClick={() => copyText(newTokenSecret, 'Token copied')}>
                          <Copy size={13} className="mr-1" />
                          Copy
                        </Button>
                      </div>
                    </div>
                  )}

                  {tokens.length > 0 && (
                    <div className="divide-y divide-divider border border-border rounded-[10px] overflow-hidden">
                      {tokens.map((t) => (
                        <div key={t.id} className="px-3.5 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 bg-surface">
                          <div>
                            <div className="text-[13px] font-medium">
                              {t.name}{' '}
                              <span className="font-mono text-[12px] text-muted">({t.tokenPrefix}…{t.tokenLast4})</span>
                            </div>
                            <div className="text-[12px] text-muted">
                              {t.scopes.join(', ')} · {t.status}
                            </div>
                          </div>
                          {t.status === 'active' && (
                            <Button variant="destructive" size="sm" onClick={() => handleRevokeToken(t.id)}>
                              Revoke
                            </Button>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </Card>

                {/* Webhooks */}
                <Card className="p-5 flex flex-col gap-4">
                  <div className="flex items-center gap-2">
                    <Webhook size={18} />
                    <h2 className="text-[16px] font-semibold">Webhooks</h2>
                  </div>
                  <form onSubmit={handleCreateWebhook} className="flex flex-col gap-3 p-4 rounded-[12px] bg-surface-2/60 border border-border">
                    <input
                      type="url"
                      value={whUrl}
                      onChange={(e) => setWhUrl(e.target.value)}
                      placeholder="https://example.com/webhooks/iveo"
                      className="h-10 px-3 rounded-[10px] bg-surface border border-border text-[13px]"
                    />
                    <div className="flex flex-wrap gap-2">
                      {WEBHOOK_EVENT_OPTIONS.map((ev) => {
                        const checked = whEvents.includes(ev);
                        return (
                          <button
                            key={ev}
                            type="button"
                            onClick={() => toggleInList(whEvents, ev, setWhEvents)}
                            className={`px-2.5 py-1 rounded-[8px] border text-[12px] font-mono cursor-pointer transition-colors ${
                              checked
                                ? 'bg-ink text-bg border-ink'
                                : 'bg-surface text-muted border-border hover:text-ink'
                            }`}
                          >
                            {ev}
                          </button>
                        );
                      })}
                    </div>
                    <div className="flex justify-end">
                      <Button type="submit" variant="primary" size="sm" disabled={creatingWh || !whUrl.trim() || whEvents.length === 0}>
                        Add webhook
                      </Button>
                    </div>
                  </form>

                  {newWhSecret && (
                    <div className="p-3.5 rounded-[10px] bg-emerald-50 border border-emerald-200 flex flex-col gap-2">
                      <div className="text-[12px] font-semibold text-emerald-900">
                        Signing secret (verify X-Iveo-Signature HMAC-SHA256)
                      </div>
                      <div className="flex items-center gap-2">
                        <code className="flex-1 min-w-0 truncate font-mono text-[12px] bg-white px-2.5 py-1.5 rounded border border-emerald-200">
                          {newWhSecret}
                        </code>
                        <Button size="sm" variant="secondary" onClick={() => copyText(newWhSecret, 'Secret copied')}>
                          <Copy size={13} className="mr-1" />
                          Copy
                        </Button>
                      </div>
                    </div>
                  )}

                  {webhooks.length > 0 && (
                    <div className="flex flex-col gap-3">
                      {webhooks.map((wh) => (
                        <div key={wh.id} className="p-3.5 border border-border rounded-[10px] bg-surface flex flex-col gap-2">
                          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                            <div className="min-w-0">
                              <div className="font-mono text-[13px] truncate">{wh.url}</div>
                              <div className="text-[12px] text-muted">
                                {wh.events.join(', ')} · {wh.status}
                                {wh.failureCount > 0 ? ` (${wh.failureCount} failures)` : ''}
                              </div>
                            </div>
                            <div className="flex items-center gap-1.5 shrink-0">
                              <Button variant="secondary" size="sm" onClick={() => handleTestWebhook(wh.id)}>
                                <Send size={13} className="mr-1" />
                                Test
                              </Button>
                              <Button variant="secondary" size="sm" onClick={() => handleLoadDeliveries(wh.id)}>
                                Log
                              </Button>
                              <Button variant="destructive" size="sm" onClick={() => handleDeleteWebhook(wh.id)}>
                                <Trash2 size={13} />
                              </Button>
                            </div>
                          </div>
                          {deliveriesByHook[wh.id] && (
                            <div className="border-t border-divider pt-2 text-[12px] flex flex-col gap-1">
                              {deliveriesByHook[wh.id].length === 0 ? (
                                <span className="text-muted">No deliveries yet.</span>
                              ) : (
                                deliveriesByHook[wh.id].map((d) => (
                                  <div key={d.id} className="flex items-center justify-between gap-2">
                                    <span className="font-mono">{d.eventType}</span>
                                    <span className={d.status === 'delivered' ? 'text-emerald-700' : 'text-red-700'}>
                                      {d.status} {d.responseStatus ? `(${d.responseStatus})` : ''}
                                    </span>
                                  </div>
                                ))
                              )}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </Card>

                {/* Notifications */}
                {notifPrefs && (
                  <Card className="p-5 flex flex-col gap-3">
                    <div className="flex items-center gap-2">
                      <Bell size={18} />
                      <h2 className="text-[16px] font-semibold">Email summary preferences</h2>
                    </div>
                    <p className="text-[13px] text-muted">
                      Choose how often you want change summaries and approval alerts sent once an email provider is connected.
                    </p>
                    <div className="flex flex-col sm:flex-row sm:items-center gap-3">
                      <select
                        value={notifPrefs.digestFrequency}
                        onChange={(e) => handleSaveNotifPrefs({ digestFrequency: e.target.value })}
                        className="h-10 px-3 rounded-[10px] bg-surface border border-border text-[13px]"
                      >
                        <option value="off">Digest off</option>
                        <option value="daily">Daily summary</option>
                        <option value="weekly">Weekly summary</option>
                      </select>
                      <label className="inline-flex items-center gap-2 text-[13px] cursor-pointer">
                        <input
                          type="checkbox"
                          checked={Boolean(notifPrefs.notifyPendingApprovals)}
                          onChange={(e) => handleSaveNotifPrefs({ notifyPendingApprovals: e.target.checked })}
                        />
                        Pending approvals
                      </label>
                      <label className="inline-flex items-center gap-2 text-[13px] cursor-pointer">
                        <input
                          type="checkbox"
                          checked={Boolean(notifPrefs.notifyWebhookFailures)}
                          onChange={(e) => handleSaveNotifPrefs({ notifyWebhookFailures: e.target.checked })}
                        />
                        Webhook failures
                      </label>
                    </div>
                  </Card>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
