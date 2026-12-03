// Inline SVG helper: makes every id unique per use (gradients, <title>/<desc> labels) so two inline copies on one page
// never collide, and gives stroked paths pathLength="1" so CSS can draw them (stroke-dasharray: 1). Markup is otherwise unchanged.
export function scopeSvg(svg, prefix) {
  const ids = [...svg.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
  let out = svg;
  for (const id of ids) {
    out = out.replaceAll(`id="${id}"`, `id="${prefix}-${id}"`).replaceAll(`url(#${id})`, `url(#${prefix}-${id})`)
      .replace(/aria-labelledby="([^"]+)"/, (_, list) => `aria-labelledby="${list.split(' ').map((x) => (x === id ? `${prefix}-${id}` : x)).join(' ')}"`);
  }
  return out.replace(/<path (?=[^>]*stroke=)/g, '<path pathLength="1" ');
}
