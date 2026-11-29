// Serpent 新工单4: Windows CF_HDROP 剪贴板 — PureRef 等外部应用可粘贴。
// Electron writeBuffer('CF_HDROP') 注册的是同名自定义格式，Explorer/PureRef
// 读标准 CF_HDROP(ID 15) 读不到；win32-file-clipboard 用 koffi 直调 Win32 API。
// 本测试用 PowerShell Get-Clipboard -Format FileDropList 验证（与 Explorer
// 相同的读取路径），非 Windows 平台跳过。
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { describe, expect, it, vi } from "vitest";

import {
  getLastWin32WrittenSnapshotIfUnchanged,
  readWin32FileClipboard,
  writeWin32FileClipboard,
  type Kernel32Lib,
  type User32Lib,
} from "../../src/main/win32-file-clipboard";

describe("win32-file-clipboard", () => {
  it.skipIf(process.platform !== "win32")(
    "writes a standard CF_HDROP readable by PowerShell FileDropList",
    () => {
      const root = mkdtempSync(path.join(tmpdir(), "serpent-clip-"));
      const file = path.join(root, "复制测试.txt");
      writeFileSync(file, "probe");

      expect(writeWin32FileClipboard([file])).toBe(true);

      // Windows PowerShell 5 can emit its console output in the active OEM
      // code page, which corrupts CJK paths even when CF_HDROP itself is
      // correct. Ask PowerShell for a UTF-16LE base64 payload so this test
      // validates the clipboard data without depending on console encoding.
      const encoded = execFileSync(
        "powershell",
        [
          "-NoProfile",
          "-Command",
          "$value = (Get-Clipboard -Format FileDropList | ForEach-Object { $_.FullName }) -join ';'; [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($value))",
        ],
        { encoding: "utf8" },
      ).trim();
      const out = Buffer.from(encoded, "base64").toString("utf16le");
      expect(out).toContain(file);
    },
  );
});

it.skipIf(process.platform !== 'win32')('reads all native CF_HDROP paths and the Explorer cut/copy effect', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'serpent-native-clipboard-'));
  try {
    const files = ['多个文件.txt', 'second.txt'].map(name => path.join(root, name));
    files.forEach(file => writeFileSync(file, 'clipboard fixture'));
    expect(writeWin32FileClipboard(files, 'cut')).toBe(true);
    const cut = readWin32FileClipboard();
    expect(cut?.paths).toEqual(files);
    expect(cut?.operation).toBe('cut');
    expect(writeWin32FileClipboard(files, 'copy')).toBe(true);
    const copy = readWin32FileClipboard();
    expect(copy?.paths).toEqual(files);
    expect(copy?.operation).toBe('copy');
    expect(copy?.sequence).not.toBe(cut?.sequence);
    expect(getLastWin32WrittenSnapshotIfUnchanged()).toEqual({
      paths: files,
      operation: 'copy',
      sequence: copy?.sequence,
    });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

it.skipIf(process.platform !== 'win32')('recovers when another process briefly holds the Windows clipboard (~25ms)', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'serpent-clipboard-contention-'));
  const file = path.join(root, 'contended.png');
  writeFileSync(file, 'clipboard fixture');
  const childScript = `
    const koffi = require('koffi');
    const user32 = koffi.load('user32.dll');
    const OpenClipboard = user32.func('bool OpenClipboard(void*)');
    const CloseClipboard = user32.func('bool CloseClipboard()');
    if (!OpenClipboard(null)) process.exit(2);
    process.stdout.write('LOCKED\\n');
    setTimeout(() => { CloseClipboard(); process.exit(0); }, 25);
  `;
  const child = spawn(process.execPath, ['-e', childScript], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  try {
    await new Promise<void>((resolve, reject) => {
      let stdout = '';
      child.stdout.on('data', (chunk: Buffer) => {
        stdout += chunk.toString('utf8');
        if (stdout.includes('LOCKED')) resolve();
      });
      child.once('error', reject);
      child.once('exit', (code) => {
        if (!stdout.includes('LOCKED')) {
          reject(new Error(`Contention helper exited early with code ${String(code)}`));
        }
      });
    });

    expect(writeWin32FileClipboard([file], 'cut')).toBe(true);
    const snapshot = readWin32FileClipboard();
    expect(snapshot?.paths).toEqual([file]);
    expect(snapshot?.operation).toBe('cut');

    const exitCode = await new Promise<number | null>((resolve, reject) => {
      if (child.exitCode !== null) resolve(child.exitCode);
      else {
        child.once('exit', resolve);
        child.once('error', reject);
      }
    });
    expect(exitCode).toBe(0);
  } finally {
    if (child.exitCode === null) child.kill();
    rmSync(root, { recursive: true, force: true });
  }
});

function createFakeWin32Clipboard(options?: {
  openResults?: boolean[];
  failSetFormatId?: number;
}) {
  const clipboard = new Map<number, Buffer>();
  const handles = new Map<object, Buffer>();
  const registeredFormats = new Map<string, number>([
    ["Preferred DropEffect", 49317],
    ["CF_HDROP", 49900],
    ["FileNameW", 49901],
  ]);
  let openAttempts = 0;
  let isOpen = false;
  let sequence = 100;

  const user32: User32Lib = {
    OpenClipboard: () => {
      const result = options?.openResults?.[openAttempts] ?? true;
      openAttempts += 1;
      if (!result) return false;
      isOpen = true;
      return true;
    },
    EmptyClipboard: () => {
      if (!isOpen) return false;
      clipboard.clear();
      sequence += 1;
      return true;
    },
    SetClipboardData: (format, handle) => {
      if (!isOpen || options?.failSetFormatId === format) return null;
      const buf = handles.get(handle as object);
      if (!buf) return null;
      clipboard.set(format, Buffer.from(buf));
      sequence += 1;
      return handle;
    },
    CloseClipboard: () => {
      isOpen = false;
      return true;
    },
    GetClipboardData: (format) => {
      if (!isOpen) return null;
      const buf = clipboard.get(format);
      if (!buf) return null;
      const handle = { buf };
      handles.set(handle, buf);
      return handle;
    },
    RegisterClipboardFormatW: (name) => registeredFormats.get(name) ?? 0,
    GetClipboardSequenceNumber: () => sequence,
  };

  const kernel32: Kernel32Lib = {
    GlobalAlloc: (_flags, bytes) => {
      const handle = { buf: Buffer.alloc(bytes) };
      handles.set(handle, handle.buf);
      return handle;
    },
    GlobalLock: (handle) => handle,
    GlobalUnlock: () => true,
    GlobalFree: (handle) => {
      handles.delete(handle as object);
      return null;
    },
    GlobalSize: (handle) => handles.get(handle as object)?.length ?? 0,
  };

  return {
    user32,
    kernel32,
    clipboard,
    getOpenAttempts: () => openAttempts,
    encodeBytes: (pointer: unknown, data: Buffer) => {
      data.copy((pointer as { buf: Buffer }).buf);
    },
    decodeBytes: (pointer: unknown, size: number) =>
      Buffer.from((pointer as { buf: Buffer }).buf.subarray(0, size)),
  };
}

describe("win32-file-clipboard contention retry", () => {
  it("retries transient OpenClipboard failures for both write and read", () => {
    const fake = createFakeWin32Clipboard({ openResults: [false, false, false, true] });
    const sleep = vi.fn();

    expect(
      writeWin32FileClipboard(["C:\\Lib\\A\\shot.png"], "cut", {
        user32: fake.user32,
        kernel32: fake.kernel32,
        encodeBytes: fake.encodeBytes,
        retryDelaysMs: [5, 10, 15, 20],
        sleep,
      }),
    ).toBe(true);
    expect(fake.getOpenAttempts()).toBe(4);
    expect(sleep).toHaveBeenCalledTimes(3);

    const readFake = createFakeWin32Clipboard({ openResults: [false, false, true] });
    for (const [k, v] of fake.clipboard) readFake.clipboard.set(k, v);
    const readSleep = vi.fn();
    const snapshot = readWin32FileClipboard({
      user32: readFake.user32,
      kernel32: readFake.kernel32,
      decodeBytes: readFake.decodeBytes,
      retryDelaysMs: [5, 10, 15],
      sleep: readSleep,
    });
    expect(snapshot?.paths).toEqual(["C:\\Lib\\A\\shot.png"]);
    expect(snapshot?.operation).toBe("cut");
    expect(readSleep).toHaveBeenCalledTimes(2);
  });

  it("returns false when OpenClipboard stays locked past retries", () => {
    const fake = createFakeWin32Clipboard({ openResults: [false, false, false, false] });
    const sleep = vi.fn();
    expect(
      writeWin32FileClipboard(["C:\\Lib\\A\\shot.png"], "copy", {
        user32: fake.user32,
        kernel32: fake.kernel32,
        encodeBytes: fake.encodeBytes,
        retryDelaysMs: [5, 10, 15],
        sleep,
      }),
    ).toBe(false);
    expect(fake.getOpenAttempts()).toBe(4);
    expect(sleep).toHaveBeenCalledTimes(3);
  });

  it("clears partial CF_HDROP when Preferred DropEffect fails", () => {
    const fake = createFakeWin32Clipboard({ failSetFormatId: 49317 });
    expect(
      writeWin32FileClipboard(["C:\\Lib\\A\\shot.png"], "cut", {
        user32: fake.user32,
        kernel32: fake.kernel32,
        encodeBytes: fake.encodeBytes,
        retryDelaysMs: [],
      }),
    ).toBe(false);
    expect(fake.clipboard.size).toBe(0);
  });
});
