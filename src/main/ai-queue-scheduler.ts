export interface AiQueueBatchResult {
  processed: number;
  requeued: number;
}

interface AiQueueSchedulerOptions {
  batchSize: number;
  baseRetryDelayMs: number;
  maxRetryDelayMs: number;
  retryJitterRatio?: number;
  random?: () => number;
}

interface QueueState {
  running: boolean;
  requested: boolean;
  retryRound: number;
  generation: number;
  timer?: ReturnType<typeof setTimeout>;
}

export class AiQueueScheduler {
  private readonly stateByLibrary = new Map<string, QueueState>();
  private options: AiQueueSchedulerOptions;

  constructor(
    private readonly processBatch: (libraryId: string, maxJobs: number) => Promise<AiQueueBatchResult>,
    options: AiQueueSchedulerOptions,
  ) {
    this.options = { ...options };
  }

  setRetryPolicy(policy: {
    retryBaseDelayMs: number;
    retryMaxDelayMs: number;
    retryJitterRatio: number;
  }): void {
    this.options = {
      ...this.options,
      baseRetryDelayMs: policy.retryBaseDelayMs,
      maxRetryDelayMs: policy.retryMaxDelayMs,
      retryJitterRatio: policy.retryJitterRatio,
    };
  }

  async trigger(libraryId: string): Promise<void> {
    const state = this.stateByLibrary.get(libraryId) ?? {
      running: false,
      requested: false,
      retryRound: 0,
      generation: 0,
    };
    this.stateByLibrary.set(libraryId, state);
    if (state.timer) {
      clearTimeout(state.timer);
      state.timer = undefined;
    }
    if (state.running) {
      state.requested = true;
      return;
    }

    state.running = true;
    try {
      for (;;) {
        const runGeneration = state.generation;
        state.requested = false;
        const result = await this.processBatch(libraryId, this.options.batchSize);
        if (state.generation !== runGeneration) {
          state.retryRound = 0;
          // `cancelLibrary` clears `state.requested`; if it is true now, a new
          // `trigger()` arrived after the cancellation and must run next.
          if (state.requested) continue;
          return;
        }
        if (result.requeued > 0) {
          const baseDelay = Math.min(
            this.options.baseRetryDelayMs * (2 ** state.retryRound),
            this.options.maxRetryDelayMs,
          );
          const jitter = baseDelay * (this.options.retryJitterRatio ?? 0);
          const random = this.options.random ?? Math.random;
          const delay = Math.max(
            0,
            Math.round(baseDelay + ((random() * 2) - 1) * jitter),
          );
          state.retryRound = Math.min(state.retryRound + 1, 30);
          state.timer = setTimeout(() => {
            state.timer = undefined;
            void this.trigger(libraryId);
          }, delay);
          state.timer.unref?.();
          return;
        }
        state.retryRound = 0;
        if (result.processed < this.options.batchSize && !state.requested) return;
      }
    } finally {
      state.running = false;
    }
  }

  /**
   * Cancel pending retry timers and prevent an in-flight batch loop for this
   * library from issuing follow-up batches after a library-wide cancel/pause.
   */
  cancelLibrary(libraryId: string): void {
    const state = this.stateByLibrary.get(libraryId);
    if (!state) return;
    state.generation += 1;
    state.requested = false;
    state.retryRound = 0;
    if (state.timer) {
      clearTimeout(state.timer);
      state.timer = undefined;
    }
  }

  clearAll(): void {
    for (const state of this.stateByLibrary.values()) {
      if (state.timer) clearTimeout(state.timer);
    }
    this.stateByLibrary.clear();
  }
}
