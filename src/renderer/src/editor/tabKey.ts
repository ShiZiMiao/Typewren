import type { EditorView } from '@milkdown/kit/prose/view';
import type { EditorState } from '@milkdown/kit/prose/state';
import { addRowAfter, goToNextCell } from '@milkdown/kit/prose/tables';
import { liftListItem, sinkListItem } from '@milkdown/kit/prose/schema-list';
import { $prose } from '@milkdown/kit/utils';
import { Plugin } from '@milkdown/kit/prose/state';

/* ============================================================
 * Tab 键行为：按上下文分派。
 * - 代码块：插入制表符 \t（保留缩进字符）；
 * - 列表项：直接调用 sinkListItem/liftListItem（Tab 缩进 / Shift+Tab 提升）。
 *   不用"return false 交给 keymap"：本插件是 $prose handleKeyDown，先于
 *   Milkdown 合并 keymap 执行；keymap 在首项 sink 失败时会返回 false，
 *   浏览器原生 Tab 焦点遍历随即把焦点移出编辑器——这里统一 preventDefault
 *   并吞掉按键（sink 失败时原地不动，焦点不逃逸）；
 * - 表格单元格：Tab 前进到下一格（goToNextCell）；已是末格时追加一行并移入
 *   新行；Shift+Tab 上一格（首格时原地不动）；
 * - 其余正文：插入制表符 \t。
 * 源码模式由 sourceMode.ts 的 keydown 处理（插入 \t）。
 * ============================================================ */

function inAncestor(state: EditorState, typeName: string): boolean {
  const $from = state.selection.$from;
  for (let d = $from.depth; d > 0; d--) {
    if ($from.node(d).type.name === typeName) return true;
  }
  return false;
}

function inTableCell(state: EditorState): boolean {
  const $from = state.selection.$from;
  for (let d = $from.depth; d > 0; d--) {
    const role = $from.node(d).type.spec.tableRole as string | undefined;
    if (role === 'cell' || role === 'header_cell') return true;
    if (role === 'table') return false;
  }
  return false;
}

/** Tab 进入下一格；末格自动追加一行（Shift+Tab 上一格，首格原地不动） */
function moveCell(view: EditorView, backward: boolean): void {
  const dir = backward ? -1 : 1;
  if (goToNextCell(dir)(view.state, view.dispatch, view)) return;
  if (backward) return;
  // 末格：追加一行后重新解析新行首格
  if (!addRowAfter(view.state, view.dispatch)) return;
  goToNextCell(1)(view.state, (tr) => view.dispatch(tr), view);
}

export const tabKeyPlugin = $prose(() => {
  return new Plugin({
    props: {
      handleKeyDown(view: EditorView, event: KeyboardEvent): boolean {
        if (event.key !== 'Tab' || event.altKey || event.ctrlKey || event.metaKey) {
          return false;
        }
        const { state } = view;

        // 表格：Tab 下一格（末格加行），Shift+Tab 上一格；边界时吞掉按键防焦点逃逸
        if (inTableCell(state)) {
          event.preventDefault();
          moveCell(view, event.shiftKey);
          return true;
        }

        // 列表项：Tab 缩进 / Shift+Tab 提升；边界时吞掉按键防焦点逃逸
        const listItem = state.schema.nodes.list_item;
        if (listItem && inAncestor(state, 'list_item')) {
          event.preventDefault();
          if (event.shiftKey) {
            liftListItem(listItem)(state, view.dispatch, view);
          } else {
            sinkListItem(listItem)(state, view.dispatch, view);
          }
          return true;
        }

        // 代码块内 Shift+Tab 不拦截；Tab 插 \t
        if (event.shiftKey) return false;
        event.preventDefault();
        // 代码块与正文都插入制表符
        const node = state.schema.text('\t');
        if (!node) return false;
        view.dispatch(state.tr.replaceSelectionWith(node));
        return true;
      }
    }
  });
});
