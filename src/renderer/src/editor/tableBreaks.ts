import type { EditorView } from '@milkdown/kit/prose/view';
import type { EditorState } from '@milkdown/kit/prose/state';
import { Plugin } from '@milkdown/kit/prose/state';
import { $nodeSchema, $prose, $remark } from '@milkdown/kit/utils';

import { markdownExtensionPlugin } from './markdownExtension';
import type { MdNode } from './mdastTypes';

/* ============================================================
 * 表格单元格内 Enter = 换行（<br>），Ctrl/Cmd+Enter = 退出表格。
 *
 * 背景：Milkdown gfm 的 tableKeymap 把 Enter/Mod-Enter 都绑给 exitTable，
 * 单元格里按 Enter 会直接跳到表格下方——想在格内敲多行只能手动写 <br>。
 * 方案：
 * - $prose handleKeyDown 在单元格内拦截裸 Enter（含 Shift+Enter）并插入
 *   cell_break 原子换行节点；带 Ctrl/Meta/Alt 的 Enter 返回 false，交给
 *   tableKeymap 的 exitTable（Mod-Enter）；IME composing 放行。
 * - 为什么不用 hardbreak 节点：commonmark 的 paragraph toMarkdown 用
 *   serializeText 会丢弃**段尾**的 hardbreak（避免把空行写成 <br />），
 *   单元格里在行尾按 Enter 保存就丢换行；且 commonmark 的
 *   remarkPreserveEmptyLine 会把 <br> html 节点从 mdast 删除。
 *   独立节点 cell_break 不受这两条规则影响。
 * - 解析端：remark 插件在 commonmark 之前运行（createEditor 里先于
 *   commonmark 注册），把 tableCell 子树内值为 <br>/<br/> 的 html 节点
 *   换成 cellBreak mdast 节点（赶在 preserve-empty-line 删除之前）。
 * - 序列化端：cell_break → mdast cellBreak → 自定义 handler 输出 <br>。
 * ============================================================ */

/** 是否处于表格单元格（table_cell / table_header 的 tableRole 为 cell/header_cell） */
function inTableCell(state: EditorState): boolean {
  const $from = state.selection.$from;
  for (let d = $from.depth; d > 0; d--) {
    const role = $from.node(d).type.spec.tableRole as string | undefined;
    if (role === 'cell' || role === 'header_cell') return true;
    if (role === 'table') return false;
  }
  return false;
}

/** 单元格内换行节点（原子 <br>；leafText 为 \n，与 hardbreak 的文本语义一致） */
export const cellBreakSchema = $nodeSchema('cell_break', () => ({
  inline: true,
  group: 'inline',
  atom: true,
  selectable: false,
  attrs: {},
  parseDOM: [{ tag: 'br[data-type="cell-break"]' }],
  toDOM: () => ['br', { 'data-type': 'cell-break' }],
  leafText: () => '\n',
  parseMarkdown: {
    match: ({ type }) => type === 'cellBreak',
    runner: (state, _node, type) => {
      state.addNode(type);
    }
  },
  toMarkdown: {
    match: (node) => node.type.name === 'cell_break',
    runner: (state) => {
      state.addNode('cellBreak');
    }
  }
}));

export const tableBreakKeymap = $prose(() => {
  return new Plugin({
    props: {
      handleKeyDown(view: EditorView, event: KeyboardEvent): boolean {
        if (event.key !== 'Enter' || event.isComposing) return false;
        if (!inTableCell(view.state)) return false;
        // Ctrl/Meta/Alt+Enter 让位给 tableKeymap 的 exitTable（Mod-Enter）
        if (event.ctrlKey || event.metaKey || event.altKey) return false;
        const cellBreak = view.state.schema.nodes.cell_break;
        if (!cellBreak) return false;
        event.preventDefault();
        const { state } = view;
        if (!state.selection.empty) {
          view.dispatch(state.tr.deleteSelection());
        }
        view.dispatch(view.state.tr.replaceSelectionWith(cellBreak.create()));
        return true;
      }
    }
  });
});

/** <br> 判定（大小写/自闭合/空白容忍） */
const BR_TAG_RE = /^\s*<br\s*\/?>\s*$/i;
const CELL_BREAK_TYPE = 'cellBreak';

/** mdast 变换：tableCell 子树内的 <br> html 节点 / break 节点 → cellBreak 节点 */
function transformTableCellBreaks(node: MdNode, insideCell = false): void {
  if (!Array.isArray(node.children)) return;
  const inCell = insideCell || node.type === 'tableCell';
  if (inCell) {
    node.children = node.children.map((child) => {
      if (child.type === 'html' && typeof child.value === 'string' && BR_TAG_RE.test(child.value)) {
        return { type: CELL_BREAK_TYPE };
      }
      if (child.type === 'break') {
        return { type: CELL_BREAK_TYPE };
      }
      return child;
    });
  }
  for (const child of node.children) transformTableCellBreaks(child, inCell);
}

export const remarkTableBreaksPlugin = $remark('REMARK_TABLE_BREAKS', () => () => (tree) => {
  transformTableCellBreaks(tree as unknown as MdNode);
});

/** mdast cellBreak 序列化：表格单元格内输出 <br> */
export const tableBreakStringifyPlugin = markdownExtensionPlugin('REMARK_TABLE_BREAK_STRINGIFY', {
  handlers: {
    cellBreak(): string {
      return '<br>';
    }
  }
});
