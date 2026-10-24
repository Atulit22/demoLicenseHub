import type { ReactNode } from "react";

// Original, project-local artwork for the hero banners: generic software boxes, devices and
// interface fragments drawn as SVG. Nothing depicts a real product, brand or licence key.
// Every piece is decorative, so the wrappers are hidden from assistive tech.

const ORANGE = "#f29400";
const EMBER = "#c05c42";
const MAGENTA = "#8a2992";
const DEEP = "#3d5184";
const BLUE = "#0078c6";
const NAVY = "#1c2a52";

const OFFSET = { dx: 26, dy: 18 };

/** An upright software box in oblique projection. Children are drawn on the front face (origin at its top-left). */
function Box({ id, x, y, w, h, from, to, children }: { id: string; x: number; y: number; w: number; h: number; from: string; to: string; children?: ReactNode }) {
  const { dx, dy } = OFFSET;
  return (
    <g>
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor={from} />
          <stop offset="1" stopColor={to} />
        </linearGradient>
      </defs>
      <polygon points={`${x + w},${y} ${x + w + dx},${y - dy} ${x + w + dx},${y + h - dy} ${x + w},${y + h}`} fill={`url(#${id})`} />
      <polygon points={`${x + w},${y} ${x + w + dx},${y - dy} ${x + w + dx},${y + h - dy} ${x + w},${y + h}`} fill="#000" opacity=".3" />
      <polygon points={`${x},${y} ${x + dx},${y - dy} ${x + w + dx},${y - dy} ${x + w},${y}`} fill={`url(#${id})`} />
      <polygon points={`${x},${y} ${x + dx},${y - dy} ${x + w + dx},${y - dy} ${x + w},${y}`} fill="#fff" opacity=".32" />
      <rect x={x} y={y} width={w} height={h} fill={`url(#${id})`} />
      <rect x={x} y={y} width={w} height={h} fill="none" stroke="#fff" strokeOpacity=".28" />
      <g transform={`translate(${x} ${y})`}>
        <rect x="14" y="14" width={w * 0.5} height="6" rx="3" fill="#fff" opacity=".85" />
        <rect x="14" y="26" width={w * 0.32} height="4" rx="2" fill="#fff" opacity=".45" />
        {children}
      </g>
    </g>
  );
}

const Shield = ({ cx, cy, s = 1 }: { cx: number; cy: number; s?: number }) => (
  <g transform={`translate(${cx} ${cy}) scale(${s})`}>
    <path d="M0 -30 L26 -20 V4 C26 20 12 30 0 36 C-12 30 -26 20 -26 4 V-20 Z" fill="#fff" opacity=".95" />
    <path d="M-11 2 L-3 10 L13 -8" fill="none" stroke={DEEP} strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" />
  </g>
);
const Grid = ({ x, y }: { x: number; y: number }) => (
  <g transform={`translate(${x} ${y})`}>
    {[0, 1, 2].flatMap((r) => [0, 1, 2, 3].map((c) => <rect key={`${r}${c}`} x={c * 20} y={r * 15} width="16" height="11" rx="2" fill="#fff" opacity={r === 0 ? 0.95 : 0.5} />))}
  </g>
);
const Gear = ({ cx, cy }: { cx: number; cy: number }) => (
  <g transform={`translate(${cx} ${cy})`}>
    {[0, 45, 90, 135].map((a) => <rect key={a} x="-5" y="-27" width="10" height="54" rx="4" fill="#fff" opacity=".9" transform={`rotate(${a})`} />)}
    <circle r="17" fill="#fff" />
    <circle r="7" fill={DEEP} opacity=".85" />
  </g>
);
const Bars = ({ x, y }: { x: number; y: number }) => (
  <g transform={`translate(${x} ${y})`}>
    {[26, 44, 34, 58].map((h, i) => <rect key={i} x={i * 18} y={60 - h} width="12" height={h} rx="2" fill="#fff" opacity={0.55 + i * 0.12} />)}
  </g>
);

function Floor({ cx, cy, rx }: { cx: number; cy: number; rx: number }) {
  return <ellipse cx={cx} cy={cy} rx={rx} ry="14" fill="#000" opacity=".16" />;
}

function Chip({ x, y, label, fill, color }: { x: number; y: number; label: string; fill: string; color: string }) {
  const w = label.length * 6.6 + 22;
  return (
    <g transform={`translate(${x} ${y})`}>
      <rect width={w} height="24" rx="3" fill={fill} />
      <text x="11" y="16" fontSize="10.5" fontWeight="600" letterSpacing=".6" fill={color} fontFamily="var(--font-plex-mono), monospace">
        {label}
      </text>
    </g>
  );
}

/** 1 · Software Week: three boxes (productivity, security, utilities) in front of a ring and a licence sheet. */
export function SoftwareWeekArt() {
  return (
    <svg viewBox="0 0 560 400" className="h-full w-full" preserveAspectRatio="xMidYMid meet" aria-hidden>
      <circle cx="330" cy="200" r="168" fill="none" stroke={ORANGE} strokeWidth="2" opacity=".55" />
      <circle cx="330" cy="200" r="132" fill="none" stroke="#fff" strokeWidth="1" opacity=".18" strokeDasharray="3 7" />
      <g transform="rotate(7 440 190)">
        <rect x="350" y="46" width="170" height="232" rx="6" fill="#fff" opacity=".96" />
        <rect x="350" y="46" width="170" height="34" rx="6" fill={ORANGE} />
        <rect x="364" y="58" width="70" height="7" rx="3.5" fill="#fff" />
        {[0, 1, 2, 3, 4].map((i) => <rect key={i} x="364" y={98 + i * 22} width={i === 4 ? 70 : 142} height="6" rx="3" fill={DEEP} opacity=".22" />)}
        <circle cx="490" cy="236" r="18" fill="none" stroke={ORANGE} strokeWidth="3" />
        <path d="M482 236 l6 6 l11 -13" fill="none" stroke={ORANGE} strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round" />
      </g>
      <Floor cx={290} cy={366} rx={230} />
      <Box id="sw-a" x={60} y={150} w={120} h={190} from="#0a8fe0" to={DEEP}><Grid x={22} y={96} /></Box>
      <Box id="sw-b" x={210} y={110} w={130} h={230} from={MAGENTA} to="#4a1f6b"><Shield cx={65} cy={150} s={1.15} /></Box>
      <Box id="sw-c" x={372} y={178} w={110} h={162} from={ORANGE} to={EMBER}><Gear cx={55} cy={110} /></Box>
      <Chip x={64} y={70} label="DEMO OFFER" fill={ORANGE} color={NAVY} />
    </svg>
  );
}

/** 2 · Productivity: a laptop showing a document and spreadsheet, with a boxed office suite beside it. */
export function ProductivityArt() {
  return (
    <svg viewBox="0 0 560 400" className="h-full w-full" preserveAspectRatio="xMidYMid meet" aria-hidden>
      <circle cx="300" cy="190" r="176" fill={BLUE} opacity=".09" />
      <Floor cx={270} cy={364} rx={240} />
      {/* laptop */}
      <rect x="86" y="96" width="320" height="206" rx="10" fill={NAVY} />
      <rect x="98" y="108" width="296" height="182" rx="4" fill="#fff" />
      <rect x="98" y="108" width="296" height="20" rx="4" fill="#e6eef7" />
      {[0, 1, 2].map((i) => <circle key={i} cx={110 + i * 12} cy="118" r="3.5" fill={[EMBER, ORANGE, "#2e9e6b"][i]} />)}
      <rect x="98" y="128" width="62" height="162" fill="#eef3f9" />
      {[0, 1, 2, 3, 4].map((i) => <rect key={i} x="108" y={142 + i * 18} width={i === 0 ? 40 : 30} height="6" rx="3" fill={DEEP} opacity={i === 0 ? 0.7 : 0.28} />)}
      <rect x="176" y="142" width="120" height="8" rx="4" fill={NAVY} opacity=".8" />
      {[0, 1, 2, 3].map((i) => <rect key={i} x="176" y={160 + i * 14} width={i === 3 ? 74 : 200} height="5" rx="2.5" fill={DEEP} opacity=".22" />)}
      {[0, 1, 2, 3, 4].flatMap((r) => [0, 1, 2, 3].map((c) => <rect key={`${r}${c}`} x={176 + c * 52} y={222 + r * 13} width="46" height="9" rx="1.5" fill={r === 0 ? BLUE : DEEP} opacity={r === 0 ? 0.9 : 0.13} />))}
      <path d="M60 302 H432 L418 324 H74 Z" fill="#c9d6e6" />
      <rect x="205" y="302" width="82" height="7" rx="3.5" fill="#a9bbd1" />
      {/* boxed suite */}
      <Box id="pr-a" x={420} y={170} w={92} h={150} from={BLUE} to={DEEP}><Grid x={14} y={84} /></Box>
      <Chip x={96} y={56} label="PRODUCTIVITY" fill={BLUE} color="#fff" />
    </svg>
  );
}

/** 3 · Creative: a canvas with overlapping colour discs and a vector curve, a palette and a design box. */
export function CreativeArt() {
  return (
    <svg viewBox="0 0 560 400" className="h-full w-full" preserveAspectRatio="xMidYMid meet" aria-hidden>
      <circle cx="330" cy="190" r="170" fill="#fff" opacity=".06" />
      <Floor cx={290} cy={366} rx={230} />
      <g transform="rotate(-4 280 190)">
        <rect x="96" y="70" width="340" height="236" rx="8" fill="#fff" />
        <rect x="96" y="70" width="340" height="26" rx="8" fill="#2a1038" />
        {[0, 1, 2].map((i) => <circle key={i} cx={112 + i * 13} cy="83" r="3.5" fill={["#ff7a7a", ORANGE, "#74d4a6"][i]} />)}
        <rect x="96" y="96" width="38" height="210" fill="#f3ecf6" />
        {[0, 1, 2, 3].map((i) => <rect key={i} x="106" y={110 + i * 28} width="18" height="18" rx="4" fill={[MAGENTA, ORANGE, BLUE, EMBER][i]} opacity=".85" />)}
        <circle cx="236" cy="190" r="56" fill={MAGENTA} opacity=".85" />
        <circle cx="290" cy="170" r="50" fill={ORANGE} opacity=".85" style={{ mixBlendMode: "multiply" }} />
        <circle cx="270" cy="228" r="44" fill={BLUE} opacity=".8" style={{ mixBlendMode: "multiply" }} />
        <path d="M156 268 C200 120 330 330 410 150" fill="none" stroke={NAVY} strokeWidth="3" strokeLinecap="round" />
        {[[156, 268], [410, 150]].map(([x, y]) => <rect key={x} x={x - 5} y={y - 5} width="10" height="10" fill="#fff" stroke={NAVY} strokeWidth="2" />)}
      </g>
      <Box id="cr-a" x={392} y={190} w={100} h={150} from={MAGENTA} to="#3a1450">
        <g transform="translate(50 108)">
          <circle r="22" fill={ORANGE} opacity=".95" /><circle cx="14" cy="10" r="18" fill="#fff" opacity=".85" />
        </g>
      </Box>
      <Chip x={96} y={36} label="CREATIVE SUITE" fill={ORANGE} color={NAVY} />
    </svg>
  );
}

/** 4 · Business: a monitor with a dashboard, a server rack and a boxed accounting product. */
export function BusinessArt() {
  return (
    <svg viewBox="0 0 560 400" className="h-full w-full" preserveAspectRatio="xMidYMid meet" aria-hidden>
      <Floor cx={280} cy={366} rx={240} />
      <path d="M150 262 C150 330 260 330 300 330" fill="none" stroke={EMBER} strokeWidth="2" strokeDasharray="2 6" opacity=".6" />
      {/* monitor */}
      <rect x="64" y="70" width="300" height="196" rx="8" fill={NAVY} />
      <rect x="74" y="80" width="280" height="168" rx="3" fill="#fff" />
      <rect x="74" y="80" width="280" height="22" fill={DEEP} />
      <rect x="86" y="88" width="64" height="6" rx="3" fill="#fff" opacity=".85" />
      {[0, 1, 2].map((i) => (
        <g key={i}>
          <rect x={86 + i * 88} y="114" width="78" height="42" rx="3" fill="#f3f6fb" stroke="#dbe3ef" />
          <rect x={94 + i * 88} y="124" width="34" height="5" rx="2.5" fill={DEEP} opacity=".5" />
          <rect x={94 + i * 88} y="136" width="50" height="10" rx="2" fill={[ORANGE, BLUE, EMBER][i]} />
        </g>
      ))}
      {[34, 58, 44, 74, 62, 90, 80].map((h, i) => <rect key={i} x={92 + i * 24} y={236 - h} width="16" height={h} rx="2" fill={BLUE} opacity={0.35 + i * 0.09} />)}
      <rect x="198" y="266" width="32" height="26" fill="#a9b7cc" />
      <rect x="168" y="290" width="92" height="9" rx="4.5" fill="#8d9db8" />
      {/* server rack */}
      <rect x="398" y="62" width="104" height="150" rx="6" fill={NAVY} />
      {[0, 1, 2, 3].map((i) => (
        <g key={i}>
          <rect x="408" y={72 + i * 34} width="84" height="26" rx="3" fill={DEEP} />
          <circle cx="420" cy={85 + i * 34} r="3.5" fill={i === 2 ? ORANGE : "#4ed39a"} />
          <rect x="432" y={82 + i * 34} width="48" height="6" rx="3" fill="#fff" opacity=".35" />
        </g>
      ))}
      <Box id="bz-a" x={330} y={226} w={92} h={116} from={ORANGE} to={EMBER}><Bars x={14} y={52} /></Box>
      <Box id="bz-b" x={448} y={246} w={78} h={96} from={BLUE} to={DEEP}><Shield cx={39} cy={62} s={0.6} /></Box>
      <Chip x={70} y={36} label="TEAMS · SAMPLE DATA" fill={NAVY} color="#fff" />
    </svg>
  );
}
