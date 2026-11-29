import { z } from 'zod';

import { proxyModeSchema, proxyProtocolSchema } from './network-settings';

export const networkProxyConfigureMessageSchema = z.strictObject({
  type: z.literal('network.proxy.configure'),
  config: z.strictObject({
    mode: proxyModeSchema,
    protocol: proxyProtocolSchema,
    host: z.string().max(255),
    port: z.number().int().min(1).max(65535).nullable(),
    username: z.string().max(255),
    password: z.string().max(1024),
    bypassList: z.array(z.string().min(1).max(255)).max(128),
    bypassWebdavSync: z.boolean(),
  }),
});

export type NetworkProxyConfigureMessage = z.infer<typeof networkProxyConfigureMessageSchema>;

export const networkResolveProxyRequestSchema = z.strictObject({
  type: z.literal('network.resolve-proxy.request'),
  requestId: z.string().min(1).max(128),
  url: z.string().min(1).max(4096),
});

export type NetworkResolveProxyRequest = z.infer<typeof networkResolveProxyRequestSchema>;

export const networkResolveProxyResponseSchema = z.strictObject({
  type: z.literal('network.resolve-proxy.response'),
  requestId: z.string().min(1).max(128),
  proxyString: z.string().max(1024),
});

export type NetworkResolveProxyResponse = z.infer<typeof networkResolveProxyResponseSchema>;

export function parseNetworkProxyConfigureMessage(input: unknown): NetworkProxyConfigureMessage {
  return networkProxyConfigureMessageSchema.parse(input);
}

export function parseNetworkResolveProxyRequest(input: unknown): NetworkResolveProxyRequest {
  return networkResolveProxyRequestSchema.parse(input);
}

export function parseNetworkResolveProxyResponse(input: unknown): NetworkResolveProxyResponse {
  return networkResolveProxyResponseSchema.parse(input);
}
