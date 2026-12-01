import type { APIRoute } from 'astro';

export const GET: APIRoute = ({ site }) => {
  const production = import.meta.env.PUBLIC_FINDFIX_RELEASE === 'production';
  const body = production
    ? `User-agent: *\nAllow: /\nDisallow: /api/\nDisallow: /register/manage\n\nSitemap: ${new URL('/sitemap-index.xml', site).href}\n`
    : 'User-agent: *\nDisallow: /\n';
  return new Response(body, { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
};
