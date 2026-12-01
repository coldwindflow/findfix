// Static SVG files for abstract visuals marked `render: 'image'` in src/config/media.mjs.
// Same vector artwork as the inline component, served as <img> so it is not part of the page's
// first-frame layout/paint on the main thread (FF-WEB-004). The page itself uses the WebP raster of
// this file ([viz]-[w].webp.ts, N0-WEB-FINAL); the SVG stays the single source of the artwork.
import type { APIRoute, GetStaticPaths } from 'astro';
import { imageVizPaths, renderVizSvg } from '../../lib/viz-image.ts';

export const getStaticPaths: GetStaticPaths = () => imageVizPaths().map(({ viz, name, tone }) => ({ params: { viz }, props: { name, tone } }));

export const GET: APIRoute = async ({ props }) =>
  new Response(await renderVizSvg(props as { name: string; tone: string }), { headers: { 'Content-Type': 'image/svg+xml' } });
