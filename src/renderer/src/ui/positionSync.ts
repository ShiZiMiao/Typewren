import type { Editor } from '@milkdown/kit/core';
import { editorViewCtx } from '@milkdown/kit/core';
import type { Node as ProseNode } from '@milkdown/kit/prose/model';
import { TextSelection } from '@milkdown/kit/prose/state';

import { screenPxToLocal } from './zoom';

/* ============================================================
 * 渲染 ↔ 源码视图的位置同步
 *
 * 动机：切换视图时用户希望光标/视口停在文档的**同一处**。
 * 两侧没有可逆的逐字符映射（渲染文本 ≠ Markdown 源码），
 * 故采用"文本匹配 + 比例兜底"两级策略：
 *   1) 剥离 Markdown 标记后的块/行文本匹配（精确/包含两档打分，最常见也最准）；
 *   2) 按块序号/行号比例落点（编辑造成失配时的兜底，保证总有目标）。
 * ============================================================ */

/**
 * 剥离行首结构符（# 标题 / - 列表 / > 引用 / ``` 代码）与行内 Markdown 语法壳，
 * 与 PM textContent 对齐（源码/渲染两侧匹配对比的统一口径）。
 * 只删**成对出现**的行内语法符（链接壳 / 转义 / 反引号 / **、*、~~、__），
 * 不全局删 `_`/`*`——词内下划线（fused_b、pure_t3、conf_mh）是纯文本，
 * CommonMark 不视为强调，PM textContent 会原样保留；全局删会导致
 * "源码侧剥过 ≠ PM 侧保留"，源码模式大纲/切换定位失效。
 * 注意：**不剥行首数字序号**（`1. ` / `5.1 `）——章节号标题在 PM 侧保留
 * 数字，源码侧也必须保留，否则"5.1 conf_mh"这类标题匹配失效。
 */
export function stripMarkup(line: string): string {
  return line
    .replace(/^\s{0,3}(#{1,6}\s+|[-*+]\s+(?:\[[ xX]\]\s+)?|>\s*|(?:```|~~~)\S*)/, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\\([\\`*_[\]{}~#])/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/~~([^~]+)~~/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .trim();
}

export interface SourceLine {
  start: number;
  content: string;
}

/** 源码文本按行切分（保留每行的源码偏移） */
export function sourceLines(text: string): SourceLine[] {
  const lines: SourceLine[] = [];
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\n') {
      lines.push({ start, content: text.slice(start, i) });
      start = i + 1;
    }
  }
  lines.push({ start, content: text.slice(start) });
  return lines;
}

/** 字符偏移 → 行号（越界归入首/尾行） */
export function lineAt(lines: SourceLine[], caret: number): number {
  if (lines.length === 0) return 0;
  let idx = 0;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].start <= caret) idx = i;
    else break;
  }
  return idx;
}

/** 把字符偏移换算为源码区内的光标 [{node, offset}]（contenteditable 可能被高亮拆成多文本节点） */
function locateCaretNode(
  el: HTMLElement,
  caret: number
): { startNode: Text; startOffset: number } | null {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let acc = 0;
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    if (caret <= acc + node.data.length) {
      return { startNode: node, startOffset: Math.min(caret - acc, node.data.length) };
    }
    acc += node.data.length;
  }
  return null;
}

/** 只设光标不滚动；返回是否成功（el 可能是分解高亮的 contenteditable） */
export function setSourceCaret(el: HTMLElement, caret: number): boolean {
  const hit = locateCaretNode(el, caret);
  if (!hit) return false;
  const selection = window.getSelection();
  if (!selection) return false;

  const range = document.createRange();
  range.setStart(hit.startNode, hit.startOffset);
  range.collapse(true);

  // 焦点放回源码区后再设选区（contenteditable focus 可能清空选区）
  selection.removeAllRanges();
  selection.addRange(range);
  if (document.activeElement !== el) {
    el.focus();
    selection.removeAllRanges();
    selection.addRange(range);
  }
  return true;
}

/**
 * 在源码视图定位到字符偏移：光标放点 + 滚动到视口。
 * el 为 contenteditable 源码区（可能被高亮拆成多个文本节点，需逐段累计定位）。
 * align 控制滚动对齐方式（top 与渲染模式跳转一致）；
 * behavior 控制滚动动画——视图切换要瞬时（auto），用户主动跳转（大纲）可平滑。
 */
export function placeSourceCaret(
  el: HTMLElement,
  caret: number,
  align: 'top' | 'center' = 'top',
  behavior: ScrollBehavior = 'smooth'
): boolean {
  if (!setSourceCaret(el, caret)) return false;
  scrollSourceCaretIntoView(el, align, behavior);
  return true;
}

/** 计算并滚动源码视区使光标落点对齐（纯滚动，不改光标） */
function scrollSourceCaretIntoView(
  el: HTMLElement,
  align: 'top' | 'center' = 'top',
  behavior: ScrollBehavior = 'smooth'
): void {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0) return;
  const rect = selection.getRangeAt(0).getBoundingClientRect();
  const containerRect = el.getBoundingClientRect();
  if (containerRect.height > 0 && rect.height > 0) {
    // rect 差值是屏幕像素（zoom 子树内 ×zoom），scrollTop 是局部单位——
    // 必须 ÷zoom 换算再相加（zoom≠100% 时旧公式偏移 zoom 倍）；
    // 容器高度用 clientHeight（恒为局部单位），不再混入 rect 的屏幕像素
    const local = (screenPx: number): number => screenPxToLocal(el, screenPx);
    const target =
      align === 'center'
        ? el.scrollTop +
          local(rect.top - containerRect.top) -
          el.clientHeight / 2 +
          local(rect.height) / 2
        : el.scrollTop + local(rect.top - containerRect.top);
    el.scrollTo({ top: Math.max(0, target), behavior });
  }
}

/** 退出源码模式时记录的锚点（光标行文本 + 行号比例）。
 *  fromViewport：源码光标已滚出视口（用户只是在源码里滚动阅读）时，
 *  锚点取自源码视口顶部可见行，而非光标所在行——切回渲染后停在正在读的位置。 */
export interface SourceExitAnchor {
  lineText: string;
  lineIndex: number;
  lineCount: number;
  fromViewport?: boolean;
}

/** 进入源码模式时捕获的渲染侧锚点（光标所在块；光标滚出视口时取视口顶部块） */
export interface EditorAnchor {
  /** 光标所在 textblock 的纯文本（depth-0 选区无 textblock 祖先时为空串） */
  blockText: string;
  /** 光标所在顶层块序号 / 块总数（比例兜底） */
  blockIndex: number;
  blockCount: number;
  /** true = 锚点取自视口顶部块（光标不在视口内），而非光标所在块 */
  fromViewport?: boolean;
}

/** 源码视口顶部判定阈值（屏幕像素，行顶 <= 阈值视为在视口顶部之上） */
const SOURCE_TOP_THRESHOLD_PX = 4;

/** 源码文本中某个字符偏移处的行盒顶边（相对源码容器顶边，屏幕像素）；取不到返回 null */
function sourceLineTop(el: HTMLElement, lines: SourceLine[], lineIndex: number): number | null {
  const line = lines[lineIndex];
  if (!line) return null;
  const offset = line.start;
  const elTop = el.getBoundingClientRect().top;
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let acc = 0;
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    const len = node.data.length;
    if (offset >= acc && offset < acc + len) {
      const localOff = offset - acc;
      const range = document.createRange();
      // 取该行首字符所在行盒；行首为换行符（空行）时也按行盒算
      range.setStart(node, localOff);
      range.setEnd(node, Math.min(localOff + 1, len));
      const rect = range.getBoundingClientRect();
      if (rect.height === 0 && rect.width === 0 && rect.top === 0) return null;
      return rect.top - elTop;
    }
    acc += len;
  }
  return null;
}

/** 源码视口顶部第一行的行号（二分查找行盒位置；无滚动返回 0） */
function topVisibleSourceLine(el: HTMLElement, lines: SourceLine[]): number {
  if (el.scrollTop <= 0 || lines.length === 0) return 0;
  let lo = 0;
  let hi = lines.length - 1;
  let best = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const top = sourceLineTop(el, lines, mid);
    if (top === null) {
      // 取不到行盒（极端布局）：向左收窄
      hi = mid - 1;
      continue;
    }
    if (top <= SOURCE_TOP_THRESHOLD_PX) {
      best = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return best;
}

/**
 * 退出源码模式时捕获锚点：
 * - 源码光标在视口内 → 沿用光标行锚点（原有行为，光标在哪儿就回哪儿）；
 * - 光标已滚出视口（用户在源码里向后滚动阅读）→ 取视口顶部可见行，
 *   否则切回渲染会跳回早已滚过去的光标行（"看了第三章，源码滚到后面再切回
 *   还是第三章"）。
 */
export function captureSourceExitAnchor(
  sourceEl: HTMLElement,
  text: string,
  caret: number
): SourceExitAnchor {
  const lines = sourceLines(text);
  const lineCount = lines.length;

  let caretVisible = true;
  const selection = window.getSelection();
  if (selection && selection.rangeCount > 0) {
    const rangeRect = selection.getRangeAt(0).getBoundingClientRect();
    const elRect = sourceEl.getBoundingClientRect();
    if (rangeRect.height > 0 || rangeRect.width > 0) {
      caretVisible = rangeRect.bottom > elRect.top + 1 && rangeRect.top < elRect.bottom - 1;
    }
  }
  if (caretVisible) {
    const idx = lineAt(lines, caret);
    return {
      lineText: lines[idx]?.content ?? '',
      lineIndex: idx,
      lineCount
    };
  }

  // 视口顶部可见行（二分找行盒）：空行/分隔行向下找到下一条可见内容行
  let topLineIndex = topVisibleSourceLine(sourceEl, lines);
  while (
    topLineIndex < lines.length - 1 &&
    (lines[topLineIndex]?.content ?? '').trim().length === 0
  ) {
    topLineIndex++;
  }
  return {
    lineText: lines[topLineIndex]?.content ?? '',
    lineIndex: topLineIndex,
    lineCount,
    fromViewport: true
  };
}

/** 从 PM 编辑器捕获当前锚点：光标在视口内用光标块；光标已滚出视口则取
 *  视口顶部第一个可见块（用户滚动阅读时切源码，应停在正在读的位置）。 */
export function captureEditorAnchor(editor: Editor): EditorAnchor {
  const container = editor.action((ctx) => {
    const view = ctx.get(editorViewCtx);
    const host = view.dom.closest('#editor-container');
    return host instanceof HTMLElement ? host : null;
  });

  if (container) {
    let caretVisible = true;
    try {
      caretVisible = editor.action((ctx) => {
        const view = ctx.get(editorViewCtx);
        const coords = view.coordsAtPos(view.state.selection.from);
        const rect = container.getBoundingClientRect();
        return coords.bottom > rect.top + 1 && coords.top < rect.bottom - 1;
      });
    } catch {
      // 取不到光标坐标（极端选区）：退回光标锚点路径
      caretVisible = true;
    }
    if (!caretVisible) {
      const topAnchor = captureTopVisibleBlockAnchor(editor, container);
      if (topAnchor) return topAnchor;
    }
  }

  const state = editor.action((ctx) => ctx.get(editorViewCtx).state);
  const $from = state.selection.$from;

  // depth 0 = NodeSelection 顶到文档层（点选图片 / 整表 / TOC 跳转后）：
  // 没有 textblock 祖先，parent 是 doc（textContent 变全文）、start(1) 越界
  // 得 undefined（块序号算成 NaN 全灭）——块文本锚点只在 depth≥1 时有意义，
  // depth 0 留空走比例兜底；块序号改用 $from.pos（选中节点前的边界）依旧可算。
  const blockText = $from.depth >= 1 ? $from.parent.textContent : '';
  const blockStart = $from.depth >= 1 ? $from.start(1) : $from.pos;

  let blockIndex = 0;
  let counted = 0;
  state.doc.forEach((node, offset) => {
    if (offset <= blockStart && blockStart < offset + node.nodeSize) {
      blockIndex = counted;
    }
    counted++;
  });

  return {
    blockText,
    blockIndex,
    blockCount: state.doc.childCount
  };
}

/** 视口顶部第一个可见的顶层块（与 doc 子节点一一对应：PM 顶层 DOM 子元素即块） */
function captureTopVisibleBlockAnchor(editor: Editor, container: HTMLElement): EditorAnchor | null {
  const containerTop = container.getBoundingClientRect().top;
  return editor.action((ctx) => {
    const view = ctx.get(editorViewCtx);
    const state = view.state;
    let result: EditorAnchor | null = null;
    state.doc.forEach((node, offset, index) => {
      if (result) return;
      const dom = view.nodeDOM(offset);
      if (!(dom instanceof HTMLElement)) return;
      const rect = dom.getBoundingClientRect();
      if (rect.height === 0) return;
      if (rect.bottom > containerTop + 0.5) {
        result = {
          blockText: node.textContent,
          blockIndex: index,
          blockCount: state.doc.childCount,
          fromViewport: true
        };
      }
    });
    return result;
  });
}

/** 渲染锚点 → 源码文本中的字符偏移（匹配失败用比例兜底） */
export function anchorToSourceCaret(text: string, anchor: EditorAnchor): number {
  const lines = sourceLines(text);
  if (anchor.blockCount === 0) return 0;

  // 1) 行文本打分匹配（与 placeEditorCursor 对称）：
  //    相等 > 包含 > 被包含（长针时）；同分取最接近块序号比例的行。
  //    不能"取第一个包含命中的行"——短标题（如「第6章」）会被后续段落
  //    「第6章第1段…」抢先命中，结果总是跳去第一次出现处（或退到比例兜底）。
  const needle = stripMarkup(anchor.blockText.slice(0, 32));
  const expectedRatio = anchor.blockIndex / anchor.blockCount;
  if (needle.length >= 2) {
    let bestScore = 0;
    let bestDist = Infinity;
    let bestIdx = -1;
    for (let i = 0; i < lines.length; i++) {
      const stripped = stripMarkup(lines[i].content);
      if (!stripped) continue;
      let score = 0;
      if (stripped === needle) score = 3;
      else if (stripped.includes(needle)) score = 2;
      else if (needle.length >= 4 && needle.includes(stripped)) score = 1;
      if (score === 0) continue;
      const dist = Math.abs(i / Math.max(1, lines.length - 1) - expectedRatio);
      if (score > bestScore || (score === bestScore && dist < bestDist)) {
        bestScore = score;
        bestDist = dist;
        bestIdx = i;
      }
    }
    if (bestIdx >= 0) {
      // 行内落点：优先锚点原样出现的位置，否则行首
      const rawHit = lines[bestIdx].content.indexOf(anchor.blockText.trim().slice(0, 12));
      return lines[bestIdx].start + (rawHit >= 0 ? rawHit : 0);
    }
  }

  // 2) 比例兜底：块序号 → 行号
  const lineIdx = Math.min(lines.length - 1, Math.round(expectedRatio * (lines.length - 1)));
  return lines[lineIdx].start;
}

/**
 * 源码锚点 → 渲染侧光标：按文本匹配 textblock，
 * 优先级 相等 > 包含 > 行比例兜底；同分时取最接近锚点比例的位置。
 * fromViewport 锚点（源码里滚动阅读后切回）把目标块滚到编辑区顶部对齐，
 * 光标随之落在那；否则沿用 scrollIntoView（把光标带回视口）。
 */
export function placeEditorCursor(editor: Editor, anchor: SourceExitAnchor): void {
  const view = editor.action((ctx) => ctx.get(editorViewCtx));
  const { state } = view;
  const needle = stripMarkup(anchor.lineText);
  const expectedRatio = anchor.lineCount > 0 ? anchor.lineIndex / anchor.lineCount : 0;

  interface Candidate {
    pos: number;
    inner: number;
    score: number;
    order: number;
  }
  let best: Candidate | null = null;
  const textblockPos: number[] = [];
  let textblockIndex = 0;

  state.doc.descendants((node: ProseNode, pos: number) => {
    if (!node.isTextblock) return;
    textblockPos.push(pos + 1);
    const order = textblockIndex++;
    const text = stripMarkup(node.textContent);
    if (!text || !needle) return;
    let score = 0;
    if (text === needle) score = 3;
    else if (text.includes(needle)) score = 2;
    else if (needle.length >= 4 && needle.includes(text)) score = 1;
    if (score > 0) {
      // 行内落点：在**原始 textContent** 上找 needle 的字符偏移——text 是剥离
      // 标记后的副本，其 indexOf 是"剥离坐标"，块内含被剥掉的语法壳时整体错位
      // （旧实现把剥离索引当原始偏移用）。needle 只存在于剥离视图时落块首。
      const inner = node.textContent.indexOf(needle);
      const candidate: Candidate = { pos: pos + 1, inner: inner >= 0 ? inner : 0, score, order };
      if (
        best === null ||
        candidate.score > best.score ||
        (candidate.score === best.score &&
          Math.abs(order / Math.max(1, textblockPos.length - 1) - expectedRatio) <
            Math.abs(best.order / Math.max(1, textblockPos.length - 1) - expectedRatio))
      ) {
        best = candidate;
      }
    }
  });

  if (best === null) {
    // 编辑造成失配：按行级比例选 textblock（保证总有落点）
    if (textblockPos.length === 0) return;
    const idx = Math.min(
      textblockPos.length - 1,
      Math.round(expectedRatio * (textblockPos.length - 1))
    );
    best = { pos: textblockPos[idx], inner: 0, score: 0, order: idx };
  }

  // pos 是 textblock 内容起点；inner 不得超过块内长度（= content.size），
  // TextSelection.create 会对越界落点就近收敛
  const maxInner = state.doc.resolve(best.pos).parent.content.size;
  const sel = TextSelection.create(state.doc, best.pos + Math.min(best.inner, maxInner));
  if (!anchor.fromViewport) {
    view.dispatch(state.tr.setSelection(sel).scrollIntoView());
    // 切回渲染后把焦点还给编辑器（PM 只在聚焦时同步 DOM 选区/光标）
    view.focus();
    return;
  }

  // 视口锚点：把目标块对齐到编辑区顶部（与渲染→源码的顶部对齐一致），
  // 且不再走 scrollIntoView（它只会最小滚动把光标露出来，不是停在阅读位置）
  view.dispatch(state.tr.setSelection(sel));
  const targetDom = view.nodeDOM(best.pos - 1);
  const container = view.dom.closest('#editor-container');
  if (targetDom instanceof HTMLElement && container instanceof HTMLElement) {
    const rect = targetDom.getBoundingClientRect();
    const containerRect = container.getBoundingClientRect();
    const delta = screenPxToLocal(container, rect.top - containerRect.top);
    container.scrollTop = Math.max(0, container.scrollTop + delta);
  }
  view.focus();
}
