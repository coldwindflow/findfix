// Shared renderer for abstract visuals served as files (src/config/media.mjs → render: 'image').
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import Viz from '../components/viz/Viz.astro';
import { media } from '../config/media.mjs';

export const VIZ_WIDTHS = [720, 1080, 1460];

export function imageVizPaths() {
  return Object.values(media)
    .filter((m: any) => m.kind === 'abstract' && m.render === 'image')
    .map((m: any) => ({ viz: `${m.viz}-${m.tone ?? 'blue'}`, name: m.viz, tone: m.tone ?? 'blue', width: m.width }));
}

export async function renderVizSvg(props: { name: string; tone: string }) {
  const container = await AstroContainer.create();
  const html = await container.renderToString(Viz, { props });
  // Astro's scoping attributes are valueless (valid HTML, invalid XML) — remove them for a standalone SVG file.
  const svg = html.slice(html.indexOf('<svg'), html.lastIndexOf('</svg>') + 6).replace(/\s+data-astro-cid-[\w-]+(="[^"]*")?/g, '');
  return `<?xml version="1.0" encoding="UTF-8"?>\n${svg}`;
}
