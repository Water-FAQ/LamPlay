// Fails the deployment check if any public feature is unavailable.
const base = process.argv[2] || 'https://waterfaq-shikimori.waterfaq.workers.dev';
async function read(path) {
  const response = await fetch(base + path, {signal: AbortSignal.timeout(25000), headers: {Origin: 'https://lampa.mx'}});
  if (!response.ok) throw Error(path + ': HTTP ' + response.status + ' ' + (await response.text()).slice(0, 160));
  if (response.headers.get('Access-Control-Allow-Origin') !== '*') throw Error('Missing CORS');
  return response;
}
// A newly created workers.dev hostname can briefly return 404 after deploy.
let healthResponse;
for (let attempt = 0; attempt < 8; attempt++) {
  try { healthResponse = await read('/health'); break; }
  catch (error) {
    if (attempt === 7 || !String(error).includes('HTTP 404')) throw error;
    await new Promise(resolve => setTimeout(resolve, 4000));
  }
}
const health = await healthResponse.json();
if (health.service !== 'waterfaq-shikimori') throw Error('Wrong Worker');
console.log('health:', health.version);
const catalog = await (await read('/v1/catalog?limit=1&page=1')).json();
const anime = catalog.data?.animes?.[0];
if (!anime?.id || !anime.poster?.originalUrl) throw Error('Missing catalog/poster');
console.log('catalog:', anime.id, anime.name);
await new Promise(resolve => setTimeout(resolve, 1200));
const genres = await (await read('/v1/genres')).json();
if (!Array.isArray(genres) || !genres.length) throw Error('Missing genres');
console.log('genres:', genres.length);
await new Promise(resolve => setTimeout(resolve, 1200));
const details = await (await read('/v1/animes/' + anime.id)).json();
if (String(details.id) !== String(anime.id) || !Number(details.score)) throw Error('Missing anime rating');
console.log('details: rating', details.score, 'studios', details.studios?.map(s => s.name));
await new Promise(resolve => setTimeout(resolve, 1200));
const related = await (await read('/v1/animes/' + anime.id + '/related')).json();
if (!Array.isArray(related)) throw Error('Missing related');
console.log('related:', related.length);
await new Promise(resolve => setTimeout(resolve, 1200));
const search = await (await read('/v1/animes?limit=1&search=' + encodeURIComponent(anime.name))).json();
if (!Array.isArray(search) || !search.length) throw Error('Search failed');
console.log('search:', search[0].id);
const poster = await read('/v1/poster?url=' + encodeURIComponent(anime.poster.originalUrl));
if (!poster.headers.get('Content-Type')?.startsWith('image/') || (await poster.arrayBuffer()).byteLength < 100) throw Error('Poster failed');
console.log('poster: OK');
