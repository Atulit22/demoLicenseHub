/**
 * The LicenseHub logo as an SVG group, for printing onto artwork (the product boxes). It is the same mark as the
 * site header (SiteHeader.tsx): a rounded #3d5184 square holding the Lucide "key-round" glyph, the brand spectrum
 * along its foot, and the wordmark underneath. Being SVG content it lives inside whatever surface it is drawn on,
 * so on a 3D box it follows the box face's perspective. `x` is the right edge and `y` the top, in the parent's units.
 * `size` is the square's side.
 */
export function LicenseHubMark({ x, y, size = 16, id, wordmark = true }: { x: number; y: number; size?: number; id: string; wordmark?: boolean }) {
  const left = x - size;
  const spectrum = `${id}-spectrum`;
  const k = size / 16;
  return (
    <g aria-hidden>
      <defs>
        <linearGradient id={spectrum} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor="#f29400" />
          <stop offset=".25" stopColor="#c05c42" />
          <stop offset=".5" stopColor="#8a2992" />
          <stop offset=".75" stopColor="#3d5184" />
          <stop offset="1" stopColor="#0078c6" />
        </linearGradient>
      </defs>
      <rect x={left} y={y} width={size} height={size} rx={3 * k} fill="#3d5184" />
      <rect x={left} y={y} width={size} height={size} rx={3 * k} fill="none" stroke="#fff" strokeOpacity=".55" strokeWidth={0.6 * k} />
      <g transform={`translate(${left + 2.5 * k} ${y + 2 * k}) scale(${(size - 5 * k) / 24})`} fill="none" stroke="#fff" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M2.586 17.414A2 2 0 0 0 2 18.828V21a1 1 0 0 0 1 1h3a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h1a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h.172a2 2 0 0 0 1.414-.586l.814-.814a6.5 6.5 0 1 0-4-4z" />
        <circle cx="16.5" cy="7.5" r=".5" fill="#fff" />
      </g>
      <rect x={left + k} y={y + size - 1.4 * k} width={size - 2 * k} height={1.4 * k} fill={`url(#${spectrum})`} />
      {wordmark && (
        <text x={x} y={y + size + 8 * k} textAnchor="end" fontSize={6.5 * k} fontWeight="700" fill="#fff" fontFamily="var(--font-plex-sans), sans-serif">
          License<tspan fill="#ffc266">Hub</tspan>
        </text>
      )}
    </g>
  );
}
