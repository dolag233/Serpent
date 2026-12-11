import type { AiProgressEvent } from '../../shared/protocol/responses';

function mergeChangedJobs(
  previous: AiProgressEvent['changedJobs'],
  next: AiProgressEvent['changedJobs'],
): AiProgressEvent['changedJobs'] {
  if (!previous?.length) return next;
  if (!next?.length) return previous;
  const byId = new Map(previous.map((job) => [job.jobId, job]));
  for (const job of next) byId.set(job.jobId, job);
  return [...byId.values()].slice(-512);
}

/** Keeps the latest queue snapshot while limiting each library to one event/s. */
export class AiProgressThrottler {
  readonly #lastSentAt = new Map<string, number>();
  readonly #pending = new Map<string, AiProgressEvent>();
  readonly #timers = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(
    private readonly emit: (event: AiProgressEvent) => void,
    private readonly intervalMs = 1_000,
  ) {}

  publish(event: AiProgressEvent): void {
    const now = Date.now();
    if (event.queued === 0 && event.running === 0) {
      const pending = this.#pending.get(event.libraryId);
      const timer = this.#timers.get(event.libraryId);
      if (timer !== undefined) {
        clearTimeout(timer);
        this.#timers.delete(event.libraryId);
      }
      this.#pending.delete(event.libraryId);
      const changedJobs = mergeChangedJobs(pending?.changedJobs, event.changedJobs);
      this.emitNow(
        {
          ...event,
          ...(changedJobs?.length ? { changedJobs } : {}),
        },
        now,
      );
      return;
    }

    const lastSentAt = this.#lastSentAt.get(event.libraryId);
    if (lastSentAt === undefined || (now - lastSentAt >= this.intervalMs && !this.#timers.has(event.libraryId))) {
      this.emitNow(event, now);
      return;
    }

    const pending = this.#pending.get(event.libraryId);
    const changedJobs = mergeChangedJobs(pending?.changedJobs, event.changedJobs);
    this.#pending.set(event.libraryId, {
      ...event,
      ...(changedJobs?.length ? { changedJobs } : {}),
    });
    if (this.#timers.has(event.libraryId)) return;
    const remaining = Math.max(0, this.intervalMs - (now - lastSentAt));
    const timer = setTimeout(() => {
      this.#timers.delete(event.libraryId);
      const waiting = this.#pending.get(event.libraryId);
      if (!waiting) return;
      this.#pending.delete(event.libraryId);
      this.emitNow(waiting, Date.now());
    }, remaining);
    timer.unref?.();
    this.#timers.set(event.libraryId, timer);
  }

  clearAll(): void {
    for (const timer of this.#timers.values()) clearTimeout(timer);
    this.#timers.clear();
    this.#pending.clear();
    this.#lastSentAt.clear();
  }

  private emitNow(event: AiProgressEvent, now: number): void {
    this.#lastSentAt.set(event.libraryId, now);
    this.emit(event);
  }
}
