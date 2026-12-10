/**
 * Toast notification state machine for the workspace notice stack, plus a
 * blocking fatal channel (Serpent-99lv).
 *
 * Severities: info(notice) < warning < error < fatal.
 * - Toast channels (`notice` / `warning` / `error`) retain each message until
 *   it expires or is dismissed. The renderer presents the retained entries as
 *   a vertical stack, so a new notice cannot cover an older one.
 * - Undo protection: any active toast with an Undo action (`historyEntryId` or
 *   `onUndo`) is protected from being evicted by routine info/success toasts or
 *   `setNotice(null)` channel clears until its timer expires or the user acts.
 * - Actionable toasts: error, warning, and long-task completion toasts can
 *   carry primary/secondary action buttons (e.g., 「查看详情」 / 「重试」).
 * - Fatal is a blocking modal (not a dismissable toast). Lower toast setters
 *   never clear or hide an active fatal; only `setFatal(null)` dismisses it.
 *
 * Pure controller with no React dependency; the renderer binds it through
 * `useToastNotifications`.
 */

export type ToastKind = "notice" | "warning" | "error";

/** Full severity ladder including the blocking fatal modal channel. */
export type ToastSeverity = "info" | "warning" | "error" | "fatal";

export const TOAST_SEVERITY_RANK: Record<ToastSeverity, number> = {
  info: 1,
  warning: 2,
  error: 3,
  fatal: 4,
};

export interface ToastAction {
  readonly label: string;
  readonly kind?: "details" | "retry" | "custom";
  readonly onAction: () => void;
}

export type ToastNoticeOptions = ToastOptions;

export interface ToastOptions {
  readonly historyEntryId?: string;
  /** Custom undo callback (e.g. batch sidebar delete undo). */
  readonly onUndo?: () => void | Promise<void>;
  /** Optional custom undo button label. */
  readonly undoLabel?: string;
  /** Primary actionable button (e.g. 「查看详情」 / 「重试」). */
  readonly action?: ToastAction;
  /** Secondary actionable button (e.g. 「查看详情」 alongside 「重试」). */
  readonly secondaryAction?: ToastAction;
  /** Override auto-dismiss duration in ms. */
  readonly durationMs?: number;
  /** Short-lived undo handle for the import that produced this notice. */
  readonly importUndoToken?: string;
}

export interface ToastMessage {
  kind: ToastKind;
  text: string;
  /**
   * The reversible operation that produced this notice, when there is one.
   * Keeping the id on the notice makes the inline Undo action race-safe: it
   * must never guess from a possibly stale history snapshot.
   */
  historyEntryId?: string;
  /** Short-lived undo handle for the import that produced this notice. */
  importUndoToken?: string;
  /** Custom undo handler for reversible operations without a single historyEntryId. */
  onUndo?: () => void | Promise<void>;
  undoLabel?: string;
  /** Actionable buttons on error or long-task completion toasts. */
  action?: ToastAction;
  secondaryAction?: ToastAction;
}

export interface ToastStackMessage extends ToastMessage {
  id: number;
  closing: boolean;
}

export interface ToastSnapshot {
  error: string | null;
  warning: string | null;
  notice: string | null;
  /** Blocking modal body; null when no fatal alert is open. */
  fatal: string | null;
  /** Highest-severity non-closing message, kept for legacy controller callers. */
  rendered: ToastMessage | null;
  /** All notice entries, including entries currently fading out. */
  renderedStack: readonly ToastStackMessage[];
  closing: boolean;
  closingIds: readonly number[];
}

export const TOAST_NOTICE_DURATION_MS = 5_000;
export const TOAST_WARNING_DURATION_MS = 10_000;
export const TOAST_ERROR_DURATION_MS = 10_000;
export const TOAST_EXIT_DURATION_MS = 180;
/** Max concurrent non-protected routine toasts before oldest routine is trimmed. */
export const MAX_ROUTINE_TOASTS = 4;
const EXIT_FALLBACK_MARGIN_MS = 50;

type TimerId = ReturnType<typeof setTimeout>;

export function isUndoProtectedToast(
  entry: Pick<ToastMessage, "historyEntryId" | "onUndo">,
): boolean {
  return Boolean(entry.historyEntryId || entry.onUndo);
}

export interface ToastNotifications {
  getSnapshot(): ToastSnapshot;
  subscribe(listener: () => void): () => void;
  setError(text: string | null, options?: ToastOptions): void;
  setWarning(text: string | null, options?: ToastOptions): void;
  setNotice(
    text: string | null,
    historyEntryIdOrOptions?: string | ToastOptions,
    importUndoToken?: string,
  ): void;
  setFatal(text: string | null): void;
  /** Start closing the highest-severity visible toast. */
  dismissVisible(): void;
  /** Start closing one stack entry without affecting its siblings. */
  dismissToast(id: number): void;
  /** Consume the undo action and close every notice for one completed import. */
  dismissImportUndoToken(token: string): void;
  finishExit(id?: number): void;
  dispose(): void;
}

export function createToastNotifications(): ToastNotifications {
  let fatal: string | null = null;
  let entries: ToastStackMessage[] = [];
  let nextId = 1;
  let snapshot: ToastSnapshot = {
    error: null,
    warning: null,
    notice: null,
    fatal,
    rendered: null,
    renderedStack: entries,
    closing: false,
    closingIds: [],
  };
  const listeners = new Set<() => void>();
  const dismissTimers = new Map<number, TimerId>();
  const exitTimers = new Map<number, TimerId>();

  function highestMessage(
    candidates: readonly ToastStackMessage[],
  ): ToastStackMessage | null {
    let result: ToastStackMessage | null = null;
    for (const candidate of candidates) {
      if (
        result === null ||
        TOAST_SEVERITY_RANK[
          candidate.kind === "notice" ? "info" : candidate.kind
        ] >
          TOAST_SEVERITY_RANK[
            result.kind === "notice" ? "info" : result.kind
          ]
      ) {
        result = candidate;
      }
    }
    return result;
  }

  function channelText(kind: ToastKind): string | null {
    return entries.find((entry) => entry.kind === kind && !entry.closing)?.text ?? null;
  }

  function legacyRenderedMessage(): ToastMessage | null {
    const visible = entries.filter((entry) => !entry.closing);
    const candidate = highestMessage(visible.length > 0 ? visible : entries);
    return candidate
      ? {
          kind: candidate.kind,
          text: candidate.text,
          ...(candidate.historyEntryId
            ? { historyEntryId: candidate.historyEntryId }
            : {}),
          ...(candidate.importUndoToken
            ? { importUndoToken: candidate.importUndoToken }
            : {}),
          ...(candidate.onUndo ? { onUndo: candidate.onUndo } : {}),
          ...(candidate.undoLabel ? { undoLabel: candidate.undoLabel } : {}),
          ...(candidate.action ? { action: candidate.action } : {}),
          ...(candidate.secondaryAction
            ? { secondaryAction: candidate.secondaryAction }
            : {}),
        }
      : null;
  }

  function commit(): void {
    const closingIds = entries
      .filter((entry) => entry.closing)
      .map((entry) => entry.id);
    const next: ToastSnapshot = {
      error: channelText("error"),
      warning: channelText("warning"),
      notice: channelText("notice"),
      fatal,
      rendered: legacyRenderedMessage(),
      renderedStack: entries,
      closing: closingIds.length > 0,
      closingIds,
    };
    if (
      next.error === snapshot.error &&
      next.warning === snapshot.warning &&
      next.notice === snapshot.notice &&
      next.fatal === snapshot.fatal &&
      next.rendered?.kind === snapshot.rendered?.kind &&
      next.rendered?.text === snapshot.rendered?.text &&
      next.renderedStack === snapshot.renderedStack &&
      next.closing === snapshot.closing &&
      next.closingIds.length === snapshot.closingIds.length &&
      next.closingIds.every((id, index) => id === snapshot.closingIds[index])
    ) {
      return;
    }
    snapshot = next;
    for (const listener of listeners) listener();
  }

  function clearTimer(timerMap: Map<number, TimerId>, id: number): void {
    const timer = timerMap.get(id);
    if (timer !== undefined) {
      clearTimeout(timer);
      timerMap.delete(id);
    }
  }

  function startClosing(id: number): void {
    const entry = entries.find((candidate) => candidate.id === id);
    if (!entry || entry.closing) return;
    clearTimer(dismissTimers, id);
    entries = entries.map((candidate) =>
      candidate.id === id ? { ...candidate, closing: true } : candidate,
    );
    exitTimers.set(
      id,
      setTimeout(() => finishExit(id), TOAST_EXIT_DURATION_MS + EXIT_FALLBACK_MARGIN_MS),
    );
    commit();
  }

  function startClosingKind(kind: ToastKind, preserveUndoProtected: boolean): void {
    for (const entry of entries) {
      if (entry.kind !== kind) continue;
      if (preserveUndoProtected && isUndoProtectedToast(entry)) continue;
      startClosing(entry.id);
    }
  }

  function trimOverflowRoutineToasts(): void {
    const activeRoutine = entries.filter(
      (entry) =>
        !entry.closing &&
        entry.kind === "notice" &&
        !isUndoProtectedToast(entry) &&
        !entry.action &&
        !entry.secondaryAction,
    );
    if (activeRoutine.length <= MAX_ROUTINE_TOASTS) return;
    // Trim oldest routine notices (at the tail of `entries`) while never
    // touching undo-protected or actionable toasts.
    const toEvict = activeRoutine.slice(MAX_ROUTINE_TOASTS);
    for (const entry of toEvict) {
      startClosing(entry.id);
    }
  }

  function setToast(
    kind: ToastKind,
    text: string | null,
    options?: ToastOptions,
  ): void {
    if (text === null) {
      // Preserve the existing channel-reset contract while protecting active
      // undo toasts from being silently cleared by routine channel resets.
      startClosingKind(kind, kind === "notice");
      commit();
      return;
    }
    const id = nextId++;
    const defaultDuration =
      kind === "notice"
        ? TOAST_NOTICE_DURATION_MS
        : kind === "warning"
          ? TOAST_WARNING_DURATION_MS
          : TOAST_ERROR_DURATION_MS;
    const duration = options?.durationMs ?? defaultDuration;
    const newEntry: ToastStackMessage = {
      id,
      kind,
      text,
      closing: false,
      ...(options?.historyEntryId ? { historyEntryId: options.historyEntryId } : {}),
      ...(options?.importUndoToken ? { importUndoToken: options.importUndoToken } : {}),
      ...(options?.onUndo ? { onUndo: options.onUndo } : {}),
      ...(options?.undoLabel ? { undoLabel: options.undoLabel } : {}),
      ...(options?.action ? { action: options.action } : {}),
      ...(options?.secondaryAction ? { secondaryAction: options.secondaryAction } : {}),
    };
    entries = [newEntry, ...entries];
    dismissTimers.set(id, setTimeout(() => startClosing(id), duration));
    trimOverflowRoutineToasts();
    commit();
  }

  const setError = (text: string | null, options?: ToastOptions) =>
    setToast("error", text, options);
  const setWarning = (text: string | null, options?: ToastOptions) =>
    setToast("warning", text, options);
  const setNotice = (
    text: string | null,
    historyEntryIdOrOptions?: string | ToastOptions,
    importUndoToken?: string,
  ) => {
    const baseOptions: ToastOptions | undefined =
      typeof historyEntryIdOrOptions === "string"
        ? { historyEntryId: historyEntryIdOrOptions }
        : historyEntryIdOrOptions;
    const options: ToastOptions | undefined = importUndoToken
      ? { ...baseOptions, importUndoToken }
      : baseOptions;
    setToast("notice", text, options);
  };

  function setFatal(text: string | null): void {
    // Fatal never auto-dismisses; lower toast channels cannot clear it.
    fatal = text;
    commit();
  }

  function dismissVisible(): void {
    const visible = entries.filter((entry) => !entry.closing);
    const candidate = highestMessage(visible);
    if (candidate) startClosing(candidate.id);
  }

  function dismissToast(id: number): void {
    startClosing(id);
  }

  function dismissImportUndoToken(token: string): void {
    for (const entry of entries) {
      if (entry.importUndoToken === token) startClosing(entry.id);
    }
  }

  function finishExit(id?: number): void {
    const ids = id === undefined
      ? entries.filter((entry) => entry.closing).map((entry) => entry.id)
      : [id];
    if (ids.length === 0) return;
    for (const entryId of ids) {
      clearTimer(dismissTimers, entryId);
      clearTimer(exitTimers, entryId);
    }
    entries = entries.filter((entry) => !ids.includes(entry.id));
    commit();
  }

  return {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    setError,
    setWarning,
    setNotice,
    setFatal,
    dismissVisible,
    dismissToast,
    dismissImportUndoToken,
    finishExit,
    dispose() {
      for (const id of dismissTimers.keys()) clearTimer(dismissTimers, id);
      for (const id of exitTimers.keys()) clearTimer(exitTimers, id);
      listeners.clear();
    },
  };
}
