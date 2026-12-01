import React from 'react';
import { useInRouterContext, useLocation } from 'react-router-dom';
import { Button } from '../components/ui/Button';
import { Logo } from '../components/ui/Logo';
import { copy } from '../content/copy';
import { attemptChunkReloadOnce, isChunkLoadError } from '../lib/lazyWithRetry';

interface InnerProps {
  children: React.ReactNode;
  resetKey?: string;
}

interface State {
  hasError: boolean;
  isChunkError: boolean;
}

class ErrorBoundaryInner extends React.Component<InnerProps, State> {
  constructor(props: InnerProps) {
    super(props);
    this.state = { hasError: false, isChunkError: false };
  }

  static getDerivedStateFromError(error: Error): State {
    return {
      hasError: true,
      isChunkError: isChunkLoadError(error),
    };
  }

  componentDidCatch(error: Error, _errorInfo: React.ErrorInfo) {
    if (isChunkLoadError(error)) {
      attemptChunkReloadOnce('boundary');
    }
  }

  componentDidUpdate(prevProps: InnerProps) {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false, isChunkError: false });
    }
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-bg flex flex-col items-center justify-center p-6 text-center">
          <div className="w-full max-w-md bg-surface border border-border rounded-[14px] p-8 shadow-[0_1px_2px_rgba(10,10,10,0.04)] flex flex-col items-center">
            <Logo tone="light" size="lg" />

            <h1 className="mt-6 text-[24px] font-semibold text-ink leading-tight">
              {this.state.isChunkError
                ? 'A newer version of iveo is ready'
                : copy.errors.boundaryHeading}
            </h1>

            <p className="mt-3 text-[15px] text-muted leading-relaxed">
              Reload the page to continue. If it keeps happening, email{' '}
              <a
                href="mailto:help@iveo.site"
                className="text-ink underline underline-offset-[3px] font-medium"
              >
                help@iveo.site
              </a>
              .
            </p>

            <div className="mt-8 w-full flex flex-col gap-2.5">
              <Button
                variant="primary"
                size="md"
                fullWidth
                onClick={() => window.location.reload()}
              >
                {copy.errors.reload}
              </Button>
              <Button
                variant="secondary"
                size="md"
                fullWidth
                onClick={() => window.location.assign('/')}
              >
                Back to home
              </Button>
            </div>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}

const RouterResetErrorBoundary: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { pathname, search } = useLocation();
  return <ErrorBoundaryInner resetKey={`${pathname}${search}`}>{children}</ErrorBoundaryInner>;
};

export const ErrorBoundaryPage: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const inRouter = useInRouterContext();
  if (inRouter) {
    return <RouterResetErrorBoundary>{children}</RouterResetErrorBoundary>;
  }
  return <ErrorBoundaryInner>{children}</ErrorBoundaryInner>;
};

