import type { EditorView } from '@milkdown/kit/prose/view';
import type { Plugin as ProsePlugin } from '@milkdown/kit/prose/state';
import { Plugin, PluginKey } from '@milkdown/kit/prose/state';
import { Decoration, DecorationSet } from '@milkdown/kit/prose/view';
import { $prose } from '@milkdown/kit/utils';

import { screenPxToLocal } from '../ui/zoom';

/* ============================================================
 * 脚注引用点击跳转：
 * 点击正文里的脚注角标 sup[data-type="footnote_reference"]（CSS 已画成
 * pointer 可点）→ 滚动到对应的 footnote_definition 并短暂高亮。
 * 监听挂 view.dom 捕获阶段（与 linkOpen 同法，先于 PM 内部 handler）；
 * 只处理左键单击（Ctrl+点击留给链接/浏览器语义）。
 * 找不到定义时静默忽略。
 * 高亮用 PM Decoration（直接改 DOM class 会被视图重建覆盖）；
 * 1.2s 后自动清除；文档变化时 decoration 随 tr.mapping 自动映射。
 * ============================================================ */

const flashKey = new PluginKey<DecorationSet>('typewrenFootnoteNav');
const FLASH_MS = 1200;

/** 当前编辑器视图（单窗口单编辑器；timer 回调清高亮用） */
let activeView: EditorView | null = null;
let flashTimer: number | undefined;

function findDefinitionPos(view: EditorView, label: string): number | null {
  let found: number | null = null;
  view.state.doc.descendants((node, pos) => {
    if (node.type.name === 'footnote_definition' && String(node.attrs.label ?? '') === label) {
      found = pos;
      return false;
    }
    return true;
  });
  return found;
}

/** 把定义滚动进视口（内容区缩放换算见 screenPxToLocal）并高亮 */
function jumpToDefinition(view: EditorView, label: string): boolean {
  const pos = findDefinitionPos(view, label);
  if (pos === null) return false;
  const node = view.state.doc.nodeAt(pos);
  if (!node) return false;

  const dom = view.nodeDOM(pos);
  const container = view.dom.closest('#editor-container') as HTMLElement | null;
  if (dom instanceof HTMLElement && container) {
    const rect = dom.getBoundingClientRect();
    const containerRect = container.getBoundingClientRect();
    const delta = screenPxToLocal(container, rect.top - containerRect.top);
    const target =
      container.scrollTop + delta - Math.max(0, (container.clientHeight - rect.height) / 2);
    container.scrollTop = Math.max(0, target);
  }

  const deco = DecorationSet.create(view.state.doc, [
    Decoration.node(pos, pos + node.nodeSize, { class: 'footnote-flash' })
  ]);
  view.dispatch(view.state.tr.setMeta(flashKey, deco));

  if (flashTimer !== undefined) window.clearTimeout(flashTimer);
  flashTimer = window.setTimeout(() => {
    flashTimer = undefined;
    if (activeView && !activeView.isDestroyed) {
      activeView.dispatch(activeView.state.tr.setMeta(flashKey, null));
    }
  }, FLASH_MS);
  return true;
}

export const footnoteNavPlugin = $prose((): ProsePlugin => {
  return new Plugin({
    key: flashKey,
    state: {
      init: () => DecorationSet.empty,
      apply(tr, value) {
        const meta = tr.getMeta(flashKey) as DecorationSet | null | undefined;
        if (meta !== undefined) return meta ?? DecorationSet.empty;
        if (tr.docChanged && value !== DecorationSet.empty) {
          return value.map(tr.mapping, tr.doc);
        }
        return value;
      }
    },
    props: {
      decorations(state) {
        return flashKey.getState(state) ?? DecorationSet.empty;
      }
    },
    view(view: EditorView) {
      activeView = view;
      const onClick = (event: MouseEvent): void => {
        if (event.button !== 0) return;
        if (event.ctrlKey || event.metaKey) return;
        const target = event.target instanceof Element ? event.target : null;
        const sup = target?.closest('sup[data-type="footnote_reference"]');
        if (!sup) return;
        const label = sup.getAttribute('data-label') ?? '';
        if (!label) return;
        event.preventDefault();
        event.stopPropagation();
        jumpToDefinition(view, label);
      };
      view.dom.addEventListener('click', onClick, true);
      return {
        destroy() {
          view.dom.removeEventListener('click', onClick, true);
          if (flashTimer !== undefined) {
            window.clearTimeout(flashTimer);
            flashTimer = undefined;
          }
          if (activeView === view) activeView = null;
        }
      };
    }
  });
});
