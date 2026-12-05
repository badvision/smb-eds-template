/**
 * webhook-sink.mjs — throwaway DEV tool: local POST sink for the
 * smart-form → Edge Relay path (see edge-relay/README.md).
 *
 * Logs every POST body it receives, keeps them in memory, and replies 200
 * `{ ok: true }` — a stand-in for the Cloudflare Edge Relay while validating
 * the submit path locally. Not part of any deployed site.
 *
 * Usage:
 *   node tools/webhook-sink.mjs [--port 9319]
 *
 * Endpoints:
 *   POST <any path>  collect + log the JSON body, reply 200
 *   GET  /received   JSON array of everything captured so far
 */

import http from 'node:http';

const argv = process.argv.slice(2);
const portIdx = argv.indexOf('--port');
const port = Number(portIdx >= 0 ? argv[portIdx + 1] : process.env.PORT || 9319);

/** @type {{ at: string, path: string, body: unknown }[]} */
const received = [];

const cors = (req, res) => {
  res.setHeader('access-control-allow-origin', req.headers.origin || '*');
  res.setHeader('access-control-allow-methods', 'POST, OPTIONS');
  res.setHeader('access-control-allow-headers',
    req.headers['access-control-request-headers'] || 'content-type');
};

const server = http.createServer((req, res) => {
  cors(req, res);

  if (req.method === 'OPTIONS') { // CORS preflight for cross-origin page → sink
    res.writeHead(204);
    res.end();
    return;
  }
  if (req.method === 'GET' && req.url === '/received') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(received, null, 2));
    return;
  }
  if (req.method === 'POST') {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let body;
      try {
        body = JSON.parse(raw);
      } catch {
        body = { _unparsed: raw };
      }
      received.push({ at: new Date().toISOString(), path: req.url, body });
      console.log(`[webhook-sink] POST ${req.url}\n${JSON.stringify(body, null, 2)}`);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    });
    return;
  }
  res.writeHead(404, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ ok: false, error: 'not found' }));
});

server.listen(port, '127.0.0.1', () => {
  console.log(`[webhook-sink] listening on http://127.0.0.1:${port} `
    + '(GET /received lists captures)');
});