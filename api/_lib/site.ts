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
