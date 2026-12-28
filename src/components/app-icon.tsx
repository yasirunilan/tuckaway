// The app icon tile (docs/DESIGN.md, "Logo (USE-73)"), drawn inline from
// docs/design/logo/icon.svg so that it ships with the app and loads nothing.
// It keeps its own colours in both themes, as the launcher icon does. It is
// decoration: the words beside it carry the name.
//
// Its size is in px, so it doesn't grow with the text, and it is drawn only at
// the grid's whole-pixel sizes, where every straight edge is sharp.
export function AppIcon({ size, className }: { size: 32 | 48; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden="true" focusable="false" className={`shrink-0 ${className ?? ""}`}>
      <rect width="48" height="48" rx="10.5" fill="#2F5D50" />
      <path
        fill="#FAF7F2"
        fillRule="evenodd"
        d="M12 12H18A6 6 0 0 0 30 12H36A3 3 0 0 1 39 15V33A3 3 0 0 1 36 36H12A3 3 0 0 1 9 33V15A3 3 0 0 1 12 12Z M15 21H33V33H15Z M18 24H30V27L27 30H18Z"
      />
    </svg>
  );
}
