import React, { useState } from 'react';
import { ExternalLink, Loader2, Search } from 'lucide-react';
import { Button } from '../../ui/Button';
import { formatReasonLabel } from '../../dashboard/seo/types';
import {
  formatShortDate,
  type ProfileFilter,
  type SeoHealthReport,
} from './types';

interface AdminProfilesTabProps {
  report: SeoHealthReport;
  query: string;
  filter: ProfileFilter;
  loading: boolean;
  onQueryChange: (q: string) => void;
  onFilterChange: (filter: ProfileFilter) => void;
  onSearchSubmit: (e: React.FormEvent) => void;
  onPageChange: (page: number) => void;
  onInspect: (username: string) => void;
  onSubmitUrl: (username: string) => void;
  submittingUsername: string | null;
  onOpenBilling: (username: string) => void;
  onResetBackground: (username: string) => void;
  moderatingUsername: string | null;
}

const FILTER_OPTIONS: Array<{ id: ProfileFilter; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'indexable', label: 'Indexable' },
  { id: 'excluded', label: 'Excluded' },
  { id: 'missing_bio', label: 'Missing bio' },
  { id: 'missing_avatar', label: 'Missing photo' },
  { id: 'custom_seo', label: 'Custom SEO' },
];

export const AdminProfilesTab: React.FC<AdminProfilesTabProps> = ({
  report,
  query,
  filter,
  loading,
  onQueryChange,
  onFilterChange,
  onSearchSubmit,
  onPageChange,
  onInspect,
  onSubmitUrl,
  submittingUsername,
  onOpenBilling,
  onResetBackground,
  moderatingUsername,
}) => {
  const [confirmBgReset, setConfirmBgReset] = useState<string | null>(null);
  const pagination = report.profilesPagination;

  return (
    <div className="flex flex-col gap-5">
      {/* Search & filter row */}
      <div className="flex flex-col gap-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <form onSubmit={onSearchSubmit} className="flex items-center gap-2 flex-1 max-w-md">
            <div className="relative flex-1 min-w-0">
              <Search
                size={14}
                className="absolute left-3 top-1/2 -translate-y-1/2 text-muted pointer-events-none"
              />
              <input
                type="text"
                value={query}
                onChange={(e) => onQueryChange(e.target.value)}
                placeholder="Search by handle, name, or reason"
                aria-label="Search profiles"
                className="w-full h-9 pl-9 pr-3 bg-surface border border-border rounded-[9px] text-[13px] text-ink placeholder:text-muted/70 focus-visible:outline-2 focus-visible:outline-ink"
              />
            </div>
            <Button type="submit" variant="secondary" size="sm" disabled={loading}>
              Search
            </Button>
          </form>

          <p className="text-[12.5px] font-mono tabular-nums text-muted">
            {pagination ? `${pagination.total} matching` : `${report.profiles.length} shown`}
          </p>
        </div>

        {/* Underline filter bar */}
        <div
          className="flex items-center gap-5 border-b border-divider overflow-x-auto"
          role="tablist"
          aria-label="Filter profiles"
        >
          {FILTER_OPTIONS.map((opt) => {
            const active = filter === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => onFilterChange(opt.id)}
                className={`py-2.5 text-[12.5px] font-medium whitespace-nowrap border-b-2 -mb-px transition-colors cursor-pointer ${
                  active
                    ? 'border-ink text-ink'
                    : 'border-transparent text-muted hover:text-ink'
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Table */}
      {loading && report.profiles.length === 0 ? (
        <div className="py-12 flex items-center justify-center gap-2 text-[13px] text-muted">
          <Loader2 size={15} className="animate-spin" />
          <span>Loading profiles…</span>
        </div>
      ) : report.profiles.length === 0 ? (
        <div className="py-12 text-center text-[13px] text-muted">
          No profiles match the current search and filter.
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-[13px]">
            <thead>
              <tr className="border-b border-divider text-[12px] text-muted">
                <th className="py-2.5 pr-3 font-medium">Profile</th>
                <th className="py-2.5 px-3 font-medium">Status</th>
                <th className="py-2.5 px-3 font-medium hidden md:table-cell">Bio</th>
                <th className="py-2.5 px-3 font-medium hidden md:table-cell">Photo</th>
                <th className="py-2.5 px-3 font-medium hidden lg:table-cell">Meta</th>
                <th className="py-2.5 px-3 font-medium hidden lg:table-cell">Updated</th>
                <th className="py-2.5 pl-3 font-medium text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-divider">
              {report.profiles.map((prof) => {
                const isConfirmingReset = confirmBgReset === prof.username;
                const isSubmitting = submittingUsername === prof.username;
                const isModerating = moderatingUsername === prof.username;

                return (
                  <tr
                    key={prof.username}
                    className="hover:bg-surface-2/40 transition-colors"
                  >
                    <td className="py-2.5 pr-3 min-w-[160px]">
                      <div className="flex items-center gap-1.5">
                        <a
                          href={`/@${encodeURIComponent(prof.username)}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="font-mono text-[12.5px] font-medium text-ink hover:underline inline-flex items-center gap-1"
                        >
                          <span>@{prof.username}</span>
                          <ExternalLink size={11} className="text-muted shrink-0" />
                        </a>
                      </div>
                      {prof.displayName && (
                        <p className="text-[11.5px] text-muted truncate max-w-[200px]">
                          {prof.displayName}
                        </p>
                      )}
                    </td>

                    <td className="py-2.5 px-3 whitespace-nowrap">
                      <span
                        className={`text-[12.5px] font-medium ${
                          prof.indexable ? 'text-emerald-700' : 'text-amber-700'
                        }`}
                      >
                        {prof.indexable ? 'Indexable' : formatReasonLabel(prof.reason)}
                      </span>
                    </td>

                    <td className="py-2.5 px-3 hidden md:table-cell text-[12.5px] text-muted">
                      {prof.hasBio ? 'Yes' : 'Missing'}
                    </td>

                    <td className="py-2.5 px-3 hidden md:table-cell text-[12.5px] text-muted">
                      {prof.hasAvatar ? 'Yes' : 'Monogram'}
                    </td>

                    <td className="py-2.5 px-3 hidden lg:table-cell text-[12.5px] text-muted">
                      {prof.customSeo ? 'Custom' : 'Auto'}
                    </td>

                    <td className="py-2.5 px-3 hidden lg:table-cell font-mono tabular-nums text-[12px] text-muted whitespace-nowrap">
                      {formatShortDate(prof.updatedAt)}
                    </td>

                    <td className="py-2.5 pl-3 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-3 text-[12px] font-medium">
                        <button
                          type="button"
                          onClick={() => onInspect(prof.username)}
                          className="text-ink hover:underline cursor-pointer"
                        >
                          Inspect
                        </button>
                        {prof.indexable && (
                          <button
                            type="button"
                            onClick={() => onSubmitUrl(prof.username)}
                            disabled={isSubmitting}
                            className="text-muted hover:text-ink cursor-pointer disabled:opacity-50"
                          >
                            {isSubmitting ? 'Sending…' : 'Ping'}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => onOpenBilling(prof.username)}
                          className="text-muted hover:text-ink cursor-pointer hidden sm:inline"
                        >
                          Billing
                        </button>
                        {isConfirmingReset ? (
                          <span className="inline-flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => {
                                setConfirmBgReset(null);
                                onResetBackground(prof.username);
                              }}
                              disabled={isModerating}
                              className="text-[#B3261E] hover:underline cursor-pointer disabled:opacity-50"
                            >
                              {isModerating ? 'Resetting…' : 'Confirm'}
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmBgReset(null)}
                              className="text-muted hover:text-ink cursor-pointer"
                            >
                              Cancel
                            </button>
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmBgReset(prof.username)}
                            className="text-muted hover:text-[#B3261E] cursor-pointer hidden sm:inline"
                          >
                            Reset BG
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* Pagination */}
      {pagination && pagination.totalPages > 1 && (
        <div className="pt-3 border-t border-divider flex items-center justify-between gap-3 text-[12.5px]">
          <span className="font-mono tabular-nums text-muted">
            Page {pagination.page} of {pagination.totalPages}
          </span>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={pagination.page <= 1 || loading}
              onClick={() => onPageChange(pagination.page - 1)}
            >
              Previous
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={pagination.page >= pagination.totalPages || loading}
              onClick={() => onPageChange(pagination.page + 1)}
            >
              Next
            </Button>
          </div>
        </div>
      )}
    </div>
  );
};
