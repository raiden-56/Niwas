// Serves the built demo (apps/web/out) on this computer the way GitHub Pages will, to check it
// before publishing:  npm run demo:serve  then open http://localhost:4173/Niwas/
//
// Pass the same --base the demo was built with (default /Niwas). PORT changes the port.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const out = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'apps', 'web', 'out');
const baseArg = process.argv.find((arg) => arg.startsWith('--base='));
const base = (baseArg ? baseArg.slice('--base='.length) : '/Niwas').replace(/\/+$/, '');
const port = Number(process.env.PORT || 4173);

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.pdf': 'application/pdf',
  '.woff2': 'font/woff2',
};

function send(response, status, file) {
  response.writeHead(status, { 'Content-Type': TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream', 'Cache-Control': 'no-store' });
  fs.createReadStream(file).pipe(response);
}

function notFound(response) {
  const page = path.join(out, '404.html');
  if (fs.existsSync(page)) send(response, 404, page);
  else response.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not found');
}

http
  .createServer((request, response) => {
    let pathname;
    try {
      pathname = decodeURIComponent(new URL(request.url ?? '/', 'http://localhost').pathname);
    } catch {
      response.writeHead(400).end();
      return;
    }
    if (pathname === base && base) {
      response.writeHead(301, { Location: `${base}/` }).end();
      return;
    }
    if (base && !pathname.startsWith(`${base}/`)) {
      response.writeHead(404, { 'Content-Type': 'text/plain' }).end(`The demo is at ${base}/`);
      return;
    }
    const file = path.join(out, pathname.slice(base.length));
    if (file !== out && !file.startsWith(out + path.sep)) {
      response.writeHead(403).end();
      return;
    }
    let stat = fs.statSync(file, { throwIfNoEntry: false });
    if (stat?.isDirectory()) {
      if (!pathname.endsWith('/')) {
        response.writeHead(301, { Location: `${pathname}/` }).end();
        return;
      }
      const index = path.join(file, 'index.html');
      stat = fs.statSync(index, { throwIfNoEntry: false });
      if (stat?.isFile()) send(response, 200, index);
      else notFound(response);
      return;
    }
    if (stat?.isFile()) send(response, 200, file);
    else notFound(response);
  })
  .listen(port, '127.0.0.1', () => console.log(`Demo: http://localhost:${port}${base}/`));
