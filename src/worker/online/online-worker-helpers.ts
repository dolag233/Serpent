import {
  classifyOnlineUrl,
  onlineExtensionForKind,
  parseInternetShortcutFile,
  serializeOnlineAssetDescriptor,
  type OnlineAssetDescriptor,
} from '../../shared/online-assets';

function buildOnlineFallbackCoverSvg(): string {
  // Minimal solid canvas + centered browser icon matching the native app grid card aesthetic.
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="360" viewBox="0 0 512 360">`,
    `<rect width="512" height="360" fill="#21262e"/>`,
    `<g fill="none" stroke="#687282" stroke-width="4" stroke-linecap="round" stroke-linejoin="round">`,
    `<rect x="196" y="136" width="120" height="88" rx="14"/>`,
    `<line x1="196" y1="164" x2="316" y2="164"/>`,
    `</g>`,
    `<circle cx="216" cy="150" r="4" fill="#9ca3af"/>`,
    `<circle cx="230" cy="150" r="4" fill="#9ca3af"/>`,
    `</svg>`,
  ].join('');
}

export interface RenderedOnlineThumbnail {
  buffer: Buffer;
  width: number;
  height: number;
  fromFallback: boolean;
}

export async function renderOnlineThumbnailJpeg(input: {
  descriptor: OnlineAssetDescriptor;
  imageBytes?: Uint8Array;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  sharp: any;
}): Promise<RenderedOnlineThumbnail> {
  if (input.imageBytes && input.imageBytes.byteLength > 0) {
    try {
      const rendered = await input.sharp(Buffer.from(input.imageBytes))
        .rotate()
        .toColourspace('srgb')
        .resize({ width: 512, height: 512, fit: 'inside', withoutEnlargement: true })
        .jpeg({ quality: 78 })
        .toBuffer({ resolveWithObject: true });
      if (rendered?.data?.byteLength > 0 && rendered.info?.width > 0 && rendered.info?.height > 0) {
        return {
          buffer: rendered.data as Buffer,
          width: rendered.info.width as number,
          height: rendered.info.height as number,
          fromFallback: false,
        };
      }
    } catch {
      // Fall back to generated card cover when fetched cover fails image decode.
    }
  }

  const svg = Buffer.from(buildOnlineFallbackCoverSvg(), 'utf-8');
  const fallback = await input.sharp(svg)
    .toColourspace('srgb')
    .jpeg({ quality: 80 })
    .toBuffer({ resolveWithObject: true });
  return {
    buffer: fallback.data as Buffer,
    width: fallback.info?.width ?? 512,
    height: fallback.info?.height ?? 360,
    fromFallback: true,
  };
}

export function convertShortcutBufferToOnlineDescriptor(
  filename: string,
  content: Buffer,
): {
  descriptor: OnlineAssetDescriptor;
  extension: string;
  serializedJson: string;
  sourcePageUrl: string;
} | null {
  const parsed = parseInternetShortcutFile(filename, content.toString('utf-8'));
  if (!parsed) return null;
  const classified = classifyOnlineUrl(parsed.url);
  if (!classified) return null;
  const descriptor: OnlineAssetDescriptor = {
    version: 1,
    kind: classified.kind,
    url: classified.normalizedUrl,
    title: parsed.title || classified.suggestedTitle,
    site: classified.site,
    ...(classified.streamUrl ? { streamUrl: classified.streamUrl } : {}),
    ...(classified.streamKind ? { streamKind: classified.streamKind } : {}),
    ...(classified.embedUrl ? { embedUrl: classified.embedUrl } : {}),
    ...(classified.fallbackCoverUrl ? { coverUrl: classified.fallbackCoverUrl } : {}),
    provider: classified.provider,
    capturedAt: new Date().toISOString(),
  };
  return {
    descriptor,
    extension: onlineExtensionForKind(descriptor.kind),
    serializedJson: serializeOnlineAssetDescriptor(descriptor),
    sourcePageUrl: descriptor.url,
  };
}
