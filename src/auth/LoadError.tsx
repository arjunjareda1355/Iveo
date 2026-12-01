import React from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { Button } from '../components/ui/Button';
import { Logo } from '../components/ui/Logo';
import { copy } from '../content/copy';

export const LoadError: React.FC = () => {
  return (
    <div className="min-h-screen bg-bg text-ink flex flex-col justify-between">
      <header className="w-full border-b border-border/70 bg-bg/90 backdrop-blur-md">
        <div className="w-full max-w-[1160px] mx-auto h-16 px-4 sm:px-6 flex items-center justify-between">
          <Logo tone="light" size="md" />
          <Link
            to="/"
            className="inline-flex items-center gap-1.5 h-9 px-3 text-[14px] font-medium text-ink hover:text-ink-2 rounded-[10px] hover:bg-surface-2 transition-colors duration-120 whitespace-nowrap focus-visible:outline-2 focus-visible:outline-ink"
          >
            <ArrowLeft size={15} strokeWidth={1.75} />
            <span>{copy.loadError.backHome}</span>
          </Link>
        </div>
      </header>

      <main className="w-full max-w-[420px] mx-auto my-auto py-8 px-4 sm:px-0">
        <div className="text-center bg-surface border border-border rounded-[16px] p-6 sm:p-8 shadow-[0_1px_2px_rgba(10,10,10,0.04)]">
          <h1 className="text-[24px] font-medium text-ink leading-tight tracking-[-0.02em]">
            {copy.loadError.title}
          </h1>
          <p className="mt-4 text-[15px] leading-relaxed text-muted">
            Check your connection and try again. If it keeps happening, email{' '}
            <a
              href="mailto:help@iveo.site"
              className="text-ink underline underline-offset-[3px] font-medium"
            >
              help@iveo.site
            </a>
            .
          </p>

          <div className="mt-8 flex flex-col gap-3">
            <Button
              variant="primary"
              size="md"
              fullWidth
              onClick={() => window.location.reload()}
            >
              {copy.loadError.tryAgain}
            </Button>
            <Button as={Link} to="/" variant="ghost" size="md" fullWidth>
              {copy.loadError.backHome}
            </Button>
          </div>
        </div>
      </main>

      <footer className="w-full border-t border-border/70 py-5 px-4 sm:px-6">
        <div className="max-w-[1160px] mx-auto flex flex-col sm:flex-row items-center justify-between gap-3 text-[13px] text-muted">
          <span>{copy.brand.copyright}</span>
          <a
            href={`mailto:${copy.brand.supportEmail}`}
            className="hover:text-ink transition-colors"
          >
            {copy.brand.supportEmail}
          </a>
        </div>
      </footer>
    </div>
  );
};
