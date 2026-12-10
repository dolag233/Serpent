import { FILE_ACCESS_GUIDANCE } from './feedback-fallback';
import { isFileUrl, mediaFromElement, resolveMediaTargetFromDragEvent } from './media-target';
import {
  DRAG_RADIAL_MENU_ENABLED_KEY,
  dragRadialMenuEnabledFromStored,
  readDragRadialMenuEnabled,
} from './preferences';
import {
  applyDragGhostThumbnail,
  encodeLocalImage,
  startRadialSaveMenu,
} from './radial-menu';
import { showSaveToast, type SaveBubbleOptions } from './save-bubble';

// 映射 background 发来的 feedbackId → 页面气泡 id，使「保存中…」原地更新为结果气泡。
const feedbackBubbleIds = new Map<string, string>();

function replayRetryRequest(retryRequest: Record<string, unknown>): void {
  const loadingId = showSaveToast('正在重试保存到 Serpent', '发送中…', { kind: 'loading' });
  chrome.runtime.sendMessage(retryRequest, (response) => {
    if (chrome.runtime.lastError || !response || typeof response !== 'object') {
      showSaveToast('重试失败', '无法连接扩展后台，请稍后再试。', {
        kind: 'error',
        replaceId: loadingId,
        onRetry: () => replayRetryRequest(retryRequest),
      });
      return;
    }
    const ok = Reflect.get(response, 'ok') === true;
    const notification = Reflect.get(response, 'notification');
    const title =
      notification && typeof notification === 'object' && typeof Reflect.get(notification, 'title') === 'string'
        ? (Reflect.get(notification, 'title') as string)
        : ok
          ? '已保存到 Serpent'
          : '无法保存到 Serpent';
    const message =
      notification && typeof notification === 'object' && typeof Reflect.get(notification, 'message') === 'string'
        ? (Reflect.get(notification, 'message') as string)
        : undefined;
    const assetId = Reflect.get(response, 'assetId');
    const targetFolderId = Reflect.get(response, 'targetFolderId');
    const retryable = Reflect.get(response, 'retryable') === true;

    showSaveToast(title, message, {
      kind: ok ? 'success' : 'error',
      replaceId: loadingId,
      ...(ok && typeof assetId === 'string' ? { assetId } : {}),
      ...(targetFolderId === null || typeof targetFolderId === 'string'
        ? { currentFolderId: targetFolderId }
        : {}),
      ...(!ok && retryable ? { onRetry: () => replayRetryRequest(retryRequest) } : {}),
    });
  });
}

// 右键菜单保存（background.ts）通过此消息把「保存中/保存结果」反馈到当前页面。
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || typeof message !== 'object') return;
  const type = Reflect.get(message, 'type');

  if (type === 'serpent-local-context-save-request') {
    void (async () => {
      const feedbackId = Reflect.get(message, 'feedbackId');
      const replaceId = typeof feedbackId === 'string' ? feedbackBubbleIds.get(feedbackId) : undefined;
      if (typeof feedbackId === 'string') feedbackBubbleIds.delete(feedbackId);

      const mediaUrl = Reflect.get(message, 'mediaUrl');
      const kind = Reflect.get(message, 'kind');
      const targetFolderId = Reflect.get(message, 'targetFolderId');
      if (kind === 'audio') {
        showSaveToast(
          '无法读取本地音频',
          '暂不支持直接保存本地 file:// 音频，请改用网页音频或系统导入。',
          { kind: 'error', ...(replaceId ? { replaceId } : {}) },
        );
        sendResponse({ ok: false });
        return;
      }
      const image = typeof mediaUrl === 'string'
        ? Array.from(document.images).find((candidate) => {
          const media = mediaFromElement(candidate);
          return media?.mediaUrl === mediaUrl && isFileUrl(media.mediaUrl);
        })
        : undefined;
      const localUpload = image && typeof mediaUrl === 'string'
        ? await encodeLocalImage(image, mediaUrl)
        : null;
      if (!localUpload) {
        showSaveToast(FILE_ACCESS_GUIDANCE.title, FILE_ACCESS_GUIDANCE.message, {
          kind: 'error',
          ...(replaceId ? { replaceId } : {}),
          action: {
            label: FILE_ACCESS_GUIDANCE.buttonLabel,
            onClick: () => {
              chrome.runtime.sendMessage({ type: 'serpent-open-extension-details' });
            },
          },
        });
        sendResponse({ ok: false });
        return;
      }
      const requestPayload: Record<string, unknown> = {
        type: 'serpent-local-save-request',
        ...localUpload,
        ...(targetFolderId === undefined ? {} : { targetFolderId }),
      };
      chrome.runtime.sendMessage(requestPayload, (response) => {
        if (chrome.runtime.lastError) {
          showSaveToast('无法保存到 Serpent', '本地图片上传失败，请点击重试。', {
            kind: 'error',
            ...(replaceId ? { replaceId } : {}),
            onRetry: () => replayRetryRequest(requestPayload),
          });
        } else {
          const ok = response && typeof response === 'object' && Reflect.get(response, 'ok') === true;
          const notification = response && typeof response === 'object'
            ? Reflect.get(response, 'notification')
            : undefined;
          const title = notification && typeof notification === 'object'
            ? (Reflect.get(notification, 'title') as string)
            : '无法保存到 Serpent';
          const msg = notification && typeof notification === 'object'
            ? (Reflect.get(notification, 'message') as string)
            : '本地图片上传失败。';
          const assetId = response && typeof response === 'object' ? Reflect.get(response, 'assetId') : undefined;
          const retryable = response && typeof response === 'object' && Reflect.get(response, 'retryable') === true;
          showSaveToast(title, msg, {
            kind: ok ? 'success' : 'error',
            ...(replaceId ? { replaceId } : {}),
            ...(ok && typeof assetId === 'string' ? { assetId } : {}),
            ...(targetFolderId === null || typeof targetFolderId === 'string'
              ? { currentFolderId: targetFolderId }
              : {}),
            ...(!ok && retryable ? { onRetry: () => replayRetryRequest(requestPayload) } : {}),
          });
        }
        sendResponse({ ok: true });
      });
    })();
    return true;
  }

  if (type !== 'serpent-save-feedback') return;
  const feedbackId = Reflect.get(message, 'feedbackId');
  const stateValue = Reflect.get(message, 'state');

  if (stateValue === 'saving') {
    const bubbleId = showSaveToast('正在保存到 Serpent', '发送中…', { kind: 'loading' });
    if (typeof feedbackId === 'string') {
      if (feedbackBubbleIds.size >= 32) {
        const oldestKey = feedbackBubbleIds.keys().next().value;
        if (oldestKey !== undefined) feedbackBubbleIds.delete(oldestKey);
      }
      feedbackBubbleIds.set(feedbackId, bubbleId);
    }
    sendResponse({ ok: true });
    return;
  }

  const replaceId = typeof feedbackId === 'string' ? feedbackBubbleIds.get(feedbackId) : undefined;
  if (typeof feedbackId === 'string') {
    feedbackBubbleIds.delete(feedbackId);
  }

  const ok = Reflect.get(message, 'ok') === true;
  const title = Reflect.get(message, 'title');
  const msg = Reflect.get(message, 'message');
  const assetId = Reflect.get(message, 'assetId');
  const targetFolderId = Reflect.get(message, 'targetFolderId');
  const retryable = Reflect.get(message, 'retryable') === true;
  const retryRequest = Reflect.get(message, 'retryRequest');
  const openFileAccessHelp = Reflect.get(message, 'openFileAccessHelp') === true;

  const options: SaveBubbleOptions = {
    kind: ok ? 'success' : 'error',
    ...(replaceId ? { replaceId } : {}),
    ...(ok && typeof assetId === 'string' ? { assetId } : {}),
    ...(targetFolderId === null || typeof targetFolderId === 'string'
      ? { currentFolderId: targetFolderId }
      : {}),
    ...(!ok && retryable && retryRequest && typeof retryRequest === 'object'
      ? { onRetry: () => replayRetryRequest(retryRequest as Record<string, unknown>) }
      : {}),
    ...(openFileAccessHelp
      ? {
          action: {
            label: FILE_ACCESS_GUIDANCE.buttonLabel,
            onClick: () => {
              chrome.runtime.sendMessage({ type: 'serpent-open-extension-details' });
            },
          },
        }
      : {}),
  };

  showSaveToast(
    typeof title === 'string' ? title : ok ? '已保存到 Serpent' : '无法保存到 Serpent',
    typeof msg === 'string' ? msg : undefined,
    options,
  );
  sendResponse({ ok: true });
});

// 右键保存走 Chrome 扩展原生 contextMenus（background.ts），不拦截页面右键，
// 避免浮层菜单替换整站原生菜单（Serpent-ak94 / 用户反馈 2026-07-26）。

// Serpent-c0ml / REQ-EXT-005：拖拽图片/视频时展开树状保存菜单（全站点生效）。
// 可在扩展设置中关闭；内容脚本侧缓存开关并监听变更，避免每次 dragstart 都读存储。
let radialMenuEnabled = true;
void readDragRadialMenuEnabled().then((enabled) => {
  radialMenuEnabled = enabled;
});
chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== 'sync') return;
  const change = changes[DRAG_RADIAL_MENU_ENABLED_KEY];
  if (change) {
    radialMenuEnabled = dragRadialMenuEnabledFromStored(change.newValue);
  }
});

// 不 preventDefault——原生拖拽照常进行，轮盘只是顺路的保存菜单。
document.addEventListener(
  'dragstart',
  (event) => {
    if (!radialMenuEnabled) return;
    const media = resolveMediaTargetFromDragEvent(document, event);
    if (!media) return;
    applyDragGhostThumbnail(event, media.sourceElement);
    void startRadialSaveMenu(event.clientX, event.clientY, media);
  },
  true,
);
