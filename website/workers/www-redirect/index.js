// www.findfix.net → https://findfix.net, path and query kept (301). Bound ONLY to the custom domain www.findfix.net (wrangler.toml),
// so it never runs for findfix.net itself. No storage, no logging of requests, no secrets.
export default {
  fetch(request) {
    const url = new URL(request.url);
    return new Response(null, { status: 301, headers: { Location: `https://findfix.net${url.pathname}${url.search}`, 'Cache-Control': 'public, max-age=3600', 'Strict-Transport-Security': 'max-age=31536000' } });
  },
};
