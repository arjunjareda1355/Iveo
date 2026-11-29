import { useCallback, useEffect, useRef, useState } from 'react';

export interface OAuthConnectPayload {
  type?: string;
  provider?: string;
  error?: string;
  redirectUri?: string;
  channel?: any;
  profile?: {
    displayName?: string | null;
    handle?: string | null;
    avatarUrl?: string | null;
    coverUrl?: string | null;
    bio?: string | null;
    statsLabel?: string | null;
    url?: string | null;
  };
  embed?: any;
  connection?: any;
}

export interface UseOAuthConnectOptions {
  username?: string | null;
  userId?: string | null;
  onSuccess: (payload: OAuthConnectPayload, provider: string) => void | Promise<void>;
  onError: (message: string, provider: string) => void;
}

export interface UseOAuthConnectResult {
  connectingProvider: string | null;
  pendingAuthUrl: string | null;
  popupBlocked: boolean;
  startConnect: (provider: string) => Promise<void>;
  cancel: () => void;
}

function generatePollId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID().replace(/-/g, '');
    }
  } catch {}
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
}

export function useOAuthConnect({
  username,
  userId,
  onSuccess,
  onError,
}: UseOAuthConnectOptions): UseOAuthConnectResult {
  const [connectingProvider, setConnectingProvider] = useState<string | null>(null);
  const [pendingAuthUrl, setPendingAuthUrl] = useState<string | null>(null);
  const [popupBlocked, setPopupBlocked] = useState(false);

  const cleanupRef = useRef<(() => void) | null>(null);
  const finishedRef = useRef(false);
  const popupRef = useRef<Window | null>(null);

  const onSuccessRef = useRef(onSuccess);
  const onErrorRef = useRef(onError);
  onSuccessRef.current = onSuccess;
  onErrorRef.current = onError;

  const cleanup = useCallback(() => {
    if (cleanupRef.current) {
      cleanupRef.current();
      cleanupRef.current = null;
    }
  }, []);

  const cancel = useCallback(() => {
    finishedRef.current = true;
    cleanup();
    try {
      if (popupRef.current && !popupRef.current.closed) {
        popupRef.current.close();
      }
    } catch {}
    popupRef.current = null;
    setConnectingProvider(null);
    setPendingAuthUrl(null);
    setPopupBlocked(false);
  }, [cleanup]);

  useEffect(() => {
    return () => {
      cleanup();
    };
  }, [cleanup]);

  const startConnect = useCallback(
    async (rawProvider: string) => {
      const provider = (rawProvider || '').trim().toLowerCase();
      if (!provider) return;

      cancel();
      finishedRef.current = false;
      setConnectingProvider(provider);
      setPendingAuthUrl(null);
      setPopupBlocked(false);

      const isYouTube = provider === 'youtube';
      const isNarrowViewport = typeof window !== 'undefined' && window.innerWidth < 640;
      const isInIframe = typeof window !== 'undefined' && window.self !== window.top;
      const useMobileRedirect = isNarrowViewport && !isInIframe;

      const pollId = generatePollId();
      const params = new URLSearchParams({
        origin: typeof window !== 'undefined' ? window.location.origin : '',
        mode: useMobileRedirect ? 'redirect' : 'popup',
        pollId,
      });
      if (username) params.set('username', username);
      if (userId) params.set('userId', userId);
      if (useMobileRedirect && typeof window !== 'undefined') {
        params.set('returnTo', `${window.location.pathname}${window.location.search}`);
      }

      const endpoint = isYouTube
        ? `/api/oauth/youtube/url?${params.toString()}`
        : `/api/oauth/${encodeURIComponent(provider)}/url?${params.toString()}`;

      let authUrl = '';
      try {
        const res = await fetch(endpoint, { cache: 'no-store' });
        const json = await res.json().catch(() => null);
        if (!res.ok || !json?.ok || !json?.url) {
          setConnectingProvider(null);
          onErrorRef.current(
            json?.message || `${provider.charAt(0).toUpperCase() + provider.slice(1)} connection is not available right now.`,
            provider
          );
          return;
        }
        authUrl = String(json.url);
      } catch {
        setConnectingProvider(null);
        onErrorRef.current('Network error starting account connection.', provider);
        return;
      }

      if (useMobileRedirect && typeof window !== 'undefined') {
        window.location.assign(authUrl);
        return;
      }

      const handlePayload = (rawData: OAuthConnectPayload | null | undefined) => {
        if (!rawData || typeof rawData !== 'object' || finishedRef.current) return false;
        const msgType = String(rawData.type || '');
        const isYtSuccess = isYouTube && msgType === 'IVEO_YOUTUBE_OAUTH_SUCCESS';
        const isYtError = isYouTube && msgType === 'IVEO_YOUTUBE_OAUTH_ERROR';
        const isSocialSuccess = !isYouTube && msgType === 'IVEO_SOCIAL_OAUTH_SUCCESS';
        const isSocialError = !isYouTube && msgType === 'IVEO_SOCIAL_OAUTH_ERROR';

        if (!isYtSuccess && !isYtError && !isSocialSuccess && !isSocialError) {
          return false;
        }
        if (!isYouTube && rawData.provider && String(rawData.provider).toLowerCase() !== provider) {
          return false;
        }

        finishedRef.current = true;
        cleanup();
        try {
          if (popupRef.current && !popupRef.current.closed) {
            popupRef.current.close();
          }
        } catch {}
        popupRef.current = null;
        setConnectingProvider(null);
        setPendingAuthUrl(null);
        setPopupBlocked(false);

        if (isYtError || isSocialError) {
          onErrorRef.current(rawData.error || 'Could not authorize account.', provider);
        } else {
          void onSuccessRef.current(rawData, provider);
        }
        return true;
      };

      const w = 520;
      const h = 660;
      const left = Math.max(0, Math.round(window.screenX + (window.outerWidth - w) / 2));
      const top = Math.max(0, Math.round(window.screenY + (window.outerHeight - h) / 2));

      let popup: Window | null = null;
      try {
        popup = window.open(
          authUrl,
          `iveo_oauth_${provider}`,
          `width=${w},height=${h},left=${left},top=${top},noopener=no`
        );
      } catch {
        popup = null;
      }
      popupRef.current = popup;

      setPendingAuthUrl(authUrl);
      if (!popup || popup.closed || typeof popup.closed === 'undefined') {
        setPopupBlocked(true);
      }

      const messageHandler = (event: MessageEvent) => {
        if (event.origin !== window.location.origin) return;
        handlePayload(event.data);
      };
      window.addEventListener('message', messageHandler);

      let bc: BroadcastChannel | null = null;
      try {
        if (typeof BroadcastChannel !== 'undefined') {
          bc = new BroadcastChannel(isYouTube ? 'iveo_yt_oauth' : 'iveo_social_oauth');
          bc.onmessage = (ev) => handlePayload(ev.data);
        }
      } catch {}

      const storageKey = isYouTube ? 'iveo_yt_oauth_result' : 'iveo_social_oauth_result';
      try {
        localStorage.removeItem(storageKey);
      } catch {}

      const storageHandler = (ev: StorageEvent) => {
        if (ev.key !== storageKey || !ev.newValue) return;
        try {
          const parsed = JSON.parse(ev.newValue);
          if (handlePayload(parsed)) {
            localStorage.removeItem(storageKey);
          }
        } catch {}
      };
      window.addEventListener('storage', storageHandler);

      let pollInFlight = false;
      const pollTimer = window.setInterval(async () => {
        if (finishedRef.current || pollInFlight) return;
        pollInFlight = true;
        try {
          const r = await fetch(`/api/oauth/poll?pollId=${encodeURIComponent(pollId)}`, {
            cache: 'no-store',
          });
          if (r.ok) {
            const j = await r.json().catch(() => null);
            if (j?.ok && j.pending === false && j.result) {
              handlePayload(j.result);
            }
          }
        } catch {
          // Ignore transient poll failures
        } finally {
          pollInFlight = false;
        }
      }, 1200);

      const timeoutTimer = window.setTimeout(() => {
        if (!finishedRef.current) {
          finishedRef.current = true;
          cleanup();
          setConnectingProvider(null);
          setPendingAuthUrl(null);
          setPopupBlocked(false);
          onErrorRef.current('Connection timed out. Please try again.', provider);
        }
      }, 180_000);

      cleanupRef.current = () => {
        window.removeEventListener('message', messageHandler);
        window.removeEventListener('storage', storageHandler);
        window.clearInterval(pollTimer);
        window.clearTimeout(timeoutTimer);
        if (bc) {
          try {
            bc.close();
          } catch {}
        }
      };
    },
    [username, userId, cancel, cleanup]
  );

  return {
    connectingProvider,
    pendingAuthUrl,
    popupBlocked,
    startConnect,
    cancel,
  };
}
