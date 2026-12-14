// Mini passerelle façon Supabase pour le développement local sans Docker :
//   /rest/v1/*  → PostgREST   /auth/v1/* → GoTrue
import http from 'node:http';

const PORT = Number(process.env.GATEWAY_PORT || 54321);
const routes = [
  { prefix: '/rest/v1', target: { host: '127.0.0.1', port: Number(process.env.PGRST_PORT || 3001) } },
  { prefix: '/auth/v1', target: { host: '127.0.0.1', port: Number(process.env.GOTRUE_PORT || 9999) } },
];

const cors = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'authorization, x-client-info, apikey, content-type, prefer, range, accept-profile, content-profile, x-supabase-api-version, accept',
  'access-control-allow-methods': 'GET, POST, PATCH, PUT, DELETE, OPTIONS',
  'access-control-expose-headers': 'content-range, x-total-count',
};

http.createServer((req, res) => {
  if (req.method === 'OPTIONS') { res.writeHead(204, cors); return res.end(); }
  const route = routes.find((r) => req.url.startsWith(r.prefix));
  if (!route) { res.writeHead(404, { 'content-type': 'application/json', ...cors }); return res.end('{"message":"not available locally"}'); }
  const headers = { ...req.headers };
  delete headers.host;
  const upstream = http.request(
    { ...route.target, method: req.method, path: req.url.slice(route.prefix.length) || '/', headers },
    (up) => { res.writeHead(up.statusCode || 502, { ...up.headers, ...cors }); up.pipe(res); },
  );
  upstream.on('error', (e) => { res.writeHead(502, cors); res.end(String(e)); });
  req.pipe(upstream);
}).listen(PORT, () => console.log(`gateway on :${PORT}`));
