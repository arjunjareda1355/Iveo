import React, { useState, useEffect } from 'react';
import { Navigate, useLocation, useSearchParams } from 'react-router-dom';
import { useIvioSession } from './useIvioSession';
import { AuthSplash } from './AuthSplash';
import { LoadError } from './LoadError';
import { SetupMissingKey } from './SetupMissingKey';
import { safeRedirectPath } from './redirect';
import { HAS_CLERK_KEY } from '../lib/env';
import { getDefaultDashboardDestination } from '../lib/site';
import { useAccountDeletion } from '../components/account/AccountDeletionProvider';

interface GuardProps {
  children: React.ReactNode;
}

const ExternalRedirect: React.FC<{ to: string }> = ({ to }) => {
  useEffect(() => {
    window.location.replace(to);
  }, [to]);
  return <AuthSplash />;
};

const AppRedirect: React.FC<{ to: string }> = ({ to }) => {
  if (to.startsWith('http://') || to.startsWith('https://')) {
    return <ExternalRedirect to={to} />;
  }
  return <Navigate to={to} replace />;
};

export const AuthLoaderGuard: React.FC<GuardProps> = ({ children }) => {
  const { isLoaded } = useIvioSession();
  const [timedOut, setTimedOut] = useState(false);

  useEffect(() => {
    if (isLoaded) return;

    const timer = setTimeout(() => {
      setTimedOut(true);
    }, 8000);

    return () => clearTimeout(timer);
  }, [isLoaded]);

  if (!HAS_CLERK_KEY) {
    return <SetupMissingKey />;
  }

  if (timedOut && !isLoaded) {
    return <LoadError />;
  }

  if (!isLoaded) {
    return <AuthSplash />;
  }

  return <>{children}</>;
};

export const GuestOnly: React.FC<GuardProps> = ({ children }) => {
  const { isSignedIn, onboardingComplete } = useIvioSession();
  const { isDeleting } = useAccountDeletion();
  const [searchParams] = useSearchParams();

  if (isDeleting) {
    return <>{children}</>;
  }

  const destination = !onboardingComplete
    ? '/onboarding'
    : safeRedirectPath(searchParams.get('redirect_url')) || getDefaultDashboardDestination();

  return (
    <AuthLoaderGuard>
      {isSignedIn ? <AppRedirect to={destination} /> : children}
    </AuthLoaderGuard>
  );
};

export const RequireAuth: React.FC<GuardProps> = ({ children }) => {
  const { isSignedIn } = useIvioSession();
  const { isDeleting } = useAccountDeletion();
  const location = useLocation();
  const [searchParams] = useSearchParams();

  if (isDeleting || searchParams.get('demo') === '1' || searchParams.get('autostart') === '1') {
    return <>{children}</>;
  }

  const currentPath = location.pathname + location.search;

  return (
    <AuthLoaderGuard>
      {!isSignedIn ? (
        <Navigate
          to={`/login?redirect_url=${encodeURIComponent(currentPath)}`}
          replace
        />
      ) : (
        children
      )}
    </AuthLoaderGuard>
  );
};

export const RequireOnboarded: React.FC<GuardProps> = ({ children }) => {
  const { onboardingComplete } = useIvioSession();
  const { isDeleting } = useAccountDeletion();
  const [searchParams] = useSearchParams();

  if (isDeleting || searchParams.get('demo') === '1' || searchParams.get('autostart') === '1') {
    return <>{children}</>;
  }

  return (
    <RequireAuth>
      {!onboardingComplete ? <Navigate to="/onboarding" replace /> : children}
    </RequireAuth>
  );
};

export const RequireNotOnboarded: React.FC<GuardProps> = ({ children }) => {
  const { onboardingComplete } = useIvioSession();
  const { isDeleting } = useAccountDeletion();

  if (isDeleting) {
    return <>{children}</>;
  }

  return (
    <RequireAuth>
      {onboardingComplete ? <AppRedirect to={getDefaultDashboardDestination()} /> : children}
    </RequireAuth>
  );
};
