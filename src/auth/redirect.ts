const TRUSTED_IVEO_HOSTS = new Set([
  'iveo.site',
  'www.iveo.site',
  'mcp.iveo.site',
  'api.iveo.site',
  'profile.iveo.site',
  'auth.iveo.site',
]);

function isTrustedSubdomainHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  if (TRUSTED_IVEO_HOSTS.has(h)) return true;
  if (h === 'localhost' || h === '127.0.0.1' || h.endsWith('.localhost') || h.endsWith('.run.app')) {
    return true;
  }
  return false;
}

/**
 * Validates and normalizes redirect paths to prevent open-redirect vulnerabilities.
 * Safely accepts relative paths or absolute URLs matching the current origin or trusted *.iveo.site subdomains.
 */
export function safeRedirectPath(input: string | null | undefined): string | null {
  if (!input || typeof input !== 'string') {
    return null;
  }

  let trimmed = input.trim();

  // Hard cap (allows long OAuth consent URLs with PKCE & state parameters)
  if (trimmed.length === 0 || trimmed.length > 2048) {
    return null;
  }

  let externalAbsoluteTarget: string | null = null;

  // Handle absolute URLs: allow if matching current origin or trusted iveo.site platform subdomain
  if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
    try {
      const url = new URL(trimmed);
      const targetHost = url.hostname.toLowerCase();

      if (typeof window !== 'undefined') {
        const currentHost = window.location.hostname.toLowerCase();
        const isCurrentProd = currentHost === 'iveo.site' || currentHost.endsWith('.iveo.site');
        const isSameOrigin = url.origin === window.location.origin;
        const isTrustedCrossSubdomain = isCurrentProd
          ? url.protocol === 'https:' && TRUSTED_IVEO_HOSTS.has(targetHost)
          : (url.protocol === 'http:' || url.protocol === 'https:') && isTrustedSubdomainHost(targetHost);

        if (!isSameOrigin && !isTrustedCrossSubdomain) {
          return null;
        }
        if (!isSameOrigin) {
          externalAbsoluteTarget = url.toString();
        }
      } else {
        const isLocalTarget =
          targetHost === 'localhost' || targetHost === '127.0.0.1' || targetHost.endsWith('.localhost');
        const allowedProtocol = isLocalTarget
          ? url.protocol === 'http:' || url.protocol === 'https:'
          : url.protocol === 'https:';
        if (!allowedProtocol || !isTrustedSubdomainHost(targetHost)) {
          return null;
        }
        const isDefaultSameOriginInNode =
          targetHost === 'iveo.site' || targetHost === 'localhost' || targetHost === '127.0.0.1';
        if (!isDefaultSameOriginInNode) {
          externalAbsoluteTarget = url.toString();
        }
      }

      trimmed = url.pathname + url.search + url.hash;
    } catch {
      return null;
    }
  }

  // Must start with single '/', not '//' or '/\'
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.startsWith('/\\')) {
    return null;
  }

  // Must not contain backslashes, control characters or whitespace
  if (/[\s\\\x00-\x1F\x7F]/.test(trimmed)) {
    return null;
  }

  // Must not contain a scheme (no ':' before the first '?' in path part)
  const questionIndex = trimmed.indexOf('?');
  const pathPart = questionIndex === -1 ? trimmed : trimmed.slice(0, questionIndex);
  if (pathPart.includes(':')) {
    return null;
  }

  // Must not point at an auth or callback route to avoid infinite redirect loops
  const lowerPath = pathPart.toLowerCase();
  if (
    lowerPath === '/login' ||
    lowerPath.startsWith('/login/') ||
    lowerPath === '/signup' ||
    lowerPath.startsWith('/signup/') ||
    lowerPath === '/sso-callback' ||
    lowerPath.startsWith('/sso-callback/')
  ) {
    return null;
  }

  // Keep standard 512-char bound on regular routes while permitting OAuth 2.1 consent URLs up to 2048 chars
  const maxAllowedLen = lowerPath === '/oauth/consent' ? 2048 : 512;
  const finalValue = externalAbsoluteTarget || trimmed;
  if (finalValue.length > maxAllowedLen) {
    return null;
  }

  return finalValue;
}
