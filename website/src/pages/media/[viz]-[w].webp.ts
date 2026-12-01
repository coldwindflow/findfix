// WebP rasters of the `render: 'image'` abstract visuals, rendered at build time from the same SVG.
// N0-WEB-FINAL trace finding: the first mobile frame's GPU raster of the vector hero image held the
// renderer main thread in ProxyMain::Stop (compositor teardown waiting for raster). A bitmap costs a
// texture upload instead of replaying ~100 vector shapes per tile. Pixels are identical artwork.
import type { APIRoute, GetStaticPaths } from 'astro';
import sharp from 'sharp';
import { imageVizPaths, renderVizSvg, VIZ_WIDTHS } from '../../lib/viz-image.ts';

export const getStaticPaths: GetStaticPaths = () =>
  imageVizPaths().flatMap(({ viz, name, tone, width }) => VIZ_WIDTHS.map((w) => ({ params: { viz, w: String(w) }, props: { name, tone, width, w } })));

export const GET: APIRoute = async ({ props }) => {
  const { name, tone, width, w } = props as { name: string; tone: string; width: number; w: number };
  const svg = await renderVizSvg({ name, tone });
  const buf = await sharp(Buffer.from(svg), { density: (72 * w) / width }).resize({ width: w }).webp({ quality: 86, effort: 6 }).toBuffer();
  return new Response(new Uint8Array(buf), { headers: { 'Content-Type': 'image/webp' } });
};
