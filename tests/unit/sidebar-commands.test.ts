import { afterEach, describe, expect, it, vi } from 'vitest';
import { requestConfirmation } from '../../src/renderer/local-confirmation';
vi.mock('../../src/renderer/local-confirmation', () => ({ requestConfirmation: vi.fn() }));

import { createCommandRegistry } from '../../src/renderer/commands/command-registry';
import type { ResolvedMenuItem } from '../../src/renderer/commands/command-types';
import {
  sidebarCommandDefinitions,
  type SidebarCommandActions,
  type SidebarCommandContext,
} from '../../src/renderer/commands/sidebar-commands';
import type { LinkedFolderSummary } from '../../src/shared/asset-types';

// REQ-COMMAND-001 / 切片 0015-D：侧边栏（文件夹 / 合集 / 智能合集）右键菜单
// 定义的等价性验证。每条规则对照 0015-D 之前 AssetContextMenu 的内联 JSX
// 条件；纯数据，node 环境。智能合集删除等待共享确认决策，
// 测试 mock 异步决策，核对确认 / 取消两条路径。

const registry = createCommandRegistry(sidebarCommandDefinitions);

const LINKED_FOLDER: LinkedFolderSummary = {
  folderId: 'folder-1',
  displayName: '外部素材库',
  status: 'available',
  assetCount: 12,
  absoluteRootPath: '/Volumes/Art/外部素材库',
  relativePath: '',
  linkedFolderId: 'folder-1',
  parentFolderId: null,
};

interface RecordedCall {
  readonly action: string;
  readonly args: readonly unknown[];
}

function makeActions(calls: RecordedCall[]): SidebarCommandActions {
  const record =
    (action: string) =>
    (...args: unknown[]): void => {
      calls.push({ action, args });
    };
  return {
    openFolderInFileManager: record('openFolderInFileManager'),
    createSubfolder: record('createSubfolder'),
    importLinkedFolderInto: record('importLinkedFolderInto'),
    renameFolder: record('renameFolder'),
    openLinkedRules: record('openLinkedRules'),
    copyFolderPath: record('copyFolderPath'),
    copyFolder: record('copyFolder'),
    pasteIntoFolder: record('pasteIntoFolder'),
    cloneFolder: record('cloneFolder'),
    expandFolderTree: record('expandFolderTree'),
    collapseFolderTree: record('collapseFolderTree'),
    moveFolder: record('moveFolder'),
    trashManagedFolder: record('trashManagedFolder'),
    deleteFolderFromDisk: record('deleteFolderFromDisk'),
    removeLinkedFolder: record('removeLinkedFolder'),
    renameOrganization: record('renameOrganization'),
    createSubcollection: record('createSubcollection'),
    editCollectionDetails: record('editCollectionDetails'),
    deleteOrganization: record('deleteOrganization'),
    renameSmartCollection: record('renameSmartCollection'),
    updateSmartCollection: record('updateSmartCollection'),
    deleteSmartCollection: record('deleteSmartCollection'),
  };
}

function makeCtx(
  overrides: Partial<SidebarCommandContext> = {},
): { ctx: SidebarCommandContext; calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  const ctx: SidebarCommandContext = {
    surface: 'sidebar',
    platform: 'mac',
    locale: 'zh-CN',
    selectedAssetIds: [],
    primaryAssetId: null,
    assetScope: 'none',
    trashMode: false,
    menuKind: 'folder',
    subjectId: 'folder-1',
    subjectName: '素材',
    locationKind: 'managed',
    status: undefined,
    linkedFolderResolved: false,
    actions: makeActions(calls),
    ...overrides,
  };
  return { ctx, calls };
}

function resolveIds(ctx: SidebarCommandContext): string[] {
  return registry.resolveMenu(ctx).map((item) => item.id);
}

function findItem(
  menu: readonly ResolvedMenuItem[],
  id: string,
): ResolvedMenuItem {
  const item = menu.find((candidate) => candidate.id === id);
  if (!item) throw new Error(`expected menu to contain "${id}"`);
  return item;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('文件夹分支：可见性矩阵（与历史内联 JSX 条件一致）', () => {
  it('managed：open / create / import-linked / rename / copy-paste-clone / trash 可见（移动到…已退役）', () => {
    const { ctx } = makeCtx();
    expect(resolveIds(ctx)).toEqual([
      'folder.create-subfolder',
      'folder.expand-all',
      'folder.collapse-all',
      'folder.import-linked',
      'folder.rename',
      'folder.open-in-file-manager',
      'folder.copy-path',
      'folder.copy',
      'folder.paste',
      'folder.clone',
      'folder.move-to-trash',
      'folder.delete-from-disk',
    ]);
  });

  // Serpent-316493 follow-up: the folder panel's blank area is the library root,
  // so its menu offers only the root-appropriate entries.
  it('库根（文件夹面板空白处）：只提供打开/新建/导入链接/粘贴/复制路径', () => {
    const { ctx } = makeCtx({ isLibraryRoot: true });
    expect(resolveIds(ctx)).toEqual([
      'folder.create-subfolder',
      'folder.expand-all',
      'folder.collapse-all',
      'folder.import-linked',
      'folder.open-in-file-manager',
      'folder.copy-path',
      'folder.paste',
    ]);
  });

  it('库根的「新建」按根级文案显示（新建文件夹，而非新建子文件夹）', () => {
    const { ctx } = makeCtx({ isLibraryRoot: true });
    expect(findItem(registry.resolveMenu(ctx), 'folder.create-subfolder').label).toBe(
      '新建文件夹',
    );
    const { ctx: folderCtx } = makeCtx();
    expect(
      findItem(registry.resolveMenu(folderCtx), 'folder.create-subfolder').label,
    ).toBe('新建子文件夹');
  });

  it('库根的创建/导入/粘贴命令把 subjectId 透传（App 侧再把根 sentinel 映射为 null）', () => {
    const { ctx, calls } = makeCtx({ isLibraryRoot: true });
    const menu = registry.resolveMenu(ctx);
    for (const id of [
      'folder.create-subfolder',
      'folder.import-linked',
      'folder.paste',
    ]) {
      expect(findItem(menu, id).disabled).toBe(false);
    }
    registry.get('folder.create-subfolder')?.run(ctx);
    registry.get('folder.import-linked')?.run(ctx);
    registry.get('folder.paste')?.run(ctx);
    expect(calls).toEqual([
      { action: 'createSubfolder', args: ['folder-1'] },
      { action: 'importLinkedFolderInto', args: ['folder-1'] },
      { action: 'pasteIntoFolder', args: ['folder-1'] },
    ]);
  });

  it('linked 根：按普通文件夹提供创建、重命名、粘贴、删除等基础操作', () => {    const { ctx } = makeCtx({
      locationKind: 'linked',
      status: 'available',
      linkedFolderResolved: true,
      linkedFolder: LINKED_FOLDER,
      isLinkedRoot: true,
    });
    expect(resolveIds(ctx)).toEqual([
      'folder.create-subfolder',
      'folder.expand-all',
      'folder.collapse-all',
      'folder.rename',
      'folder.open-in-file-manager',
      'folder.copy-path',
      'folder.copy',
      'folder.paste',
      'folder.delete-from-disk',
      'folder.remove-from-library',
    ]);
  });

  it('linked 子文件夹：基础文件夹操作可见且不显示移除资源库', () => {
    const { ctx } = makeCtx({
      locationKind: 'linked',
      status: 'available',
      linkedFolderResolved: true,
      linkedFolder: LINKED_FOLDER,
      isLinkedRoot: false,
      linkedRelativePath: 'props/wood',
    });
    expect(resolveIds(ctx)).toEqual([
      'folder.create-subfolder',
      'folder.expand-all',
      'folder.collapse-all',
      'folder.rename',
      'folder.open-in-file-manager',
      'folder.copy-path',
      'folder.copy',
      'folder.paste',
      'folder.delete-from-disk',
    ]);
  });

  it('linked 但未解析出摘要：linked-rules 隐藏（对应历史 linkedFolder && 条件）', () => {
    const { ctx } = makeCtx({
      locationKind: 'linked',
      status: 'available',
      linkedFolderResolved: false,
      isLinkedRoot: true,
    });
    expect(resolveIds(ctx)).toEqual([
      'folder.create-subfolder',
      'folder.expand-all',
      'folder.collapse-all',
      'folder.rename',
      'folder.open-in-file-manager',
      'folder.copy-path',
      'folder.copy',
      'folder.paste',
      'folder.delete-from-disk',
      'folder.remove-from-library',
    ]);
  });

  it('linked + offline：open / copy-path 保持可见但以统一原因禁用', () => {
    const { ctx } = makeCtx({
      locationKind: 'linked',
      status: 'offline',
      linkedFolderResolved: true,
      linkedFolder: { ...LINKED_FOLDER, status: 'offline' },
      isLinkedRoot: true,
    });
    const menu = registry.resolveMenu(ctx);
    expect(resolveIds(ctx)).toEqual([
      'folder.create-subfolder',
      'folder.expand-all',
      'folder.collapse-all',
      'folder.rename',
      'folder.open-in-file-manager',
      'folder.copy-path',
      'folder.copy',
      'folder.paste',
      'folder.delete-from-disk',
      'folder.remove-from-library',
    ]);
    for (const id of [
      'folder.open-in-file-manager',
      'folder.copy-path',
      'folder.copy',
    ]) {
      expect(findItem(menu, id)).toMatchObject({
        disabled: true,
        disabledReason: '链接文件夹当前离线',
      });
    }
  });

  it('linked + available：open / copy-path 启用（无禁用原因）', () => {
    const { ctx } = makeCtx({
      locationKind: 'linked',
      status: 'available',
      linkedFolderResolved: true,
      linkedFolder: LINKED_FOLDER,
      isLinkedRoot: true,
    });
    const menu = registry.resolveMenu(ctx);
    for (const item of menu) {
      expect(item.disabled, item.id).toBe(false);
      expect(item.disabledReason, item.id).toBeNull();
    }
  });

  it('managed 即使携带 status 也不触发离线禁用（离线语义仅属链接文件夹）', () => {
    const { ctx } = makeCtx({ locationKind: 'managed', status: 'offline' });
    const menu = registry.resolveMenu(ctx);
    for (const item of menu) {
      expect(item.disabled, item.id).toBe(false);
    }
  });
});

describe('文件夹分支：快捷键展示（Serpent-vf8x）', () => {
  it('managed 菜单显示新建/重命名/回收站平台标签', () => {
    const mac = makeCtx({ platform: 'mac' });
    const macMenu = registry.resolveMenu(mac.ctx);
    expect(findItem(macMenu, 'folder.create-subfolder').shortcutLabel).toBe(
      '⌘⇧N',
    );
    expect(findItem(macMenu, 'folder.rename').shortcutLabel).toBe('F2');
    expect(findItem(macMenu, 'folder.move-to-trash').shortcutLabel).toBe(
      '⌘⌫',
    );

    const win = makeCtx({ platform: 'windows' });
    const winMenu = registry.resolveMenu(win.ctx);
    expect(findItem(winMenu, 'folder.create-subfolder').shortcutLabel).toBe(
      'Ctrl+Shift+N',
    );
    expect(findItem(winMenu, 'folder.rename').shortcutLabel).toBe('F2');
    expect(findItem(winMenu, 'folder.move-to-trash').shortcutLabel).toBe(
      'Delete',
    );
    expect(findItem(winMenu, 'folder.copy-path').shortcutLabel).toBe(
      'Ctrl+Shift+C',
    );
    expect(findItem(macMenu, 'folder.copy-path').shortcutLabel).toBe('⌥⌘C');
  });

  it('linked 子文件夹的操作使用虚拟目录 id（删除走强制删除，不再有系统回收站）', () => {
    const { ctx, calls } = makeCtx({
      locationKind: 'linked',
      status: 'available',
      subjectId: 'lfv:folder-1/props/wood',
      linkedFolderResolved: true,
      linkedFolder: LINKED_FOLDER,
      isLinkedRoot: false,
      linkedRelativePath: 'props/wood',
    });
    const run = (id: string) => registry.get(id)?.run(ctx);

    run('folder.create-subfolder');
    run('folder.rename');
    run('folder.paste');
    run('folder.move-to-trash');
    run('folder.delete-from-disk');

    expect(calls).toEqual([
      { action: 'createSubfolder', args: ['lfv:folder-1/props/wood'] },
      { action: 'renameFolder', args: ['lfv:folder-1/props/wood', '素材'] },
      { action: 'pasteIntoFolder', args: ['lfv:folder-1/props/wood'] },
      { action: 'deleteFolderFromDisk', args: ['lfv:folder-1/props/wood', '素材'] },
    ]);
    // 2026-09-15 用户决定：链接文件夹不再有「移入回收站」。即使命令被直接调用，
    // 它也必须对链接目标不可见——旧的逐文件系统回收站路径因此不再可达。
    expect(resolveIds(ctx)).not.toContain('folder.move-to-trash');
  });
});

describe('文件夹分支：平台条件标题', () => {
  it('mac → 在 Finder 中显示；windows → 在文件浏览器中显示', () => {
    const mac = makeCtx({ platform: 'mac' });
    expect(
      findItem(registry.resolveMenu(mac.ctx), 'folder.open-in-file-manager')
        .label,
    ).toBe('在 Finder 中显示');
    expect(
      findItem(registry.resolveMenu(mac.ctx), 'folder.open-in-file-manager')
        .shortcutLabel,
    ).toBe('⌘⇧S');
    const windows = makeCtx({ platform: 'windows' });
    expect(
      findItem(
        registry.resolveMenu(windows.ctx),
        'folder.open-in-file-manager',
      ).label,
    ).toBe('在文件浏览器中显示');
  });

  it.each([
    ['folder.create-subfolder', '新建子文件夹'],
    ['folder.import-linked', '创建链接文件夹'],
    ['folder.expand-all', '展开所有'],
    ['folder.collapse-all', '收起所有'],
    ['folder.rename', '重命名…'],
    ['folder.copy-path', '复制文件夹路径'],
    ['folder.copy', '复制'],
    ['folder.paste', '粘贴'],
    ['folder.clone', '克隆'],
  ] as const)('%s 标题为「%s」（与历史渲染一致）', (id, expected) => {
    const { ctx } = makeCtx();
    expect(findItem(registry.resolveMenu(ctx), id).label).toBe(expected);
  });

  it('folder.move-to 保留注册但已从菜单隐藏（Serpent-nno6）', () => {
    const { ctx } = makeCtx();
    const def = registry.get('folder.move-to');
    const title =
      typeof def?.title === 'function' ? def.title(ctx) : def?.title;
    expect(title).toBe('移动到…');
    expect(resolveIds(ctx)).not.toContain('folder.move-to');
  });

  it('folder.linked-rules 仍注册，但不出现在文件夹菜单', () => {
    const { ctx } = makeCtx({
      locationKind: 'linked',
      linkedFolderResolved: true,
      linkedFolder: LINKED_FOLDER,
    });
    const def = registry.get('folder.linked-rules');
    expect(
      typeof def?.title === 'function' ? def.title(ctx) : def?.title,
    ).toBe('链接规则…');
    expect(resolveIds(ctx)).not.toContain('folder.linked-rules');
  });
});

describe('合集 / 智能合集分支：三项恒可见且恒启用', () => {
  it('organization：rename / edit-details / delete 全部可见、全部启用', () => {
    const { ctx } = makeCtx({
      menuKind: 'organization',
      subjectId: 'col-1',
      subjectName: '年度合集',
      locationKind: undefined,
    });
    const menu = registry.resolveMenu(ctx);
    expect(menu.map((item) => item.id)).toEqual([
      'collection.create-subcollection',
      'collection.rename',
      'collection.edit-details',
      'collection.delete',
    ]);
    expect(menu.map((item) => item.label)).toEqual([
      '新建子合集',
      '重命名合集',
      '编辑合集详情',
      '删除合集',
    ]);
    for (const item of menu) {
      expect(item.disabled, item.id).toBe(false);
      expect(item.disabledReason, item.id).toBeNull();
    }
  });

  it('smart-collection：rename / update-query / delete 全部可见、全部启用', () => {
    const { ctx } = makeCtx({
      menuKind: 'smart-collection',
      subjectId: 'smart-1',
      subjectName: '我的智能合集',
      locationKind: undefined,
    });
    const menu = registry.resolveMenu(ctx);
    expect(menu.map((item) => item.id)).toEqual([
      'smart-collection.rename',
      'smart-collection.update-query',
      'smart-collection.delete',
    ]);
    expect(menu.map((item) => item.label)).toEqual([
      '重命名智能合集',
      '用当前条件更新',
      '删除智能合集',
    ]);
    for (const item of menu) {
      expect(item.disabled, item.id).toBe(false);
      expect(item.disabledReason, item.id).toBeNull();
    }
  });

  it('menuKind 互斥：合集上下文不出现文件夹 / 智能合集项', () => {
    const { ctx } = makeCtx({
      menuKind: 'organization',
      locationKind: 'managed',
    });
    const ids = resolveIds(ctx);
    expect(ids.some((id) => id.startsWith('folder.'))).toBe(false);
    expect(ids.some((id) => id.startsWith('smart-collection.'))).toBe(false);
  });
});

describe('danger 处理：注册表核心无 danger 字段，红色样式留在 JSX', () => {
  it('删除项的解析结果不携带 danger（与 0015-B/C 相同，JSX 按历史位置声明）', () => {
    const { ctx } = makeCtx({
      menuKind: 'organization',
      locationKind: undefined,
    });
    const menu = registry.resolveMenu(ctx);
    for (const item of menu) {
      expect('danger' in item, item.id).toBe(false);
    }
  });
});

describe('run 委托到 actions 回调包', () => {
  it.each([
    [
      'folder.open-in-file-manager',
      {},
      'openFolderInFileManager',
      ['folder-1'],
    ],
    ['folder.create-subfolder', {}, 'createSubfolder', ['folder-1']],
    ['folder.expand-all', {}, 'expandFolderTree', ['folder-1']],
    ['folder.collapse-all', {}, 'collapseFolderTree', ['folder-1']],
    ['folder.rename', {}, 'renameFolder', ['folder-1', '素材']],
    ['folder.copy-path', {}, 'copyFolderPath', ['folder-1']],
    ['folder.copy', {}, 'copyFolder', ['folder-1']],
    ['folder.paste', {}, 'pasteIntoFolder', ['folder-1']],
    ['folder.clone', {}, 'cloneFolder', ['folder-1']],
    ['folder.move-to', {}, 'moveFolder', [['folder-1']]],
    [
      'folder.move-to-trash',
      {},
      'trashManagedFolder',
      ['folder-1', '素材'],
    ],
    [
      // 2026-09-15 用户决定：链接文件夹没有「移入回收站」，只保留强制删除。
      'folder.delete-from-disk',
      {
        locationKind: 'linked',
        isLinkedRoot: true,
        linkedFolderResolved: true,
        linkedFolder: LINKED_FOLDER,
      },
      'deleteFolderFromDisk',
      ['folder-1', '素材'],
    ],
    [
      'folder.delete-from-disk',
      {},
      'deleteFolderFromDisk',
      ['folder-1', '素材'],
    ],
    [
      'folder.remove-from-library',
      {
        locationKind: 'linked',
        isLinkedRoot: true,
        linkedFolderResolved: true,
        linkedFolder: LINKED_FOLDER,
      },
      'removeLinkedFolder',
      ['folder-1', '素材'],
    ],
    [
      'collection.rename',
      { menuKind: 'organization', subjectId: 'col-1', subjectName: '年度合集' },
      'renameOrganization',
      ['col-1', '年度合集'],
    ],
    [
      'collection.edit-details',
      { menuKind: 'organization', subjectId: 'col-1', subjectName: '年度合集' },
      'editCollectionDetails',
      ['col-1'],
    ],
    [
      'smart-collection.rename',
      {
        menuKind: 'smart-collection',
        subjectId: 'smart-1',
        subjectName: '我的智能合集',
      },
      'renameSmartCollection',
      ['smart-1', '我的智能合集'],
    ],
    [
      'smart-collection.update-query',
      {
        menuKind: 'smart-collection',
        subjectId: 'smart-1',
        subjectName: '我的智能合集',
      },
      'updateSmartCollection',
      ['smart-1'],
    ],
  ] as const)(
    '%s 以 subjectId/subjectName 转调 %s',
    (id, overrides, expectedAction, expectedArgs) => {
      const { ctx, calls } = makeCtx(overrides);
      const def = registry.get(id);
      expect(def).toBeDefined();
      void def?.run(ctx);
      expect(calls).toEqual([{ action: expectedAction, args: expectedArgs }]);
    },
  );

  it('folder.linked-rules 把 ctx.linkedFolder 原样透传给 openLinkedRules', () => {
    const { ctx, calls } = makeCtx({
      locationKind: 'linked',
      linkedFolderResolved: true,
      linkedFolder: LINKED_FOLDER,
    });
    void registry.get('folder.linked-rules')?.run(ctx);
    expect(calls).toEqual([
      { action: 'openLinkedRules', args: [LINKED_FOLDER] },
    ]);
  });

  it('folder.linked-rules 在 linkedFolder 缺失时落空（防御；visible 已先行拦截）', () => {
    const { ctx, calls } = makeCtx({
      locationKind: 'linked',
      linkedFolderResolved: false,
    });
    void registry.get('folder.linked-rules')?.run(ctx);
    expect(calls).toEqual([]);
  });
});

describe('删除命令的确认由界面动作统一处理', () => {
  it('collection.delete：直接委托到界面动作', () => {
    const { ctx, calls } = makeCtx({
      menuKind: 'organization',
      subjectId: 'col-1',
      subjectName: '年度合集',
      locationKind: undefined,
    });
    void registry.get('collection.delete')?.run(ctx);
    expect(calls).toEqual([
      { action: 'deleteOrganization', args: ['col-1', '年度合集'] },
    ]);
  });

  it('collection.delete：不在命令层读取 window.confirm', () => {
    const { ctx, calls } = makeCtx({
      menuKind: 'organization',
      subjectId: 'col-1',
      subjectName: '年度合集',
      locationKind: undefined,
    });
    void registry.get('collection.delete')?.run(ctx);
    expect(calls).toEqual([
      { action: 'deleteOrganization', args: ['col-1', '年度合集'] },
    ]);
  });

  it('smart-collection.delete：confirm 通过 → 删除；文案与历史一致', async () => {
    vi.mocked(requestConfirmation).mockResolvedValue(true);
    const { ctx, calls } = makeCtx({
      menuKind: 'smart-collection',
      subjectId: 'smart-1',
      subjectName: '我的智能合集',
      locationKind: undefined,
    });
    await registry.get('smart-collection.delete')?.run(ctx);
    expect(requestConfirmation).toHaveBeenCalledWith('删除智能合集"我的智能合集"？');
    expect(calls).toEqual([
      { action: 'deleteSmartCollection', args: ['smart-1', '我的智能合集'] },
    ]);
  });

  it('smart-collection.delete：confirm 取消 → 不调用任何 action', async () => {
    vi.mocked(requestConfirmation).mockResolvedValue(false);
    const { ctx, calls } = makeCtx({
      menuKind: 'smart-collection',
      subjectId: 'smart-1',
      subjectName: '我的智能合集',
      locationKind: undefined,
    });
    await registry.get('smart-collection.delete')?.run(ctx);
    expect(calls).toEqual([]);
  });
});

describe('注册表完整性', () => {
  it('24 条定义全部注册且 id 唯一（createCommandRegistry 未抛错）', () => {
    expect(registry.list().map((def) => def.id)).toEqual([
      'folder.create-subfolder',
      'folder.expand-all',
      'folder.collapse-all',
      'folder.import-linked',
      'folder.rename',
      'folder.linked-rules',
      'folder.open-in-file-manager',
      'folder.copy-path',
      'folder.find-duplicates',
      'folder.cut',
      'folder.copy',
      'folder.paste',
      'folder.clone',
      'folder.move-to',
      'folder.move-to-trash',
      'folder.delete-from-disk',
      'folder.convert-to-regular',
      'folder.remove-from-library',
      'collection.create-subcollection',
      'collection.rename',
      'collection.edit-details',
      'collection.delete',
      'smart-collection.rename',
      'smart-collection.update-query',
      'smart-collection.delete',
    ]);
  });

  it('文件夹显示位置与复制路径同组，删除操作排在最后', () => {
    const { ctx } = makeCtx();
    const groups = registry.resolveMenu(ctx).map((item) => item.group);
    expect(groups).toEqual([
      'organize',
      'organize',
      'organize',
      'organize',
      'organize',
      'organize',
      'organize',
      'organize',
      'organize',
      'organize',
      'delete',
      'delete',
    ]);
  });
});


it('offers managed-folder cut with matching shortcuts and hides it for linked folders and the library root', () => {
  const { ctx } = makeCtx({ platform: 'windows' });
  const cut = vi.fn();
  const context = { ...ctx, actions: { ...ctx.actions, cutFolders: cut } };
  const item = registry.resolveMenu(context).find(item => item.id === 'folder.cut');
  expect(item?.disabled).toBe(false);
  expect(item?.shortcutLabel).toBe('Ctrl+X');
  registry.get('folder.cut')!.run(context);
  expect(cut).toHaveBeenCalledWith([ctx.subjectId]);
  expect(registry.resolveMenu({ ...context, isLibraryRoot: true }).some(item => item.id === 'folder.cut')).toBe(false);
  expect(registry.resolveMenu({ ...context, locationKind: 'linked' }).some(item => item.id === 'folder.cut')).toBe(false);
});

describe('folder.find-duplicates', () => {
  it('hidden when findDuplicatesInFolder action is omitted or menuKind is not folder', () => {
    const { ctx } = makeCtx();
    expect(resolveIds(ctx)).not.toContain('folder.find-duplicates');

    const findDuplicatesInFolder = vi.fn();
    const orgCtx: SidebarCommandContext = {
      ...ctx,
      menuKind: 'organization',
      locationKind: undefined,
      actions: { ...ctx.actions, findDuplicatesInFolder },
    };
    expect(resolveIds(orgCtx)).not.toContain('folder.find-duplicates');

    const smartCtx: SidebarCommandContext = {
      ...ctx,
      menuKind: 'smart-collection',
      locationKind: undefined,
      actions: { ...ctx.actions, findDuplicatesInFolder },
    };
    expect(resolveIds(smartCtx)).not.toContain('folder.find-duplicates');
  });

  it('visible and enabled on managed folder, invoking findDuplicatesInFolder(subjectId, subjectName)', () => {
    const findDuplicatesInFolder = vi.fn();
    const { ctx } = makeCtx({ locale: 'en' });
    const context: SidebarCommandContext = {
      ...ctx,
      actions: { ...ctx.actions, findDuplicatesInFolder },
    };
    const item = findItem(registry.resolveMenu(context), 'folder.find-duplicates');
    expect(item.label).toBe('Find duplicate assets…');
    expect(item.group).toBe('organize');
    expect(item.disabled).toBe(false);
    expect(item.disabledReason).toBeNull();

    void registry.get('folder.find-duplicates')?.run(context);
    expect(findDuplicatesInFolder).toHaveBeenCalledWith('folder-1', '素材');
  });

  it('visible and enabled on available linked root and linked child folder', () => {
    const findDuplicatesInFolder = vi.fn();
    const { ctx: rootBase } = makeCtx({
      locationKind: 'linked',
      status: 'available',
      linkedFolderResolved: true,
      linkedFolder: LINKED_FOLDER,
      isLinkedRoot: true,
      subjectId: 'folder-1',
      subjectName: '外部素材库',
    });
    const rootCtx: SidebarCommandContext = {
      ...rootBase,
      actions: { ...rootBase.actions, findDuplicatesInFolder },
    };
    const rootItem = findItem(registry.resolveMenu(rootCtx), 'folder.find-duplicates');
    expect(rootItem.label).toBe('查找重复资源…');
    expect(rootItem.disabled).toBe(false);
    void registry.get('folder.find-duplicates')?.run(rootCtx);
    expect(findDuplicatesInFolder).toHaveBeenCalledWith('folder-1', '外部素材库');

    const { ctx: childBase } = makeCtx({
      locationKind: 'linked',
      status: 'available',
      linkedFolderResolved: true,
      linkedFolder: LINKED_FOLDER,
      isLinkedRoot: false,
      linkedRelativePath: 'props/wood',
      subjectId: 'lfv:folder-1/props/wood',
      subjectName: 'wood',
    });
    const childCtx: SidebarCommandContext = {
      ...childBase,
      actions: { ...childBase.actions, findDuplicatesInFolder },
    };
    const childItem = findItem(registry.resolveMenu(childCtx), 'folder.find-duplicates');
    expect(childItem.disabled).toBe(false);
    void registry.get('folder.find-duplicates')?.run(childCtx);
    expect(findDuplicatesInFolder).toHaveBeenCalledWith('lfv:folder-1/props/wood', 'wood');
  });

  it('visible but disabled with offlineReason on offline linked folder', () => {
    const findDuplicatesInFolder = vi.fn();
    const { ctx } = makeCtx({
      locationKind: 'linked',
      status: 'offline',
      linkedFolderResolved: true,
      linkedFolder: { ...LINKED_FOLDER, status: 'offline' },
      isLinkedRoot: true,
    });
    const context: SidebarCommandContext = {
      ...ctx,
      actions: { ...ctx.actions, findDuplicatesInFolder },
    };
    const item = findItem(registry.resolveMenu(context), 'folder.find-duplicates');
    expect(item).toMatchObject({
      disabled: true,
      disabledReason: '链接文件夹当前离线',
    });
  });

  it('visible and enabled on library root, passing folderId: null', () => {
    const findDuplicatesInFolder = vi.fn();
    const { ctx } = makeCtx({
      isLibraryRoot: true,
      subjectId: '__library_root__',
      subjectName: '资源库',
    });
    const context: SidebarCommandContext = {
      ...ctx,
      actions: { ...ctx.actions, findDuplicatesInFolder },
    };
    const item = findItem(registry.resolveMenu(context), 'folder.find-duplicates');
    expect(item.disabled).toBe(false);
    expect(item.disabledReason).toBeNull();

    void registry.get('folder.find-duplicates')?.run(context);
    expect(findDuplicatesInFolder).toHaveBeenCalledWith(null, '资源库');
  });
});
