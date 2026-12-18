interface ActiveAiBatch {
  libraryId: string;
  controller: AbortController;
  settled: Promise<void>;
  finish: () => void;
}

export class AiJobAbortRegistry {
  private readonly active = new Map<string, { libraryId: string; controller: AbortController }>();
  private readonly activeBatches = new Map<string, ActiveAiBatch>();

  register(libraryId: string, jobId: string): AbortController {
    const controller = new AbortController();
    this.active.set(jobId, { libraryId, controller });
    return controller;
  }

  unregister(jobId: string): void {
    this.active.delete(jobId);
  }

  /**
   * Track an `ai.process-queue` batch so library close, replacement open,
   * global shutdown, or library-wide cancel/pause stops every lane from
   * claiming subsequent jobs and allows lifecycle boundaries to await drain
   * before touching SQLite backup/checkpoint/close.
   */
  registerBatch(
    libraryId: string,
    requestId: string,
    controller = new AbortController(),
  ): { controller: AbortController; finish: () => void } {
    const existing = this.activeBatches.get(requestId);
    if (existing) {
      existing.controller.abort();
      existing.finish();
    }
    let resolveSettled!: () => void;
    const settled = new Promise<void>((resolve) => {
      resolveSettled = resolve;
    });
    let finished = false;
    const finish = (): void => {
      if (finished) return;
      finished = true;
      if (this.activeBatches.get(requestId)?.controller === controller) {
        this.activeBatches.delete(requestId);
      }
      resolveSettled();
    };
    this.activeBatches.set(requestId, {
      libraryId,
      controller,
      settled,
      finish,
    });
    return { controller, finish };
  }

  abort(libraryId: string, jobIds?: string[]): void {
    const selected = jobIds ? new Set(jobIds) : undefined;
    if (!selected) {
      for (const batch of this.activeBatches.values()) {
        if (batch.libraryId === libraryId) {
          batch.controller.abort();
        }
      }
    }
    for (const [jobId, active] of this.active) {
      if (active.libraryId !== libraryId || (selected && !selected.has(jobId))) continue;
      active.controller.abort();
    }
  }

  abortAll(): void {
    for (const batch of this.activeBatches.values()) {
      batch.controller.abort();
    }
    for (const active of this.active.values()) active.controller.abort();
    this.active.clear();
  }

  async drain(libraryId?: string, timeoutMs = 1_500): Promise<void> {
    const pending = [...this.activeBatches.values()]
      .filter((batch) => libraryId === undefined || batch.libraryId === libraryId)
      .map((batch) => batch.settled);
    if (pending.length === 0) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        Promise.allSettled(pending).then(() => undefined),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, Math.max(0, timeoutMs));
          timer.unref?.();
        }),
      ]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }
}
