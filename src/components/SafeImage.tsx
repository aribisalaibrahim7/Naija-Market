import React, { useState } from 'react';
import { isSafeAssetUrl } from '../lib/schemas.ts';

interface SafeImageProps {
  src?: string;
  alt: string;
  className?: string;
  cropClass?: string;
  fallbackLabel?: string;
  priority?: boolean;
}

export const SafeImage: React.FC<SafeImageProps> = ({
  src,
  alt,
  className = 'w-full h-full object-cover',
  cropClass = 'object-center',
  fallbackLabel = 'Naija Market',
  priority = false,
}) => {
  const [failed, setFailed] = useState(false);
  const valid = Boolean(src && isSafeAssetUrl(src) && !failed);

  if (!valid) {
    return (
      <div
        role="img"
        aria-label={alt}
        className="w-full h-full bg-[#ECE8DF] flex flex-col items-center justify-center p-4 text-center select-none"
      >
        <svg
          width="32"
          height="32"
          viewBox="0 0 32 32"
          fill="none"
          aria-hidden="true"
          className="text-[#8A8377] mb-2"
        >
          <rect x="4" y="6" width="24" height="20" stroke="currentColor" strokeWidth="1.25" />
          <path d="M4 21L11 14L17 20L21 16L28 22" stroke="currentColor" strokeWidth="1.25" />
          <circle cx="21" cy="11.5" r="2" stroke="currentColor" strokeWidth="1.25" />
        </svg>
        <span className="font-serif text-xs text-[#57534E] tracking-wide">{fallbackLabel}</span>
      </div>
    );
  }

  return (
    <img
      src={src}
      alt={alt}
      loading={priority ? 'eager' : 'lazy'}
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className={`${className} ${cropClass}`}
    />
  );
};
