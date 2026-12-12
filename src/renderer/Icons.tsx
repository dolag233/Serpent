import { type ReactNode } from "react";

export type IconName =
  | "activity"
  | "archive"
  | "box"
  | "camera"
  | "chevron"
  | "chevron-left"
  | "chevron-right"
  | "scissors"
  | "repeat-one"
  | "list-play"
  | "clipboard"
  | "check"
  | "clock"
  | "close"
  | "code"
  | "collection"
  | "collapse-left"
  | "collapse-right"
  | "panel-left"
  | "panel-left-close"
  | "panel-right"
  | "panel-right-close"
  | "download"
  | "edit"
  | "eye"
  | "eye-off"
  | "external-link"
  | "file"
  | "broken-file"
  | "fit-window"
  | "folder"
  | "folder-tree"
  | "folders"
  | "fullscreen"
  | "fullscreen-exit"
  | "github"
  | "globe"
  | "grid"
  | "heart"
  | "info"
  | "alert-circle"
  | "link"
  | "link-off"
  | "loader"
  | "material"
  | "menu"
  | "more-horizontal"
  | "more-vertical"
  | "minus"
  | "mouse-left"
  | "palette"
  | "pin"
  | "play"
  | "plus"
  | "refresh"
  | "undo"
  | "rotate-cw"
  | "rotate-ccw"
  | "save"
  | "scan-qr-code"
  | "flip-horizontal"
  | "flip-vertical"
  | "flip-horizontal-2"
  | "flip-vertical-2"
  | "search"
  | "settings"
  | "shapes"
  | "sliders"
  | "chevrons-up-down"
  | "smart"
  | "sort-asc"
  | "sort-desc"
  | "star"
  | "stop"
  | "tag"
  | "copy"
  | "trash"
  | "upload"
  | "verified-badge"
  | "warning"
  | "wrench"
  | "vault"
  | "equal-approximately"
  | "type"
  | "text-size"
  | "wrap-text"
  | "align-left"
  | "align-center"
  | "align-right";

const iconPaths: Record<IconName, ReactNode> = {
  "mouse-left": <>
    <rect x="5" y="2" width="14" height="20" rx="7" />
    <path d="M12 2v9H5" />
    <path d="M12 2a7 7 0 0 0-7 7v2h7Z" fill="currentColor" stroke="none" />
  </>,
  scissors: <><circle cx="6" cy="6" r="3" /><circle cx="6" cy="18" r="3" /><path d="m8.2 8.2 12.6 12.6M8.2 15.8 20.8 3.2M14 12l-2-2" /></>,
  'repeat-one': <><path d="m17 2 4 4-4 4M3 11V8a2 2 0 0 1 2-2h16M7 22l-4-4 4-4M21 13v3a2 2 0 0 1-2 2H3M11 10h1v4" /></>,
  'list-play': <><path d="M4 5h16M4 11h8M4 17h8m4-7 6 4-6 4z" /></>,
  activity: <path d="M22 12h-4l-3 9L9 3l-3 9H2" />,
  archive: (
    <>
      <path d="M4 7h16v12H4z" />
      <path d="M3 4h18v3H3zM9 11h6" />
    </>
  ),
  box: (
    <>
      <path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z" />
      <path d="m3.3 7 8.7 5 8.7-5" />
      <path d="M12 22V12" />
    </>
  ),
  check: <path d="M20 6 9 17l-5-5" />,
  clipboard: (
    <>
      <rect x="8" y="2" width="8" height="4" rx="1" />
      <path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2" />
    </>
  ),
  download: (
    <>
      <path d="M12 4v11m0 0 4.5-4.5M12 15l-4.5-4.5" />
      <path d="M4 16v4h16v-4" />
    </>
  ),
  globe: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M3 12h18" />
      <path d="M12 3c2.4 2.5 3.7 5.6 3.7 9s-1.3 6.5-3.7 9c-2.4-2.5-3.7-5.6-3.7-9S9.6 5.5 12 3Z" />
    </>
  ),
  github: (
    <path
      d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.531 1.032 1.531 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0 1 12 6.844a9.59 9.59 0 0 1 2.504.337c1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.203 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.02 10.02 0 0 0 22 12.017C22 6.484 17.522 2 12 2Z"
      fill="currentColor"
      stroke="none"
    />
  ),
  // Lucide `chevrons-up-down` (https://lucide.dev/icons/chevrons-up-down) —
  // stacked up/down chevrons ("this opens a selector"). Official geometry so
  // the stroke weight matches the rest of the icon set.
  "chevrons-up-down": (
    <>
      <path d="m7 15 5 5 5-5" />
      <path d="m7 9 5-5 5 5" />
    </>
  ),
  sliders: (
    <>
      <path d="M3 6h9.6M18.4 6H21M3 12h2.6M11.4 12H21M3 18h11.6M19.4 18H21" />
      <circle cx="16" cy="6" r="2.2" />
      <circle cx="8" cy="12" r="2.2" />
      <circle cx="17" cy="18" r="2.2" />
    </>
  ),
  // REQ-PREF-001: general settings entry point in the browse area — classic
  // outlined gear, distinct from the filter/sort "sliders" glyph.
  settings: (
    <>
      <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2Z" />
      <circle cx="12" cy="12" r="3" />
    </>
  ),
  chevron: <path d="m9 18 6-6-6-6" />,
  "chevron-left": <path d="m15 18-6-6 6-6" />,
  "chevron-right": <path d="m9 18 6-6-6-6" />,
  clock: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </>
  ),
  close: <path d="m7 7 10 10M17 7 7 17" />,
  // Lucide `code` (https://lucide.dev/icons/code): text viewer source mode.
  code: (
    <>
      <path d="m16 18 6-6-6-6" />
      <path d="m8 6-6 6 6 6" />
    </>
  ),
  collection: (
    <>
      <rect x="4" y="5" width="16" height="14" rx="1.5" />
      <path d="m8 14 3-3 5 5 2-2 2 2" />
    </>
  ),
  "collapse-left": (
    <>
      <path d="M5 4h14v16H5zM10 4v16" />
      <path d="m15 9-3 3 3 3" />
    </>
  ),
  "collapse-right": (
    <>
      <path d="M5 4h14v16H5zM14 4v16" />
      <path d="m9 9 3 3-3 3" />
    </>
  ),
  // Lucide-style panel pair: filled rail = open; chevron = close action.
  "panel-left": (
    <>
      <rect x="4" y="4" width="16" height="16" rx="2" />
      <path d="M9 4v16" />
      <path d="M4 4h5v16H4z" fill="currentColor" opacity="0.35" stroke="none" />
    </>
  ),
  "panel-left-close": (
    <>
      <rect x="4" y="4" width="16" height="16" rx="2" />
      <path d="M9 4v16" />
      <path d="M4 4h5v16H4z" fill="currentColor" opacity="0.35" stroke="none" />
      <path d="m16 9-3 3 3 3" />
    </>
  ),
  "panel-right": (
    <>
      <rect x="4" y="4" width="16" height="16" rx="2" />
      <path d="M15 4v16" />
      <path d="M15 4h5v16h-5z" fill="currentColor" opacity="0.35" stroke="none" />
    </>
  ),
  "panel-right-close": (
    <>
      <rect x="4" y="4" width="16" height="16" rx="2" />
      <path d="M15 4v16" />
      <path d="M15 4h5v16h-5z" fill="currentColor" opacity="0.35" stroke="none" />
      <path d="m8 9 3 3-3 3" />
    </>
  ),
  edit: (
    <path d="M17 3a2.83 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5L17 3z" />
  ),
  eye: (
    <>
      <path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z" />
      <circle cx="12" cy="12" r="3" />
    </>
  ),
  "eye-off": (
    <>
      <path d="M9.88 9.88a3 3 0 1 0 4.24 4.24" />
      <path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68" />
      <path d="M6.61 6.61A13.526 13.526 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61" />
      <line x1="2" y1="2" x2="22" y2="22" />
    </>
  ),
  file: (
    <>
      <path d="M6 3h8l4 4v14H6z" />
      <path d="M14 3v5h5" />
    </>
  ),
  // Serpent-2ajm: corrupt/unreadable asset — a file with a crack through it,
  // visually distinct from the plain default file icon (pending/no thumbnail).
  "broken-file": (
    <>
      <path d="M6 3h8l4 4v14H6z" />
      <path d="M14 3v5h5" />
      <path d="M9 9l6 6M15 9l-6 6" />
    </>
  ),
  // Distinct from fullscreen-exit (inward corner brackets): framed box +
  // crosshair reads as “fit / center in window”.
  "fit-window": (
    <>
      <rect x="3.5" y="3.5" width="17" height="17" rx="2" />
      <path d="M12 7.5v9M7.5 12h9" />
    </>
  ),
  folder: <path d="M3 6.5h7l2 2h9v10H3z" />,
  // Expand-into-descendants (REQ-FOLDER-009): two stacked folders — reads as
  // "this folder and the ones inside", not a plain chevron.
  folders: (
    <>
      <path d="M4 9h6.2l1.4 1.4H15v7.1H4z" />
      <path d="M8 5.5h6.2l1.4 1.4H20v7.6h-4.2" />
    </>
  ),
  "folder-tree": (
    <>
      <path d="M3 5.5h6.2l1.6 1.6H15v5.4H3z" />
      <path d="M8 12.5v2.2" />
      <path d="M8 14.7h3.4l1.4 1.3H21v5.5H8z" />
    </>
  ),
  // Corners pointing outward — enter fullscreen.
  fullscreen: (
    <>
      <path d="M4 9V4h5" />
      <path d="M20 9V4h-5" />
      <path d="M4 15v5h5" />
      <path d="M20 15v5h-5" />
    </>
  ),
  // Corners pointing inward — exit fullscreen.
  "fullscreen-exit": (
    <>
      <path d="M9 4v5H4" />
      <path d="M15 4v5h5" />
      <path d="M9 20v-5H4" />
      <path d="M15 20v-5h5" />
    </>
  ),
  grid: (
    <>
      <rect x="4" y="4" width="6" height="6" />
      <rect x="14" y="4" width="6" height="6" />
      <rect x="4" y="14" width="6" height="6" />
      <rect x="14" y="14" width="6" height="6" />
    </>
  ),
  heart: (
    <path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1.1-1.1a5.5 5.5 0 0 0-7.8 7.8l1.1 1.1L12 21l7.8-7.8 1.1-1.1a5.5 5.5 0 0 0 0-7.8Z" />
  ),
  info: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v6M12 7h.01" />
    </>
  ),
  "alert-circle": (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 8v5m0 3h.01" />
    </>
  ),
  "external-link": (
    <>
      <path d="M15 3h6v6" />
      <path d="M10 14 21 3" />
      <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
    </>
  ),
  link: (
    <>
      <path d="M10 13a5 5 0 0 0 7.5.5l2-2a5 5 0 0 0-7-7l-1.2 1.2" />
      <path d="M14 11a5 5 0 0 0-7.5-.5l-2 2a5 5 0 0 0 7 7l1.2-1.2" />
    </>
  ),
  loader: (
    <>
      <path d="M12 2v4" />
      <path d="M12 18v4" />
      <path d="M4.93 4.93l2.83 2.83" />
      <path d="M16.24 16.24l2.83 2.83" />
      <path d="M2 12h4" />
      <path d="M18 12h4" />
      <path d="M4.93 19.07l2.83-2.83" />
      <path d="M16.24 7.76l2.83-2.83" />
    </>
  ),
  "link-off": (
    <>
      <path d="M10 13a5 5 0 0 0 7.5.5l2-2a5 5 0 0 0-7-7l-1.2 1.2" />
      <path d="M14 11a5 5 0 0 0-7.5-.5l-2 2a5 5 0 0 0 7 7l1.2-1.2" />
      <line x1="4" y1="4" x2="20" y2="20" />
    </>
  ),
  material: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 3.5a8.5 8.5 0 0 0 0 17" />
      <path d="M3.5 12h17" />
      <path d="M5.5 7.5c2.2 1 4.3 1.4 6.5 1.4s4.3-.4 6.5-1.4" />
    </>
  ),
  menu: <path d="M4 7h16M4 12h16M4 17h16" />,
  minus: <path d="M5 12h14" />,
  play: <path d="M8 5.5v13l11-6.5z" />,
  plus: <path d="M12 5v14M5 12h14" />,
  refresh: (
    <>
      <path d="M20 7v5h-5" />
      <path d="M18.4 16a8 8 0 1 1 1.3-8.5L20 12" />
    </>
  ),
  undo: (
    <>
      <path d="M9 7 4 12l5 5" />
      <path d="M4 12h9a7 7 0 0 1 7 7" />
    </>
  ),
  "rotate-cw": (
    <>
      <path d="M20 7v5h-5" />
      <path d="M18.4 16a8 8 0 1 1 1.3-8.5L20 12" />
    </>
  ),
  "rotate-ccw": (
    <>
      <path d="M4 7v5h5" />
      <path d="M5.6 16a8 8 0 1 0-1.3-8.5L4 12" />
    </>
  ),
  "flip-horizontal": (
    <>
      <path d="M12 3v18" strokeDasharray="2 2" />
      <path d="m10 6-6 6 6 6V6ZM14 6l6 6-6 6V6Z" />
    </>
  ),
  "flip-vertical": (
    <>
      <path d="M3 12h18" strokeDasharray="2 2" />
      <path d="m6 10 6-6 6 6H6ZM6 14l6 6 6-6H6Z" />
    </>
  ),
  // Lucide `flip-horizontal-2` (https://lucide.dev/icons/flip-horizontal-2).
  "flip-horizontal-2": (
    <>
      <path d="m3 7 5 5-5 5V7" />
      <path d="m21 7-5 5 5 5V7" />
      <path d="M12 20v2" />
      <path d="M12 14v2" />
      <path d="M12 8v2" />
      <path d="M12 2v2" />
    </>
  ),
  // Lucide `flip-vertical-2` (https://lucide.dev/icons/flip-vertical-2).
  "flip-vertical-2": (
    <>
      <path d="m17 3-5 5-5-5h10" />
      <path d="m17 21-5-5-5 5h10" />
      <path d="M4 12H2" />
      <path d="M10 12H8" />
      <path d="M16 12h-2" />
      <path d="M22 12h-2" />
    </>
  ),
  // Lucide `save` (https://lucide.dev/icons/save).
  save: (
    <>
      <path d="M15.2 3a2 2 0 0 1 1.4.6l3.8 3.8a2 2 0 0 1 .6 1.4V19a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z" />
      <path d="M17 21v-7a1 1 0 0 0-1-1H8a1 1 0 0 0-1 1v7" />
      <path d="M7 3v4a1 1 0 0 0 1 1h7" />
    </>
  ),
  search: (
    <>
      <circle cx="10.5" cy="10.5" r="6.5" />
      <path d="m16 16 4 4" />
    </>
  ),
  /* REQ-CANVAS-006: AI entry points use a four-point sparkles glyph drawn in
     the same stroke style as the rest of the set — the old path was a
     five-point star that read as "favorites" and duplicated `star`. */
  "sort-asc": (
    <>
      <path d="M8 20V8" />
      <path d="m4.5 11.5 3.5-3.5 3.5 3.5" />
      <path d="M13 7h7M13 12h5M13 17h3" />
    </>
  ),
  "sort-desc": (
    <>
      <path d="M8 4v12" />
      <path d="m4.5 12.5 3.5 3.5 3.5-3.5" />
      <path d="M13 7h3M13 12h5M13 17h7" />
    </>
  ),
  smart: (
    <>
      <path d="M10 4l1.8 4.2L16 10l-4.2 1.8L10 16l-1.8-4.2L4 10l4.2-1.8Z" />
      <path d="M18 15l.9 2.1 2.1.9-2.1.9-.9 2.1-.9-2.1-2.1-.9 2.1-.9Z" />
    </>
  ),
  star: (
    <path d="m12 2 3.1 6.3 6.9 1-5 4.9 1.2 6.9-6.2-3.3-6.2 3.3 1.2-6.9-5-4.9 6.9-1z" />
  ),
  stop: (
    <rect
      fill="currentColor"
      height="10"
      rx="1.2"
      stroke="none"
      width="10"
      x="7"
      y="7"
    />
  ),
  tag: <path d="M4 5h7l9 9-6 6-9-9zM8 8h.01" />,
  trash: (
    <>
      <path d="M3 6h18" />
      <path d="M8 6V4h8v2" />
      <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" />
      <path d="M10 11v6M14 11v6" />
    </>
  ),
  copy: (
    <>
      <rect x="9" y="9" width="11" height="11" rx="2" />
      <path d="M5 15V5a2 2 0 0 1 2-2h10" />
    </>
  ),
  upload: (
    <>
      <path d="M12 16V4m0 0L7 9m5-5 5 5" />
      <path d="M4 14v6h16v-6" />
    </>
  ),
  warning: (
    <>
      <path d="M12 3 2.8 20h18.4z" />
      <path d="M12 9v5m0 3h.01" />
    </>
  ),
  // Lucide `palette` (https://lucide.dev/icons/palette): the colour-dimension
  // filter previously borrowed `activity` (an ECG line), which says nothing
  // about colour.
  palette: (
    <>
      <circle cx="13.5" cy="6.5" fill="currentColor" r=".5" />
      <circle cx="17.5" cy="10.5" fill="currentColor" r=".5" />
      <circle cx="8.5" cy="7.5" fill="currentColor" r=".5" />
      <circle cx="6.5" cy="12.5" fill="currentColor" r=".5" />
      <path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.926 0 1.648-.746 1.648-1.688 0-.437-.18-.835-.437-1.125-.29-.289-.438-.652-.438-1.125a1.64 1.64 0 0 1 1.668-1.668h1.996c3.051 0 5.555-2.503 5.555-5.554C21.965 6.012 17.461 2 12 2z" />
    </>
  ),
  // Lucide `shapes` (https://lucide.dev/icons/shapes): triangle + square +
  // circle, for the shape filter that previously borrowed the 4-square `grid`.
  shapes: (
    <>
      <path d="M8.3 10a.7.7 0 0 1-.626-1.079L11.4 3a.7.7 0 0 1 1.198-.043L16.3 8.9a.7.7 0 0 1-.572 1.1Z" />
      <rect height="7" rx="1" width="7" x="3" y="14" />
      <circle cx="17.5" cy="17.5" r="3.5" />
    </>
  ),
  // Lucide `vault` (https://lucide.dev/icons/vault).
  vault: (
    <>
      <rect height="18" rx="2" width="18" x="3" y="3" />
      <circle cx="7.5" cy="7.5" r=".5" fill="currentColor" />
      <circle cx="12" cy="12" r="3.5" />
      <path d="M12 5.5V8m0 8v2.5M5.5 12H8m8 0h2.5" />
    </>
  ),
  // Lucide `equal-approximately` (https://lucide.dev/icons/equal-approximately).
  "equal-approximately": (
    <>
      <path d="M5 15a6.5 6.5 0 0 1 7 0 6.5 6.5 0 0 0 7 0" />
      <path d="M5 9a6.5 6.5 0 0 1 7 0 6.5 6.5 0 0 0 7 0" />
    </>
  ),
  // Lucide `camera` (https://lucide.dev/icons/camera).
  camera: (
    <>
      <path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z" />
      <circle cx="12" cy="13" r="3" />
    </>
  ),
  // Lucide `scan-qr-code` (https://lucide.dev/icons/scan-qr-code).
  "scan-qr-code": (
    <>
      <path d="M17 12v4a1 1 0 0 1-1 1h-4" />
      <path d="M17 3h2a2 2 0 0 1 2 2v2" />
      <path d="M17 8V7" />
      <path d="M21 17v2a2 2 0 0 1-2 2h-2" />
      <path d="M3 7V5a2 2 0 0 1 2-2h2" />
      <path d="M7 17h.01" />
      <path d="M7 21H5a2 2 0 0 1-2-2v-2" />
      <rect x="7" y="7" width="5" height="5" rx="1" />
    </>
  ),
  // Lucide `type` (https://lucide.dev/icons/type): the font viewer's preview
  // text control (Serpent-485aeb — labels there are icons, not words).
  type: (
    <>
      <path d="M4 7V4h16v3" />
      <path d="M9 20h6" />
      <path d="M12 4v16" />
    </>
  ),
  // Lucide `case-sensitive` (https://lucide.dev/icons/case-sensitive): the
  // preview size (font size) control.
  "text-size": (
    <>
      <path d="m3 15 4-8 4 8" />
      <path d="M4.5 12h5" />
      <circle cx="16" cy="12.5" r="3.5" />
      <path d="M19.5 9.5v6" />
    </>
  ),
  // Lucide `wrap-text` (https://lucide.dev/icons/wrap-text).
  "wrap-text": (
    <>
      <path d="M3 6h18" />
      <path d="M3 12h15a3 3 0 1 1 0 6h-4" />
      <path d="m16 16-2 2 2 2" />
      <path d="M3 18h7" />
    </>
  ),
  "align-left": (
    <>
      <path d="M21 6H3" />
      <path d="M15 12H3" />
      <path d="M17 18H3" />
    </>
  ),
  "align-center": (
    <>
      <path d="M21 6H3" />
      <path d="M17 12H7" />
      <path d="M19 18H5" />
    </>
  ),
  "align-right": (
    <>
      <path d="M21 6H3" />
      <path d="M21 12H9" />
      <path d="M21 18H7" />
    </>
  ),
  "verified-badge": (
    <>
      <path
        d="M12 2.2c.9 0 1.6.9 2.4 1.2.8.3 1.9 0 2.6.6.7.6.7 1.7 1.2 2.4.5.7 1.6.9 1.9 1.7.3.8-.3 1.8-.3 2.7 0 .9.6 1.9.3 2.7-.3.8-1.4 1-1.9 1.7-.5.7-.5 1.8-1.2 2.4-.7.6-1.8.3-2.6.6-.8.3-1.5 1.2-2.4 1.2-.9 0-1.6-.9-2.4-1.2-.8-.3-1.9 0-2.6-.6-.7-.6-.7-1.7-1.2-2.4-.5-.7-1.6-.9-1.9-1.7-.3-.8.3-1.8.3-2.7 0-.9-.6-1.9-.3-2.7.3-.8 1.4-1 1.9-1.7.5-.7.5-1.8 1.2-2.4.7-.6 1.8-.3 2.6-.6C10.4 3.1 11.1 2.2 12 2.2Z"
        fill="currentColor"
        stroke="none"
      />
      <path d="m8.8 12.2 2.1 2.1 4.4-4.5" stroke="var(--pane)" strokeWidth="2.1" />
    </>
  ),
  "more-vertical": (
    <>
      <circle cx="12" cy="5.5" r="1.25" fill="currentColor" stroke="none" />
      <circle cx="12" cy="12" r="1.25" fill="currentColor" stroke="none" />
      <circle cx="12" cy="18.5" r="1.25" fill="currentColor" stroke="none" />
    </>
  ),
  "more-horizontal": (
    <>
      <circle cx="5" cy="12" r="1.4" fill="currentColor" stroke="none" />
      <circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none" />
      <circle cx="19" cy="12" r="1.4" fill="currentColor" stroke="none" />
    </>
  ),
  pin: (
    <>
      <path d="M9 3h6l-1 6 3 3v2H7v-2l3-3-1-6Z" />
      <path d="M12 14v7" />
    </>
  ),
  wrench: (
    <path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z" />
  ),
};

export function Icon({ name, size = 16, color }: { name: IconName; size?: number; color?: string }) {
  return (
    <svg
      aria-hidden="true"
      className="icon"
      style={color ? { color } : undefined}
      viewBox="0 0 24 24"
      width={size}
      height={size}
    >
      {iconPaths[name]}
    </svg>
  );
}
