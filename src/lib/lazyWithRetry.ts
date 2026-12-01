import React, { lazy } from 'react';

const RELOAD_STORAGE_PREFIX = 'iveo_chunk_reload_';
const RELOAD_COOLDOWN_MS = 15_000;

export function isChunkLoadError(err: unknown): boolean {
  const msg = String((err as any)?.message || err || '').toLowerCase();
  const name = String((err as any)?.name || '').toLowerCase();
  return (
    name === 'chunkloaderror' ||
    msg.includes('failed to fetch dynamically imported module') ||
    msg.includes('error loading dynamically imported module') ||
    msg.includes('importing a module script failed') ||
    msg.includes('loading chunk') ||
    msg.includes('unable to preload css')
  );
}

export function attemptChunkReloadOnce(key = 'app'): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const storageKey = `${RELOAD_STORAGE_PREFIX}${key}`;
    const lastTs = Number(sessionStorage.getItem(storageKey) || '0');
    const now = Date.now();
    if (!Number.isFinite(lastTs) || now - lastTs > RELOAD_COOLDOWN_MS) {
      sessionStorage.setItem(storageKey, String(now));
      window.location.reload();
      return true;
    }
  } catch {
    // ignore storage errors
  }
  return false;
}

export function lazyWithRetry<T extends React.ComponentType<any>>(
  importer: () => Promise<{ default: T }>,
  chunkKey: string
): React.LazyExoticComponent<T> {
  return lazy(async () => {
    try {
      return await importer();
    } catch (firstErr) {
      // Retry once after a brief pause for transient network or pre-transform blips
      await new Promise((r) => setTimeout(r, 150));
      try {
        return await importer();
      } catch (secondErr) {
        if (isChunkLoadError(secondErr) && attemptChunkReloadOnce(chunkKey)) {
          // Keep Suspense pending while browser reloads fresh index.html & chunks
          return new Promise<{ default: T }>(() => {});
        }
        throw secondErr;
      }
    }
  });
}
