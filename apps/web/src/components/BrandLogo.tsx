import { useId } from 'react';

interface BrandLogoProps {
  size?: 'xs' | 'sm' | 'md' | 'lg';
  showWordmark?: boolean;
  hideWordmarkOnMobile?: boolean;
  tile?: boolean;
  className?: string;
  wordmarkClassName?: string;
}

const SIZE_MAP = {
  xs: { box: 'h-7 w-7', text: 'text-sm' },
  sm: { box: 'h-8 w-8', text: 'text-base' },
  md: { box: 'h-10 w-10', text: 'text-lg sm:text-xl' },
  lg: { box: 'h-12 w-12', text: 'text-2xl' },
} as const;

export function BrandLogo({
  size = 'md',
  showWordmark = true,
  hideWordmarkOnMobile = false,
  tile = false,
  className = '',
  wordmarkClassName = '',
}: BrandLogoProps) {
  const uid = useId().replace(/:/g, '');
  const blueId = `collab-blue-${uid}`;
  const emeraldId = `collab-emerald-${uid}`;
  const glassId = `collab-glass-${uid}`;
  const clipId = `collab-clip-${uid}`;
  const dims = SIZE_MAP[size];

  return (
    <span className={`inline-flex shrink-0 items-center gap-2.5 ${className}`}>
      <span
        className={`inline-flex shrink-0 items-center justify-center ${dims.box} ${
          tile
            ? 'rounded-xl border border-[#E2DFD7] bg-white p-0.5 shadow-xs dark:border-zinc-700 dark:bg-zinc-900'
            : ''
        }`}
        aria-hidden="true"
      >
        <svg
          viewBox="0 0 128 128"
          fill="none"
          xmlns="http://www.w3.org/2000/svg"
          className="h-full w-full"
        >
          <defs>
            <linearGradient id={blueId} x1="12" y1="12" x2="88" y2="88" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#3B82F6" />
              <stop offset="100%" stopColor="#1D4ED8" />
            </linearGradient>
            <linearGradient id={emeraldId} x1="40" y1="40" x2="116" y2="116" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#10B981" />
              <stop offset="100%" stopColor="#047857" />
            </linearGradient>
            <linearGradient id={glassId} x1="42" y1="42" x2="86" y2="86" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#38BDF8" />
              <stop offset="52%" stopColor="#A5F3FC" />
              <stop offset="100%" stopColor="#FFFFFF" />
            </linearGradient>
            <clipPath id={clipId}>
              <rect x="13" y="13" width="72" height="72" rx="18" />
            </clipPath>
          </defs>

          <g transform="rotate(-18 64 64)">
            {/* Layer 1: Shared Live Studio (Electric Blue) */}
            <rect x="13" y="13" width="72" height="72" rx="18" fill={`url(#${blueId})`} />
            {/* Layer 2: Freedom to Learn / Personal Flow (Emerald) */}
            <rect x="43" y="43" width="72" height="72" rx="18" fill={`url(#${emeraldId})`} />
            {/* Luminous Two-Layer Intersection Core */}
            <g clipPath={`url(#${clipId})`}>
              <rect x="43" y="43" width="72" height="72" rx="18" fill={`url(#${glassId})`} />
            </g>
          </g>
        </svg>
      </span>

      {showWordmark && (
        <span
          className={`font-display font-bold tracking-tight ${dims.text} ${
            hideWordmarkOnMobile ? 'hidden md:inline' : ''
          } ${wordmarkClassName}`}
        >
          Collab
        </span>
      )}
    </span>
  );
}
