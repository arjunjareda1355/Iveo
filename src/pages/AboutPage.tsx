import React from 'react';
import { Link } from 'react-router-dom';
import { Logo } from '../components/ui/Logo';
import { Button } from '../components/ui/Button';
import { Container } from '../components/ui/Container';
import { usePageMeta } from '../hooks/usePageMeta';
import { SITE_ORIGIN } from '../lib/site';
import { copy } from '../content/copy';

export const AboutPage: React.FC = () => {
  usePageMeta({
    title: 'About Iveo – Personal Link Pages for Creators | Iveo',
    description:
      'Learn how Iveo gives creators, musicians, writers, and small businesses one fast, calm link page without clutter or tracking.',
    canonical: `${SITE_ORIGIN}/about`,
    robots: 'index, follow',
  });

  return (
    <div className="min-h-screen bg-bg text-ink flex flex-col">
      <header className="w-full border-b border-border bg-surface sticky top-0 z-30">
        <Container className="h-16 flex items-center justify-between gap-3">
          <Logo tone="light" size="md" compactMobile />
          <nav
            aria-label="About navigation"
            className="inline-flex items-center gap-1 p-1 rounded-[12px] bg-surface-2 border border-border shrink-0"
          >
            <Link
              to="/about"
              aria-current="page"
              className="min-h-[36px] inline-flex items-center text-[13px] sm:text-[14px] px-2.5 sm:px-3.5 py-1.5 rounded-[9px] bg-ink text-white font-semibold"
            >
              About
            </Link>
            <Link
              to="/faq"
              className="min-h-[36px] inline-flex items-center text-[13px] sm:text-[14px] font-medium px-2.5 sm:px-3.5 py-1.5 rounded-[9px] text-muted hover:text-ink transition-colors"
            >
              FAQ
            </Link>
            <Link
              to="/discover"
              className="min-h-[36px] inline-flex items-center text-[13px] sm:text-[14px] font-medium px-2.5 sm:px-3.5 py-1.5 rounded-[9px] text-muted hover:text-ink transition-colors"
            >
              Discover
            </Link>
          </nav>
        </Container>
      </header>

      <main className="flex-1 py-12 sm:py-16">
        <Container className="max-w-[760px]">
          <div className="bg-surface border border-border rounded-[16px] p-6 sm:p-10 shadow-xs">
            <div className="flex items-center gap-2 text-[13px] font-mono text-muted mb-2">
              <span>iveo.site</span>
              <span>•</span>
              <span>About</span>
            </div>

            <h1 className="text-[32px] font-semibold text-ink leading-tight tracking-tight">
              One calm home for your links
            </h1>

            <p className="mt-3 text-[16px] text-muted leading-relaxed">
              {copy.hero.lead}
            </p>

            <hr className="my-8 border-border" />

            <div className="space-y-8 text-[15px] leading-relaxed text-ink-2">
              <section>
                <h2 className="text-[19px] font-semibold text-ink mb-2">
                  Built for people who make things
                </h2>
                <p>
                  Creators, musicians, writers, designers, students, and small businesses shouldn&apos;t have to wrestle with cluttered ad-filled directories or bloated page builders just to share a few important links. Every iveo page lives at a short, readable address like <span className="font-mono text-ink">iveo.site/@yourname</span>.
                </p>
              </section>

              <section>
                <h2 className="text-[19px] font-semibold text-ink mb-2">
                  {copy.principles.heading}
                </h2>
                <div className="space-y-4 mt-3">
                  {copy.principles.items.map((item) => (
                    <div key={item.number} className="p-4 rounded-[12px] bg-surface-2 border border-border">
                      <div className="text-[15px] font-semibold text-ink">
                        {item.number} — {item.title}
                      </div>
                      <p className="mt-1 text-[14px] text-muted">{item.body}</p>
                    </div>
                  ))}
                </div>
              </section>

              <section>
                <h2 className="text-[19px] font-semibold text-ink mb-2">
                  Focused creator tools
                </h2>
                <p>
                  Start free with unlimited links, showcase blocks, custom button shapes, 6 ready-made vibes, QR studio, and digital business cards. Upgrade to Pro anytime for custom photo backgrounds, scheduling, password-protected links, audio and video embeds, audience signup forms, and deeper analytics.
                </p>
              </section>
            </div>

            <div className="mt-10 pt-6 border-t border-border flex flex-col sm:flex-row items-center justify-between gap-4">
              <span className="text-[13px] text-muted">
                Questions? Contact{' '}
                <a
                  href={`mailto:${copy.brand.supportEmail}`}
                  className="text-ink font-medium underline underline-offset-2"
                >
                  {copy.brand.supportEmail}
                </a>
              </span>

              <div className="flex items-center gap-3">
                <Button as={Link} to="/" variant="secondary" size="md">
                  Back to home
                </Button>
                <Button as={Link} to="/signup" variant="primary" size="md">
                  Get started free
                </Button>
              </div>
            </div>
          </div>
        </Container>
      </main>
    </div>
  );
};

export default AboutPage;
