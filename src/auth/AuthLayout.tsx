import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, Check } from 'lucide-react';
import { Logo } from '../components/ui/Logo';
import { VibePhone } from '../components/phone/VibePhone';
import { VIBES, Vibe } from '../lib/vibes';
import { copy } from '../content/copy';
import { cn } from '../lib/cn';

const AUTH_SHOWCASE_VIBES: Vibe[] = [
  VIBES.find((v) => v.id === 'clean')!,
  VIBES.find((v) => v.id === 'midnight')!,
  VIBES.find((v) => v.id === 'paper')!,
  VIBES.find((v) => v.id === 'sage')!,
];

interface AuthLayoutProps {
  title: string;
  mode?: 'login' | 'signup' | 'callback';
  previewHandle?: string | null;
  contextElement?: React.ReactNode;
  children: React.ReactNode;
}

export const AuthSkeletonCard: React.FC = () => {
  return (
    <div
      className="w-full py-2 flex flex-col gap-5 animate-pulse"
      aria-hidden="true"
    >
      <div className="space-y-2">
        <div className="w-44 h-7 bg-surface-2 rounded-[8px]" />
        <div className="w-64 h-4 bg-surface-2 rounded-[6px]" />
      </div>
      <div className="w-full h-11 bg-surface border border-border rounded-[10px]" />
      <div className="flex items-center gap-3">
        <div className="h-px flex-1 bg-border" />
        <div className="w-6 h-3 bg-surface-2 rounded" />
        <div className="h-px flex-1 bg-border" />
      </div>
      <div className="space-y-3">
        <div className="w-24 h-4 bg-surface-2 rounded-[6px]" />
        <div className="w-full h-11 bg-surface border border-border rounded-[10px]" />
      </div>
      <div className="w-full h-11 bg-surface-2 rounded-[10px]" />
    </div>
  );
};

export const AuthLayout: React.FC<AuthLayoutProps> = ({
  title,
  mode = 'login',
  previewHandle,
  contextElement,
  children,
}) => {
  const [selectedVibeIndex, setSelectedVibeIndex] = useState(0);

  useEffect(() => {
    document.title = title;
  }, [title]);

  const activeVibe = AUTH_SHOWCASE_VIBES[selectedVibeIndex];
  const displayHandle = previewHandle ? previewHandle.replace(/^@+/, '') : 'maya';

  const customProfile = previewHandle
    ? {
        name: displayHandle,
        handle: displayHandle,
        bio: activeVibe.persona.bio,
        avatarUrl: activeVibe.persona.avatarUrl,
      }
    : undefined;

  const eyebrowLabel =
    mode === 'signup'
      ? 'Get started'
      : mode === 'callback'
        ? 'Signing in'
        : 'Account access';

  return (
    <div className="min-h-screen bg-bg text-ink flex flex-col selection:bg-ink selection:text-white">
      {/* Top bar matching site header */}
      <header className="w-full border-b border-border/70 bg-bg/90 backdrop-blur-md">
        <div className="w-full max-w-[1160px] mx-auto h-16 px-4 sm:px-6 flex items-center justify-between gap-4">
          <Logo tone="light" size="md" />

          <div className="flex items-center gap-2 sm:gap-3 shrink-0">
            {mode === 'login' && (
              <Link
                to="/signup"
                className="hidden sm:inline-flex items-center h-9 px-3 rounded-[10px] text-[14px] font-medium text-muted hover:text-ink hover:bg-surface-2 transition-colors whitespace-nowrap"
              >
                Create account
              </Link>
            )}
            {mode === 'signup' && (
              <Link
                to="/login"
                className="hidden sm:inline-flex items-center h-9 px-3 rounded-[10px] text-[14px] font-medium text-muted hover:text-ink hover:bg-surface-2 transition-colors whitespace-nowrap"
              >
                Log in
              </Link>
            )}
            <Link
              to="/"
              className="inline-flex items-center gap-1.5 h-9 px-3 rounded-[10px] text-[14px] font-medium text-ink hover:text-ink-2 hover:bg-surface-2 border border-transparent hover:border-border transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-ink"
            >
              <ArrowLeft size={15} strokeWidth={1.75} />
              <span>{copy.auth.backLink}</span>
            </Link>
          </div>
        </div>
      </header>

      {/* Main Editorial Split Grid */}
      <main className="w-full max-w-[1160px] mx-auto flex-1 grid grid-cols-1 lg:grid-cols-12 items-center gap-10 lg:gap-14 py-8 sm:py-10 px-4 sm:px-6">
        {/* Left Column: Native Flush Clerk Form */}
        <section
          aria-label="Authentication"
          className="lg:col-span-5 w-full max-w-[420px] mx-auto lg:mx-0 flex flex-col justify-center"
        >
          <span className="font-mono text-[12px] font-medium uppercase tracking-[0.08em] text-muted mb-2.5 select-none">
            {eyebrowLabel}
          </span>

          {contextElement && <div className="w-full mb-5">{contextElement}</div>}

          <div className="w-full iveo-auth-mount">{children}</div>
        </section>

        {/* Right Column: Native Iveo Interactive Space Preview */}
        <aside
          aria-label="iveo page preview"
          className="lg:col-span-7 hidden lg:flex flex-col justify-center"
        >
          <div className="w-full rounded-[20px] bg-surface border border-border px-10 py-9 relative overflow-hidden flex flex-col items-center">
            <div
              className="hero-grid-pattern absolute inset-0 pointer-events-none opacity-80"
              aria-hidden="true"
            />

            {/* Top showcase bar */}
            <div className="relative z-10 w-full flex items-center justify-between gap-4 mb-6">
              <div className="inline-flex items-center gap-2 rounded-[10px] bg-bg border border-border px-3 py-1.5 font-mono text-[12px] text-ink select-none">
                <span className="w-1.5 h-1.5 rounded-full bg-[#047857] shrink-0" />
                <span>iveo.site/@{displayHandle}</span>
              </div>

              {/* Interactive Vibe Selector */}
              <div className="flex items-center gap-3">
                <div
                  role="radiogroup"
                  aria-label="Preview vibe"
                  className="flex items-center gap-1"
                >
                  {AUTH_SHOWCASE_VIBES.map((vibe, idx) => {
                    const isSelected = idx === selectedVibeIndex;
                    return (
                      <button
                        key={vibe.id}
                        type="button"
                        role="radio"
                        aria-checked={isSelected}
                        aria-label={`Preview ${vibe.name} vibe`}
                        onClick={() => setSelectedVibeIndex(idx)}
                        className="w-6 h-6 flex items-center justify-center rounded-full cursor-pointer focus-visible:outline-2 focus-visible:outline-ink"
                      >
                        <span
                          className={cn(
                            'w-2 h-2 rounded-full transition-colors duration-150',
                            isSelected ? 'bg-ink' : 'bg-border-strong hover:bg-muted'
                          )}
                        />
                      </button>
                    );
                  })}
                </div>
                <span className="font-mono text-[12px] text-muted select-none min-w-[82px] text-right">
                  Vibe: <span className="text-ink font-medium">{activeVibe.name}</span>
                </span>
              </div>
            </div>

            {/* Live Phone Showcase */}
            <div className="relative z-10 flex items-center justify-center my-1">
              <VibePhone
                currentVibe={activeVibe}
                profile={customProfile}
                width={272}
              />
            </div>

            {/* Editorial assurances matching Hero */}
            <div className="relative z-10 mt-6 pt-5 border-t border-divider w-full flex flex-wrap items-center justify-center gap-x-5 gap-y-2 text-[13px] text-muted">
              {copy.hero.assurances.map((assurance) => (
                <div key={assurance} className="flex items-center gap-1.5 shrink-0">
                  <Check size={14} strokeWidth={2} className="text-ink shrink-0" />
                  <span>{assurance}</span>
                </div>
              ))}
            </div>
          </div>
        </aside>
      </main>

      {/* Quiet Single-Row Site Footer */}
      <footer className="w-full border-t border-border/70 py-5 px-4 sm:px-6">
        <div className="max-w-[1160px] mx-auto flex flex-col sm:flex-row items-center justify-between gap-3 text-[13px] text-muted">
          <span>{copy.brand.copyright}</span>
          <div className="flex items-center gap-5">
            <Link
              to="/terms"
              className="hover:text-ink transition-colors whitespace-nowrap"
            >
              Terms
            </Link>
            <Link
              to="/privacy"
              className="hover:text-ink transition-colors whitespace-nowrap"
            >
              Privacy
            </Link>
            <a
              href={`mailto:${copy.brand.supportEmail}`}
              className="hover:text-ink transition-colors whitespace-nowrap"
            >
              {copy.brand.supportEmail}
            </a>
          </div>
        </div>
      </footer>
    </div>
  );
};
