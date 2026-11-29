import { z } from 'zod';

import {
  ONLINE_ASSET_KINDS,
  ONLINE_ASSET_PROVIDERS,
  ONLINE_VIDEO_STREAM_KINDS,
  onlineAssetDescriptorSchema,
} from './online-assets';

export const onlineMediaResolveRequestSchema = z.strictObject({
  type: z.literal('online-media.resolve.request'),
  requestId: z.string().min(1).max(128),
  url: z.string().min(1).max(4096),
  preferredKind: z.enum(ONLINE_ASSET_KINDS).optional(),
});

export type OnlineMediaResolveRequest = z.infer<typeof onlineMediaResolveRequestSchema>;

export const onlineMediaResolveResponseSchema = z.strictObject({
  type: z.literal('online-media.resolve.response'),
  requestId: z.string().min(1).max(128),
  result: z.discriminatedUnion('ok', [
    z.strictObject({
      ok: z.literal(true),
      kind: z.enum(ONLINE_ASSET_KINDS),
      url: z.string().min(1).max(4096),
      title: z.string().min(1).max(512),
      site: z.string().min(1).max(255),
      provider: z.enum(ONLINE_ASSET_PROVIDERS),
      description: z.string().max(4000).optional(),
      coverUrl: z.string().max(4096).optional(),
      faviconUrl: z.string().max(4096).optional(),
      streamUrl: z.string().max(4096).optional(),
      streamKind: z.enum(ONLINE_VIDEO_STREAM_KINDS).optional(),
      streamExpiresAt: z.string().max(64).optional(),
      embedUrl: z.string().max(4096).optional(),
      durationMs: z.number().int().nonnegative().nullable().optional(),
      width: z.number().int().positive().nullable().optional(),
      height: z.number().int().positive().nullable().optional(),
    }),
    z.strictObject({
      ok: z.literal(false),
      errorCode: z.string().min(1).max(64),
      reason: z.string().max(500).optional(),
    }),
  ]),
});

export type OnlineMediaResolveResponse = z.infer<typeof onlineMediaResolveResponseSchema>;

export const onlineMediaThumbnailRequestSchema = z.strictObject({
  type: z.literal('online-media.thumbnail.request'),
  requestId: z.string().min(1).max(128),
  descriptor: onlineAssetDescriptorSchema,
});

export type OnlineMediaThumbnailRequest = z.infer<typeof onlineMediaThumbnailRequestSchema>;

export const onlineMediaThumbnailResponseSchema = z.strictObject({
  type: z.literal('online-media.thumbnail.response'),
  requestId: z.string().min(1).max(128),
  result: z.discriminatedUnion('status', [
    z.strictObject({
      status: z.literal('ready'),
      imageBytes: z.instanceof(Uint8Array),
      mimeType: z.string().min(1).max(64),
      width: z.number().int().positive().optional(),
      height: z.number().int().positive().optional(),
    }),
    z.strictObject({
      status: z.literal('fallback'),
      reason: z.string().max(500).optional(),
    }),
  ]),
});

export type OnlineMediaThumbnailResponse = z.infer<typeof onlineMediaThumbnailResponseSchema>;

export const onlineMediaDownloadVideoRequestSchema = z.strictObject({
  type: z.literal('online-media.download-video.request'),
  requestId: z.string().min(1).max(128),
  url: z.string().min(1).max(4096),
  streamUrl: z.string().min(1).max(4096).optional(),
  streamKind: z.enum(ONLINE_VIDEO_STREAM_KINDS).optional(),
  provider: z.enum(ONLINE_ASSET_PROVIDERS).optional(),
  destinationPath: z.string().min(1).max(4096),
});

export type OnlineMediaDownloadVideoRequest = z.infer<typeof onlineMediaDownloadVideoRequestSchema>;

export const onlineMediaDownloadVideoResponseSchema = z.strictObject({
  type: z.literal('online-media.download-video.response'),
  requestId: z.string().min(1).max(128),
  result: z.discriminatedUnion('ok', [
    z.strictObject({
      ok: z.literal(true),
      filePath: z.string().min(1).max(4096),
      extension: z.enum(['.mp4', '.webm', '.m4v']),
      contentType: z.string().max(128),
      byteSize: z.number().int().nonnegative(),
    }),
    z.strictObject({
      ok: z.literal(false),
      errorCode: z.string().min(1).max(64),
      reason: z.string().max(500).optional(),
    }),
  ]),
});

export type OnlineMediaDownloadVideoResponse = z.infer<typeof onlineMediaDownloadVideoResponseSchema>;

export function parseOnlineMediaResolveRequest(input: unknown): OnlineMediaResolveRequest {
  return onlineMediaResolveRequestSchema.parse(input);
}

export function parseOnlineMediaResolveResponse(input: unknown): OnlineMediaResolveResponse {
  return onlineMediaResolveResponseSchema.parse(input);
}

export function parseOnlineMediaThumbnailRequest(input: unknown): OnlineMediaThumbnailRequest {
  return onlineMediaThumbnailRequestSchema.parse(input);
}

export function parseOnlineMediaThumbnailResponse(input: unknown): OnlineMediaThumbnailResponse {
  return onlineMediaThumbnailResponseSchema.parse(input);
}

export function parseOnlineMediaDownloadVideoRequest(input: unknown): OnlineMediaDownloadVideoRequest {
  return onlineMediaDownloadVideoRequestSchema.parse(input);
}

export function parseOnlineMediaDownloadVideoResponse(input: unknown): OnlineMediaDownloadVideoResponse {
  return onlineMediaDownloadVideoResponseSchema.parse(input);
}
