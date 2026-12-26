import React, { useEffect, useState } from 'react';
import { ExternalLink, Loader2, Upload } from 'lucide-react';
import { Button } from '../../ui/Button';
import {
  formatShortDateTime,
  type BingStatsResponse,
  type GscConfigSummary,
  type GscConnectionTestResult,
} from './types';

interface AdminIntegrationsTabProps {
  gscSummary: GscConfigSummary | null;
  gscLoading: boolean;
  onSaveGsc: (payload: { json?: string; propertyUrl?: string }) => Promise<{
    ok: boolean;
    error?: string;
    warning?: string | null;
    connection?: GscConnectionTestResult | null;
  }>;
  onTestGsc: () => Promise<{ ok: boolean; connection?: GscConnectionTestResult | null; error?: string }>;
  onDeleteGsc: () => Promise<boolean>;
  bingConfigured: boolean;
  bingStats: BingStatsResponse | null;
  bingLoading: boolean;
  onLoadBingStats: () => void;
  indexNow: {
    configured: boolean;
    keyFileUrl?: string | null;
    source?: string;
  };
  canonicalDomain: string;
}

export const AdminIntegrationsTab: React.FC<AdminIntegrationsTabProps> = ({
  gscSummary,
  gscLoading,
  onSaveGsc,
  onTestGsc,
  onDeleteGsc,
  bingConfigured,
  bingStats,
  bingLoading,
  onLoadBingStats,
  indexNow,
  canonicalDomain,
}) => {
  const [propertyUrl, setPropertyUrl] = useState(
    gscSummary?.propertyUrl || `${canonicalDomain}/`
  );
  const [rawJson, setRawJson] = useState('');
  const [savingGsc, setSavingGsc] = useState(false);
  const [testingGsc, setTestingGsc] = useState(false);
  const [deletingGsc, setDeletingGsc] = useState(false);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const [gscFeedback, setGscFeedback] = useState<{
    tone: 'ok' | 'error' | 'warn';
    message: string;
  } | null>(null);

  useEffect(() => {
    if (gscSummary?.propertyUrl) {
      setPropertyUrl(gscSummary.propertyUrl);
    }
  }, [gscSummary?.propertyUrl]);

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 25 * 1024) {
      setGscFeedback({ tone: 'error', message: 'Service Account JSON file exceeds 25 KB.' });
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setRawJson(reader.result);
        setGscFeedback(null);
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const handleSaveSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setGscFeedback(null);
    setSavingGsc(true);
    try {
      const res = await onSaveGsc({
        ...(rawJson.trim() ? { json: rawJson.trim() } : {}),
        propertyUrl: propertyUrl.trim(),
      });
      if (!res.ok) {
        setGscFeedback({
          tone: 'error',
          message: res.error || 'Could not save Google Search Console configuration.',
        });
        return;
      }
      setRawJson('');
      if (res.connection?.ok) {
        setGscFeedback({
          tone: 'ok',
          message: `Saved and connected${
            res.connection.permissionLevel ? ` (${res.connection.permissionLevel})` : ''
          }.`,
        });
      } else if (res.warning) {
        setGscFeedback({ tone: 'warn', message: res.warning });
      } else if (res.connection?.error) {
        setGscFeedback({
          tone: 'warn',
          message: `Credentials saved, but test failed: ${res.connection.error}`,
        });
      } else {
        setGscFeedback({ tone: 'ok', message: 'Configuration saved.' });
      }
    } finally {
      setSavingGsc(false);
    }
  };

  const handleTestClick = async () => {
    setGscFeedback(null);
    setTestingGsc(true);
    try {
      const res = await onTestGsc();
      if (res.ok && res.connection?.ok) {
        setGscFeedback({
          tone: 'ok',
          message: `Connection verified${
            res.connection.permissionLevel ? ` (${res.connection.permissionLevel})` : ''
          }.`,
        });
      } else {
        setGscFeedback({
          tone: 'error',
          message: res.connection?.error || res.error || 'Connection test failed.',
        });
      }
    } finally {
      setTestingGsc(false);
    }
  };

  const handleDisconnectClick = async () => {
    setDeletingGsc(true);
    setGscFeedback(null);
    try {
      const ok = await onDeleteGsc();
      setConfirmDisconnect(false);
      if (ok) {
        setGscFeedback({ tone: 'ok', message: 'Stored GSC credentials removed.' });
      }
    } finally {
      setDeletingGsc(false);
    }
  };

  const isGscConfigured = Boolean(gscSummary?.configured);

  return (
    <div className="flex flex-col gap-10 max-w-3xl">
      {/* 1. Google Search Console */}
      <section className="flex flex-col gap-4">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className="text-[16px] font-semibold text-ink">Google Search Console</h2>
            <p className="text-[13px] text-muted mt-0.5">
              Connect a Service Account JSON key to inspect live Google URL coverage and submit sitemaps.
            </p>
          </div>
          <span
            className={`text-[12.5px] font-medium shrink-0 ${
              isGscConfigured ? 'text-emerald-700' : 'text-muted'
            }`}
          >
            {gscLoading ? 'Loading…' : isGscConfigured ? 'Connected' : 'Not configured'}
          </span>
        </div>

        {/* Masked summary */}
        {isGscConfigured && gscSummary && (
          <dl className="border-y border-divider divide-y divide-divider text-[13px]">
            <div className="py-2 flex items-center justify-between gap-4">
              <dt className="text-muted">Source</dt>
              <dd className="font-mono text-ink">
                {gscSummary.source === 'env'
                  ? 'Environment variable'
                  : gscSummary.source === 'stored'
                    ? 'Encrypted store'
                    : 'None'}
              </dd>
            </div>
            {gscSummary.serviceAccountEmail && (
              <div className="py-2 flex items-center justify-between gap-4">
                <dt className="text-muted">Service account</dt>
                <dd className="font-mono text-[12px] text-ink truncate max-w-[360px]">
                  {gscSummary.serviceAccountEmail}
                </dd>
              </div>
            )}
            {gscSummary.propertyUrl && (
              <div className="py-2 flex items-center justify-between gap-4">
                <dt className="text-muted">Property</dt>
                <dd className="font-mono text-[12.5px] text-ink">{gscSummary.propertyUrl}</dd>
              </div>
            )}
            {gscSummary.lastTestAt && (
              <div className="py-2 flex items-center justify-between gap-4">
                <dt className="text-muted">Last check</dt>
                <dd className="font-mono tabular-nums text-[12px] text-muted">
                  {formatShortDateTime(gscSummary.lastTestAt)}
                  {gscSummary.lastPermissionLevel ? ` · ${gscSummary.lastPermissionLevel}` : ''}
                </dd>
              </div>
            )}
            {gscSummary.encryptionKeyStatus && (
              <div className="py-2 flex items-center justify-between gap-4">
                <dt className="text-muted">Encryption</dt>
                <dd className="text-[12.5px] text-muted">{gscSummary.encryptionKeyStatus}</dd>
              </div>
            )}
          </dl>
        )}

        {/* Config form */}
        <form onSubmit={handleSaveSubmit} className="flex flex-col gap-4 pt-1">
          <div className="flex flex-col gap-1.5">
            <label htmlFor="gsc-property-url" className="text-[13px] font-medium text-ink">
              Search Console property URL
            </label>
            <input
              id="gsc-property-url"
              type="text"
              value={propertyUrl}
              onChange={(e) => setPropertyUrl(e.target.value)}
              placeholder={`${canonicalDomain}/ or sc-domain:iveo.site`}
              className="w-full h-10 px-3 bg-surface border border-border rounded-[10px] font-mono text-[13px] text-ink placeholder:text-muted/60 focus-visible:outline-2 focus-visible:outline-ink"
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="gsc-json-input" className="text-[13px] font-medium text-ink">
                {isGscConfigured ? 'Replace Service Account JSON (optional)' : 'Service Account JSON'}
              </label>
              <label className="inline-flex items-center gap-1.5 text-[12px] font-medium text-muted hover:text-ink transition-colors cursor-pointer">
                <Upload size={12.5} />
                <span>Upload .json</span>
                <input
                  type="file"
                  accept="application/json,.json"
                  onChange={handleFileUpload}
                  className="sr-only"
                />
              </label>
            </div>
            <textarea
              id="gsc-json-input"
              rows={4}
              value={rawJson}
              onChange={(e) => setRawJson(e.target.value)}
              placeholder='Paste Google Cloud service account JSON here (encrypted at rest; never shown again after saving).'
              spellCheck={false}
              className="w-full p-3 bg-surface border border-border rounded-[10px] font-mono text-[12px] text-ink placeholder:text-muted/60 focus-visible:outline-2 focus-visible:outline-ink resize-y"
            />
          </div>

          {gscFeedback && (
            <p
              className={`text-[12.5px] font-medium ${
                gscFeedback.tone === 'ok'
                  ? 'text-emerald-700'
                  : gscFeedback.tone === 'warn'
                    ? 'text-amber-700'
                    : 'text-[#B3261E]'
              }`}
              role="status"
            >
              {gscFeedback.message}
            </p>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="submit"
                variant="primary"
                size="sm"
                disabled={savingGsc || (!rawJson.trim() && !propertyUrl.trim())}
              >
                {savingGsc ? <Loader2 size={13.5} className="animate-spin" /> : null}
                <span>Save &amp; test</span>
              </Button>

              {isGscConfigured && (
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => void handleTestClick()}
                  disabled={testingGsc}
                >
                  {testingGsc ? <Loader2 size={13.5} className="animate-spin" /> : null}
                  <span>Test connection</span>
                </Button>
              )}
            </div>

            {gscSummary?.hasSavedFile && (
              <div className="flex items-center gap-2 text-[12.5px]">
                {confirmDisconnect ? (
                  <>
                    <button
                      type="button"
                      onClick={() => void handleDisconnectClick()}
                      disabled={deletingGsc}
                      className="font-medium text-[#B3261E] hover:underline cursor-pointer disabled:opacity-50"
                    >
                      {deletingGsc ? 'Removing…' : 'Confirm remove'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDisconnect(false)}
                      className="text-muted hover:text-ink cursor-pointer"
                    >
                      Cancel
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmDisconnect(true)}
                    className="text-muted hover:text-[#B3261E] transition-colors cursor-pointer"
                  >
                    Remove stored key
                  </button>
                )}
              </div>
            )}
          </div>
        </form>
      </section>

      {/* 2. Bing Webmaster API */}
      <section className="flex flex-col gap-4 pt-8 border-t border-divider">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className="text-[16px] font-semibold text-ink">Bing Webmaster API</h2>
            <p className="text-[13px] text-muted mt-0.5">
              Configured server-side via environment variable. Never exposed to the browser.
            </p>
          </div>
          <span
            className={`text-[12.5px] font-medium shrink-0 ${
              bingConfigured ? 'text-emerald-700' : 'text-muted'
            }`}
          >
            {bingConfigured ? 'Connected' : 'Not configured'}
          </span>
        </div>

        <div className="flex items-center gap-3">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={onLoadBingStats}
            disabled={bingLoading || !bingConfigured}
          >
            {bingLoading ? <Loader2 size={13.5} className="animate-spin" /> : null}
            <span>Fetch Bing stats</span>
          </Button>
          {!bingConfigured && (
            <span className="text-[12.5px] text-muted">
              Set BING_WEBMASTER_API_KEY in server hosting settings to enable.
            </span>
          )}
        </div>

        {bingStats && (
          <div className="pt-2 text-[13px]">
            {!bingStats.ok ? (
              <p className="text-[12.5px] text-[#B3261E]">
                {bingStats.error || 'Could not retrieve Bing Webmaster statistics.'}
              </p>
            ) : (
              <dl className="border-y border-divider divide-y divide-divider">
                <div className="py-2 flex items-center justify-between gap-4">
                  <dt className="text-muted">Registered feeds</dt>
                  <dd className="font-mono tabular-nums text-ink">
                    {Array.isArray(bingStats.feeds) ? bingStats.feeds.length : 0}
                  </dd>
                </div>
                <div className="py-2 flex items-center justify-between gap-4">
                  <dt className="text-muted">Crawl stat entries</dt>
                  <dd className="font-mono tabular-nums text-ink">
                    {Array.isArray(bingStats.crawlStats) ? bingStats.crawlStats.length : 0}
                  </dd>
                </div>
                <div className="py-2 flex items-center justify-between gap-4">
                  <dt className="text-muted">Traffic data points</dt>
                  <dd className="font-mono tabular-nums text-ink">
                    {Array.isArray(bingStats.traffic) ? bingStats.traffic.length : 0}
                  </dd>
                </div>
              </dl>
            )}
          </div>
        )}
      </section>

      {/* 3. IndexNow */}
      <section className="flex flex-col gap-3 pt-8 border-t border-divider">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className="text-[16px] font-semibold text-ink">IndexNow</h2>
            <p className="text-[13px] text-muted mt-0.5">
              Automatically batches and notifies participating search engines when public profiles change.
            </p>
          </div>
          <span
            className={`text-[12.5px] font-medium shrink-0 ${
              indexNow.configured ? 'text-emerald-700' : 'text-muted'
            }`}
          >
            {indexNow.configured ? 'Active' : 'Not configured'}
          </span>
        </div>

        <dl className="border-y border-divider divide-y divide-divider text-[13px]">
          <div className="py-2 flex items-center justify-between gap-4">
            <dt className="text-muted">Key source</dt>
            <dd className="font-mono text-ink">{indexNow.source || (indexNow.configured ? 'configured' : 'none')}</dd>
          </div>
          {indexNow.keyFileUrl && (
            <div className="py-2 flex items-center justify-between gap-4">
              <dt className="text-muted">Verification file</dt>
              <dd className="min-w-0">
                <a
                  href={indexNow.keyFileUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 font-mono text-[12px] text-ink hover:underline truncate max-w-[340px]"
                >
                  <span className="truncate">{indexNow.keyFileUrl}</span>
                  <ExternalLink size={11.5} className="shrink-0 text-muted" />
                </a>
              </dd>
            </div>
          )}
        </dl>
      </section>
    </div>
  );
};
