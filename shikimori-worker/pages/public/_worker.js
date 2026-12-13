// Live entry point for the Shikimori Lampa plugin on a separate HTTPS hostname.
const PATH = /^\/(?:health|v1\/(?:catalog|genres|poster|animes(?:\/[1-9]\d{0,9}(?:\/related)?)?))$/;

export default {
  fetch(request, env) {
    if (!PATH.test(new URL(request.url).pathname)) {
      return Response.json({error: 'ROUTE_NOT_FOUND'}, {status: 404});
    }
    return env.SHIKIMORI.fetch(request);
  }
};
