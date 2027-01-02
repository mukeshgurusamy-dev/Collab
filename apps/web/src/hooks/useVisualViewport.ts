import { useEffect } from 'react';

/**
 * Tracks window.visualViewport.height into CSS custom property `--vvh`
 * so iOS Safari virtual keyboards shrink drawers/sheets cleanly without
 * hiding active chat inputs or floating toolbars.
 */
export function useVisualViewport() {
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const root = document.documentElement;
    const vv = window.visualViewport;

    const update = () => {
      // Skip shrinking --vvh when user is pinch-zooming (vv.scale > 1.01) so layout isn't crushed
      const h =
        vv && vv.scale <= 1.01
          ? vv.height
          : window.innerHeight;
      if (Number.isFinite(h) && h > 0) {
        root.style.setProperty('--vvh', `${Math.round(h)}px`);
      }
    };

    update();
    if (vv) {
      vv.addEventListener('resize', update);
      vv.addEventListener('scroll', update);
    }
    window.addEventListener('resize', update);
    window.addEventListener('orientationchange', update);

    return () => {
      if (vv) {
        vv.removeEventListener('resize', update);
        vv.removeEventListener('scroll', update);
      }
      window.removeEventListener('resize', update);
      window.removeEventListener('orientationchange', update);
    };
  }, []);
}
