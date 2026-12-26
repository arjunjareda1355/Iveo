import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, Loader2, RefreshCw } from 'lucide-react';
import { Logo } from '../components/ui/Logo';
import { Button } from '../components/ui/Button';
import { Container } from '../components/ui/Container';
import { useIvioSession } from '../auth/useIvioSession';
import { isOwnerEmail } from '../lib/plan';
import { usePageMeta } from '../hooks/usePageMeta';
import { useToast } from '../components/ui/Toast';
import { buildAuthHeaders } from '../lib/clerkTokenBridge';
import { AdminOverviewTab } from '../components/admin/seo/AdminOverviewTab';
import { AdminProfilesTab } from '../components/admin/seo/AdminProfilesTab';
import { AdminInspectorTab } from '../components/admin/seo/AdminInspectorTab';
import { AdminIntegrationsTab } from '../components/admin/seo/AdminIntegrationsTab';
import { AdminBillingTab } from '../components/admin/seo/AdminBillingTab';
import {
  formatShortDateTime,
  type AdminSeoTab,
  type AdminValidationResult,
  type BingStatsResponse,
  type GscConfigSummary,
  type GscConnectionTestResult,
  type ProfileFilter,
  type SeoHealthReport,
} from '../components/admin/seo/types';

const NAV_TABS: Array<{ id: AdminSeoTab; label: string }> = [
  { id: 'overview', label: 'Overview' },
  { id: 'profiles', label: 'Profiles' },
  { id: 'inspector', label: 'Inspector' },
  { id: 'integrations', label: 'Integrations' },
  { id: 'billing', label: 'Billing' },
];

export const SeoAdminPage: React.FC = () => {
  usePageMeta({
    title: 'SEO Console | Iveo',
    description: 'Site search health, sitemap sync, profile checks, and integrations.',
    robots: 'noindex, nofollow',
  });

  const session = useIvioSession();
  const { showToast } = useToast();

  const isSignedIn = Boolean(session.isLoaded && session.isSignedIn);
  const isAdmin = Boolean(isSignedIn && isOwnerEmail(session.primaryEmail));
  const adminEmail = isAdmin ? session.primaryEmail || '' : '';

  const [activeTab, setActiveTab] = useState<AdminSeoTab>('overview');

  // Overview & profiles report state
  const [report, setReport] = useState<SeoHealthReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [isRegenerating, setIsRegenerating] = useState(false);

  // Profiles search/filter/pagination state
  const [auditQuery, setAuditQuery] = useState('');
  const [auditFilter, setAuditFilter] = useState<ProfileFilter>('all');
  const [auditPage, setAuditPage] = useState(1);
  const [moderatingUsername, setModeratingUsername] = useState<string | null>(null);
  const [submittingUsername, setSubmittingUsername] = useState<string | null>(null);

  // Inspector state
  const [inspectUsername, setInspectUsername] = useState('');
  const [validating, setValidating] = useState(false);
  const [validation, setValidation] = useState<AdminValidationResult | null>(null);
  const [gscResult, setGscResult] = useState<any>(null);
  const [inspectorSubmitMsg, setInspectorSubmitMsg] = useState<string | null>(null);

  // Integrations state
  const [gscSummary, setGscSummary] = useState<GscConfigSummary | null>(null);
  const [gscLoading, setGscLoading] = useState(false);
  const [bingStats, setBingStats] = useState<BingStatsResponse | null>(null);
  const [bingLoading, setBingLoading] = useState(false);

  // Billing inspector state
  const [billingUsername, setBillingUsername] = useState('');
  const [billingCycle, setBillingCycle] = useState<'monthly' | 'yearly'>('monthly');
  const [billingLoading, setBillingLoading] = useState(false);
  const [billingError, setBillingError] = useState<string | null>(null);
  const [billingData, setBillingData] = useState<any>(null);

  const buildRequestHeaders = useCallback(
    async (extra: Record<string, string> = {}) => {
      const base: Record<string, string> = { ...extra };
      if (session.userId) base['x-user-id'] = session.userId;
      if (session.primaryEmail) base['x-user-email'] = session.primaryEmail;
      return buildAuthHeaders(base);
    },
    [session.userId, session.primaryEmail]
  );

  const loadAdminReport = useCallback(
    async (opts?: { q?: string; filter?: ProfileFilter; page?: number }) => {
      if (!isAdmin || !adminEmail) return;
      setLoading(true);
      setError(null);
      try {
        const qVal = opts?.q !== undefined ? opts.q : auditQuery;
        const fVal = opts?.filter !== undefined ? opts.filter : auditFilter;
        const pVal = opts?.page !== undefined ? opts.page : auditPage;
        const params = new URLSearchParams({
          adminEmail,
          page: String(pVal),
          pageSize: '25',
          filter: fVal,
        });
        if (qVal.trim()) params.set('q', qVal.trim());

        const headers = await buildRequestHeaders();
        const res = await fetch(`/api/seo/admin/overview?${params.toString()}`, {
          headers,
          cache: 'no-store',
        });
        const data = await res.json().catch(() => null);
        if (!res.ok || !data?.ok || !data.report) {
          setError(data?.message || 'Unable to load SEO overview.');
          return;
        }
        setReport(data.report);
        if (data.report.searchEngines?.googleSearchConsole) {
          setGscSummary(data.report.searchEngines.googleSearchConsole);
        }
      } catch {
        setError('Network error loading SEO overview.');
      } finally {
        setLoading(false);
      }
    },
    [isAdmin, adminEmail, auditQuery, auditFilter, auditPage, buildRequestHeaders]
  );

  const loadGscConfig = useCallback(async () => {
    if (!isAdmin || !adminEmail) return;
    setGscLoading(true);
    try {
      const headers = await buildRequestHeaders();
      const res = await fetch(
        `/api/seo/admin/gsc-config?adminEmail=${encodeURIComponent(adminEmail)}`,
        { headers, cache: 'no-store' }
      );
      const data = await res.json().catch(() => null);
      if (res.ok && data?.ok && data.gsc) {
        setGscSummary(data.gsc);
      }
    } catch {
      // Fall back to summary embedded in overview report
    } finally {
      setGscLoading(false);
    }
  }, [isAdmin, adminEmail, buildRequestHeaders]);

  useEffect(() => {
    if (!session.isLoaded) return;
    if (!isSignedIn || !isAdmin) {
      setLoading(false);
      return;
    }
    void loadAdminReport();
    void loadGscConfig();
  }, [session.isLoaded, isSignedIn, isAdmin, loadAdminReport, loadGscConfig]);

  const handleRegenerate = async () => {
    if (!adminEmail) return;
    setIsRegenerating(true);
    try {
      const headers = await buildRequestHeaders({ 'Content-Type': 'application/json' });
      const res = await fetch(
        `/api/seo/admin/regenerate-sitemap?adminEmail=${encodeURIComponent(adminEmail)}`,
        { method: 'POST', headers }
      );
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok) {
        showToast(data?.message || 'Sitemap sync failed');
        return;
      }
      showToast(
        `Sitemaps synced (${data.sitemap?.totalUrls || 0} URLs across ${data.sitemap?.pages || 1} files)`
      );
      await loadAdminReport();
    } catch {
      showToast('Failed to sync sitemaps');
    } finally {
      setIsRegenerating(false);
    }
  };

  const handleValidateProfile = async (e?: React.FormEvent, targetOverride?: string) => {
    if (e) e.preventDefault();
    if (!isAdmin) return;
    const target = (targetOverride ?? inspectUsername).trim().replace(/^@+/, '');
    if (!target) return;

    setValidating(true);
    setGscResult(null);
    setInspectorSubmitMsg(null);
    try {
      const headers = await buildRequestHeaders();
      const res = await fetch(
        `/api/seo/admin/validate?u=${encodeURIComponent(target)}&adminEmail=${encodeURIComponent(adminEmail)}`,
        { headers, cache: 'no-store' }
      );
      const data = await res.json().catch(() => null);
      if (res.ok && data?.ok && data.validation) {
        setValidation(data.validation);
      } else {
        showToast(data?.message || data?.error || 'Could not check profile SEO');
      }
    } catch {
      showToast('Network error checking profile SEO');
    } finally {
      setValidating(false);
    }
  };

  const handleInspectGsc = async () => {
    if (!isAdmin) return;
    const target = inspectUsername.trim().replace(/^@+/, '');
    if (!target) return;
    setValidating(true);
    setInspectorSubmitMsg(null);
    try {
      const headers = await buildRequestHeaders({ 'Content-Type': 'application/json' });
      const res = await fetch(
        `/api/seo/admin/inspect?adminEmail=${encodeURIComponent(adminEmail)}`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({ username: target }),
        }
      );
      const data = await res.json().catch(() => null);
      if (res.ok && data?.ok) {
        if (data.localValidation) setValidation(data.localValidation);
        setGscResult(data.gsc || null);
      } else {
        showToast(data?.message || 'Google inspection failed');
      }
    } catch {
      showToast('Google inspection failed');
    } finally {
      setValidating(false);
    }
  };

  const handleAdminSubmitUrl = async (target: string) => {
    if (!adminEmail || !target) return;
    const clean = target.trim().replace(/^@+/, '').toLowerCase();
    setSubmittingUsername(clean);
    setInspectorSubmitMsg(null);
    try {
      const headers = await buildRequestHeaders({ 'Content-Type': 'application/json' });
      const res = await fetch(
        `/api/seo/admin/submit?adminEmail=${encodeURIComponent(adminEmail)}`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({ username: clean }),
        }
      );
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok) {
        showToast(data?.message || data?.error || 'Could not submit profile URL');
        return;
      }
      const statusText = data.ping?.status || 'Submitted';
      showToast(`Pinged @${clean} (${statusText})`);
      if (activeTab === 'inspector') {
        setInspectorSubmitMsg(`Submitted @${clean} — IndexNow: ${statusText}`);
      }
      void loadAdminReport();
    } catch {
      showToast('Network error submitting URL');
    } finally {
      setSubmittingUsername(null);
    }
  };

  const handleModerateBackground = async (targetUsername: string) => {
    if (!adminEmail) return;
    setModeratingUsername(targetUsername);
    try {
      const headers = await buildRequestHeaders({ 'Content-Type': 'application/json' });
      const res = await fetch(
        `/api/seo/admin/moderate-background?adminEmail=${encodeURIComponent(adminEmail)}`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({ username: targetUsername }),
        }
      );
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok) {
        showToast(data?.message || data?.error || 'Could not reset background');
        return;
      }
      showToast(`Reset @${targetUsername} background to Pure White`);
      await loadAdminReport();
    } catch {
      showToast('Network error resetting background');
    } finally {
      setModeratingUsername(null);
    }
  };

  const handleSaveGsc = async (payload: { json?: string; propertyUrl?: string }) => {
    const headers = await buildRequestHeaders({ 'Content-Type': 'application/json' });
    const res = await fetch(
      `/api/seo/admin/gsc-config?adminEmail=${encodeURIComponent(adminEmail)}`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
      }
    );
    const data = await res.json().catch(() => null);
    if (data?.gsc) setGscSummary(data.gsc);
    if (res.ok && data?.ok) {
      void loadAdminReport();
      return {
        ok: true,
        warning: data.warning || null,
        connection: data.connection || null,
      };
    }
    return { ok: false, error: data?.error || data?.message || 'Failed to save credentials.' };
  };

  const handleTestGsc = async (): Promise<{
    ok: boolean;
    connection?: GscConnectionTestResult | null;
    error?: string;
  }> => {
    const headers = await buildRequestHeaders({ 'Content-Type': 'application/json' });
    const res = await fetch(
      `/api/seo/admin/gsc-test?adminEmail=${encodeURIComponent(adminEmail)}`,
      { method: 'POST', headers }
    );
    const data = await res.json().catch(() => null);
    if (data?.gsc) setGscSummary(data.gsc);
    if (data?.ok) {
      void loadAdminReport();
      return { ok: true, connection: data.connection || null };
    }
    return {
      ok: false,
      connection: data?.connection || null,
      error: data?.error || data?.message || 'Connection test failed.',
    };
  };

  const handleDeleteGsc = async () => {
    const headers = await buildRequestHeaders();
    const res = await fetch(
      `/api/seo/admin/gsc-config?adminEmail=${encodeURIComponent(adminEmail)}`,
      { method: 'DELETE', headers }
    );
    const data = await res.json().catch(() => null);
    if (data?.gsc) setGscSummary(data.gsc);
    if (res.ok && data?.ok) {
      void loadAdminReport();
      showToast('Stored GSC credentials removed');
      return true;
    }
    showToast(data?.error || 'Could not remove stored credentials');
    return false;
  };

  const handleLoadBingStats = async () => {
    if (!adminEmail) return;
    setBingLoading(true);
    try {
      const headers = await buildRequestHeaders();
      const res = await fetch(
        `/api/seo/admin/bing-stats?adminEmail=${encodeURIComponent(adminEmail)}`,
        { headers, cache: 'no-store' }
      );
      const data = await res.json().catch(() => null);
      if (!data?.stats) {
        showToast(data?.error || 'Could not load Bing Webmaster stats');
        return;
      }
      setBingStats(data.stats);
    } catch {
      showToast('Failed to load Bing Webmaster stats');
    } finally {
      setBingLoading(false);
    }
  };

  const handleInspectBilling = async (e?: React.FormEvent, targetOverride?: string) => {
    if (e) e.preventDefault();
    const target = (targetOverride ?? billingUsername).trim().replace(/^@+/, '').toLowerCase();
    if (!adminEmail) return;
    if (!target) {
      setBillingError('Enter a creator handle to inspect billing.');
      return;
    }
    setBillingError(null);
    setBillingLoading(true);
    try {
      const headers = await buildRequestHeaders();
      const res = await fetch(
        `/api/admin/billing/inspect?username=${encodeURIComponent(target)}&adminEmail=${encodeURIComponent(adminEmail)}`,
        { headers, cache: 'no-store' }
      );
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok) {
        const msg =
          data?.message ||
          (data?.error === 'profile_not_found'
            ? `Profile @${target} not found.`
            : data?.error) ||
          'Could not inspect billing';
        setBillingError(msg);
        showToast(msg);
        return;
      }
      setBillingData(data);
    } catch {
      setBillingError('Failed to inspect billing.');
      showToast('Failed to inspect billing');
    } finally {
      setBillingLoading(false);
    }
  };

  const handleReconcileBilling = async (
    action: 'activate_paid' | 'grant_grace_period' | 'expire_now' | 'cancel_immediate'
  ) => {
    const target = (billingData?.username || billingUsername)
      .trim()
      .replace(/^@+/, '')
      .toLowerCase();
    if (!target || !adminEmail) return;
    setBillingError(null);
    setBillingLoading(true);
    try {
      const headers = await buildRequestHeaders({ 'Content-Type': 'application/json' });
      const res = await fetch(
        `/api/admin/billing/reconcile?adminEmail=${encodeURIComponent(adminEmail)}`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({
            username: target,
            action,
            period: action === 'activate_paid' ? billingCycle : undefined,
            note: `Admin action: ${action}`,
          }),
        }
      );
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok) {
        const msg = data?.message || data?.error || 'Reconciliation failed';
        setBillingError(msg);
        showToast(msg);
        return;
      }
      setBillingData(data);
      showToast(`Billing updated (${action})`);
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new Event('iveo_subscription_updated'));
      }
      if (session.username?.toLowerCase() === target) {
        await session.refreshSession?.().catch(() => {});
      }
      await loadAdminReport();
    } catch {
      setBillingError('Network error during billing reconciliation.');
      showToast('Network error during billing reconciliation');
    } finally {
      setBillingLoading(false);
    }
  };

  const jumpToInspector = (username: string) => {
    setInspectUsername(username);
    setActiveTab('inspector');
    void handleValidateProfile(undefined, username);
  };

  const jumpToBilling = (username: string) => {
    setBillingUsername(username);
    setActiveTab('billing');
    void handleInspectBilling(undefined, username);
  };

  const jumpToProfilesFilter = (filter: ProfileFilter) => {
    setAuditFilter(filter);
    setAuditPage(1);
    setActiveTab('profiles');
    void loadAdminReport({ filter, page: 1 });
  };

  // Loading session
  if (!session.isLoaded) {
    return (
      <div className="min-h-screen bg-bg flex items-center justify-center">
        <Loader2 size={20} className="animate-spin text-muted" />
      </div>
    );
  }

  // Not signed in
  if (!isSignedIn) {
    return (
      <div className="min-h-screen bg-bg flex flex-col items-center justify-center px-6 text-center">
        <Logo size="md" />
        <h1 className="mt-6 text-[20px] font-semibold text-ink">Sign in required</h1>
        <p className="mt-2 text-[14px] text-muted max-w-sm">
          Sign in with the site owner account to access search indexing and site management.
        </p>
        <div className="mt-6 flex items-center gap-3">
          <Button as={Link} to="/sign-in" variant="primary" size="md">
            Sign in
          </Button>
          <Button as={Link} to="/" variant="secondary" size="md">
            Home
          </Button>
        </div>
      </div>
    );
  }

  // Non-owner guard
  if (!isAdmin) {
    return (
      <div className="min-h-screen bg-bg flex flex-col items-center justify-center px-6 text-center">
        <Logo size="md" />
        <h1 className="mt-6 text-[20px] font-semibold text-ink">Owner access only</h1>
        <p className="mt-2 text-[14px] text-muted max-w-sm">
          Manage search visibility and previews for your own page from Dashboard Settings.
        </p>
        <div className="mt-6 flex items-center gap-3">
          <Button as={Link} to="/dashboard/settings" variant="primary" size="md">
            Open settings
          </Button>
          <Button as={Link} to="/" variant="secondary" size="md">
            Home
          </Button>
        </div>
      </div>
    );
  }

  const canonicalDomain = report?.canonicalDomain || 'https://iveo.site';

  return (
    <div className="min-h-screen bg-bg text-ink flex flex-col">
      {/* Clean 3-zone top bar */}
      <header className="sticky top-0 z-30 bg-bg/95 backdrop-blur border-b border-divider">
        <Container className="max-w-[1160px] h-14 flex items-center justify-between gap-4">
          <div className="flex items-center gap-6 min-w-0">
            <Link to="/" className="shrink-0" aria-label="Iveo home">
              <Logo size="sm" />
            </Link>

            <nav
              className="hidden md:flex items-center gap-5"
              aria-label="SEO console sections"
            >
              {NAV_TABS.map((tab) => {
                const active = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setActiveTab(tab.id)}
                    className={`h-14 text-[13.5px] font-medium border-b-2 transition-colors cursor-pointer whitespace-nowrap ${
                      active
                        ? 'border-ink text-ink'
                        : 'border-transparent text-muted hover:text-ink'
                    }`}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </nav>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <Button
              type="button"
              variant="primary"
              size="sm"
              onClick={() => void handleRegenerate()}
              disabled={isRegenerating}
              className="whitespace-nowrap"
            >
              {isRegenerating ? (
                <Loader2 size={13.5} className="animate-spin" />
              ) : (
                <RefreshCw size={13.5} />
              )}
              <span className="hidden sm:inline">Sync sitemaps</span>
            </Button>

            <Link
              to="/dashboard/settings"
              className="inline-flex items-center gap-1.5 text-[13px] font-medium text-muted hover:text-ink transition-colors whitespace-nowrap"
            >
              <ArrowLeft size={14} />
              <span className="hidden sm:inline">Dashboard</span>
            </Link>
          </div>
        </Container>

        {/* Mobile scrollable tabs */}
        <div className="md:hidden border-t border-divider overflow-x-auto">
          <Container className="flex items-center gap-5">
            {NAV_TABS.map((tab) => {
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`py-2.5 text-[13px] font-medium border-b-2 whitespace-nowrap cursor-pointer ${
                    active
                      ? 'border-ink text-ink'
                      : 'border-transparent text-muted'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </Container>
        </div>
      </header>

      <main className="flex-1 py-8">
        <Container className="max-w-[1160px] flex flex-col gap-7">
          {/* Page heading row */}
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-2">
            <div>
              <h1 className="text-[22px] sm:text-[24px] font-semibold tracking-tight text-ink leading-tight">
                {activeTab === 'overview' && 'SEO overview'}
                {activeTab === 'profiles' && 'Profile audit'}
                {activeTab === 'inspector' && 'URL inspector'}
                {activeTab === 'integrations' && 'Search integrations'}
                {activeTab === 'billing' && 'Billing inspector'}
              </h1>
              <p className="mt-1 text-[13.5px] text-muted">
                {activeTab === 'overview' &&
                  'Live indexability, crawl endpoints, and recent search engine activity.'}
                {activeTab === 'profiles' &&
                  'Review indexability status, metadata coverage, and quick actions across all creators.'}
                {activeTab === 'inspector' &&
                  'Inspect HTTP status, robots rules, Google coverage, and search previews for any handle.'}
                {activeTab === 'integrations' &&
                  'Manage Google Search Console credentials, Bing Webmaster stats, and IndexNow.'}
                {activeTab === 'billing' &&
                  'Inspect creator subscription lifecycle state and apply owner overrides.'}
              </p>
            </div>

            {report?.generatedAt && (
              <div className="flex items-center gap-3 text-[12px] text-muted shrink-0">
                <span className="font-mono tabular-nums">
                  Updated {formatShortDateTime(report.generatedAt)}
                </span>
                <button
                  type="button"
                  onClick={() => void loadAdminReport()}
                  disabled={loading}
                  className="hover:text-ink transition-colors cursor-pointer disabled:opacity-50"
                  aria-label="Refresh report"
                >
                  <RefreshCw size={13} className={loading ? 'animate-spin' : ''} />
                </button>
              </div>
            )}
          </div>

          {error && (
            <div className="py-3 border-y border-[#B3261E]/25 text-[13px] text-[#B3261E]" role="alert">
              {error}
            </div>
          )}

          {loading && !report ? (
            <div className="py-20 flex items-center justify-center gap-2 text-[13.5px] text-muted">
              <Loader2 size={16} className="animate-spin" />
              <span>Loading search console…</span>
            </div>
          ) : report ? (
            <>
              {activeTab === 'overview' && (
                <AdminOverviewTab
                  report={report}
                  onInspectProfile={jumpToInspector}
                  onFilterProfiles={jumpToProfilesFilter}
                  onRegenerate={() => void handleRegenerate()}
                  isRegenerating={isRegenerating}
                />
              )}

              {activeTab === 'profiles' && (
                <AdminProfilesTab
                  report={report}
                  query={auditQuery}
                  filter={auditFilter}
                  loading={loading}
                  onQueryChange={setAuditQuery}
                  onFilterChange={(f) => {
                    setAuditFilter(f);
                    setAuditPage(1);
                    void loadAdminReport({ filter: f, page: 1 });
                  }}
                  onSearchSubmit={(e) => {
                    e.preventDefault();
                    setAuditPage(1);
                    void loadAdminReport({ q: auditQuery, page: 1 });
                  }}
                  onPageChange={(p) => {
                    setAuditPage(p);
                    void loadAdminReport({ page: p });
                  }}
                  onInspect={jumpToInspector}
                  onSubmitUrl={(u) => void handleAdminSubmitUrl(u)}
                  submittingUsername={submittingUsername}
                  onOpenBilling={jumpToBilling}
                  onResetBackground={(u) => void handleModerateBackground(u)}
                  moderatingUsername={moderatingUsername}
                />
              )}

              {activeTab === 'inspector' && (
                <AdminInspectorTab
                  username={inspectUsername}
                  onUsernameChange={setInspectUsername}
                  validating={validating}
                  submitting={submittingUsername === inspectUsername.trim().replace(/^@+/, '').toLowerCase()}
                  validation={validation}
                  gscResult={gscResult}
                  submitMessage={inspectorSubmitMsg}
                  onValidate={handleValidateProfile}
                  onInspectGsc={() => void handleInspectGsc()}
                  onSubmitUrl={(u) => void handleAdminSubmitUrl(u)}
                  canonicalDomain={canonicalDomain}
                />
              )}

              {activeTab === 'integrations' && (
                <AdminIntegrationsTab
                  gscSummary={gscSummary || report.searchEngines.googleSearchConsole || null}
                  gscLoading={gscLoading}
                  onSaveGsc={handleSaveGsc}
                  onTestGsc={handleTestGsc}
                  onDeleteGsc={handleDeleteGsc}
                  bingConfigured={report.searchEngines.bingConfigured}
                  bingStats={bingStats}
                  bingLoading={bingLoading}
                  onLoadBingStats={() => void handleLoadBingStats()}
                  indexNow={{
                    configured: report.searchEngines.indexNowConfigured,
                    keyFileUrl: report.searchEngines.indexNow?.keyFileUrl || null,
                    source: report.searchEngines.indexNow?.source,
                  }}
                  canonicalDomain={canonicalDomain}
                />
              )}

              {activeTab === 'billing' && (
                <AdminBillingTab
                  billingUsername={billingUsername}
                  onBillingUsernameChange={setBillingUsername}
                  billingCycle={billingCycle}
                  onBillingCycleChange={setBillingCycle}
                  billingLoading={billingLoading}
                  billingError={billingError}
                  billingData={billingData}
                  onInspectBilling={handleInspectBilling}
                  onReconcileBilling={(action) => void handleReconcileBilling(action)}
                />
              )}
            </>
          ) : null}
        </Container>
      </main>
    </div>
  );
};

export default SeoAdminPage;
