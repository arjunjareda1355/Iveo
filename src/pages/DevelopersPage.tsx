import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, Code2, Copy, KeyRound, Webhook, Bot } from 'lucide-react';
import { Card } from '../components/ui/Card';
import { Button } from '../components/ui/Button';
import { useToast } from '../components/ui/Toast';
import { platformApi } from '../lib/platformApi';
import {
  getApiBaseUrl,
  getMainSiteOrigin,
  getMcpUrl,
  getOpenApiSpecUrl,
  getPlatformSubdomain,
  isIveoProdHost,
} from '../lib/site';

export default function DevelopersPage() {
  const { showToast } = useToast();
  const [spec, setSpec] = useState<any>(null);
  const apiBaseUrl = getApiBaseUrl();
  const mcpUrl = getMcpUrl();
  const openApiUrl = getOpenApiSpecUrl();
  const isApiSubdomainProd =
    typeof window !== 'undefined' &&
    getPlatformSubdomain(window.location.hostname) === 'api' &&
    isIveoProdHost();
  const manageTokensHref = isApiSubdomainProd
    ? `${getMainSiteOrigin()}/dashboard/settings/mcp?tab=api`
    : '/dashboard/settings/mcp?tab=api';

  useEffect(() => {
    platformApi.getOpenApiSpec().then(setSpec).catch(() => {});
  }, []);

  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      showToast('Copied');
    } catch {
      showToast('Copy failed');
    }
  };

  const curlExample = `curl -X GET "${apiBaseUrl}/blocks" \\
  -H "Authorization: Bearer iveo_pat_YOUR_TOKEN"`;

  const paths = spec?.paths ? Object.entries(spec.paths) : [];

  return (
    <div className="min-h-screen bg-bg text-ink px-4 py-10 sm:px-8">
      <div className="max-w-[920px] mx-auto flex flex-col gap-8">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-divider pb-6">
          <div>
            <div className="text-[12px] font-medium uppercase tracking-wider text-muted">Iveo Developers</div>
            <h1 className="mt-2 text-[28px] sm:text-[34px] font-semibold tracking-tight">
              API &amp; MCP Documentation
            </h1>
            <p className="mt-2 text-[15px] text-muted max-w-2xl">
              Manage your links, profile, appearance, history, snapshots, and webhooks from your own apps or AI assistants. Free for every account.
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {isApiSubdomainProd ? (
              <Button as="a" href={manageTokensHref} variant="primary" size="md">
                <KeyRound size={15} className="mr-1.5" />
                Manage tokens
              </Button>
            ) : (
              <Button as={Link} to={manageTokensHref} variant="primary" size="md">
                <KeyRound size={15} className="mr-1.5" />
                Manage tokens
              </Button>
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <Card className="p-5 flex flex-col gap-2">
            <Code2 size={18} />
            <h2 className="text-[15px] font-semibold">REST API v1</h2>
            <p className="text-[13px] text-muted">
              Scoped Bearer tokens (<code className="font-mono text-[12px]">iveo_pat_…</code>) with full CRUD over blocks, profile, appearance, and revisions.
            </p>
          </Card>
          <Card className="p-5 flex flex-col gap-2">
            <Bot size={18} />
            <h2 className="text-[15px] font-semibold">MCP Server</h2>
            <p className="text-[13px] text-muted">
              Streamable HTTP MCP endpoint at <code className="font-mono text-[12px]">{mcpUrl}</code> secured with OAuth 2.1 + PKCE S256.
            </p>
          </Card>
          <Card className="p-5 flex flex-col gap-2">
            <Webhook size={18} />
            <h2 className="text-[15px] font-semibold">Signed Webhooks</h2>
            <p className="text-[13px] text-muted">
              HMAC-SHA256 verified deliveries with <code className="font-mono text-[12px]">X-Iveo-Signature</code> and retry tracking.
            </p>
          </Card>
        </div>

        <Card className="p-5 flex flex-col gap-3">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-[16px] font-semibold">Quickstart</h2>
            <Button variant="secondary" size="sm" onClick={() => copy(curlExample)}>
              <Copy size={13} className="mr-1" />
              Copy
            </Button>
          </div>
          <pre className="p-4 rounded-[10px] bg-surface-2 border border-border font-mono text-[12px] overflow-x-auto">
            {curlExample}
          </pre>
          <a
            href={openApiUrl}
            target="_blank"
            rel="noreferrer"
            className="text-[13px] font-medium inline-flex items-center gap-1 hover:underline self-start"
          >
            Download OpenAPI 3.1 JSON <ArrowRight size={13} />
          </a>
        </Card>

        <Card className="p-0 overflow-hidden">
          <div className="px-5 py-4 border-b border-divider">
            <h2 className="text-[16px] font-semibold">Endpoints</h2>
            <p className="text-[13px] text-muted mt-0.5">
              Base URL: <code className="font-mono">{apiBaseUrl}</code>
            </p>
          </div>
          <div className="divide-y divide-divider">
            {paths.map(([routePath, ops]: any) =>
              Object.entries(ops).map(([method, meta]: any) => (
                <div key={`${method}-${routePath}`} className="px-5 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div className="flex items-center gap-3 min-w-0">
                    <span className="text-[11px] font-mono uppercase px-2 py-0.5 rounded bg-surface-2 border border-border shrink-0">
                      {method}
                    </span>
                    <code className="font-mono text-[13px] truncate">{routePath}</code>
                  </div>
                  <div className="flex items-center gap-3 text-[12px] text-muted shrink-0">
                    <span>{meta.summary}</span>
                    {meta['x-required-scope'] && (
                      <code className="font-mono px-1.5 py-0.5 rounded bg-surface-2 border border-border text-[11px]">
                        {meta['x-required-scope']}
                      </code>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        </Card>
      </div>
    </div>
  );
}
