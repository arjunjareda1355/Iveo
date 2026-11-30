import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Clock,
  ExternalLink,
  Globe,
  Info,
  Loader2,
  RefreshCw,
  Search,
  Send,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import { Card } from '../ui/Card';
import { Button } from '../ui/Button';
import { Toggle } from '../ui/Toggle';
import { SegmentedControl } from '../ui/SegmentedControl';
import { useIveoSession } from '../../auth/useIvioSession';
import { useToast } from '../ui/Toast';
import { sanitizeSeoField } from '../../lib/integrations';
import { buildProfileSeoDescription, buildProfileSeoTitle } from '../../lib/seoMeta';
import { isOwnerEmail } from '../../lib/plan';
import { buildAuthHeaders } from '../../lib/clerkTokenBridge';
import { computeShareVersion } from '../../lib/share-image';

interface SeoIssue {
  severity: 'error' | 'warning' | 'info';
  code: string;
  message: string;
}

interface LiveSeoValidation {
  username: string;
  displayName?: string;
  found?: boolean;
  indexable: boolean;
  httpStatus: number;
  robotsDirective?: string;
  reason: string;
  hideFromSearch?: boolean;
  canonical: string | null;
  title: string | null;
  description: string | null;
  ogImage?: string | null;
  issues: SeoIssue[];
}

interface SeoActivityEvent {
  id: string;
  at: string;
  type: string;
  provider: string;
  targetUrl: string;
  httpStatus: number | null;
  outcome: 'success' | 'failed' | 'rate_limited' | 'not_configured' | 'info';
  detail?: string;
}

interface UserSeoOverview {
  username: string;
  isAdmin: boolean;
  canonicalDomain: string;
  publicUrl?: string;
  ogImageUrl?: string;
  hideFromSearch?: boolean;
  validation: LiveSeoValidation;
  sitemapIncluded: boolean;
  sitemapUrl: string;
  engines: {
    gscActive: boolean;
    bingActive: boolean;
    indexNowActive: boolean;
  };
  events: SeoActivityEvent[];
  submitCooldownRemainingSec?: number;
  nextAllowedAt?: string | null;
}

interface GscInspectResult {
  configured: boolean;
  ok: boolean;
  siteUrl?: string;
  verdict?: string;
  coverageState?: string;
  lastCrawlTime?: string;
  error?: string;
}

interface InspectResponseState {
  targetUrl: string;
  sitemapUrl?: string;
  sitemapIncluded?: boolean;
  gsc: GscInspectResult;
  checkedAt: string;
}

interface SubmitResponseState {
  targetUrl: string;
  sitemapUrl?: string;
  ping: {
    attempted: boolean;
    ok: boolean;
    status: string;
    bingBatchStatus?: string;
  };
  sitemapSubmission?: {
    gsc?: { attempted: boolean; ok: boolean; status: string };
    bing?: { attempted: boolean; ok: boolean; status: string };
  } | null;
  submittedAt: string;
}

function formatCooldownTimer(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

function formatEventTimestamp(iso: string): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return iso;
  try {
    return new Date(ms).toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

function formatEventLabel(ev: SeoActivityEvent): string {
  if (ev.type === 'creator_ping') return 'Indexing requested';
  if (ev.type === 'indexnow_ping') return 'IndexNow ping';
  if (ev.type === 'url_batch_submit') return 'Bing URL submission';
  if (ev.type === 'url_inspect') return 'URL inspection';
  if (ev.type === 'sitemap_submit') return 'Sitemap ping';
  if (ev.type === 'profile_created') return 'Profile created';
  if (ev.type === 'profile_updated') return 'Profile SEO refreshed';
  if (ev.type === 'profile_renamed') return 'Handle updated';
  return ev.type.replace(/_/g, ' ');
}

function formatOutcomeText(outcome: SeoActivityEvent['outcome']): {
  label: string;
  toneClass: string;
} {
  switch (outcome) {
    case 'success':
      return { label: 'Delivered', toneClass: 'text-emerald-700' };
    case 'rate_limited':
      return { label: 'Cooldown', toneClass: 'text-amber-700' };
    case 'failed':
      return { label: 'Failed', toneClass: 'text-[color:var(--error,#B3261E)]' };
    case 'not_configured':
      return { label: 'Standby', toneClass: 'text-muted' };
    default:
      return { label: 'Updated', toneClass: 'text-muted' };
  }
}

export const SearchSeoCard: React.FC = () => {
  const session = useIveoSession();
  const { showToast } = useToast();

  const [seoTitle, setSeoTitle] = useState(session.customSeoTitle || '');
  const [seoDesc, setSeoDesc] = useState(session.customSeoDescription || '');
  const [previewTab, setPreviewTab] = useState<'search' | 'social'>('search');
  const [shareVer, setShareVer] = useState<string>('');
  const [ogImgStatus, setOgImgStatus] = useState<'loading' | 'loaded' | 'error'>('loading');

  const [isSaving, setIsSaving] = useState(false);
  const [justSaved, setJustSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isTogglingVisibility, setIsTogglingVisibility] = useState(false);

  const [overview, setOverview] = useState<UserSeoOverview | null>(null);
  const [overviewLoading, setOverviewLoading] = useState(false);
  const [overviewError, setOverviewError] = useState<string | null>(null);

  const [checkingLiveSeo, setCheckingLiveSeo] = useState(false);
  const [liveSeoResult, setLiveSeoResult] = useState<LiveSeoValidation | null>(null);
  const [liveSeoError, setLiveSeoError] = useState<string | null>(null);

  const [inspectingUrl, setInspectingUrl] = useState(false);
  const [inspectResult, setInspectResult] = useState<InspectResponseState | null>(null);
  const [inspectError, setInspectError] = useState<string | null>(null);

  const [submittingIndex, setSubmittingIndex] = useState(false);
  const [submitResult, setSubmitResult] = useState<SubmitResponseState | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [cooldownSec, setCooldownSec] = useState(0);

  const isRealAuthedAccount = Boolean(session.isSignedIn && session.userId && session.username);
  const isOwner = Boolean(session.isSignedIn && isOwnerEmail(session.primaryEmail));
  const isIndexableInUi = !session.hideFromSearch;

  useEffect(() => {
    setSeoTitle(session.customSeoTitle || '');
    setSeoDesc(session.customSeoDescription || '');
  }, [session.customSeoTitle, session.customSeoDescription]);

  // Keep OG share image preview cache-busted cleanly when profile look/bio changes
  useEffect(() => {
    let active = true;
    computeShareVersion(session.displayName, session.bio, session.imageUrl, session.vibeId)
      .then((ver) => {
        if (active) {
          setShareVer(ver);
          setOgImgStatus('loading');
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [session.displayName, session.bio, session.imageUrl, session.vibeId, session.updatedAt]);

  // Live 1s countdown ticker for per-handle request-indexing cooldown
  useEffect(() => {
    if (cooldownSec <= 0) return;
    const timer = setInterval(() => {
      setCooldownSec((prev) => (prev > 1 ? prev - 1 : 0));
    }, 1000);
    return () => clearInterval(timer);
  }, [cooldownSec > 0]);

  const getCreatorAuthHeaders = useCallback(
    async (withJson = false): Promise<Record<string, string>> => {
      return buildAuthHeaders({
        ...(withJson ? { 'Content-Type': 'application/json' } : {}),
        ...(session.userId ? { 'x-user-id': session.userId } : {}),
        ...(session.primaryEmail ? { 'x-user-email': session.primaryEmail } : {}),
      });
    },
    [session.userId, session.primaryEmail]
  );

  const loadOverview = useCallback(
    async (silent = false) => {
      if (!isRealAuthedAccount || !session.username) return;
      if (!silent) {
        setOverviewLoading(true);
      }
      setOverviewError(null);
      try {
        const headers = await getCreatorAuthHeaders(false);
        const res = await fetch(
          `/api/seo/me/overview?u=${encodeURIComponent(session.username)}&_t=${Date.now()}`,
          { headers, cache: 'no-store' }
        );
        const data = await res.json().catch(() => null);
        if (res.ok && data?.ok && data.overview) {
          const nextOverview: UserSeoOverview = data.overview;
          setOverview(nextOverview);
          if (nextOverview.validation) {
            setLiveSeoResult(nextOverview.validation);
          }
          if (typeof nextOverview.submitCooldownRemainingSec === 'number') {
            setCooldownSec(nextOverview.submitCooldownRemainingSec);
          }
        } else {
          setOverviewError(data?.message || 'Could not load search indexing status.');
        }
      } catch {
        setOverviewError('Network error loading search indexing status.');
      } finally {
        setOverviewLoading(false);
      }
    },
    [isRealAuthedAccount, session.username, getCreatorAuthHeaders]
  );

  useEffect(() => {
    if (isRealAuthedAccount) {
      void loadOverview(false);
    }
  }, [isRealAuthedAccount, session.username, loadOverview]);

  const hasChanges =
    seoTitle.trim() !== (session.customSeoTitle || '') ||
    seoDesc.trim() !== (session.customSeoDescription || '');

  const fallbackTitle = buildProfileSeoTitle({
    username: session.username,
    displayName: session.displayName,
  });
  const fallbackDesc = buildProfileSeoDescription({
    username: session.username,
    displayName: session.displayName,
    bio: session.bio,
  });

  const previewTitle = seoTitle.trim() || fallbackTitle;
  const previewDesc = seoDesc.trim() || fallbackDesc;
  const previewUrl = `https://iveo.site/@${session.username || 'yourname'}`;
  const ogPreviewSrc = session.username
    ? `/api/og?u=${encodeURIComponent(session.username)}${shareVer ? `&v=${encodeURIComponent(shareVer)}` : ''}`
    : '/api/og';

  const handleToggleVisibility = async () => {
    if (isTogglingVisibility) return;
    const nextHideFromSearch = !session.hideFromSearch;
    setIsTogglingVisibility(true);
    setSubmitError(null);
    try {
      await session.updatePreferences({ hideFromSearch: nextHideFromSearch });
      showToast(
        nextHideFromSearch
          ? 'Hidden from search engines'
          : 'Search engine indexing enabled'
      );
      if (isRealAuthedAccount) {
        await loadOverview(true);
      }
    } catch {
      showToast('Could not update search visibility');
    } finally {
      setIsTogglingVisibility(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const cleanTitle = sanitizeSeoField(seoTitle, 60);
    const cleanDesc = sanitizeSeoField(seoDesc, 160);

    setIsSaving(true);
    try {
      await session.updatePreferences({
        customSeoTitle: cleanTitle,
        customSeoDescription: cleanDesc,
      });
      setSeoTitle(cleanTitle || '');
      setSeoDesc(cleanDesc || '');
      setJustSaved(true);
      showToast('Saved');
      setTimeout(() => setJustSaved(false), 1800);
      if (isRealAuthedAccount) {
        await loadOverview(true);
      }
    } catch {
      setError('Could not save SEO metadata. Please try again.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleReset = async () => {
    setError(null);
    setIsSaving(true);
    try {
      await session.updatePreferences({
        customSeoTitle: null,
        customSeoDescription: null,
      });
      setSeoTitle('');
      setSeoDesc('');
      showToast('SEO metadata reset to default');
      if (isRealAuthedAccount) {
        await loadOverview(true);
      }
    } catch {
      setError('Could not reset SEO metadata.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleCheckLiveSeo = async () => {
    if (!session.username || !isRealAuthedAccount) return;
    setCheckingLiveSeo(true);
    setLiveSeoError(null);
    try {
      const headers = await getCreatorAuthHeaders(false);
      const res = await fetch(
        `/api/seo/me/validate?u=${encodeURIComponent(session.username)}&_t=${Date.now()}`,
        { headers, cache: 'no-store' }
      );
      const data = await res.json().catch(() => null);
      if (res.ok && data?.ok && data.validation) {
        setLiveSeoResult(data.validation);
        showToast(
          data.validation.indexable
            ? 'Live SEO verified'
            : 'SEO check completed — review notices'
        );
      } else {
        setLiveSeoError(data?.message || 'Could not validate live profile SEO.');
      }
    } catch {
      setLiveSeoError('Network error checking live profile SEO.');
    } finally {
      setCheckingLiveSeo(false);
    }
  };

  const handleInspectUrl = async () => {
    if (!session.username || !isRealAuthedAccount) return;
    setInspectingUrl(true);
    setInspectError(null);
    try {
      const headers = await getCreatorAuthHeaders(true);
      const res = await fetch('/api/seo/me/inspect', {
        method: 'POST',
        headers,
        body: JSON.stringify({ username: session.username }),
      });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.ok) {
        if (data.localValidation) {
          setLiveSeoResult(data.localValidation);
        }
        setInspectResult({
          targetUrl: data.targetUrl,
          sitemapUrl: data.sitemapUrl,
          sitemapIncluded: data.sitemapIncluded,
          gsc: data.gsc,
          checkedAt: new Date().toISOString(),
        });
        void loadOverview(true);
      } else {
        setInspectError(data?.message || 'Could not inspect URL indexing status.');
      }
    } catch {
      setInspectError('Network error inspecting search status.');
    } finally {
      setInspectingUrl(false);
    }
  };

  const handleRequestIndexing = async () => {
    if (!session.username || !isRealAuthedAccount || cooldownSec > 0) return;
    setSubmittingIndex(true);
    setSubmitError(null);
    try {
      const headers = await getCreatorAuthHeaders(true);
      const res = await fetch('/api/seo/me/submit', {
        method: 'POST',
        headers,
        body: JSON.stringify({ username: session.username }),
      });
      const data = await res.json().catch(() => null);
      if (res.status === 429) {
        const retrySec = Number(data?.retryAfterSec) || 600;
        setCooldownSec(retrySec);
        setSubmitError(
          data?.message ||
            `Please wait ${formatCooldownTimer(retrySec)} before requesting indexing again.`
        );
        return;
      }
      if (!res.ok || !data?.ok) {
        setSubmitError(data?.message || 'Could not submit indexing request.');
        return;
      }
      setCooldownSec(Number(data.cooldownSeconds) || 600);
      setSubmitResult({
        targetUrl: data.targetUrl,
        sitemapUrl: data.sitemapUrl,
        ping: data.ping,
        sitemapSubmission: data.sitemapSubmission,
        submittedAt: new Date().toISOString(),
      });
      showToast('Submitted to search engines & sitemap refreshed');
      void loadOverview(true);
    } catch {
      setSubmitError('Network error submitting indexing request.');
    } finally {
      setSubmittingIndex(false);
    }
  };

  const activeValidation = liveSeoResult || overview?.validation || null;
  const activeIssues = activeValidation?.issues || [];
  const activeEvents = overview?.events || [];

  return (
    <Card className="flex flex-col gap-5">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
        <div>
          <h3 className="text-[16px] font-semibold text-ink leading-tight">
            SEO &amp; search indexing
          </h3>
          <p className="mt-1 text-[13px] text-muted">
            Control search visibility, social share previews, sitemap inclusion, and indexing checks for your page.
          </p>
        </div>

        {session.username && (
          <a
            href={`/@${encodeURIComponent(session.username)}`}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 text-[12px] font-medium text-muted hover:text-ink transition-colors shrink-0"
          >
            <span className="font-mono">iveo.site/@{session.username}</span>
            <ExternalLink size={12} />
          </a>
        )}
      </div>

      {/* 1. Search Engine Visibility Switch */}
      <div className="p-3.5 rounded-[12px] border border-border bg-surface-2/40 flex items-center justify-between gap-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <Globe size={15} className={isIndexableInUi ? 'text-ink' : 'text-muted'} />
            <span className="text-[13.5px] font-medium text-ink">
              Allow search engines to index my page
            </span>
          </div>
          <p className="mt-0.5 text-[12px] text-muted leading-relaxed">
            {isIndexableInUi
              ? 'Your profile emits "index, follow" and is included in the public sitemap.'
              : 'Your profile emits "noindex, nofollow" and is excluded from sitemaps and search results.'}
          </p>
        </div>
        <Toggle
          checked={isIndexableInUi}
          onChange={handleToggleVisibility}
          disabled={isTogglingVisibility}
          ariaLabel="Allow search engines to index my page"
        />
      </div>

      {/* 2. Metadata & Live Google / Social Share Preview */}
      <form onSubmit={handleSave} className="flex flex-col gap-4">
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between gap-2">
            <label htmlFor="seo-page-title" className="text-[13px] font-medium text-ink">
              Page title
            </label>
            <span className="text-[11px] text-muted tabular-nums">
              {seoTitle.length}/60
            </span>
          </div>
          <input
            id="seo-page-title"
            type="text"
            maxLength={60}
            value={seoTitle}
            onChange={(e) => setSeoTitle(e.target.value)}
            placeholder={fallbackTitle}
            className="h-11 px-3 bg-surface border border-border rounded-[10px] text-[14px] text-ink placeholder:text-muted/60 focus-visible:outline-2 focus-visible:outline-ink"
          />
        </div>

        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between gap-2">
            <label htmlFor="seo-meta-desc" className="text-[13px] font-medium text-ink">
              Meta description
            </label>
            <span className="text-[11px] text-muted tabular-nums">
              {seoDesc.length}/160
            </span>
          </div>
          <textarea
            id="seo-meta-desc"
            rows={2}
            maxLength={160}
            value={seoDesc}
            onChange={(e) => setSeoDesc(e.target.value)}
            placeholder="A short summary shown on search results and link previews."
            className="p-3 bg-surface border border-border rounded-[10px] text-[14px] text-ink placeholder:text-muted/60 resize-none focus-visible:outline-2 focus-visible:outline-ink"
          />
        </div>

        {/* Preview Switcher */}
        <div className="flex flex-col gap-2.5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <span className="text-[12px] font-medium text-muted">
              Live link preview
            </span>
            <SegmentedControl
              value={previewTab}
              onChange={setPreviewTab}
              ariaLabel="SEO preview mode"
              className="!h-9 !min-h-[36px] sm:w-[270px]"
              options={[
                { value: 'search', label: 'Search result' },
                { value: 'social', label: 'Social share card' },
              ]}
            />
          </div>

          {previewTab === 'search' ? (
            <div className="p-3.5 rounded-[12px] bg-surface-2/60 border border-border flex flex-col gap-1">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[12px] text-muted truncate font-mono">
                  {previewUrl}
                </span>
                {!isIndexableInUi && (
                  <span className="text-[11px] font-mono text-amber-700 shrink-0">
                    noindex
                  </span>
                )}
              </div>
              <span className="text-[15px] font-medium text-[#1a0dab] leading-snug truncate">
                {previewTitle}
              </span>
              <p className="text-[12px] text-muted line-clamp-2 leading-relaxed">
                {previewDesc}
              </p>
            </div>
          ) : (
            <div className="rounded-[12px] border border-border bg-surface-2/50 overflow-hidden">
              <div className="relative w-full aspect-[1200/630] bg-surface-2 border-b border-border overflow-hidden">
                <img
                  src={ogPreviewSrc}
                  alt={`${previewTitle} OpenGraph card preview`}
                  referrerPolicy="no-referrer"
                  onLoad={() => setOgImgStatus('loaded')}
                  onError={() => setOgImgStatus('error')}
                  className={`w-full h-full object-cover transition-opacity duration-200 ${
                    ogImgStatus === 'loaded' ? 'opacity-100' : 'opacity-0'
                  }`}
                />
                {ogImgStatus !== 'loaded' && (
                  <div className="absolute inset-0 p-5 flex flex-col justify-between bg-surface text-ink">
                    <span className="text-[11px] font-mono text-muted">
                      iveo.site/@{session.username || 'yourname'}
                    </span>
                    <div>
                      <p className="text-[18px] font-semibold tracking-tight truncate">
                        {session.displayName || `@${session.username || 'yourname'}`}
                      </p>
                      <p className="mt-1 text-[12.5px] text-muted line-clamp-2">
                        {previewDesc}
                      </p>
                    </div>
                  </div>
                )}
              </div>
              <div className="p-3 flex flex-col gap-0.5 bg-surface">
                <span className="text-[11px] uppercase tracking-[0.04em] text-muted font-mono">
                  iveo.site
                </span>
                <span className="text-[13.5px] font-semibold text-ink truncate">
                  {previewTitle}
                </span>
                <p className="text-[12px] text-muted line-clamp-1">
                  {previewDesc}
                </p>
              </div>
            </div>
          )}
        </div>

        {error && (
          <p className="text-[13px] text-[color:var(--error,#B3261E)] font-medium" role="alert">
            {error}
          </p>
        )}

        <div className="flex items-center justify-between gap-3">
          {(session.customSeoTitle || session.customSeoDescription || seoTitle || seoDesc) ? (
            <button
              type="button"
              onClick={handleReset}
              disabled={isSaving}
              className="text-[13px] font-medium text-muted hover:text-ink underline underline-offset-2 cursor-pointer min-h-[44px]"
            >
              Reset to default
            </button>
          ) : (
            <span />
          )}

          <Button
            type="submit"
            variant="primary"
            size="md"
            disabled={isSaving || (!hasChanges && !justSaved)}
          >
            {isSaving ? (
              <>
                <Loader2 size={15} className="animate-spin mr-1.5" />
                <span>Saving...</span>
              </>
            ) : justSaved ? (
              <>
                <Check size={15} className="mr-1.5" />
                <span>Saved</span>
              </>
            ) : (
              <span>Save</span>
            )}
          </Button>
        </div>
      </form>

      {/* 3. Live Profile SEO & Search Engine Indexing */}
      {session.username && (
        <div className="pt-4 border-t border-divider flex flex-col gap-3.5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h4 className="text-[14px] font-semibold text-ink leading-tight">
                  Search indexing &amp; live status
                </h4>
                {overviewLoading && (
                  <Loader2 size={13} className="animate-spin text-muted" />
                )}
              </div>
              <p className="mt-0.5 text-[12px] text-muted">
                Inspect crawl readiness, sitemap coverage, and ping search engines for updates.
              </p>
            </div>

            {isRealAuthedAccount && (
              <button
                type="button"
                onClick={() => void loadOverview(false)}
                disabled={overviewLoading}
                className="inline-flex items-center gap-1.5 text-[12px] font-medium text-muted hover:text-ink cursor-pointer disabled:opacity-50 self-start sm:self-center"
              >
                <RefreshCw size={12} className={overviewLoading ? 'animate-spin' : ''} />
                <span>Refresh</span>
              </button>
            )}
          </div>

          {!isRealAuthedAccount ? (
            <div className="p-3.5 rounded-[12px] border border-border bg-surface-2/40 text-[12.5px] text-muted">
              Sign in with your creator account to inspect Google Search Console status, validate live HTTP metadata, and submit your page to search engines.
            </div>
          ) : (
            <>
              {/* Clean single-row status summary using typographic · separators */}
              {overview && (
                <div className="p-3.5 rounded-[12px] border border-border bg-surface-2/40 flex flex-col gap-2">
                  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[12.5px]">
                    <span
                      className={`inline-flex items-center gap-1.5 font-medium ${
                        activeValidation?.indexable ? 'text-emerald-700' : 'text-amber-700'
                      }`}
                    >
                      {activeValidation?.indexable ? (
                        <CheckCircle2 size={14} />
                      ) : (
                        <AlertTriangle size={14} />
                      )}
                      <span>
                        {activeValidation?.indexable
                          ? 'Indexable'
                          : activeValidation?.reason === 'hide_from_search_enabled'
                            ? 'Hidden from search'
                            : `Not indexable (${activeValidation?.reason || 'unknown'})`}
                      </span>
                    </span>

                    <span className="text-muted" aria-hidden="true">·</span>

                    <span className="font-mono text-[12px] text-ink tabular-nums">
                      HTTP {activeValidation?.httpStatus ?? 200}
                    </span>

                    {activeValidation?.robotsDirective && (
                      <>
                        <span className="text-muted" aria-hidden="true">·</span>
                        <span className="font-mono text-[12px] text-muted">
                          {activeValidation.robotsDirective}
                        </span>
                      </>
                    )}

                    <span className="text-muted" aria-hidden="true">·</span>

                    <a
                      href={overview.sitemapUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-[12px] text-ink hover:underline underline-offset-2"
                    >
                      <span>
                        {overview.sitemapIncluded ? 'In sitemap' : 'Excluded from sitemap'}
                      </span>
                      <ExternalLink size={11} className="text-muted" />
                    </a>
                  </div>

                  {/* Background Search Engines Connectivity Strip */}
                  <div className="pt-2 border-t border-divider flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-muted">
                    <span className="inline-flex items-center gap-1.5">
                      <span
                        className={`w-1.5 h-1.5 rounded-full ${
                          overview.engines.gscActive ? 'bg-emerald-600' : 'bg-muted/40'
                        }`}
                      />
                      <span>
                        Google Search Console: {overview.engines.gscActive ? 'Ready' : 'Standby'}
                      </span>
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="inline-flex items-center gap-1.5">
                      <span
                        className={`w-1.5 h-1.5 rounded-full ${
                          overview.engines.bingActive ? 'bg-emerald-600' : 'bg-muted/40'
                        }`}
                      />
                      <span>
                        Bing Webmaster: {overview.engines.bingActive ? 'Ready' : 'Standby'}
                      </span>
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="inline-flex items-center gap-1.5">
                      <span
                        className={`w-1.5 h-1.5 rounded-full ${
                          overview.engines.indexNowActive ? 'bg-emerald-600' : 'bg-muted/40'
                        }`}
                      />
                      <span>
                        IndexNow: {overview.engines.indexNowActive ? 'Ready' : 'Standby'}
                      </span>
                    </span>
                  </div>
                </div>
              )}

              {overviewError && (
                <p className="text-[12px] text-[color:var(--error,#B3261E)]">{overviewError}</p>
              )}

              {/* Action Controls */}
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={handleCheckLiveSeo}
                  disabled={checkingLiveSeo}
                  className="!h-9 !min-h-[36px] !px-3 !text-[12.5px] !rounded-[9px]"
                >
                  {checkingLiveSeo ? (
                    <>
                      <Loader2 size={13} className="animate-spin mr-1.5" />
                      <span>Checking...</span>
                    </>
                  ) : (
                    <>
                      <Search size={13} className="mr-1.5" />
                      <span>Check live SEO</span>
                    </>
                  )}
                </Button>

                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={handleInspectUrl}
                  disabled={inspectingUrl}
                  className="!h-9 !min-h-[36px] !px-3 !text-[12.5px] !rounded-[9px]"
                >
                  {inspectingUrl ? (
                    <>
                      <Loader2 size={13} className="animate-spin mr-1.5" />
                      <span>Inspecting...</span>
                    </>
                  ) : (
                    <>
                      <ShieldCheck size={13} className="mr-1.5" />
                      <span>Inspect Google status</span>
                    </>
                  )}
                </Button>

                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  onClick={handleRequestIndexing}
                  disabled={submittingIndex || cooldownSec > 0 || session.hideFromSearch}
                  className="!h-9 !min-h-[36px] !px-3.5 !text-[12.5px] !rounded-[9px]"
                >
                  {submittingIndex ? (
                    <>
                      <Loader2 size={13} className="animate-spin mr-1.5" />
                      <span>Submitting...</span>
                    </>
                  ) : cooldownSec > 0 ? (
                    <>
                      <Clock size={13} className="mr-1.5" />
                      <span className="tabular-nums">
                        Cooldown {formatCooldownTimer(cooldownSec)}
                      </span>
                    </>
                  ) : (
                    <>
                      <Send size={13} className="mr-1.5" />
                      <span>Request indexing</span>
                    </>
                  )}
                </Button>
              </div>

              {(liveSeoError || inspectError || submitError) && (
                <div className="flex flex-col gap-1">
                  {liveSeoError && (
                    <p className="text-[12px] text-[color:var(--error,#B3261E)]">{liveSeoError}</p>
                  )}
                  {inspectError && (
                    <p className="text-[12px] text-[color:var(--error,#B3261E)]">{inspectError}</p>
                  )}
                  {submitError && (
                    <p className="text-[12px] text-[color:var(--error,#B3261E)]">{submitError}</p>
                  )}
                </div>
              )}

              {/* Google Search Console URL Inspection Card */}
              {inspectResult && (
                <div className="p-3.5 rounded-[12px] border border-border bg-surface flex flex-col gap-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[12.5px] font-semibold text-ink">
                      URL Inspection Result
                    </span>
                    <span className="text-[11px] text-muted tabular-nums">
                      {formatEventTimestamp(inspectResult.checkedAt)}
                    </span>
                  </div>

                  {inspectResult.gsc.ok ? (
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-[12px]">
                      <div>
                        <span className="block text-muted text-[11px]">Verdict</span>
                        <span className="font-medium text-ink">
                          {inspectResult.gsc.verdict || 'UNKNOWN'}
                        </span>
                      </div>
                      <div>
                        <span className="block text-muted text-[11px]">Coverage state</span>
                        <span className="font-medium text-ink">
                          {inspectResult.gsc.coverageState || 'Unknown'}
                        </span>
                      </div>
                      <div>
                        <span className="block text-muted text-[11px]">Last crawl</span>
                        <span className="font-medium text-ink tabular-nums">
                          {inspectResult.gsc.lastCrawlTime
                            ? formatEventTimestamp(inspectResult.gsc.lastCrawlTime)
                            : 'Not crawled yet'}
                        </span>
                      </div>
                    </div>
                  ) : (
                    <p className="text-[12px] text-muted leading-relaxed">
                      {inspectResult.gsc.error ||
                        'Live metadata verified locally. Google Search Console live crawl telemetry is currently on standby.'}
                    </p>
                  )}
                </div>
              )}

              {/* Latest Submission Confirmation */}
              {submitResult && (
                <div className="p-3.5 rounded-[12px] border border-border bg-surface flex flex-col gap-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-emerald-700">
                      <CheckCircle2 size={14} />
                      <span>Search indexing ping sent</span>
                    </span>
                    <span className="text-[11px] text-muted tabular-nums">
                      {formatEventTimestamp(submitResult.submittedAt)}
                    </span>
                  </div>
                  <div className="text-[12px] text-muted flex flex-wrap items-center gap-x-2.5 gap-y-1 font-mono">
                    <span>IndexNow: {submitResult.ping.status}</span>
                    {submitResult.ping.bingBatchStatus && (
                      <>
                        <span>·</span>
                        <span>Bing: {submitResult.ping.bingBatchStatus}</span>
                      </>
                    )}
                    {submitResult.sitemapSubmission?.gsc?.status && (
                      <>
                        <span>·</span>
                        <span>Sitemap: {submitResult.sitemapSubmission.gsc.status}</span>
                      </>
                    )}
                  </div>
                </div>
              )}

              {/* SEO Issues / Actionable Checklist */}
              {activeValidation && (
                <div className="p-3.5 rounded-[12px] border border-border bg-surface-2/30 flex flex-col gap-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[12.5px] font-semibold text-ink">
                      SEO diagnostics
                    </span>
                    {activeValidation.canonical && (
                      <span className="text-[11px] font-mono text-muted truncate max-w-[260px]">
                        {activeValidation.canonical}
                      </span>
                    )}
                  </div>

                  {activeIssues.length === 0 ? (
                    <div className="flex items-center gap-2 text-[12px] text-emerald-700">
                      <CheckCircle2 size={13} className="shrink-0" />
                      <span>All metadata, canonical URL, and search directives look healthy.</span>
                    </div>
                  ) : (
                    <ul className="flex flex-col gap-1.5">
                      {activeIssues.map((issue, idx) => (
                        <li
                          key={`${issue.code}-${idx}`}
                          className="text-[12px] flex items-start gap-2 text-muted"
                        >
                          {issue.severity === 'error' ? (
                            <XCircle size={13} className="text-red-500 shrink-0 mt-0.5" />
                          ) : issue.severity === 'warning' ? (
                            <AlertTriangle size={13} className="text-amber-500 shrink-0 mt-0.5" />
                          ) : (
                            <Info size={13} className="text-muted shrink-0 mt-0.5" />
                          )}
                          <span>{issue.message}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}

              {/* Per-Handle Recent Indexing Log */}
              <div className="flex flex-col gap-2">
                <span className="text-[12.5px] font-semibold text-ink">
                  Recent indexing activity
                </span>
                {activeEvents.length === 0 ? (
                  <p className="text-[12px] text-muted py-2">
                    No indexing submissions recorded for @{session.username} yet. Use Request indexing above after publishing changes.
                  </p>
                ) : (
                  <div className="rounded-[12px] border border-border divide-y divide-divider bg-surface overflow-hidden">
                    {activeEvents.slice(0, 6).map((ev) => {
                      const outcomeMeta = formatOutcomeText(ev.outcome);
                      return (
                        <div
                          key={ev.id}
                          className="px-3.5 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-1 text-[12px]"
                        >
                          <div className="min-w-0 flex items-center gap-2">
                            <span className="font-medium text-ink truncate">
                              {formatEventLabel(ev)}
                            </span>
                            <span className="text-muted">·</span>
                            <span className={`font-medium ${outcomeMeta.toneClass}`}>
                              {outcomeMeta.label}
                            </span>
                            {ev.httpStatus !== null && (
                              <>
                                <span className="text-muted">·</span>
                                <span className="font-mono text-muted tabular-nums">
                                  {ev.httpStatus}
                                </span>
                              </>
                            )}
                          </div>
                          <div className="flex items-center gap-2 text-[11px] text-muted shrink-0">
                            {ev.detail && (
                              <span className="truncate max-w-[180px] font-mono">
                                {ev.detail}
                              </span>
                            )}
                            <span className="tabular-nums">
                              {formatEventTimestamp(ev.at)}
                            </span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      )}

      {/* Owner-only SEO Health Console link */}
      {isOwner && (
        <div className="pt-4 border-t border-divider flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="min-w-0">
            <h4 className="text-[14px] font-semibold text-ink leading-tight">
              Owner SEO console
            </h4>
            <p className="mt-0.5 text-[12px] text-muted">
              Audit sitewide profiles, sitemaps, and search engine submissions.
            </p>
          </div>
          <Button
            as={Link}
            to="/admin/seo"
            variant="secondary"
            size="sm"
            className="shrink-0 !h-7 !min-h-0 !px-2.5 !text-[11.5px] !rounded-[7px]"
          >
            Open SEO console
          </Button>
        </div>
      )}
    </Card>
  );
};
