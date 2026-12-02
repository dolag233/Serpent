import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';

import {
  SCRIPT_SANDBOX_PREVIEW_MAX_SOURCE_BYTES,
  utf8ByteLength,
} from '../shared/script-sandbox-limits';
import type {
  AutomationRecentScriptEntry,
  AutomationScriptFileResult,
  AutomationScriptHistoryEntry,
  AutomationScriptRuntimeFailureCode,
  SerpentAutomationScriptApi,
} from '../shared/automation-script-api';
import { Icon } from './Icons';
import { iconActionAttrs } from './icon-action-attrs';
import { catalogs, useLocale, type AppLocale } from './i18n';
import { isImeKeyboardEvent } from './ime-safe-dismiss';
import { DialogShell } from './ui/patterns';
import { Button, Select } from './ui/primitives';

type PreviewResult =
  | { kind: 'completed'; value: unknown; output: string[]; logId: string }
  | { kind: 'failed'; code: AutomationScriptRuntimeFailureCode; message: string; logId?: string }
  | null;

type SavedScript = Extract<AutomationScriptFileResult, { ok: true }>;

function formatValue(value: unknown): string {
  if (typeof value === 'bigint') return `${value}n`;
  const seen = new WeakSet<object>();
  const serialized = JSON.stringify(
    value,
    (_key, nested: unknown) => {
      if (typeof nested === 'bigint') return `${nested}n`;
      if (typeof nested === 'object' && nested !== null) {
        if (seen.has(nested)) return '[Circular]';
        seen.add(nested);
      }
      return nested;
    },
    2,
  );
  return serialized === undefined ? String(value) : serialized;
}

function errorMessageKey(code: AutomationScriptRuntimeFailureCode): string {
  return `automation.preview.errors.${code}`;
}

function translateCapability(capability: string, locale: AppLocale): string {
  const table = catalogs[locale].automation.capabilities as Record<string, string>;
  return table[capability] ?? capability;
}

export function ScriptSandboxPreviewDialog({
  open,
  onClose,
  onExecutionSettled,
  onOpenExecutionLog,
  libraryId,
  selectedAssetIds,
  automation,
}: {
  open: boolean;
  onClose(): void;
  /**
   * A script may have applied one or more writes before it returns or throws.
   * The App refreshes the active view once per settled execution instead of
   * reloading for every command/batch inside the script.
   */
  onExecutionSettled?(): void | Promise<void>;
  /** Opens the existing diagnostics surface scoped to this run's log ID. */
  onOpenExecutionLog?(logId: string): void;
  libraryId: string | null;
  selectedAssetIds?: readonly string[];
  automation: SerpentAutomationScriptApi | undefined;
}): ReactNode {
  const { locale, t } = useLocale();
  const executionIdRef = useRef<string | null>(null);
  const editorRef = useRef<HTMLTextAreaElement | null>(null);
  const onExecutionSettledRef = useRef(onExecutionSettled);

  const [drawerExpanded, setDrawerExpanded] = useState(false);
  const [drawerTab, setDrawerTab] = useState<'output' | 'history'>('output');
  const [source, setSource] = useState('');
  const [savedScript, setSavedScript] = useState<SavedScript | null>(null);
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<PreviewResult>(null);
  const [scriptFileMessage, setScriptFileMessage] = useState<string | null>(null);
  const [historyEntries, setHistoryEntries] = useState<AutomationScriptHistoryEntry[]>([]);
  const [recentScripts, setRecentScripts] = useState<AutomationRecentScriptEntry[]>([]);
  const [capabilities, setCapabilities] = useState<string[]>([]);
  const [completedExecutionId, setCompletedExecutionId] = useState<string | null>(null);
  const [undoMessage, setUndoMessage] = useState<string | null>(null);

  useEffect(() => {
    onExecutionSettledRef.current = onExecutionSettled;
  }, [onExecutionSettled]);

  const reportScriptFileResult = useCallback(
    (file: AutomationScriptFileResult): SavedScript | null => {
      if (file.ok) {
        setScriptFileMessage(null);
        return file;
      }
      setScriptFileMessage(t(`automation.preview.fileErrors.${file.code}`));
      return null;
    },
    [t],
  );

  const applyOpenedScript = useCallback((opened: SavedScript): void => {
    setSource(opened.source);
    setSavedScript(opened);
    setResult(null);
    setScriptFileMessage(null);
    setUndoMessage(null);
  }, []);

  useEffect(() => {
    if (!open || !automation) return;
    let cancelled = false;
    void automation
      .recentList()
      .then((recent) => {
        if (cancelled || !recent.ok) return;
        setRecentScripts(recent.entries);
      })
      .catch(() => {
        if (!cancelled) setRecentScripts([]);
      });
    return () => {
      cancelled = true;
    };
  }, [open, automation, savedScript]);

  useEffect(() => {
    if (!open || !libraryId || !automation) return;
    let cancelled = false;
    void automation
      .history({ libraryId, limit: 12 })
      .then((history) => {
        if (cancelled || !history.ok) return;
        setHistoryEntries(history.entries);
      })
      .catch(() => {
        if (!cancelled) setHistoryEntries([]);
      });
    return () => {
      cancelled = true;
    };
  }, [open, libraryId, automation, result]);

  if (!open) return null;

  const run = async (): Promise<void> => {
    if (running) return;
    if (source.trim() === '') {
      setResult({
        kind: 'failed',
        code: 'SOURCE_NOT_ALLOWED',
        message: t('automation.preview.emptySource'),
      });
      setDrawerTab('output');
      setDrawerExpanded(true);
      return;
    }
    if (utf8ByteLength(source) > SCRIPT_SANDBOX_PREVIEW_MAX_SOURCE_BYTES) {
      setResult({
        kind: 'failed',
        code: 'SOURCE_TOO_LARGE',
        message: t('automation.preview.errors.SOURCE_TOO_LARGE'),
      });
      setDrawerTab('output');
      setDrawerExpanded(true);
      return;
    }
    if (!automation) {
      setResult({
        kind: 'failed',
        code: 'RUNTIME_ERROR',
        message: t('automation.preview.errors.RUNTIME_ERROR'),
      });
      setDrawerTab('output');
      setDrawerExpanded(true);
      return;
    }
    setResult(null);
    setCompletedExecutionId(null);
    setUndoMessage(null);
    setScriptFileMessage(null);
    setDrawerTab('output');
    setDrawerExpanded(true);

    let started;
    try {
      started = await automation.start({
        libraryId,
        source,
        ...(savedScript === null ? {} : { scriptId: savedScript.scriptId }),
        ...(selectedAssetIds && selectedAssetIds.length > 0
          ? { selectedAssetIds: selectedAssetIds.slice(0, 500) }
          : {}),
      });
    } catch {
      setResult({
        kind: 'failed',
        code: 'RUNTIME_ERROR',
        message: t('automation.preview.errors.RUNTIME_ERROR'),
      });
      return;
    }
    if (!started.ok) {
      setCapabilities([]);
      setResult({
        kind: 'failed',
        code: 'RUNTIME_ERROR',
        message: started.error.message,
      });
      return;
    }
    executionIdRef.current = started.executionId;
    setCapabilities(started.capabilities);
    setRunning(true);
    try {
      const executed = await automation.execute({ executionId: started.executionId });
      if (!executed.ok) {
        setResult({
          kind: 'failed',
          code: executed.error.code,
          message: executed.error.message,
          logId: started.logId,
        });
      } else {
        setCompletedExecutionId(started.executionId);
        setResult({
          kind: 'completed',
          value: executed.value,
          output: executed.output,
          logId: started.logId,
        });
      }
    } catch {
      setResult({
        kind: 'failed',
        code: 'RUNTIME_ERROR',
        message: t('automation.preview.errors.RUNTIME_ERROR'),
        logId: started.logId,
      });
    } finally {
      if (executionIdRef.current === started.executionId) {
        executionIdRef.current = null;
        setRunning(false);
      }
      // A timeout, crash, or cancellation may follow an earlier write. Refresh
      // once after every terminal UtilityProcess outcome, not only success.
      void onExecutionSettledRef.current?.();
    }
  };

  const close = (): void => {
    const executionId = executionIdRef.current;
    if (executionId) void automation?.cancel({ executionId });
    onClose();
  };

  const stop = (): void => {
    const executionId = executionIdRef.current;
    if (executionId) void automation?.cancel({ executionId });
  };

  const undo = async (): Promise<void> => {
    if (!automation || !completedExecutionId) return;
    const undone = await automation.undo({ executionId: completedExecutionId });
    if (!undone.ok) {
      setUndoMessage(undone.error.message);
      return;
    }
    setCompletedExecutionId(null);
    setUndoMessage(t('automation.preview.undoDone', { count: undone.undoneCount }));
    void onExecutionSettledRef.current?.();
  };

  const refreshRecentScripts = async (): Promise<void> => {
    if (!automation) return;
    const recent = await automation.recentList();
    if (recent.ok) {
      setRecentScripts(recent.entries);
    }
  };

  const openScript = async (): Promise<void> => {
    if (!automation || running) return;
    try {
      const opened = reportScriptFileResult(await automation.open());
      if (!opened) return;
      applyOpenedScript(opened);
      await refreshRecentScripts();
    } catch {
      setScriptFileMessage(t('automation.preview.fileErrors.io-failed'));
    }
  };

  const openRecentScript = async (handle: string): Promise<void> => {
    if (!automation || running) return;
    try {
      const opened = reportScriptFileResult(await automation.openRecent({ handle }));
      if (!opened) return;
      applyOpenedScript(opened);
      await refreshRecentScripts();
    } catch {
      setScriptFileMessage(t('automation.preview.fileErrors.io-failed'));
    }
  };

  const saveScript = async (): Promise<void> => {
    if (!automation || running) return;
    if (source.trim() === '') {
      setScriptFileMessage(t('automation.preview.emptySource'));
      return;
    }
    try {
      const saved = reportScriptFileResult(await automation.save({ source }));
      if (!saved) return;
      setSource(saved.source);
      setSavedScript(saved);
      await refreshRecentScripts();
    } catch {
      setScriptFileMessage(t('automation.preview.fileErrors.io-failed'));
    }
  };

  const handleEditorKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (isImeKeyboardEvent(event)) return;
    if (
      event.key === 'Tab' &&
      !event.shiftKey &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey
    ) {
      event.preventDefault();
      const target = event.currentTarget;
      const start = target.selectionStart ?? source.length;
      const end = target.selectionEnd ?? source.length;
      const nextValue = `${source.slice(0, start)}  ${source.slice(end)}`;
      setSource(nextValue);
      setSavedScript(null);
      setScriptFileMessage(null);
      requestAnimationFrame(() => {
        if (editorRef.current) {
          editorRef.current.selectionStart = start + 2;
          editorRef.current.selectionEnd = start + 2;
        }
      });
    }
  };

  const resultLogId = result?.logId;
  const selectedCount = selectedAssetIds?.length ?? 0;
  const statusState = running ? 'running' : result?.kind ?? 'idle';

  const statusSummary = running
    ? t('automation.preview.running')
    : result?.kind === 'completed'
      ? undoMessage ?? t('automation.preview.completed')
      : result?.kind === 'failed'
        ? `${result.code}: ${result.message || t(errorMessageKey(result.code))}`
        : undoMessage ?? t('automation.preview.ready');

  return (
    <div className="dialog-backdrop" role="presentation">
      <DialogShell
        className="create-dialog script-dialog"
        contentClassName="script-dialog-content"
        dialogId="script-sandbox-preview"
        footer={
          <div className="dialog-actions">
            {!running && completedExecutionId ? (
              <Button
                className="script-dialog-undo-btn"
                onClick={() => void undo()}
                variant="secondary"
              >
                {t('automation.preview.undo')}
              </Button>
            ) : null}
            {!running && resultLogId && onOpenExecutionLog ? (
              <Button
                className="script-dialog-log-btn"
                onClick={() => onOpenExecutionLog(resultLogId)}
                variant="secondary"
              >
                {t('automation.preview.openRunLog')}
              </Button>
            ) : null}
            {running ? (
              <Button
                className="script-dialog-stop-btn"
                icon={<Icon name="stop" size={13} />}
                onClick={stop}
                variant="secondary"
              >
                {t('automation.preview.stop')}
              </Button>
            ) : (
              <Button
                className="script-dialog-run-btn"
                icon={<Icon name="play" size={13} />}
                onClick={() => void run()}
                variant="primary"
              >
                {t('automation.preview.run')}
              </Button>
            )}
          </div>
        }
        headerActions={
          <button
            className="dialog-close"
            onClick={close}
            type="button"
            {...iconActionAttrs(t('common.close'))}
          >
            <Icon name="close" size={16} />
          </button>
        }
        onKeyDown={(event) => {
          if (isImeKeyboardEvent(event)) return;
          if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
            event.preventDefault();
            void run();
          }
          if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'z') {
            const target = event.target as HTMLElement;
            const editable =
              target.isContentEditable ||
              target.tagName === 'INPUT' ||
              target.tagName === 'TEXTAREA' ||
              target.tagName === 'SELECT';
            if (!editable && completedExecutionId) {
              event.preventDefault();
              void undo();
            }
          }
        }}
        onRequestClose={close}
        title={t('automation.preview.title')}
      >
        <div className="script-dialog-meta-bar">
          <div className="script-dialog-meta-info">
            <span
              className={`script-dialog-file-name${savedScript ? '' : ' is-unsaved'}`}
              data-hover-tip={
                savedScript ? `${t('automation.preview.savedFile')}${savedScript.displayName}` : undefined
              }
            >
              {savedScript ? savedScript.displayName : t('automation.preview.unsavedDraft')}
            </span>
            <span className="script-dialog-scope">
              {selectedCount > 0
                ? t('automation.preview.scopeSelected', { count: selectedCount })
                : t('automation.preview.scopeLibrary')}
            </span>
          </div>

          <div className="script-dialog-meta-actions">
            <Button
              disabled={running}
              onClick={() => void openScript()}
              size="sm"
              variant="secondary"
            >
              {t('automation.preview.openScript')}
            </Button>
            <Button
              disabled={running}
              onClick={() => void saveScript()}
              size="sm"
              variant="secondary"
            >
              {t('automation.preview.saveScript')}
            </Button>
            {recentScripts.length > 0 ? (
              <Select
                appearance="inline"
                aria-label={t('automation.preview.recentScriptsTitle')}
                className="script-dialog-recent-trigger"
                disabled={running}
                layer="modal"
                menuClassName="script-dialog-recent-menu"
                onValueChange={(handle) => {
                  if (handle) void openRecentScript(handle);
                }}
                options={recentScripts.map((entry) => ({
                  value: entry.handle,
                  label: entry.displayName,
                }))}
                placeholder={t('automation.preview.recentScriptsTitle')}
                value=""
                wrapperClassName="script-dialog-recent-select"
              />
            ) : null}
          </div>
        </div>

        <textarea
          aria-label={t('automation.preview.sourceLabel')}
          autoCapitalize="off"
          autoCorrect="off"
          className="text-field script-dialog-editor"
          id="script-sandbox-preview-source"
          onChange={(event) => {
            setSource(event.target.value);
            setSavedScript(null);
            setScriptFileMessage(null);
          }}
          onKeyDown={handleEditorKeyDown}
          placeholder={t('automation.preview.sourcePlaceholder')}
          ref={editorRef}
          spellCheck={false}
          value={source}
        />

        <div className="script-dialog-helper-bar">
          <div className="script-dialog-helper-meta">
            <span>
              {libraryId === null
                ? t('automation.preview.unboundLibrary')
                : t('automation.preview.boundLibrary')}
            </span>
            {capabilities.length > 0 ? (
              <span
                className="script-dialog-capabilities"
                data-hover-tip={`${t('automation.preview.capabilities')}${capabilities
                  .map((cap) => translateCapability(cap, locale))
                  .join(', ')}`}
              >
                {t('automation.preview.capabilities')}
                {capabilities.length}
              </span>
            ) : null}
          </div>
          {scriptFileMessage ? (
            <span className="script-dialog-file-error" role="alert">
              {scriptFileMessage}
            </span>
          ) : null}
        </div>

        <div className="script-dialog-output">
          <div className="script-dialog-status-bar">
            <div className="script-dialog-status-left">
              <span className="script-dialog-status-dot" data-state={statusState} />
              <span className="script-dialog-status-text" title={statusSummary}>
                {statusSummary}
              </span>
            </div>

            <button
              aria-expanded={drawerExpanded}
              className="script-dialog-toggle-btn"
              onClick={() => setDrawerExpanded((prev) => !prev)}
              type="button"
            >
              {drawerExpanded
                ? t('automation.preview.hideOutput')
                : t('automation.preview.showOutput')}
            </button>
          </div>

          {drawerExpanded ? (
            <div className="script-dialog-drawer">
              <div className="script-dialog-drawer-tabs" role="tablist">
                <button
                  aria-selected={drawerTab === 'output'}
                  className={`script-dialog-drawer-tab${drawerTab === 'output' ? ' is-active' : ''}`}
                  onClick={() => setDrawerTab('output')}
                  role="tab"
                  type="button"
                >
                  {t('automation.preview.tabOutput')}
                </button>
                <button
                  aria-selected={drawerTab === 'history'}
                  className={`script-dialog-drawer-tab${drawerTab === 'history' ? ' is-active' : ''}`}
                  onClick={() => setDrawerTab('history')}
                  role="tab"
                  type="button"
                >
                  {t('automation.preview.tabHistory')} ({historyEntries.length})
                </button>
              </div>

              <div className="script-dialog-drawer-body">
                {drawerTab === 'output' ? (
                  <div
                    aria-live="polite"
                    className="script-sandbox-preview-result"
                    data-state={statusState}
                  >
                    {running ? <p>{t('automation.preview.running')}</p> : null}
                    {!running && result?.kind === 'completed' ? (
                      <>
                        <p className="script-dialog-result-title">
                          {t('automation.preview.completed')}
                        </p>
                        <pre>{formatValue(result.value)}</pre>
                        {result.output.length > 0 ? (
                          <>
                            <p className="script-dialog-result-title script-dialog-output-label">
                              {t('automation.preview.output')}
                            </p>
                            <pre>{result.output.join('\n')}</pre>
                          </>
                        ) : null}
                      </>
                    ) : null}
                    {!running && result?.kind === 'failed' ? (
                      <>
                        <p className="script-dialog-result-title">{result.code}</p>
                        <pre>{result.message || t(errorMessageKey(result.code))}</pre>
                      </>
                    ) : null}
                    {!running && !result ? <p>{t('automation.preview.ready')}</p> : null}
                  </div>
                ) : historyEntries.length === 0 ? (
                  <p className="field-help script-dialog-history-empty">
                    {t('automation.preview.historyEmpty')}
                  </p>
                ) : (
                  <ul className="script-dialog-history-list">
                    {historyEntries.map((entry) => (
                      <li key={entry.executionId}>
                        <span className="script-dialog-history-status">{entry.status}</span>
                        <span className="script-dialog-history-source">{entry.source}</span>
                        <span className="script-dialog-history-count">
                          {entry.succeededCommandCount}/{entry.commandCount}
                        </span>
                        {onOpenExecutionLog ? (
                          <Button
                            className="script-dialog-history-action"
                            onClick={() => onOpenExecutionLog(entry.logId)}
                            size="sm"
                            variant="secondary"
                          >
                            {t('automation.preview.openRunLog')}
                          </Button>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          ) : null}
        </div>
      </DialogShell>
    </div>
  );
}
