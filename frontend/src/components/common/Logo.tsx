import { brand } from '@zuvo/config';
import { useId } from 'react';
import { cn } from '@/lib/utils';

/**
 * Brand mark: indigo → teal tile with two chat bubbles (public/icons/source.svg, the source of every
 * app icon). Name comes from brand.ts.
 */
export function Logo({ className, withName = false }: { className?: string; withName?: boolean }) {
  const id = useId();
  const gradient = `${id}-g`;
  const cut = `${id}-cut`;
  const front = (
    <>
      <rect x="13" y="25" width="28" height="20" rx="8" />
      <path d="M17 42 15 51 25 44Z" />
    </>
  );
  return (
    <span className={cn('inline-flex items-center gap-2.5', className)}>
      <svg viewBox="0 0 64 64" className="size-9 shrink-0" role="img" aria-label={brand.name}>
        <defs>
          <linearGradient id={gradient} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="var(--color-brand)" />
            <stop offset="1" stopColor="var(--color-accent)" />
          </linearGradient>
          <mask id={cut} maskUnits="userSpaceOnUse" x="0" y="0" width="64" height="64">
            <rect width="64" height="64" fill="#fff" />
            <g fill="#000" stroke="#000" strokeWidth="6" strokeLinejoin="round">
              {front}
            </g>
          </mask>
        </defs>
        <rect width="64" height="64" rx="18" fill={`url(#${gradient})`} />
        <g fill="#fff">
          <g mask={`url(#${cut})`} opacity=".6">
            <rect x="24" y="13" width="27" height="19" rx="8" />
            <path d="M45 29 49 38 39 31Z" />
          </g>
          {front}
        </g>
      </svg>
      {withName ? <span className="text-xl font-bold tracking-tight">{brand.name}</span> : null}
    </span>
  );
}
