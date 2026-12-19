import { once } from 'node:events';
import type { Server } from 'node:net';

/** Reject on bind errors instead of waiting for the test timeout. */
export async function listenOnLoopback(server: Server): Promise<void> {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
}
