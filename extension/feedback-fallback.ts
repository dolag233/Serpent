/**
 * 受限页面角标降级反馈 + 本地 file:// 权限检测与引导。
 */

const RESTRICTED_PREFIXES = [
  'chrome://',
  'chrome-extension://',
  'edge://',
  'about:',
  'devtools://',
  'view-source:',
  'https://chrome.google.com/webstore',
  'https://chromewebstore.google.com',
] as const;

export const FILE_ACCESS_GUIDANCE = {
  title: '需要开启本地文件访问权限',
  message: '请在扩展详情页开启「允许访问文件网址」，刷新本地页面后重试。',
  buttonLabel: '打开扩展详情页',
} as const;

export function isRestrictedTabUrl(url: string | undefined | null): boolean {
  if (!url) return false;
  const lower = url.trim().toLowerCase();
  return RESTRICTED_PREFIXES.some((prefix) => lower.startsWith(prefix));
}

export function extensionDetailsUrl(extensionId: string | undefined): string {
  return extensionId
    ? `chrome://extensions/?id=${encodeURIComponent(extensionId)}`
    : 'chrome://extensions/';
}

export function checkFileSchemeAccess(): Promise<boolean> {
  if (
    typeof chrome === 'undefined' ||
    typeof chrome.extension?.isAllowedFileSchemeAccess !== 'function'
  ) {
    return Promise.resolve(true);
  }
  return new Promise((resolve) => {
    try {
      chrome.extension!.isAllowedFileSchemeAccess!((allowed) => {
        resolve(Boolean(allowed));
      });
    } catch {
      resolve(true);
    }
  });
}

export function openExtensionDetailsPage(): boolean {
  if (typeof chrome === 'undefined' || typeof chrome.tabs?.create !== 'function') {
    return false;
  }
  const url = extensionDetailsUrl(chrome.runtime?.id);
  try {
    chrome.tabs.create({ url }, () => {
      void chrome.runtime.lastError;
    });
    return true;
  } catch {
    return false;
  }
}

const badgeClearTimers = new Map<number | 'global', ReturnType<typeof setTimeout>>();

export function flashActionBadge(
  kind: 'saving' | 'success' | 'error',
  tabId?: number,
): void {
  if (typeof chrome === 'undefined' || typeof chrome.action?.setBadgeText !== 'function') {
    return;
  }
  const timerKey: number | 'global' = tabId !== undefined ? tabId : 'global';
  const existingTimer = badgeClearTimers.get(timerKey);
  if (existingTimer !== undefined) {
    clearTimeout(existingTimer);
    badgeClearTimers.delete(timerKey);
  }

  const text = kind === 'success' ? '✓' : kind === 'error' ? '!' : '…';
  const color = kind === 'success' ? '#16a34a' : kind === 'error' ? '#dc2626' : '#2563eb';
  const target = tabId !== undefined ? { tabId } : {};

  chrome.action.setBadgeBackgroundColor?.({ color, ...target }, () => {
    void chrome.runtime.lastError;
  });
  chrome.action.setBadgeTextColor?.({ color: '#ffffff', ...target }, () => {
    void chrome.runtime.lastError;
  });
  chrome.action.setBadgeText({ text, ...target }, () => {
    void chrome.runtime.lastError;
  });

  const clearAfterMs = kind === 'error' ? 4500 : kind === 'success' ? 3000 : 15000;
  const timer = setTimeout(() => {
    badgeClearTimers.delete(timerKey);
    chrome.action?.setBadgeText?.({ text: '', ...target }, () => {
      void chrome.runtime.lastError;
    });
  }, clearAfterMs);
  badgeClearTimers.set(timerKey, timer);
}
