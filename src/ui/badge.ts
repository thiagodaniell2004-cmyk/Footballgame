import type { Badge, Kit } from '../data/types';

const SYMBOLS: Record<string, string> = {
  star: 'M50 22 L57 42 L78 42 L61 54 L67 74 L50 62 L33 74 L39 54 L22 42 L43 42 Z',
  crown: 'M26 66 L26 38 L38 52 L50 32 L62 52 L74 38 L74 66 Z',
  bolt: 'M56 20 L32 54 L48 54 L42 80 L68 44 L52 44 Z',
  ball: 'M50 26 A24 24 0 1 0 50.01 26 Z M50 38 L60 45 L56 57 L44 57 L40 45 Z',
  wave: 'M22 58 Q32 44 42 58 T62 58 T82 58 L82 68 Q72 56 62 68 T42 68 T22 68 Z M22 44 Q32 30 42 44 T62 44 T82 44 L82 52 Q72 40 62 52 T42 52 T22 52 Z',
  tower: 'M40 76 L40 40 L36 40 L36 30 L42 30 L42 34 L47 34 L47 30 L53 30 L53 34 L58 34 L58 30 L64 30 L64 40 L60 40 L60 76 Z',
  wing: 'M24 60 Q40 26 78 30 Q66 36 72 40 Q58 42 64 48 Q50 50 54 56 Q40 56 24 60 Z',
  flame: 'M50 20 Q66 40 62 54 Q72 48 68 36 Q80 56 66 72 Q58 80 50 80 Q30 78 32 58 Q34 46 44 40 Q42 52 50 54 Q42 36 50 20 Z',
  anchor: 'M47 22 L53 22 L53 30 L60 30 L60 35 L53 35 L53 70 Q66 68 70 56 L64 56 L74 46 L78 60 L74 58 Q70 76 50 78 Q30 76 26 58 L22 60 L26 46 L36 56 L30 56 Q34 68 47 70 L47 35 L40 35 L40 30 L47 30 Z',
  tree: 'M50 18 L72 50 L60 50 L74 66 L54 66 L54 80 L46 80 L46 66 L26 66 L40 50 L28 50 Z',
};
const SHAPES: Record<string, string> = {
  shield: 'M10 8 L90 8 L90 50 Q90 80 50 96 Q10 80 10 50 Z',
  circle: 'M50 4 A46 46 0 1 0 50.01 4 Z',
  hex: 'M50 4 L90 27 L90 73 L50 96 L10 73 L10 27 Z',
  diamond: 'M50 2 L96 50 L50 98 L4 50 Z',
  crest: 'M14 14 Q50 0 86 14 L86 56 Q80 84 50 98 Q20 84 14 56 Z',
};

/** Original procedural team badge (SVG string). */
export function badgeSVG(b: Badge, cls = 'badge-svg'): string {
  const shape = SHAPES[b.shape] ?? SHAPES.shield;
  const sym = SYMBOLS[b.symbol] ?? SYMBOLS.star;
  return `<svg class="${cls}" viewBox="0 0 100 100" xmlns="http://www.w3.org/2000/svg"><path d="${shape}" fill="${b.primary}" stroke="${b.secondary}" stroke-width="6"/><path d="${shape}" fill="none" stroke="rgba(0,0,0,0.35)" stroke-width="1.5"/><path d="${sym}" fill="${b.secondary}" fill-rule="evenodd" stroke="rgba(0,0,0,0.25)" stroke-width="1"/></svg>`;
}

export function badgeEl(b: Badge, size = 40): HTMLElement {
  const d = document.createElement('span');
  d.style.display = 'inline-flex';
  d.innerHTML = badgeSVG(b);
  const s = d.firstChild as SVGElement;
  s.style.width = s.style.height = size + 'px';
  return d;
}

/** Small kit illustration (shirt + shorts) as SVG. */
export function kitSVG(k: Kit, size = 46): string {
  const pat = k.pattern === 'stripes' ? `<pattern id="p" width="12" height="10" patternUnits="userSpaceOnUse"><rect width="6" height="10" fill="${k.trim}"/></pattern>`
    : k.pattern === 'hoops' ? `<pattern id="p" width="10" height="12" patternUnits="userSpaceOnUse"><rect width="10" height="6" fill="${k.trim}"/></pattern>` : '';
  const fill2 = k.pattern === 'stripes' || k.pattern === 'hoops' ? '<path d="M30 10 L42 6 Q50 12 58 6 L70 10 L86 26 L76 36 L70 30 L70 64 L30 64 L30 30 L24 36 L14 26 Z" fill="url(#p)" opacity="0.9"/>' : k.pattern === 'sash' ? `<path d="M34 10 L44 8 L70 56 L70 64 L62 64 Z" fill="${k.trim}"/>` : k.pattern === 'halves' ? `<path d="M50 9 L58 6 L70 10 L86 26 L76 36 L70 30 L70 64 L50 64 Z" fill="${k.trim}"/>` : '';
  return `<svg width="${size}" height="${size}" viewBox="0 0 100 100"><defs>${pat}</defs><path d="M30 10 L42 6 Q50 12 58 6 L70 10 L86 26 L76 36 L70 30 L70 64 L30 64 L30 30 L24 36 L14 26 Z" fill="${k.shirt}" stroke="#0006" stroke-width="2"/>${fill2}<path d="M30 66 L70 66 L72 86 L54 86 L50 76 L46 86 L28 86 Z" fill="${k.shorts}" stroke="#0006" stroke-width="2"/></svg>`;
}
