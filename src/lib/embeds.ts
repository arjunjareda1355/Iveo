/**
 * Embed URL Parsing Examples:
 *
 * YouTube:
 * Valid:
 *   1. https://www.youtube.com/watch?v=dQw4w9WgXcQ -> { provider: 'youtube', canonicalUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', embedSrc: 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?rel=0&playsinline=1', aspect: '16 / 9', height: null, label: 'YouTube video' }
 *   2. https://youtu.be/dQw4w9WgXcQ?t=42 -> { provider: 'youtube', canonicalUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42s', embedSrc: 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?rel=0&playsinline=1&start=42', aspect: '16 / 9', height: null, label: 'YouTube video' }
 *   3. https://m.youtube.com/shorts/dQw4w9WgXcQ -> { provider: 'youtube', canonicalUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', embedSrc: 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?rel=0&playsinline=1', aspect: '16 / 9', height: null, label: 'YouTube video' }
 * Invalid:
 *   1. https://www.youtube.com/playlist?list=PL12345 (playlist-only returns null)
 *   2. https://www.youtube.com/@channel (channel returns null)
 *   3. https://vimeo.com/12345678 (unsupported host returns null)
 *
 * Spotify:
 * Valid:
 *   1. https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT -> { provider: 'spotify', canonicalUrl: 'https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT', embedSrc: 'https://open.spotify.com/embed/track/4cOdK2wGLETKBW3PvgPWqT?utm_source=generator', height: 152, aspect: null, label: 'Spotify track' }
 *   2. https://open.spotify.com/album/4cOdK2wGLETKBW3PvgPWqT -> { provider: 'spotify', canonicalUrl: 'https://open.spotify.com/album/4cOdK2wGLETKBW3PvgPWqT', embedSrc: 'https://open.spotify.com/embed/album/4cOdK2wGLETKBW3PvgPWqT?utm_source=generator', height: 352, aspect: null, label: 'Spotify album' }
 *   3. https://open.spotify.com/intl-de/playlist/4cOdK2wGLETKBW3PvgPWqT -> { provider: 'spotify', canonicalUrl: 'https://open.spotify.com/playlist/4cOdK2wGLETKBW3PvgPWqT', embedSrc: 'https://open.spotify.com/embed/playlist/4cOdK2wGLETKBW3PvgPWqT?utm_source=generator', height: 352, aspect: null, label: 'Spotify playlist' }
 * Invalid:
 *   1. spotify:track:4cOdK2wGLETKBW3PvgPWqT (URI format returns null)
 *   2. https://spotify.link/shortcode (short links return null)
 *   3. https://open.spotify.com/user/artistname (user links return null)
 *
 * SoundCloud:
 * Valid:
 *   1. https://soundcloud.com/artist/cool-track -> { provider: 'soundcloud', canonicalUrl: 'https://soundcloud.com/artist/cool-track', height: 166, aspect: null, label: 'SoundCloud track' }
 *   2. https://soundcloud.com/artist/sets/cool-set -> { provider: 'soundcloud', canonicalUrl: 'https://soundcloud.com/artist/sets/cool-set', height: 300, aspect: null, label: 'SoundCloud set' }
 *   3. https://soundcloud.com/creator_1/song-two -> { provider: 'soundcloud', canonicalUrl: 'https://soundcloud.com/creator_1/song-two', height: 166, aspect: null, label: 'SoundCloud track' }
 * Invalid:
 *   1. https://soundcloud.com/artist (profile-only link returns null)
 *   2. https://on.soundcloud.com/xyz123 (on.soundcloud.com short host returns null)
 *   3. https://m.soundcloud.com/artist/track (m. subdomain returns null)
 */

import { detectProviderUrl, type DetectedProviderUrl } from './providers/index.ts';
import type { EmbedProvider } from '../data/types.ts';

export { detectProviderUrl, type DetectedProviderUrl };

export interface ParsedEmbed {
  provider: EmbedProvider;
  canonicalUrl: string;
  embedSrc: string;
  label: string;
  height: number | null;
  aspect: string | null;
  identifier?: string | null;
  subtype?: string | null;
}

export function parseSmartLinkUrl(input: string): DetectedProviderUrl | null {
  return detectProviderUrl(input);
}

const YOUTUBE_ID_REGEX = /^[A-Za-z0-9_-]{11}$/;
const SPOTIFY_ID_REGEX = /^[A-Za-z0-9]{22}$/;
const SOUNDCLOUD_SEGMENT_REGEX = /^[A-Za-z0-9_-]+$/;
const SAFE_SEGMENT_REGEX = /^[A-Za-z0-9._-]+$/;

export function parseEmbedUrl(input: string): ParsedEmbed | null {
  if (!input || typeof input !== 'string') return null;

  let trimmed = input.trim();
  if (!trimmed) return null;

  // Upgrade http:// or missing scheme to https://
  trimmed = trimmed.replace(/^http:\/\//i, 'https://');
  if (!/^https:\/\//i.test(trimmed)) {
    trimmed = 'https://' + trimmed;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'https:') {
    return null;
  }

  const host = parsed.hostname.toLowerCase();

  // 1. YouTube
  if (['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtu.be'].includes(host)) {
    let videoId: string | null = null;
    const pathname = parsed.pathname;

    if (host === 'youtu.be') {
      const parts = pathname.split('/').filter(Boolean);
      if (parts.length >= 1 && YOUTUBE_ID_REGEX.test(parts[0])) {
        videoId = parts[0];
      }
    } else if (pathname === '/watch') {
      const v = parsed.searchParams.get('v');
      if (v && YOUTUBE_ID_REGEX.test(v)) {
        videoId = v;
      }
    } else {
      const match = pathname.match(/^\/(?:shorts|embed|live|v)\/([A-Za-z0-9_-]{11})/);
      if (match && YOUTUBE_ID_REGEX.test(match[1])) {
        videoId = match[1];
      }
    }

    if (!videoId) {
      return null;
    }

    // Optional start time
    let startTime: number | null = null;
    const rawT = parsed.searchParams.get('t') || parsed.searchParams.get('start');
    if (rawT) {
      const cleanT = rawT.replace(/s$/i, '');
      if (/^\d+$/.test(cleanT)) {
        const parsedT = parseInt(cleanT, 10);
        if (parsedT > 0 && parsedT <= 86400) {
          startTime = parsedT;
        }
      }
    }

    const canonicalUrl = `https://www.youtube.com/watch?v=${videoId}${
      startTime ? `&t=${startTime}s` : ''
    }`;

    const embedSrc = `https://www.youtube-nocookie.com/embed/${videoId}?rel=0&playsinline=1${
      startTime ? `&start=${startTime}` : ''
    }`;

    return {
      provider: 'youtube',
      canonicalUrl,
      embedSrc,
      label: 'YouTube video',
      height: null,
      aspect: '16 / 9',
      identifier: videoId,
      subtype: 'video',
    };
  }

  // 2. Spotify
  if (host === 'open.spotify.com') {
    let path = parsed.pathname;
    const localeMatch = path.match(/^\/intl-[a-z]{2}(?:\/|$)/i);
    if (localeMatch) {
      path = path.slice(localeMatch[0].length - 1);
    }
    if (path.startsWith('/embed/')) {
      path = path.slice('/embed'.length);
    }

    const segments = path.split('/').filter(Boolean);
    if (segments.length === 2) {
      const [type, id] = segments;
      const allowedTypes = ['track', 'episode', 'album', 'playlist', 'show', 'artist'];
      if (allowedTypes.includes(type) && SPOTIFY_ID_REGEX.test(id)) {
        const canonicalUrl = `https://open.spotify.com/${type}/${id}`;
        const embedSrc = `https://open.spotify.com/embed/${type}/${id}?utm_source=generator`;
        const isTall = ['album', 'playlist', 'show', 'artist'].includes(type);

        return {
          provider: 'spotify',
          canonicalUrl,
          embedSrc,
          label: `Spotify ${type}`,
          height: isTall ? 352 : 152,
          aspect: null,
          identifier: id,
          subtype: type,
        };
      }
    }
    return null;
  }

  // 3. SoundCloud
  if (host === 'soundcloud.com') {
    const segments = parsed.pathname.split('/').filter(Boolean);

    if (
      segments.length === 2 &&
      SOUNDCLOUD_SEGMENT_REGEX.test(segments[0]) &&
      SOUNDCLOUD_SEGMENT_REGEX.test(segments[1])
    ) {
      const canonicalUrl = `https://soundcloud.com/${segments[0]}/${segments[1]}`;
      const embedSrc = `https://w.soundcloud.com/player/?url=${encodeURIComponent(
        canonicalUrl
      )}&color=%230a0a0a&auto_play=false&hide_related=true&show_comments=false&show_user=true&show_reposts=false&show_teaser=false&visual=false`;

      return {
        provider: 'soundcloud',
        canonicalUrl,
        embedSrc,
        label: 'SoundCloud track',
        height: 166,
        aspect: null,
        identifier: `${segments[0]}/${segments[1]}`,
        subtype: 'track',
      };
    }

    if (
      segments.length === 3 &&
      SOUNDCLOUD_SEGMENT_REGEX.test(segments[0]) &&
      SOUNDCLOUD_SEGMENT_REGEX.test(segments[1]) &&
      /^s-[A-Za-z0-9_-]+$/.test(segments[2])
    ) {
      const canonicalUrl = `https://soundcloud.com/${segments[0]}/${segments[1]}/${segments[2]}`;
      const embedSrc = `https://w.soundcloud.com/player/?url=${encodeURIComponent(
        canonicalUrl
      )}&color=%230a0a0a&auto_play=false&hide_related=true&show_comments=false&show_user=true&show_reposts=false&show_teaser=false&visual=false`;

      return {
        provider: 'soundcloud',
        canonicalUrl,
        embedSrc,
        label: 'SoundCloud track',
        height: 166,
        aspect: null,
        identifier: `${segments[0]}/${segments[1]}`,
        subtype: 'track',
      };
    }

    if (
      segments.length === 3 &&
      segments[1] === 'sets' &&
      SOUNDCLOUD_SEGMENT_REGEX.test(segments[0]) &&
      SOUNDCLOUD_SEGMENT_REGEX.test(segments[2])
    ) {
      const canonicalUrl = `https://soundcloud.com/${segments[0]}/sets/${segments[2]}`;
      const embedSrc = `https://w.soundcloud.com/player/?url=${encodeURIComponent(
        canonicalUrl
      )}&color=%230a0a0a&auto_play=false&hide_related=true&show_comments=false&show_user=true&show_reposts=false&show_teaser=false&visual=false`;

      return {
        provider: 'soundcloud',
        canonicalUrl,
        embedSrc,
        label: 'SoundCloud set',
        height: 300,
        aspect: null,
        identifier: `${segments[0]}/sets/${segments[2]}`,
        subtype: 'set',
      };
    }

    return null;
  }

  // 4. Discord invites & user/server links
  if (['discord.gg', 'www.discord.gg', 'discord.com', 'www.discord.com', 'discordapp.com', 'www.discordapp.com'].includes(host)) {
    const segments = parsed.pathname.split('/').filter(Boolean);
    if (host.includes('discord.gg') && segments[0] && SAFE_SEGMENT_REGEX.test(segments[0])) {
      const code = segments[0];
      const canonicalUrl = `https://discord.gg/${code}`;
      return {
        provider: 'discord',
        canonicalUrl,
        embedSrc: canonicalUrl,
        label: 'Discord server invite',
        height: null,
        aspect: null,
        identifier: code,
        subtype: 'invite',
      };
    }
    if (segments[0] === 'invite' && segments[1] && SAFE_SEGMENT_REGEX.test(segments[1])) {
      const code = segments[1];
      const canonicalUrl = `https://discord.com/invite/${code}`;
      return {
        provider: 'discord',
        canonicalUrl,
        embedSrc: canonicalUrl,
        label: 'Discord server invite',
        height: null,
        aspect: null,
        identifier: code,
        subtype: 'invite',
      };
    }
    if (segments[0] === 'users' && segments[1] && /^\d{15,22}$/.test(segments[1])) {
      const canonicalUrl = `https://discord.com/users/${segments[1]}`;
      return {
        provider: 'discord',
        canonicalUrl,
        embedSrc: canonicalUrl,
        label: 'Discord profile',
        height: null,
        aspect: null,
        identifier: segments[1],
        subtype: 'user',
      };
    }
    return null;
  }

  // 5. GitHub profile or repository
  if (['github.com', 'www.github.com'].includes(host)) {
    const segments = parsed.pathname.split('/').filter(Boolean);
    const ignored = new Set(['features', 'enterprise', 'pricing', 'topics', 'trending', 'explore', 'settings', 'login', 'signup', 'orgs']);
    if (segments.length === 1 && SAFE_SEGMENT_REGEX.test(segments[0]) && !ignored.has(segments[0].toLowerCase())) {
      const canonicalUrl = `https://github.com/${segments[0]}`;
      return {
        provider: 'github',
        canonicalUrl,
        embedSrc: canonicalUrl,
        label: 'GitHub profile',
        height: null,
        aspect: null,
        identifier: segments[0],
        subtype: 'profile',
      };
    }
    if (segments.length >= 2 && SAFE_SEGMENT_REGEX.test(segments[0]) && SAFE_SEGMENT_REGEX.test(segments[1])) {
      const canonicalUrl = `https://github.com/${segments[0]}/${segments[1]}`;
      return {
        provider: 'github',
        canonicalUrl,
        embedSrc: canonicalUrl,
        label: 'GitHub repository',
        height: null,
        aspect: null,
        identifier: `${segments[0]}/${segments[1]}`,
        subtype: 'repo',
      };
    }
    return null;
  }

  // 6. LinkedIn profile or company
  if (['linkedin.com', 'www.linkedin.com', 'in.linkedin.com'].includes(host)) {
    const segments = parsed.pathname.split('/').filter(Boolean);
    if (segments.length >= 2 && (segments[0] === 'in' || segments[0] === 'company') && segments[1]) {
      const canonicalUrl = `https://www.linkedin.com/${segments[0]}/${segments[1]}`;
      return {
        provider: 'linkedin',
        canonicalUrl,
        embedSrc: canonicalUrl,
        label: segments[0] === 'company' ? 'LinkedIn company' : 'LinkedIn profile',
        height: null,
        aspect: null,
        identifier: segments[1],
        subtype: segments[0],
      };
    }
    return null;
  }

  // 7. X (Twitter) post or profile
  if (['x.com', 'www.x.com', 'twitter.com', 'www.twitter.com', 'mobile.twitter.com'].includes(host)) {
    const segments = parsed.pathname.split('/').filter(Boolean);
    const ignored = new Set(['home', 'explore', 'notifications', 'messages', 'i', 'search', 'settings', 'intent', 'share']);
    if (segments.length >= 3 && segments[1] === 'status' && /^\d{6,25}$/.test(segments[2])) {
      const handle = segments[0].replace(/^@+/, '');
      const statusId = segments[2];
      const canonicalUrl = `https://x.com/${handle}/status/${statusId}`;
      return {
        provider: 'x',
        canonicalUrl,
        embedSrc: canonicalUrl,
        label: 'X post',
        height: null,
        aspect: null,
        identifier: `${handle}/status/${statusId}`,
        subtype: 'post',
      };
    }
    if (segments.length === 1 && !ignored.has(segments[0].toLowerCase())) {
      const handle = segments[0].replace(/^@+/, '');
      if (/^[A-Za-z0-9_]{1,20}$/.test(handle)) {
        const canonicalUrl = `https://x.com/${handle}`;
        return {
          provider: 'x',
          canonicalUrl,
          embedSrc: canonicalUrl,
          label: 'X profile',
          height: null,
          aspect: null,
          identifier: handle,
          subtype: 'profile',
        };
      }
    }
    return null;
  }

  // 8. Instagram profile, reel, or post
  if (['instagram.com', 'www.instagram.com', 'm.instagram.com'].includes(host)) {
    const segments = parsed.pathname.split('/').filter(Boolean);
    const ignored = new Set(['explore', 'accounts', 'direct', 'stories', 'reels', 'about', 'legal', 'developer']);
    if (segments.length >= 2 && ['p', 'reel', 'reels', 'tv'].includes(segments[0].toLowerCase()) && SAFE_SEGMENT_REGEX.test(segments[1])) {
      const kind = segments[0].toLowerCase() === 'p' ? 'post' : 'reel';
      const pathType = segments[0].toLowerCase() === 'reels' ? 'reel' : segments[0].toLowerCase();
      const canonicalUrl = `https://www.instagram.com/${pathType}/${segments[1]}/`;
      return {
        provider: 'instagram',
        canonicalUrl,
        embedSrc: canonicalUrl,
        label: kind === 'reel' ? 'Instagram reel' : 'Instagram post',
        height: null,
        aspect: null,
        identifier: segments[1],
        subtype: kind,
      };
    }
    if (segments.length >= 1 && !ignored.has(segments[0].toLowerCase())) {
      const handle = segments[0].replace(/^@+/, '');
      if (/^[A-Za-z0-9._]{1,30}$/.test(handle)) {
        const canonicalUrl = `https://www.instagram.com/${handle}/`;
        return {
          provider: 'instagram',
          canonicalUrl,
          embedSrc: canonicalUrl,
          label: 'Instagram profile',
          height: null,
          aspect: null,
          identifier: handle,
          subtype: 'profile',
        };
      }
    }
    return null;
  }

  // 9. Facebook profile, page, or group
  if (['facebook.com', 'www.facebook.com', 'm.facebook.com', 'fb.com', 'www.fb.com'].includes(host)) {
    const segments = parsed.pathname.split('/').filter(Boolean);
    const ignored = new Set(['login', 'help', 'settings', 'privacy', 'policies', 'watch', 'marketplace', 'gaming', 'sharer.php', 'share']);
    if (segments[0]?.toLowerCase() === 'profile.php') {
      const fbId = parsed.searchParams.get('id');
      if (fbId && /^\d{4,25}$/.test(fbId)) {
        const canonicalUrl = `https://www.facebook.com/profile.php?id=${fbId}`;
        return {
          provider: 'facebook',
          canonicalUrl,
          embedSrc: canonicalUrl,
          label: 'Facebook profile',
          height: null,
          aspect: null,
          identifier: fbId,
          subtype: 'profile',
        };
      }
      return null;
    }
    if (segments.length >= 2 && segments[0].toLowerCase() === 'groups' && SAFE_SEGMENT_REGEX.test(segments[1])) {
      const canonicalUrl = `https://www.facebook.com/groups/${segments[1]}`;
      return {
        provider: 'facebook',
        canonicalUrl,
        embedSrc: canonicalUrl,
        label: 'Facebook group',
        height: null,
        aspect: null,
        identifier: segments[1],
        subtype: 'group',
      };
    }
    if (segments.length >= 1 && !ignored.has(segments[0].toLowerCase())) {
      const slug = segments[0] === 'pages' && segments[1] ? segments[1] : segments[0];
      if (SAFE_SEGMENT_REGEX.test(slug)) {
        const canonicalUrl = `https://www.facebook.com/${slug}`;
        return {
          provider: 'facebook',
          canonicalUrl,
          embedSrc: canonicalUrl,
          label: 'Facebook page',
          height: null,
          aspect: null,
          identifier: slug,
          subtype: 'profile',
        };
      }
    }
    return null;
  }

  // 10. Threads profile or thread post
  if (['threads.net', 'www.threads.net', 'threads.com', 'www.threads.com'].includes(host)) {
    const segments = parsed.pathname.split('/').filter(Boolean);
    const ignored = new Set(['login', 'search', 'activity', 'settings', 'about', 'privacy']);
    if (segments.length >= 3 && segments[1] === 'post' && SAFE_SEGMENT_REGEX.test(segments[2])) {
      const handle = segments[0].replace(/^@+/, '');
      const canonicalUrl = `https://www.threads.net/@${handle}/post/${segments[2]}`;
      return {
        provider: 'threads',
        canonicalUrl,
        embedSrc: canonicalUrl,
        label: 'Threads post',
        height: null,
        aspect: null,
        identifier: `${handle}/post/${segments[2]}`,
        subtype: 'post',
      };
    }
    if (segments.length >= 2 && segments[0] === 't' && SAFE_SEGMENT_REGEX.test(segments[1])) {
      const canonicalUrl = `https://www.threads.net/t/${segments[1]}`;
      return {
        provider: 'threads',
        canonicalUrl,
        embedSrc: canonicalUrl,
        label: 'Threads post',
        height: null,
        aspect: null,
        identifier: segments[1],
        subtype: 'post',
      };
    }
    if (segments.length >= 1 && !ignored.has(segments[0].toLowerCase())) {
      const handle = segments[0].replace(/^@+/, '');
      if (/^[A-Za-z0-9._]{1,30}$/.test(handle)) {
        const canonicalUrl = `https://www.threads.net/@${handle}`;
        return {
          provider: 'threads',
          canonicalUrl,
          embedSrc: canonicalUrl,
          label: 'Threads profile',
          height: null,
          aspect: null,
          identifier: handle,
          subtype: 'profile',
        };
      }
    }
    return null;
  }

  // 11. Pinterest pin, board, or profile (pinterest.* and pin.it)
  const isPinterestHost =
    host === 'pin.it' ||
    host === 'www.pin.it' ||
    /^(?:[a-z0-9-]+\.)?pinterest\.(?:com|co\.uk|ca|de|fr|jp|com\.au|in|es|it|at|ch|nl|se|dk|no|nz|ie|pt|ph|cl|co|mx|ar|pe|com\.mx|co\.kr|ru|pl)$/i.test(
      host
    );
  if (isPinterestHost) {
    const segments = parsed.pathname.split('/').filter(Boolean);
    if (host.endsWith('pin.it') && segments[0] && SAFE_SEGMENT_REGEX.test(segments[0])) {
      const canonicalUrl = `https://pin.it/${segments[0]}`;
      return {
        provider: 'pinterest',
        canonicalUrl,
        embedSrc: canonicalUrl,
        label: 'Pinterest pin',
        height: null,
        aspect: null,
        identifier: segments[0],
        subtype: 'pin',
      };
    }
    if (segments[0]?.toLowerCase() === 'pin' && segments[1] && SAFE_SEGMENT_REGEX.test(segments[1])) {
      const pinId = segments[1];
      const canonicalUrl = `https://www.pinterest.com/pin/${pinId}/`;
      return {
        provider: 'pinterest',
        canonicalUrl,
        embedSrc: canonicalUrl,
        label: 'Pinterest pin',
        height: null,
        aspect: null,
        identifier: pinId,
        subtype: 'pin',
      };
    }
    const ignored = new Set(['ideas', 'today', 'explore', 'search', 'settings', 'business', 'login', '_']);
    if (segments.length >= 2 && !ignored.has(segments[0].toLowerCase()) && SAFE_SEGMENT_REGEX.test(segments[0]) && SAFE_SEGMENT_REGEX.test(segments[1])) {
      const user = segments[0].replace(/^@+/, '');
      const board = segments[1];
      const canonicalUrl = `https://www.pinterest.com/${user}/${board}/`;
      return {
        provider: 'pinterest',
        canonicalUrl,
        embedSrc: canonicalUrl,
        label: 'Pinterest board',
        height: null,
        aspect: null,
        identifier: `${user}/${board}`,
        subtype: 'board',
      };
    }
    if (segments.length === 1 && !ignored.has(segments[0].toLowerCase()) && SAFE_SEGMENT_REGEX.test(segments[0])) {
      const user = segments[0].replace(/^@+/, '');
      const canonicalUrl = `https://www.pinterest.com/${user}/`;
      return {
        provider: 'pinterest',
        canonicalUrl,
        embedSrc: canonicalUrl,
        label: 'Pinterest profile',
        height: null,
        aspect: null,
        identifier: user,
        subtype: 'profile',
      };
    }
    return null;
  }

  // 12. Linktree
  if (['linktr.ee', 'www.linktr.ee', 'linktree.com', 'www.linktree.com'].includes(host)) {
    const segments = parsed.pathname.split('/').filter(Boolean);
    const slug = (segments[0] || '').replace(/^@+/, '');
    if (slug && SAFE_SEGMENT_REGEX.test(slug)) {
      const canonicalUrl = `https://linktr.ee/${slug}`;
      return {
        provider: 'linktree',
        canonicalUrl,
        embedSrc: canonicalUrl,
        label: 'Linktree page',
        height: null,
        aspect: null,
        identifier: slug,
        subtype: 'profile',
      };
    }
    return null;
  }

  // 13. Bluesky profile
  if (['bsky.app', 'www.bsky.app'].includes(host)) {
    const segments = parsed.pathname.split('/').filter(Boolean);
    if (segments[0] === 'profile' && segments[1] && SAFE_SEGMENT_REGEX.test(segments[1])) {
      const canonicalUrl = `https://bsky.app/profile/${segments[1]}`;
      return {
        provider: 'bluesky',
        canonicalUrl,
        embedSrc: canonicalUrl,
        label: 'Bluesky profile',
        height: null,
        aspect: null,
        identifier: segments[1],
        subtype: 'profile',
      };
    }
    return null;
  }

  // 14. Twitch channel, video, or clip
  if (host === 'clips.twitch.tv') {
    const segments = parsed.pathname.split('/').filter(Boolean);
    const slug = segments[0] === 'embed' ? parsed.searchParams.get('clip') || '' : segments[0] || '';
    if (slug && /^[A-Za-z0-9_-]+$/.test(slug)) {
      return {
        provider: 'twitch',
        canonicalUrl: `https://clips.twitch.tv/${slug}`,
        embedSrc: `https://clips.twitch.tv/embed?clip=${encodeURIComponent(slug)}&autoplay=false`,
        label: 'Twitch clip',
        height: null,
        aspect: '16 / 9',
        identifier: slug,
        subtype: 'clip',
      };
    }
    return null;
  }
  if (['twitch.tv', 'www.twitch.tv', 'm.twitch.tv'].includes(host)) {
    const segments = parsed.pathname.split('/').filter(Boolean);
    if (segments[0] === 'videos' && segments[1] && /^\d+$/.test(segments[1])) {
      return {
        provider: 'twitch',
        canonicalUrl: `https://www.twitch.tv/videos/${segments[1]}`,
        embedSrc: `https://player.twitch.tv/?video=${encodeURIComponent(segments[1])}&autoplay=false`,
        label: 'Twitch video',
        height: null,
        aspect: '16 / 9',
        identifier: segments[1],
        subtype: 'video',
      };
    }
    if (segments[0] && segments[1] === 'clip' && segments[2] && /^[A-Za-z0-9_-]+$/.test(segments[2])) {
      const channel = segments[0].toLowerCase();
      return {
        provider: 'twitch',
        canonicalUrl: `https://www.twitch.tv/${channel}/clip/${segments[2]}`,
        embedSrc: `https://clips.twitch.tv/embed?clip=${encodeURIComponent(segments[2])}&autoplay=false`,
        label: 'Twitch clip',
        height: null,
        aspect: '16 / 9',
        identifier: segments[2],
        subtype: 'clip',
      };
    }
    const ignored = new Set([
      'directory', 'downloads', 'jobs', 'p', 'settings', 'subscriptions',
      'inventory', 'wallet', 'turbo', 'videos', 'search', 'login', 'signup',
      'friends', 'messages', 'store', 'moderator', 'popout',
    ]);
    const channel = (segments[0] || '').replace(/^@+/, '').toLowerCase();
    if (channel && !ignored.has(channel) && /^[a-z0-9_]{2,32}$/.test(channel)) {
      return {
        provider: 'twitch',
        canonicalUrl: `https://www.twitch.tv/${channel}`,
        embedSrc: `https://player.twitch.tv/?channel=${encodeURIComponent(channel)}&autoplay=false`,
        label: 'Twitch channel',
        height: null,
        aspect: '16 / 9',
        identifier: channel,
        subtype: 'profile',
      };
    }
    return null;
  }

  // 15. Snapchat profile, spotlight, story, or short link
  if (host === 't.snapchat.com') {
    const segments = parsed.pathname.split('/').filter(Boolean);
    if (segments[0] && SAFE_SEGMENT_REGEX.test(segments[0])) {
      const canonicalUrl = `https://t.snapchat.com/${segments[0]}`;
      return {
        provider: 'snapchat',
        canonicalUrl,
        embedSrc: canonicalUrl,
        label: 'Snapchat profile',
        height: null,
        aspect: null,
        identifier: segments[0],
        subtype: 'profile',
      };
    }
    return null;
  }
  if (host === 'story.snapchat.com') {
    const segments = parsed.pathname.split('/').filter(Boolean);
    const slug = segments[0] === 's' && segments[1] ? segments[1] : segments[0] || '';
    if (slug && SAFE_SEGMENT_REGEX.test(slug)) {
      const canonicalUrl = `https://story.snapchat.com/s/${slug}`;
      return {
        provider: 'snapchat',
        canonicalUrl,
        embedSrc: canonicalUrl,
        label: 'Snapchat Story',
        height: null,
        aspect: null,
        identifier: slug,
        subtype: 'story',
      };
    }
    return null;
  }
  if (['snapchat.com', 'www.snapchat.com'].includes(host)) {
    const segments = parsed.pathname.split('/').filter(Boolean);
    if (segments[0] === 'add' && segments[1] && SAFE_SEGMENT_REGEX.test(segments[1])) {
      const user = segments[1].replace(/^@+/, '');
      const canonicalUrl = `https://www.snapchat.com/add/${user}`;
      return {
        provider: 'snapchat',
        canonicalUrl,
        embedSrc: canonicalUrl,
        label: 'Snapchat profile',
        height: null,
        aspect: null,
        identifier: user,
        subtype: 'profile',
      };
    }
    if (segments[0] === 'spotlight' && segments[1] && SAFE_SEGMENT_REGEX.test(segments[1])) {
      const canonicalUrl = `https://www.snapchat.com/spotlight/${segments[1]}`;
      return {
        provider: 'snapchat',
        canonicalUrl,
        embedSrc: canonicalUrl,
        label: 'Snapchat Spotlight',
        height: null,
        aspect: null,
        identifier: segments[1],
        subtype: 'spotlight',
      };
    }
    if (segments[0] === 'p' && segments[1] && SAFE_SEGMENT_REGEX.test(segments[1])) {
      const idPath = segments.slice(1, 3).filter((s) => SAFE_SEGMENT_REGEX.test(s)).join('/');
      const canonicalUrl = `https://www.snapchat.com/p/${idPath}`;
      return {
        provider: 'snapchat',
        canonicalUrl,
        embedSrc: canonicalUrl,
        label: 'Snapchat Spotlight',
        height: null,
        aspect: null,
        identifier: idPath,
        subtype: 'spotlight',
      };
    }
    if ((segments[0] === 's' || segments[0] === 'stories') && segments[1] && SAFE_SEGMENT_REGEX.test(segments[1])) {
      const canonicalUrl = `https://www.snapchat.com/${segments[0]}/${segments[1]}`;
      return {
        provider: 'snapchat',
        canonicalUrl,
        embedSrc: canonicalUrl,
        label: 'Snapchat Story',
        height: null,
        aspect: null,
        identifier: segments[1],
        subtype: 'story',
      };
    }
    const ignored = new Set([
      'add', 'p', 's', 'spotlight', 'lens', 'explore', 'discover',
      'scan', 'download', 'privacy', 'terms', 'support', 'creators',
      'business', 'safety', 'stories',
    ]);
    const user = (segments[0] || '').replace(/^@+/, '');
    if (user && !ignored.has(user.toLowerCase()) && SAFE_SEGMENT_REGEX.test(user)) {
      const canonicalUrl = `https://www.snapchat.com/add/${user}`;
      return {
        provider: 'snapchat',
        canonicalUrl,
        embedSrc: canonicalUrl,
        label: 'Snapchat profile',
        height: null,
        aspect: null,
        identifier: user,
        subtype: 'profile',
      };
    }
    return null;
  }

  // 16. Epidemic Sound tracks & artist profiles
  if (
    ['epidemicsound.com', 'www.epidemicsound.com', 'player.epidemicsound.com', 'share.epidemicsound.com'].includes(host)
  ) {
    const segments = parsed.pathname.split('/').filter(Boolean);
    if (
      ((segments[0] === 'track' || segments[0] === 'tracks') && segments[1] && SAFE_SEGMENT_REGEX.test(segments[1])) ||
      (segments[0] === 'music' && segments[1] === 'tracks' && segments[2] && SAFE_SEGMENT_REGEX.test(segments[2])) ||
      (segments[0] === 'player' && segments[1] === 'track' && segments[2] && SAFE_SEGMENT_REGEX.test(segments[2]))
    ) {
      const id = segments[0] === 'music' || segments[0] === 'player' ? segments[2] : segments[1];
      const canonicalUrl = `https://www.epidemicsound.com/track/${id}/`;
      return {
        provider: 'epidemic',
        canonicalUrl,
        embedSrc: canonicalUrl,
        label: 'Epidemic Sound track',
        height: 120,
        aspect: null,
        identifier: id,
        subtype: 'track',
      };
    }
    if (
      ((segments[0] === 'artists' || segments[0] === 'artist' || segments[0] === 'creator') &&
        segments[1] &&
        SAFE_SEGMENT_REGEX.test(segments[1])) ||
      (segments[0] === 'music' && segments[1] === 'artists' && segments[2] && SAFE_SEGMENT_REGEX.test(segments[2]))
    ) {
      const slug = (segments[0] === 'music' ? segments[2] : segments[1]).replace(/^@+/, '');
      const canonicalUrl = `https://www.epidemicsound.com/artists/${slug}/`;
      return {
        provider: 'epidemic',
        canonicalUrl,
        embedSrc: canonicalUrl,
        label: 'Epidemic Sound artist',
        height: null,
        aspect: null,
        identifier: slug,
        subtype: 'profile',
      };
    }
    if (segments[0]?.startsWith('@') && segments[0].length > 1) {
      const slug = segments[0].slice(1);
      if (SAFE_SEGMENT_REGEX.test(slug)) {
        const canonicalUrl = `https://www.epidemicsound.com/artists/${slug}/`;
        return {
          provider: 'epidemic',
          canonicalUrl,
          embedSrc: canonicalUrl,
          label: 'Epidemic Sound artist',
          height: null,
          aspect: null,
          identifier: slug,
          subtype: 'profile',
        };
      }
    }
    return null;
  }

  return null;
}
