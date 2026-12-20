/**
 * Lightweight zero-dependency production server for RETCON 3x3.
 * Serves the compiled Vite SPA in dist/, /health, hardened security headers,
 * gzip compression, and the /api/image-search proxy endpoints.
 */

import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { createImageSearchHandler, resolveSearchConfig } from './imageSearch.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DIST_DIR = path.resolve(process.env.DIST_DIR || path.join(__dirname, '..', 'dist'));
const PORT = Number.parseInt(process.env.PORT || '80', 10);
const HOST = process.env.HOST || '0.0.0.0';

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: blob: https: http:; connect-src 'self' https: http: data: blob:; object-src 'none'; base-uri 'self'; frame-ancestors 'none';",
};

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

const COMPRESSIBLE_EXTS = new Set(['.html', '.js', '.mjs', '.css', '.json', '.svg', '.txt']);

const handleImageSearch = createImageSearchHandler();

async function sendStaticFile(req, res, filePath, cacheControl) {
  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  const raw = await fs.readFile(filePath);

  const acceptEncoding = String(req.headers['accept-encoding'] || '');
  const shouldGzip = COMPRESSIBLE_EXTS.has(ext) && raw.length >= 1024 && /\bgzip\b/i.test(acceptEncoding);

  const headers = {
    ...SECURITY_HEADERS,
    'Content-Type': contentType,
    'Cache-Control': cacheControl,
  };

  if (shouldGzip) {
    const compressed = zlib.gzipSync(raw);
    headers['Content-Encoding'] = 'gzip';
    headers.Vary = 'Accept-Encoding';
    headers['Content-Length'] = String(compressed.length);
    res.writeHead(200, headers);
    if (req.method === 'HEAD') {
      res.end();
    } else {
      res.end(compressed);
    }
    return;
  }

  headers['Content-Length'] = String(raw.length);
  res.writeHead(200, headers);
  if (req.method === 'HEAD') {
    res.end();
  } else {
    res.end(raw);
  }
}

async function resolveSafeDistPath(pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }

  const normalized = decoded === '/' ? '/index.html' : decoded;
  const candidate = path.resolve(DIST_DIR, `.${normalized}`);
  if (candidate !== DIST_DIR && !candidate.startsWith(`${DIST_DIR}${path.sep}`)) {
    return null;
  }

  try {
    const stat = await fs.stat(candidate);
    if (stat.isFile()) return candidate;
  } catch {
    // Fall through to SPA index fallback
  }
  return null;
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', 'http://localhost');

    if (url.pathname === '/health') {
      res.writeHead(200, {
        ...SECURITY_HEADERS,
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end('ok\n');
      return;
    }

    if (url.pathname.startsWith('/api/image-search')) {
      for (const [key, value] of Object.entries(SECURITY_HEADERS)) {
        res.setHeader(key, value);
      }
      const handled = await handleImageSearch(req, res);
      if (handled) return;
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Method Not Allowed\n');
      return;
    }

    const staticFile = await resolveSafeDistPath(url.pathname);
    if (staticFile) {
      const rel = path.relative(DIST_DIR, staticFile);
      const isImmutableAsset = rel.startsWith(`assets${path.sep}`);
      const cacheControl = isImmutableAsset
        ? 'public, max-age=31536000, immutable'
        : 'no-cache';
      await sendStaticFile(req, res, staticFile, cacheControl);
      return;
    }

    // SPA fallback
    const indexPath = path.join(DIST_DIR, 'index.html');
    await sendStaticFile(req, res, indexPath, 'no-cache');
  } catch (err) {
    console.error('Server error:', err);
    if (!res.headersSent) {
      res.writeHead(500, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
    }
    res.end('Internal Server Error\n');
  }
});

server.listen(PORT, HOST, () => {
  const searchConfig = resolveSearchConfig();
  const searchNote = searchConfig.enabled
    ? `image-search=${searchConfig.provider}`
    : 'image-search=disabled (set SERPER_API_KEY or SEARXNG_URL to enable)';
  console.log(`RETCON 3x3 listening on http://${HOST}:${PORT} (${searchNote})`);
});
