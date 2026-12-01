import { clipboard, Menu, shell } from 'electron';
import type { BrowserWindow, ContextMenuParams, MenuItemConstructorOptions } from 'electron';

import { planLinkOpen } from './openLink';
import { suppressesUi } from './runMode';

/* ============================================================
 * 右键菜单（0.8.4，issue #2）
 * 此前应用没有任何右键菜单：Electron 不提供默认菜单，需自行监听
 * webContents 'context-menu'。菜单包含：
 * - 拼写建议（错词替换 / 添加到词典）
 * - 撤销/重做/剪切/复制/粘贴/全选（按 Chromium editFlags 启用）
 * - 外链「打开链接 / 复制链接地址」
 * 图片复制不需要单独菜单项：右键图片本身就会把选区落到该图片节点，
 * 「复制」经 webContents.copy() 触发渲染层 copy 事件 → 写真实位图
 * （editor/imageCopy.ts，见 AGENTS 决策 #27；实测右侧菜单的复制对
 * 未预先选中的图片同样生效）。
 * 关键坑：
 * 1. Menu.popup 不传 x/y：默认在鼠标当前位置弹出，避开 CSS px → 客户区
 *    DIP 的换算（决策 #7 的坑与此无关）。
 * 2. --test/--headless 不真实弹出：窗口已隐藏，popup 会弹到屏幕左上角
 *    （与 menu:popup 的抑制口径一致）。
 * 3. 链接项只对外链开放：params.linkURL 已按**页面基址**解析，相对链接
 *    在这里拿到的是应用目录下的错误路径；Ctrl+点击走渲染层原始 href。
 * ============================================================ */

/** 菜单用到的 Chromium 编辑状态（结构型，便于单测直接构造） */
export interface ContextMenuEditFlags {
  canUndo: boolean;
  canRedo: boolean;
  canCut: boolean;
  canCopy: boolean;
  canPaste: boolean;
  canSelectAll: boolean;
}

/** context-menu 参数中与本菜单相关的字段（结构型，便于单测直接构造） */
export interface ContextMenuParamsLike {
  linkURL: string;
  misspelledWord: string;
  dictionarySuggestions: readonly string[];
  editFlags: ContextMenuEditFlags;
}

export type ContextMenuRole = 'undo' | 'redo' | 'cut' | 'copy' | 'paste' | 'selectAll';

export type ContextMenuAction =
  | { kind: 'open-link'; href: string }
  | { kind: 'copy-link'; href: string }
  | { kind: 'replace-misspelling'; word: string }
  | { kind: 'add-to-dictionary'; word: string };

/** 菜单项描述（纯数据，toTemplate 再映射为 Electron 菜单项） */
export type ContextMenuEntry =
  | { type: 'separator' }
  | { type: 'role'; role: ContextMenuRole; label: string; enabled: boolean }
  | { type: 'action'; label: string; enabled: boolean; action: ContextMenuAction };

/** 拼写建议最多展示条数（Chromium 可能给出十几条） */
const MAX_SPELLING_SUGGESTIONS = 5;

/**
 * 构建右键菜单项（纯函数，unit.spec 直测）。
 * 顺序：拼写建议 → 编辑命令 → 图片复制 → 链接操作。
 */
export function buildContextMenuSpec(params: ContextMenuParamsLike): ContextMenuEntry[] {
  const entries: ContextMenuEntry[] = [];
  const flags = params.editFlags;

  if (params.misspelledWord.length > 0) {
    for (const word of params.dictionarySuggestions.slice(0, MAX_SPELLING_SUGGESTIONS)) {
      entries.push({
        type: 'action',
        label: word,
        enabled: true,
        action: { kind: 'replace-misspelling', word }
      });
    }
    // 没有建议时也保留「添加到词典」（浏览器原生菜单同款行为）
    if (params.dictionarySuggestions.length > 0) entries.push({ type: 'separator' });
    entries.push({
      type: 'action',
      label: '添加到词典',
      enabled: true,
      action: { kind: 'add-to-dictionary', word: params.misspelledWord }
    });
    entries.push({ type: 'separator' });
  }

  entries.push(
    { type: 'role', role: 'undo', label: '撤销', enabled: flags.canUndo },
    { type: 'role', role: 'redo', label: '重做', enabled: flags.canRedo },
    { type: 'separator' },
    { type: 'role', role: 'cut', label: '剪切', enabled: flags.canCut },
    { type: 'role', role: 'copy', label: '复制', enabled: flags.canCopy },
    { type: 'role', role: 'paste', label: '粘贴', enabled: flags.canPaste },
    { type: 'role', role: 'selectAll', label: '全选', enabled: flags.canSelectAll }
  );

  // 外链才提供打开/复制：相对链接的 linkURL 按页面基址（应用目录）解析，
  // 与文档目录无关，拿它操作会得到错误路径（本地链接走 Ctrl+点击，见决策 #24）
  const link = planLinkOpen(params.linkURL, null);
  if (link.action === 'external') {
    entries.push(
      { type: 'separator' },
      {
        type: 'action',
        label: '打开链接',
        enabled: true,
        action: { kind: 'open-link', href: link.url }
      },
      {
        type: 'action',
        label: '复制链接地址',
        enabled: true,
        action: { kind: 'copy-link', href: link.url }
      }
    );
  }

  return entries;
}

/** 执行菜单动作（副作用统一收口，渲染层不可达） */
function runAction(action: ContextMenuAction, win: BrowserWindow): void {
  if (win.isDestroyed()) return;
  switch (action.kind) {
    case 'open-link':
      void shell.openExternal(action.href);
      break;
    case 'copy-link':
      void clipboard.writeText(action.href).catch(() => {});
      break;
    case 'replace-misspelling':
      win.webContents.replaceMisspelling(action.word);
      break;
    case 'add-to-dictionary':
      win.webContents.session.addWordToSpellCheckerDictionary(action.word);
      break;
  }
}

function entryToTemplate(entry: ContextMenuEntry, win: BrowserWindow): MenuItemConstructorOptions {
  if (entry.type === 'separator') return { type: 'separator' };
  if (entry.type === 'role') {
    return { label: entry.label, role: entry.role, enabled: entry.enabled };
  }
  return {
    label: entry.label,
    enabled: entry.enabled,
    click: () => runAction(entry.action, win)
  };
}

/** 给窗口挂右键菜单（建窗时调用；测试/无头模式不真实弹出） */
export function attachContextMenu(win: BrowserWindow): void {
  win.webContents.on('context-menu', (_event, params: ContextMenuParams) => {
    if (suppressesUi()) return;
    const template = buildContextMenuSpec(params).map((entry) => entryToTemplate(entry, win));
    // 不传 x/y：默认在当前鼠标位置弹出，省去 CSS px → 客户区 DIP 的换算
    Menu.buildFromTemplate(template).popup({ window: win });
  });
}
