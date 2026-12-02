/**
 * Minimal inline-SVG icon set for the kiosk runtime. Inlined (rather than a
 * dependency) to keep the runtime bundle lean; all icons inherit `currentColor`
 * and a 1.75 stroke, sized via the `size` prop (default 24).
 */
interface IconProps {
  size?: number;
}

function svg(path: JSX.Element, size = 24): JSX.Element {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {path}
    </svg>
  );
}

export const Plus = ({ size }: IconProps): JSX.Element =>
  svg(<path d="M12 5v14M5 12h14" />, size);

export const Minus = ({ size }: IconProps): JSX.Element =>
  svg(<path d="M5 12h14" />, size);

export const Bag = ({ size }: IconProps): JSX.Element =>
  svg(
    <>
      <path d="M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4Z" />
      <path d="M3 6h18M16 10a4 4 0 0 1-8 0" />
    </>,
    size,
  );

export const ChevronLeft = ({ size }: IconProps): JSX.Element =>
  svg(<path d="m15 18-6-6 6-6" />, size);

export const Check = ({ size }: IconProps): JSX.Element =>
  svg(<path d="M20 6 9 17l-5-5" />, size);

export const Trash = ({ size }: IconProps): JSX.Element =>
  svg(
    <path d="M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />,
    size,
  );
