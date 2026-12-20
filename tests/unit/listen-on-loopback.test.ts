import { Server } from 'node:net';
import { expect, it, vi } from 'vitest';
import { listenOnLoopback } from '../helpers/listen-on-loopback';

it('propagates a rejected bind and removes the pending listening handler', async () => {
  const server = new Server();
  const error = Object.assign(new Error('bind denied'), { code: 'EPERM' });
  vi.spyOn(server, 'listen').mockImplementation(() => {
    queueMicrotask(() => server.emit('error', error));
    return server;
  });
  await expect(listenOnLoopback(server)).rejects.toBe(error);
  expect(server.listenerCount('listening')).toBe(0);
});

it('waits for the ephemeral loopback listener and releases its error handler', async () => {
  const server = new Server();
  const listen = vi.spyOn(server, 'listen').mockImplementation(() => {
    queueMicrotask(() => server.emit('listening'));
    return server;
  });
  await expect(listenOnLoopback(server)).resolves.toBeUndefined();
  expect(listen).toHaveBeenCalledWith(0, '127.0.0.1');
  expect(server.listenerCount('error')).toBe(0);
});
