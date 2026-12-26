import React from 'react';
import { Link } from 'react-router-dom';
import { Bot, CheckCircle2, Copy, ShieldCheck, RotateCcw } from 'lucide-react';
import { Card } from '../components/ui/Card';
import { Button } from '../components/ui/Button';
import { useToast } from '../components/ui/Toast';
import { getMainSiteOrigin, getMcpUrl, getPlatformSubdomain, isIveoProdHost } from '../lib/site';

export default function AiAssistantsPage() {
  const { showToast } = useToast();
  const mcpUrl = getMcpUrl();
  const isMcpSubdomain =
    typeof window !== 'undefined' && getPlatformSubdomain(window.location.hostname) === 'mcp';
  const isProdSubdomain = isMcpSubdomain && isIveoProdHost();
  const manageHref = isProdSubdomain
    ? `${getMainSiteOrigin()}/dashboard/settings/mcp`
    : '/dashboard/settings/mcp';

  const copyUrl = async () => {
    try {
      await navigator.clipboard.writeText(mcpUrl);
      showToast('MCP URL copied');
    } catch {
      showToast('Copy failed');
    }
  };

  return (
    <div className="min-h-screen bg-bg text-ink px-4 py-10 sm:px-8">
      <div className="max-w-[780px] mx-auto flex flex-col gap-8">
        <div>
          <div className="text-[12px] font-medium uppercase tracking-wider text-muted">Iveo MCP</div>
          <h1 className="mt-2 text-[28px] sm:text-[34px] font-semibold tracking-tight">
            Connect AI assistants to your Iveo page
          </h1>
          <p className="mt-2 text-[15px] text-muted">
            Use Claude, ChatGPT, Cursor, or any MCP-compatible assistant to update links, inspect analytics, and manage your page with granular approvals and one-click undo. Free for every account.
          </p>
        </div>

        <Card className="p-5 flex flex-col gap-3">
          <div className="text-[14px] font-semibold">MCP Server URL</div>
          <div className="flex items-center gap-2">
            <code className="flex-1 min-w-0 truncate px-3 py-2.5 rounded-[10px] bg-surface-2 border border-border font-mono text-[13px]">
              {mcpUrl}
            </code>
            <Button variant="secondary" size="sm" onClick={copyUrl}>
              <Copy size={14} className="mr-1.5" />
              Copy
            </Button>
          </div>
          <div className="flex flex-wrap gap-2 pt-1">
            {isProdSubdomain ? (
              <Button as="a" href={manageHref} variant="primary" size="md">
                <Bot size={15} className="mr-1.5" />
                Manage assistants
              </Button>
            ) : (
              <Button as={Link} to={manageHref} variant="primary" size="md">
                <Bot size={15} className="mr-1.5" />
                Manage assistants
              </Button>
            )}
            {isMcpSubdomain ? null : (
              <Button as={Link} to="/developers" variant="secondary" size="md">
                View Developer API docs
              </Button>
            )}
          </div>
        </Card>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <Card className="p-5 flex flex-col gap-2">
            <ShieldCheck size={18} />
            <h2 className="text-[15px] font-semibold">Permission controls</h2>
            <p className="text-[13px] text-muted">
              Set each area (profile, blocks, appearance, analytics, contacts) to Off, Read, Ask, or Allow.
            </p>
          </Card>
          <Card className="p-5 flex flex-col gap-2">
            <CheckCircle2 size={18} />
            <h2 className="text-[15px] font-semibold">Approval queue</h2>
            <p className="text-[13px] text-muted">
              Review proposed changes before they go live whenever permission is set to Ask.
            </p>
          </Card>
          <Card className="p-5 flex flex-col gap-2">
            <RotateCcw size={18} />
            <h2 className="text-[15px] font-semibold">History &amp; undo</h2>
            <p className="text-[13px] text-muted">
              Every change creates a revision snapshot you can restore in one click.
            </p>
          </Card>
        </div>
      </div>
    </div>
  );
}
