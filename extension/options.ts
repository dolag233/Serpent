import {
  FILE_ACCESS_GUIDANCE,
  checkFileSchemeAccess,
  extensionDetailsUrl,
  openExtensionDetailsPage,
} from './feedback-fallback';
import {
  DRAG_RADIAL_MENU_ENABLED_KEY,
  dragRadialMenuEnabledFromStored,
  FOCUS_APP_AFTER_SAVE_KEY,
  focusAppAfterSaveFromStored,
  NOTIFICATIONS_ENABLED_KEY,
  notificationsEnabledFromStored,
  REVEAL_IN_LIBRARY_AFTER_SAVE_KEY,
  revealInLibraryAfterSaveFromStored,
  writeDragRadialMenuEnabled,
  writeFocusAppAfterSave,
  writeNotificationsEnabled,
  writeRevealInLibraryAfterSave,
} from './preferences';

const statusEl = document.getElementById('status');
const notificationsCheckbox = document.getElementById(
  'notifications-enabled',
) as HTMLInputElement | null;
const focusAppCheckbox = document.getElementById(
  'focus-app-after-save',
) as HTMLInputElement | null;
const revealInLibraryCheckbox = document.getElementById(
  'reveal-in-library-after-save',
) as HTMLInputElement | null;
const dragRadialMenuCheckbox = document.getElementById(
  'drag-radial-menu-enabled',
) as HTMLInputElement | null;
const fileAccessCard = document.getElementById('file-access-card');
const fileAccessTitle = document.getElementById('file-access-title');
const fileAccessDesc = document.getElementById('file-access-desc');
const openDetailsButton = document.getElementById(
  'open-extension-details',
) as HTMLButtonElement | null;

function setStatus(message: string, kind?: 'success' | 'error'): void {
  if (!statusEl) return;
  statusEl.textContent = message;
  if (kind) {
    statusEl.dataset.kind = kind;
  } else {
    delete statusEl.dataset.kind;
  }
}

function loadPreferences(): void {
  chrome.storage.sync.get(
    [
      NOTIFICATIONS_ENABLED_KEY,
      FOCUS_APP_AFTER_SAVE_KEY,
      REVEAL_IN_LIBRARY_AFTER_SAVE_KEY,
      DRAG_RADIAL_MENU_ENABLED_KEY,
    ],
    (values) => {
      void chrome.runtime.lastError;
      if (notificationsCheckbox) {
        notificationsCheckbox.checked = notificationsEnabledFromStored(
          values[NOTIFICATIONS_ENABLED_KEY],
        );
      }
      if (focusAppCheckbox) {
        focusAppCheckbox.checked = focusAppAfterSaveFromStored(
          values[FOCUS_APP_AFTER_SAVE_KEY],
        );
      }
      if (revealInLibraryCheckbox) {
        revealInLibraryCheckbox.checked = revealInLibraryAfterSaveFromStored(
          values[REVEAL_IN_LIBRARY_AFTER_SAVE_KEY],
        );
      }
      if (dragRadialMenuCheckbox) {
        dragRadialMenuCheckbox.checked = dragRadialMenuEnabledFromStored(
          values[DRAG_RADIAL_MENU_ENABLED_KEY],
        );
      }
    },
  );
}

function loadFileAccessStatus(): void {
  if (!fileAccessCard || !fileAccessTitle || !fileAccessDesc) return;
  void checkFileSchemeAccess().then((allowed) => {
    fileAccessCard.hidden = false;
    if (allowed) {
      fileAccessCard.dataset.state = 'enabled';
      fileAccessTitle.textContent = '本地文件（file://）访问权限已开启';
      fileAccessDesc.textContent = '可直接从浏览器打开的本地图片页面拖拽或右键保存到 Serpent。';
      if (openDetailsButton) openDetailsButton.hidden = true;
      return;
    }
    fileAccessCard.dataset.state = 'disabled';
    fileAccessTitle.textContent = FILE_ACCESS_GUIDANCE.title;
    fileAccessDesc.textContent =
      '如需保存浏览器中打开的本地 file:// 图片，请前往扩展详情页开启「允许访问文件网址」，然后刷新对应页面。';
    if (openDetailsButton) {
      openDetailsButton.hidden = false;
      openDetailsButton.textContent = FILE_ACCESS_GUIDANCE.buttonLabel;
    }
  });
}

openDetailsButton?.addEventListener('click', () => {
  const opened = openExtensionDetailsPage();
  if (!opened) {
    setStatus(
      `请手动在地址栏打开 ${extensionDetailsUrl(chrome.runtime?.id)} 并开启「允许访问文件网址」。`,
      'error',
    );
  }
});

function bindToggle(
  checkbox: HTMLInputElement | null,
  write: (enabled: boolean) => Promise<void>,
): void {
  checkbox?.addEventListener('change', () => {
    const enabled = checkbox.checked;
    void write(enabled).then(() => {
      setStatus('已保存', 'success');
    });
  });
}

bindToggle(notificationsCheckbox, writeNotificationsEnabled);
bindToggle(focusAppCheckbox, writeFocusAppAfterSave);
bindToggle(revealInLibraryCheckbox, writeRevealInLibraryAfterSave);
bindToggle(dragRadialMenuCheckbox, writeDragRadialMenuEnabled);

loadPreferences();
loadFileAccessStatus();
