import {
  buildSaveMenuFolderHints,
  buildSaveMenuTree,
  folderMenuItemId,
  folderMenuSelfId,
  MENU_ROOT_PARENT_ID,
  parseFolderMenuId,
  pushRecentFolderId,
  RECENT_FOLDER_IDS_KEY,
  sortFoldersForSaveMenu,
  type ExtensionFolderOption,
  type SaveMenuTreeFolder,
} from './folder-menu';
import { saveMenuTitle } from './connection-ui';
import { installHotlinkRules } from './hotlink-sites';
import {
  FILE_ACCESS_GUIDANCE,
  checkFileSchemeAccess,
  flashActionBadge,
  isRestrictedTabUrl,
  openExtensionDetailsPage,
} from './feedback-fallback';
import { isFileUrl } from './media-target';
import { readExtensionSaveBehavior } from './preferences';
import {
  AUDIO_LINK_EXTENSIONS,
  deliverSaveOnline,
  deliverSaveUpload,
  fetchSerpentFolders,
  moveSavedAsset,
  notificationForOutcome,
  probeSerpentConnection,
  saveIntentFromContextMenu,
  saveMediaViaBrowser,
  undoSavedAsset,
  type LocalUploadIntent,
  type SaveIntent,
  type SaveOnlineIntent,
  type UserNotification,
} from './save-client';

const MENU_ROOT_ID = 'serpent-save';
const MENU_SAVE_AUDIO_LINK_ID = 'serpent-save-audio-link';
const MENU_SAVE_WEBPAGE_ID = 'serpent-save-webpage';
const MENU_SAVE_ONLINE_VIDEO_ID = 'serpent-save-online-video';
const MENU_ROOT_FOLDER_ID = 'serpent-save-root';
const MENU_SEPARATOR_ID = 'serpent-save-sep';
const MEDIA_MENU_CONTEXTS: Array<'image' | 'video' | 'audio'> = ['image', 'video', 'audio'];
const AUDIO_LINK_TARGET_URL_PATTERNS = AUDIO_LINK_EXTENSIONS.flatMap((ext) => [
  `*://*/*${ext}`,
  `*://*/*${ext}?*`,
]);
const CONNECTION_ALARM = 'serpent-connection-check';
const ICON_SIZES = [32, 48, 64, 128] as const;

let notificationSequence = 0;
let connectionState: 'connected' | 'disconnected' = 'disconnected';
let dynamicFolderMenuIds: string[] = [];
let folderMenuRefreshPromise: Promise<void> | null = null;

function readRecentFolderIds(): Promise<string[]> {
  return new Promise((resolve) => {
    chrome.storage.local.get(RECENT_FOLDER_IDS_KEY, (values) => {
      void chrome.runtime.lastError;
      const stored = values[RECENT_FOLDER_IDS_KEY];
      resolve(Array.isArray(stored) ? stored.filter((entry) => typeof entry === 'string') : []);
    });
  });
}

function writeRecentFolderIds(recentFolderIds: string[]): Promise<void> {
  return new Promise((resolve) => {
    chrome.storage.local.set({ [RECENT_FOLDER_IDS_KEY]: recentFolderIds }, () => {
      void chrome.runtime.lastError;
      resolve();
    });
  });
}

function createMenuItem(properties: {
  id: string;
  title?: string;
  contexts?: Array<'image' | 'video' | 'audio' | 'page' | 'link'>;
  targetUrlPatterns?: string[];
  parentId?: string;
  enabled?: boolean;
  type?: 'normal' | 'separator';
}): Promise<void> {
  return new Promise((resolve) => {
    chrome.contextMenus.create(properties, () => {
      void chrome.runtime.lastError;
      resolve();
    });
  });
}

function updateMenuItem(
  id: string,
  properties: { title?: string; enabled?: boolean },
): Promise<void> {
  return new Promise((resolve) => {
    chrome.contextMenus.update(id, properties, () => {
      void chrome.runtime.lastError;
      resolve();
    });
  });
}

/** Root context-menu title reflects connection so disabled state is obvious. */
function setToolbarIcon(connected: boolean): void {
  const suffix = connected ? '' : '-gray';
  const path: Record<string, string> = {};
  for (const size of ICON_SIZES) {
    path[String(size)] = `icons/icon${suffix}-${size}.png`;
  }
  chrome.action.setIcon({ path }, () => {
    void chrome.runtime.lastError;
  });
  chrome.action.setTitle({
    title: connected
      ? 'Serpent 已连接'
      : 'Serpent 未连接，请启动桌面应用并打开资源库',
  });
}

function removeMenuItem(id: string): Promise<void> {
  return new Promise((resolve) => {
    chrome.contextMenus.remove(id, () => {
      void chrome.runtime.lastError;
      resolve();
    });
  });
}

async function removeDynamicFolderMenus(): Promise<void> {
  const ids = [...dynamicFolderMenuIds];
  dynamicFolderMenuIds = [];
  for (const id of ids) {
    await removeMenuItem(id);
  }
}

async function createStaticMenus(): Promise<void> {
  const connected = connectionState === 'connected';
  await createMenuItem({
    id: MENU_ROOT_ID,
    title: saveMenuTitle(connected),
    contexts: MEDIA_MENU_CONTEXTS,
    enabled: connected,
  });
  await createMenuItem({
    id: MENU_SAVE_AUDIO_LINK_ID,
    title: connected ? '保存音频到 Serpent' : '保存音频到 Serpent（未连接）',
    contexts: ['link'],
    targetUrlPatterns: AUDIO_LINK_TARGET_URL_PATTERNS,
    enabled: connected,
  });
  await createMenuItem({
    id: MENU_SAVE_WEBPAGE_ID,
    title: connected ? '收藏当前网页到 Serpent' : '收藏当前网页到 Serpent（未连接）',
    contexts: ['page', 'link'],
    enabled: connected,
  });
  await createMenuItem({
    id: MENU_SAVE_ONLINE_VIDEO_ID,
    title: connected ? '收藏为在线视频（不下载）' : '收藏为在线视频（未连接）',
    contexts: ['video', 'page'],
    enabled: connected,
  });
}

async function syncSaveMenuEnabled(connected: boolean): Promise<void> {
  await updateMenuItem(MENU_ROOT_ID, {
    title: saveMenuTitle(connected),
    enabled: connected,
  });
  await updateMenuItem(MENU_SAVE_AUDIO_LINK_ID, {
    title: connected ? '保存音频到 Serpent' : '保存音频到 Serpent（未连接）',
    enabled: connected,
  });
  await updateMenuItem(MENU_SAVE_WEBPAGE_ID, {
    title: connected ? '收藏当前网页到 Serpent' : '收藏当前网页到 Serpent（未连接）',
    enabled: connected,
  });
  await updateMenuItem(MENU_SAVE_ONLINE_VIDEO_ID, {
    title: connected ? '收藏为在线视频（不下载）' : '收藏为在线视频（未连接）',
    enabled: connected,
  });
  for (const id of dynamicFolderMenuIds) {
    await updateMenuItem(id, { enabled: connected });
  }
}

async function installMenus(): Promise<void> {
  await new Promise<void>((resolve) => {
    chrome.contextMenus.removeAll(() => {
      void chrome.runtime.lastError;
      resolve();
    });
  });
  await createStaticMenus();
}

/** 创建文件夹菜单项并递归展开其子级（右键菜单的层级树）。 */
async function createFolderSubmenu(
  parentId: string,
  folder: SaveMenuTreeFolder,
): Promise<void> {
  const id = folderMenuItemId(folder);
  dynamicFolderMenuIds.push(id);
  await createMenuItem({
    id,
    parentId,
    title: folder.name,
    contexts: MEDIA_MENU_CONTEXTS,
    enabled: true,
  });
  if (folder.children.length > 0 && folder.folderId !== null) {
    // contextMenus 父项点击只展开不保存；子菜单第一行提供「保存到此文件夹」
    // （对齐拖拽树「松开 = 保存进该文件夹」）。
    const selfId = folderMenuSelfId(folder.folderId);
    dynamicFolderMenuIds.push(selfId);
    await createMenuItem({
      id: selfId,
      parentId: id,
      title: '保存到此文件夹',
      contexts: MEDIA_MENU_CONTEXTS,
      enabled: true,
    });
  }
  for (const child of folder.children) {
    await createFolderSubmenu(id, child);
  }
}

async function refreshFolderMenus(): Promise<void> {
  if (folderMenuRefreshPromise) return folderMenuRefreshPromise;

  folderMenuRefreshPromise = (async () => {
    const connected = connectionState === 'connected';
    await syncSaveMenuEnabled(connected);

    if (!connected) {
      await removeDynamicFolderMenus();
      return;
    }

    const outcome = await fetchSerpentFolders();
    if (outcome.kind !== 'ok') {
      await removeDynamicFolderMenus();
      return;
    }

    await removeDynamicFolderMenus();

    const recentFolderIds = await readRecentFolderIds();
    const hints = buildSaveMenuFolderHints(
      outcome.folders,
      recentFolderIds,
      outcome.recentBrowsedFolderIds,
    );

    // 与拖拽树一致：最近保存/浏览 → 分割线 → 根目录 → 所有一级目录（子级递归展开）。
    let rootParentCreated = false;
    const createRootParentMenu = async (): Promise<void> => {
      if (rootParentCreated) return;
      rootParentCreated = true;
      dynamicFolderMenuIds.push(MENU_ROOT_PARENT_ID);
      await createMenuItem({
        id: MENU_ROOT_PARENT_ID,
        parentId: MENU_ROOT_ID,
        title: '根目录',
        contexts: MEDIA_MENU_CONTEXTS,
        enabled: true,
      });
      dynamicFolderMenuIds.push(MENU_ROOT_FOLDER_ID);
      await createMenuItem({
        id: MENU_ROOT_FOLDER_ID,
        parentId: MENU_ROOT_PARENT_ID,
        title: '保存至此',
        contexts: MEDIA_MENU_CONTEXTS,
        enabled: true,
      });
    };

    let separatorCreated = false;
    for (const item of buildSaveMenuTree(outcome.folders, hints)) {
      if (item.kind === 'separator') {
        if (separatorCreated) continue;
        separatorCreated = true;
        dynamicFolderMenuIds.push(MENU_SEPARATOR_ID);
        await createMenuItem({
          id: MENU_SEPARATOR_ID,
          type: 'separator',
          parentId: MENU_ROOT_ID,
          contexts: MEDIA_MENU_CONTEXTS,
        });
        // 根目录父菜单紧随分割线之后（拖拽树中库名父节点位于列表顶部）
        await createRootParentMenu();
        continue;
      }
      await createFolderSubmenu(MENU_ROOT_ID, item.folder);
    }
    if (!rootParentCreated) {
      // 无分割线（仅最近或仅一级目录）时根目录排在列表末尾
      await createRootParentMenu();
    }
  })().finally(() => {
    folderMenuRefreshPromise = null;
  });

  return folderMenuRefreshPromise;
}

async function refreshConnectionState(): Promise<void> {
  const outcome = await probeSerpentConnection();
  const nextState = outcome.kind === 'connected' ? 'connected' : 'disconnected';
  connectionState = nextState;
  setToolbarIcon(nextState === 'connected');
  await refreshFolderMenus();
}

/**
 * Fast path for content-script probes: ping only, then reply.
 * Folder contextMenus rebuild is deferred — awaiting it here made
 * `serpent-connection-status` miss sendResponse on large libraries
 * (message port closed → drag menu always showed 未连接 while the
 * toolbar icon was already bright). Serpent-a8mm.
 */
async function probeAndReplyConnectionState(): Promise<'connected' | 'disconnected'> {
  const outcome = await probeSerpentConnection();
  const nextState = outcome.kind === 'connected' ? 'connected' : 'disconnected';
  connectionState = nextState;
  setToolbarIcon(nextState === 'connected');
  void refreshFolderMenus();
  return nextState;
}

function scheduleConnectionChecks(): void {
  chrome.alarms.create(CONNECTION_ALARM, { periodInMinutes: 0.5 });
  void refreshConnectionState();
}

/** 启动/安装路径统一入口：先建菜单，再注册防盗链 Referer 规则，最后开始连接检查。 */
async function bootstrapExtension(): Promise<void> {
  await installMenus();
  await installHotlinkRules();
  scheduleConnectionChecks();
}

function showNotification(notification: UserNotification): void {
  void readExtensionSaveBehavior().then((behavior) => {
    if (!behavior.notificationsEnabled) return;
    notificationSequence += 1;
    chrome.notifications.create(
      `serpent-save-${Date.now()}-${notificationSequence}`,
      {
        type: 'basic',
        iconUrl: 'icons/icon-128.png',
        title: notification.title,
        message: notification.message,
      },
      () => {
        void chrome.runtime.lastError;
      },
    );
  });
}

async function rememberRecentFolder(
  targetFolderId: string | null,
  folders: readonly ExtensionFolderOption[],
): Promise<void> {
  const validFolderIds = new Set(folders.map((folder) => folder.folderId));
  const recentFolderIds = await readRecentFolderIds();
  await writeRecentFolderIds(
    pushRecentFolderId(recentFolderIds, targetFolderId, validFolderIds),
  );
}

interface SaveResultSummary {
  notification: UserNotification;
  ok: boolean;
  assetId?: string;
  retryable?: boolean;
  targetFolderId?: string | null;
}

type SaveFeedbackPayload =
  | { state: 'saving'; feedbackId?: string }
  | {
      state: 'done';
      feedbackId?: string;
      ok: boolean;
      title: string;
      message: string;
      assetId?: string;
      targetFolderId?: string | null;
      retryable?: boolean;
      retryRequest?: Record<string, unknown>;
      openFileAccessHelp?: boolean;
    };

let feedbackSeq = 0;

function nextFeedbackId(): string {
  feedbackSeq += 1;
  return `bg-save-${Date.now()}-${feedbackSeq}`;
}

async function saveIntentAndNotify(intent: SaveIntent): Promise<SaveResultSummary> {
  const behavior = await readExtensionSaveBehavior();
  const outcome = await saveMediaViaBrowser(intent, behavior);
  if (outcome.kind === 'accepted') {
    const foldersOutcome = await fetchSerpentFolders();
    if (foldersOutcome.kind === 'ok') {
      const folderId =
        typeof intent.targetFolderId === 'string' ? intent.targetFolderId : null;
      await rememberRecentFolder(folderId, foldersOutcome.folders);
      await refreshFolderMenus();
    }
  }
  const notification = notificationForOutcome(outcome);
  showNotification(notification);
  return {
    notification,
    ok: outcome.kind === 'accepted',
    ...(outcome.kind === 'accepted' && outcome.assetId ? { assetId: outcome.assetId } : {}),
    ...(notification.retryable ? { retryable: true } : {}),
    ...(intent.targetFolderId !== undefined ? { targetFolderId: intent.targetFolderId } : {}),
  };
}

const MAX_LOCAL_UPLOAD_BYTES = 32 * 1024 * 1024;

function decodeBase64Payload(value: string): ArrayBuffer | undefined {
  if (!/^[A-Za-z0-9+/]*={0,2}$/u.test(value) || value.length % 4 !== 0) {
    return undefined;
  }
  try {
    const binary = atob(value);
    if (binary.length === 0 || binary.length > MAX_LOCAL_UPLOAD_BYTES) return undefined;
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index);
    }
    return bytes.buffer;
  } catch {
    return undefined;
  }
}

async function saveLocalUploadAndNotify(input: {
  kind: LocalUploadIntent['kind'];
  bodyBase64: string;
  contentType: string;
  filename: string;
  targetFolderId?: string | null;
}): Promise<SaveResultSummary> {
  const body = decodeBase64Payload(input.bodyBase64);
  if (!body) {
    const notification: UserNotification = {
      title: '无法保存本地图片',
      message: '本地图片过大或无法读取，请改用网页图片或系统导入。',
      retryable: false,
    };
    showNotification(notification);
    return { notification, ok: false };
  }

  const behavior = await readExtensionSaveBehavior();
  const outcome = await deliverSaveUpload(
    {
      kind: input.kind,
      ...(input.targetFolderId === undefined ? {} : { targetFolderId: input.targetFolderId }),
    },
    {
      body,
      contentType: input.contentType,
      filename: input.filename,
    },
    behavior,
  );

  if (outcome.kind === 'accepted') {
    const foldersOutcome = await fetchSerpentFolders();
    if (foldersOutcome.kind === 'ok') {
      await rememberRecentFolder(
        typeof input.targetFolderId === 'string' ? input.targetFolderId : null,
        foldersOutcome.folders,
      );
      await refreshFolderMenus();
    }
  }

  const notification = notificationForOutcome(outcome);
  showNotification(notification);
  return {
    notification,
    ok: outcome.kind === 'accepted',
    ...(outcome.kind === 'accepted' && outcome.assetId ? { assetId: outcome.assetId } : {}),
    ...(notification.retryable ? { retryable: true } : {}),
    ...(input.targetFolderId !== undefined ? { targetFolderId: input.targetFolderId } : {}),
  };
}

/** 把保存进度/结果气泡发送到当前标签页；受限页或无 content script 时降级到扩展角标。 */
function notifySaveFeedback(
  tab: { id?: number; url?: string } | undefined,
  payload: SaveFeedbackPayload,
): void {
  const badgeKind: 'saving' | 'success' | 'error' =
    payload.state === 'saving' ? 'saving' : payload.ok ? 'success' : 'error';

  if (!tab?.id || isRestrictedTabUrl(tab.url)) {
    flashActionBadge(badgeKind, tab?.id);
    return;
  }

  chrome.tabs.sendMessage(
    tab.id,
    { type: 'serpent-save-feedback', ...payload },
    () => {
      if (chrome.runtime.lastError) {
        flashActionBadge(badgeKind, tab.id);
      }
    },
  );
}

async function saveOnlineAndNotify(intent: SaveOnlineIntent): Promise<SaveResultSummary> {
  const outcome = await deliverSaveOnline(intent);
  const notification = notificationForOutcome(outcome);
  showNotification(notification);
  return {
    notification,
    ok: outcome.kind === 'accepted',
    ...(outcome.kind === 'accepted' && outcome.assetId ? { assetId: outcome.assetId } : {}),
    ...(notification.retryable ? { retryable: true } : {}),
    ...(intent.targetFolderId !== undefined ? { targetFolderId: intent.targetFolderId } : {}),
  };
}

async function handleContextMenuClick(
  info: SerpentContextMenuClickData,
): Promise<void> {
  if (connectionState !== 'connected') {
    const notification: UserNotification = {
      title: '桌面端 Serpent 未启动',
      message: '请先启动 Serpent 桌面应用并打开资源库，再重新保存。',
      retryable: false,
    };
    showNotification(notification);
    notifySaveFeedback(info.tab, {
      state: 'done',
      ok: false,
      title: notification.title,
      message: notification.message,
    });
    return;
  }

  if (info.menuItemId === MENU_SAVE_WEBPAGE_ID || info.menuItemId === MENU_SAVE_ONLINE_VIDEO_ID) {
    const isVideoMenu = info.menuItemId === MENU_SAVE_ONLINE_VIDEO_ID;
    const rawUrl = isVideoMenu
      ? (info.srcUrl ?? info.pageUrl ?? info.tab?.url)
      : (info.linkUrl ?? info.pageUrl ?? info.tab?.url);
    if (!rawUrl || (!rawUrl.startsWith('http://') && !rawUrl.startsWith('https://'))) {
      const notification = {
        title: '无法保存到 Serpent',
        message: '仅支持收藏 http:// 或 https:// 网页与在线视频链接。',
      };
      showNotification(notification);
      notifySaveFeedback(info.tab, { state: 'done', ok: false, ...notification });
      return;
    }
    const feedbackId = nextFeedbackId();
    notifySaveFeedback(info.tab, { state: 'saving', feedbackId });
    const onlineIntent: SaveOnlineIntent = {
      url: rawUrl,
      kind: isVideoMenu ? 'video' : 'webpage',
      ...(info.linkUrl === undefined && info.tab?.title ? { title: info.tab.title } : {}),
    };
    const summary = await saveOnlineAndNotify(onlineIntent);
    notifySaveFeedback(info.tab, {
      state: 'done',
      feedbackId,
      ok: summary.ok,
      title: summary.notification.title,
      message: summary.notification.message,
      ...(summary.assetId ? { assetId: summary.assetId } : {}),
      ...(summary.retryable
        ? {
            retryable: true,
            retryRequest: {
              type: 'serpent-save-online-request',
              ...onlineIntent,
            },
          }
        : {}),
    });
    return;
  }

  if (info.menuItemId === MENU_SAVE_AUDIO_LINK_ID) {
    const intent = saveIntentFromContextMenu({
      mediaType: info.mediaType,
      pageUrl: info.pageUrl ?? info.tab?.url,
      srcUrl: info.srcUrl,
      linkUrl: info.linkUrl,
    });
    if (!intent) {
      const notification = {
        title: '无法保存到 Serpent',
        message: '这个音频或页面不是可下载的 HTTP(S) 地址。',
      };
      showNotification(notification);
      notifySaveFeedback(info.tab, { state: 'done', ok: false, ...notification });
      return;
    }
    const feedbackId = nextFeedbackId();
    notifySaveFeedback(info.tab, { state: 'saving', feedbackId });
    const summary = await saveIntentAndNotify(intent);
    notifySaveFeedback(info.tab, {
      state: 'done',
      feedbackId,
      ok: summary.ok,
      title: summary.notification.title,
      message: summary.notification.message,
      ...(summary.assetId ? { assetId: summary.assetId } : {}),
      ...(summary.retryable
        ? {
            retryable: true,
            retryRequest: { type: 'serpent-save-request', intent },
          }
        : {}),
    });
    return;
  }

  const targetFolderId = parseFolderMenuId(info.menuItemId);
  if (targetFolderId === undefined) return;

  const intent = saveIntentFromContextMenu({
    mediaType: info.mediaType,
    pageUrl: info.pageUrl,
    srcUrl: info.srcUrl,
    linkUrl: info.linkUrl,
  });
  if (!intent) {
    if (isFileUrl(info.srcUrl) || isFileUrl(info.pageUrl ?? info.tab?.url)) {
      const fileAccessAllowed = await checkFileSchemeAccess();
      if (!fileAccessAllowed) {
        const notification = {
          title: FILE_ACCESS_GUIDANCE.title,
          message: FILE_ACCESS_GUIDANCE.message,
        };
        showNotification(notification);
        notifySaveFeedback(info.tab, {
          state: 'done',
          ok: false,
          title: notification.title,
          message: notification.message,
          openFileAccessHelp: true,
        });
        return;
      }
      if (info.tab?.id !== undefined && isFileUrl(info.srcUrl)) {
        const feedbackId = nextFeedbackId();
        notifySaveFeedback(info.tab, { state: 'saving', feedbackId });
        chrome.tabs.sendMessage(
          info.tab.id,
          {
            type: 'serpent-local-context-save-request',
            feedbackId,
            mediaUrl: info.srcUrl,
            kind:
              info.mediaType === 'video'
                ? 'video'
                : info.mediaType === 'audio'
                  ? 'audio'
                  : 'image',
            targetFolderId,
          },
          () => {
            if (chrome.runtime.lastError) {
              flashActionBadge('error', info.tab?.id);
              showNotification({
                title: FILE_ACCESS_GUIDANCE.title,
                message: FILE_ACCESS_GUIDANCE.message,
              });
            }
          },
        );
        return;
      }
    }
    showNotification({
      title: '无法保存到 Serpent',
      message: '这个媒体或页面不是可下载的 HTTP(S) 地址。',
    });
    notifySaveFeedback(info.tab, {
      state: 'done',
      ok: false,
      title: '无法保存到 Serpent',
      message: '这个媒体或页面不是可下载的 HTTP(S) 地址。',
    });
    return;
  }

  const feedbackId = nextFeedbackId();
  notifySaveFeedback(info.tab, { state: 'saving', feedbackId });
  const fullIntent: SaveIntent = {
    ...intent,
    targetFolderId,
  };
  const summary = await saveIntentAndNotify(fullIntent);
  notifySaveFeedback(info.tab, {
    state: 'done',
    feedbackId,
    ok: summary.ok,
    title: summary.notification.title,
    message: summary.notification.message,
    ...(summary.assetId ? { assetId: summary.assetId } : {}),
    targetFolderId,
    ...(summary.retryable
      ? {
          retryable: true,
          retryRequest: { type: 'serpent-save-request', intent: fullIntent },
        }
      : {}),
  });
}

chrome.runtime.onInstalled.addListener(() => {
  void bootstrapExtension();
});

chrome.runtime.onStartup.addListener(() => {
  void bootstrapExtension();
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name !== CONNECTION_ALARM) return;
  void refreshConnectionState();
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || typeof message !== 'object') return;

  const type = Reflect.get(message, 'type');

  if (type === 'serpent-connection-status') {
    void probeAndReplyConnectionState()
      .then((kind) => {
        sendResponse({ kind });
      })
      .catch(() => {
        sendResponse({
          kind: connectionState === 'connected' ? 'connected' : 'disconnected',
        });
      });
    return true;
  }

  if (type === 'serpent-list-folders') {
    void (async () => {
      const outcome = await fetchSerpentFolders();
      if (outcome.kind === 'ok') {
        const recentFolderIds = await readRecentFolderIds();
        const hints = buildSaveMenuFolderHints(
          outcome.folders,
          recentFolderIds,
          outcome.recentBrowsedFolderIds,
        );
        sendResponse({
          kind: 'ok',
          folders: sortFoldersForSaveMenu(outcome.folders, hints),
          recentFolderIds: hints.savedRecentIds,
          recentBrowsedFolderIds: hints.browsedRecentIds,
          libraryDisplayName: outcome.libraryDisplayName,
        });
        return;
      }
      sendResponse({ kind: outcome.kind });
    })();
    return true;
  }

  if (type === 'serpent-save-request') {
    void (async () => {
      if (connectionState !== 'connected') {
        const notification = {
          title: '无法保存到 Serpent',
          message: '请先启动 Serpent 桌面应用并打开资源库。',
        };
        showNotification(notification);
        sendResponse({ notification });
        return;
      }

      const intentValue = Reflect.get(message, 'intent');
      if (!intentValue || typeof intentValue !== 'object') {
        sendResponse({
          notification: {
            title: '无法保存到 Serpent',
            message: '保存请求无效。',
          },
        });
        return;
      }

      const kind = Reflect.get(intentValue, 'kind');
      const sourcePageUrl = Reflect.get(intentValue, 'sourcePageUrl');
      const mediaUrl = Reflect.get(intentValue, 'mediaUrl');
      const targetFolderId = Reflect.get(intentValue, 'targetFolderId');
      if (
        (kind !== 'image' && kind !== 'video' && kind !== 'audio') ||
        typeof sourcePageUrl !== 'string' ||
        typeof mediaUrl !== 'string'
      ) {
        sendResponse({
          notification: {
            title: '无法保存到 Serpent',
            message: '这个媒体或页面不是可下载的 HTTP(S) 地址。',
          },
        });
        return;
      }

      const saveIntent: SaveIntent = {
        kind,
        sourcePageUrl,
        mediaUrl,
        targetFolderId:
          targetFolderId === null || typeof targetFolderId === 'string'
            ? targetFolderId
            : undefined,
      };
      const summary = await saveIntentAndNotify(saveIntent);
      sendResponse(summary);
    })();
    return true;
  }

  if (type === 'serpent-local-save-request') {
    void (async () => {
      if (connectionState !== 'connected') {
        const notification = {
          title: '无法保存到 Serpent',
          message: '请先启动 Serpent 桌面应用并打开资源库。',
        };
        showNotification(notification);
        sendResponse({ notification });
        return;
      }

      const kind = Reflect.get(message, 'kind');
      const bodyBase64 = Reflect.get(message, 'bodyBase64');
      const contentType = Reflect.get(message, 'contentType');
      const filename = Reflect.get(message, 'filename');
      const targetFolderId = Reflect.get(message, 'targetFolderId');
      if (
        (kind !== 'image' && kind !== 'video' && kind !== 'audio') ||
        typeof bodyBase64 !== 'string' ||
        typeof contentType !== 'string' ||
        typeof filename !== 'string' ||
        (targetFolderId !== undefined &&
          targetFolderId !== null &&
          typeof targetFolderId !== 'string')
      ) {
        sendResponse({
          notification: {
            title: '无法保存到 Serpent',
            message: '本地媒体保存请求无效。',
          },
        });
        return;
      }

      const summary = await saveLocalUploadAndNotify({
        kind,
        bodyBase64,
        contentType,
        filename,
        ...(targetFolderId === undefined ? {} : { targetFolderId }),
      });
      sendResponse(summary);
    })();
    return true;
  }

  if (type === 'serpent-save-online-request') {
    void (async () => {
      if (connectionState !== 'connected') {
        const notification = {
          title: '无法保存到 Serpent',
          message: '请先启动 Serpent 桌面应用并打开资源库。',
        };
        showNotification(notification);
        sendResponse({ notification });
        return;
      }
      const url = Reflect.get(message, 'url');
      const kind = Reflect.get(message, 'kind');
      const title = Reflect.get(message, 'title');
      const targetFolderId = Reflect.get(message, 'targetFolderId');
      if (typeof url !== 'string' || (kind !== undefined && kind !== 'webpage' && kind !== 'video')) {
        sendResponse({
          notification: {
            title: '无法保存到 Serpent',
            message: '在线链接请求无效。',
          },
        });
        return;
      }
      const summary = await saveOnlineAndNotify({
        url,
        ...(kind ? { kind } : {}),
        ...(typeof title === 'string' && title.trim() ? { title: title.trim() } : {}),
        ...(targetFolderId === null || typeof targetFolderId === 'string' ? { targetFolderId } : {}),
      });
      sendResponse(summary);
    })();
    return true;
  }

  if (type === 'serpent-undo-asset') {
    void (async () => {
      const assetId = Reflect.get(message, 'assetId');
      if (typeof assetId !== 'string' || !assetId.trim()) {
        sendResponse({ ok: false, reason: '缺少资产 ID。' });
        return;
      }
      const outcome = await undoSavedAsset(assetId.trim());
      sendResponse(outcome);
    })();
    return true;
  }

  if (type === 'serpent-move-asset') {
    void (async () => {
      const assetId = Reflect.get(message, 'assetId');
      const targetFolderId = Reflect.get(message, 'targetFolderId');
      if (
        typeof assetId !== 'string' ||
        !assetId.trim() ||
        (targetFolderId !== null && typeof targetFolderId !== 'string')
      ) {
        sendResponse({ ok: false, reason: '移动参数无效。' });
        return;
      }
      const outcome = await moveSavedAsset(assetId.trim(), targetFolderId);
      if (outcome.ok) {
        const foldersOutcome = await fetchSerpentFolders();
        if (foldersOutcome.kind === 'ok') {
          await rememberRecentFolder(targetFolderId, foldersOutcome.folders);
          await refreshFolderMenus();
        }
      }
      sendResponse(outcome);
    })();
    return true;
  }

  if (type === 'serpent-check-file-access') {
    void checkFileSchemeAccess().then((allowed) => {
      sendResponse({ allowed, extensionId: chrome.runtime?.id ?? null });
    });
    return true;
  }

  if (type === 'serpent-open-extension-details') {
    const opened = openExtensionDetailsPage();
    sendResponse({ ok: opened });
    return true;
  }
});

if (chrome.contextMenus.onShown) {
  chrome.contextMenus.onShown.addListener((info) => {
    if (
      info.contexts.includes('image') ||
      info.contexts.includes('video') ||
      info.contexts.includes('audio') ||
      info.contexts.includes('page') ||
      info.contexts.includes('link')
    ) {
      void refreshConnectionState();
    }
  });
}

chrome.contextMenus.onClicked.addListener((info) => {
  void handleContextMenuClick(info);
});

void bootstrapExtension();
