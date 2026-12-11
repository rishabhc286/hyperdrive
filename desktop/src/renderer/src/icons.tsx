import type { ReactNode } from 'react';

/** UI icons drawn in the app (no dependency). Decorative: the button's own text or label says what it does. */
export type IconName = 'home' | 'accounts' | 'files' | 'settings' | 'help' | 'sun' | 'moon';

const PATHS: Readonly<Record<IconName, ReactNode>> = {
  home: <path d="M3.5 9 10 3.5 16.5 9v7a.8.8 0 0 1-.8.8h-3.5v-4.6H7.8v4.6H4.3a.8.8 0 0 1-.8-.8Z" />,
  accounts: <path d="M6 15.5a3.5 3.5 0 0 1-.4-7 4.6 4.6 0 0 1 8.9.9 3.1 3.1 0 0 1-.4 6.1Z" />,
  files: <path d="M2.8 5.3a1 1 0 0 1 1-1h3.9l1.7 1.9h6.8a1 1 0 0 1 1 1v7.5a1 1 0 0 1-1 1H3.8a1 1 0 0 1-1-1Z" />,
  settings: (
    <>
      <path d="M3 6h6.2M13.8 6H17M3 14h3.2M10.8 14H17" />
      <circle cx="11.5" cy="6" r="2.2" />
      <circle cx="8.5" cy="14" r="2.2" />
    </>
  ),
  help: (
    <>
      <circle cx="10" cy="10" r="7.2" />
      <path d="M7.9 8a2.1 2.1 0 1 1 3 1.9c-.6.3-.9.7-.9 1.4" />
      <path d="M10 13.9v.1" />
    </>
  ),
  sun: (
    <>
      <circle cx="10" cy="10" r="3.2" />
      <path d="M10 2.5v1.6M10 15.9v1.6M2.5 10h1.6M15.9 10h1.6M4.7 4.7l1.1 1.1M14.2 14.2l1.1 1.1M15.3 4.7l-1.1 1.1M5.8 14.2l-1.1 1.1" />
    </>
  ),
  moon: <path d="M16.5 11.8A6.8 6.8 0 0 1 8.2 3.5a6.8 6.8 0 1 0 8.3 8.3Z" />
};

export function Icon({ name }: { name: IconName }) {
  return (
    <svg
      className="icon"
      viewBox="0 0 20 20"
      width="20"
      height="20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {PATHS[name]}
    </svg>
  );
}
