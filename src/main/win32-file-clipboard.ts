/**
 * Windows native CF_HDROP clipboard writer (Serpent 新工单4 / PureRef).
 *
 * Electron's `clipboard.writeBuffer('CF_HDROP', …)` registers a *custom*
 * format named "CF_HDROP" (RegisterClipboardFormat) instead of the predefined
 * CF_HDROP (ID 15) that Explorer/PureRef/Get-Clipboard -Format FileDropList
 * read — assets copied from Serpent were invisible to external apps. This
 * module calls the Win32 clipboard API directly via koffi (pure NAPI, no
 * native build) so the standard CF_HDROP + CF_UNICODETEXT payloads land on
 * the real formats, matching what Explorer writes when you copy files.
 */

import koffi from 'koffi';

import { buildCfHdrop, parseCfHdrop } from './file-clipboard';

const CF_HDROP = 15;
const CF_UNICODETEXT = 13;
const GMEM_MOVEABLE = 0x0002;
const OPEN_CLIPBOARD_RETRY_DELAYS_MS = [5, 10, 15, 20, 25, 25, 25, 25] as const;
const sleepArray = new Int32Array(new SharedArrayBuffer(4));

function sleepSync(ms: number): void {
  if (ms <= 0) return;
  Atomics.wait(sleepArray, 0, 0, ms);
}

export type User32Lib = {
  OpenClipboard(owner: unknown): boolean;
  EmptyClipboard(): boolean;
  SetClipboardData(format: number, handle: unknown): unknown;
  CloseClipboard(): boolean;
  GetClipboardData(format: number): unknown;
  RegisterClipboardFormatW(name: string): number;
  GetClipboardSequenceNumber(): number;
};

export type Kernel32Lib = {
  GlobalAlloc(flags: number, bytes: number): unknown;
  GlobalLock(handle: unknown): unknown;
  GlobalUnlock(handle: unknown): boolean;
  GlobalFree(handle: unknown): unknown;
  GlobalSize(handle: unknown): number;
};

export type Win32ClipboardOverrides = {
  readonly user32?: User32Lib;
  readonly kernel32?: Kernel32Lib;
  readonly retryDelaysMs?: readonly number[];
  readonly sleep?: (ms: number) => void;
  readonly encodeBytes?: (pointer: unknown, data: Buffer) => void;
  readonly decodeBytes?: (pointer: unknown, size: number) => Buffer;
};

export type Win32FileClipboardSnapshot = {
  paths: string[];
  operation: 'copy' | 'cut';
  sequence: number;
};

let user32: User32Lib | null = null;
let kernel32: Kernel32Lib | null = null;
let initialized = false;
let lastWrittenSnapshot: Win32FileClipboardSnapshot | null = null;

function ensureLoaded(): boolean {
  if (initialized) return true;
  try {
    const loadedUser32 = koffi.load('user32.dll');
    const loadedKernel32 = koffi.load('kernel32.dll');
    // koffi 3.x: lib.func(prototype) 返回可调用函数（不挂到 lib 上）。
    user32 = {
      OpenClipboard: loadedUser32.func('bool OpenClipboard(void*)'),
      EmptyClipboard: loadedUser32.func('bool EmptyClipboard()'),
      SetClipboardData: loadedUser32.func('void* SetClipboardData(uint32, void*)'),
      CloseClipboard: loadedUser32.func('bool CloseClipboard()'),
      GetClipboardData: loadedUser32.func('void* GetClipboardData(uint32)'),
      RegisterClipboardFormatW: loadedUser32.func('uint32 RegisterClipboardFormatW(str16)'),
      GetClipboardSequenceNumber: loadedUser32.func('uint32 GetClipboardSequenceNumber()'),
    } as unknown as User32Lib;
    kernel32 = {
      GlobalAlloc: loadedKernel32.func('void* GlobalAlloc(uint32, size_t)'),
      GlobalLock: loadedKernel32.func('void* GlobalLock(void*)'),
      GlobalUnlock: loadedKernel32.func('bool GlobalUnlock(void*)'),
      GlobalFree: loadedKernel32.func('void* GlobalFree(void*)'),
      GlobalSize: loadedKernel32.func('size_t GlobalSize(void*)'),
    } as unknown as Kernel32Lib;
    initialized = true;
    return true;
  } catch {
    return false;
  }
}

function encodeWithKoffi(pointer: unknown, data: Buffer): void {
  // koffi.encode(ptr, type, value) 写入指针内存（decode 返回拷贝，不能写）。
  koffi.encode(pointer as never, koffi.array('uint8', data.length), data);
}

function decodeWithKoffi(pointer: unknown, size: number): Buffer {
  return Buffer.from(koffi.decode(pointer as never, koffi.array('uint8', size)) as number[]);
}

function openClipboardWithRetry(
  user32Lib: User32Lib,
  delaysMs: readonly number[] = OPEN_CLIPBOARD_RETRY_DELAYS_MS,
  sleep: (ms: number) => void = sleepSync,
): boolean {
  if (user32Lib.OpenClipboard(null)) return true;
  for (const delayMs of delaysMs) {
    sleep(delayMs);
    if (user32Lib.OpenClipboard(null)) return true;
  }
  return false;
}

/**
 * Copy the payload into a moveable global memory block and hand it to the
 * clipboard. Ownership transfers to the system on success; on failure the
 * block is freed here.
 */
function writeClipboardFormat(
  formatId: number,
  data: Buffer,
  user32Lib: User32Lib,
  kernel32Lib: Kernel32Lib,
  encodeBytes: (pointer: unknown, data: Buffer) => void = encodeWithKoffi,
): boolean {
  if (formatId === 0) return false;
  const handle = kernel32Lib.GlobalAlloc(GMEM_MOVEABLE, data.length);
  if (!handle) return false;
  const pointer = kernel32Lib.GlobalLock(handle);
  if (!pointer) {
    kernel32Lib.GlobalFree(handle);
    return false;
  }
  try {
    encodeBytes(pointer, data);
  } finally {
    kernel32Lib.GlobalUnlock(handle);
  }
  if (!user32Lib.SetClipboardData(formatId, handle)) {
    kernel32Lib.GlobalFree(handle);
    return false;
  }
  return true;
}

function resolveWin32Libs(overrides?: Win32ClipboardOverrides): { user: User32Lib; kernel: Kernel32Lib } | null {
  if (overrides?.user32 && overrides?.kernel32) {
    return { user: overrides.user32, kernel: overrides.kernel32 };
  }
  if (process.platform !== 'win32' || !ensureLoaded() || !user32 || !kernel32) {
    return null;
  }
  return { user: user32, kernel: kernel32 };
}

/**
 * Write the given absolute file paths to the system clipboard as a standard
 * CF_HDROP + Preferred DropEffect (plus CF_UNICODETEXT for path text). Retries
 * transient OpenClipboard contention from other Windows apps before returning
 * false so callers can surface an explicit failure instead of dropping formats.
 */
export function writeWin32FileClipboard(
  filePaths: readonly string[],
  operation: 'copy' | 'cut' = 'copy',
  overrides?: Win32ClipboardOverrides,
): boolean {
  const libs = resolveWin32Libs(overrides);
  if (!libs || filePaths.length === 0) {
    return false;
  }
  const { user, kernel } = libs;
  const encodeBytes = overrides?.encodeBytes ?? encodeWithKoffi;
  let clipboardOpen = false;
  let ok = false;
  try {
    if (!openClipboardWithRetry(user, overrides?.retryDelaysMs, overrides?.sleep)) {
      return false;
    }
    clipboardOpen = true;
    if (!user.EmptyClipboard()) {
      return false;
    }
    ok = writeClipboardFormat(CF_HDROP, buildCfHdrop(filePaths), user, kernel, encodeBytes);
    if (ok) {
      const effect = Buffer.alloc(4);
      effect.writeUInt32LE(operation === 'cut' ? 2 : 1);
      const effectFormat = user.RegisterClipboardFormatW('Preferred DropEffect');
      ok = writeClipboardFormat(effectFormat, effect, user, kernel, encodeBytes);
    }
    if (ok) {
      // Best-effort companion format so paste-into-text targets see paths.
      const text = Buffer.from(`${filePaths.join('\n')}\0`, 'utf16le');
      writeClipboardFormat(CF_UNICODETEXT, text, user, kernel, encodeBytes);
    } else {
      // Do not leave a partial CF_HDROP without Preferred DropEffect on failure.
      user.EmptyClipboard();
    }
    return ok;
  } catch {
    ok = false;
    return false;
  } finally {
    if (clipboardOpen) {
      try {
        user.CloseClipboard();
      } catch {
        // Clipboard already closed.
      }
      // Capture sequence after CloseClipboard so Windows synthesized formats
      // (e.g. CF_LOCALE / CF_TEXT for CF_UNICODETEXT) are already accounted for.
      if (ok && !overrides?.user32) {
        lastWrittenSnapshot = {
          paths: [...filePaths],
          operation,
          sequence: user.GetClipboardSequenceNumber(),
        };
      }
    }
  }
}

/**
 * Returns the last native write snapshot if the OS clipboard sequence counter
 * has not changed since that write, avoiding a failing second OpenClipboard
 * right after writeWin32FileClipboard closes the clipboard.
 */
export function getLastWin32WrittenSnapshotIfUnchanged(): Win32FileClipboardSnapshot | null {
  if (process.platform !== 'win32' || !lastWrittenSnapshot || !ensureLoaded() || !user32) {
    return null;
  }
  if (user32.GetClipboardSequenceNumber() !== lastWrittenSnapshot.sequence) {
    return null;
  }
  return {
    paths: [...lastWrittenSnapshot.paths],
    operation: lastWrittenSnapshot.operation,
    sequence: lastWrittenSnapshot.sequence,
  };
}

/** Read the clipboard change token without opening or decoding its contents. */
export function readWin32ClipboardSequenceNumber(): number | null {
  if (process.platform !== 'win32' || !ensureLoaded() || !user32) return null;
  const sequence = user32.GetClipboardSequenceNumber();
  return sequence === 0 ? null : sequence;
}

/** Read predefined CF_HDROP, rather than a registered format with that name. */
export function readWin32FileClipboard(overrides?: Win32ClipboardOverrides): Win32FileClipboardSnapshot | null {
  const libs = resolveWin32Libs(overrides);
  if (!libs) return null;
  const { user, kernel } = libs;
  const decodeBytes = overrides?.decodeBytes ?? decodeWithKoffi;
  if (!openClipboardWithRetry(user, overrides?.retryDelaysMs, overrides?.sleep)) return null;
  try {
    const read = (format: number): Buffer | null => {
      if (format === 0) return null;
      const handle = user.GetClipboardData(format);
      if (!handle) return null;
      const size = kernel.GlobalSize(handle);
      if (size <= 0 || size > 16 * 1024 * 1024) return null;
      const pointer = kernel.GlobalLock(handle);
      if (!pointer) return null;
      try {
        return decodeBytes(pointer, size);
      } finally {
        kernel.GlobalUnlock(handle);
      }
    };
    const drop = read(CF_HDROP) ?? read(user.RegisterClipboardFormatW('CF_HDROP'));
    const singlePath = drop ? null : read(user.RegisterClipboardFormatW('FileNameW'));
    const effect = read(user.RegisterClipboardFormatW('Preferred DropEffect'));
    return {
      paths: drop ? parseCfHdrop(drop) : singlePath ? [singlePath.toString('utf16le').replace(/\0+$/, '')].filter(Boolean) : [],
      operation: effect && effect.length >= 4 && (effect.readUInt32LE(0) & 2) !== 0 ? 'cut' : 'copy',
      sequence: user.GetClipboardSequenceNumber(),
    };
  } catch {
    return null;
  } finally {
    user.CloseClipboard();
  }
}
