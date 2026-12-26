import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import type {
  Appearance,
  AppearanceLock,
  Background,
  ResolvedTokens,
  ThemePreset,
} from '../../lib/appearance/types';
import { SYSTEM_DEFAULT_APPEARANCE } from '../../lib/appearance/types';
import { resolveTokens, buildAppearanceHomeSummary } from '../../lib/appearance/resolveTokens';
import {
  appearanceToLegacyMirror,
  applyVibeWithScope,
  migrateLegacyProfileToAppearanceV2,
} from '../../lib/appearance/migrate';
import { CATALOG_VIBES, findCatalogVibe, vibeToAppearanceDefaults } from '../../lib/appearance/catalog/vibes';
import { suggestButtons, suggestFonts, suggestLayouts } from '../../lib/color/recipes';
import { analyzeBackground } from '../../lib/color/analyze';
import { deltaE } from '../../lib/color/oklch';
import { buildSuggestionSeed } from '../../lib/color/prng';
import { useIvioSession } from '../../auth/useIvioSession';
import { useUpgradeDialog } from '../plan/UpgradeDialogProvider';
import { useToast } from '../ui/Toast';
import type { CardLookStyle } from '../../data/types';
import type { VibeId } from '../../lib/vibes';
import { buildAuthHeaders } from '../../lib/clerkTokenBridge';

export interface AppearanceSnackbar {
  id: number;
  message: string;
  actionLabel?: string;
  onAction?: () => void;
  secondaryLabel?: string;
  onSecondary?: () => void;
}

export type AppearanceSectionKey = 'vibe' | 'background' | 'typography' | 'buttons' | 'layout';

interface AppearanceContextValue {
  draft: Appearance;
  resolved: ResolvedTokens;
  homeSummary: ReturnType<typeof buildAppearanceHomeSummary>;
  isPro: boolean;
  isDemo: boolean;
  saveStatus: 'idle' | 'saving' | 'saved' | 'error';
  canUndo: boolean;
  canRedo: boolean;
  themes: ThemePreset[];
  themesLoading: boolean;
  snackbar: AppearanceSnackbar | null;
  advancedExpanded: boolean;
  cardLook: CardLookStyle;
  hideFooterMark: boolean;
  applyPatch: (
    nextOrUpdater: Partial<Appearance> | ((prev: Appearance) => Appearance),
    opts?: {
      coalesce?: boolean;
      snackbarMessage?: string;
      showUndo?: boolean;
      checkBgToneShift?: boolean;
    }
  ) => void;
  applyVibeChoice: (
    vibeId: string,
    scope: 'everything' | 'colors-bg' | 'fonts-layout',
    keepLocks: boolean
  ) => void;
  toggleLock: (lock: AppearanceLock) => void;
  toggleAutoMatchButtons: () => void;
  setAdvancedExpanded: (val: boolean) => void;
  setCardLook: (look: CardLookStyle) => void;
  toggleHideFooterMark: () => Promise<void>;
  undo: () => Promise<void>;
  redo: () => Promise<void>;
  resetSection: (section: AppearanceSectionKey) => void;
  resetEverything: () => void;
  surpriseMe: () => void;
  retrySave: () => Promise<void>;
  flushSave: () => Promise<void>;
  dismissSnackbar: () => void;
  showAppliedSnackbar: (message?: string) => void;
  loadThemes: () => Promise<void>;
  saveTheme: (name: string) => Promise<{ ok: boolean; error?: string }>;
  applyTheme: (theme: ThemePreset) => Promise<{ ok: boolean; error?: string }>;
  renameTheme: (id: string, name: string) => Promise<{ ok: boolean; error?: string }>;
  deleteTheme: (id: string) => Promise<{ ok: boolean; error?: string }>;
  saveScrollPos: (pathname: string, scrollY: number) => void;
  getScrollPos: (pathname: string) => number;
  trackEvent: (event: string, payload?: Record<string, unknown>) => void;
  hasCustomOverrides: boolean;
}

const AppearanceContext = createContext<AppearanceContextValue | null>(null);

function cloneAppearance(a: Appearance): Appearance {
  return JSON.parse(JSON.stringify(a));
}

function areAppearancesEqual(a: Appearance, b: Appearance): boolean {
  return JSON.stringify({ ...a, updatedAt: undefined }) === JSON.stringify({ ...b, updatedAt: undefined });
}

export const AppearanceProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const session = useIvioSession();
  const location = useLocation();
  const { openUpgrade } = useUpgradeDialog();
  const { showToast } = useToast();

  const isDemo = useMemo(() => {
    const params = new URLSearchParams(location.search);
    return params.get('demo') === '1' || params.get('autostart') === '1' || !session.userId;
  }, [location.search, session.userId]);

  const initialAppearance = useMemo<Appearance>(() => {
    if (session.appearance && session.appearance.schemaVersion === 2) {
      return cloneAppearance(session.appearance);
    }
    return migrateLegacyProfileToAppearanceV2({
      vibeId: session.vibeId,
      buttonShape: session.buttonShape,
      background: session.background,
      fontSettings: session.fontSettings,
      buttonColors: session.buttonColors,
      layoutSettings: session.layoutSettings,
      onboardingComplete: session.onboardingComplete,
    });
  }, [
    session.appearance,
    session.vibeId,
    session.buttonShape,
    session.background,
    session.fontSettings,
    session.buttonColors,
    session.layoutSettings,
    session.onboardingComplete,
  ]);

  const [draft, setDraft] = useState<Appearance>(initialAppearance);
  const [saveStatus, setSaveStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [undoStack, setUndoStack] = useState<Appearance[]>([]);
  const [redoStack, setRedoStack] = useState<Appearance[]>([]);
  const [themes, setThemes] = useState<ThemePreset[]>(() => {
    try {
      const raw = localStorage.getItem(`iveo_themes_${session.username || 'owner'}`);
      return raw ? JSON.parse(raw) : [];
    } catch {
      return [];
    }
  });
  const [themesLoading, setThemesLoading] = useState(false);
  const [snackbar, setSnackbar] = useState<AppearanceSnackbar | null>(null);
  const [advancedExpanded, setAdvancedExpandedState] = useState<boolean>(() => {
    try {
      return localStorage.getItem(`iveo_appearance_adv_${session.username || 'owner'}`) === '1';
    } catch {
      return false;
    }
  });

  const draftRef = useRef<Appearance>(draft);
  draftRef.current = draft;
  const lastCommittedRef = useRef<Appearance>(initialAppearance);
  const lastUndoPushAtRef = useRef<number>(0);
  const debounceSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const snackbarTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scrollPositionsRef = useRef<Map<string, number>>(new Map());
  const sessionInitIdRef = useRef<string | null>(null);
  const hasLocalEditsRef = useRef<boolean>(false);
  const hydratedUpdatedAtRef = useRef<string | null>(null);
  const recentSurpriseSignaturesRef = useRef<string[]>([]);
  const isSurprisingRef = useRef<boolean>(false);

  // Re-sync draft if user switches account OR async session finishes initial hydration before any local edit
  useEffect(() => {
    const key = session.username || session.userId || 'owner';
    const nextStamp = session.updatedAt || session.appearance?.updatedAt || null;
    if (sessionInitIdRef.current !== key) {
      sessionInitIdRef.current = key;
      hasLocalEditsRef.current = false;
      hydratedUpdatedAtRef.current = nextStamp;
      setDraft(initialAppearance);
      lastCommittedRef.current = initialAppearance;
      setUndoStack([]);
      setRedoStack([]);
      return;
    }
    if (
      session.isLoaded &&
      !hasLocalEditsRef.current &&
      !debounceSaveTimerRef.current &&
      nextStamp &&
      nextStamp !== hydratedUpdatedAtRef.current
    ) {
      hydratedUpdatedAtRef.current = nextStamp;
      setDraft(initialAppearance);
      lastCommittedRef.current = initialAppearance;
    }
  }, [session.username, session.userId, session.isLoaded, session.updatedAt, session.appearance, initialAppearance]);

  const trackEvent = useCallback((event: string, payload?: Record<string, unknown>) => {
    if (typeof window === 'undefined') return;
    try {
      window.dispatchEvent(
        new CustomEvent('iveo:appearance:event', {
          detail: { event, ...(payload || {}), ts: Date.now() },
        })
      );
    } catch {}
  }, []);

  const dismissSnackbar = useCallback(() => {
    if (snackbarTimerRef.current) clearTimeout(snackbarTimerRef.current);
    setSnackbar(null);
  }, []);

  const presentSnackbar = useCallback((next: Omit<AppearanceSnackbar, 'id'>, durationMs = 5000) => {
    if (snackbarTimerRef.current) clearTimeout(snackbarTimerRef.current);
    const id = Date.now() + Math.random();
    setSnackbar({ ...next, id });
    snackbarTimerRef.current = setTimeout(() => {
      setSnackbar((curr) => (curr?.id === id ? null : curr));
    }, durationMs);
  }, []);

  const syncAppearanceToClientMirrors = useCallback(
    (committed: Appearance, confirmedUpdatedAt: string) => {
      const mirror = appearanceToLegacyMirror(committed, session.layoutSettings);
      const syncFields: Record<string, any> = {
        vibeId: committed.vibeId as VibeId,
        background: mirror.background,
        buttonShape: mirror.buttonShape,
        buttonColors: mirror.buttonColors,
        fontSettings: mirror.fontSettings,
        layoutSettings: mirror.layoutSettings,
        appearance: committed,
        updatedAt: confirmedUpdatedAt,
      };
      const cleanUser = (session.username || '').replace(/^@+/, '').toLowerCase().trim();
      if (typeof window !== 'undefined' && cleanUser) {
        try {
          const raw = localStorage.getItem(`iveo_profile_${cleanUser}`) || '{}';
          const parsed = JSON.parse(raw);
          localStorage.setItem(
            `iveo_profile_${cleanUser}`,
            JSON.stringify({ ...parsed, ...syncFields })
          );
        } catch {}
        try {
          window.dispatchEvent(
            new CustomEvent('iveo-server-profile-sync', { detail: syncFields })
          );
          window.dispatchEvent(
            new CustomEvent('iveo_profile_sync', {
              detail: { username: cleanUser, type: 'profile', updatedAt: confirmedUpdatedAt },
            })
          );
        } catch {}
        try {
          if (typeof BroadcastChannel !== 'undefined') {
            const ch = new BroadcastChannel('iveo_profile_sync');
            ch.postMessage({ username: cleanUser, type: 'profile', updatedAt: confirmedUpdatedAt });
            ch.close();
          }
        } catch {}
      }
    },
    [session.username, session.layoutSettings]
  );

  // Authoritative server appearance + saved themes hydration on session ready
  useEffect(() => {
    if (isDemo || !session.isLoaded || !session.userId || !session.username) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(
          `/api/appearance?username=${encodeURIComponent(session.username!)}&_t=${Date.now()}`,
          {
            cache: 'no-store',
            headers: await buildAuthHeaders({
              'x-user-id': session.userId!,
              'x-iveo-username': session.username!,
              ...(session.primaryEmail ? { 'x-user-email': session.primaryEmail } : {}),
            }),
          }
        );
        if (!res.ok || cancelled) return;
        const json = await res.json().catch(() => null);
        if (!json?.ok || cancelled) return;

        if (Array.isArray(json.themes)) {
          setThemes(json.themes);
          try {
            localStorage.setItem(`iveo_themes_${session.username || 'owner'}`, JSON.stringify(json.themes));
          } catch {}
        }

        if (json.appearance && !hasLocalEditsRef.current && !debounceSaveTimerRef.current) {
          const serverStamp = String(json.updatedAt || json.appearance.updatedAt || '');
          const localStamp = String(hydratedUpdatedAtRef.current || '');
          const serverMs = serverStamp ? Date.parse(serverStamp) : Number.NaN;
          const localMs = localStamp ? Date.parse(localStamp) : Number.NaN;
          const isServerNewer =
            !localStamp ||
            (Boolean(serverStamp) &&
              (Number.isNaN(serverMs) || Number.isNaN(localMs)
                ? serverStamp > localStamp
                : serverMs > localMs));
          if (isServerNewer) {
            const committed = cloneAppearance(json.appearance);
            hydratedUpdatedAtRef.current = serverStamp || null;
            lastCommittedRef.current = committed;
            setDraft(committed);
            if (serverStamp) {
              syncAppearanceToClientMirrors(committed, serverStamp);
            }
          }
        }
      } catch {}
    })();
    return () => {
      cancelled = true;
    };
  }, [isDemo, session.isLoaded, session.userId, session.username, session.primaryEmail, syncAppearanceToClientMirrors]);

  const persistAppearanceNow = useCallback(
    async (targetAppearance: Appearance, opts?: { keepalive?: boolean }) => {
      const mirror = appearanceToLegacyMirror(targetAppearance, session.layoutSettings);
      const stamped: Appearance = {
        ...targetAppearance,
        updatedAt: new Date().toISOString(),
      };

      setSaveStatus('saving');
      try {
        // If authenticated (non-demo), PATCH /api/appearance is the single authoritative server save (avoids self-409 races)
        if (!isDemo && session.userId && session.username) {
          const authHeaders = await buildAuthHeaders({
            'Content-Type': 'application/json',
            'x-user-id': session.userId,
            'x-iveo-username': session.username,
            ...(session.primaryEmail ? { 'x-user-email': session.primaryEmail } : {}),
          });
          const res = await fetch('/api/appearance', {
            method: 'PATCH',
            keepalive: Boolean(opts?.keepalive),
            headers: authHeaders,
            body: JSON.stringify({
              username: session.username,
              patch: stamped,
              ifUpdatedAt: lastCommittedRef.current.updatedAt,
            }),
          });

          if (res.status === 402) {
            const body = await res.json().catch(() => ({}));
            if (body?.partialApplied && body?.appearance) {
              const partialCommitted = cloneAppearance(body.appearance);
              const partialStamp = body.updatedAt || partialCommitted.updatedAt || stamped.updatedAt!;
              lastCommittedRef.current = partialCommitted;
              hydratedUpdatedAtRef.current = partialStamp;
              setDraft(partialCommitted);
              syncAppearanceToClientMirrors(partialCommitted, partialStamp);
            } else {
              const prevSafe = cloneAppearance(lastCommittedRef.current);
              setDraft(prevSafe);
            }
            setSaveStatus('idle');
            trackEvent('pro_gate_hit', { fields: body.fields || [] });
            openUpgrade();
            return;
          }

          if (res.status === 409) {
            const body = await res.json().catch(() => ({}));
            const serverStamp = body?.updatedAt || body?.appearance?.updatedAt;
            // Retry once with the fresh server updatedAt so the user's explicit edit still persists cleanly
            const retryRes = await fetch('/api/appearance', {
              method: 'PATCH',
              headers: await buildAuthHeaders({
                'Content-Type': 'application/json',
                'x-user-id': session.userId,
                'x-iveo-username': session.username,
                ...(session.primaryEmail ? { 'x-user-email': session.primaryEmail } : {}),
              }),
              body: JSON.stringify({
                username: session.username,
                patch: stamped,
                ifUpdatedAt: serverStamp || undefined,
              }),
            });
            if (!retryRes.ok) {
              const latest = body?.appearance || body?.latest;
              if (latest) {
                lastCommittedRef.current = cloneAppearance(latest);
                setDraft(cloneAppearance(latest));
              }
              throw new Error(`HTTP_${retryRes.status}`);
            }
            const retryJson = await retryRes.json().catch(() => null);
            const committedRetry = cloneAppearance(retryJson?.appearance || stamped);
            const confirmedRetryStamp = retryJson?.updatedAt || committedRetry.updatedAt || stamped.updatedAt!;
            lastCommittedRef.current = committedRetry;
            hydratedUpdatedAtRef.current = confirmedRetryStamp;
            syncAppearanceToClientMirrors(committedRetry, confirmedRetryStamp);
            setSaveStatus('saved');
            return;
          }

          if (!res.ok) {
            throw new Error(`HTTP_${res.status}`);
          }

          const json = await res.json().catch(() => null);
          const committed = cloneAppearance(json?.appearance || stamped);
          const confirmedUpdatedAt = json?.updatedAt || committed.updatedAt || stamped.updatedAt!;
          lastCommittedRef.current = committed;
          hydratedUpdatedAtRef.current = confirmedUpdatedAt;
          syncAppearanceToClientMirrors(committed, confirmedUpdatedAt);
        } else {
          await session.updatePreferences({
            vibeId: targetAppearance.vibeId as VibeId,
            background: mirror.background,
            buttonShape: mirror.buttonShape,
            buttonColors: mirror.buttonColors,
            fontSettings: mirror.fontSettings,
            layoutSettings: mirror.layoutSettings,
            appearance: stamped,
          });
          lastCommittedRef.current = cloneAppearance(stamped);
          hydratedUpdatedAtRef.current = stamped.updatedAt || null;
          syncAppearanceToClientMirrors(stamped, stamped.updatedAt!);
        }

        setSaveStatus('saved');
      } catch {
        setSaveStatus('error');
        showToast("Couldn't save appearance changes to server. Please retry.");
      }
    },
    [session, isDemo, openUpgrade, trackEvent, syncAppearanceToClientMirrors, showToast]
  );

  const scheduleAutosave = useCallback(
    (nextAppearance: Appearance, immediate = false) => {
      if (debounceSaveTimerRef.current) {
        clearTimeout(debounceSaveTimerRef.current);
        debounceSaveTimerRef.current = null;
      }
      if (immediate) {
        void persistAppearanceNow(nextAppearance);
        return;
      }
      setSaveStatus('saving');
      debounceSaveTimerRef.current = setTimeout(() => {
        debounceSaveTimerRef.current = null;
        void persistAppearanceNow(nextAppearance);
      }, 160);
    },
    [persistAppearanceNow]
  );

  const flushSave = useCallback(async () => {
    if (debounceSaveTimerRef.current) {
      clearTimeout(debounceSaveTimerRef.current);
      debounceSaveTimerRef.current = null;
      await persistAppearanceNow(draftRef.current);
    }
  }, [persistAppearanceNow]);

  const retrySave = useCallback(async () => {
    await persistAppearanceNow(draftRef.current);
  }, [persistAppearanceNow]);

  useEffect(() => {
    const flushIfPending = () => {
      if (debounceSaveTimerRef.current) {
        clearTimeout(debounceSaveTimerRef.current);
        debounceSaveTimerRef.current = null;
        void persistAppearanceNow(draftRef.current, { keepalive: true });
      }
    };
    window.addEventListener('pagehide', flushIfPending);
    return () => {
      window.removeEventListener('pagehide', flushIfPending);
      flushIfPending();
    };
  }, [persistAppearanceNow]);

  // Perform undo
  const undo = useCallback(async () => {
    const prevStack = [...undoStack];
    if (prevStack.length === 0) return;
    const target = prevStack.pop()!;
    const currentSnapshot = cloneAppearance(draftRef.current);
    hasLocalEditsRef.current = true;
    setUndoStack(prevStack);
    setRedoStack((r) => [currentSnapshot, ...r].slice(0, 20));
    setDraft(target);
    dismissSnackbar();
    trackEvent('undo_used', { pathname: location.pathname });
    await persistAppearanceNow(target);
  }, [undoStack, dismissSnackbar, persistAppearanceNow, trackEvent, location.pathname]);

  const redo = useCallback(async () => {
    if (redoStack.length === 0) return;
    const [target, ...rest] = redoStack;
    const currentSnapshot = cloneAppearance(draftRef.current);
    hasLocalEditsRef.current = true;
    setRedoStack(rest);
    setUndoStack((u) => [...u, currentSnapshot].slice(-20));
    setDraft(target);
    dismissSnackbar();
    await persistAppearanceNow(target);
  }, [redoStack, dismissSnackbar, persistAppearanceNow]);

  const showAppliedSnackbar = useCallback(
    (message = 'Applied') => {
      presentSnackbar({
        message,
        actionLabel: 'Undo',
        onAction: () => void undo(),
      });
    },
    [presentSnackbar, undo]
  );

  const applyPatch = useCallback(
    (
      nextOrUpdater: Partial<Appearance> | ((prev: Appearance) => Appearance),
      opts?: {
        coalesce?: boolean;
        snackbarMessage?: string;
        showUndo?: boolean;
        checkBgToneShift?: boolean;
      }
    ) => {
      const prev = cloneAppearance(draftRef.current);
      const rawNext: Appearance =
        typeof nextOrUpdater === 'function'
          ? nextOrUpdater(prev)
          : {
              ...prev,
              ...nextOrUpdater,
            };

      if (areAppearancesEqual(prev, rawNext)) return;

      const now = Date.now();
      const shouldCoalesce = Boolean(opts?.coalesce) && now - lastUndoPushAtRef.current < 2000;
      if (!shouldCoalesce || undoStack.length === 0) {
        setUndoStack((u) => [...u, prev].slice(-20));
      }
      lastUndoPushAtRef.current = now;
      setRedoStack([]);

      let finalNext = cloneAppearance(rawNext);

      // Section 9.2 Smart follow-up when background changes significantly (>0.12 deltaE or tone flip)
      if (opts?.checkBgToneShift) {
        const oldBg = analyzeBackground(prev.background);
        const newBg = analyzeBackground(finalNext.background);
        const shifted =
          oldBg.tone !== newBg.tone || deltaE(oldBg.meanHex, newBg.meanHex) > 0.12;

        if (shifted) {
          const vibeObj = findCatalogVibe(finalNext.vibeId) || findCatalogVibe('porcelain')!;
          const topButtonIdeas = suggestButtons({
            bgProfile: newBg,
            bg: finalNext.background,
            vibe: vibeObj,
            current: finalNext.buttons,
            locks: finalNext.locks,
            seed: buildSuggestionSeed({
              pageId: session.username || 'owner',
              bgSignature: newBg.signature,
              vibeId: vibeObj.id,
              refreshCount: 0,
            }),
            refreshCount: 0,
          });
          const best = topButtonIdeas[0];
          if (best) {
            if (finalNext.autoMatchButtons) {
              finalNext = {
                ...finalNext,
                buttons: {
                  ...finalNext.buttons,
                  fill: best.fill,
                  text: best.text,
                  border: best.border,
                  borderWidth: best.borderWidth,
                  ...(best.surface ? { surface: best.surface } : {}),
                },
              };
              trackEvent('auto_match_prompt', { action: 'auto_applied' });
            } else {
              setTimeout(() => {
                presentSnackbar(
                  {
                    message: 'Background changed. Update buttons to match?',
                    actionLabel: 'Update',
                    onAction: () => {
                      trackEvent('auto_match_prompt', { action: 'accepted' });
                      applyPatch(
                        (curr) => ({
                          ...curr,
                          buttons: {
                            ...curr.buttons,
                            fill: best.fill,
                            text: best.text,
                            border: best.border,
                            borderWidth: best.borderWidth,
                            ...(best.surface ? { surface: best.surface } : {}),
                          },
                        }),
                        { snackbarMessage: 'Buttons updated', showUndo: true }
                      );
                    },
                    secondaryLabel: 'Keep',
                    onSecondary: () => {
                      trackEvent('auto_match_prompt', { action: 'kept' });
                      dismissSnackbar();
                    },
                  },
                  7500
                );
              }, 80);
            }
          }
        }
      }

      hasLocalEditsRef.current = true;
      setDraft(finalNext);
      scheduleAutosave(finalNext, !opts?.coalesce);

      if (opts?.showUndo !== false && !opts?.checkBgToneShift) {
        presentSnackbar({
          message: opts?.snackbarMessage || 'Applied',
          actionLabel: 'Undo',
          onAction: () => void undo(),
        });
      }
    },
    [
      undoStack.length,
      session.username,
      scheduleAutosave,
      presentSnackbar,
      dismissSnackbar,
      undo,
      trackEvent,
    ]
  );

  const applyVibeChoice = useCallback(
    (vibeId: string, scope: 'everything' | 'colors-bg' | 'fonts-layout', keepLocks: boolean) => {
      trackEvent('vibe_applied', { vibe: vibeId, scope });
      applyPatch(
        (prev) => applyVibeWithScope(prev, vibeId, scope, keepLocks),
        { snackbarMessage: 'Vibe applied', showUndo: true }
      );
    },
    [applyPatch, trackEvent]
  );

  const toggleLock = useCallback(
    (lock: AppearanceLock) => {
      const nextLocked = !draftRef.current.locks.includes(lock);
      trackEvent('lock_toggled', { field: lock, locked: nextLocked });
      applyPatch(
        (prev) => {
          const exists = prev.locks.includes(lock);
          return {
            ...prev,
            locks: exists ? prev.locks.filter((l) => l !== lock) : [...prev.locks, lock],
          };
        },
        { showUndo: false }
      );
    },
    [applyPatch, trackEvent]
  );

  const toggleAutoMatchButtons = useCallback(() => {
    applyPatch(
      (prev) => ({
        ...prev,
        autoMatchButtons: !prev.autoMatchButtons,
      }),
      {
        snackbarMessage: !draftRef.current.autoMatchButtons
          ? 'Auto-match buttons on'
          : 'Auto-match buttons off',
        showUndo: false,
      }
    );
  }, [applyPatch]);

  const setAdvancedExpanded = useCallback(
    (val: boolean) => {
      setAdvancedExpandedState(val);
      try {
        localStorage.setItem(`iveo_appearance_adv_${session.username || 'owner'}`, val ? '1' : '0');
      } catch {}
    },
    [session.username]
  );

  const resetSection = useCallback(
    (section: AppearanceSectionKey) => {
      const activeVibe = findCatalogVibe(draftRef.current.vibeId) || findCatalogVibe('porcelain')!;
      const vibeDefaults = vibeToAppearanceDefaults(
        activeVibe,
        draftRef.current.locks,
        draftRef.current.autoMatchButtons ?? true
      );

      applyPatch(
        (prev) => {
          if (section === 'vibe') {
            return vibeToAppearanceDefaults(findCatalogVibe('porcelain')!, [], prev.autoMatchButtons ?? true);
          }
          if (section === 'background') {
            return { ...prev, background: vibeDefaults.background, migratedFrom: undefined };
          }
          if (section === 'typography') {
            return { ...prev, typography: vibeDefaults.typography };
          }
          if (section === 'buttons') {
            return { ...prev, buttons: vibeDefaults.buttons };
          }
          return { ...prev, layout: vibeDefaults.layout };
        },
        { snackbarMessage: 'Section reset', showUndo: true }
      );
    },
    [applyPatch]
  );

  const resetEverything = useCallback(() => {
    applyPatch(
      () => cloneAppearance(SYSTEM_DEFAULT_APPEARANCE),
      { snackbarMessage: 'Reset to default', showUndo: true }
    );
  }, [applyPatch]);

  const runLocalSurpriseFallback = useCallback(() => {
    const allowedVibes = session.isPro
      ? CATALOG_VIBES
      : CATALOG_VIBES.filter((v) => v.tier === 'free');
    const candidates = allowedVibes.filter((v) => v.id !== draftRef.current.vibeId);
    const pool = candidates.length > 0 ? candidates : allowedVibes;
    const picked = pool[Math.floor(Math.random() * pool.length)] || CATALOG_VIBES[0];

    applyPatch(
      (prev) => {
        const base = vibeToAppearanceDefaults(picked, prev.locks, prev.autoMatchButtons ?? true);
        const targetBg: Background = prev.locks.includes('background')
          ? prev.background
          : base.background;
        const bgProf = analyzeBackground(targetBg, { pageTextHex: picked.page.text });
        const seed = buildSuggestionSeed({
          pageId: session.username || 'owner',
          bgSignature: bgProf.signature,
          vibeId: picked.id,
          refreshCount: Math.floor(Math.random() * 9999),
        });

        const btnSet = suggestButtons({
          bgProfile: bgProf,
          bg: targetBg,
          vibe: picked,
          current: base.buttons,
          locks: prev.locks,
          seed,
          refreshCount: 1,
        })[0];

        const fontCombo = suggestFonts({
          bgProfile: bgProf,
          vibe: picked,
          current: {
            name: base.typography.name,
            bio: base.typography.bio,
            button: base.typography.button,
          },
          currentSurface: btnSet?.surface || base.buttons.surface,
          locks: prev.locks,
          seed,
          isPro: session.isPro,
        })[0];

        const layoutIdea = suggestLayouts({
          bgProfile: bgProf,
          bg: targetBg,
          vibe: picked,
          buttons: base.buttons,
          currentLayout: base.layout,
          locks: prev.locks,
          seed,
        })[0];

        return {
          ...base,
          background: targetBg,
          buttons: {
            ...base.buttons,
            fill: prev.locks.includes('btn.fill') ? prev.buttons.fill : btnSet?.fill || base.buttons.fill,
            text: prev.locks.includes('btn.text') ? prev.buttons.text : btnSet?.text || base.buttons.text,
            border: prev.locks.includes('btn.border') ? prev.buttons.border : btnSet?.border || base.buttons.border,
            borderWidth: btnSet?.borderWidth ?? base.buttons.borderWidth,
            surface: btnSet?.surface || layoutIdea?.surface || base.buttons.surface,
            size: layoutIdea?.buttonSize || base.buttons.size,
            motion: layoutIdea?.motion || base.buttons.motion,
          },
          typography: {
            name: prev.locks.includes('font.name')
              ? prev.typography.name
              : fontCombo
                ? { ...base.typography.name, ...fontCombo.nameFont, source: 'suggestion' }
                : base.typography.name,
            bio: prev.locks.includes('font.bio')
              ? prev.typography.bio
              : fontCombo
                ? { ...base.typography.bio, ...fontCombo.bioFont, source: 'suggestion' }
                : base.typography.bio,
            button: prev.locks.includes('font.button')
              ? prev.typography.button
              : fontCombo
                ? { ...base.typography.button, ...fontCombo.buttonFont, source: 'suggestion' }
                : base.typography.button,
          },
          layout: prev.locks.includes('layout')
            ? prev.layout
            : layoutIdea
              ? {
                  ...base.layout,
                  header: layoutIdea.header,
                  avatar: layoutIdea.avatar,
                  linkLayout: layoutIdea.linkLayout,
                  spacing: layoutIdea.spacing,
                  width: layoutIdea.width,
                  entrance: layoutIdea.entrance,
                }
              : base.layout,
        };
      },
      { snackbarMessage: "Here's a new look", showUndo: true }
    );
  }, [session.isPro, session.username, applyPatch]);

  const surpriseMe = useCallback(() => {
    if (isSurprisingRef.current) return;
    isSurprisingRef.current = true;

    void (async () => {
      try {
        const snapshot = cloneAppearance(draftRef.current);
        const headers = await buildAuthHeaders({
          'Content-Type': 'application/json',
          ...(!isDemo && session.userId ? { 'x-user-id': session.userId } : {}),
          ...(!isDemo && session.username ? { 'x-iveo-username': session.username } : {}),
          ...(!isDemo && session.primaryEmail ? { 'x-user-email': session.primaryEmail } : {}),
        });

        const res = await fetch('/api/appearance/surprise', {
          method: 'POST',
          headers,
          body: JSON.stringify({
            username: !isDemo ? session.username : undefined,
            current: snapshot,
            locks: snapshot.locks,
            bio: session.bio || '',
            recent: recentSurpriseSignaturesRef.current.slice(-20),
          }),
        });

        const json = res.ok ? await res.json().catch(() => null) : null;
        if (json?.ok && json?.appearance) {
          if (typeof json.signature === 'string' && json.signature) {
            recentSurpriseSignaturesRef.current = [
              ...recentSurpriseSignaturesRef.current.slice(-19),
              json.signature,
            ];
          }
          const nextFromBrain = cloneAppearance(json.appearance as Appearance);
          applyPatch(() => nextFromBrain, {
            snackbarMessage: "Here's a new look",
            showUndo: true,
          });
          trackEvent('surprise_applied', {
            vibeId: nextFromBrain.vibeId,
            source: 'design-brain',
          });
          return;
        }
      } catch {
        // Fallback below if network or backend is unavailable
      } finally {
        isSurprisingRef.current = false;
      }

      runLocalSurpriseFallback();
    })();
  }, [
    isDemo,
    session.userId,
    session.username,
    session.primaryEmail,
    session.bio,
    applyPatch,
    trackEvent,
    runLocalSurpriseFallback,
  ]);

  const setCardLook = useCallback(
    async (look: CardLookStyle) => {
      try {
        await session.updatePreferences({
          layoutSettings: {
            ...(session.layoutSettings || {
              avatarShape: 'circle',
              headerAlign: 'center',
              buttonStyle: 'solid',
              linkSpacing: 'normal',
              pageWidth: 'standard',
            }),
            cardLook: look,
          },
        });
        showToast('Card look updated');
      } catch {
        showToast("Couldn't update card look");
      }
    },
    [session, showToast]
  );

  const hideFooterMark = Boolean(session.isPro && (session.hideIveoFooter || session.hideIvioFooter));

  const toggleHideFooterMark = useCallback(async () => {
    if (!session.isPro) {
      openUpgrade();
      return;
    }
    const next = !hideFooterMark;
    try {
      await session.updatePreferences({
        hideIveoFooter: next,
        hideIvioFooter: next,
      });
      showToast(next ? 'Footer branding hidden' : 'Footer branding shown');
    } catch {
      showToast("Couldn't update branding setting");
    }
  }, [session, hideFooterMark, openUpgrade, showToast]);

  // Themes API (plus demo/local fallback)
  const persistLocalThemes = useCallback(
    (list: ThemePreset[]) => {
      try {
        localStorage.setItem(`iveo_themes_${session.username || 'owner'}`, JSON.stringify(list));
      } catch {}
    },
    [session.username]
  );

  const loadThemes = useCallback(async () => {
    if (isDemo || !session.userId || !session.username) return;
    setThemesLoading(true);
    try {
      const res = await fetch(
        `/api/appearance/themes?username=${encodeURIComponent(session.username)}&_t=${Date.now()}`,
        {
          cache: 'no-store',
          headers: await buildAuthHeaders({
            'x-user-id': session.userId,
            'x-iveo-username': session.username,
            ...(session.primaryEmail ? { 'x-user-email': session.primaryEmail } : {}),
          }),
        }
      );
      if (res.ok) {
        const json = await res.json();
        if (Array.isArray(json.themes)) {
          setThemes(json.themes);
          persistLocalThemes(json.themes);
        }
      }
    } catch {} finally {
      setThemesLoading(false);
    }
  }, [isDemo, session.userId, session.username, session.primaryEmail, persistLocalThemes]);

  const saveTheme = useCallback(
    async (name: string): Promise<{ ok: boolean; error?: string }> => {
      const cleanName = name.trim();
      if (!cleanName) return { ok: false, error: 'Enter a theme name.' };
      const limit = session.isPro ? 10 : 1;
      if (themes.length >= limit) {
        if (!session.isPro) openUpgrade();
        return { ok: false, error: session.isPro ? 'Maximum 10 themes reached.' : 'Free plan supports 1 saved theme.' };
      }

      await flushSave();

      if (isDemo || !session.userId || !session.username) {
        const created: ThemePreset = {
          id: `theme-${Date.now()}`,
          name: cleanName,
          data: cloneAppearance(draftRef.current),
          createdAt: new Date().toISOString(),
        };
        const nextList = [created, ...themes];
        setThemes(nextList);
        persistLocalThemes(nextList);
        return { ok: true };
      }

      try {
        const res = await fetch('/api/appearance/themes', {
          method: 'POST',
          headers: await buildAuthHeaders({
            'Content-Type': 'application/json',
            'x-user-id': session.userId,
            'x-iveo-username': session.username,
            ...(session.primaryEmail ? { 'x-user-email': session.primaryEmail } : {}),
          }),
          body: JSON.stringify({ username: session.username, name: cleanName, appearance: draftRef.current }),
        });
        if (res.status === 402) {
          openUpgrade();
          return { ok: false, error: 'Upgrade to Pro for up to 10 saved themes.' };
        }
        const json = await res.json().catch(() => ({}));
        if (!res.ok) return { ok: false, error: json.message || json.error || 'Could not save theme.' };
        const nextList = Array.isArray(json.themes) ? json.themes : [json.theme, ...themes];
        setThemes(nextList);
        persistLocalThemes(nextList);
        return { ok: true };
      } catch {
        return { ok: false, error: 'Network error.' };
      }
    },
    [session.isPro, session.userId, session.username, session.primaryEmail, themes, isDemo, openUpgrade, persistLocalThemes, flushSave]
  );

  const applyTheme = useCallback(
    async (theme: ThemePreset): Promise<{ ok: boolean; error?: string }> => {
      if (debounceSaveTimerRef.current) {
        clearTimeout(debounceSaveTimerRef.current);
        debounceSaveTimerRef.current = null;
      }
      hasLocalEditsRef.current = true;
      const prev = cloneAppearance(draftRef.current);
      const target = cloneAppearance(theme.data);
      setUndoStack((u) => [...u, prev].slice(-20));
      setRedoStack([]);
      setDraft(target);
      setSaveStatus('saving');

      if (!isDemo && session.userId && session.username && !theme.id.startsWith('theme-')) {
        try {
          const res = await fetch(
            `/api/appearance/themes/${encodeURIComponent(theme.id)}/apply?username=${encodeURIComponent(session.username)}`,
            {
              method: 'POST',
              headers: await buildAuthHeaders({
                'Content-Type': 'application/json',
                'x-user-id': session.userId,
                'x-iveo-username': session.username,
                ...(session.primaryEmail ? { 'x-user-email': session.primaryEmail } : {}),
              }),
              body: JSON.stringify({ username: session.username }),
            }
          );
          if (res.ok) {
            const json = await res.json().catch(() => null);
            const committed = cloneAppearance(json?.appearance || target);
            const confirmedUpdatedAt = json?.updatedAt || committed.updatedAt || new Date().toISOString();
            lastCommittedRef.current = committed;
            hydratedUpdatedAtRef.current = confirmedUpdatedAt;
            setDraft(committed);
            syncAppearanceToClientMirrors(committed, confirmedUpdatedAt);
            setSaveStatus('saved');
            presentSnackbar({
              message: `Applied "${theme.name}"`,
              actionLabel: 'Undo',
              onAction: () => void undo(),
            });
            return { ok: true };
          }
          if (res.status !== 404) {
            const errJson = await res.json().catch(() => ({}));
            setSaveStatus('error');
            return { ok: false, error: errJson.message || errJson.error || 'Could not apply theme.' };
          }
        } catch {
          // Fall through to PATCH /api/appearance
        }
      }

      await persistAppearanceNow(target);
      presentSnackbar({
        message: `Applied "${theme.name}"`,
        actionLabel: 'Undo',
        onAction: () => void undo(),
      });
      return { ok: true };
    },
    [isDemo, session.userId, session.username, session.primaryEmail, persistAppearanceNow, syncAppearanceToClientMirrors, presentSnackbar, undo]
  );

  const renameTheme = useCallback(
    async (id: string, name: string): Promise<{ ok: boolean; error?: string }> => {
      const cleanName = name.trim();
      if (!cleanName) return { ok: false, error: 'Name required.' };
      const prevThemes = themes;
      const nextList = themes.map((t) => (t.id === id ? { ...t, name: cleanName } : t));
      setThemes(nextList);
      persistLocalThemes(nextList);

      if (!isDemo && session.userId && session.username) {
        try {
          const res = await fetch(
            `/api/appearance/themes/${encodeURIComponent(id)}?username=${encodeURIComponent(session.username)}`,
            {
              method: 'PATCH',
              headers: await buildAuthHeaders({
                'Content-Type': 'application/json',
                'x-user-id': session.userId,
                'x-iveo-username': session.username,
                ...(session.primaryEmail ? { 'x-user-email': session.primaryEmail } : {}),
              }),
              body: JSON.stringify({ name: cleanName }),
            }
          );
          if (!res.ok) {
            const errJson = await res.json().catch(() => ({}));
            setThemes(prevThemes);
            persistLocalThemes(prevThemes);
            const message = errJson.message || errJson.error || 'Could not rename theme.';
            showToast(message);
            return { ok: false, error: message };
          }
          const okJson = await res.json().catch(() => null);
          if (Array.isArray(okJson?.themes)) {
            setThemes(okJson.themes);
            persistLocalThemes(okJson.themes);
          }
        } catch {
          setThemes(prevThemes);
          persistLocalThemes(prevThemes);
          showToast('Network error renaming theme.');
          return { ok: false, error: 'Network error renaming theme.' };
        }
      }
      return { ok: true };
    },
    [themes, isDemo, session.userId, session.username, session.primaryEmail, persistLocalThemes, showToast]
  );

  const deleteTheme = useCallback(
    async (id: string): Promise<{ ok: boolean; error?: string }> => {
      const prevThemes = themes;
      const nextList = themes.filter((t) => t.id !== id);
      setThemes(nextList);
      persistLocalThemes(nextList);

      if (!isDemo && session.userId && session.username) {
        try {
          const res = await fetch(
            `/api/appearance/themes/${encodeURIComponent(id)}?username=${encodeURIComponent(session.username)}`,
            {
              method: 'DELETE',
              headers: await buildAuthHeaders({
                'x-user-id': session.userId,
                'x-iveo-username': session.username,
                ...(session.primaryEmail ? { 'x-user-email': session.primaryEmail } : {}),
              }),
            }
          );
          if (!res.ok) {
            const errJson = await res.json().catch(() => ({}));
            setThemes(prevThemes);
            persistLocalThemes(prevThemes);
            const message = errJson.message || errJson.error || 'Could not delete theme.';
            showToast(message);
            return { ok: false, error: message };
          }
          const okJson = await res.json().catch(() => null);
          if (Array.isArray(okJson?.themes)) {
            setThemes(okJson.themes);
            persistLocalThemes(okJson.themes);
          }
        } catch {
          setThemes(prevThemes);
          persistLocalThemes(prevThemes);
          showToast('Network error deleting theme.');
          return { ok: false, error: 'Network error deleting theme.' };
        }
      }
      return { ok: true };
    },
    [themes, isDemo, session.userId, session.username, session.primaryEmail, persistLocalThemes, showToast]
  );

  const saveScrollPos = useCallback((pathname: string, scrollY: number) => {
    scrollPositionsRef.current.set(pathname, scrollY);
  }, []);

  const getScrollPos = useCallback((pathname: string) => {
    return scrollPositionsRef.current.get(pathname) || 0;
  }, []);

  const resolved = useMemo(
    () => resolveTokens(draft, { isPro: session.isPro }),
    [draft, session.isPro]
  );

  const homeSummary = useMemo(
    () => buildAppearanceHomeSummary(draft, resolved),
    [draft, resolved]
  );

  const hasCustomOverrides = useMemo(() => {
    if (draft.migratedFrom) return true;
    const baseVibe = findCatalogVibe(draft.vibeId);
    if (!baseVibe) return true;
    const defaults = vibeToAppearanceDefaults(baseVibe, [], draft.autoMatchButtons ?? true);
    return (
      JSON.stringify(draft.background) !== JSON.stringify(defaults.background) ||
      JSON.stringify(draft.buttons) !== JSON.stringify(defaults.buttons) ||
      JSON.stringify(draft.typography) !== JSON.stringify(defaults.typography) ||
      JSON.stringify(draft.layout) !== JSON.stringify(defaults.layout)
    );
  }, [draft]);

  const value: AppearanceContextValue = {
    draft,
    resolved,
    homeSummary,
    isPro: session.isPro,
    isDemo,
    saveStatus,
    canUndo: undoStack.length > 0,
    canRedo: redoStack.length > 0,
    themes,
    themesLoading,
    snackbar,
    advancedExpanded,
    cardLook: session.layoutSettings?.cardLook || 'match_page',
    hideFooterMark,
    applyPatch,
    applyVibeChoice,
    toggleLock,
    toggleAutoMatchButtons,
    setAdvancedExpanded,
    setCardLook,
    toggleHideFooterMark,
    undo,
    redo,
    resetSection,
    resetEverything,
    surpriseMe,
    retrySave,
    flushSave,
    dismissSnackbar,
    showAppliedSnackbar,
    loadThemes,
    saveTheme,
    applyTheme,
    renameTheme,
    deleteTheme,
    saveScrollPos,
    getScrollPos,
    trackEvent,
    hasCustomOverrides,
  };

  return <AppearanceContext.Provider value={value}>{children}</AppearanceContext.Provider>;
};

export function useOptionalAppearance(): AppearanceContextValue | null {
  return useContext(AppearanceContext);
}

export function useAppearance(): AppearanceContextValue {
  const ctx = useContext(AppearanceContext);
  if (!ctx) {
    throw new Error('useAppearance must be used inside AppearanceProvider');
  }
  return ctx;
}
