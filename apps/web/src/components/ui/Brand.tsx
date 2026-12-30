/**
 * The mark: a key tag, in flat brass. It is the product's one signature detail, used here and
 * as the marker beside the current page in the navigation. It never glows and never carries a gradient.
 */
export function BrandMark({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 28 28" aria-hidden="true" focusable="false">
      <path
        fill="var(--brass-bright)"
        fillRule="evenodd"
        d="M11.2 3.5h9.3A4.5 4.5 0 0 1 25 8v12a4.5 4.5 0 0 1-4.5 4.5h-9.3a3 3 0 0 1-2.4-1.2l-5.5-7.5a3 3 0 0 1 0-3.6l5.5-7.5a3 3 0 0 1 2.4-1.2Zm-.7 12.7a2.2 2.2 0 1 0 0-4.4 2.2 2.2 0 0 0 0 4.4Z"
      />
      <path fill="var(--night)" opacity="0.28" d="M15.5 10.25h5.25v1.5H15.5zm0 3h5.25v1.5H15.5zm0 3h3.5v1.5h-3.5z" />
    </svg>
  );
}

/** Up to two initials from a person's or a business's name, for the small round avatar. */
export function initials(name: string): string {
  const words = name
    .replace(/\(.*?\)/g, ' ')
    .split(/\s+/)
    .filter((word) => /^[\p{L}\p{N}]/u.test(word));
  if (words.length === 0) return '?';
  const first = words[0]!;
  const last = words.length > 1 ? words[words.length - 1]! : '';
  return (first.charAt(0) + last.charAt(0)).toUpperCase();
}
