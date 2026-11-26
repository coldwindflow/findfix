// Static SVG files for abstract visuals marked `render: 'image'` in src/config/media.mjs.
// Same vector artwork as the inline component, served as <img> so it is not part of the page's
// first-frame layout/paint on the main thread (FF-WEB-004).
import type { APIRoute, GetStaticPaths } from 'astro';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import Viz from '../../components/viz/Viz.astro';
import { media } from '../../config/media.mjs';

export const getStaticPaths: GetStaticPaths = () =>
  Object.values(media)
    .filter((m) => m.kind === 'abstract' && m.render === 'image')
    .map((m) => ({ params: { viz: `${m.viz}-${m.tone ?? 'blue'}` }, props: { name: m.viz, tone: m.tone ?? 'blue' } }));

export const GET: APIRoute = async ({ props }) => {
  const container = await AstroContainer.create();
  const html = await container.renderToString(Viz, { props });
  // Astro's scoping attributes are valueless (valid HTML, invalid XML) — remove them for a standalone SVG file.
  const svg = html.slice(html.indexOf('<svg'), html.lastIndexOf('</svg>') + 6).replace(/\s+data-astro-cid-[\w-]+(="[^"]*")?/g, '');
  return new Response(`<?xml version="1.0" encoding="UTF-8"?>\n${svg}`, { headers: { 'Content-Type': 'image/svg+xml' } });
};
