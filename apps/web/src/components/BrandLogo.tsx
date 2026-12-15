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
  xs: { box: 'h-6 w-6', text: 'text-sm' },
  sm: { box: 'h-7 w-7', text: 'text-sm' },
  md: { box: 'h-8 w-8', text: 'text-base sm:text-lg' },
  lg: { box: 'h-10 w-10', text: 'text-xl' },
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
  const blueId = `st-blue-${uid}`;
  const emeraldId = `st-emerald-${uid}`;
  const glassId = `st-glass-${uid}`;
  const clipId = `st-clip-${uid}`;
  const dims = SIZE_MAP[size];

  return (
    <span className={`inline-flex shrink-0 items-center gap-2 ${className}`}>
      <span
        className={`inline-flex shrink-0 items-center justify-center ${dims.box} ${
          tile
            ? 'rounded-xl border border-[#E2DFD7] bg-white p-1 shadow-xs dark:border-zinc-700 dark:bg-zinc-900'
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
            <linearGradient id={blueId} x1="18" y1="18" x2="84" y2="84" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#3B82F6" />
              <stop offset="100%" stopColor="#1D4ED8" />
            </linearGradient>
            <linearGradient id={emeraldId} x1="46" y1="46" x2="112" y2="112" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#10B981" />
              <stop offset="100%" stopColor="#047857" />
            </linearGradient>
            <linearGradient id={glassId} x1="47" y1="47" x2="83" y2="83" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#38BDF8" />
              <stop offset="52%" stopColor="#A5F3FC" />
              <stop offset="100%" stopColor="#FFFFFF" />
            </linearGradient>
            <clipPath id={clipId}>
              <rect x="20" y="20" width="62" height="62" rx="16" />
            </clipPath>
          </defs>

          <g transform="rotate(-18 64 64)">
            {/* Layer 1: Shared Live Studio (Electric Blue) */}
            <rect x="20" y="20" width="62" height="62" rx="16" fill={`url(#${blueId})`} />
            {/* Layer 2: Freedom to Learn / Personal Flow (Emerald) */}
            <rect x="46" y="46" width="62" height="62" rx="16" fill={`url(#${emeraldId})`} />
            {/* Luminous Two-Layer Intersection Core */}
            <g clipPath={`url(#${clipId})`}>
              <rect x="46" y="46" width="62" height="62" rx="16" fill={`url(#${glassId})`} />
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
          StudyTogether
        </span>
      )}
    </span>
  );
}
