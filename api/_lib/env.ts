import 'dotenv/config';

/**
 * Typed environment getters for server functions under api/
 * Never import from src/.
 */

function normalizeApexHost(host: string): string {
  return host.toLowerCase() === 'www.iveo.site' ? 'iveo.site' : host;
}

function forceHttpsIfRemote(rawUrl: string): string {
  const u = new URL(rawUrl);
  const hostname = u.hostname.toLowerCase();
  const isLocal = hostname === 'localhost' || hostname.startsWith('127.') || hostname === '0.0.0.0';
  const proto = isLocal ? u.protocol : 'https:';
  return `${proto}//${normalizeApexHost(u.host)}`;
}

export function getSiteOrigin(request?: Request): string {
  const envOrigin =
    process.env.SITE_URL?.trim() ||
    process.env.VITE_SITE_ORIGIN?.trim() ||
    process.env.APP_URL?.trim();
  if (envOrigin) {
    try {
      const u = new URL(envOrigin);
      if (u.protocol === 'https:' || u.protocol === 'http:') {
        return forceHttpsIfRemote(u.toString());
      }
    } catch {
      // Fallback to host header
    }
  }

  if (request) {
    const rawProto = (request.headers.get('x-forwarded-proto') || 'https').split(',')[0].trim().toLowerCase();
    const proto = rawProto === 'http' || rawProto === 'https' ? rawProto : 'https';
    const rawHost = request.headers.get('x-forwarded-host') || request.headers.get('host');
    const host = rawHost ? rawHost.split(',')[0].trim() : '';
    if (host) {
      const isLocal = host.includes('localhost') || host.startsWith('127.');
      return `${isLocal ? proto : 'https'}://${normalizeApexHost(host)}`;
    }
  }

  return 'https://iveo.site';
}

export function getGscSiteUrl(): string | undefined {
  const raw = process.env.GSC_SITE_URL?.trim().replace(/^['"]|['"]$/g, '');
  if (!raw) return undefined;
  if (/^sc-domain:/i.test(raw)) {
    const domain = raw.slice('sc-domain:'.length).replace(/^https?:\/\//i, '').replace(/\/.*$/, '').toLowerCase().trim();
    return domain ? `sc-domain:${domain}` : undefined;
  }
  try {
    const u = new URL(raw);
    if (u.protocol === 'https:' || u.protocol === 'http:') {
      return `${forceHttpsIfRemote(u.toString())}/`;
    }
  } catch {}
  return undefined;
}

export function getCanonicalSiteOrigin(): string {
  const explicitOrigin =
    process.env.SITE_URL?.trim() ||
    process.env.VITE_SITE_ORIGIN?.trim() ||
    process.env.APP_URL?.trim();
  const gscSite = getGscSiteUrl();

  if (explicitOrigin) {
    try {
      const u = new URL(explicitOrigin);
      if ((u.protocol === 'https:' || u.protocol === 'http:') && !u.host.includes('localhost') && !u.host.startsWith('127.')) {
        const cleanHost = u.host.toLowerCase() === 'www.iveo.site' ? 'iveo.site' : u.host;
        return `https://${cleanHost}`;
      }
    } catch {}
  }

  if (gscSite) {
    if (gscSite.startsWith('sc-domain:')) {
      const domain = gscSite.slice('sc-domain:'.length);
      if (domain && !domain.includes('localhost')) {
        const cleanDomain = domain.toLowerCase() === 'www.iveo.site' ? 'iveo.site' : domain;
        return `https://${cleanDomain}`;
      }
    } else {
      try {
        const u = new URL(gscSite);
        if ((u.protocol === 'https:' || u.protocol === 'http:') && !u.host.includes('localhost') && !u.host.startsWith('127.')) {
          const cleanHost = u.host.toLowerCase() === 'www.iveo.site' ? 'iveo.site' : u.host;
          return `https://${cleanHost}`;
        }
      } catch {}
    }
  }
  return 'https://iveo.site';
}

export function getBuyMeACoffeeToken(): string | undefined {
  return process.env.BUYMEACOFFEE_ACCESS_TOKEN?.trim() || undefined;
}

function extractMetaToken(rawValue: string | undefined): string | undefined {
  const trimmed = (rawValue || '').trim().replace(/^['"]|['"]$/g, '');
  if (!trimmed) return undefined;
  const metaMatch = trimmed.match(/content=["']([^"']+)["']/i);
  if (metaMatch && metaMatch[1]) {
    return metaMatch[1].trim() || undefined;
  }
  return trimmed.replace(/[<>"']/g, '').trim() || undefined;
}

export function getGoogleSiteVerification(): string | undefined {
  return extractMetaToken(process.env.GOOGLE_SITE_VERIFICATION);
}

export function getBingSiteVerification(): string | undefined {
  return extractMetaToken(process.env.BING_SITE_VERIFICATION);
}

export function getIndexNowKey(): string | undefined {
  return process.env.INDEXNOW_KEY?.trim() || undefined;
}

export function getSeoAdminEmails(): string[] {
  const raw = process.env.SEO_ADMIN_EMAILS?.trim() || '';
  if (!raw) return [];
  return raw.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
}

export function getSupabaseUrl(): string | undefined {
  return process.env.SUPABASE_URL?.trim() || process.env.VITE_SUPABASE_URL?.trim();
}

export function getSupabasePublishableKey(): string | undefined {
  return (
    process.env.SUPABASE_PUBLISHABLE_KEY?.trim() ||
    process.env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim()
  );
}

export function getSupabaseSecretKey(): string | undefined {
  const key = process.env.SUPABASE_SECRET_KEY?.trim();
  if (!key) return undefined;

  // Accept keys starting with sb_secret_ or service_role JWTs
  if (key.startsWith('sb_secret_')) {
    return key;
  }

  // Check if JWT with role service_role
  try {
    const parts = key.split('.');
    if (parts.length === 3) {
      const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
      if (payload.role === 'service_role') {
        return key;
      }
    }
  } catch {
    // Invalid JWT
  }

  return undefined;
}

export function getClerkWebhookSigningSecret(): string | undefined {
  return process.env.CLERK_WEBHOOK_SIGNING_SECRET?.trim();
}

export function hasPublicSupabase(): boolean {
  return Boolean(getSupabaseUrl() && getSupabasePublishableKey());
}

export function hasAdminSupabase(): boolean {
  return Boolean(getSupabaseUrl() && getSupabaseSecretKey() && getClerkWebhookSigningSecret());
}

export function getRazorpayKeyId(): string {
  return (
    process.env.RAZORPAY_KEY_ID?.trim() ||
    process.env.VITE_RAZORPAY_KEY_ID?.trim() ||
    ''
  );
}

export function getRazorpayKeySecret(): string {
  return process.env.RAZORPAY_KEY_SECRET?.trim() || '';
}

export function getRazorpayWebhookSecret(): string | undefined {
  return (
    process.env.RAZORPAY_WEBHOOK_SECRET?.trim() ||
    process.env.RAZORPAY_KEY_SECRET?.trim() ||
    undefined
  );
}

