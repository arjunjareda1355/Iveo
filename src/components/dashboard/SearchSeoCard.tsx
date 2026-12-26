import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  Clock,
  ExternalLink,
  Info,
  Loader2,
  RefreshCw,
  Search,
  Send,
  XCircle,
} from 'lucide-react';
import { Card } from '../ui/Card';
import { Button } from '../ui/Button';
import { Toggle } from '../ui/Toggle';
import { useIveoSession } from '../../auth/useIvioSession';
import { useToast } from '../ui/Toast';
import { sanitizeSeoField } from '../../lib/integrations';
import { buildProfileSeoDescription, buildProfileSeoTitle } from '../../lib/seoMeta';
import { isOwnerEmail } from '../../lib/plan';
import { buildAuthHeaders } from '../../lib/clerkTokenBridge';
import { computeShareVersion } from '../../lib/share-image';
import { SearchPreview } from './seo/SearchPreview';
import {
  formatCooldownTimer,
  formatEventLabel,
  formatEventTimestamp,
  formatOutcomeMeta,
  formatReasonLabel,
  type InspectResponseState,
  type LiveSeoValidation,
  type SubmitResponseState,
  type UserSeoOverview,
} from './seo/types';

type SeoTab = 'appearance' | 'indexing' | 'activity';

interface ChecklistItem {
  id: string;
  label: string;
  detail: string;
  state: 'ok' | 'warn' | 'info';
  action?: { label: string; onClick?: () => void; to?: string };
}

export const SearchSeoCard: React.FC = () => {
  const session = useIveoSession();
  const { showToast } = useToast();

  const [activeTab, setActiveTab] = useState<SeoTab>('appearance');
  const [seoTitle, setSeoTitle] = useState(session.customSeoTitle || '');
  const [seoDesc, setSeoDesc] = useState(session.customSeoDescription || '');
  const [shareVer, setShareVer] = useState<string>('');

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

  useEffect(() => {
    let active = true;
    computeShareVersion(session.displayName, session.bio, session.imageUrl, session.vibeId)
      .then((ver) => {
        if (active) setShareVer(ver);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [session.displayName, session.bio, session.imageUrl, session.vibeId, session.updatedAt]);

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
      if (!silent) setOverviewLoading(true);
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
          if (nextOverview.validation) setLiveSeoResult(nextOverview.validation);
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
    if (session.isLoaded && isRealAuthedAccount) {
      void loadOverview(false);
    }
  }, [session.isLoaded, isRealAuthedAccount, session.username, loadOverview]);

  const hasChanges =
    seoTitle.trim() !== (session.customSeoTitle || '') ||
    seoDesc.trim() !== (session.customSeoDescription || '');

  const hasSavedCustomMeta = Boolean(session.customSeoTitle || session.customSeoDescription);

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
  const canonicalDomain = overview?.canonicalDomain || 'https://iveo.site';
  const canonicalUrl = `${canonicalDomain}/@${session.username || 'yourname'}`;
  const ogPreviewSrc = session.username
    ? `/api/og?u=${encodeURIComponent(session.username)}${shareVer ? `&v=${encodeURIComponent(shareVer)}` : ''}`
    : '/api/og';

  const handleCopyCanonical = () => {
    if (!navigator.clipboard) return;
    navigator.clipboard
      .writeText(canonicalUrl)
      .then(() => showToast('Link copied'))
      .catch(() => {});
  };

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
      if (isRealAuthedAccount) await loadOverview(true);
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
      showToast('Search metadata saved');
      setTimeout(() => setJustSaved(false), 1800);
      if (isRealAuthedAccount) await loadOverview(true);
    } catch {
      setError('Could not save metadata. Please try again.');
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
      showToast('Reset to automatic title and description');
      if (isRealAuthedAccount) await loadOverview(true);
    } catch {
      setError('Could not reset metadata.');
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
            ? 'Live page checks passed'
            : 'Check completed — review notices below'
        );
      } else {
        setLiveSeoError(data?.message || 'Could not check live page.');
      }
    } catch {
      setLiveSeoError('Network error checking live page.');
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
        if (data.localValidation) setLiveSeoResult(data.localValidation);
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
      showToast('Submitted to search engines');
      void loadOverview(true);
    } catch {
      setSubmitError('Network error submitting indexing request.');
    } finally {
      setSubmittingIndex(false);
    }
  };

  const activeValidation = liveSeoResult || overview?.validation || null;
  const activeChecks = activeValidation?.checks;
  const activeIssues = activeValidation?.issues || [];
  const activeEvents = overview?.events || [];

  const bioLen = activeChecks ? activeChecks.bioLength : (session.bio || '').trim().length;
  const hasAvatar = activeChecks ? activeChecks.hasAvatar : Boolean(session.imageUrl);
  const titleLen = previewTitle.length;
  const descLen = previewDesc.length;

  const checklistItems: ChecklistItem[] = [
    {
      id: 'visibility',
      label: 'Search engine visibility',
      detail: isIndexableInUi
        ? 'Allowed in Google, Bing, and sitemap'
        : 'Hidden with noindex directive',
      state: isIndexableInUi ? 'ok' : 'warn',
    },
    {
      id: 'bio',
      label: 'Profile bio',
      detail:
        bioLen >= 20
          ? `${bioLen} characters — ready for search snippets`
          : bioLen > 0
            ? `${bioLen} characters — 20+ recommended for clearer snippets`
            : 'No bio yet — automatic fallback description is used',
      state: bioLen >= 20 ? 'ok' : 'warn',
      action: bioLen < 20 ? { label: 'Edit profile', to: '/account' } : undefined,
    },
    {
      id: 'avatar',
      label: 'Profile photo & share card',
      detail: hasAvatar
        ? 'Custom photo appears on your social preview card'
        : 'Using generated monogram card until you add a photo',
      state: hasAvatar ? 'ok' : 'info',
      action: !hasAvatar ? { label: 'Add photo', to: '/account' } : undefined,
    },
    {
      id: 'content',
      label: 'Public links or socials',
      detail: activeChecks
        ? activeChecks.activeBlockCount + activeChecks.socialCount > 0
          ? `${activeChecks.publicLinkCount} links · ${activeChecks.socialCount} social profiles`
          : 'Add at least one link, social profile, or bio to be indexed'
        : 'Checked live when you run Check live page',
      state: activeChecks
        ? activeChecks.activeBlockCount + activeChecks.socialCount > 0
          ? 'ok'
          : 'warn'
        : 'info',
    },
    {
      id: 'meta',
      label: 'Title & description length',
      detail: `${titleLen}/60 title · ${descLen}/160 description${
        hasSavedCustomMeta ? ' (custom)' : ' (automatic)'
      }`,
      state: titleLen <= 60 && descLen <= 160 ? 'ok' : 'warn',
      action: { label: 'Customize', onClick: () => setActiveTab('appearance') },
    },
  ];

  const tabs: Array<{ id: SeoTab; label: string; count?: number }> = [
    { id: 'appearance', label: 'Preview & text' },
    { id: 'indexing', label: 'Indexing & checks' },
    { id: 'activity', label: 'Activity', count: activeEvents.length },
  ];

  return (
    <Card className="p-0 overflow-hidden">
      {/* Header */}
      <div className="px-5 pt-5 pb-4 sm:px-6 flex flex-col sm:flex-row sm:items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-[16px] font-semibold text-ink leading-tight">
            Search &amp; sharing
          </h2>
          <p className="mt-1 text-[13px] text-muted">
            Control how your page appears in search results and link previews.
          </p>
        </div>

        {session.username && (
          <a
            href={`/@${encodeURIComponent(session.username)}`}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 text-[12px] font-mono text-muted hover:text-ink transition-colors shrink-0 self-start"
          >
            <span>iveo.site/@{session.username}</span>
            <ExternalLink size={12} />
          </a>
        )}
      </div>

      {/* Primary visibility control */}
      <div className="px-5 py-3.5 sm:px-6 border-t border-divider flex items-center justify-between gap-4">
        <div className="min-w-0">
          <p className="text-[13.5px] font-medium text-ink">
            Allow search engines to index my page
          </p>
          <p className="text-[12.5px] text-muted mt-0.5">
            {isIndexableInUi
              ? 'Listed in sitemap and discoverable on Google and Bing.'
              : 'Marked noindex and excluded from search results and sitemap.'}
          </p>
        </div>
        <div className="shrink-0">
          <Toggle
            checked={isIndexableInUi}
            onChange={() => void handleToggleVisibility()}
            disabled={isTogglingVisibility}
            ariaLabel="Allow search engines to index my page"
          />
        </div>
      </div>

      {/* Underline tab bar */}
      <div
        className="px-5 sm:px-6 border-t border-divider flex items-center gap-5 overflow-x-auto"
        role="tablist"
        aria-label="Search settings sections"
      >
        {tabs.map((tab) => {
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setActiveTab(tab.id)}
              className={`py-3 text-[13px] font-medium whitespace-nowrap border-b-2 -mb-px transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-ink ${
                active
                  ? 'border-ink text-ink'
                  : 'border-transparent text-muted hover:text-ink'
              }`}
            >
              {tab.label}
              {typeof tab.count === 'number' && tab.count > 0 && (
                <span className="ml-1.5 text-[11.5px] font-mono tabular-nums text-muted">
                  {tab.count}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* Tab content */}
      <div className="px-5 py-5 sm:px-6 border-t border-divider">
        {activeTab === 'appearance' && (
          <div className="flex flex-col gap-6">
            <SearchPreview
              username={session.username || ''}
              displayName={session.displayName}
              title={previewTitle}
              description={previewDesc}
              canonicalUrl={canonicalUrl}
              ogImageSrc={ogPreviewSrc}
              hideFromSearch={!isIndexableInUi}
              onCopyUrl={handleCopyCanonical}
            />

            <form
              onSubmit={handleSave}
              className="pt-5 border-t border-divider flex flex-col gap-4"
            >
              <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between gap-2">
                  <label htmlFor="seo-title" className="text-[13px] font-medium text-ink">
                    Custom page title
                  </label>
                  <span
                    className={`text-[11.5px] font-mono tabular-nums ${
                      seoTitle.length >= 55 ? 'text-amber-700' : 'text-muted'
                    }`}
                  >
                    {seoTitle.length}/60
                  </span>
                </div>
                <input
                  id="seo-title"
                  type="text"
                  maxLength={60}
                  value={seoTitle}
                  onChange={(e) => setSeoTitle(e.target.value)}
                  placeholder={fallbackTitle}
                  className="w-full h-10 px-3 bg-surface border border-border rounded-[10px] text-[13.5px] text-ink placeholder:text-muted/60 focus-visible:outline-2 focus-visible:outline-ink transition-colors"
                />
                <div className="h-0.5 w-full bg-surface-2 rounded-full overflow-hidden">
                  <div
                    className={`h-full transition-all duration-150 ${
                      previewTitle.length > 60
                        ? 'bg-amber-600'
                        : seoTitle.trim().length > 0
                          ? 'bg-ink'
                          : 'bg-border-strong'
                    }`}
                    style={{ width: `${Math.min(100, (previewTitle.length / 60) * 100)}%` }}
                  />
                </div>
              </div>

              <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between gap-2">
                  <label htmlFor="seo-desc" className="text-[13px] font-medium text-ink">
                    Meta description
                  </label>
                  <span
                    className={`text-[11.5px] font-mono tabular-nums ${
                      seoDesc.length >= 145 ? 'text-amber-700' : 'text-muted'
                    }`}
                  >
                    {seoDesc.length}/160
                  </span>
                </div>
                <textarea
                  id="seo-desc"
                  rows={3}
                  maxLength={160}
                  value={seoDesc}
                  onChange={(e) => setSeoDesc(e.target.value)}
                  placeholder={fallbackDesc}
                  className="w-full p-3 bg-surface border border-border rounded-[10px] text-[13.5px] text-ink placeholder:text-muted/60 focus-visible:outline-2 focus-visible:outline-ink resize-none transition-colors leading-relaxed"
                />
                <div className="h-0.5 w-full bg-surface-2 rounded-full overflow-hidden">
                  <div
                    className={`h-full transition-all duration-150 ${
                      previewDesc.length > 160
                        ? 'bg-amber-600'
                        : seoDesc.trim().length > 0
                          ? 'bg-ink'
                          : 'bg-border-strong'
                    }`}
                    style={{ width: `${Math.min(100, (previewDesc.length / 160) * 100)}%` }}
                  />
                </div>
                <p className="text-[12px] text-muted">
                  Leave blank to generate automatically from your display name and bio.
                </p>
              </div>

              {error && (
                <p className="text-[12.5px] text-[#B3261E] font-medium" role="alert">
                  {error}
                </p>
              )}

              <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                <div>
                  {hasSavedCustomMeta && (
                    <button
                      type="button"
                      onClick={() => void handleReset()}
                      disabled={isSaving}
                      className="text-[12.5px] font-medium text-muted hover:text-ink transition-colors cursor-pointer disabled:opacity-50"
                    >
                      Reset to automatic
                    </button>
                  )}
                </div>

                <Button
                  type="submit"
                  variant="primary"
                  size="sm"
                  disabled={isSaving || (!hasChanges && !justSaved)}
                >
                  {isSaving ? (
                    <>
                      <Loader2 size={14} className="animate-spin" />
                      <span>Saving</span>
                    </>
                  ) : justSaved ? (
                    <>
                      <Check size={14} />
                      <span>Saved</span>
                    </>
                  ) : (
                    <span>Save metadata</span>
                  )}
                </Button>
              </div>
            </form>
          </div>
        )}

        {activeTab === 'indexing' && (
          <div className="flex flex-col gap-5">
            {!isRealAuthedAccount ? (
              <p className="text-[13px] text-muted">
                Sign in with an active Iveo handle to check live indexing status and request search engine updates.
              </p>
            ) : (
              <>
                {overviewError && (
                  <p className="text-[12.5px] text-[#B3261E]" role="alert">
                    {overviewError}
                  </p>
                )}

                {/* Flat 4-column summary strip */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-y-4 gap-x-6 pb-5 border-b border-divider">
                  <div>
                    <p className="text-[12px] text-muted">Status</p>
                    <p
                      className={`mt-1 text-[14px] font-semibold ${
                        overviewLoading && !activeValidation
                          ? 'text-muted'
                          : activeValidation?.indexable
                            ? 'text-emerald-700'
                            : 'text-amber-700'
                      }`}
                    >
                      {overviewLoading && !activeValidation
                        ? 'Checking…'
                        : activeValidation
                          ? activeValidation.indexable
                            ? 'Indexable'
                            : formatReasonLabel(activeValidation.reason)
                          : 'Unknown'}
                    </p>
                  </div>
                  <div>
                    <p className="text-[12px] text-muted">HTTP</p>
                    <p className="mt-1 text-[14px] font-semibold font-mono tabular-nums text-ink">
                      {activeValidation?.httpStatus ?? '—'}
                    </p>
                  </div>
                  <div>
                    <p className="text-[12px] text-muted">Robots</p>
                    <p className="mt-1 text-[13px] font-medium font-mono text-ink truncate">
                      {activeValidation?.robotsDirective || (isIndexableInUi ? 'index, follow' : 'noindex, nofollow')}
                    </p>
                  </div>
                  <div>
                    <p className="text-[12px] text-muted">Sitemap</p>
                    <p className="mt-1 text-[13.5px] font-semibold text-ink">
                      {activeValidation?.indexable ? (
                        <a
                          href={`${canonicalDomain}/sitemap-profiles.xml`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 hover:underline"
                        >
                          <span>Included</span>
                          <ExternalLink size={11} className="text-muted" />
                        </a>
                      ) : (
                        <span className="text-muted font-medium">Excluded</span>
                      )}
                    </p>
                  </div>
                </div>

                {/* Action buttons */}
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => void handleCheckLiveSeo()}
                    disabled={checkingLiveSeo}
                  >
                    {checkingLiveSeo ? (
                      <Loader2 size={13.5} className="animate-spin" />
                    ) : (
                      <RefreshCw size={13.5} />
                    )}
                    <span>Check live page</span>
                  </Button>

                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => void handleInspectUrl()}
                    disabled={inspectingUrl}
                  >
                    {inspectingUrl ? (
                      <Loader2 size={13.5} className="animate-spin" />
                    ) : (
                      <Search size={13.5} />
                    )}
                    <span>Inspect in Google</span>
                  </Button>

                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    onClick={() => void handleRequestIndexing()}
                    disabled={submittingIndex || cooldownSec > 0 || !isIndexableInUi}
                  >
                    {submittingIndex ? (
                      <Loader2 size={13.5} className="animate-spin" />
                    ) : cooldownSec > 0 ? (
                      <Clock size={13.5} />
                    ) : (
                      <Send size={13.5} />
                    )}
                    <span>
                      {cooldownSec > 0
                        ? `Wait ${formatCooldownTimer(cooldownSec)}`
                        : 'Request indexing'}
                    </span>
                  </Button>
                </div>

                {/* Action error messages */}
                {(liveSeoError || inspectError || submitError) && (
                  <div className="flex flex-col gap-1 text-[12.5px] text-[#B3261E]" role="alert">
                    {liveSeoError && <p>{liveSeoError}</p>}
                    {inspectError && <p>{inspectError}</p>}
                    {submitError && <p>{submitError}</p>}
                  </div>
                )}

                {/* Google inspection readout */}
                {inspectResult && (
                  <div className="pt-4 border-t border-divider flex flex-col gap-2 text-[13px]">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-ink">Google Search Console</span>
                      <span className="text-[11.5px] font-mono tabular-nums text-muted">
                        {formatEventTimestamp(inspectResult.checkedAt)}
                      </span>
                    </div>
                    {inspectResult.gsc.ok ? (
                      <dl className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1">
                        <div>
                          <dt className="text-[11.5px] text-muted">Verdict</dt>
                          <dd className="font-mono font-medium text-ink">
                            {inspectResult.gsc.verdict || 'UNKNOWN'}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-[11.5px] text-muted">Coverage</dt>
                          <dd className="text-ink">
                            {inspectResult.gsc.coverageState || 'Pending crawl'}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-[11.5px] text-muted">Last crawl</dt>
                          <dd className="font-mono tabular-nums text-ink">
                            {inspectResult.gsc.lastCrawlTime
                              ? formatEventTimestamp(inspectResult.gsc.lastCrawlTime)
                              : 'Not yet crawled'}
                          </dd>
                        </div>
                      </dl>
                    ) : (
                      <p className="text-[12.5px] text-muted">
                        {inspectResult.gsc.configured
                          ? inspectResult.gsc.error || 'Google inspection returned no coverage record yet.'
                          : 'Google Search Console live inspection is not connected on this server yet. Local checks above are accurate.'}
                      </p>
                    )}
                  </div>
                )}

                {/* Indexing submission readout */}
                {submitResult && (
                  <div className="pt-4 border-t border-divider flex flex-col gap-1.5 text-[12.5px]">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-ink text-[13px]">Last indexing ping</span>
                      <span className="font-mono tabular-nums text-muted">
                        {formatEventTimestamp(submitResult.submittedAt)}
                      </span>
                    </div>
                    <p className="text-muted">
                      IndexNow:{' '}
                      <span className="font-mono text-ink">{submitResult.ping.status}</span>
                      {submitResult.ping.bingBatchStatus && (
                        <>
                          {' · '}Bing:{' '}
                          <span className="font-mono text-ink">
                            {submitResult.ping.bingBatchStatus}
                          </span>
                        </>
                      )}
                    </p>
                  </div>
                )}

                {/* Factual readiness checklist */}
                <div className="pt-4 border-t border-divider">
                  <h3 className="text-[13px] font-semibold text-ink mb-2">
                    Page readiness
                  </h3>
                  <ul className="divide-y divide-divider">
                    {checklistItems.map((item) => (
                      <li
                        key={item.id}
                        className="py-2.5 flex items-start justify-between gap-3 text-[13px]"
                      >
                        <div className="flex items-start gap-2.5 min-w-0">
                          {item.state === 'ok' ? (
                            <CheckCircle2 size={15} className="text-emerald-700 shrink-0 mt-0.5" />
                          ) : item.state === 'warn' ? (
                            <AlertTriangle size={15} className="text-amber-600 shrink-0 mt-0.5" />
                          ) : (
                            <Info size={15} className="text-muted shrink-0 mt-0.5" />
                          )}
                          <div className="min-w-0">
                            <p className="font-medium text-ink leading-snug">{item.label}</p>
                            <p className="text-[12px] text-muted leading-snug mt-0.5">
                              {item.detail}
                            </p>
                          </div>
                        </div>

                        {item.action?.to ? (
                          <Link
                            to={item.action.to}
                            className="text-[12px] font-medium text-ink hover:underline shrink-0 mt-0.5"
                          >
                            {item.action.label}
                          </Link>
                        ) : item.action?.onClick ? (
                          <button
                            type="button"
                            onClick={item.action.onClick}
                            className="text-[12px] font-medium text-ink hover:underline shrink-0 mt-0.5 cursor-pointer"
                          >
                            {item.action.label}
                          </button>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                </div>

                {/* Live server notices */}
                {activeIssues.length > 0 && (
                  <div className="pt-4 border-t border-divider flex flex-col gap-2">
                    <h3 className="text-[13px] font-semibold text-ink">Notices</h3>
                    <ul className="flex flex-col gap-2">
                      {activeIssues.map((issue, idx) => (
                        <li
                          key={`${issue.code}-${idx}`}
                          className="flex items-start gap-2 text-[12.5px] text-muted"
                        >
                          {issue.severity === 'error' ? (
                            <XCircle size={14} className="text-[#B3261E] shrink-0 mt-0.5" />
                          ) : issue.severity === 'warning' ? (
                            <AlertTriangle size={14} className="text-amber-600 shrink-0 mt-0.5" />
                          ) : (
                            <Info size={14} className="text-muted shrink-0 mt-0.5" />
                          )}
                          <span>{issue.message}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {/* Search engine connectivity summary */}
                {overview?.engines && (
                  <div className="pt-4 border-t border-divider flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] text-muted">
                    <span>
                      Google Search Console:{' '}
                      <strong className="font-medium text-ink">
                        {overview.engines.gscActive ? 'Connected' : 'Standby'}
                      </strong>
                    </span>
                    <span>
                      Bing Webmaster:{' '}
                      <strong className="font-medium text-ink">
                        {overview.engines.bingActive ? 'Connected' : 'Standby'}
                      </strong>
                    </span>
                    <span>
                      IndexNow:{' '}
                      <strong className="font-medium text-ink">
                        {overview.engines.indexNowActive ? 'Active' : 'Standby'}
                      </strong>
                    </span>
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {activeTab === 'activity' && (
          <div className="flex flex-col gap-3">
            <div className="flex items-center justify-between gap-2">
              <p className="text-[12.5px] text-muted">
                Recent crawl and indexing events for{' '}
                <span className="font-mono text-ink">@{session.username || 'yourname'}</span>
              </p>
              {isRealAuthedAccount && (
                <button
                  type="button"
                  onClick={() => void loadOverview(false)}
                  disabled={overviewLoading}
                  className="inline-flex items-center gap-1.5 text-[12px] font-medium text-muted hover:text-ink transition-colors cursor-pointer disabled:opacity-50"
                >
                  <RefreshCw size={12} className={overviewLoading ? 'animate-spin' : ''} />
                  <span>Refresh</span>
                </button>
              )}
            </div>

            {!isRealAuthedAccount ? (
              <p className="py-6 text-[13px] text-muted text-center">
                Sign in to view indexing activity.
              </p>
            ) : overviewLoading && activeEvents.length === 0 ? (
              <div className="py-8 flex items-center justify-center gap-2 text-[13px] text-muted">
                <Loader2 size={14} className="animate-spin" />
                <span>Loading activity…</span>
              </div>
            ) : activeEvents.length === 0 ? (
              <p className="py-8 text-[13px] text-muted text-center">
                No indexing events yet. Use &ldquo;Check live page&rdquo; or &ldquo;Request indexing&rdquo; to trigger your first check.
              </p>
            ) : (
              <ul className="divide-y divide-divider">
                {activeEvents.slice(0, 15).map((ev) => {
                  const outcome = formatOutcomeMeta(ev.outcome);
                  return (
                    <li
                      key={ev.id}
                      className="py-2.5 flex items-start justify-between gap-4 text-[12.5px]"
                    >
                      <div className="min-w-0">
                        <p className="font-medium text-ink truncate">
                          {formatEventLabel(ev)}
                          {ev.provider && (
                            <span className="ml-1.5 font-mono text-[11px] font-normal text-muted">
                              {ev.provider}
                            </span>
                          )}
                        </p>
                        {ev.detail && (
                          <p className="text-[12px] text-muted truncate mt-0.5">{ev.detail}</p>
                        )}
                      </div>
                      <div className="text-right shrink-0">
                        <p className={`font-medium ${outcome.toneClass}`}>{outcome.label}</p>
                        <p className="font-mono text-[11px] tabular-nums text-muted mt-0.5">
                          {formatEventTimestamp(ev.at)}
                        </p>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        )}
      </div>

      {/* Quiet owner shortcut */}
      {isOwner && (
        <div className="px-5 py-3 sm:px-6 border-t border-divider bg-surface-2/30 flex items-center justify-between gap-3">
          <span className="text-[12px] text-muted">Site owner access</span>
          <Link
            to="/admin/seo"
            className="inline-flex items-center gap-1 text-[12.5px] font-medium text-ink hover:underline"
          >
            <span>Open SEO console</span>
            <ArrowRight size={13} />
          </Link>
        </div>
      )}
    </Card>
  );
};
