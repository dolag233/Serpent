/**
 * 页面内保存反馈气泡：拖拽树（radial-menu.ts）与右键菜单保存（background.ts
 * → content-script.ts）共用。
 * - 自建 shadow host（pointer-events: none），仅单个 .bubble 接收点击（pointer-events: auto）。
 * - 单行紧凑胶囊布局：状态点 + 标题/摘要 + 右侧行内按钮（「撤回」或「重试」）处于同一水平行。
 * - 纵向堆叠最多 4 个并发气泡，错误气泡保留更久且优先保留不被新成功气泡顶掉。
 */

export type SaveBubbleKind = 'info' | 'loading' | 'success' | 'error';

export interface SaveBubbleAction {
  label: string;
  onClick: () => void | Promise<void>;
}

export interface SaveBubbleOptions {
  kind?: SaveBubbleKind;
  /** 若提供，则原地更新对应气泡（例如「保存中…」平滑变为成功/失败）。 */
  replaceId?: string;
  /** 覆盖默认停留时长（毫秒）。 */
  durationMs?: number;
  /** 保存成功返回的资产 ID，用于在气泡右侧同一行展示「撤回」按钮。 */
  assetId?: string;
  /** 自定义撤回回调（未提供时默认通过 chrome.runtime.sendMessage 调用后台）。 */
  onUndo?: (assetId: string) => Promise<{ ok: boolean; reason?: string }>;
  /** 可重试失败时的行内「重试」按钮回调。 */
  onRetry?: () => void | Promise<void>;
  /** 附加自定义操作按钮（如本地 file:// 权限引导「去开启权限」）。 */
  action?: SaveBubbleAction;
}

export const MAX_CONCURRENT_BUBBLES = 4;
export const SUCCESS_BUBBLE_MS = 4500;
export const ERROR_BUBBLE_MS = 6500;
export const INFO_BUBBLE_MS = 2600;
export const LOADING_BUBBLE_MS = 10000;
const LEAVE_GRACE_MS = 1500;
const EXIT_ANIMATION_MS = 180;

interface BubbleEntry {
  id: string;
  kind: SaveBubbleKind;
  el: HTMLDivElement;
  timer: number;
  exitTimer: number;
  remainingMs: number;
  startedAt: number;
  hovered: boolean;
  pinned: boolean;
}

let hostEl: HTMLDivElement | null = null;
let stackEl: HTMLDivElement | null = null;
let bubbleSeq = 0;
const entries: BubbleEntry[] = [];

const STYLE_TEXT = `
  :host { all: initial; }
  .bubble-stack {
    position: fixed;
    top: 18px;
    left: 50%;
    transform: translateX(-50%);
    z-index: 2147483647;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 8px;
    pointer-events: none;
    max-width: calc(100vw - 24px);
    box-sizing: border-box;
  }
  .bubble {
    pointer-events: auto;
    display: inline-flex;
    flex-direction: row;
    align-items: center;
    gap: 9px;
    min-height: 36px;
    max-width: min(460px, calc(100vw - 24px));
    background: rgba(24, 26, 29, 0.94);
    color: #f5f5f7;
    border: 1px solid rgba(255, 255, 255, 0.12);
    border-radius: 10px;
    padding: 6px 8px 6px 12px;
    font: 12px/1.35 system-ui, -apple-system, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.26);
    backdrop-filter: blur(12px);
    -webkit-backdrop-filter: blur(12px);
    opacity: 0;
    transform: translateY(-6px);
    transition: opacity 160ms ease, transform 160ms ease;
    box-sizing: border-box;
  }
  .bubble:not(.has-actions) {
    padding-right: 13px;
  }
  .bubble.show {
    opacity: 1;
    transform: translateY(0);
  }
  .bubble.is-success {
    border-color: rgba(134, 239, 172, 0.24);
  }
  .bubble.is-error {
    border-color: rgba(252, 165, 165, 0.3);
  }
  .dot {
    width: 7px;
    height: 7px;
    border-radius: 999px;
    flex: 0 0 7px;
    background: rgba(255, 255, 255, 0.45);
  }
  .bubble.is-success .dot { background: #4ade80; }
  .bubble.is-error .dot { background: #f87171; }
  .bubble.is-loading .dot { background: #60a5fa; }
  .bubble-text {
    display: flex;
    flex-direction: row;
    align-items: baseline;
    gap: 6px;
    min-width: 0;
    flex: 1 1 auto;
    overflow: hidden;
  }
  .title {
    font-weight: 600;
    color: #f5f5f7;
    white-space: nowrap;
    flex-shrink: 0;
  }
  .msg {
    color: rgba(245, 245, 247, 0.72);
    font-size: 11.5px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    min-width: 0;
  }
  .actions {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    flex: 0 0 auto;
    margin-left: 2px;
  }
  .btn {
    appearance: none;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    height: 24px;
    border: 1px solid rgba(255, 255, 255, 0.16);
    background: rgba(255, 255, 255, 0.09);
    color: #f3f4f6;
    border-radius: 6px;
    padding: 0 9px;
    font: 11.5px/1 inherit;
    font-weight: 500;
    white-space: nowrap;
    cursor: pointer;
    transition: background 120ms ease, border-color 120ms ease;
  }
  .btn:hover:not(:disabled) {
    background: rgba(255, 255, 255, 0.17);
    border-color: rgba(255, 255, 255, 0.28);
  }
  .btn:disabled {
    opacity: 0.52;
    cursor: default;
  }
`;

function ensureStack(): HTMLDivElement {
  if (hostEl && stackEl && hostEl.isConnected) return stackEl;
  const host = document.createElement('div');
  host.setAttribute('data-serpent-save-bubbles', 'true');
  Object.assign(host.style, {
    position: 'fixed',
    left: '0',
    top: '0',
    width: '0',
    height: '0',
    zIndex: '2147483647',
    pointerEvents: 'none',
  });
  const root = host.attachShadow({ mode: 'open' });
  const style = document.createElement('style');
  style.textContent = STYLE_TEXT;
  const stack = document.createElement('div');
  stack.className = 'bubble-stack';
  root.append(style, stack);
  document.documentElement.appendChild(host);
  hostEl = host;
  stackEl = stack;
  return stack;
}

function defaultDurationForKind(kind: SaveBubbleKind): number {
  switch (kind) {
    case 'success':
      return SUCCESS_BUBBLE_MS;
    case 'error':
      return ERROR_BUBBLE_MS;
    case 'loading':
      return LOADING_BUBBLE_MS;
    case 'info':
      return INFO_BUBBLE_MS;
  }
}

function defaultRuntimeMessage<T>(message: Record<string, unknown>): Promise<T | null> {
  if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(message, (response) => {
      if (chrome.runtime.lastError) {
        resolve(null);
        return;
      }
      resolve((response as T) ?? null);
    });
  });
}

async function defaultUndo(assetId: string): Promise<{ ok: boolean; reason?: string }> {
  const response = await defaultRuntimeMessage<{ ok?: boolean; reason?: string }>({
    type: 'serpent-undo-asset',
    assetId,
  });
  if (!response) return { ok: false, reason: '无法连接扩展后台。' };
  return { ok: response.ok === true, reason: response.reason };
}

function clearEntryTimer(entry: BubbleEntry): void {
  if (entry.timer) {
    window.clearTimeout(entry.timer);
    entry.timer = 0;
  }
  if (entry.exitTimer) {
    window.clearTimeout(entry.exitTimer);
    entry.exitTimer = 0;
  }
}

function removeEntryImmediately(entry: BubbleEntry): void {
  clearEntryTimer(entry);
  const idx = entries.indexOf(entry);
  if (idx >= 0) entries.splice(idx, 1);
  entry.el.remove();
}

function scheduleDismiss(entry: BubbleEntry, ms: number): void {
  clearEntryTimer(entry);
  entry.remainingMs = Math.max(0, ms);
  if (entry.hovered || entry.pinned) return;
  entry.startedAt = Date.now();
  entry.timer = window.setTimeout(() => {
    entry.timer = 0;
    dismissSaveBubble(entry.id);
  }, entry.remainingMs);
}

function evictIfNeeded(): void {
  while (entries.length >= MAX_CONCURRENT_BUBBLES) {
    const victim = entries.find((item) => item.kind !== 'error') ?? entries[0];
    if (!victim) break;
    removeEntryImmediately(victim);
  }
}

export function dismissSaveBubble(id: string): void {
  const entry = entries.find((item) => item.id === id);
  if (!entry) return;
  clearEntryTimer(entry);
  entry.el.classList.remove('show');
  entry.exitTimer = window.setTimeout(() => {
    entry.exitTimer = 0;
    removeEntryImmediately(entry);
  }, EXIT_ANIMATION_MS);
}

function populateBubbleContent(
  entry: BubbleEntry,
  title: string,
  message: string | undefined,
  options: SaveBubbleOptions,
): void {
  const kind = options.kind ?? 'info';
  entry.kind = kind;
  entry.pinned = false;
  entry.el.dataset.bubbleId = entry.id;
  entry.el.dataset.bubbleKind = kind;
  entry.el.replaceChildren();

  const dot = document.createElement('span');
  dot.className = 'dot';
  dot.setAttribute('aria-hidden', 'true');

  const textWrap = document.createElement('div');
  textWrap.className = 'bubble-text';
  if (message) {
    textWrap.title = `${title} ${message}`;
  } else {
    textWrap.title = title;
  }
  const titleNode = document.createElement('span');
  titleNode.className = 'title';
  titleNode.textContent = title;
  textWrap.appendChild(titleNode);
  if (message) {
    const messageNode = document.createElement('span');
    messageNode.className = 'msg';
    messageNode.textContent = message;
    textWrap.appendChild(messageNode);
  }
  entry.el.append(dot, textWrap);

  const actions = document.createElement('div');
  actions.className = 'actions';
  let hasAction = false;

  if (kind === 'success' && options.assetId) {
    const assetId = options.assetId;
    const undoBtn = document.createElement('button');
    undoBtn.type = 'button';
    undoBtn.className = 'btn';
    undoBtn.dataset.action = 'undo';
    undoBtn.textContent = '撤回';
    undoBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      undoBtn.disabled = true;
      undoBtn.textContent = '撤回中…';
      entry.pinned = true;
      clearEntryTimer(entry);
      const undoFn = options.onUndo ?? defaultUndo;
      void Promise.resolve()
        .then(() => undoFn(assetId))
        .catch(() => ({ ok: false, reason: '撤回请求异常。' }))
        .then((result) => {
          if (!entries.includes(entry)) return;
          if (result.ok) {
            populateBubbleContent(entry, '已撤回保存', '文件已移入回收站', {
              kind: 'info',
              durationMs: 2200,
            });
            scheduleDismiss(entry, 2200);
          } else {
            populateBubbleContent(entry, '撤回失败', result.reason ?? '未能撤回该文件', {
              kind: 'error',
              durationMs: ERROR_BUBBLE_MS,
            });
            scheduleDismiss(entry, ERROR_BUBBLE_MS);
          }
        });
    });
    actions.appendChild(undoBtn);
    hasAction = true;
  }

  if (kind === 'error' && options.onRetry) {
    const onRetry = options.onRetry;
    const retryBtn = document.createElement('button');
    retryBtn.type = 'button';
    retryBtn.className = 'btn';
    retryBtn.dataset.action = 'retry';
    retryBtn.textContent = '重试';
    retryBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      retryBtn.disabled = true;
      retryBtn.textContent = '重试中…';
      entry.pinned = true;
      clearEntryTimer(entry);
      void Promise.resolve()
        .then(() => onRetry())
        .catch(() => {})
        .finally(() => {
          if (entries.includes(entry) && entry.kind === 'error') {
            dismissSaveBubble(entry.id);
          }
        });
    });
    actions.appendChild(retryBtn);
    hasAction = true;
  }

  if (options.action) {
    const customAction = options.action;
    const actionBtn = document.createElement('button');
    actionBtn.type = 'button';
    actionBtn.className = 'btn';
    actionBtn.dataset.action = 'custom';
    actionBtn.textContent = customAction.label;
    actionBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      void customAction.onClick();
    });
    actions.appendChild(actionBtn);
    hasAction = true;
  }

  entry.el.className = `bubble is-${kind}${hasAction ? ' has-actions' : ''} show`;
  if (hasAction) {
    entry.el.appendChild(actions);
  }
}

function renderBubble(
  title: string,
  message?: string,
  options: SaveBubbleOptions = {},
): string {
  const stack = ensureStack();
  const kind = options.kind ?? 'info';
  const durationMs = options.durationMs ?? defaultDurationForKind(kind);

  if (options.replaceId) {
    const existing = entries.find((item) => item.id === options.replaceId);
    if (existing) {
      clearEntryTimer(existing);
      populateBubbleContent(existing, title, message, options);
      scheduleDismiss(existing, durationMs);
      return existing.id;
    }
  }

  evictIfNeeded();

  bubbleSeq += 1;
  const id = `serpent-bubble-${bubbleSeq}`;
  const el = document.createElement('div');
  const entry: BubbleEntry = {
    id,
    kind,
    el,
    timer: 0,
    exitTimer: 0,
    remainingMs: durationMs,
    startedAt: Date.now(),
    hovered: false,
    pinned: false,
  };

  el.addEventListener('mouseenter', () => {
    entry.hovered = true;
    if (entry.exitTimer) {
      clearEntryTimer(entry);
      entry.el.classList.add('show');
      entry.remainingMs = LEAVE_GRACE_MS;
    } else if (entry.timer) {
      const elapsed = Date.now() - entry.startedAt;
      entry.remainingMs = Math.max(LEAVE_GRACE_MS, entry.remainingMs - elapsed);
      clearEntryTimer(entry);
    }
  });
  el.addEventListener('mouseleave', () => {
    entry.hovered = false;
    if (!entry.pinned) {
      scheduleDismiss(entry, Math.max(entry.remainingMs, LEAVE_GRACE_MS));
    }
  });

  populateBubbleContent(entry, title, message, options);
  stack.appendChild(el);
  entries.push(entry);
  scheduleDismiss(entry, durationMs);
  return id;
}

/** 在页面反馈堆叠区显示气泡（拖拽保存等上下文）。 */
export function showSaveBubble(
  _x: number,
  _y: number,
  title: string,
  message?: string,
  options?: SaveBubbleOptions,
): string {
  return renderBubble(title, message, options);
}

/** 视口顶部居中的提示气泡（右键菜单保存等无指针坐标的上下文）。 */
export function showSaveToast(
  title: string,
  message?: string,
  options?: SaveBubbleOptions,
): string {
  return renderBubble(title, message, options);
}

/** 仅供单元测试重置内部气泡状态。 */
export function resetSaveBubblesForTests(): void {
  for (const entry of [...entries]) {
    clearEntryTimer(entry);
  }
  entries.length = 0;
  hostEl?.remove();
  hostEl = null;
  stackEl = null;
}
