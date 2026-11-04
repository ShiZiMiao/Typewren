import type { Editor } from '@milkdown/kit/core';
import { editorViewCtx } from '@milkdown/kit/core';

export interface StatusBarRefs {
  wordCountEl: HTMLElement;
  cursorPosEl: HTMLElement;
}

/** 状态栏高频输入时的节流等待 */
const UPDATE_THROTTLE_MS = 80;

/** 统计：中文字符按字计，西文按单词计。
 * Han 用 \p{Script=Han}（u 标志）覆盖全部汉字区块——旧的手写区间
 * （U+3400-4DBF / 4E00-9FFF / F900-FAFF）漏掉扩展 B 及以后
 * （U+20000+，𠀀 之类生僻字/人名用字），这些字此前一个都不计数。 */
function countWords(text: string): number {
  const cjk = text.match(/\p{Script=Han}/gu) ?? [];
  const latinWords = text.match(/[A-Za-z0-9][A-Za-z0-9'_-]*/g) ?? [];
  return cjk.length + latinWords.length;
}

/** 将「文本起点到光标」的前缀换算为 行 / 列（1-based） */
function prefixToLineCol(prefix: string): { line: number; col: number } {
  const lines = prefix.split('\n');
  return { line: lines.length, col: (lines[lines.length - 1] ?? '').length + 1 };
}

let updateTimer: number | undefined;

export function updateStatusBar(
  editor: Editor,
  refs: StatusBarRefs,
  sourceState?: { text: string; pos: number } | null
): void {
  // 高频输入时节流，保持状态栏流畅
  window.clearTimeout(updateTimer);
  updateTimer = window.setTimeout(() => {
    let text = '';
    let prefix = '';

    if (sourceState) {
      // 源代码模式：基于 textarea 内容
      text = sourceState.text;
      prefix = text.slice(0, sourceState.pos);
    } else {
      // 渲染模式：基于 Milkdown 文档
      editor.action((ctx) => {
        const state = ctx.get(editorViewCtx).state;
        const doc = state.doc;
        text = doc.textBetween(0, doc.content.size, '\n', '\ufffd');
        prefix = doc.textBetween(0, state.selection.from, '\n', '\ufffd');
      });
    }

    const words = countWords(text);
    // 换行数单独数（不用 replace 全文复制再取长度——大文档白建一份副本）
    const chars = text.length - (text.match(/\n/g) ?? []).length;

    refs.wordCountEl.textContent =
      words === chars ? `字数 ${words}` : `字数 ${words} · 字符 ${chars}`;

    const { line, col } = prefixToLineCol(prefix);
    refs.cursorPosEl.textContent = `行 ${line}，列 ${col}`;
  }, UPDATE_THROTTLE_MS);
}
