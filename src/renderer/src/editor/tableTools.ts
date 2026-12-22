import { Plugin } from '@milkdown/kit/prose/state';
import type { EditorView } from '@milkdown/kit/prose/view';
import {
  addColumnAfter,
  addColumnBefore,
  deleteColumn,
  deleteRow,
  deleteTable,
  addRowAfter,
  addRowBefore,
  selectedRect
} from '@milkdown/kit/prose/tables';
import type { EditorState } from '@milkdown/kit/prose/state';
import { $prose } from '@milkdown/kit/utils';

/* ============================================================
 * 表格可视化编辑工具条：
 * 光标位于表格内时，在表格上方浮现行列操作按钮。
 * 纯 DOM 实现（无框架依赖），命令来自 prosemirror-tables。
 * ============================================================ */

interface ToolButtonDef {
  label: string;
  title: string;
  command: (
    state: EditorView['state'],
    dispatch: EditorView['dispatch'] | undefined,
    view: EditorView
  ) => boolean;
  danger?: boolean;
}

/** 整列对齐：当前选区所在列（含表头）所有单元格同时设置 alignment */
function setColumnAlignment(alignment: 'left' | 'center' | 'right') {
  return (state: EditorState, dispatch: ((tr: EditorState['tr']) => void) | undefined): boolean => {
    if (findTablePosInState(state) === null) return false;
    const rect = selectedRect(state);
    const cells = rect.map.cellsInRect({
      left: rect.left,
      top: 0,
      right: rect.right,
      bottom: rect.map.height
    });
    const tr = state.tr;
    for (const cellPos of cells) {
      const node = rect.table.nodeAt(cellPos);
      if (!node) continue;
      if (node.attrs.alignment === alignment) continue;
      tr.setNodeMarkup(rect.tableStart + cellPos, null, { ...node.attrs, alignment });
    }
    if (tr.docChanged && dispatch) dispatch(tr);
    return true;
  };
}

function findTablePosInState(state: EditorState): number | null {
  const $from = state.selection.$from;
  for (let depth = $from.depth; depth > 0; depth--) {
    const node = $from.node(depth);
    if (node.type.name === 'table') return $from.before(depth);
  }
  return null;
}

const BUTTONS: (ToolButtonDef | 'sep')[] = [
  { label: '↑ 行', title: '在上方插入行', command: addRowBefore },
  { label: '↓ 行', title: '在下方插入行', command: addRowAfter },
  { label: '← 列', title: '在左侧插入列', command: addColumnBefore },
  { label: '→ 列', title: '在右侧插入列', command: addColumnAfter },
  'sep',
  { label: '左', title: '左对齐', command: setColumnAlignment('left') },
  { label: '中', title: '居中对齐', command: setColumnAlignment('center') },
  { label: '右', title: '右对齐', command: setColumnAlignment('right') },
  'sep',
  {
    label: '✂ 行',
    title: '删除当前行',
    command: deleteRow,
    danger: true
  },
  {
    label: '✂ 列',
    title: '删除当前列',
    command: deleteColumn,
    danger: true
  },
  'sep',
  {
    label: '✕ 表格',
    title: '删除整个表格',
    command: deleteTable,
    danger: true
  }
];

/** 工具条与表格之间的垂直间距 */
const TOOLBAR_GAP_PX = 8;
/** 工具条与视口边缘的最小留白 */
const VIEWPORT_MARGIN_PX = 6;
/** 工具条与视口右侧的最小间距 */
const TOOLBAR_SIDE_GAP_PX = 12;

let toolbarEl: HTMLElement | null = null;
let activeView: EditorView | null = null;
let positionTimer: number | undefined;

function findTablePos(view: EditorView): number | null {
  const $from = view.state.selection.$from;
  for (let depth = $from.depth; depth > 0; depth--) {
    const node = $from.node(depth);
    if (node.type.name === 'table') return $from.before(depth);
  }
  return null;
}

function ensureToolbar(): HTMLElement {
  if (toolbarEl && toolbarEl.isConnected) return toolbarEl;

  const bar = document.createElement('div');
  bar.id = 'typewren-table-tools';

  const runCommand =
    (command: ToolButtonDef['command']) =>
    (event: Event): void => {
      event.preventDefault();
      const view = activeView;
      if (!view || view.isDestroyed) return;

      // 仅当光标仍在表格内时执行，避免按钮残留导致的误操作
      if (findTablePos(view) === null) {
        hide();
        return;
      }

      command(view.state, view.dispatch, view);
      view.focus();
      sync(view);
    };

  for (const def of BUTTONS) {
    if (def === 'sep') {
      const sep = document.createElement('span');
      sep.className = 'tt-sep';
      bar.appendChild(sep);
      continue;
    }

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = def.label;
    btn.title = def.title;
    if (def.danger) btn.classList.add('danger');
    btn.addEventListener('pointerdown', runCommand(def.command));
    bar.appendChild(btn);
  }

  document.body.appendChild(bar);
  toolbarEl = bar;
  return bar;
}

function positionToolbar(view: EditorView, tablePos: number): void {
  const tableDom = view.nodeDOM(tablePos) as HTMLElement | null;
  if (!tableDom || !toolbarEl) return;

  // 锚定真实 table 元素（NodeView 外层还包含粘性滚动条，不能把滚动条算进表底）
  const anchor = (tableDom.querySelector('table') ?? tableDom) as HTMLElement;
  const rect = anchor.getBoundingClientRect();
  const barRect = toolbarEl.getBoundingClientRect();

  let top = rect.top - barRect.height - TOOLBAR_GAP_PX;
  if (top < VIEWPORT_MARGIN_PX) top = rect.bottom + TOOLBAR_GAP_PX;

  let left = rect.left;
  const maxLeft = window.innerWidth - barRect.width - TOOLBAR_SIDE_GAP_PX;
  if (left > maxLeft) left = Math.max(VIEWPORT_MARGIN_PX, maxLeft);

  toolbarEl.style.top = `${Math.round(top)}px`;
  toolbarEl.style.left = `${Math.round(left)}px`;
}

function sync(view: EditorView): void {
  // 先做纯 selection 判定（$from 深度遍历，零布局读）：光标不在表内直接收起——
  // 普通打字的热路径不再触碰 offsetParent/rect（曾逐键强制回流）
  const tablePos = findTablePos(view);
  // checkVisibility 替代 offsetParent===null（后者是强制布局读）：
  // 同为"编辑器隐藏（源码模式 display:none）则不显示工具条"的语义
  if (tablePos === null || !view.dom.isConnected || !view.dom.checkVisibility()) {
    hide();
    return;
  }

  ensureToolbar().classList.add('visible');
  positionToolbar(view, tablePos);
}

/**
 * 异步合并调度：布局测量（nodeDOM + getBoundingClientRect + 写 style）不进
 * 事务/输入处理器的同步路径，30ms 尾沿把连续击键/滚动折叠成每 30ms 至多一次。
 * setTimeout 而非 rAF——无头（--test）窗口 rAF 会被节流（见 AGENTS 坑家族）。
 */
function scheduleSync(): void {
  if (positionTimer !== undefined) return;
  positionTimer = window.setTimeout(() => {
    positionTimer = undefined;
    const view = activeView;
    if (view && !view.isDestroyed) sync(view);
  }, 30);
}

function hide(): void {
  toolbarEl?.classList.remove('visible');
}

export const tableTools = $prose(() => {
  return new Plugin({
    view(editorView: EditorView) {
      activeView = editorView;

      const onReposition = (): void => {
        if (activeView && !activeView.isDestroyed && toolbarEl?.classList.contains('visible')) {
          scheduleSync();
        }
      };

      window.addEventListener('resize', onReposition);
      window.addEventListener('scroll', onReposition, true);

      sync(editorView);

      return {
        update(view: EditorView): void {
          activeView = view;
          scheduleSync();
        },
        destroy(): void {
          window.removeEventListener('resize', onReposition);
          window.removeEventListener('scroll', onReposition, true);
          window.clearTimeout(positionTimer);
          positionTimer = undefined;
          // 工具条建于 document.body（不随编辑器 DOM 一起消失），destroy 必须
          // remove——hide() 只是收起，元素与按钮监听会残留到窗口关闭
          toolbarEl?.remove();
          toolbarEl = null;
          activeView = null;
        }
      };
    }
  });
});
