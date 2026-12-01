// findfix.net: http → https (301, path and query kept); everything else is the static production build, served unchanged.
// The zone's "Always Use HTTPS" setting is not available to this deployment's credentials, so the redirect lives here.
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.protocol === 'http:') { url.protocol = 'https:'; return Response.redirect(url.toString(), 301); }
    return env.ASSETS.fetch(request);
  },
};
