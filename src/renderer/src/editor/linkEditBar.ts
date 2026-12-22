import type { EditorView } from '@milkdown/kit/prose/view';
import type { Mark } from '@milkdown/kit/prose/model';
import type { Plugin as ProsePlugin } from '@milkdown/kit/prose/state';
import { Plugin, PluginKey } from '@milkdown/kit/prose/state';
import { $prose } from '@milkdown/kit/utils';

import { isSafeLinkHref } from '../util/link';

/* ============================================================
 * 已有链接编辑条（光标/选区位于 link mark 内时浮现）
 * - 浮层 #link-edit-bar 挂 body（fixed，按链接文本 rect 定位并视口钳制）：
 *   URL 输入框 + 「应用」+「移除链接」；
 * - 应用：isSafeLinkHref 校验通过后对这条链接整段 removeMark + addMark
 *   （保留 title，不改文字）；非法地址不提交并标红提示；
 * - 移除：删除链接 mark 保留文字；
 * - Esc / 点击浮层外部 / 滚动时收起；
 * - Ctrl+点击打开链接由 linkOpenPlugin 负责（本插件不拦点击）。
 * ============================================================ */

const barKey = new PluginKey('typewrenLinkEditBar');
const BAR_ID = 'link-edit-bar';

interface LinkRange {
  mark: Mark;
  from: number;
  to: number;
}

/** 取选区处的 link mark，并把范围扩展到整段连续链接文本 */
function linkAtSelection(view: EditorView): LinkRange | null {
  const { state } = view;
  const markType = state.schema.marks.link;
  if (!markType) return null;
  const { from, to } = state.selection;

  let mark: Mark | null = null;
  if (from === to) {
    const $pos = state.doc.resolve(from);
    mark =
      markType.isInSet($pos.marks()) ??
      ($pos.nodeAfter ? markType.isInSet($pos.nodeAfter.marks) : null) ??
      ($pos.nodeBefore ? markType.isInSet($pos.nodeBefore.marks) : null) ??
      null;
  } else {
    state.doc.nodesBetween(from, to, (node) => {
      if (mark) return false;
      if (node.isText) mark = markType.isInSet(node.marks) ?? null;
      return !mark;
    });
  }
  if (!mark) return null;

  let start = from;
  let end = to;
  // 向外扩展：同一 link mark 连续的文本节点范围
  let grew = true;
  while (grew) {
    grew = false;
    const before = state.doc.resolve(start);
    const prev = before.nodeBefore;
    if (prev && prev.isText && markType.isInSet(prev.marks)) {
      start -= prev.nodeSize;
      grew = true;
    }
    const after = state.doc.resolve(end);
    const next = after.nodeAfter;
    if (next && next.isText && markType.isInSet(next.marks)) {
      end += next.nodeSize;
      grew = true;
    }
  }
  if (start >= end) return null;
  return { mark, from: start, to: end };
}

class LinkEditBar {
  private bar: HTMLElement | null = null;
  private input: HTMLInputElement | null = null;
  private hint: HTMLElement | null = null;
  private view: EditorView | null = null;
  private target: LinkRange | null = null;

  attach(view: EditorView): void {
    this.view = view;
    document.addEventListener(
      'mousedown',
      (event) => {
        if (!this.bar) return;
        const t = event.target as Node | null;
        if (t && this.bar.contains(t)) return;
        if (t && view.dom.contains(t)) {
          // 编辑器内点击：选区变化由 update 处理；同一位置重复点击不产生事务，
          // 下一拍再评估一次（点同一链接也能重新弹出）
          window.setTimeout(() => {
            if (!view.isDestroyed) this.update(view);
          }, 0);
          return;
        }
        this.hide();
      },
      true
    );
    document.addEventListener(
      'scroll',
      () => {
        if (this.bar && this.bar.style.display !== 'none') this.hide();
      },
      true
    );
    view.dom.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && this.bar && this.bar.style.display !== 'none') {
        this.hide();
      }
    });
  }

  /** 浮层输入框是否聚焦（聚焦时刷新不重设输入值） */
  isInputFocused(): boolean {
    return !!this.input && document.activeElement === this.input;
  }

  update(view: EditorView): void {
    const link = linkAtSelection(view);
    if (!link) {
      this.hide();
      return;
    }
    const href = String(link.mark.attrs.href ?? '');
    if (
      this.isInputFocused() &&
      this.target &&
      this.target.from === link.from &&
      this.target.to === link.to &&
      String(this.target.mark.attrs.href ?? '') === href
    ) {
      return;
    }
    this.target = link;
    this.show(view, href);
  }

  private ensureBar(): void {
    if (this.bar) return;
    const bar = document.createElement('div');
    bar.id = BAR_ID;
    bar.className = 'link-edit-bar';
    bar.style.display = 'none';

    const input = document.createElement('input');
    input.id = 'link-edit-input';
    input.type = 'text';
    input.spellcheck = false;
    input.placeholder = '链接地址';
    input.title = '链接地址（Enter 应用 / Esc 取消）';

    const applyBtn = document.createElement('button');
    applyBtn.type = 'button';
    applyBtn.id = 'link-edit-apply';
    applyBtn.textContent = '应用';
    applyBtn.className = 'link-edit-btn primary';
    applyBtn.title = '应用新地址 (Enter)';

    const removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.id = 'link-edit-remove';
    removeBtn.textContent = '移除链接';
    removeBtn.className = 'link-edit-btn danger';
    removeBtn.title = '移除链接（保留文字）';

    const hint = document.createElement('span');
    hint.className = 'link-edit-hint';

    bar.append(input, applyBtn, removeBtn, hint);
    document.body.appendChild(bar);

    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        this.apply();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        this.hide();
      }
    });
    input.addEventListener('input', () => {
      if (this.hint) this.hint.textContent = '';
      input.classList.remove('invalid');
    });
    // 防止点击浮层按钮时编辑器失焦导致选区丢失。
    // 输入框必须放行默认行为——否则 mousedown preventDefault 会把 input 的聚焦
    // 一起阻止，用户点输入框打不了字（键入落到正文并替换整篇文档）。
    bar.addEventListener('mousedown', (event) => {
      if (event.target instanceof HTMLInputElement) return;
      event.preventDefault();
    });
    // 输入框保持焦点时编辑器选区不变：聚焦本身不改变 PM 选区（选区仍在链接内），
    // 无需额外保存；失焦后由 update() 依据当前选区刷新浮层。
    applyBtn.addEventListener('click', () => this.apply());
    removeBtn.addEventListener('click', () => this.removeLink());

    this.bar = bar;
    this.input = input;
    this.hint = hint;
  }

  private show(view: EditorView, href: string): void {
    this.ensureBar();
    if (!this.bar || !this.input || !this.target) return;
    const { from, to } = this.target;
    let start: { top: number; bottom: number; left: number; right: number };
    let end: { top: number; bottom: number };
    try {
      start = view.coordsAtPos(from);
      end = view.coordsAtPos(to);
    } catch {
      return;
    }
    const bar = this.bar;
    bar.style.display = 'flex';
    bar.classList.remove('invalid');
    this.input.value = href;
    this.input.classList.remove('invalid');
    if (this.hint) this.hint.textContent = '';

    const barRect = bar.getBoundingClientRect();
    let left = Math.min(start.left, window.innerWidth - barRect.width - 8);
    left = Math.max(8, left);
    let top = Math.max(start.bottom, end.bottom) + 8;
    if (top + barRect.height > window.innerHeight - 8) {
      top = Math.min(start.top, end.top) - barRect.height - 8;
    }
    top = Math.max(8, top);
    bar.style.left = `${Math.round(left)}px`;
    bar.style.top = `${Math.round(top)}px`;
  }

  private apply(): void {
    if (!this.view || !this.target || !this.input) return;
    const value = this.input.value.trim();
    if (!isSafeLinkHref(value)) {
      this.input.classList.add('invalid');
      if (this.hint) this.hint.textContent = '地址无效（仅支持 http/https/mailto 或相对路径）';
      return;
    }
    const view = this.view;
    const { from, to, mark } = this.target;
    const markType = view.state.schema.marks.link;
    if (!markType) return;
    const newMark = markType.create({ ...mark.attrs, href: value });
    view.dispatch(view.state.tr.removeMark(from, to, markType).addMark(from, to, newMark));
    this.target = { mark: newMark, from, to };
    if (this.hint) this.hint.textContent = '已应用';
    // 重新定位（链接文字长度可能未变，但保持简单）
    if (document.activeElement === this.input) this.input.blur();
    view.focus();
  }

  private removeLink(): void {
    if (!this.view || !this.target) return;
    const view = this.view;
    const { from, to } = this.target;
    const markType = view.state.schema.marks.link;
    if (!markType) return;
    view.dispatch(view.state.tr.removeMark(from, to, markType));
    this.hide();
    view.focus();
  }

  hide(): void {
    if (!this.bar) return;
    this.bar.style.display = 'none';
    this.target = null;
  }
}

export const linkEditBarPlugin = $prose((): ProsePlugin => {
  const controller = new LinkEditBar();
  return new Plugin({
    key: barKey,
    view(view: EditorView) {
      controller.attach(view);
      controller.update(view);
      return {
        update(v: EditorView) {
          controller.update(v);
        },
        destroy() {
          controller.hide();
        }
      };
    }
  });
});
