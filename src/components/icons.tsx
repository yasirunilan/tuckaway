// Outline icons, drawn in the colour of the text beside them. They ship with
// the app; none are loaded from another site. All are decorative: the words
// next to an icon carry the meaning.

type IconProps = { size?: 16 | 20 | 22 | 24; className?: string };

function Icon({ size = 16, className, children }: IconProps & { children: React.ReactNode }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      className={`shrink-0 ${className ?? ""}`}
    >
      {children}
    </svg>
  );
}

export function PadlockIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <rect x="4" y="9" width="12" height="8" rx="1.5" />
      <path d="M7 9V6.5a3 3 0 0 1 6 0V9" />
    </Icon>
  );
}

export function ErrorIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="10" cy="10" r="7.25" />
      <path d="M10 6.5v4" />
      <path d="M10 13.5v.01" />
    </Icon>
  );
}

export function LinkIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M8.5 11.5a3 3 0 0 0 4.25 0l3-3a3 3 0 0 0-4.25-4.25l-1 1" />
      <path d="M11.5 8.5a3 3 0 0 0-4.25 0l-3 3a3 3 0 0 0 4.25 4.25l1-1" />
    </Icon>
  );
}

/** A site with no letter for its tile (USE-323): a circle, one meridian and the equator. */
export function GlobeIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="10" cy="10" r="7.25" />
      <path d="M10 2.75a3.25 7.25 0 0 1 0 14.5a3.25 7.25 0 0 1 0-14.5" />
      <path d="M2.75 10h14.5" />
    </Icon>
  );
}

export function ImageIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <rect x="3" y="4" width="14" height="12" rx="1.5" />
      <circle cx="7.5" cy="8.5" r="1.25" />
      <path d="m3.5 14 4-3.5 3 2.5 2.5-2 3.5 3" />
    </Icon>
  );
}

export function NoteIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M5.5 3h6L15 6.5v9A1.5 1.5 0 0 1 13.5 17h-8A1.5 1.5 0 0 1 4 15.5V4.5A1.5 1.5 0 0 1 5.5 3Z" />
      <path d="M7 9.5h6M7 12.5h4" />
    </Icon>
  );
}

export function SpinnerIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M10 2.750a7.25 7.25 0 1 1-7.25 7.25" />
    </Icon>
  );
}

export function ClockIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="10" cy="10" r="7.25" />
      <path d="M10 6v4l2.5 1.5" />
    </Icon>
  );
}

export function EyeOffIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M2.5 10S5 5 10 5s7.5 5 7.5 5-2.5 5-7.5 5-7.5-5-7.5-5Z" />
      <circle cx="10" cy="10" r="2" />
      <path d="m4 16 12-12" />
    </Icon>
  );
}

export function PlusIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M10 4v12M4 10h12" />
    </Icon>
  );
}

export function CloseIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="m5 5 10 10M15 5 5 15" />
    </Icon>
  );
}

export function CheckIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="m5 10.5 3.5 3.5L15 6.5" />
    </Icon>
  );
}

export function CheckCircleIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="10" cy="10" r="7.25" />
      <path d="m7 10.25 2 2 4-4.5" />
    </Icon>
  );
}

/** A bin with a lid. Only on "Delete item" (USE-45). */
export function TrashIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M3.75 5.5h12.5" />
      <path d="M8 5.5V4a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v1.5" />
      <path d="m5.25 5.5.75 10.25a1.5 1.5 0 0 0 1.5 1.25h5a1.5 1.5 0 0 0 1.5-1.25l.75-10.25" />
      <path d="M8.5 8.75v5" />
      <path d="M11.5 8.75v5" />
    </Icon>
  );
}

/** Android's share symbol: three dots joined by two lines. */
export function ShareIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="14.5" cy="5" r="2" />
      <circle cx="5.5" cy="10" r="2" />
      <circle cx="14.5" cy="15" r="2" />
      <path d="m7.25 9 5.5-3M7.25 11l5.5 3" />
    </Icon>
  );
}

export function PhoneIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <rect x="5.5" y="2.75" width="9" height="14.5" rx="1.75" />
      <path d="M9 14.5h2" />
    </Icon>
  );
}

/** Points down; a disclosure turns it to point up while open. */
export function ChevronDownIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="m5.5 8 4.5 4.5L14.5 8" />
    </Icon>
  );
}

/** A box with an arrow out of it: opens another app on the device. */
export function OpenInAppIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <rect x="3" y="7" width="10" height="10" rx="1.5" />
      <path d="M10 3.5h6.5V10" />
      <path d="m16.5 3.5-7 7" />
    </Icon>
  );
}

export function ArrowLeftIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M16 10H4" />
      <path d="m9 5-5 5 5 5" />
    </Icon>
  );
}

export function ExternalLinkIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M11.5 4H16v4.5" />
      <path d="M16 4 9 11" />
      <path d="M14 11.5v3A1.5 1.5 0 0 1 12.500 16h-7A1.5 1.5 0 0 1 4 14.5v-7A1.5 1.5 0 0 1 5.5 6h3" />
    </Icon>
  );
}

export function SearchIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="9" cy="9" r="5.25" />
      <path d="m13 13 3.5 3.5" />
    </Icon>
  );
}

export function InfoIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="10" cy="10" r="7.25" />
      <path d="M10 9.5v4" />
      <path d="M10 6.5v.01" />
    </Icon>
  );
}

export function WarningIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M8.7 3.75a1.5 1.5 0 0 1 2.6 0l6 10.5A1.5 1.5 0 0 1 16 16.5H4a1.5 1.5 0 0 1-1.3-2.25Z" />
      <path d="M10 8v3.5" />
      <path d="M10 14v.01" />
    </Icon>
  );
}

/** A circle with a slash: something that no longer works, such as a revoked token. */
export function BlockedIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="10" cy="10" r="7.25" />
      <path d="m4.9 15.1 10.2-10.2" />
    </Icon>
  );
}

/** Two pictures, one behind the other: many images, as in an import. */
export function ImagesIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <rect x="5.5" y="6" width="12" height="10.5" rx="1.5" />
      <path d="M3 13.5V5a1.5 1.5 0 0 1 1.5-1.5H14" />
      <circle cx="9.5" cy="9.75" r="1" />
      <path d="m6 15 3.5-3 2.5 2 2-1.5 3.5 2.75" />
    </Icon>
  );
}

export function PauseIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M7.5 4.5v11M12.5 4.5v11" />
    </Icon>
  );
}

export function PauseCircleIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="10" cy="10" r="7.25" />
      <path d="M8.25 7.5v5M11.75 7.5v5" />
    </Icon>
  );
}

/** A cloud with a slash: no connection. */
export function CloudOffIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M6 15.5h8.25a3 3 0 0 0 1-5.83A5 5 0 0 0 7 6.6" />
      <path d="M5.2 8.1A3.75 3.75 0 0 0 6 15.5" />
      <path d="m3 3 14 14" />
    </Icon>
  );
}

export function StopIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <rect x="5" y="5" width="10" height="10" rx="1.5" />
    </Icon>
  );
}

/** A browser window, for the desktop note. */
export function WindowIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <rect x="2.75" y="4" width="14.5" height="12" rx="1.5" />
      <path d="M2.75 7.5h14.5" />
    </Icon>
  );
}

export function CopyIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <rect x="7" y="7" width="10" height="10" rx="1.5" />
      <path d="M13 4.5A1.5 1.5 0 0 0 11.5 3h-7A1.5 1.5 0 0 0 3 4.5v7A1.5 1.5 0 0 0 4.5 13" />
    </Icon>
  );
}

/** An arrow into a tray: a download. */
export function DownloadIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M10 3.5v9" />
      <path d="m6.5 9 3.5 3.5L13.5 9" />
      <path d="M3.5 13.5v1.5a1.5 1.5 0 0 0 1.5 1.5h10a1.5 1.5 0 0 0 1.5-1.5v-1.5" />
    </Icon>
  );
}

export function KeyIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="7" cy="13" r="3.25" />
      <path d="M9.5 10.5 16 4" />
      <path d="M13.5 6.5 15.5 8.5" />
      <path d="M11.5 8.5 13 10" />
    </Icon>
  );
}

/** Three lines with dots: a list of things. */
export function ListIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M7.5 5.5h9M7.5 10h9M7.5 14.5h9" />
      <path d="M3.75 5.5h.01M3.75 10h.01M3.75 14.5h.01" />
    </Icon>
  );
}

/** A ribbon: bookmarks. */
export function BookmarkIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M5.5 3.5h9v13l-4.5-3.25-4.5 3.25Z" />
    </Icon>
  );
}

export function UploadIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M10 13V3.5" />
      <path d="M6.5 7 10 3.5 13.5 7" />
      <path d="M3.5 12.5v2A1.5 1.5 0 0 0 5 16h10a1.5 1.5 0 0 0 1.5-1.5v-2" />
    </Icon>
  );
}

/** "Edit title and tags" on the item page (USE-50). */
export function PencilIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M13.5 3.5l3 3L7 16H4v-3z" />
      <path d="M11.5 5.5l3 3" />
    </Icon>
  );
}

/**
 * Home's "Settings" (USE-315): a gear of eight teeth around a round hole,
 * drawn for this app. Shown at 20px.
 */
export function GearIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M8.76 4.64 8.96 2.57A7.5 7.5 0 0 1 11.04 2.57L11.24 4.64A5.5 5.5 0 0 1 12.91 5.34L14.51 4.01A7.5 7.5 0 0 1 15.99 5.49L14.66 7.09A5.5 5.5 0 0 1 15.36 8.76L17.43 8.96A7.5 7.5 0 0 1 17.43 11.04L15.36 11.24A5.5 5.5 0 0 1 14.66 12.91L15.99 14.51A7.5 7.5 0 0 1 14.51 15.99L12.91 14.66A5.5 5.5 0 0 1 11.24 15.36L11.04 17.43A7.5 7.5 0 0 1 8.96 17.43L8.76 15.36A5.5 5.5 0 0 1 7.09 14.66L5.49 15.99A7.5 7.5 0 0 1 4.01 14.51L5.34 12.91A5.5 5.5 0 0 1 4.64 11.24L2.57 11.04A7.5 7.5 0 0 1 2.57 8.96L4.64 8.76A5.5 5.5 0 0 1 5.34 7.09L4.01 5.49A7.5 7.5 0 0 1 5.49 4.01L7.09 5.34A5.5 5.5 0 0 1 8.76 4.64Z" />
      <circle cx="10" cy="10" r="2.5" />
    </Icon>
  );
}
