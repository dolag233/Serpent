import { describe, expect, it } from 'vitest';

import {
  LibraryOperationError,
  shouldSuppressClipboardPasteFeedback,
  toMessage,
} from '../../src/renderer/error-utils';

describe('shouldSuppressClipboardPasteFeedback', () => {
  it('suppresses empty clipboard and invalid drop selection', () => {
    expect(
      shouldSuppressClipboardPasteFeedback(
        new LibraryOperationError({ code: 'CLIPBOARD_FILES_NOT_FOUND', message: '' }),
      ),
    ).toBe(true);
    expect(
      shouldSuppressClipboardPasteFeedback(
        new LibraryOperationError({ code: 'INVALID_DROP_SELECTION', message: '' }),
      ),
    ).toBe(true);
  });

  it('does not suppress real paste or clipboard read/write failures', () => {
    expect(
      shouldSuppressClipboardPasteFeedback(
        new LibraryOperationError({ code: 'INVALID_IMPORT_SOURCE', message: '' }),
      ),
    ).toBe(false);
    expect(
      shouldSuppressClipboardPasteFeedback(
        new LibraryOperationError({ code: 'CLIPBOARD_READ_FAILED', message: '' }),
      ),
    ).toBe(false);
    expect(
      shouldSuppressClipboardPasteFeedback(
        new LibraryOperationError({ code: 'CLIPBOARD_WRITE_FAILED', message: '' }),
      ),
    ).toBe(false);
    expect(shouldSuppressClipboardPasteFeedback(new Error('boom'))).toBe(false);
  });

  it('resolves CLIPBOARD_WRITE_FAILED and CLIPBOARD_READ_FAILED in zh-CN and en', () => {
    for (const code of ['CLIPBOARD_WRITE_FAILED', 'CLIPBOARD_READ_FAILED'] as const) {
      const zh = toMessage({ code, message: 'fallback' }, 'fallback', 'zh-CN');
      const en = toMessage({ code, message: 'fallback' }, 'fallback', 'en');
      expect(zh).toContain('剪贴板');
      expect(zh).not.toBe('fallback');
      expect(en).toContain('clipboard');
      expect(en).not.toBe('fallback');
    }
  });
});

describe('toMessage Eagle import stages', () => {
  it('appends distinguishable reasons for parse, copy, and register failures', () => {
    expect(
      toMessage(
        new LibraryOperationError({
          code: 'INVALID_IMPORT_SOURCE',
          message: '',
          reason: 'EAGLE_METADATA_UNREADABLE',
        }),
        'fallback',
        'zh-CN',
      ),
    ).toContain('metadata.json');
    expect(
      toMessage(
        new LibraryOperationError({
          code: 'IMPORT_APPLY_FAILED',
          message: '',
          reason: 'IMPORT_COPY_FAILED',
        }),
        'fallback',
        'zh-CN',
      ),
    ).toContain('复制');
    expect(
      toMessage(
        new LibraryOperationError({
          code: 'IMPORT_APPLY_FAILED',
          message: '',
          reason: 'IMPORT_REGISTER_FAILED',
        }),
        'fallback',
        'zh-CN',
      ),
    ).toContain('登记');
  });
});

describe('toMessage non-string errors', () => {
  it('does not throw when the payload is a plain conflict object', () => {
    expect(toMessage({ code: 'CONFLICT' }, '界面仍可用')).toBe('界面仍可用');
    expect(() => toMessage({ code: 'ASSET_NOT_FOUND', message: 12 }, '界面仍可用')).not.toThrow();
    expect(toMessage(null, '界面仍可用')).toBe('界面仍可用');
  });
});
