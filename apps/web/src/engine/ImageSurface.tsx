import { useState } from 'react';

interface ImageSurfaceProps {
  url: string;
  alt: string;
  darkMode?: boolean;
  zoom?: number;
  children?: React.ReactNode;
}

export default function ImageSurface({
  url,
  alt,
  darkMode = false,
  zoom = 1,
  children,
}: ImageSurfaceProps) {
  const [naturalAspect, setNaturalAspect] = useState<number | null>(null);
  const isZoomed = Math.abs(zoom - 1) > 0.01;

  return (
    <div
      className={`${
        isZoomed ? 'block' : 'flex items-center justify-center'
      } min-h-full min-w-full p-2 ${
        darkMode ? 'bg-[#0F0F12]' : 'bg-[#F8F7F4]'
      }`}
    >
      {/* Asset-bound stage: hugs the exact rendered image bounds & scrolls horizontally cleanly when zoomed */}
      <div
        className={`relative ${isZoomed ? 'mx-auto block' : 'inline-block'} leading-none shadow-xs`}
        style={{
          ...(isZoomed
            ? { width: `${Math.round(zoom * 100)}%` }
            : { maxWidth: '100%' }),
          aspectRatio: naturalAspect ? `${naturalAspect}` : undefined,
        }}
      >
        <img
          src={url}
          alt={alt}
          onLoad={(e) => {
            const img = e.currentTarget;
            if (img.naturalWidth > 0 && img.naturalHeight > 0) {
              setNaturalAspect(img.naturalWidth / img.naturalHeight);
              window.dispatchEvent(new Event('resize'));
            }
          }}
          className={
            isZoomed
              ? 'block h-full w-full rounded object-contain select-none'
              : 'block h-auto max-h-[74vh] w-auto max-w-full rounded select-none'
          }
          draggable={false}
        />
        {children && <div className="absolute inset-0">{children}</div>}
      </div>
    </div>
  );
}
