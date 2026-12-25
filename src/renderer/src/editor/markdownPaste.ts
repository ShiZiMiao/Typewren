import type { Ctx } from '@milkdown/kit/ctx';
import { parserCtx } from '@milkdown/kit/core';
import { Fragment, Slice, type Node as ProseNode } from '@milkdown/kit/prose/model';
import type { EditorView } from '@milkdown/kit/prose/view';
import { Plugin } from '@milkdown/kit/prose/state';
import { $prose } from '@milkdown/kit/utils';

import { isRichClipboardHtml, looksLikeMarkdown } from './markdownDetect';

/* ============================================================
 * Markdown 粘贴自动转换：
 * 在渲染视图（所见即所得）粘贴纯文本 Markdown 时，用编辑器同一套
 * Milkdown 解析器转成正式的富文本节点（标题/列表/表格/代码块/公式/
 * Mermaid/details/引用……），而不是把 `# `、`**` 原样铺成纯文本。
 *
 * 触发条件（宁保守不误伤）：
 * - 剪贴板纯文本符合 Markdown 特征（looksLikeMarkdown，见 markdownDetect.ts）；
 * - 剪贴板没有富文本 HTML，或 HTML 只是纯文本包装（源码模式复制、浏览器
 *   纯文本包装等，isRichClipboardHtml 判为不富）——真正的富文本 HTML 仍走
 *   ProseMirror 默认 HTML 解析（保留原有格式）；
 * - 光标不在代码块 / 行内代码内（代码里粘贴 Markdown 应保持字面）；
 *   VS Code 复制的非 Markdown 语言代码同样跳过（vscode-editor-data）；
 * - 按住 Shift（粘贴为纯文本）时不转换；
 * - 表格单元格内走专用路径（单元格只能放段落，块级插入会撑列/拆坏表格）：
 *   逐行解析、行间用 cell_break 原子换行（<br>），表格结构不变。
 *
 * 插入语义：
 * - 解析结果是单个段落（如 `**重点**`、`[链接](url)`）→ 行内切片
 *   （openStart/openEnd=1），在当前段落光标处插入/替换选区，不拆段；
 * - 多个块或单个块级节点（标题/代码块/表格/列表…）→ 闭合切片，
 *   由 ProseMirror 正常放置（空段落会被替换，段中会前后分段）。
 *
 * 接线：createEditor.ts 在 editorViewOptionsCtx.handlePaste 的 direct props
 * 层调用 handleMarkdownPaste（图片粘贴 onPaste 未命中后）。**不能**放在
 * $prose 的 handlePaste 里——prosemirror-tables 的 handlePaste 也在插件层，
 * 表格内的多行文本会被它先拆成多个单元格。
 * ============================================================ */

/** 开关（设置 markdownPaste 生效点由 main.ts 注入，默认开启） */
let enabled = true;

export function setMarkdownPasteEnabled(next: boolean): void {
  enabled = next;
}

/** Shift 是否按住（粘贴为纯文本）：ClipboardEvent 本身没有 shiftKey 字段，
 * 跟 ProseMirror 的 view.input.shiftKey 一样在键盘事件里记录 */
let shiftHeld = false;

/** Shift 按键跟踪插件（ClipboardEvent 无 shiftKey 字段，须自行记录按键态） */
export const markdownPastePlugin = $prose(() => {
  return new Plugin({
    view() {
      const onKey = (event: KeyboardEvent): void => {
        shiftHeld = event.shiftKey;
      };
      const onBlur = (): void => {
        shiftHeld = false;
      };
      window.addEventListener('keydown', onKey, true);
      window.addEventListener('keyup', onKey, true);
      window.addEventListener('blur', onBlur);
      return {
        destroy() {
          window.removeEventListener('keydown', onKey, true);
          window.removeEventListener('keyup', onKey, true);
          window.removeEventListener('blur', onBlur);
        }
      };
    }
  });
});

/** VS Code 复制带 vscode-editor-data：非 Markdown 语言（如 python）不转换，
 *  Markdown / 纯文本 / 解析失败返回 true（继续按 looksLikeMarkdown 判断） */
function isMarkdownVscodeClipboard(raw: string): boolean {
  if (!raw) return true;
  try {
    const data = JSON.parse(raw) as { mode?: unknown };
    const mode = typeof data.mode === 'string' ? data.mode.toLowerCase() : '';
    if (mode === '' || mode === 'markdown' || mode === 'md' || mode === 'plaintext') return true;
    return false;
  } catch {
    return true;
  }
}

/* ---------- 插入位置约束 ---------- */

/** 光标是否位于表格单元格 */
function isInTableCell(view: EditorView): boolean {
  const $from = view.state.selection.$from;
  for (let d = $from.depth; d > 0; d--) {
    const role = $from.node(d).type.spec.tableRole as string | undefined;
    if (role === 'cell' || role === 'header_cell') return true;
    if (role === 'table') return false;
  }
  return false;
}

/** 光标/选区是否允许 Markdown 转换（代码块与行内代码内保持字面粘贴） */
function canConvertAtSelection(view: EditorView): boolean {
  const { selection } = view.state;
  const $from = selection.$from;
  if ($from.parent.type.spec.code) return false;
  if ($from.marks().some((mark) => mark.type.name === 'inlineCode')) return false;
  return true;
}

/**
 * 表格单元格内的粘贴片段：单元格只能放一个段落，块级结构或交给默认粘贴
 * 都会把表格撑列/拆行（prosemirror-tables 会把多行文本当粘贴单元格处理）。
 * 逐行解析：单行若解析为单段落，取其行内内容（保留 **粗体** 等行内格式），
 * 否则按原文文本插入；行间用 cell_break 原子换行（<br>）连接。结果是一个
 * 纯行内片段，在单元格段落内替换选区，表格结构不变。
 */
function buildTableCellFragment(
  parseLine: (line: string) => ProseNode | null,
  schema: EditorView['state']['schema'],
  text: string
): Fragment | null {
  const cellBreak = schema.nodes.cell_break;
  if (!cellBreak) return null;
  const lines = text
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .split('\n');
  const out: ProseNode[] = [];
  let emitted = false;
  for (const line of lines) {
    if (!line.trim()) continue;
    if (emitted) out.push(cellBreak.create());
    emitted = true;
    let inline: Fragment | null = null;
    try {
      const single = parseLine(line);
      if (single && single.childCount === 1 && single.firstChild?.type.name === 'paragraph') {
        inline = single.firstChild.content;
      }
    } catch {
      inline = null;
    }
    if (inline && inline.size > 0) {
      inline.forEach((child) => out.push(child));
    } else {
      out.push(schema.text(line));
    }
  }
  return out.length > 0 ? Fragment.fromArray(out) : null;
}

/* ---------- 粘贴处理 ---------- */

/**
 * 处理 Markdown 纯文本粘贴。返回 true 表示已接管（不再交给 PM 默认行为）。
 * 由 createEditor.ts 的 handlePaste 在图片拦截未命中后调用。
 */
export function handleMarkdownPaste(
  ctx: Pick<Ctx, 'get'>,
  view: EditorView,
  event: ClipboardEvent
): boolean {
  if (!enabled) return false;
  const dt = event.clipboardData;
  if (!dt) return false;
  // Shift+粘贴 = 粘贴为纯文本，不转换
  if (shiftHeld) return false;

  const text = dt.getData('text/plain');
  if (!text || !text.trim()) return false;

  const html = dt.getData('text/html');
  if (html && isRichClipboardHtml(html)) return false;

  const vscodeData = dt.getData('vscode-editor-data');
  if (vscodeData && !isMarkdownVscodeClipboard(vscodeData)) return false;

  if (!looksLikeMarkdown(text)) return false;
  if (!canConvertAtSelection(view)) return false;

  const { state } = view;
  const { selection } = state;
  const parse = (source: string): ProseNode | null => {
    try {
      return ctx.get(parserCtx)(source.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')) ?? null;
    } catch {
      return null;
    }
  };

  if (isInTableCell(view)) {
    // 单元格内：纯行内片段（逐行解析取行内内容、行间 <br>），不碰表格结构；
    // 选区跨单元格时不接管（交默认行为）
    if (!selection.$from.sameParent(selection.$to)) return false;
    const fragment = buildTableCellFragment(parse, state.schema, text);
    if (!fragment) return false;
    const tr = state.tr.replaceSelection(new Slice(fragment, 0, 0)).scrollIntoView();
    tr.setMeta('paste', true).setMeta('uiEvent', 'paste');
    view.dispatch(tr);
    return true;
  }

  const parsed = parse(text);
  if (!parsed || parsed.childCount === 0) return false;

  const singleParagraph = parsed.childCount === 1 && parsed.firstChild?.type.name === 'paragraph';
  // 单段落（纯行内 Markdown，如 **加粗** / [链接](url)）在光标处行内插入；
  // 其余（标题/列表/表格/多块）按块插入
  const inlineInsert =
    singleParagraph &&
    selection.$from.parent.inlineContent &&
    selection.$from.sameParent(selection.$to);

  const slice = inlineInsert ? Slice.maxOpen(parsed.content) : new Slice(parsed.content, 0, 0);

  const tr = state.tr.replaceSelection(slice).scrollIntoView();
  tr.setMeta('paste', true).setMeta('uiEvent', 'paste');
  view.dispatch(tr);
  return true;
}
