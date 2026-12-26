import React, { Suspense, useEffect } from 'react';
import { Routes, Route, useLocation, useParams, Navigate } from 'react-router-dom';
import { Landing } from './pages/Landing';
import {
  RequireOnboarded,
  RequireNotOnboarded,
} from './auth/guards';
import { AuthSplash } from './auth/AuthSplash';
import { useIvioSession } from './auth/useIvioSession';
import { AccountDeletionProvider } from './components/account/AccountDeletionProvider';
import { getPlatformSubdomain, getSubdomainFromHostname } from './lib/site';
import {
  PRIVATE_ROUTES,
  PUBLIC_INFO_ROUTES,
  RESERVED_USERNAMES_SET,
} from './lib/username-rules';
import { useLoader } from './components/ui/LoaderProvider';
import { lazyWithRetry } from './lib/lazyWithRetry';

// Lazy-load every route except the landing page (with retry + stale-chunk recovery)
const LoginPage = lazyWithRetry(() => import('./pages/LoginPage'), 'LoginPage');
const SignupPage = lazyWithRetry(() => import('./pages/SignupPage'), 'SignupPage');
const OnboardingPage = lazyWithRetry(() => import('./pages/OnboardingPage'), 'OnboardingPage');
const DashboardPage = lazyWithRetry(() => import('./pages/DashboardPage'), 'DashboardPage');
const AccountPage = lazyWithRetry(() => import('./pages/AccountPage'), 'AccountPage');
const Legal = lazyWithRetry(() => import('./pages/Legal'), 'Legal');
const AboutPage = lazyWithRetry(() => import('./pages/AboutPage'), 'AboutPage');
const FaqPage = lazyWithRetry(() => import('./pages/FaqPage'), 'FaqPage');
const PublicProfilePlaceholder = lazyWithRetry(
  () => import('./pages/PublicProfilePlaceholder'),
  'PublicProfilePlaceholder'
);
const SSOCallbackPage = lazyWithRetry(() => import('./pages/SSOCallbackPage'), 'SSOCallbackPage');
const DiscoverPage = lazyWithRetry(() => import('./pages/DiscoverPage'), 'DiscoverPage');
const SeoAdminPage = lazyWithRetry(() => import('./pages/SeoAdminPage'), 'SeoAdminPage');
const EmbedProfilePage = lazyWithRetry(() => import('./pages/EmbedProfilePage'), 'EmbedProfilePage');
const ReportPage = lazyWithRetry(() => import('./pages/ReportPage'), 'ReportPage');
const McpSettingsPage = lazyWithRetry(() => import('./pages/McpSettingsPage'), 'McpSettingsPage');
const OAuthConsentPage = lazyWithRetry(() => import('./pages/OAuthConsentPage'), 'OAuthConsentPage');
const DevelopersPage = lazyWithRetry(() => import('./pages/DevelopersPage'), 'DevelopersPage');
const AiAssistantsPage = lazyWithRetry(() => import('./pages/AiAssistantsPage'), 'AiAssistantsPage');
const NotFound = lazyWithRetry(() => import('./pages/NotFound'), 'NotFound');

// Scroll to top (or hash target) on route change
function ScrollToTop() {
  const { pathname, hash } = useLocation();

  useEffect(() => {
    if (hash) {
      const el = document.getElementById(hash.slice(1));
      if (el) {
        el.scrollIntoView({ behavior: 'smooth' });
        return;
      }
    }
    window.scrollTo(0, 0);
  }, [pathname, hash]);

  return null;
}

// Route transition loader wired to single root LoaderProvider (300ms delay avoids flash on fast chunks)
function RouteLoaderFallback() {
  const { showLoader } = useLoader();
  useEffect(() => {
    const release = showLoader({ size: 'md', blocking: false });
    return () => release();
  }, [showLoader]);
  return null;
}

// Handles canonical /@username routes strictly on main domain; bare /xyz paths fall through to NotFound
function ProfileRouteHandler() {
  const { username } = useParams<{ username: string }>();
  const raw = (username || '').trim();
  const lower = raw.toLowerCase();

  if (!raw || ['@vite', '@react-refresh', '@fs', '@id'].includes(lower)) {
    return <NotFound />;
  }

  if (raw.startsWith('@')) {
    const clean = raw.slice(1);
    if (!clean) return <NotFound />;
    return <PublicProfilePlaceholder usernameOverride={clean} />;
  }

  return <NotFound />;
}

// On profile.iveo.site, support both /@username and /username creator routes
function ProfileSubdomainHandleRoute() {
  const { username } = useParams<{ username: string }>();
  const raw = (username || '').trim();
  const lower = raw.toLowerCase();

  if (!raw || ['@vite', '@react-refresh', '@fs', '@id'].includes(lower)) {
    return <NotFound />;
  }

  const clean = raw.startsWith('@') ? raw.slice(1) : raw;
  const cleanLower = clean.toLowerCase();
  if (
    !cleanLower ||
    PRIVATE_ROUTES.has(cleanLower) ||
    PUBLIC_INFO_ROUTES.has(cleanLower) ||
    RESERVED_USERNAMES_SET.has(cleanLower)
  ) {
    return <NotFound />;
  }

  return <PublicProfilePlaceholder usernameOverride={clean} />;
}

function ProfileSubdomainRoot() {
  const session = useIvioSession();
  if (!session.isLoaded) {
    return <AuthSplash />;
  }
  if (session.isSignedIn) {
    if (!session.onboardingComplete) {
      return <Navigate to="/onboarding" replace />;
    }
    return <DashboardPage />;
  }
  return <DiscoverPage />;
}

function AuthRootRedirect() {
  const location = useLocation();
  return <Navigate to={`/login${location.search}`} replace />;
}

// Redirects legacy vendor or nested /account/* paths to the canonical /account#<section>
function AccountSubRouteRedirect() {
  const { '*': sub = '' } = useParams();
  const location = useLocation();
  const seg = sub.split('/')[0]?.toLowerCase() || '';
  const map: Record<string, string> = {
    profile: '#profile',
    security: '#security',
    passkeys: '#security',
    password: '#security',
    sessions: '#security',
    devices: '#security',
    emails: '#security',
    connections: '#connections',
    platforms: '#connections',
    plan: '#plan',
    billing: '#plan',
    subscription: '#plan',
    data: '#data',
    privacy: '#data',
    danger: '#data',
  };
  const hash = map[seg] || '';
  return <Navigate to={`/account${location.search}${hash}`} replace />;
}

function DashboardRoutes() {
  return (
    <>
      <Route path="/dashboard" element={<RequireOnboarded><DashboardPage /></RequireOnboarded>} />
      <Route path="/dashboard/profiles" element={<RequireOnboarded><DashboardPage /></RequireOnboarded>} />
      <Route path="/dashboard/appearance" element={<RequireOnboarded><DashboardPage /></RequireOnboarded>} />
      <Route path="/dashboard/appearance/vibe" element={<RequireOnboarded><DashboardPage /></RequireOnboarded>} />
      <Route path="/dashboard/appearance/background" element={<RequireOnboarded><DashboardPage /></RequireOnboarded>} />
      <Route path="/dashboard/appearance/typography" element={<RequireOnboarded><DashboardPage /></RequireOnboarded>} />
      <Route path="/dashboard/appearance/buttons" element={<RequireOnboarded><DashboardPage /></RequireOnboarded>} />
      <Route path="/dashboard/appearance/layout" element={<RequireOnboarded><DashboardPage /></RequireOnboarded>} />
      <Route path="/dashboard/contacts" element={<RequireOnboarded><DashboardPage /></RequireOnboarded>} />
      <Route path="/dashboard/analytics" element={<RequireOnboarded><DashboardPage /></RequireOnboarded>} />
      <Route path="/dashboard/settings" element={<RequireOnboarded><DashboardPage /></RequireOnboarded>} />
      <Route path="/dashboard/settings/mcp" element={<RequireOnboarded><McpSettingsPage /></RequireOnboarded>} />
    </>
  );
}

export default function App() {
  const platformSubdomain =
    typeof window !== 'undefined' ? getPlatformSubdomain(window.location.hostname) : null;

  // Dedicated platform subdomain trees (mcp.iveo.site, api.iveo.site, auth.iveo.site, profile.iveo.site)
  if (platformSubdomain === 'mcp') {
    return (
      <AccountDeletionProvider>
        <ScrollToTop />
        <Suspense fallback={<RouteLoaderFallback />}>
          <Routes>
            <Route path="/" element={<AiAssistantsPage />} />
            <Route path="/oauth/consent" element={<OAuthConsentPage />} />
            <Route path="/dashboard/settings/mcp" element={<RequireOnboarded><McpSettingsPage /></RequireOnboarded>} />
            <Route path="/sso-callback" element={<SSOCallbackPage />} />
            <Route path="/login/sso-callback" element={<SSOCallbackPage />} />
            <Route path="/signup/sso-callback" element={<SSOCallbackPage />} />
            <Route path="/login/*" element={<LoginPage />} />
            <Route path="/signup/*" element={<SignupPage />} />
            <Route path="/onboarding" element={<RequireNotOnboarded><OnboardingPage /></RequireNotOnboarded>} />
            <Route path="/account" element={<AccountPage />} />
            <Route path="/account/*" element={<AccountSubRouteRedirect />} />
            <Route path="/legal" element={<Legal />} />
            <Route path="/privacy" element={<Legal />} />
            <Route path="/terms" element={<Legal />} />
            <Route path="*" element={<NotFound />} />
          </Routes>
        </Suspense>
      </AccountDeletionProvider>
    );
  }

  if (platformSubdomain === 'api') {
    return (
      <AccountDeletionProvider>
        <ScrollToTop />
        <Suspense fallback={<RouteLoaderFallback />}>
          <Routes>
            <Route path="/" element={<DevelopersPage />} />
            <Route path="/docs" element={<DevelopersPage />} />
            <Route path="*" element={<DevelopersPage />} />
          </Routes>
        </Suspense>
      </AccountDeletionProvider>
    );
  }

  if (platformSubdomain === 'auth') {
    return (
      <AccountDeletionProvider>
        <ScrollToTop />
        <Suspense fallback={<RouteLoaderFallback />}>
          <Routes>
            <Route path="/" element={<AuthRootRedirect />} />
            <Route path="/sso-callback" element={<SSOCallbackPage />} />
            <Route path="/login/sso-callback" element={<SSOCallbackPage />} />
            <Route path="/signup/sso-callback" element={<SSOCallbackPage />} />
            <Route path="/login/*" element={<LoginPage />} />
            <Route path="/signup/*" element={<SignupPage />} />
            <Route path="/onboarding" element={<RequireNotOnboarded><OnboardingPage /></RequireNotOnboarded>} />
            <Route path="/oauth/consent" element={<OAuthConsentPage />} />
            <Route path="/account" element={<AccountPage />} />
            <Route path="/account/*" element={<AccountSubRouteRedirect />} />
            <Route path="/legal" element={<Legal />} />
            <Route path="/privacy" element={<Legal />} />
            <Route path="/terms" element={<Legal />} />
            <Route path="*" element={<Navigate to="/login" replace />} />
          </Routes>
        </Suspense>
      </AccountDeletionProvider>
    );
  }

  if (platformSubdomain === 'profile') {
    return (
      <AccountDeletionProvider>
        <ScrollToTop />
        <Suspense fallback={<RouteLoaderFallback />}>
          <Routes>
            <Route path="/" element={<ProfileSubdomainRoot />} />
            <Route path="/sso-callback" element={<SSOCallbackPage />} />
            <Route path="/login/sso-callback" element={<SSOCallbackPage />} />
            <Route path="/signup/sso-callback" element={<SSOCallbackPage />} />
            <Route path="/login/*" element={<LoginPage />} />
            <Route path="/signup/*" element={<SignupPage />} />
            <Route path="/onboarding" element={<RequireNotOnboarded><OnboardingPage /></RequireNotOnboarded>} />
            {DashboardRoutes()}
            <Route path="/account" element={<AccountPage />} />
            <Route path="/account/*" element={<AccountSubRouteRedirect />} />
            <Route path="/discover" element={<DiscoverPage />} />
            <Route path="/embed/:username" element={<EmbedProfilePage />} />
            <Route path="/embed" element={<EmbedProfilePage />} />
            <Route path="/report" element={<ReportPage />} />
            <Route path="/legal" element={<Legal />} />
            <Route path="/privacy" element={<Legal />} />
            <Route path="/terms" element={<Legal />} />
            <Route path="/:username" element={<ProfileSubdomainHandleRoute />} />
            <Route path="*" element={<NotFound />} />
          </Routes>
        </Suspense>
      </AccountDeletionProvider>
    );
  }

  const currentSubdomain = typeof window !== 'undefined'
    ? getSubdomainFromHostname(window.location.hostname)
    : null;

  // Hostname-based multi-tenant routing for user subdomains (e.g. arjun.iveo.site)
  if (currentSubdomain) {
    return (
      <AccountDeletionProvider>
        <ScrollToTop />
        <Suspense fallback={<RouteLoaderFallback />}>
          <Routes>
            <Route path="/" element={<PublicProfilePlaceholder usernameOverride={currentSubdomain} />} />
            <Route path="/:username" element={<PublicProfilePlaceholder usernameOverride={currentSubdomain} />} />
            <Route path="*" element={<PublicProfilePlaceholder usernameOverride={currentSubdomain} />} />
          </Routes>
        </Suspense>
      </AccountDeletionProvider>
    );
  }

  return (
    <AccountDeletionProvider>
      <ScrollToTop />
      <Suspense fallback={<RouteLoaderFallback />}>
        <Routes>
          {/* 1. Public Landing */}
          <Route path="/" element={<Landing />} />

          {/* 2. SSO Callback Routes for Google, GitHub, Discord */}
          <Route path="/sso-callback" element={<SSOCallbackPage />} />
          <Route path="/login/sso-callback" element={<SSOCallbackPage />} />
          <Route path="/signup/sso-callback" element={<SSOCallbackPage />} />

          {/* 3. Guests Only Auth Routes */}
          <Route path="/login/*" element={<LoginPage />} />
          <Route path="/signup/*" element={<SignupPage />} />

          {/* 4. Onboarding (Signed in, not completed) */}
          <Route
            path="/onboarding"
            element={
              <RequireNotOnboarded>
                <OnboardingPage />
              </RequireNotOnboarded>
            }
          />

          {/* 4. Dashboard (Signed in + onboarding completed) */}
          {DashboardRoutes()}
          <Route path="/oauth/consent" element={<OAuthConsentPage />} />
          <Route path="/developers" element={<DevelopersPage />} />
          <Route path="/ai" element={<AiAssistantsPage />} />

          {/* 5. Account (Signed in) */}
          <Route path="/account" element={<AccountPage />} />
          <Route path="/account/*" element={<AccountSubRouteRedirect />} />

          {/* 6. Public Creator Directory, Pricing, About, FAQ & Legal Pages */}
          <Route path="/about" element={<AboutPage />} />
          <Route path="/faq" element={<FaqPage />} />
          <Route path="/discover" element={<DiscoverPage />} />
          <Route path="/pricing" element={<Landing />} />
          <Route path="/legal" element={<Legal />} />
          <Route path="/privacy" element={<Legal />} />
          <Route path="/terms" element={<Legal />} />

          {/* 7. Protected SEO Admin Console & Public Embed / Report Routes */}
          <Route path="/admin" element={<Navigate to="/admin/seo" replace />} />
          <Route path="/seo" element={<Navigate to="/admin/seo" replace />} />
          <Route path="/admin/seo" element={<SeoAdminPage />} />
          <Route path="/embed/:username" element={<EmbedProfilePage />} />
          <Route path="/embed" element={<EmbedProfilePage />} />
          <Route path="/report" element={<ReportPage />} />

          {/* 8. Canonical /@username Public Profiles & Legacy /username Redirect */}
          <Route path="/:username" element={<ProfileRouteHandler />} />

          {/* 9. Fallback 404 */}
          <Route path="*" element={<NotFound />} />
        </Routes>
      </Suspense>
    </AccountDeletionProvider>
  );
}
