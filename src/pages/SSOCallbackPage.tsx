import React from 'react';
import { AuthenticateWithRedirectCallback } from '@clerk/react';
import { AuthLayout } from '../auth/AuthLayout';
import { Loader } from '../components/ui/Loader';
import { getDefaultDashboardDestination } from '../lib/site';
import { usePageMeta } from '../hooks/usePageMeta';

export const SSOCallbackPage: React.FC = () => {
  usePageMeta({ robots: 'noindex, nofollow' });

  return (
    <AuthLayout title="Completing sign in... | iveo" mode="callback">
      <div className="w-full py-4 flex flex-col items-start gap-5">
        <AuthenticateWithRedirectCallback
          signInFallbackRedirectUrl={getDefaultDashboardDestination()}
          signUpFallbackRedirectUrl="/onboarding"
          continueSignUpUrl="/signup/continue"
        />
        <div className="w-full rounded-[16px] bg-surface border border-border p-6 flex items-center gap-4">
          <Loader size="md" label="Completing sign in" />
          <div className="min-w-0">
            <h1 className="text-[18px] font-medium text-ink tracking-[-0.02em]">
              Completing sign in
            </h1>
            <p className="mt-1 text-[14px] text-muted leading-relaxed">
              Confirming your account and taking you back to iveo.
            </p>
          </div>
        </div>
      </div>
    </AuthLayout>
  );
};

export default SSOCallbackPage;
