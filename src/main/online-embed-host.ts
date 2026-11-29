import http from 'node:http';

import { validateOnlineHttpUrl } from '../shared/online-assets';

const ALLOWED_EMBED_RULES: ReadonlyMap<string, readonly string[]> = new Map([
  ['www.youtube.com', ['/embed/']],
  ['youtube.com', ['/embed/']],
  ['www.youtube-nocookie.com', ['/embed/']],
  ['youtube-nocookie.com', ['/embed/']],
  ['player.vimeo.com', ['/video/']],
  ['player.bilibili.com', ['/player.html']],
  ['www.tiktok.com', ['/player/v1/', '/embed/v2/']],
  ['www.dailymotion.com', ['/embed/video/']],
]);

function escapeHtmlAttr(value: string): string {
  return value
    .replace(/&/gu, '&amp;')
    .replace(/"/gu, '&quot;')
    .replace(/</gu, '&lt;')
    .replace(/>/gu, '&gt;');
}

/** Validates that a candidate embed URL belongs to a built-in video iframe host & path. */
export function validateOnlineEmbedTargetUrl(rawUrl: string): string | null {
  const safe = validateOnlineHttpUrl(rawUrl);
  if (!safe) return null;
  let parsed: URL;
  try {
    parsed = new URL(safe);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:') return null;
  const allowedPrefixes = ALLOWED_EMBED_RULES.get(parsed.hostname.toLowerCase());
  if (!allowedPrefixes) return null;
  const matched = allowedPrefixes.some((prefix) =>
    prefix === '/player.html'
      ? parsed.pathname === prefix
      : parsed.pathname.startsWith(prefix),
  );
  if (!matched) return null;
  return parsed.toString();
}

export function buildOnlineEmbedWrapperHtml(embedUrl: string): string {
  const escaped = escapeHtmlAttr(embedUrl);
  return [
    '<!doctype html>',
    '<html><head><meta charset="utf-8">',
    '<style>html,body,iframe{margin:0;padding:0;width:100%;height:100%;border:0;overflow:hidden;background:#000;display:block;}</style>',
    '</head><body>',
    `<iframe src="${escaped}" referrerpolicy="strict-origin-when-cross-origin" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share; fullscreen" allowfullscreen></iframe>`,
    '</body></html>',
  ].join('');
}

const FRAME_HOST_CSP =
  "default-src 'none'; frame-src https://www.youtube.com https://youtube.com https://www.youtube-nocookie.com https://youtube-nocookie.com https://player.vimeo.com https://player.bilibili.com https://www.tiktok.com https://www.dailymotion.com; style-src 'unsafe-inline';";

/**
 * Serves lightweight local HTTP wrapper pages containing a real `<iframe>` for embedded
 * video players (YouTube, Vimeo, Bilibili fallback). Giving `<webview>` a real loopback
 * HTTP parent frame + `strict-origin-when-cross-origin` referrer satisfies embedder
 * integrity checks (preventing YouTube Error 152-4 / 153 and anonymous watch bot walls)
 * even in packaged `file://` builds.
 */
export class OnlineEmbedHostServer {
  #server: http.Server | null = null;
  #port: number | null = null;
  #startPromise: Promise<number> | null = null;

  async #ensurePort(): Promise<number> {
    if (this.#port !== null) return this.#port;
    if (this.#startPromise) return this.#startPromise;

    this.#startPromise = new Promise<number>((resolve, reject) => {
      const server = http.createServer((req, res) => {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Method Not Allowed');
          return;
        }
        let targetSrc: string | null = null;
        try {
          const parsedReq = new URL(req.url ?? '/', 'http://127.0.0.1');
          if (parsedReq.pathname === '/embed') {
            const rawSrc = parsedReq.searchParams.get('src');
            if (rawSrc) {
              targetSrc = validateOnlineEmbedTargetUrl(rawSrc);
            }
          }
        } catch {
          targetSrc = null;
        }
        if (!targetSrc) {
          res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Invalid embed target');
          return;
        }
        const html = buildOnlineEmbedWrapperHtml(targetSrc);
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'Content-Security-Policy': FRAME_HOST_CSP,
        });
        if (req.method === 'HEAD') {
          res.end();
        } else {
          res.end(html);
        }
      });

      server.once('error', (error) => {
        this.#startPromise = null;
        reject(error);
      });
      server.listen(0, '127.0.0.1', () => {
        const address = server.address();
        if (!address || typeof address === 'string') {
          server.close();
          this.#startPromise = null;
          reject(new Error('Failed to bind local embed host port.'));
          return;
        }
        this.#server = server;
        this.#port = address.port;
        this.#startPromise = null;
        resolve(address.port);
      });
    });

    return this.#startPromise;
  }

  async resolveFrameUrl(embedUrl: string): Promise<string | null> {
    const valid = validateOnlineEmbedTargetUrl(embedUrl);
    if (!valid) return null;
    const port = await this.#ensurePort();
    return `http://127.0.0.1:${port}/embed?src=${encodeURIComponent(valid)}`;
  }

  async close(): Promise<void> {
    const server = this.#server;
    this.#server = null;
    this.#port = null;
    this.#startPromise = null;
    if (!server) return;
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections?.();
    });
  }
}
