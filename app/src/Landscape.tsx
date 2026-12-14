// The edition's landscape: layered ridges in the three pillar colours, drawn from a seed so that
// every edition gets its own skyline. Pure SVG, no image file, light and dark versions via CSS vars.

function hashSeed(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function random(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Ridge {
  fill: string;
  edge: string | null;
  base: number;
  amp: number;
  peaks: number;
}

/** A smooth ridge line through jittered peaks and saddles, closed to the bottom of the box. */
function ridgePath(w: number, h: number, r: Ridge, rnd: () => number): { area: string; line: string } {
  const n = r.peaks * 2 + 1;
  const pts: Array<[number, number]> = [];
  for (let i = 0; i <= n; i++) {
    const x = (i / n) * w + (i > 0 && i < n ? (rnd() - 0.5) * (w / n) * 0.6 : 0);
    const isPeak = i % 2 === 1;
    const lift = isPeak ? 0.55 + rnd() * 0.45 : rnd() * 0.3;
    pts.push([x, r.base - lift * r.amp]);
  }
  // Rounded saddles, pointed summits: the control point near a summit sits almost on it.
  let d = `M${pts[0]![0].toFixed(1)},${pts[0]![1].toFixed(1)}`;
  for (let i = 1; i < pts.length; i++) {
    const [x0, y0] = pts[i - 1]!;
    const [x1, y1] = pts[i]!;
    const dx = x1 - x0;
    const toPeak = i % 2 === 1;
    const c1x = toPeak ? x0 + dx * 0.5 : x0 + dx * 0.14;
    const c1y = toPeak ? y0 : y0 + (y1 - y0) * 0.18;
    const c2x = toPeak ? x1 - dx * 0.14 : x1 - dx * 0.5;
    const c2y = toPeak ? y1 + (y0 - y1) * 0.18 : y1;
    d += ` C${c1x.toFixed(1)},${c1y.toFixed(1)} ${c2x.toFixed(1)},${c2y.toFixed(1)} ${x1.toFixed(1)},${y1.toFixed(1)}`;
  }
  return { line: d, area: `${d} L${w},${h} L0,${h} Z` };
}

const W = 400;
const H = 300;

// Far to near: paler and closer to the sky first, the last one melts into the page.
const RIDGES: Ridge[] = [
  { fill: 'var(--ridge-1)', edge: null, base: 212, amp: 74, peaks: 3 },
  { fill: 'var(--ridge-2)', edge: 'var(--ridge-edge)', base: 238, amp: 64, peaks: 2 },
  { fill: 'var(--ridge-3)', edge: 'var(--ridge-edge)', base: 260, amp: 52, peaks: 3 },
  { fill: 'var(--ridge-4)', edge: 'var(--ridge-edge)', base: 282, amp: 40, peaks: 2 },
  { fill: 'var(--paper)', edge: null, base: 300, amp: 18, peaks: 4 },
];

export function Landscape({ seed, class: cls = '' }: { seed: string; class?: string }) {
  const rnd = random(hashSeed(seed));
  const sunX = 250 + rnd() * 110;
  const sunY = 92 + rnd() * 40;
  const layers = RIDGES.map((r) => ({ r, ...ridgePath(W, H, r, rnd) }));
  return (
    <svg
      class={`landscape ${cls}`}
      viewBox={`0 0 ${W} ${H}`}
      preserveAspectRatio="xMidYMax slice"
      aria-hidden="true"
      focusable="false"
    >
      <defs>
        <linearGradient id={`sky-${seed}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" style={{ stopColor: 'var(--sky-top)' }} />
          <stop offset="1" style={{ stopColor: 'var(--sky-low)' }} />
        </linearGradient>
        {RIDGES.slice(0, -1).map((r, i) => (
          <linearGradient key={i} id={`r${i}-${seed}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" style={{ stopColor: r.fill }} />
            <stop offset="1" style={{ stopColor: `color-mix(in srgb, ${r.fill} 78%, #000)` }} />
          </linearGradient>
        ))}
        <radialGradient id={`glow-${seed}`} cx="0.5" cy="0.5" r="0.5">
          <stop offset="0" style={{ stopColor: 'var(--sun)', stopOpacity: 0.55 }} />
          <stop offset="1" style={{ stopColor: 'var(--sun)', stopOpacity: 0 }} />
        </radialGradient>
      </defs>
      <rect width={W} height={H} fill={`url(#sky-${seed})`} />
      <circle cx={sunX} cy={sunY} r="46" fill={`url(#glow-${seed})`} />
      <circle cx={sunX} cy={sunY} r="15" style={{ fill: 'var(--sun)' }} />
      {layers.map(({ r, area, line }, i) => (
        <g key={i}>
          <path d={area} style={{ fill: i < RIDGES.length - 1 ? `url(#r${i}-${seed})` : r.fill }} />
          {r.edge && (
            <path d={line} fill="none" style={{ stroke: r.edge }} stroke-width="0.9" stroke-linecap="round" />
          )}
        </g>
      ))}
    </svg>
  );
}

/** A small mark for the wordmark and the end of lists. */
export function RidgeMark({ size = 22 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
      class="ridge-mark"
    >
      <circle cx="17.2" cy="6.2" r="1.9" fill="var(--interieur)" />
      <path
        d="M2.5 18.5 7.8 11l3 3.6 3.9-6.1 6.8 10"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
    </svg>
  );
}

/** The thin pillar-coloured band at the top of a card, drawn as a ridge line with one peak. */
export function CardRidge({ seed }: { seed: string }) {
  const rnd = random(hashSeed(seed));
  const x = 8 + rnd() * 18;
  const w = 7 + rnd() * 5;
  const d = `M0 9 H${x.toFixed(1)} L${(x + w * 0.45).toFixed(1)} 3.5 L${(x + w * 0.62).toFixed(1)} 6 L${(x + w).toFixed(1)} 1.5 L${(x + w * 1.45).toFixed(1)} 9 H100`;
  return (
    <svg
      class="card-ridge"
      viewBox="0 0 100 10"
      preserveAspectRatio="none"
      aria-hidden="true"
      focusable="false"
    >
      <path d={d} vector-effect="non-scaling-stroke" />
    </svg>
  );
}

/** The app's logo: a turquoise play button with a ridge line, as on the home screen icon. */
export function PlayMark({ size = 26 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="64 110 384 292"
      aria-hidden="true"
      focusable="false"
      class="play-mark"
    >
      <rect x="64" y="122" width="384" height="268" rx="78" style={{ fill: 'var(--logo)' }} />
      <path d="M214 186v140l118-70z" fill="#fff" />
      <path
        d="M64 344l70-52 44 30 62-58 74 62 46-34 88 58v-10c0 43-35 50-78 50H142c-43 0-78-7-78-50z"
        style={{ fill: 'var(--logo-deep)' }}
      />
    </svg>
  );
}
