import React from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { Logo } from '../components/ui/Logo';
import { KEY_ERROR_IS_SECRET } from '../lib/env';
import { copy } from '../content/copy';

export const SetupMissingKey: React.FC = () => {
  return (
    <div className="min-h-screen bg-bg text-ink flex flex-col justify-between">
      {/* Top bar */}
      <header className="w-full border-b border-border/70 bg-bg/90 backdrop-blur-md">
        <div className="w-full max-w-[1160px] mx-auto h-16 px-4 sm:px-6 flex items-center justify-between">
          <Logo tone="light" size="md" />
          <Link
            to="/"
            className="inline-flex items-center gap-1.5 h-9 px-3 text-[14px] font-medium text-ink hover:text-ink-2 rounded-[10px] hover:bg-surface-2 transition-colors duration-120 whitespace-nowrap focus-visible:outline-2 focus-visible:outline-ink"
          >
            <ArrowLeft size={15} strokeWidth={1.75} />
            <span>Back to home</span>
          </Link>
        </div>
      </header>

      {/* Main card */}
      <main className="w-full max-w-[440px] mx-auto my-auto py-8 px-4 sm:px-0">
        <div className="bg-surface border border-border rounded-[16px] p-6 sm:p-8 shadow-[0_1px_2px_rgba(10,10,10,0.04)]">
          <h1 className="text-[24px] font-medium text-ink leading-tight tracking-[-0.02em]">
            Add your Clerk key
          </h1>

          {KEY_ERROR_IS_SECRET && (
            <div className="mt-4 p-3 rounded-[10px] bg-red-50 border border-red-200 text-error text-[14px]">
              A secret key (sk_...) was entered. Never paste secret keys into the frontend. Use the Publishable key (pk_test_... or pk_live_...).
            </div>
          )}

          <ol className="mt-5 space-y-3 text-[15px] text-muted list-decimal list-inside leading-relaxed">
            <li>
              Open the{' '}
              <a
                href="https://dashboard.clerk.com"
                target="_blank"
                rel="noopener noreferrer"
                className="text-ink underline underline-offset-[3px] font-medium"
              >
                Clerk Dashboard
              </a>{' '}
              for application <code className="text-ink font-mono text-[12px]">app_3KiygJnkoVqPjp00NAhi1XjtR8u</code>.
            </li>
            <li>
              Go to <strong>API keys</strong> and copy your <strong>Publishable key</strong> (starts with <code className="text-ink font-mono text-[12px]">pk_test_</code> or <code className="text-ink font-mono text-[12px]">pk_live_</code>).
            </li>
            <li>
              Set it as <code className="text-ink font-mono text-[12px]">VITE_CLERK_PUBLISHABLE_KEY</code> or paste into <code className="text-ink font-mono text-[12px]">src/lib/env.ts</code>.
            </li>
          </ol>

          <p className="mt-6 text-[14px] text-muted border-t border-border pt-4">
            Never use the secret key (sk_...) in this app.
          </p>
        </div>
      </main>

      <footer className="w-full border-t border-border/70 py-5 px-4 sm:px-6">
        <div className="max-w-[1160px] mx-auto flex flex-col sm:flex-row items-center justify-between gap-3 text-[13px] text-muted">
          <span>{copy.brand.copyright}</span>
          <div className="flex items-center gap-5">
            <Link to="/terms" className="hover:text-ink transition-colors">
              Terms
            </Link>
            <Link to="/privacy" className="hover:text-ink transition-colors">
              Privacy
            </Link>
            <a
              href={`mailto:${copy.brand.supportEmail}`}
              className="hover:text-ink transition-colors"
            >
              {copy.brand.supportEmail}
            </a>
          </div>
        </div>
      </footer>
    </div>
  );
};
