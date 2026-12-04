import { randomUUID } from 'node:crypto';

import {
  MCP_SCRIPT_APPROVAL_PROMPT_CHANNEL,
  MCP_SCRIPT_APPROVAL_RESPOND_CHANNEL,
  mcpScriptApprovalPromptSchema,
  mcpScriptApprovalRespondSchema,
  type McpScriptApprovalPrompt,
} from '../shared/mcp-script-approval';

const DEFAULT_MCP_SCRIPT_APPROVAL_TIMEOUT_MS = 120_000;

export interface McpScriptApprovalPromptTarget {
  readonly id: number;
  isDestroyed(): boolean;
  send(channel: string, payload: McpScriptApprovalPrompt): void;
  once(event: 'destroyed', listener: () => void): void;
  removeListener(event: 'destroyed', listener: () => void): void;
}

export interface McpScriptApprovalIpcHost {
  handle(
    channel: string,
    listener: (event: { sender: { id: number } }, input?: unknown) => unknown,
  ): void;
  removeHandler(channel: string): void;
}

export interface McpScriptApprovalLogger {
  error(scope: string, error: unknown, context?: Record<string, unknown>): void;
  info?(scope: string, message: string, context?: Record<string, unknown>): void;
}

export type McpScriptApprovalRequestInput = Omit<McpScriptApprovalPrompt, 'requestId'>;

export interface RendererMcpScriptApprovalBrokerOptions {
  getTarget(): McpScriptApprovalPromptTarget | null;
  ipcMain: McpScriptApprovalIpcHost;
  logger?: McpScriptApprovalLogger;
  timeoutMs?: number;
  onShowWindow?: () => void;
}

interface PendingPrompt {
  payload: McpScriptApprovalPrompt;
  signal?: AbortSignal;
  onQueueAbort?: () => void;
  resolve: (approved: boolean) => void;
}

interface ActivePrompt {
  payload: McpScriptApprovalPrompt;
  target: McpScriptApprovalPromptTarget;
  signal?: AbortSignal;
  onDestroyed: () => void;
  onAbort?: () => void;
  timer: ReturnType<typeof setTimeout>;
  resolve: (approved: boolean) => void;
}

/**
 * Asks the main renderer to show the human approval modal before an MCP client
 * runs an ad-hoc script in the QuickJS sandbox. Serializes concurrent prompts
 * and fails closed on timeout, sender mismatch, window close, abort, or disposal.
 */
export class RendererMcpScriptApprovalBroker {
  readonly #options: RendererMcpScriptApprovalBrokerOptions;
  readonly #timeoutMs: number;
  readonly #queue: PendingPrompt[] = [];
  #active: ActivePrompt | undefined;
  #disposed = false;

  public constructor(options: RendererMcpScriptApprovalBrokerOptions) {
    this.#options = options;
    this.#timeoutMs = Math.max(1, options.timeoutMs ?? DEFAULT_MCP_SCRIPT_APPROVAL_TIMEOUT_MS);
    options.ipcMain.handle(MCP_SCRIPT_APPROVAL_RESPOND_CHANNEL, (event, input) => {
      const active = this.#active;
      const parsed = mcpScriptApprovalRespondSchema.safeParse(input);
      if (
        active === undefined
        || active.target.id !== event.sender.id
        || !parsed.success
        || parsed.data.requestId !== active.payload.requestId
      ) {
        return false;
      }
      this.#finish(parsed.data.decision === 'approve');
      return true;
    });
  }

  public request(
    payloadInput: McpScriptApprovalRequestInput,
    signal?: AbortSignal,
  ): Promise<boolean> {
    if (this.#disposed || signal?.aborted) {
      return Promise.resolve(false);
    }
    const requestId = randomUUID();
    const parsed = mcpScriptApprovalPromptSchema.safeParse({ ...payloadInput, requestId });
    if (!parsed.success) {
      return Promise.resolve(false);
    }
    this.#options.logger?.info?.(
      'mcp.script-approval.prompt',
      'Queued an MCP script approval prompt.',
      {
        clientName: parsed.data.clientName,
        libraryId: parsed.data.libraryId,
        capabilityCount: parsed.data.capabilities.length,
      },
    );
    return new Promise((resolve) => {
      const pending: PendingPrompt = {
        payload: parsed.data,
        ...(signal === undefined ? {} : { signal }),
        resolve,
      };
      if (signal !== undefined) {
        const onQueueAbort = () => {
          const index = this.#queue.indexOf(pending);
          if (index >= 0) {
            this.#queue.splice(index, 1);
            pending.resolve(false);
          }
        };
        pending.onQueueAbort = onQueueAbort;
        signal.addEventListener('abort', onQueueAbort, { once: true });
      }
      this.#queue.push(pending);
      this.#pump();
    });
  }

  public dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#options.ipcMain.removeHandler(MCP_SCRIPT_APPROVAL_RESPOND_CHANNEL);
    this.#finish(false);
    while (this.#queue.length > 0) {
      const pending = this.#queue.shift();
      if (!pending) continue;
      if (pending.signal !== undefined && pending.onQueueAbort !== undefined) {
        pending.signal.removeEventListener('abort', pending.onQueueAbort);
      }
      pending.resolve(false);
    }
  }

  #pump(): void {
    if (this.#active !== undefined || this.#disposed) return;
    const next = this.#queue.shift();
    if (next === undefined) return;
    if (next.signal !== undefined && next.onQueueAbort !== undefined) {
      next.signal.removeEventListener('abort', next.onQueueAbort);
    }
    if (next.signal?.aborted) {
      next.resolve(false);
      this.#pump();
      return;
    }
    const target = this.#options.getTarget();
    if (target === null || target.isDestroyed()) {
      next.resolve(false);
      this.#pump();
      return;
    }
    const onDestroyed = () => {
      this.#finish(false);
    };
    const onAbort = next.signal === undefined
      ? undefined
      : () => {
          this.#finish(false);
        };
    const timer = setTimeout(() => {
      this.#options.logger?.info?.(
        'mcp.script-approval.timeout',
        'MCP script approval prompt timed out; failing closed.',
        { requestId: next.payload.requestId },
      );
      this.#finish(false);
    }, this.#timeoutMs);
    timer.unref?.();

    this.#active = {
      payload: next.payload,
      target,
      ...(next.signal === undefined ? {} : { signal: next.signal }),
      onDestroyed,
      ...(onAbort === undefined ? {} : { onAbort }),
      timer,
      resolve: next.resolve,
    };
    target.once('destroyed', onDestroyed);
    if (next.signal !== undefined && onAbort !== undefined) {
      next.signal.addEventListener('abort', onAbort, { once: true });
    }
    try {
      this.#options.onShowWindow?.();
      target.send(MCP_SCRIPT_APPROVAL_PROMPT_CHANNEL, next.payload);
    } catch (error) {
      this.#options.logger?.error('mcp.script-approval.prompt', error);
      this.#finish(false);
    }
  }

  #finish(approved: boolean): void {
    const active = this.#active;
    if (active === undefined) return;
    this.#active = undefined;
    clearTimeout(active.timer);
    if (!active.target.isDestroyed()) {
      active.target.removeListener('destroyed', active.onDestroyed);
    }
    if (active.signal !== undefined && active.onAbort !== undefined) {
      active.signal.removeEventListener('abort', active.onAbort);
    }
    active.resolve(approved);
    this.#pump();
  }
}
