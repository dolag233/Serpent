import { describe, expect, it, vi } from 'vitest';

import { WindowRouter, type RoutedWindow } from '../../src/main/window-router';

function createWindow(id: number): RoutedWindow & { send: ReturnType<typeof vi.fn>; destroy(): void } {
  let destroyed = false;
  const send = vi.fn();
  return {
    id,
    webContents: { send },
    send,
    isDestroyed: () => destroyed,
    destroy: () => { destroyed = true; },
  };
}

describe('WindowRouter', () => {
  it('authorizes only registered WebContents identities', () => {
    const router = new WindowRouter();
    const window = createWindow(1);
    router.register(window);

    expect(router.windowForSender(window.webContents)).toBe(window);
    expect(router.windowForSender({ send: window.send })).toBeUndefined();
    expect(router.windowForSender(undefined)).toBeUndefined();
  });

  it('routes library events only to windows with the matching context', () => {
    const router = new WindowRouter();
    const first = createWindow(1);
    const second = createWindow(2);
    const idle = createWindow(3);
    router.register(first);
    router.register(second);
    router.register(idle);
    router.setContext(first.id, { libraryId: 'library-a', selectedFolderId: 'folder-a' });
    router.setContext(second.id, { libraryId: 'library-b' });

    expect(router.publishToLibrary('library-a', 'asset-change', { libraryId: 'library-a' })).toBe(1);
    expect(first.send).toHaveBeenCalledOnce();
    expect(second.send).not.toHaveBeenCalled();
    expect(idle.send).not.toHaveBeenCalled();
  });

  it('keeps a shared library open until its final window reference is gone', () => {
    const router = new WindowRouter();
    const first = createWindow(1);
    const second = createWindow(2);
    router.register(first);
    router.register(second);
    router.setContext(first.id, { libraryId: 'shared' });
    router.setContext(second.id, { libraryId: 'shared' });

    expect(router.isLastReference(first.id, 'shared')).toBe(false);
    router.clearLibrary(first.id);
    expect(router.isLastReference(second.id, 'shared')).toBe(true);
  });

  it('removes sender authority and returns the closed window context', () => {
    const router = new WindowRouter();
    const window = createWindow(1);
    router.register(window);
    router.setContext(window.id, { libraryId: 'library-a' });

    expect(router.unregister(window.id)).toEqual({ libraryId: 'library-a' });
    expect(router.windowForSender(window.webContents)).toBeUndefined();
    expect(router.context(window.id)).toBeUndefined();
  });

  it("does not throw when a live window's render frame is already gone", () => {
    const router = new WindowRouter();
    const send = vi.fn(() => {
      throw new Error("Render frame was disposed before WebFrameMain could be accessed");
    });
    const window: RoutedWindow = {
      id: 1,
      webContents: { send },
      isDestroyed: () => false,
    };
    router.register(window);
    router.setContext(window.id, { libraryId: "library-a" });

    expect(router.publishToWindow(window.id, "shell.window.focus", { focused: true })).toBe(false);
    expect(router.publishToLibrary("library-a", "asset-change", { libraryId: "library-a" })).toBe(0);
    expect(router.broadcast("shell.window.focus", { focused: false })).toBe(0);
  });

  it("unregisters safely even after BrowserWindow getters throw Object has been destroyed", () => {
    const router = new WindowRouter();
    let destroyed = false;
    const sender = { send: () => undefined };
    const win = {
      get id() {
        if (destroyed) throw new TypeError("Object has been destroyed");
        return 42;
      },
      get webContents() {
        if (destroyed) throw new TypeError("Object has been destroyed");
        return sender;
      },
      isDestroyed: () => destroyed,
    };
    router.register(win);
    router.setContext(42, { libraryId: "lib-1" });
    destroyed = true;
    expect(router.unregister(42)).toEqual({ libraryId: "lib-1" });
    expect(router.windowForSender(sender)).toBeUndefined();
  });
});
