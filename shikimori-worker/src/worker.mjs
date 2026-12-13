// Public, read-only Shikimori contract shared by independent Lampa plugins.
export const VERSION = '0.1.0';
const ORIGIN = 'https://shikimori.io';
const ORDERS = new Set('id id_desc ranked kind popularity name aired_on episodes status random ranked_random ranked_shiki created_at created_at_desc'.split(' '));
const KINDS = new Set('tv movie ova ona special tv_special music pv cm'.split(' '));
const STATUSES = new Set(['anons', 'ongoing', 'released']);
const POSTER_HOSTS = new Set(['shikimori.io', 'shikimori.one', 'desu.shikimori.one', 'dere.shikimori.one']);
const POSTER_PATH = /^\/(?:uploads\/poster\/animes\/\d+\/|system\/animes\/(?:original|preview|x96|x48)\/)[a-zA-Z0-9_.-]+\.(?:jpg|jpeg|png|webp)$/i;
const inflight = new Map();
class Fault extends Error {
  constructor(status, code) { super(code); this.status = status; }
}
function fail(code = 'INVALID_PARAMETERS') { throw new Fault(400, code); }
function params(url, allowed) {
  const result = Object.create(null);
  for (const [key, value] of url.searchParams) {
    if (!allowed.includes(key) || key in result || value.length > 200) fail();
    result[key] = value;
  }
  return result;
}
function integer(value, fallback, max) {
  if (value === undefined) return fallback;
  if (!/^[1-9]\d*$/.test(value) || Number(value) > max) fail();
  return Number(value);
}
function choice(value, fallback, allowed) {
  if (value === undefined) return fallback;
  if (!allowed.has(value)) fail();
  return value;
}
export function posterTarget(raw) {
  let target;
  try { target = new URL(raw, ORIGIN); } catch { fail('INVALID_POSTER'); }
  if (target.protocol !== 'https:' || !POSTER_HOSTS.has(target.hostname) || target.port || target.username || target.password || target.hash || !POSTER_PATH.test(target.pathname)) fail('INVALID_POSTER');
  if (target.search && !/^\?\d{1,20}$/.test(target.search)) fail('INVALID_POSTER');
  return target.href;
}
export function route(url) {
  const path = url.pathname;
  if (path === '/health') {
    params(url, []);
    return {health: true};
  }
  if (path === '/v1/poster') {
    // Poster URLs are bounded separately from short API query parameters.
    if ([...url.searchParams.keys()].join(',') !== 'url') fail();
    const raw = url.searchParams.get('url');
    if (!raw || raw.length > 1024) fail();
    return {url: posterTarget(raw), image: true, ttl: 86400, key: posterTarget(raw)};
  }
  if (path === '/v1/catalog') {
    const p = params(url, ['page', 'limit', 'order', 'kind', 'status', 'genre', 'season']);
    const page = integer(p.page, 1, 10000), limit = integer(p.limit, 36, 50);
    const order = choice(p.order, 'popularity', ORDERS);
    let args = `limit: ${limit}, page: ${page}, order: ${order}`;
    if (p.kind !== undefined) args += `, kind: ${JSON.stringify(choice(p.kind, '', KINDS))}`;
    if (p.status !== undefined) args += `, status: ${JSON.stringify(choice(p.status, '', STATUSES))}`;
    if (p.genre !== undefined) {
      if (!/^[1-9]\d*(?:,[1-9]\d*)*$/.test(p.genre)) fail();
      args += `, genre: ${JSON.stringify(p.genre)}`;
    }
    if (p.season !== undefined) {
      if (!/^(?:(?:winter|spring|summer|fall)_\d{4}|\d{4}(?:_\d{4})?|\d{3}x|ancient)$/.test(p.season)) fail();
      args += `, season: ${JSON.stringify(p.season)}`;
    }
    const query = `query Animes { animes(${args}) { id name russian licenseNameRu english japanese kind score status season airedOn { year } poster { originalUrl } } }`;
    return {url: ORIGIN + '/api/graphql', body: JSON.stringify({query}), key: query, catalog: true, ttl: order.includes('random') ? 0 : 300};
  }
  if (path === '/v1/genres') {
    params(url, []);
    return {url: ORIGIN + '/api/genres', array: true, ttl: 86400, key: path};
  }
  if (path === '/v1/animes') {
    const p = params(url, ['search', 'limit', 'page']);
    const search = p.search?.trim();
    if (!search || search.length > 160 || /[\x00-\x1f]/.test(search)) fail();
    const target = new URL(ORIGIN + '/api/animes');
    target.searchParams.set('search', search);
    target.searchParams.set('limit', integer(p.limit, 10, 50));
    target.searchParams.set('page', integer(p.page, 1, 10000));
    return {url: target.href, array: true, ttl: 300, key: target.href};
  }
  const match = path.match(/^\/v1\/animes\/([1-9]\d{0,9})(\/related)?$/);
  if (match) {
    params(url, []);
    return {url: ORIGIN + '/api/animes/' + match[1] + (match[2] || ''), array: !!match[2], ttl: 3600, key: path};
  }
  throw new Fault(404, 'ROUTE_NOT_FOUND');
}
function headers(ttl = 0) {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Expose-Headers': 'X-Shikimori-Cache, X-Shikimori-Version',
    'Cache-Control': ttl ? `public, max-age=${ttl}` : 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Shikimori-Version': VERSION
  };
}
function json(value, status = 200, extra = {}) {
  return new Response(JSON.stringify(value), {status, headers: {...headers(), 'Content-Type': 'application/json; charset=utf-8', ...extra}});
}
async function limitedBytes(response, max) {
  if (Number(response.headers.get('Content-Length')) > max) {
    await response.body?.cancel();
    throw new Fault(502, 'UPSTREAM_TOO_LARGE');
  }
  const reader = response.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks = []; let total = 0;
  try {
    while (true) {
      const {done, value} = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > max) throw new Fault(502, 'UPSTREAM_TOO_LARGE');
      chunks.push(value);
    }
  } finally { await reader.cancel().catch(() => {}); }
  const bytes = new Uint8Array(total); let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return bytes;
}
async function load(spec, env, fetcher) {
  const limiter = spec.image ? env.POSTER_LIMITER : env.UPSTREAM_LIMITER;
  if (limiter && !(await limiter.limit({key: 'shikimori'})).success) throw new Fault(429, 'UPSTREAM_RATE_LIMITED');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const response = await fetcher(spec.url, {
      method: spec.body ? 'POST' : 'GET',
      headers: {'User-Agent': 'WaterFAQ-Shikimori/0.1 (Lampa; public metadata)', Accept: spec.image ? 'image/avif,image/webp,image/*' : 'application/json', ...(spec.body ? {'Content-Type': 'application/json'} : {})},
      body: spec.body,
      redirect: 'manual',
      signal: controller.signal
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Fault(response.status === 429 ? 429 : 502, 'UPSTREAM_HTTP_' + response.status);
    }
    const type = (response.headers.get('Content-Type') || '').split(';')[0].toLowerCase();
    if (spec.image ? !['image/jpeg', 'image/png', 'image/webp', 'image/avif'].includes(type) : !type.includes('json')) {
      await response.body?.cancel();
      throw new Fault(502, 'UPSTREAM_INVALID_TYPE');
    }
    const bytes = await limitedBytes(response, spec.image ? 8 * 1024 * 1024 : 2 * 1024 * 1024);
    if (!spec.image) {
      let data;
      try { data = JSON.parse(new TextDecoder().decode(bytes)); } catch { throw new Fault(502, 'UPSTREAM_INVALID_JSON'); }
      if (spec.catalog ? data.errors?.length || !Array.isArray(data.data?.animes) : spec.array ? !Array.isArray(data) : !data || typeof data !== 'object' || Array.isArray(data) || !data.id) throw new Fault(502, 'UPSTREAM_INVALID_DATA');
    }
    return new Response(bytes, {headers: {...headers(spec.ttl), 'Content-Type': spec.image ? type : 'application/json; charset=utf-8'}});
  } catch (error) {
    if (controller.signal.aborted) throw new Fault(504, 'UPSTREAM_TIMEOUT');
    throw error;
  } finally { clearTimeout(timer); }
}
export async function handle(request, env = {}, ctx = {}, deps = {}) {
  try {
    if (request.method === 'OPTIONS') return new Response(null, {status: 204, headers: headers()});
    if (!['GET', 'HEAD'].includes(request.method)) return json({error: 'METHOD_NOT_ALLOWED'}, 405, {Allow: 'GET, HEAD, OPTIONS'});
    const url = new URL(request.url);
    if (url.href.length > 4096) fail();
    const spec = route(url);
    if (env.REQUEST_LIMITER && !(await env.REQUEST_LIMITER.limit({key: request.headers.get('CF-Connecting-IP') || 'unknown'})).success) throw new Fault(429, 'RATE_LIMITED');
    if (spec.health) return request.method === 'HEAD' ? new Response(null, {headers: headers()}) : json({service: 'waterfaq-shikimori', version: VERSION, api: 'v1'});
    const cache = deps.cache ?? globalThis.caches?.default;
    // The key excludes Origin and credentials: only public, fixed upstream routes exist.
    const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(spec.key))), b => b.toString(16).padStart(2, '0')).join('');
    const key = new Request(url.origin + '/__cache/' + VERSION + '/' + hash);
    let response = spec.ttl && cache ? await cache.match(key) : null;
    const hit = !!response;
    if (!response) {
      let pending = spec.ttl ? inflight.get(key.url) : null;
      if (!pending) {
        pending = load(spec, env, deps.fetch || fetch);
        if (spec.ttl) {
          inflight.set(key.url, pending);
          pending.finally(() => inflight.delete(key.url)).catch(() => {});
        }
      }
      response = (await pending).clone();
      if (spec.ttl && cache) {
        const save = cache.put(key, response.clone()).catch(() => {});
        if (ctx.waitUntil) ctx.waitUntil(save); else await save;
      }
    }
    const out = new Response(request.method === 'HEAD' ? null : response.body, response);
    out.headers.set('X-Shikimori-Cache', hit ? 'HIT' : 'MISS');
    return out;
  } catch (error) {
    return json({error: error instanceof Fault ? error.message : 'UPSTREAM_UNAVAILABLE'}, error instanceof Fault ? error.status : 502);
  }
}
export default {fetch: handle};
