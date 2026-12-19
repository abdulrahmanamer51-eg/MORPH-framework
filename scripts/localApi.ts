/* Browser-like client for the local API (server on :3000), used by the browser-free scripts. */
import http from 'node:http';

/**
 * Routes fetch('/api/...') to localhost:3000 through node:http. Node's built-in fetch gives up after 300 s without
 * response headers, while a CPU-bound LLM request can legitimately take longer. The browser has no such limit.
 */
export function installLocalFetch(port = 3000): void {
  const realFetch = globalThis.fetch;
  const localFetch = (p: string, init: any = {}) =>
    new Promise<any>((resolve, reject) => {
      // agent: false = new connection per request (a pooled keep-alive socket closed by the server would fail with ECONNRESET)
      const req = http.request({ host: 'localhost', port, path: p, method: init.method || 'GET', headers: init.headers, agent: false }, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const body = Buffer.concat(chunks).toString('utf8');
          const status = res.statusCode || 0;
          resolve({ ok: status >= 200 && status < 300, status, json: async () => JSON.parse(body), text: async () => body });
        });
      });
      req.on('error', reject);
      if (init.body) req.write(init.body);
      req.end();
    });
  globalThis.fetch = ((input: any, init?: any) =>
    typeof input === 'string' && input.startsWith('/') ? localFetch(input, init) : realFetch(input, init)) as typeof fetch;
}
