// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  FILE_ACCESS_GUIDANCE,
  checkFileSchemeAccess,
  extensionDetailsUrl,
  flashActionBadge,
  isRestrictedTabUrl,
  openExtensionDetailsPage,
} from '../../extension/feedback-fallback';
import {
  isAccidentalNonMediaDrag,
  resolveMediaTargetFromDragEvent,
  type MediaTarget,
} from '../../extension/media-target';
import {
  DRAG_ACTIVATION_THRESHOLD_PX,
  exceedsDragThreshold,
  resetRadialMenuForTests,
  startRadialSaveMenu,
} from '../../extension/radial-menu';
import {
  buildFolderTree,
  filterFolderItems,
  hitTestTree,
  measureTreePanel,
  type TreeItem,
  type TreeParentInfo,
} from '../../extension/radial-menu-model';
import {
  ERROR_BUBBLE_MS,
  MAX_CONCURRENT_BUBBLES,
  SUCCESS_BUBBLE_MS,
  resetSaveBubblesForTests,
  showSaveBubble,
  showSaveToast,
} from '../../extension/save-bubble';

function queryBubbles(): HTMLElement[] {
  const host = document.querySelector<HTMLDivElement>('[data-serpent-save-bubbles="true"]');
  if (!host?.shadowRoot) return [];
  return Array.from(host.shadowRoot.querySelectorAll<HTMLElement>('.bubble'));
}

describe('extension UX improvements', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetSaveBubblesForTests();
    resetRadialMenuForTests();
  });

  afterEach(() => {
    resetSaveBubblesForTests();
    resetRadialMenuForTests();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  describe('1. Multi-bubble vertical stacking + restricted-page badge fallback', () => {
    it('stacks up to 4 concurrent bubbles and preserves error bubbles over success bubbles', () => {
      showSaveToast('成功 1', 'ok', { kind: 'success' });
      showSaveToast('错误 A', 'boom', { kind: 'error' });
      showSaveToast('成功 2', 'ok', { kind: 'success' });
      showSaveToast('成功 3', 'ok', { kind: 'success' });
      expect(queryBubbles()).toHaveLength(MAX_CONCURRENT_BUBBLES);

      // 第 5 个气泡到达时，应优先淘汰最早的非错误气泡（成功 1），保留错误 A
      showSaveToast('成功 4', 'ok', { kind: 'success' });
      const titles = queryBubbles().map((b) => b.querySelector('.title')?.textContent);
      expect(titles).toHaveLength(MAX_CONCURRENT_BUBBLES);
      expect(titles).toContain('错误 A');
      expect(titles).not.toContain('成功 1');
    });

    it('keeps error bubbles visible longer than success bubbles', () => {
      showSaveToast('保存成功', 'ok', { kind: 'success' });
      showSaveToast('保存失败', 'err', { kind: 'error' });

      vi.advanceTimersByTime(SUCCESS_BUBBLE_MS + 220);
      const remaining = queryBubbles().map((b) => b.querySelector('.title')?.textContent);
      expect(remaining).toEqual(['保存失败']);

      vi.advanceTimersByTime(ERROR_BUBBLE_MS);
      expect(queryBubbles()).toHaveLength(0);
    });

    it('detects restricted pages and flashes action badge with auto-clear', () => {
      expect(isRestrictedTabUrl('chrome://extensions/?id=abc')).toBe(true);
      expect(isRestrictedTabUrl('https://chromewebstore.google.com/detail/xyz')).toBe(true);
      expect(isRestrictedTabUrl('https://example.com/gallery')).toBe(false);

      const setBadgeText = vi.fn();
      const setBadgeBackgroundColor = vi.fn();
      const setBadgeTextColor = vi.fn();
      vi.stubGlobal('chrome', {
        runtime: {},
        action: { setBadgeText, setBadgeBackgroundColor, setBadgeTextColor },
      });

      flashActionBadge('success', 7);
      expect(setBadgeText).toHaveBeenCalledWith(
        { text: '✓', tabId: 7 },
        expect.any(Function),
      );
      expect(setBadgeBackgroundColor).toHaveBeenCalledWith(
        { color: '#16a34a', tabId: 7 },
        expect.any(Function),
      );

      vi.advanceTimersByTime(3100);
      expect(setBadgeText).toHaveBeenLastCalledWith(
        { text: '', tabId: 7 },
        expect.any(Function),
      );
    });
  });

  describe('2 & 3. Single-row interactive success bubble (Undo only, no Change Folder) + Retryable error bubble', () => {
    it('pauses auto-dismiss on mouseenter, omits Change Folder, and wires inline Undo on the same row', async () => {
      const onUndo = vi.fn(async () => ({ ok: true }));

      showSaveBubble(200, 200, '已保存到 Serpent', '已放入「角色原画」', {
        kind: 'success',
        assetId: 'asset-99',
        onUndo,
      });

      const bubble = queryBubbles()[0]!;
      expect(bubble).toBeDefined();
      expect(bubble.querySelector('[data-action="move-folder"]')).toBeNull();
      // Single-row children: dot, bubble-text, actions
      expect(Array.from(bubble.children).map((c) => c.className)).toEqual([
        'dot',
        'bubble-text',
        'actions',
      ]);

      // Hover pauses timer beyond 4.5s
      bubble.dispatchEvent(new MouseEvent('mouseenter'));
      vi.advanceTimersByTime(SUCCESS_BUBBLE_MS + 2000);
      expect(queryBubbles()).toHaveLength(1);

      const undoBtn = bubble.querySelector<HTMLButtonElement>('[data-action="undo"]')!;
      expect(undoBtn.textContent).toBe('撤回');
      undoBtn.click();
      await vi.waitFor(() => {
        expect(onUndo).toHaveBeenCalledWith('asset-99');
      });
      expect(bubble.querySelector('.title')?.textContent).toBe('已撤回保存');
    });

    it('renders inline Retry button on retryable failure bubbles', async () => {
      const onRetry = vi.fn();
      showSaveToast('请求超时', '下载该媒体超时，请检查网络后点击重试。', {
        kind: 'error',
        onRetry,
      });
      const bubble = queryBubbles()[0]!;
      const retryBtn = bubble.querySelector<HTMLButtonElement>('[data-action="retry"]')!;
      expect(retryBtn.textContent).toBe('重试');
      retryBtn.click();
      await vi.waitFor(() => {
        expect(onRetry).toHaveBeenCalledTimes(1);
      });
    });
  });

  describe('4. Narrow split-screen edge clamping & dwell progress ring', () => {
    it('clamps tree panel and all hotzones cleanly inside narrow split-screen viewports', () => {
      const items: TreeItem[] = Array.from({ length: 12 }, (_, i) => ({
        kind: 'folder',
        label: `文件夹-${i}`,
        nav: 'save',
        path: `文件夹-${i}`,
        folderId: `f-${i}`,
        expandable: true,
      }));
      const parent: TreeParentInfo = {
        label: '概念设计',
        path: '概念设计',
        folderId: 'f-root',
        backTarget: { kind: 'root' },
        showBack: true,
      };

      for (const [vw, vh] of [
        [360, 340],
        [420, 320],
        [480, 400],
      ] as const) {
        const layout = measureTreePanel(vw - 5, vh - 5, items, parent, vw, vh);
        expect(layout.panel.x).toBeGreaterThanOrEqual(0);
        expect(layout.panel.y).toBeGreaterThanOrEqual(0);
        expect(layout.panel.x + layout.panel.w).toBeLessThanOrEqual(vw);
        expect(layout.panel.y + layout.panel.h).toBeLessThanOrEqual(vh);
        expect(layout.listViewport.x + layout.listViewport.w).toBeLessThanOrEqual(vw);
        expect(layout.backHot!.x).toBeGreaterThanOrEqual(0);

        // Verify drill hotzone is still hittable inside viewport
        const drillX = layout.listViewport.x + layout.listViewport.w - 4;
        const drillY = layout.listViewport.y + 16;
        expect(drillX).toBeLessThan(vw);
        expect(hitTestTree(drillX, drillY, layout, items, 0)).toEqual({
          zone: 'drill',
          index: 0,
        });
      }
    });
  });

  describe('5. Local file:// permission auto-check & guidance', () => {
    it('detects disabled file:// access and opens chrome://extensions/?id=...', async () => {
      const tabsCreate = vi.fn();
      vi.stubGlobal('chrome', {
        runtime: { id: 'abcdefghijklmnopabcdefghijklmnop' },
        extension: {
          isAllowedFileSchemeAccess: (cb: (allowed: boolean) => void) => cb(false),
        },
        tabs: { create: tabsCreate },
      });

      await expect(checkFileSchemeAccess()).resolves.toBe(false);
      expect(extensionDetailsUrl('ext123')).toBe('chrome://extensions/?id=ext123');
      expect(FILE_ACCESS_GUIDANCE.message).toContain('允许访问文件网址');
      expect(openExtensionDetailsPage()).toBe(true);
      expect(tabsCreate).toHaveBeenCalledWith(
        { url: 'chrome://extensions/?id=abcdefghijklmnopabcdefghijklmnop' },
        expect.any(Function),
      );
    });
  });

  describe('6. Anti-accidental-trigger protection', () => {
    it('blocks text selection drags, interactive UI drags, and tiny UI icon drags', () => {
      // Text node drag inside a card containing an image
      const card = document.createElement('div');
      const img = document.createElement('img');
      img.src = 'https://cdn.example.com/hero.png';
      const text = document.createTextNode('Selected paragraph');
      card.append(img, text);
      document.body.append(card);

      const textDragEvent = {
        target: text,
        composedPath: () => [text, card, document.body],
        dataTransfer: null,
        clientX: 10,
        clientY: 10,
      } as unknown as DragEvent;
      expect(isAccidentalNonMediaDrag(document, textDragEvent)).toBe(true);
      expect(resolveMediaTargetFromDragEvent(document, textDragEvent)).toBeNull();

      // Interactive button drag inside card
      const button = document.createElement('button');
      button.textContent = 'Drag me';
      card.append(button);
      const buttonDragEvent = {
        target: button,
        composedPath: () => [button, card, document.body],
        dataTransfer: null,
        clientX: 10,
        clientY: 10,
      } as unknown as DragEvent;
      expect(resolveMediaTargetFromDragEvent(document, buttonDragEvent)).toBeNull();

      // Tiny 16x16 UI icon drag
      const icon = document.createElement('img');
      icon.src = 'https://cdn.example.com/icon.png';
      icon.getBoundingClientRect = () => new DOMRect(0, 0, 16, 16);
      Object.defineProperty(icon, 'naturalWidth', { value: 16 });
      Object.defineProperty(icon, 'naturalHeight', { value: 16 });
      document.body.append(icon);
      const iconDragEvent = {
        target: icon,
        composedPath: () => [icon, document.body],
        dataTransfer: null,
        clientX: 8,
        clientY: 8,
      } as unknown as DragEvent;
      expect(resolveMediaTargetFromDragEvent(document, iconDragEvent)).toBeNull();

      card.remove();
      icon.remove();
    });

    it('gates radial menu activation on drag distance threshold', async () => {
      expect(exceedsDragThreshold(100, 100, 105, 105)).toBe(false);
      expect(exceedsDragThreshold(100, 100, 100 + DRAG_ACTIVATION_THRESHOLD_PX, 100)).toBe(true);

      const sendMessage = vi.fn((msg: { type?: string }, cb?: (resp: unknown) => void) => {
        if (msg.type === 'serpent-connection-status') cb?.({ kind: 'connected' });
        if (msg.type === 'serpent-list-folders') {
          cb?.({ kind: 'ok', folders: [], libraryDisplayName: 'TestLib' });
        }
      });
      vi.stubGlobal('chrome', { runtime: { sendMessage } });

      const media: MediaTarget = { kind: 'image', mediaUrl: 'https://cdn.example.com/a.png' };
      const pending = startRadialSaveMenu(100, 100, media);
      // Micro-drag of only 4px then dragend -> menu must NOT open
      document.dispatchEvent(new MouseEvent('dragover', { clientX: 104, clientY: 100 }));
      document.dispatchEvent(new Event('dragend'));
      await pending;

      const host = document.querySelector('[data-serpent-radial-menu="true"]');
      expect(host?.shadowRoot?.querySelector('.tree-host') ?? null).toBeNull();
    });
  });

  describe('7. Radial menu wheel scrolling, type-to-filter, and dwell SVG ring', () => {
    it('filters folders across the tree with prefix-first ranking', () => {
      const tree = buildFolderTree([
        { folderId: '1', name: '概念设计', relativePath: '概念设计' },
        { folderId: '2', name: '角色', relativePath: '概念设计/角色' },
        { folderId: '3', name: '角色三视图', relativePath: '参考/角色三视图' },
        { folderId: '4', name: '贴图', relativePath: '贴图' },
      ]);
      const results = filterFolderItems(tree.roots, '角色');
      expect(results.map((r) => r.label)).toEqual(['角色', '角色三视图']);
      expect(filterFolderItems(tree.roots, '概念').map((r) => r.folderId)).toEqual(['1', '2']);
      expect(filterFolderItems(tree.roots, '不存在')).toEqual([]);
    });

    it('supports wheel scrolling, type-to-filter (with Backspace/Escape), and renders dwell SVG rings', async () => {
      const folders = Array.from({ length: 15 }, (_, i) => ({
        folderId: `f-${i}`,
        name: i === 14 ? 'ZebraArt' : `Folder${i}`,
        relativePath: i === 14 ? 'ZebraArt' : `Folder${i}`,
      }));
      folders.push({ folderId: 'f-0-sub', name: 'Sub', relativePath: 'Folder0/Sub' });

      const sendMessage = vi.fn((msg: { type?: string }, cb?: (resp: unknown) => void) => {
        if (msg.type === 'serpent-connection-status') cb?.({ kind: 'connected' });
        if (msg.type === 'serpent-list-folders') {
          cb?.({ kind: 'ok', folders, libraryDisplayName: 'TestLib' });
        }
      });
      vi.stubGlobal('chrome', { runtime: { sendMessage } });

      const media: MediaTarget = { kind: 'image', mediaUrl: 'https://cdn.example.com/a.png' };
      await startRadialSaveMenu(300, 300, media, { activationThresholdPx: 0 });

      const menuHost = document.querySelector<HTMLDivElement>('[data-serpent-radial-menu="true"]')!;
      const root = menuHost.shadowRoot!;
      expect(root.querySelector('.tree-host')).not.toBeNull();
      // Dwell progress ring SVG is rendered inside .drill
      expect(root.querySelector('.cmd .drill svg.dwell-ring')).not.toBeNull();

      // Mouse wheel scrolls the overflow list
      const wheelEvent = new WheelEvent('wheel', { deltaY: 120, cancelable: true });
      document.dispatchEvent(wheelEvent);
      expect(wheelEvent.defaultPrevented).toBe(true);
      const listScroll = root.querySelector<HTMLDivElement>('.list-scroll')!;
      expect(listScroll.style.transform).not.toBe('translateY(0px)');

      // Type-to-filter narrows list to ZebraArt
      for (const ch of 'zeb') {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: ch, cancelable: true }));
      }
      expect(root.querySelectorAll('.cmd')).toHaveLength(1);
      expect(root.querySelector('.cmd .txt')?.textContent).toBe('ZebraArt');
      expect(root.querySelector('.hint')?.textContent).toContain('zeb');

      // Backspace updates filter; Escape clears filter without closing menu first
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', cancelable: true }));
      expect(root.querySelector('.hint')?.textContent).toContain('ze');

      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
      expect(root.querySelector('.tree-host')).not.toBeNull();
      expect(root.querySelectorAll('.cmd').length).toBeGreaterThan(5);

      // Second Escape closes the menu
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
      expect(root.querySelector('.tree-host')).toBeNull();
    });
  });

  describe('Regression checks from code review', () => {
    it('does not block wrapped anchor-image drags when DataTransfer carries text/html with <img>', () => {
      const anchor = document.createElement('a');
      anchor.href = 'https://example.com/post';
      const img = document.createElement('img');
      img.src = 'https://cdn.example.com/photo.jpg';
      anchor.append(img);
      document.body.append(anchor);

      const dt = {
        getData: (type: string) => {
          if (type === 'text/plain') return 'Artwork caption';
          if (type === 'text/html') return '<a href="https://example.com/post"><img src="https://cdn.example.com/photo.jpg"></a>';
          return '';
        },
        files: [],
      };
      const dragEvent = {
        target: anchor,
        composedPath: () => [anchor, document.body],
        dataTransfer: dt,
        clientX: 20,
        clientY: 20,
      } as unknown as DragEvent;

      expect(isAccidentalNonMediaDrag(document, dragEvent)).toBe(false);
      expect(resolveMediaTargetFromDragEvent(document, dragEvent)?.mediaUrl).toBe(
        'https://cdn.example.com/photo.jpg',
      );
      anchor.remove();
    });

    it('tracks badge clear timers per tab independently', () => {
      const setBadgeText = vi.fn();
      vi.stubGlobal('chrome', {
        runtime: {},
        action: { setBadgeText },
      });

      flashActionBadge('success', 1);
      vi.advanceTimersByTime(1000);
      flashActionBadge('success', 2);
      vi.advanceTimersByTime(2100);

      expect(setBadgeText).toHaveBeenCalledWith({ text: '', tabId: 1 }, expect.any(Function));
      expect(setBadgeText).not.toHaveBeenCalledWith({ text: '', tabId: 2 }, expect.any(Function));

      vi.advanceTimersByTime(1000);
      expect(setBadgeText).toHaveBeenCalledWith({ text: '', tabId: 2 }, expect.any(Function));
    });

    it('cancels pending exit timer when a bubble is replaced via replaceId', () => {
      const id = showSaveToast('正在保存', '发送中…', { kind: 'loading', durationMs: 500 });
      // Trigger dismiss (starts 180ms exit timer)
      vi.advanceTimersByTime(550);
      // Replace before exit animation finishes
      showSaveToast('已保存到 Serpent', '已成功保存', { kind: 'success', replaceId: id });
      vi.advanceTimersByTime(300);
      expect(queryBubbles()).toHaveLength(1);
      expect(queryBubbles()[0]?.querySelector('.title')?.textContent).toBe('已保存到 Serpent');
    });
  });
});
