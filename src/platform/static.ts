import { readFile, stat } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

export async function registerWebStaticRoutes(
  app: FastifyInstance,
  webDistDir?: string
): Promise<void> {
  const distDir =
    webDistDir ??
    resolve(fileURLToPath(import.meta.url), '../../../web/dist');

  try {
    const s = await stat(join(distDir, 'index.html'));
    if (!s.isFile()) return;
  } catch {
    return;
  }

  app.get('/', async (_req, reply) => {
    const html = await readFile(join(distDir, 'index.html'));
    return reply.type('text/html; charset=utf-8').send(html);
  });

  app.get('/assets/*', async (req, reply) => {
    const rel = req.url.split('?')[0] ?? '';
    const safePath = resolve(distDir, `.${rel}`);
    if (!safePath.startsWith(distDir)) {
      return reply.status(403).send({ error: 'Forbidden' });
    }
    try {
      const data = await readFile(safePath);
      const mime = MIME_TYPES[extname(safePath)] ?? 'application/octet-stream';
      return reply
        .header('Cache-Control', 'public, max-age=31536000, immutable')
        .type(mime)
        .send(data);
    } catch {
      return reply.status(404).send({ error: 'Not found' });
    }
  });
}
