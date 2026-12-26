import React from 'react';
import {
  AlertTriangle,
  ExternalLink,
  Info,
  Loader2,
  Search,
  Send,
  XCircle,
} from 'lucide-react';
import { Button } from '../../ui/Button';
import { SearchPreview } from '../../dashboard/seo/SearchPreview';
import { formatReasonLabel } from '../../dashboard/seo/types';
import {
  formatShortDateTime,
  type AdminValidationResult,
} from './types';

interface AdminInspectorTabProps {
  username: string;
  onUsernameChange: (val: string) => void;
  validating: boolean;
  submitting: boolean;
  validation: AdminValidationResult | null;
  gscResult: any;
  submitMessage: string | null;
  onValidate: (e?: React.FormEvent) => void;
  onInspectGsc: () => void;
  onSubmitUrl: (target: string) => void;
  canonicalDomain: string;
}

export const AdminInspectorTab: React.FC<AdminInspectorTabProps> = ({
  username,
  onUsernameChange,
  validating,
  submitting,
  validation,
  gscResult,
  submitMessage,
  onValidate,
  onInspectGsc,
  onSubmitUrl,
  canonicalDomain,
}) => {
  const cleanHandle = username.trim().replace(/^@+/, '').toLowerCase();
  const previewCanonical =
    validation?.canonical ||
    `${canonicalDomain}/@${encodeURIComponent(validation?.username || cleanHandle || 'handle')}`;
  const previewOg =
    validation?.ogImage ||
    `/api/og?u=${encodeURIComponent(validation?.username || cleanHandle || '')}`;

  return (
    <div className="flex flex-col gap-8">
      {/* Lookup bar */}
      <form
        onSubmit={onValidate}
        className="flex flex-col sm:flex-row sm:items-center gap-2.5 pb-6 border-b border-divider"
      >
        <div className="relative flex-1 min-w-0 max-w-md">
          <Search
            size={14}
            className="absolute left-3 top-1/2 -translate-y-1/2 text-muted pointer-events-none"
          />
          <input
            type="text"
            value={username}
            onChange={(e) => onUsernameChange(e.target.value)}
            placeholder="Enter creator handle (e.g. maya)"
            aria-label="Creator handle to inspect"
            className="w-full h-10 pl-9 pr-3 bg-surface border border-border rounded-[10px] text-[13.5px] text-ink placeholder:text-muted/70 focus-visible:outline-2 focus-visible:outline-ink"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" variant="primary" size="sm" disabled={validating || !cleanHandle}>
            {validating ? <Loader2 size={13.5} className="animate-spin" /> : null}
            <span>Check SEO</span>
          </Button>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={validating || !cleanHandle}
            onClick={onInspectGsc}
          >
            Inspect in Google
          </Button>
          {validation?.found && validation.indexable && (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={submitting}
              onClick={() => onSubmitUrl(validation.username)}
            >
              {submitting ? (
                <Loader2 size={13.5} className="animate-spin" />
              ) : (
                <Send size={13} />
              )}
              <span>Ping IndexNow</span>
            </Button>
          )}
        </div>
      </form>

      {submitMessage && (
        <p className="text-[13px] text-emerald-700 font-medium -mt-4">{submitMessage}</p>
      )}

      {!validation ? (
        <p className="py-10 text-center text-[13.5px] text-muted">
          Enter any creator handle above to inspect HTTP status, robots directives, metadata previews, and Google Search Console coverage.
        </p>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
          {/* Left: metadata + checks */}
          <div className="lg:col-span-6 flex flex-col gap-6 min-w-0">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h2 className="text-[18px] font-semibold text-ink font-mono truncate">
                  @{validation.username}
                </h2>
                {validation.displayName && (
                  <p className="text-[13px] text-muted truncate">{validation.displayName}</p>
                )}
              </div>
              {validation.found && (
                <a
                  href={`/@${encodeURIComponent(validation.username)}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-[12.5px] font-medium text-muted hover:text-ink shrink-0"
                >
                  <span>Open page</span>
                  <ExternalLink size={12} />
                </a>
              )}
            </div>

            {/* Flat metrics */}
            <dl className="grid grid-cols-2 sm:grid-cols-4 gap-y-4 gap-x-4 py-4 border-y border-divider text-[13px]">
              <div>
                <dt className="text-[11.5px] text-muted">Status</dt>
                <dd
                  className={`mt-1 font-semibold ${
                    validation.indexable ? 'text-emerald-700' : 'text-amber-700'
                  }`}
                >
                  {validation.indexable ? 'Indexable' : formatReasonLabel(validation.reason)}
                </dd>
              </div>
              <div>
                <dt className="text-[11.5px] text-muted">HTTP</dt>
                <dd className="mt-1 font-mono font-semibold tabular-nums text-ink">
                  {validation.httpStatus}
                </dd>
              </div>
              <div>
                <dt className="text-[11.5px] text-muted">Robots</dt>
                <dd className="mt-1 font-mono text-[12.5px] text-ink truncate">
                  {validation.robotsDirective || '—'}
                </dd>
              </div>
              <div>
                <dt className="text-[11.5px] text-muted">Sitemap</dt>
                <dd className="mt-1 font-medium text-ink">
                  {validation.indexable ? 'Included' : 'Excluded'}
                </dd>
              </div>
            </dl>

            {/* Factual checks */}
            {validation.checks && (
              <dl className="divide-y divide-divider text-[13px]">
                <div className="py-2 flex items-center justify-between gap-2">
                  <dt className="text-muted">Bio length</dt>
                  <dd className="font-mono tabular-nums text-ink">
                    {validation.checks.bioLength} chars
                  </dd>
                </div>
                <div className="py-2 flex items-center justify-between gap-2">
                  <dt className="text-muted">Title / Description</dt>
                  <dd className="font-mono tabular-nums text-ink">
                    {validation.checks.titleLength}/60 · {validation.checks.descriptionLength}/160
                  </dd>
                </div>
                <div className="py-2 flex items-center justify-between gap-2">
                  <dt className="text-muted">Public content</dt>
                  <dd className="font-mono tabular-nums text-ink">
                    {validation.checks.publicLinkCount} links · {validation.checks.socialCount} socials · {validation.checks.activeBlockCount} blocks
                  </dd>
                </div>
                <div className="py-2 flex items-center justify-between gap-2">
                  <dt className="text-muted">Profile photo</dt>
                  <dd className="text-ink">
                    {validation.checks.hasAvatar ? 'Custom upload' : 'Generated monogram'}
                  </dd>
                </div>
                <div className="py-2 flex items-center justify-between gap-2">
                  <dt className="text-muted">Custom SEO overrides</dt>
                  <dd className="text-ink">
                    {validation.checks.hasCustomTitle || validation.checks.hasCustomDescription
                      ? 'Yes'
                      : 'Automatic'}
                  </dd>
                </div>
                <div className="py-2 flex items-center justify-between gap-2">
                  <dt className="text-muted">Last updated</dt>
                  <dd className="font-mono tabular-nums text-muted text-[12px]">
                    {formatShortDateTime(validation.checks.updatedAt)}
                  </dd>
                </div>
              </dl>
            )}

            {/* GSC result */}
            {gscResult && (
              <div className="pt-4 border-t border-divider flex flex-col gap-2 text-[13px]">
                <h3 className="font-semibold text-ink">Google Search Console</h3>
                {gscResult.ok ? (
                  <dl className="divide-y divide-divider">
                    <div className="py-1.5 flex items-center justify-between gap-2">
                      <dt className="text-muted">Verdict</dt>
                      <dd className="font-mono font-medium text-ink">
                        {gscResult.verdict || 'UNKNOWN'}
                      </dd>
                    </div>
                    <div className="py-1.5 flex items-center justify-between gap-2">
                      <dt className="text-muted">Coverage</dt>
                      <dd className="text-ink">{gscResult.coverageState || 'Pending'}</dd>
                    </div>
                    <div className="py-1.5 flex items-center justify-between gap-2">
                      <dt className="text-muted">Last crawl</dt>
                      <dd className="font-mono tabular-nums text-muted text-[12px]">
                        {gscResult.lastCrawlTime
                          ? formatShortDateTime(gscResult.lastCrawlTime)
                          : 'Not yet crawled'}
                      </dd>
                    </div>
                  </dl>
                ) : (
                  <p className="text-[12.5px] text-muted">
                    {gscResult.configured
                      ? gscResult.error || 'No Google coverage record returned.'
                      : 'Google Search Console is not connected yet. Configure it in the Integrations tab.'}
                  </p>
                )}
              </div>
            )}

            {/* Issues */}
            {validation.issues && validation.issues.length > 0 && (
              <div className="pt-4 border-t border-divider flex flex-col gap-2">
                <h3 className="text-[13px] font-semibold text-ink">Diagnostics</h3>
                <ul className="flex flex-col gap-2">
                  {validation.issues.map((issue, idx) => (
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
          </div>

          {/* Right: Live preview */}
          <div className="lg:col-span-6 min-w-0">
            <SearchPreview
              username={validation.username}
              displayName={validation.displayName}
              title={validation.title || `${validation.username} | Iveo`}
              description={validation.description || `View links and socials for @${validation.username} on Iveo.`}
              canonicalUrl={previewCanonical}
              ogImageSrc={previewOg}
              hideFromSearch={!validation.indexable}
            />
          </div>
        </div>
      )}
    </div>
  );
};
