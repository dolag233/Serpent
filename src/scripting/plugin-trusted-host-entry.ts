import { createPluginTrustedHostHandler } from './plugin-trusted-host';

const parentPort = process.parentPort;
if (parentPort === undefined) {
  throw new Error('The Trusted Plugin Host Utility must be started by Electron Main.');
}
// Catch unhandled async rejections/errors inside the utility process so faulty
// plugin callbacks are logged cleanly instead of crashing unpredictably.
process.on('unhandledRejection', (reason) => {
  const detail = reason instanceof Error ? (reason.stack ?? reason.message) : String(reason);
  process.stderr.write(`[plugin-trusted-host] unhandledRejection: ${detail}\n`);
});
process.on('uncaughtException', (error) => {
  const detail = error instanceof Error ? (error.stack ?? error.message) : String(error);
  process.stderr.write(`[plugin-trusted-host] uncaughtException: ${detail}\n`);
});

const processLifetime = setInterval(() => {}, 60 * 60_000);
const handler = createPluginTrustedHostHandler({
  postMessage: (message) => parentPort.postMessage(message),
});
parentPort.on('message', (event) => {
  try {
    handler.handle(event.data);
  } catch (error) {
    const detail = error instanceof Error ? (error.stack ?? error.message) : String(error);
    process.stderr.write(`[plugin-trusted-host] message handler error: ${detail}\n`);
  }
});
setImmediate(() => parentPort.postMessage({ type: 'plugin-trusted.ready' }));
process.once('exit', () => {
  clearInterval(processLifetime);
  handler.dispose();
});
