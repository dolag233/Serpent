import { describe, expect, it } from 'vitest';

import { createScriptRuntimeUtilityHandler } from '../../src/scripting/script-runtime-utility';
import type { ScriptRuntimeChildMessage } from '../../src/shared/script-runtime-utility-protocol';

async function waitForMessage(
  messages: readonly ScriptRuntimeChildMessage[],
  predicate: (message: ScriptRuntimeChildMessage) => boolean,
): Promise<ScriptRuntimeChildMessage> {
  const deadline = Date.now() + 1_000;
  while (Date.now() < deadline) {
    const message = messages.find(predicate);
    if (message !== undefined) return message;
    await new Promise<void>((resolve) => setTimeout(resolve, 1));
  }
  throw new Error('Timed out waiting for the Script Runtime Utility message.');
}

describe('Script Runtime Utility handler', () => {
  it('runs QuickJS in the utility contract and proxies only declared automation commands', async () => {
    const messages: ScriptRuntimeChildMessage[] = [];
    const handler = createScriptRuntimeUtilityHandler({ postMessage: (message) => messages.push(message) });
    handler.handle({
      type: 'script-runtime.run',
      executionId: 'execution-a',
      source: `
        const page = await serpent.assets.search({ query: 'Ser', limit: 2 });
        return page.items.map((asset) => asset.name);
      `,
    });

    const hostCommand = await waitForMessage(messages, (message) => message.type === 'script-runtime.host-command');
    if (hostCommand.type !== 'script-runtime.host-command') throw new Error('Expected a host command.');
    expect(hostCommand).toMatchObject({
      executionId: 'execution-a',
      commandId: 'asset.search',
      input: { query: 'Ser', limit: 2 },
    });
    handler.handle({
      type: 'script-runtime.host-result',
      executionId: hostCommand.executionId,
      requestId: hostCommand.requestId,
      ok: true,
      result: {
        items: [{ assetId: 'asset-a', displayName: 'Ser-reference.png', rating: 0, favorite: false, locationKind: 'managed' }],
        total: 1,
        offset: 0,
        limit: 2,
        hasMore: false,
      },
    });
    const completed = await waitForMessage(messages, (message) => message.type === 'script-runtime.completed');
    expect(completed).toMatchObject({
      executionId: 'execution-a',
      value: ['Ser-reference.png'],
    });
    handler.dispose();
  });

  it('cancels an awaiting host call without accepting a late host result', async () => {
    const messages: ScriptRuntimeChildMessage[] = [];
    const handler = createScriptRuntimeUtilityHandler({ postMessage: (message) => messages.push(message) });
    handler.handle({
      type: 'script-runtime.run',
      executionId: 'execution-b',
      source: `return await serpent.assets.search({ query: 'wait' });`,
    });
    const hostCommand = await waitForMessage(messages, (message) => message.type === 'script-runtime.host-command');
    if (hostCommand.type !== 'script-runtime.host-command') throw new Error('Expected a host command.');
    handler.handle({ type: 'script-runtime.abort', executionId: 'execution-b' });
    handler.handle({
      type: 'script-runtime.host-result',
      executionId: hostCommand.executionId,
      requestId: hostCommand.requestId,
      ok: true,
      result: { items: [], total: 0, offset: 0, limit: 50, hasMore: false },
    });
    const failed = await waitForMessage(messages, (message) => message.type === 'script-runtime.failed');
    expect(failed).toMatchObject({ executionId: 'execution-b', code: 'CANCELLED' });
    handler.dispose();
  });

  it('makes the stable Host error code available to script catch handlers', async () => {
    const messages: ScriptRuntimeChildMessage[] = [];
    const handler = createScriptRuntimeUtilityHandler({ postMessage: (message) => messages.push(message) });
    handler.handle({
      type: 'script-runtime.run',
      executionId: 'execution-catch-error',
      source: `
        try {
          await serpent.assets.search({ query: null });
          return 'unexpected success';
        } catch (error) {
          return { code: error.code, message: error.message };
        }
      `,
    });
    const hostCommand = await waitForMessage(messages, (message) => message.type === 'script-runtime.host-command');
    if (hostCommand.type !== 'script-runtime.host-command') throw new Error('Expected a host command.');
    handler.handle({
      type: 'script-runtime.host-result',
      executionId: hostCommand.executionId,
      requestId: hostCommand.requestId,
      ok: false,
      error: {
        code: 'AUTOMATION_CAPABILITY_DENIED',
        message: 'The automation execution has not been granted the required capability.',
      },
    });
    const completed = await waitForMessage(messages, (message) => message.type === 'script-runtime.completed');
    expect(completed).toMatchObject({
      executionId: 'execution-catch-error',
      value: {
        code: 'AUTOMATION_CAPABILITY_DENIED',
        message: 'The automation execution has not been granted the required capability.',
      },
    });
    handler.dispose();
  });

  it('injects serpent.context as a deep-frozen read-only object and defaults to manual trigger', async () => {
    const messages: ScriptRuntimeChildMessage[] = [];
    const handler = createScriptRuntimeUtilityHandler({ postMessage: (message) => messages.push(message) });
    const libraryId = '11111111-1111-4111-8111-111111111111';
    const eventId = '22222222-2222-4222-8222-222222222222';
    const assetId = '33333333-3333-4333-8333-333333333333';

    handler.handle({
      type: 'script-runtime.run',
      executionId: 'execution-context-event',
      context: {
        trigger: 'event',
        libraryId,
        event: {
          kind: 'asset.imported',
          eventId,
          source: 'extension',
          assetIds: [assetId],
        },
      },
      source: `
        const ctx = serpent.context;
        const frozen = Object.isFrozen(ctx) && Object.isFrozen(ctx.event) && Object.isFrozen(ctx.event.assetIds);
        let mutated = false;
        try {
          (ctx as { trigger: string }).trigger = 'manual';
          mutated = ctx.trigger === 'manual';
        } catch {
          mutated = false;
        }
        let pushed = false;
        try {
          (ctx.event!.assetIds as string[]).push('other');
          pushed = true;
        } catch {
          pushed = false;
        }
        return {
          trigger: ctx.trigger,
          libraryId: ctx.libraryId,
          source: ctx.event?.source,
          assetIds: ctx.event?.assetIds,
          frozen,
          mutated,
          pushed,
        };
      `,
    });

    const completed = await waitForMessage(messages, (message) => message.type === 'script-runtime.completed');
    expect(completed).toMatchObject({
      executionId: 'execution-context-event',
      value: {
        trigger: 'event',
        libraryId,
        source: 'extension',
        assetIds: [assetId],
        frozen: true,
        mutated: false,
        pushed: false,
      },
    });
    handler.dispose();

    const defaultMessages: ScriptRuntimeChildMessage[] = [];
    const defaultHandler = createScriptRuntimeUtilityHandler({ postMessage: (message) => defaultMessages.push(message) });
    defaultHandler.handle({
      type: 'script-runtime.run',
      executionId: 'execution-context-default',
      source: `return serpent.context;`,
    });
    const defaultCompleted = await waitForMessage(defaultMessages, (message) => message.type === 'script-runtime.completed');
    expect(defaultCompleted).toMatchObject({
      executionId: 'execution-context-default',
      value: { trigger: 'manual', libraryId: null },
    });
    defaultHandler.dispose();
  });
});
