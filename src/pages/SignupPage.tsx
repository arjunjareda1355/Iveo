import React, { useState, useEffect } from 'react';
import { useSearchParams } from 'react-router-dom';
import { SignUp } from '@clerk/react';
import { Check, Link as LinkIcon } from 'lucide-react';
import { AuthLayout, AuthSkeletonCard } from '../auth/AuthLayout';
import { GuestOnly } from '../auth/guards';
import { normalizeUsername, validateUsername } from '../lib/username-rules';
import { getDefaultDashboardDestination } from '../lib/site';
import { usePageMeta } from '../hooks/usePageMeta';
import { copy } from '../content/copy';

function resolveInitialClaim(searchParams: URLSearchParams): string | null {
  const rawParam = searchParams.get('u');
  if (rawParam) {
    const normalized = normalizeUsername(rawParam);
    if (validateUsername(normalized).ok) {
      try {
        sessionStorage.setItem('iveo.claim', normalized);
        sessionStorage.setItem('ivio.claim', normalized);
      } catch {
        // ignore storage error
      }
      return normalized;
    }
  }

  try {
    const stored =
      sessionStorage.getItem('iveo.claim') ||
      sessionStorage.getItem('ivio.claim');
    if (stored) {
      const normalized = normalizeUsername(stored);
      if (validateUsername(normalized).ok) {
        return normalized;
      }
    }
  } catch {
    // ignore storage error
  }
  return null;
}

export const SignupPage: React.FC = () => {
  usePageMeta({ robots: 'noindex, nofollow' });
  const [searchParams] = useSearchParams();
  const [claim, setClaim] = useState<string | null>(() => resolveInitialClaim(searchParams));

  useEffect(() => {
    setClaim(resolveInitialClaim(searchParams));
  }, [searchParams]);

  const contextElement = claim ? (
    <div className="rounded-[10px] bg-surface border border-border px-3.5 py-2.5 flex items-center justify-between gap-3">
      <div className="flex items-center gap-2 min-w-0">
        <LinkIcon size={14} strokeWidth={1.75} className="text-muted shrink-0" />
        <span className="font-mono text-[14px] font-medium text-ink truncate">
          iveo.site/@{claim}
        </span>
      </div>
      <span className="inline-flex items-center gap-1 text-[12px] font-medium text-[#047857] shrink-0 whitespace-nowrap">
        <Check size={13} strokeWidth={2.25} />
        <span>Available</span>
      </span>
    </div>
  ) : undefined;

  return (
    <GuestOnly>
      <AuthLayout
        title={copy.auth.signupTitle}
        mode="signup"
        previewHandle={claim}
        contextElement={contextElement}
      >
        <SignUp
          routing="path"
          path="/signup"
          signInUrl="/login"
          fallbackRedirectUrl="/onboarding"
          signInFallbackRedirectUrl={getDefaultDashboardDestination()}
          initialValues={claim ? { username: claim } : undefined}
          fallback={<AuthSkeletonCard />}
        />
      </AuthLayout>
    </GuestOnly>
  );
};

export default SignupPage;
