import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('./public', import.meta.url));
const catalogFile = fileURLToPath(new URL('./data/catalog.json', import.meta.url));
const types = { '.html': 'text/html', '.css': 'text/css', '.mjs': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.webp': 'image/webp', '.woff2': 'font/woff2' };
const host = process.env.HOST || '0.0.0.0';
const port = Number(process.env.PORT || 4173);

createServer(async (request, response) => {
  if (!['GET', 'HEAD'].includes(request.method)) {
    response.writeHead(405, { Allow: 'GET, HEAD' }).end();
    return;
  }
  try {
    const pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
    const isCatalog = pathname === '/data/catalog.json';
    const file = isCatalog ? catalogFile : resolve(root, `.${pathname === '/' ? '/index.html' : pathname}`);
    if ((!isCatalog && !file.startsWith(`${root}${sep}`)) || !types[extname(file)]) {
      response.writeHead(404).end();
      return;
    }
    const body = await readFile(file);
    response.writeHead(200, { 'Content-Type': `${types[extname(file)]}${['.html', '.css', '.mjs', '.json'].includes(extname(file)) ? '; charset=utf-8' : ''}`, 'Content-Length': body.length, 'Cache-Control': 'no-cache' });
    response.end(request.method === 'HEAD' ? undefined : body);
  } catch (error) {
    response.writeHead(error instanceof URIError ? 400 : 404).end();
  }
}).listen(port, host, () => console.log(`铲铲战术台 · http://localhost:${port}`));
