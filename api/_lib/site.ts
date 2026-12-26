export function normalizeHttpsOrigin(origin: string): string {
  const clean = (origin || '').trim().replace(/\/+$/, '');
  if (!clean) return 'https://iveo.site';
  try {
    const u = new URL(clean);
    const host = u.hostname.toLowerCase();
    const isLocal = host === 'localhost' || host.startsWith('127.') || host === '0.0.0.0';
    return `${isLocal ? u.protocol : 'https:'}//${u.host}`;
  } catch {
    return 'https://iveo.site';
  }
}

export function pageAddress(origin: string, username: string): string {
  const cleanOrigin = normalizeHttpsOrigin(origin);
  const cleanUser = encodeURIComponent(username.replace(/^@+/, '').toLowerCase().trim());
  const host = (() => {
    try {
      return new URL(cleanOrigin).hostname.toLowerCase();
    } catch {
      return 'iveo.site';
    }
  })();
  if (host === 'localhost' || host.startsWith('127.')) {
    return `${cleanOrigin}/@${cleanUser}`;
  }
  return `https://iveo.site/@${cleanUser}`;
}

export function ogImageAddress(
  origin: string,
  username?: string,
  v?: string,
  pageSlug?: string
): string {
  const cleanOrigin = normalizeHttpsOrigin(origin);
  if (!username) {
    if (pageSlug && pageSlug.trim()) {
      return `${cleanOrigin}/api/og?page=${encodeURIComponent(pageSlug.trim().toLowerCase())}`;
    }
    return `${cleanOrigin}/api/og`;
  }

  const params = new URLSearchParams({ u: username.toLowerCase() });
  if (v) {
    params.set('v', v);
  }

  return `${cleanOrigin}/api/og?${params.toString()}`;
}

export type ServerPlatformSubdomain = 'mcp' | 'api' | 'profile' | 'auth';

const SERVER_PLATFORM_SUBDOMAINS = new Set<ServerPlatformSubdomain>(['mcp', 'api', 'profile', 'auth']);

export function getPlatformSubdomainFromHost(rawHost: string): ServerPlatformSubdomain | null {
  const host = String(rawHost || '').toLowerCase().trim().split(',')[0].split(':')[0];
  if (!host) return null;
  if (host.endsWith('.iveo.site')) {
    const sub = host.slice(0, -'.iveo.site'.length) as ServerPlatformSubdomain;
    return SERVER_PLATFORM_SUBDOMAINS.has(sub) ? sub : null;
  }
  if (host.endsWith('.localhost')) {
    const sub = host.slice(0, -'.localhost'.length) as ServerPlatformSubdomain;
    return SERVER_PLATFORM_SUBDOMAINS.has(sub) ? sub : null;
  }
  return null;
}

export function resolveRequestSubdomainEndpoints(req: any): {
  origin: string;
  host: string;
  isProdDomain: boolean;
  subdomain: ServerPlatformSubdomain | null;
  mcpUrl: string;
  apiBaseUrl: string;
  openApiUrl: string;
  authOrigin: string;
  profileOrigin: string;
  mainOrigin: string;
} {
  const rawHost = String(req?.headers?.['x-forwarded-host'] || req?.headers?.host || 'iveo.site')
    .split(',')[0]
    .trim();
  const hostLower = rawHost.toLowerCase().split(':')[0];
  const rawProto = String(req?.headers?.['x-forwarded-proto'] || req?.protocol || 'https')
    .split(',')[0]
    .trim()
    .toLowerCase();
  const isLocal = /^((?:[a-z0-9-]+\.)*localhost|127\.0\.0\.1)(:\d+)?$/i.test(rawHost);
  const origin = isLocal ? `${rawProto === 'https' ? 'https' : 'http'}://${rawHost}` : `https://${rawHost}`;
  const isProdDomain = hostLower === 'iveo.site' || hostLower.endsWith('.iveo.site');
  const subdomain = getPlatformSubdomainFromHost(rawHost);

  if (isProdDomain) {
    return {
      origin,
      host: hostLower,
      isProdDomain: true,
      subdomain,
      mcpUrl: 'https://mcp.iveo.site/mcp',
      apiBaseUrl: 'https://api.iveo.site/v1',
      openApiUrl: 'https://api.iveo.site/openapi.json',
      authOrigin: 'https://auth.iveo.site',
      profileOrigin: 'https://profile.iveo.site',
      mainOrigin: 'https://iveo.site',
    };
  }

  return {
    origin,
    host: hostLower,
    isProdDomain: false,
    subdomain,
    mcpUrl: `${origin}/mcp`,
    apiBaseUrl: subdomain === 'api' ? `${origin}/v1` : `${origin}/api/v1`,
    openApiUrl: subdomain === 'api' ? `${origin}/openapi.json` : `${origin}/api/developer/openapi.json`,
    authOrigin: origin,
    profileOrigin: origin,
    mainOrigin: origin,
  };
}

