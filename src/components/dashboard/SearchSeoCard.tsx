import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, Check, CheckCircle2, Loader2, Search, XCircle } from 'lucide-react';
import { Card } from '../ui/Card';
import { Button } from '../ui/Button';
import { useIveoSession } from '../../auth/useIvioSession';
import { useToast } from '../ui/Toast';
import { sanitizeSeoField } from '../../lib/integrations';
import { buildProfileSeoDescription, buildProfileSeoTitle } from '../../lib/seoMeta';
import { isOwnerEmail } from '../../lib/plan';
import { buildAuthHeaders } from '../../lib/clerkTokenBridge';

interface LiveSeoValidation {
  username: string;
  indexable: boolean;
  httpStatus: number;
  robotsDirective?: string;
  reason: string;
  canonical: string | null;
  title: string | null;
  description: string | null;
  issues: Array<{
    severity: 'error' | 'warning' | 'info';
    code: string;
    message: string;
  }>;
}

export const SearchSeoCard: React.FC = () => {
  const session = useIveoSession();
  const { showToast } = useToast();

  const [seoTitle, setSeoTitle] = useState(session.customSeoTitle || '');
  const [seoDesc, setSeoDesc] = useState(session.customSeoDescription || '');
  const [isSaving, setIsSaving] = useState(false);
  const [justSaved, setJustSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [checkingLiveSeo, setCheckingLiveSeo] = useState(false);
  const [liveSeoResult, setLiveSeoResult] = useState<LiveSeoValidation | null>(null);
  const [liveSeoError, setLiveSeoError] = useState<string | null>(null);

  useEffect(() => {
    setSeoTitle(session.customSeoTitle || '');
    setSeoDesc(session.customSeoDescription || '');
  }, [session.customSeoTitle, session.customSeoDescription]);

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
    } catch {
      setError('Could not reset SEO metadata.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleCheckLiveSeo = async () => {
    if (!session.username) return;
    setCheckingLiveSeo(true);
    setLiveSeoError(null);
    try {
      const headers = await buildAuthHeaders({
        ...(session.userId ? { 'x-user-id': session.userId } : {}),
        ...(session.primaryEmail ? { 'x-user-email': session.primaryEmail } : {}),
      });
      const res = await fetch(
        `/api/seo/me/validate?u=${encodeURIComponent(session.username)}`,
        { headers, cache: 'no-store' }
      );
      const data = await res.json().catch(() => null);
      if (res.ok && data?.ok && data.validation) {
        setLiveSeoResult(data.validation);
      } else {
        setLiveSeoError(data?.message || 'Could not validate live profile SEO.');
      }
    } catch {
      setLiveSeoError('Network error checking live profile SEO.');
    } finally {
      setCheckingLiveSeo(false);
    }
  };

  const isOwner = Boolean(session.isSignedIn && isOwnerEmail(session.primaryEmail));

  return (
    <Card className="flex flex-col gap-5">
      <div>
        <h3 className="text-[16px] font-semibold text-ink leading-tight">
          SEO &amp; search
        </h3>
        <p className="mt-1 text-[13px] text-muted">
          Control how your page appears on Google and social search previews.
        </p>
      </div>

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

        {/* Live Google Search Preview */}
        <div className="p-3.5 rounded-[12px] bg-surface-2/60 border border-border flex flex-col gap-1">
          <span className="text-[11px] font-medium text-muted">
            Search preview
          </span>
          <span className="text-[12px] text-muted truncate font-mono">
            {previewUrl}
          </span>
          <span className="text-[15px] font-medium text-[#1a0dab] leading-snug truncate">
            {previewTitle}
          </span>
          <p className="text-[12px] text-muted line-clamp-2 leading-relaxed">
            {previewDesc}
          </p>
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

      {/* Live Profile SEO Checker (for every user) */}
      {session.isSignedIn && session.username && (
        <div className="pt-4 border-t border-divider flex flex-col gap-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="min-w-0">
              <h4 className="text-[14px] font-semibold text-ink leading-tight">
                Live profile SEO
              </h4>
              <p className="mt-0.5 text-[12px] text-muted">
                Verify your public page&apos;s canonical URL, meta tags, and search indexability.
              </p>
            </div>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={handleCheckLiveSeo}
              disabled={checkingLiveSeo}
              className="shrink-0 !h-8 !min-h-0 !px-3 !text-[12px] !rounded-[8px]"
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
          </div>

          {liveSeoError && (
            <p className="text-[12px] text-[color:var(--error,#B3261E)]">{liveSeoError}</p>
          )}

          {liveSeoResult && (
            <div className="p-3.5 rounded-[12px] border border-border bg-surface-2/50 flex flex-col gap-2">
              <div className="flex flex-wrap items-center gap-2 text-[12px]">
                <span
                  className={`inline-flex items-center gap-1 font-medium ${
                    liveSeoResult.indexable ? 'text-emerald-700' : 'text-amber-700'
                  }`}
                >
                  {liveSeoResult.indexable ? (
                    <CheckCircle2 size={13} />
                  ) : (
                    <AlertTriangle size={13} />
                  )}
                  <span>
                    {liveSeoResult.indexable
                      ? 'Indexable'
                      : `Not indexable (${liveSeoResult.reason})`}
                  </span>
                </span>
                <span className="px-2 py-0.5 rounded bg-surface border border-border font-mono text-ink">
                  HTTP {liveSeoResult.httpStatus}
                </span>
                {liveSeoResult.robotsDirective && (
                  <span className="px-2 py-0.5 rounded bg-surface border border-border font-mono text-muted">
                    {liveSeoResult.robotsDirective}
                  </span>
                )}
              </div>

              {liveSeoResult.canonical && (
                <div className="text-[11.5px] font-mono text-muted truncate">
                  {liveSeoResult.canonical}
                </div>
              )}

              {liveSeoResult.issues.length > 0 && (
                <ul className="flex flex-col gap-1 pt-1 border-t border-divider">
                  {liveSeoResult.issues.map((issue, idx) => (
                    <li
                      key={`${issue.code}-${idx}`}
                      className="text-[12px] flex items-start gap-2 text-muted"
                    >
                      {issue.severity === 'error' ? (
                        <XCircle size={13} className="text-red-500 shrink-0 mt-0.5" />
                      ) : (
                        <AlertTriangle size={13} className="text-amber-500 shrink-0 mt-0.5" />
                      )}
                      <span>{issue.message}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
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
