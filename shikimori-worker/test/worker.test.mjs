import test from 'node:test';
import assert from 'node:assert/strict';
import {handle, route, posterTarget} from '../src/worker.mjs';
const base = 'https://worker.test';
const request = path => new Request(base + path);
function memoryCache() {
  const entries = new Map();
  return {match: async r => entries.get(r.url)?.clone(), put: async (r, v) => { entries.set(r.url, v.clone()); }};
}
const reply = value => new Response(JSON.stringify(value), {headers: {'Content-Type': 'application/json'}});
test('catalog builds fixed GraphQL without accepting arbitrary queries', () => {
  const spec = route(new URL(base + '/v1/catalog?page=2&status=ongoing&kind=tv&genre=1&season=fall_2026'));
  assert.equal(spec.url, 'https://shikimori.io/api/graphql');
  assert.match(JSON.parse(spec.body).query, /page: 2/);
  assert.match(JSON.parse(spec.body).query, /season: "fall_2026"/);
  assert.equal(route(new URL(base + '/v1/catalog?order=random')).ttl, 0);
});
test('unknown routes, duplicate/unknown/invalid parameters and mutations never reach upstream', async () => {
  for (const path of ['/v1/users', '/v1/catalog?query=mutation', '/v1/catalog?page=1&page=2', '/v1/catalog?page=0', '/v1/catalog?limit=999', '/v1/catalog?order=name%29%7B', '/v1/catalog?kind=nope', '/v1/catalog?season=xx', '/v1/animes/0', '/v1/animes?search=', '/v1/genres?url=https://evil.test']) {
    const res = await handle(request(path), {}, {}, {fetch: () => { throw Error('must not fetch'); }});
    assert.ok([400, 404].includes(res.status), path);
  }
  const res = await handle(new Request(base + '/v1/catalog', {method: 'POST', body: 'mutation'}));
  assert.equal(res.status, 405);
});
test('poster host, path, protocol, port, credentials and query are constrained', () => {
  assert.match(posterTarget('/uploads/poster/animes/1/abc.jpeg'), /^https:\/\/shikimori.io\//);
  assert.match(posterTarget('https://shikimori.io/system/animes/original/1.jpg?1711946754'), /1711946754/);
  for (const raw of ['https://evil.test/uploads/poster/animes/1/a.jpg', 'http://shikimori.io/system/animes/original/1.jpg', 'https://shikimori.io:444/system/animes/original/1.jpg', 'https://a:b@shikimori.io/system/animes/original/1.jpg', 'https://shikimori.io/api/animes/1', 'https://shikimori.io/system/animes/original/1.jpg?url=evil', 'https://shikimori.io/system/animes/original/1.svg', 'https://shikimori.io/system/animes/original/1.jpg#x']) assert.throws(() => posterTarget(raw), raw);
});
test('CORS supports browser, null origin and originless TV clients; credentials not forwarded', async () => {
  for (const origin of [null, 'null', 'https://lampa.mx', 'http://localhost:3000']) {
    let sent;
    const req = new Request(base + '/v1/animes/1', {headers: {...(origin ? {Origin: origin} : {}), Cookie: 'secret', Authorization: 'Bearer secret'}});
    const res = await handle(req, {}, {}, {fetch: async (url, init) => { sent = init; return reply({id: 1, score: '8.75'}); }});
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('Access-Control-Allow-Origin'), '*');
    assert.equal(sent.headers.Cookie, undefined);
    assert.equal(sent.headers.Authorization, undefined);
    assert.equal(sent.redirect, 'manual');
  }
  const res = await handle(new Request(base + '/v1/catalog', {method: 'OPTIONS'}));
  assert.equal(res.status, 204);
});
test('success caches across clients; REST and GraphQL preserve response shapes', async () => {
  const cache = memoryCache(); let calls = 0;
  const deps = {cache, fetch: async () => { calls++; return reply({data: {animes: [{id: '1', score: 8.75}]}}); }};
  const a = await handle(request('/v1/catalog?page=1'), {}, {}, deps);
  assert.equal(a.status, 200);
  assert.equal((await a.json()).data.animes[0].score, 8.75);
  const b = await handle(request('/v1/catalog?page=1'), {}, {}, deps);
  assert.equal(b.headers.get('X-Shikimori-Cache'), 'HIT');
  assert.equal(calls, 1);
  const details = await handle(request('/v1/animes/1'), {}, {}, {cache, fetch: async () => reply({id: 1, studios: [{name: 'Sunrise'}]})});
  assert.equal((await details.json()).studios[0].name, 'Sunrise');
});
test('random catalog is not cached', async () => {
  const cache = memoryCache(); let calls = 0;
  for (let i = 0; i < 2; i++) await handle(request('/v1/catalog?order=random'), {}, {}, {cache, fetch: async () => { calls++; return reply({data: {animes: []}}); }});
  assert.equal(calls, 2);
});
test('concurrent requests share upstream work', async () => {
  let calls = 0;
  const deps = {fetch: async () => { calls++; await new Promise(resolve => setTimeout(resolve, 10)); return reply({id: 123}); }};
  const results = await Promise.all([handle(request('/v1/animes/123'), {}, {}, deps), handle(request('/v1/animes/123'), {}, {}, deps)]);
  assert.equal(calls, 1);
  assert.equal((await results[0].json()).id, 123);
  assert.equal((await results[1].json()).id, 123);
});
test('HTTP errors, challenges, malformed JSON, GraphQL errors and wrong shapes are never cached', async () => {
  for (const factory of [() => new Response('blocked', {status: 403}), () => new Response('slow', {status: 429}), () => new Response('redirect', {status: 302, headers: {Location: 'https://evil.test'}}), () => new Response('<html>challenge</html>', {headers: {'Content-Type': 'text/html'}}), () => new Response('bad json', {headers: {'Content-Type': 'application/json'}}), () => reply({errors: [{message: 'error'}], data: {animes: []}}), () => reply({data: {animes: null}})]) {
    let puts = 0;
    const res = await handle(request('/v1/catalog'), {}, {}, {cache: {match: async () => null, put: async () => { puts++; }}, fetch: async () => factory()});
    assert.ok(res.status >= 400);
    assert.equal(res.headers.get('Cache-Control'), 'no-store');
    assert.equal(puts, 0);
  }
});
test('rate limiting and oversized upstream response return explicit errors', async () => {
  const limiter = {limit: async () => ({success: false})};
  assert.equal((await handle(request('/health'), {REQUEST_LIMITER: limiter})).status, 429);
  assert.equal((await handle(request('/v1/animes/555'), {UPSTREAM_LIMITER: limiter})).status, 429);
  const res = await handle(request('/v1/animes/556'), {}, {}, {fetch: async () => new Response('x', {headers: {'Content-Type': 'application/json', 'Content-Length': '9999999'}})});
  assert.equal((await res.json()).error, 'UPSTREAM_TOO_LARGE');
});
test('poster proxy returns only permitted image content', async () => {
  const res = await handle(request('/v1/poster?url=' + encodeURIComponent('https://shikimori.io/uploads/poster/animes/1/a.jpeg')), {}, {}, {fetch: async () => new Response(new Uint8Array([255, 216, 255]), {headers: {'Content-Type': 'image/jpeg'}})});
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('Content-Type'), 'image/jpeg');
});
test('posters do not consume API quota and have their own rate limit', async () => {
  const req = () => request('/v1/poster?url=' + encodeURIComponent('https://shikimori.io/uploads/poster/animes/1/b.jpeg'));
  const blocked = {limit: async () => ({success: false})};
  const fetch = async () => new Response(new Uint8Array([255, 216, 255]), {headers: {'Content-Type': 'image/jpeg'}});
  assert.equal((await handle(req(), {UPSTREAM_LIMITER: blocked}, {}, {fetch})).status, 200);
  assert.equal((await handle(req(), {POSTER_LIMITER: blocked}, {}, {fetch})).status, 429);
});
