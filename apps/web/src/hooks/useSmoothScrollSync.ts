import { useEffect, useRef, type RefObject } from 'react';
import { ROOM_LIMITS } from '@studytogether/shared';
import {
  getEphemeralScroll,
  subscribeEphemeralScroll,
  type EphemeralScroll,
} from '../engine/live-presence';

export interface ScrollSyncTarget {
  scrollRatioY: number;
  scrollRatioX: number;
  zoom?: number;
  updatedAt?: number;
}

interface UseSmoothScrollSyncOptions {
  containerRef: RefObject<HTMLElement | null>;
  isCreator: boolean;
  followPresenter: boolean;
  /** Ephemeral zero-React-render scroll channel key (e.g. 'p1' or 'p1:inner') */
  panelId?: string;
  docId?: string;
  syncedScroll?: ScrollSyncTarget;
  onSendScroll?: (ratioY: number, ratioX: number) => void;
  /** Re-run DOM listener attachment whenever conditional children mount/swap (e.g. loading -> preview -> edit) */
  bindKey?: unknown;
}

export function useSmoothScrollSync({
  containerRef,
  isCreator,
  followPresenter,
  panelId,
  docId,
  syncedScroll,
  onSendScroll,
  bindKey,
}: UseSmoothScrollSyncOptions) {
  const lastSentRef = useRef(0);
  const onSendRef = useRef(onSendScroll);
  onSendRef.current = onSendScroll;

  // Leader: stream normalized scroll ratio at ~45 Hz + guaranteed trailing flush so resting position is 100% exact
  useEffect(() => {
    const el = containerRef.current;
    if (!el || !isCreator) return;

    let trailingTimer: number | undefined;

    const emitNow = () => {
      if (!onSendRef.current) return;
      const maxY = Math.max(0, el.scrollHeight - el.clientHeight);
      const maxX = Math.max(0, el.scrollWidth - el.clientWidth);
      const ratioY = maxY > 0 ? Math.min(1, Math.max(0, el.scrollTop / maxY)) : 0;
      const ratioX = maxX > 0 ? Math.min(1, Math.max(0, el.scrollLeft / maxX)) : 0;
      onSendRef.current(ratioY, ratioX);
    };

    const handleScroll = () => {
      if (!onSendRef.current) return;
      const now = performance.now();
      const elapsed = now - lastSentRef.current;
      if (elapsed >= ROOM_LIMITS.CURSOR_THROTTLE_MS) {
        lastSentRef.current = now;
        if (trailingTimer !== undefined) {
          window.clearTimeout(trailingTimer);
          trailingTimer = undefined;
        }
        emitNow();
      } else if (trailingTimer === undefined) {
        trailingTimer = window.setTimeout(() => {
          trailingTimer = undefined;
          lastSentRef.current = performance.now();
          emitNow();
        }, ROOM_LIMITS.CURSOR_THROTTLE_MS + 6);
      }
    };

    el.addEventListener('scroll', handleScroll, { passive: true });
    return () => {
      if (trailingTimer !== undefined) window.clearTimeout(trailingTimer);
      el.removeEventListener('scroll', handleScroll);
    };
  }, [containerRef, isCreator, bindKey]);

  // Follower: zero-React-render 60-240fps continuous rAF glide directly from ephemeral scroll bus!
  useEffect(() => {
    const el = containerRef.current;
    if (!el || isCreator || !followPresenter) return;

    let rafId = 0;
    let lastTs = performance.now();
    let targetUpdatedAt = 0;
    let target: { scrollRatioY: number; scrollRatioX: number } | null = null;

    const kickLoop = () => {
      if (rafId) return;
      lastTs = performance.now();
      const step = (now: number) => {
        if (!target) {
          rafId = 0;
          return;
        }
        const dt = Math.min(0.05, Math.max(0.001, (now - lastTs) / 1000));
        lastTs = now;

        const maxY = Math.max(0, el.scrollHeight - el.clientHeight);
        const maxX = Math.max(0, el.scrollWidth - el.clientWidth);
        const targetY = target.scrollRatioY * maxY;
        const targetX = target.scrollRatioX * maxX;

        const diffY = targetY - el.scrollTop;
        const diffX = targetX - el.scrollLeft;

        // Settle cleanly once within sub-pixel threshold and layout has stabilized
        if (Math.abs(diffY) < 0.6 && Math.abs(diffX) < 0.6 && now - targetUpdatedAt > 120) {
          el.scrollTop = targetY;
          el.scrollLeft = targetX;
          rafId = 0;
          return;
        }

        // Snappy critically-damped tracking (lambda=32 -> ~95% settled in <95ms at 60-240fps)
        const alpha = 1 - Math.exp(-32 * dt);
        el.scrollTop += diffY * alpha;
        el.scrollLeft += diffX * alpha;
        rafId = requestAnimationFrame(step);
      };
      rafId = requestAnimationFrame(step);
    };

    const applyIncoming = (s: { docId?: string; scrollRatioY: number; scrollRatioX: number }) => {
      if (docId && s.docId && s.docId !== docId) return;
      target = { scrollRatioY: s.scrollRatioY, scrollRatioX: s.scrollRatioX };
      targetUpdatedAt = performance.now();
      kickLoop();
    };

    // Seed from ephemeral bus (latest) or fallback prop (initial hydration/zoom)
    const initialEphemeral = panelId ? getEphemeralScroll(panelId) : undefined;
    if (initialEphemeral && (!docId || initialEphemeral.docId === docId)) {
      applyIncoming(initialEphemeral);
    } else if (syncedScroll) {
      applyIncoming(syncedScroll);
    }

    const unsub = panelId
      ? subscribeEphemeralScroll(panelId, (scroll: EphemeralScroll) => applyIncoming(scroll))
      : undefined;

    return () => {
      unsub?.();
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [
    containerRef,
    isCreator,
    followPresenter,
    panelId,
    docId,
    syncedScroll?.scrollRatioY,
    syncedScroll?.scrollRatioX,
    syncedScroll?.zoom,
    syncedScroll?.updatedAt,
    bindKey,
  ]);
}
