import type { LiveSeoValidation } from '../../dashboard/seo/types';

export type AdminSeoTab = 'overview' | 'profiles' | 'inspector' | 'integrations' | 'billing';

export type ProfileFilter =
  | 'all'
  | 'indexable'
  | 'excluded'
  | 'missing_bio'
  | 'missing_avatar'
  | 'custom_seo';

export interface SiteSeoPageEntry {
  slug: string;
  path: string;
  canonicalUrl?: string;
  title: string;
  description?: string;
  robots?: string;
  sitemapPriority?: string | null;
  sitemapChangefreq?: string | null;
  keywords?: readonly string[];
}

export interface GscConfigSummary {
  configured: boolean;
  source?: 'env' | 'stored' | 'none';
  hasSavedFile?: boolean;
  hasEnv?: boolean;
  error?: string | null;
  serviceAccountEmail?: string | null;
  projectId?: string | null;
  privateKeyIdPreview?: string | null;
  propertyUrl?: string;
  updatedAt?: string | null;
  updatedBy?: string | null;
  lastTestAt?: string | null;
  lastTestStatus?: string | null;
  lastPermissionLevel?: string | null;
  lastError?: string | null;
  encryptionKeyStatus?: string;
}

export interface SeoRecentSubmission {
  engine: string;
  provider?: string;
  scope?: string;
  status: string;
  outcome?: string;
  httpStatus?: number | null;
  detail?: string;
  targetUrl?: string;
  timestamp: string;
}

export interface SeoProfileSummary {
  username: string;
  displayName: string;
  status: string;
  indexable: boolean;
  reason: string;
  hasBio: boolean;
  hasAvatar: boolean;
  customSeo: boolean;
  updatedAt: string;
}

export interface SeoHealthReport {
  generatedAt: string;
  canonicalDomain: string;
  siteSeo?: {
    indexablePages: SiteSeoPageEntry[];
    allPages?: SiteSeoPageEntry[];
    structuredDataTypes: string[];
  };
  metrics: {
    totalProfiles: number;
    indexableProfiles: number;
    nonIndexableProfiles: number;
    missingBioCount: number;
    missingAvatarCount: number;
    customSeoCount?: number;
  };
  sitemap: {
    url: string;
    totalUrls: number;
    pages: number;
    lastGeneratedAt: string | null;
    lastInvalidatedAt: string | null;
    lastInvalidationReason: string | null;
  };
  searchEngines: {
    gscConfigured: boolean;
    gscHasEnv?: boolean;
    gscHasSavedFile?: boolean;
    gscSource?: 'env' | 'stored' | 'none';
    gscError?: string | null;
    gscSiteUrl?: string;
    bingConfigured: boolean;
    indexNowConfigured: boolean;
    googleSearchConsole?: GscConfigSummary;
    indexNow?: {
      configured: boolean;
      keyFileUrl?: string | null;
      source?: string;
    };
    recentSubmissions?: SeoRecentSubmission[];
  };
  issues: Array<{
    username: string;
    severity: 'error' | 'warning' | 'info';
    code: string;
    message: string;
  }>;
  profiles: SeoProfileSummary[];
  profilesPagination?: {
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
    query: string;
    filter?: ProfileFilter;
  };
}

export interface AdminValidationResult extends LiveSeoValidation {
  found: boolean;
}

export interface GscConnectionTestResult {
  ok: boolean;
  status?: number | null;
  permissionLevel?: string | null;
  propertyUrl?: string | null;
  matchedSites?: string[];
  error?: string | null;
  checkedAt?: string;
}

export interface BingStatsResponse {
  ok: boolean;
  configured?: boolean;
  error?: string | null;
  siteUrl?: string;
  feeds?: any[];
  crawlStats?: any[];
  traffic?: any[];
}

export function formatShortDate(iso?: string | null): string {
  if (!iso) return '—';
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return String(iso).slice(0, 10);
  try {
    return new Date(ms).toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    });
  } catch {
    return String(iso).slice(0, 10);
  }
}

export function formatShortDateTime(iso?: string | null): string {
  if (!iso) return '—';
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return String(iso);
  try {
    return new Date(ms).toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return String(iso);
  }
}
