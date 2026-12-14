import type { Env } from './types';

/**
 * Serve static player assets (DeoVR bundle.js, styles.css, ...) from R2 under `assets/`.
 * Restored from the deployed worker: this file was never committed.
 */
export async function serveAsset(path: string, env: Env): Promise<Response> {
  if (path.includes('..') || path.startsWith('/')) {
    return new Response('Bad request', { status: 400 });
  }
  const key = `assets/${path}`;
  const object = await env.BUCKET.get(key);
  if (!object) {
    return new Response('Not found', { status: 404 });
  }
  return new Response(object.body, {
    status: 200,
    headers: {
      'Content-Type': contentTypeFor(path),
      'Content-Length': String(object.size),
      'Cache-Control': 'public, max-age=31536000, immutable',
    },
  });
}

function contentTypeFor(path: string): string {
  const lower = path.toLowerCase();
  if (lower.endsWith('.js')) return 'application/javascript; charset=utf-8';
  if (lower.endsWith('.css')) return 'text/css; charset=utf-8';
  if (lower.endsWith('.html')) return 'text/html; charset=utf-8';
  if (lower.endsWith('.svg')) return 'image/svg+xml';
  if (lower.endsWith('.json')) return 'application/json';
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  return 'application/octet-stream';
}
