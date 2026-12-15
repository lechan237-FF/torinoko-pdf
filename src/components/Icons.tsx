// Original line icons drawn for this project (24x24 grid, stroke based).
import type { ReactElement } from 'react';

const P: Record<string, ReactElement> = {
  open: <path d="M3 7h6l2 2h10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />,
  save: (
    <>
      <path d="M5 4h11l3 3v12a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1z" />
      <path d="M8 4v5h7V4M8 20v-6h8v6" />
    </>
  ),
  print: (
    <>
      <path d="M7 9V4h10v5M7 17H5a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1h14a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-2" />
      <path d="M7 14h10v6H7z" />
    </>
  ),
  undo: <path d="M9 7 4 12l5 5M4 12h11a5 5 0 0 1 0 10h-3" />,
  redo: <path d="m15 7 5 5-5 5M20 12H9a5 5 0 0 0 0 10h3" />,
  select: <path d="M5 3l14 8-6 1.5L10 19z" />,
  hand: <path d="M8 13V6a1.5 1.5 0 0 1 3 0v5V4.5a1.5 1.5 0 0 1 3 0V11V6a1.5 1.5 0 0 1 3 0v8c0 4-2.5 7-6 7-2.5 0-4-1.2-5.5-3.5L4 14a1.5 1.5 0 0 1 2.4-1.8L8 14" />,
  textSelect: (
    <>
      <path d="M4 5h4M6 5v14M4 19h4" />
      <path d="M11 8h9M11 12h9M11 16h6" />
    </>
  ),
  editText: (
    <>
      <path d="M4 18h6M7 18V6M3 6h8" />
      <path d="m14 17 6.5-6.5-2-2L12 15l-.5 2.5z" />
    </>
  ),
  addText: (
    <>
      <path d="M5 6V4h14v2M12 4v16M9 20h6" />
    </>
  ),
  image: (
    <>
      <rect x="3" y="5" width="18" height="14" rx="2" />
      <circle cx="9" cy="10" r="1.6" />
      <path d="m4 18 5-5 4 4 3-3 5 5" />
    </>
  ),
  highlight: (
    <>
      <path d="m9 15 7.5-7.5 3 3L12 18H9z" />
      <path d="M3 21h9" strokeWidth="3" opacity=".55" />
    </>
  ),
  underline: <path d="M7 4v6a5 5 0 0 0 10 0V4M5 20h14" />,
  strike: <path d="M16 6.5C15 5 13.5 4.5 12 4.5c-2.5 0-4 1.3-4 3 0 1.5 1 2.4 3 3M4 12h16M8 17c1 1.5 2.5 2.5 4.2 2.5 2.6 0 4.3-1.4 4.3-3.3 0-.9-.3-1.6-.9-2.2" />,
  note: (
    <>
      <path d="M4 5h16v11H11l-4 4v-4H4z" />
      <path d="M8 9h8M8 12h5" />
    </>
  ),
  rect: <rect x="4" y="6" width="16" height="12" rx="1" />,
  ellipse: <ellipse cx="12" cy="12" rx="8.5" ry="6.5" />,
  line: <path d="M5 19 19 5" />,
  arrow: <path d="M5 19 19 5M10 5h9v9" />,
  pen: <path d="M3 17c3-4 5-9 8-9 2 0 1 5 3 5s3-6 5-6 1.5 7 2 10" />,
  signature: (
    <>
      <path d="M3 16c2-1 3-6 5-6s0 6 2 6 2-3 3.5-3 1 2 2.5 2 2-1 4-1" />
      <path d="M3 20h18" />
    </>
  ),
  zoomIn: (
    <>
      <circle cx="11" cy="11" r="6.5" />
      <path d="m16 16 4.5 4.5M8 11h6M11 8v6" />
    </>
  ),
  zoomOut: (
    <>
      <circle cx="11" cy="11" r="6.5" />
      <path d="m16 16 4.5 4.5M8 11h6" />
    </>
  ),
  fitWidth: (
    <>
      <rect x="4" y="4" width="16" height="16" rx="1.5" />
      <path d="M7 12h10M9 10l-2 2 2 2M15 10l2 2-2 2" />
    </>
  ),
  fitPage: (
    <>
      <rect x="6" y="3" width="12" height="18" rx="1.5" />
      <path d="M12 7v10M10 9l2-2 2 2M10 15l2 2 2-2" />
    </>
  ),
  spread: (
    <>
      <rect x="3" y="5" width="8" height="14" rx="1" />
      <rect x="13" y="5" width="8" height="14" rx="1" />
    </>
  ),
  single: <rect x="7" y="4" width="10" height="16" rx="1" />,
  fullscreen: <path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5" />,
  sidebar: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="1.5" />
      <path d="M9 4v16" />
    </>
  ),
  panel: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="1.5" />
      <path d="M15 4v16" />
    </>
  ),
  search: (
    <>
      <circle cx="11" cy="11" r="6.5" />
      <path d="m16 16 4.5 4.5" />
    </>
  ),
  moon: <path d="M19 14.5A7.5 7.5 0 0 1 9.5 5a7.5 7.5 0 1 0 9.5 9.5z" />,
  sun: (
    <>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
    </>
  ),
  rotate: <path d="M20 12a8 8 0 1 1-2.3-5.6M20 4v5h-5" />,
  trash: <path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13" />,
  plus: <path d="M12 5v14M5 12h14" />,
  prev: <path d="m15 6-6 6 6 6" />,
  next: <path d="m9 6 6 6-6 6" />,
  first: <path d="m17 6-6 6 6 6M7 6v12" />,
  last: <path d="m7 6 6 6-6 6M17 6v12" />,
  lock: (
    <>
      <rect x="5" y="10" width="14" height="10" rx="1.5" />
      <path d="M8 10V7a4 4 0 0 1 8 0v3" />
    </>
  ),
  ocr: (
    <>
      <path d="M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3" />
      <path d="M8 9h8M8 12h8M8 15h5" />
    </>
  ),
  close: <path d="M6 6l12 12M18 6 6 18" />,
};

export function Icon({ name, size = 18 }: { name: keyof typeof P | string; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {P[name] ?? null}
    </svg>
  );
}
