import React, { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { Logo } from '../components/ui/Logo';
import { Button } from '../components/ui/Button';
import { Container } from '../components/ui/Container';
import { Accordion, AccordionItem } from '../components/ui/Accordion';
import { usePageMeta } from '../hooks/usePageMeta';
import { SITE_ORIGIN } from '../lib/site';
import { copy } from '../content/copy';

export const FaqPage: React.FC = () => {
  usePageMeta({
    title: 'Frequently Asked Questions | Iveo',
    description:
      'Answers to common questions about Iveo free and Pro plans, analytics, embeds, custom usernames, and privacy.',
    canonical: `${SITE_ORIGIN}/faq`,
    robots: 'index, follow',
  });

  useEffect(() => {
    const id = 'iveo-faq-jsonld';
    let scriptEl = document.getElementById(id) as HTMLScriptElement | null;
    const createdHere = !scriptEl;
    if (!scriptEl) {
      scriptEl = document.createElement('script');
      scriptEl.id = id;
      scriptEl.type = 'application/ld+json';
      document.head.appendChild(scriptEl);
    }
    scriptEl.textContent = JSON.stringify({
      '@context': 'https://schema.org',
      '@type': 'FAQPage',
      mainEntity: copy.faq.items.map((item) => ({
        '@type': 'Question',
        name: item.question,
        acceptedAnswer: {
          '@type': 'Answer',
          text: item.answer,
        },
      })),
    });

    return () => {
      if (createdHere) {
        document.getElementById(id)?.remove();
      }
    };
  }, []);

  const faqItems: AccordionItem[] = copy.faq.items.map((item) => {
    if (item.answer.includes('help@iveo.site')) {
      const parts = item.answer.split('help@iveo.site');
      return {
        question: item.question,
        answer: (
          <span>
            {parts[0]}
            <a
              href="mailto:help@iveo.site"
              className="text-ink underline underline-offset-[3px] hover:text-ink-2 font-medium"
            >
              help@iveo.site
            </a>
            {parts[1]}
          </span>
        ),
      };
    }

    return {
      question: item.question,
      answer: item.answer,
    };
  });

  return (
    <div className="min-h-screen bg-bg text-ink flex flex-col">
      <header className="w-full border-b border-border bg-surface sticky top-0 z-30">
        <Container className="h-16 flex items-center justify-between gap-3">
          <Logo tone="light" size="md" compactMobile />
          <nav
            aria-label="FAQ navigation"
            className="inline-flex items-center gap-1 p-1 rounded-[12px] bg-surface-2 border border-border shrink-0"
          >
            <Link
              to="/about"
              className="min-h-[36px] inline-flex items-center text-[13px] sm:text-[14px] font-medium px-2.5 sm:px-3.5 py-1.5 rounded-[9px] text-muted hover:text-ink transition-colors"
            >
              About
            </Link>
            <Link
              to="/faq"
              aria-current="page"
              className="min-h-[36px] inline-flex items-center text-[13px] sm:text-[14px] px-2.5 sm:px-3.5 py-1.5 rounded-[9px] bg-ink text-white font-semibold"
            >
              FAQ
            </Link>
            <Link
              to="/pricing"
              className="min-h-[36px] inline-flex items-center text-[13px] sm:text-[14px] font-medium px-2.5 sm:px-3.5 py-1.5 rounded-[9px] text-muted hover:text-ink transition-colors"
            >
              Pricing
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
              <span>{copy.faq.eyebrow}</span>
            </div>

            <h1 className="text-[32px] font-semibold text-ink leading-tight tracking-tight">
              {copy.faq.heading}
            </h1>

            <p className="mt-3 text-[16px] text-muted leading-relaxed">
              {copy.faq.leadPrefix}{' '}
              <a
                href={`mailto:${copy.brand.supportEmail}`}
                className="text-ink underline underline-offset-[3px] hover:text-ink-2 font-medium"
              >
                {copy.brand.supportEmail}
              </a>{' '}
              {copy.faq.leadSuffix}
            </p>

            <div className="mt-8">
              <Accordion items={faqItems} defaultOpenIndex={0} />
            </div>

            <div className="mt-10 pt-6 border-t border-border flex flex-col sm:flex-row items-center justify-between gap-4">
              <span className="text-[13px] text-muted">
                Ready to build your page?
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

export default FaqPage;
