import { createPluginStandardHostHandler } from './plugin-standard-host';

const parentPort = process.parentPort;
if (parentPort === undefined) {
  throw new Error('The Plugin Standard Host Utility must be started by Electron Main.');
}
// Isolate unexpected async errors so a single faulty plugin never tears down
// the shared standard host utility process or freezes the main app.
process.on('unhandledRejection', (reason) => {
  const detail = reason instanceof Error ? (reason.stack ?? reason.message) : String(reason);
  process.stderr.write(`[plugin-standard-host] unhandledRejection: ${detail}\n`);
});
process.on('uncaughtException', (error) => {
  const detail = error instanceof Error ? (error.stack ?? error.message) : String(error);
  process.stderr.write(`[plugin-standard-host] uncaughtException: ${detail}\n`);
});

// Packaged utility processes can otherwise exit after the ready handshake when
// Electron observes no ref-counted work. Parent controls lifetime.
const processLifetime = setInterval(() => {}, 60 * 60_000);
const handler = createPluginStandardHostHandler({
  postMessage: (message) => parentPort.postMessage(message),
});
parentPort.on('message', (event) => {
  try {
    handler.handle(event.data);
  } catch (error) {
    const detail = error instanceof Error ? (error.stack ?? error.message) : String(error);
    process.stderr.write(`[plugin-standard-host] message handler error: ${detail}\n`);
  }
});
setImmediate(() => parentPort.postMessage({ type: 'plugin-runtime.ready' }));
process.once('exit', () => {
  clearInterval(processLifetime);
  handler.dispose();
});
