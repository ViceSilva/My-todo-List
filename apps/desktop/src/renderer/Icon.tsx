/** A 16px stroked icon; decorative, so the button around it carries the name. */
export function Icon({ d, className, strokeWidth }: { d: string; className?: string; strokeWidth?: number }) {
  return (
    <svg className={className ? `icon ${className}` : "icon"} viewBox="0 0 16 16" strokeWidth={strokeWidth} aria-hidden="true" focusable="false">
      <path d={d} />
    </svg>
  );
}
