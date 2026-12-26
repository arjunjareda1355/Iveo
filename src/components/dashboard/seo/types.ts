export interface SeoIssue {
  username?: string;
  severity: 'error' | 'warning' | 'info';
  code: string;
  message: string;
}

export interface SeoProfileChecks {
  bioLength: number;
  hasAvatar: boolean;
  hasCustomTitle: boolean;
  hasCustomDescription: boolean;
  titleLength: number;
  descriptionLength: number;
  activeBlockCount: number;
  publicLinkCount: number;
  socialCount: number;
  sitemapIncluded: boolean;
  updatedAt: string | null;
}

export interface LiveSeoValidation {
  username: string;
  displayName?: string;
  found?: boolean;
  indexable: boolean;
  httpStatus: number;
  robotsDirective?: string;
  reason: string;
  hideFromSearch?: boolean;
  customSeoTitle?: string | null;
  customSeoDescription?: string | null;
  canonical: string | null;
  title: string | null;
  description: string | null;
  ogImage?: string | null;
  checks?: SeoProfileChecks;
  issues: SeoIssue[];
}

export interface SeoActivityEvent {
  id: string;
  at: string;
  type: string;
  provider: string;
  targetUrl: string;
  httpStatus: number | null;
  outcome: 'success' | 'failed' | 'rate_limited' | 'not_configured' | 'info';
  detail?: string;
}

export interface UserSeoOverview {
  username: string;
  isAdmin: boolean;
  canonicalDomain: string;
  publicUrl?: string;
  ogImageUrl?: string;
  hideFromSearch?: boolean;
  customSeoTitle?: string | null;
  customSeoDescription?: string | null;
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

export interface GscInspectResult {
  configured: boolean;
  ok: boolean;
  siteUrl?: string;
  verdict?: string;
  coverageState?: string;
  lastCrawlTime?: string;
  error?: string;
}

export interface InspectResponseState {
  targetUrl: string;
  sitemapUrl?: string;
  sitemapIncluded?: boolean;
  gsc: GscInspectResult;
  checkedAt: string;
}

export interface SubmitResponseState {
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

export function formatCooldownTimer(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

export function formatEventTimestamp(iso: string): string {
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

export function formatEventLabel(ev: Pick<SeoActivityEvent, 'type'>): string {
  switch (ev.type) {
    case 'creator_ping':
      return 'Indexing requested';
    case 'admin_ping':
      return 'Manual re-index ping';
    case 'indexnow_ping':
      return 'IndexNow submission';
    case 'url_batch_submit':
      return 'Bing URL submission';
    case 'url_inspect':
      return 'URL inspection';
    case 'sitemap_submit':
      return 'Sitemap sync';
    case 'profile_created':
      return 'Profile created';
    case 'profile_updated':
      return 'Profile SEO refreshed';
    case 'profile_renamed':
      return 'Handle updated';
    default:
      return ev.type.replace(/_/g, ' ');
  }
}

export function formatOutcomeMeta(outcome?: string): {
  label: string;
  toneClass: string;
} {
  switch (outcome) {
    case 'success':
      return { label: 'Delivered', toneClass: 'text-emerald-700' };
    case 'rate_limited':
      return { label: 'Cooldown', toneClass: 'text-amber-700' };
    case 'failed':
      return { label: 'Failed', toneClass: 'text-[#B3261E]' };
    case 'not_configured':
      return { label: 'Standby', toneClass: 'text-muted' };
    default:
      return { label: 'Updated', toneClass: 'text-muted' };
  }
}

export function formatReasonLabel(reason: string): string {
  switch (reason) {
    case 'eligible_public_profile':
      return 'Ready for search';
    case 'hide_from_search_enabled':
      return 'Hidden by you';
    case 'empty_profile':
      return 'Needs content';
    case 'private_profile':
      return 'Private';
    case 'unpublished_profile':
      return 'Unpublished';
    case 'deleted_profile':
      return 'Deleted';
    case 'suspended_profile':
      return 'Suspended';
    case 'not_found':
      return 'Not found';
    case 'private_route':
    case 'reserved_system_route':
      return 'Reserved route';
    case 'invalid_username':
      return 'Invalid handle';
    default:
      return reason.replace(/_/g, ' ');
  }
}
