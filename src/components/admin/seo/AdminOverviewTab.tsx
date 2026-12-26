import React, { useState } from 'react';
import { AlertTriangle, ExternalLink, Info, RefreshCw } from 'lucide-react';
import { formatOutcomeMeta, formatReasonLabel } from '../../dashboard/seo/types';
import { formatShortDateTime, type SeoHealthReport } from './types';

interface AdminOverviewTabProps {
  report: SeoHealthReport;
  onInspectProfile: (username: string) => void;
  onFilterProfiles: (filter: 'all' | 'indexable' | 'excluded' | 'missing_bio' | 'missing_avatar' | 'custom_seo') => void;
  onRegenerate: () => void;
  isRegenerating: boolean;
}

export const AdminOverviewTab: React.FC<AdminOverviewTabProps> = ({
  report,
  onInspectProfile,
  onFilterProfiles,
  onRegenerate,
  isRegenerating,
}) => {
  const [showAllEvents, setShowAllEvents] = useState(false);

  const canonical = report.canonicalDomain || 'https://iveo.site';
  const sitePages = report.siteSeo?.allPages || report.siteSeo?.indexablePages || [];
  const recentSubmissions = report.searchEngines.recentSubmissions || [];
  const displayedEvents = showAllEvents ? recentSubmissions : recentSubmissions.slice(0, 6);
  const warnings = report.issues.filter((i) => i.severity !== 'info').slice(0, 12);

  const crawlEndpoints = [
    { label: 'robots.txt', href: `${canonical}/robots.txt`, desc: 'Crawler allow & sitemap rules' },
    { label: 'sitemap.xml', href: `${canonical}/sitemap.xml`, desc: 'Primary sitemap index' },
    { label: 'sitemap-pages.xml', href: `${canonical}/sitemap-pages.xml`, desc: 'Core marketing & legal pages' },
    { label: 'sitemap-profiles.xml', href: `${canonical}/sitemap-profiles.xml`, desc: 'Public indexable creator profiles' },
    { label: 'llms.txt', href: `${canonical}/llms.txt`, desc: 'Structured plain-text site index' },
  ];

  return (
    <div className="flex flex-col gap-8">
      {/* KPI strip */}
      <section className="grid grid-cols-2 lg:grid-cols-4 border-y border-divider divide-y lg:divide-y-0 lg:divide-x divide-divider">
        <button
          type="button"
          onClick={() => onFilterProfiles('indexable')}
          className="py-5 pr-4 lg:pr-6 text-left hover:bg-surface-2/40 transition-colors cursor-pointer"
        >
          <p className="text-[12.5px] text-muted">Indexable profiles</p>
          <p className="mt-1.5 text-[28px] font-semibold tracking-tight text-ink tabular-nums leading-none">
            {report.metrics.indexableProfiles}
            <span className="ml-1.5 text-[14px] font-normal text-muted">
              / {report.metrics.totalProfiles}
            </span>
          </p>
        </button>

        <div className="py-5 pl-4 lg:px-6">
          <p className="text-[12.5px] text-muted">Sitemap URLs</p>
          <p className="mt-1.5 text-[28px] font-semibold tracking-tight text-ink tabular-nums leading-none">
            {report.sitemap.totalUrls}
            <span className="ml-1.5 text-[14px] font-normal text-muted">
              {report.sitemap.pages} {report.sitemap.pages === 1 ? 'file' : 'files'}
            </span>
          </p>
        </div>

        <button
          type="button"
          onClick={() => onFilterProfiles('excluded')}
          className="py-5 pr-4 lg:px-6 text-left hover:bg-surface-2/40 transition-colors cursor-pointer"
        >
          <p className="text-[12.5px] text-muted">Excluded profiles</p>
          <p className="mt-1.5 text-[28px] font-semibold tracking-tight text-ink tabular-nums leading-none">
            {report.metrics.nonIndexableProfiles}
            <span className="ml-1.5 text-[13px] font-normal text-muted">
              {report.metrics.missingBioCount} no bio
            </span>
          </p>
        </button>

        <button
          type="button"
          onClick={() => onFilterProfiles('custom_seo')}
          className="py-5 pl-4 lg:pl-6 text-left hover:bg-surface-2/40 transition-colors cursor-pointer"
        >
          <p className="text-[12.5px] text-muted">Custom metadata</p>
          <p className="mt-1.5 text-[28px] font-semibold tracking-tight text-ink tabular-nums leading-none">
            {report.metrics.customSeoCount ?? 0}
            <span className="ml-1.5 text-[13px] font-normal text-muted">
              {report.metrics.missingAvatarCount} no photo
            </span>
          </p>
        </button>
      </section>

      {/* Main 2-column grid */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
        {/* Site pages registry */}
        <section className="lg:col-span-7 flex flex-col gap-3 min-w-0">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="text-[15px] font-semibold text-ink">Site pages</h2>
              <p className="text-[12.5px] text-muted mt-0.5">
                Canonical host: <span className="font-mono text-ink">{canonical}</span>
              </p>
            </div>
            <span className="text-[12px] font-mono tabular-nums text-muted">
              {sitePages.length} routes
            </span>
          </div>

          <div className="overflow-x-auto border-t border-divider">
            <table className="w-full text-left border-collapse text-[13px]">
              <thead>
                <tr className="border-b border-divider text-[12px] text-muted">
                  <th className="py-2.5 pr-3 font-medium">Path</th>
                  <th className="py-2.5 px-3 font-medium hidden sm:table-cell">Robots</th>
                  <th className="py-2.5 px-3 font-medium text-right hidden sm:table-cell">Priority</th>
                  <th className="py-2.5 pl-3 font-medium text-right">Open</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-divider">
                {sitePages.map((pg) => {
                  const isIndex = pg.robots !== 'noindex, nofollow';
                  const href = `${canonical}${pg.path === '/' ? '/' : pg.path}`;
                  return (
                    <tr key={pg.slug} className="hover:bg-surface-2/40 transition-colors">
                      <td className="py-2.5 pr-3 min-w-0 max-w-[260px]">
                        <p className="font-mono text-[12.5px] font-medium text-ink truncate">
                          {pg.path}
                        </p>
                        <p className="text-[11.5px] text-muted truncate mt-0.5">{pg.title}</p>
                      </td>
                      <td className="py-2.5 px-3 hidden sm:table-cell whitespace-nowrap">
                        <span
                          className={`font-mono text-[11.5px] ${
                            isIndex ? 'text-emerald-700' : 'text-muted'
                          }`}
                        >
                          {pg.robots || 'index, follow'}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-[12px] text-muted hidden sm:table-cell">
                        {pg.sitemapPriority || '—'}
                      </td>
                      <td className="py-2.5 pl-3 text-right whitespace-nowrap">
                        <a
                          href={href}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center justify-center p-1 text-muted hover:text-ink transition-colors"
                          aria-label={`Open ${pg.path}`}
                        >
                          <ExternalLink size={13} />
                        </a>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>

        {/* Right column: crawl files & activity */}
        <div className="lg:col-span-5 flex flex-col gap-8 min-w-0">
          {/* Crawl endpoints */}
          <section className="flex flex-col gap-3">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-[15px] font-semibold text-ink">Crawl files</h2>
              <button
                type="button"
                onClick={onRegenerate}
                disabled={isRegenerating}
                className="inline-flex items-center gap-1.5 text-[12px] font-medium text-muted hover:text-ink transition-colors cursor-pointer disabled:opacity-50"
              >
                <RefreshCw size={12} className={isRegenerating ? 'animate-spin' : ''} />
                <span>Rebuild</span>
              </button>
            </div>

            <ul className="border-t border-divider divide-y divide-divider text-[13px]">
              {crawlEndpoints.map((ep) => (
                <li key={ep.label} className="py-2.5 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="font-mono text-[12.5px] font-medium text-ink truncate">
                      /{ep.label}
                    </p>
                    <p className="text-[11.5px] text-muted truncate">{ep.desc}</p>
                  </div>
                  <a
                    href={ep.href}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-[12px] text-muted hover:text-ink transition-colors shrink-0"
                  >
                    <span>Open</span>
                    <ExternalLink size={11.5} />
                  </a>
                </li>
              ))}
            </ul>
            <p className="text-[11.5px] text-muted font-mono tabular-nums">
              Last generated: {formatShortDateTime(report.sitemap.lastGeneratedAt)}
            </p>
          </section>

          {/* Engine connectivity quick readout */}
          <section className="flex flex-col gap-2.5 border-t border-divider pt-5">
            <h2 className="text-[15px] font-semibold text-ink">Search engines</h2>
            <dl className="divide-y divide-divider text-[13px]">
              <div className="py-2 flex items-center justify-between gap-2">
                <dt className="text-muted">Google Search Console</dt>
                <dd
                  className={`font-medium ${
                    report.searchEngines.gscConfigured ? 'text-emerald-700' : 'text-muted'
                  }`}
                >
                  {report.searchEngines.gscConfigured ? 'Connected' : 'Not configured'}
                </dd>
              </div>
              <div className="py-2 flex items-center justify-between gap-2">
                <dt className="text-muted">Bing Webmaster API</dt>
                <dd
                  className={`font-medium ${
                    report.searchEngines.bingConfigured ? 'text-emerald-700' : 'text-muted'
                  }`}
                >
                  {report.searchEngines.bingConfigured ? 'Connected' : 'Not configured'}
                </dd>
              </div>
              <div className="py-2 flex items-center justify-between gap-2">
                <dt className="text-muted">IndexNow</dt>
                <dd
                  className={`font-medium ${
                    report.searchEngines.indexNowConfigured ? 'text-emerald-700' : 'text-muted'
                  }`}
                >
                  {report.searchEngines.indexNowConfigured ? 'Active' : 'Not configured'}
                </dd>
              </div>
            </dl>
          </section>
        </div>
      </div>

      {/* Profile notices */}
      {warnings.length > 0 && (
        <section className="flex flex-col gap-3 border-t border-divider pt-6">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-[15px] font-semibold text-ink">Profile notices</h2>
            <span className="text-[12px] font-mono tabular-nums text-muted">
              {warnings.length} flagged
            </span>
          </div>
          <ul className="divide-y divide-divider text-[13px]">
            {warnings.map((issue, idx) => (
              <li
                key={`${issue.username}-${issue.code}-${idx}`}
                className="py-2.5 flex items-center justify-between gap-3"
              >
                <div className="flex items-start gap-2.5 min-w-0">
                  {issue.severity === 'warning' ? (
                    <AlertTriangle size={14} className="text-amber-600 shrink-0 mt-0.5" />
                  ) : (
                    <Info size={14} className="text-muted shrink-0 mt-0.5" />
                  )}
                  <div className="min-w-0">
                    <span className="font-mono font-medium text-ink mr-2">@{issue.username}</span>
                    <span className="text-muted">{issue.message}</span>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => onInspectProfile(issue.username)}
                  className="text-[12px] font-medium text-ink hover:underline shrink-0 cursor-pointer"
                >
                  Inspect
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* Recent submission events */}
      <section className="flex flex-col gap-3 border-t border-divider pt-6">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-[15px] font-semibold text-ink">Recent indexing activity</h2>
          {recentSubmissions.length > 6 && (
            <button
              type="button"
              onClick={() => setShowAllEvents((prev) => !prev)}
              className="text-[12px] font-medium text-muted hover:text-ink transition-colors cursor-pointer"
            >
              {showAllEvents ? 'Show less' : `Show all (${recentSubmissions.length})`}
            </button>
          )}
        </div>

        {displayedEvents.length === 0 ? (
          <p className="py-6 text-[13px] text-muted text-center">
            No indexing events recorded yet. Rebuild sitemaps or submit a profile to log activity.
          </p>
        ) : (
          <ul className="divide-y divide-divider text-[12.5px]">
            {displayedEvents.map((ev, idx) => {
              const outcome = formatOutcomeMeta(ev.outcome || (ev.status === 'ok' ? 'success' : 'info'));
              return (
                <li
                  key={`${ev.timestamp}-${idx}`}
                  className="py-2.5 flex items-start justify-between gap-4"
                >
                  <div className="min-w-0">
                    <p className="font-medium text-ink truncate">
                      {ev.engine}
                      {ev.scope && (
                        <span className="ml-1.5 font-mono text-[11.5px] font-normal text-muted">
                          {ev.scope}
                        </span>
                      )}
                    </p>
                    <p className="text-[12px] text-muted truncate mt-0.5">
                      {ev.detail || ev.targetUrl || formatReasonLabel(ev.status)}
                    </p>
                  </div>
                  <div className="text-right shrink-0">
                    <p className={`font-medium ${outcome.toneClass}`}>{outcome.label}</p>
                    <p className="font-mono text-[11px] tabular-nums text-muted mt-0.5">
                      {formatShortDateTime(ev.timestamp)}
                    </p>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
};
