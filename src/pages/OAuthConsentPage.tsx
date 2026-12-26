import React, { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Bot, Loader2, LogIn, ShieldCheck } from 'lucide-react';
import { Card } from '../components/ui/Card';
import { Button } from '../components/ui/Button';
import { useIvioSession } from '../auth/useIvioSession';
import { getAuthOrigin, isIveoProdHost } from '../lib/site';
import {
  MCP_CAPABILITY_LABELS,
  platformApi,
  type McpCapability,
  type PermissionLevel,
} from '../lib/platformApi';

const DEFAULT_PERMS: Record<McpCapability, PermissionLevel> = {
  profile: 'ask',
  blocks: 'ask',
  appearance: 'ask',
  socials: 'ask',
  seo: 'read',
  analytics: 'read',
  contacts: 'off',
  revisions: 'read',
  snapshots: 'ask',
};

export default function OAuthConsentPage() {
  const session = useIvioSession();
  const [params] = useSearchParams();
  const clientId = params.get('client_id') || '';
  const redirectUri = params.get('redirect_uri') || '';
  const state = params.get('state') || '';
  const scope = params.get('scope') || 'mcp:read mcp:write offline_access';
  const codeChallenge = params.get('code_challenge') || '';
  const codeChallengeMethod = params.get('code_challenge_method') || '';

  const [clientName, setClientName] = useState(clientId || 'AI Assistant');
  const [permissions, setPermissions] = useState<Record<McpCapability, PermissionLevel>>(DEFAULT_PERMS);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const relativeConsentUrl = `/oauth/consent?${params.toString()}`;
  const isProd = isIveoProdHost();
  const fullConsentUrl = typeof window !== 'undefined' ? `${window.location.origin}${relativeConsentUrl}` : relativeConsentUrl;
  const externalAuthLoginUrl = `${getAuthOrigin()}/login?redirect_url=${encodeURIComponent(fullConsentUrl)}`;
  const loginUrl = `/login?redirect_url=${encodeURIComponent(relativeConsentUrl)}`;
  const activeHandle = session.username
    ? `@${String(session.username).replace(/^@+/, '')}`
    : null;

  useEffect(() => {
    if (!clientId || !redirectUri || !codeChallenge || codeChallengeMethod !== 'S256') {
      setError('Invalid authorization request. Missing client_id, redirect_uri, or PKCE S256 challenge.');
      setLoading(false);
      return;
    }
    platformApi
      .getOAuthClientInfo(clientId, redirectUri)
      .then((info) => setClientName(info.clientName || clientId))
      .catch((err) => setError(err?.message || 'Could not validate client'))
      .finally(() => setLoading(false));
  }, [clientId, redirectUri, codeChallenge, codeChallengeMethod]);

  const handleApprove = async () => {
    setSubmitting(true);
    setError(null);
    try {
      const res = await platformApi.authorizeOAuth({
        client_id: clientId,
        client_name: clientName,
        redirect_uri: redirectUri,
        scope,
        code_challenge: codeChallenge,
        code_challenge_method: codeChallengeMethod,
        permissions,
      });
      const target = new URL(res.redirectUrl);
      if (state) target.searchParams.set('state', state);
      target.searchParams.set('iss', window.location.origin);
      window.location.href = target.toString();
    } catch (err: any) {
      setError(err?.message || 'Authorization failed. Make sure you are signed in.');
      setSubmitting(false);
    }
  };

  const handleDeny = () => {
    if (!redirectUri) return;
    try {
      const target = new URL(redirectUri);
      target.searchParams.set('error', 'access_denied');
      if (state) target.searchParams.set('state', state);
      target.searchParams.set('iss', window.location.origin);
      window.location.href = target.toString();
    } catch {
      window.history.back();
    }
  };

  const checking = loading || !session.isLoaded;

  const renderSignInCta = (className: string, children: React.ReactNode) =>
    isProd ? (
      <a href={externalAuthLoginUrl} className={className}>
        {children}
      </a>
    ) : (
      <Link to={loginUrl} className={className}>
        {children}
      </Link>
    );

  return (
    <div className="min-h-screen bg-bg text-ink px-4 py-10 flex items-center justify-center">
      <Card className="w-full max-w-[560px] p-6 flex flex-col gap-5">
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 rounded-[12px] bg-surface-2 border border-border flex items-center justify-center shrink-0">
            <Bot size={20} />
          </div>
          <div>
            <h1 className="text-[20px] font-semibold leading-tight">
              Authorize {clientName}
            </h1>
            <p className="text-[13px] text-muted mt-1">
              {activeHandle
                ? `Choose what this assistant can access on ${activeHandle}. You can change or revoke access anytime.`
                : 'Choose what this assistant can access on your Iveo page. You can change or revoke access anytime.'}
            </p>
          </div>
        </div>

        {checking ? (
          <div className="py-8 flex items-center justify-center text-muted gap-2 text-[13px]">
            <Loader2 size={15} className="animate-spin" />
            <span>Checking request…</span>
          </div>
        ) : error ? (
          <div className="p-4 rounded-[10px] bg-red-50 border border-red-200 text-[13px] text-red-700 flex flex-col gap-2">
            <span>{error}</span>
            {!session.isSignedIn ? (
              renderSignInCta('underline font-medium', 'Sign in to Iveo')
            ) : null}
          </div>
        ) : !session.isSignedIn ? (
          <div className="p-5 rounded-[12px] border border-border bg-surface-2 flex flex-col items-start gap-3">
            <div className="text-[14px] font-medium">Sign in to Iveo to continue</div>
            <p className="text-[13px] text-muted">
              Sign in with your Iveo account to review permissions and connect <strong>{clientName}</strong>.
            </p>
            <div className="flex items-center gap-2 pt-1">
              {renderSignInCta(
                'inline-flex items-center justify-center h-9 px-4 rounded-[10px] bg-ink text-bg text-[13px] font-medium gap-1.5 hover:opacity-90 transition-opacity',
                <>
                  <LogIn size={14} />
                  <span>Sign in to Iveo</span>
                </>
              )}
              <Button variant="secondary" size="md" onClick={handleDeny}>
                Cancel
              </Button>
            </div>
          </div>
        ) : !session.onboardingComplete || !session.username ? (
          <div className="p-5 rounded-[12px] border border-border bg-surface-2 flex flex-col items-start gap-3">
            <div className="text-[14px] font-medium">Claim your Iveo handle first</div>
            <p className="text-[13px] text-muted">
              Finish claiming your Iveo username before connecting <strong>{clientName}</strong>.
            </p>
            <div className="flex items-center gap-2 pt-1">
              <Link
                to="/onboarding"
                className="inline-flex items-center justify-center h-9 px-4 rounded-[10px] bg-ink text-bg text-[13px] font-medium hover:opacity-90 transition-opacity"
              >
                Claim your handle
              </Link>
              <Button variant="secondary" size="md" onClick={handleDeny}>
                Cancel
              </Button>
            </div>
          </div>
        ) : (
          <>
            <div className="divide-y divide-divider border border-border rounded-[12px] overflow-hidden">
              {MCP_CAPABILITY_LABELS.map((cap) => (
                <div key={cap.key} className="px-3.5 py-2.5 flex items-center justify-between gap-2 bg-surface">
                  <div className="min-w-0">
                    <div className="text-[13px] font-medium">{cap.label}</div>
                    <div className="text-[11px] text-muted truncate">{cap.desc}</div>
                  </div>
                  <select
                    value={permissions[cap.key]}
                    onChange={(e) =>
                      setPermissions((prev) => ({
                        ...prev,
                        [cap.key]: e.target.value as PermissionLevel,
                      }))
                    }
                    className="h-8 px-2 rounded-[8px] border border-border bg-surface text-[12px] shrink-0"
                  >
                    <option value="off">Off</option>
                    <option value="read">Read</option>
                    <option value="ask">Ask</option>
                    <option value="allow">Allow</option>
                  </select>
                </div>
              ))}
            </div>

            <div className="flex items-center gap-2 text-[12px] text-muted">
              <ShieldCheck size={14} className="shrink-0" />
              <span>Protected by OAuth 2.1 + PKCE S256. No password is shared.</span>
            </div>

            <div className="flex items-center justify-end gap-2">
              <Button variant="secondary" size="md" onClick={handleDeny} disabled={submitting}>
                Deny
              </Button>
              <Button variant="primary" size="md" onClick={handleApprove} disabled={submitting}>
                {submitting ? <Loader2 size={14} className="animate-spin mr-1.5" /> : null}
                Allow access
              </Button>
            </div>
          </>
        )}
      </Card>
    </div>
  );
}
