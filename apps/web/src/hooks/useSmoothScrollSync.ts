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

  // Leader: stream normalized scroll ratio at 60 Hz (16ms) with sub-pixel dedup + guaranteed trailing flush
  useEffect(() => {
    const el = containerRef.current;
    if (!el || !isCreator) return;

    let trailingTimer: number | undefined;
    let lastRatioY = -1;
    let lastRatioX = -1;
    const SCROLL_THROTTLE_MS = Math.min(16, ROOM_LIMITS.CURSOR_THROTTLE_MS);

    const emitNow = () => {
      if (!onSendRef.current) return;
      const maxY = Math.max(0, el.scrollHeight - el.clientHeight);
      const maxX = Math.max(0, el.scrollWidth - el.clientWidth);
      const ratioY = maxY > 0 ? Math.min(1, Math.max(0, el.scrollTop / maxY)) : 0;
      const ratioX = maxX > 0 ? Math.min(1, Math.max(0, el.scrollLeft / maxX)) : 0;
      if (Math.abs(ratioY - lastRatioY) < 0.0005 && Math.abs(ratioX - lastRatioX) < 0.0005) {
        return;
      }
      lastRatioY = ratioY;
      lastRatioX = ratioX;
      onSendRef.current(ratioY, ratioX);
    };

    const handleScroll = () => {
      if (!onSendRef.current) return;
      const now = performance.now();
      const elapsed = now - lastSentRef.current;
      if (elapsed >= SCROLL_THROTTLE_MS) {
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
        }, SCROLL_THROTTLE_MS + 4);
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

        // Instant snap on huge jumps (vertical OR horizontal), otherwise ultra-snappy 120-240fps glide (lambda=48 -> 95% settled in ~62ms)
        if (
          (maxY > 0 && Math.abs(diffY) > maxY * 0.65) ||
          (maxX > 0 && Math.abs(diffX) > maxX * 0.65) ||
          (Math.abs(diffY) < 1.25 && Math.abs(diffX) < 1.25 && now - targetUpdatedAt > 90)
        ) {
          el.scrollTop = targetY;
          el.scrollLeft = targetX;
          rafId = 0;
          return;
        }

        const prevTop = el.scrollTop;
        const prevLeft = el.scrollLeft;
        const alpha = 1 - Math.exp(-48 * dt);
        el.scrollTop += diffY * alpha;
        el.scrollLeft += diffX * alpha;
        // Stop spinning on 1x DPR monitors where sub-pixel scrollTop truncates to 0
        if (el.scrollTop === prevTop && el.scrollLeft === prevLeft && now - targetUpdatedAt > 90) {
          el.scrollTop = targetY;
          el.scrollLeft = targetX;
          rafId = 0;
          return;
        }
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

    // Re-apply horizontal & vertical targets whenever zoom/layout resizes scrollWidth or scrollHeight
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => {
        if (target) {
          targetUpdatedAt = performance.now();
          kickLoop();
        }
      });
      ro.observe(el);
      if (el.firstElementChild) ro.observe(el.firstElementChild);
    }

    return () => {
      unsub?.();
      ro?.disconnect();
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
