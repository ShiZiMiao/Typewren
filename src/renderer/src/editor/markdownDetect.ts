/* ============================================================
 * Markdown 纯文本粘贴识别（纯函数，无 Milkdown 依赖，unit.spec 直测）
 * - looksLikeMarkdown：剪贴板纯文本是否具有 Markdown 特征；
 * - isRichClipboardHtml：剪贴板 HTML 是否携带真正的富文本结构
 *   （没有则视作纯文本包装，允许按纯文本 Markdown 转换）。
 * 由 editor/markdownPaste.ts 消费；面向"复制 Markdown 源码 → 粘贴到
 * 渲染视图"场景，普通散文/代码片段尽量不命中。
 * ============================================================ */

const FRONTMATTER_OPEN = /^---\s*$/;
const FRONTMATTER_CLOSE = /^(?:---|\.\.\.)\s*$/;
const FRONTMATTER_KEY = /^\s*[\w.-]+\s*:/;

const HEADING_LINE = /^ {0,3}#{1,6}\s+\S/;
const BLOCKQUOTE_LINE = /^ {0,3}>\s*\S/;
const LIST_LINE = /^ {0,3}(?:[-+*]|\d{1,9}[.)])\s+\S/;
const THEMATIC_BREAK = /^ {0,3}(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/;
const FENCE_LINE = /^ {0,3}(?:`{3,}|~{3,})/;
const MATH_FENCE_LINE = /^\s*\$\$\s*$/;
const TABLE_DELIMITER = /^\s*\|?\s*:?-{1,}:?\s*(?:\|\s*:?-{1,}:?\s*)*\|?\s*$/;
const TOC_LINE = /^\s*\[TOC\]\s*$/i;
const FOOTNOTE_DEF_LINE = /^ {0,3}\[\^[^\]]+\]:\s+\S/;
const DETAILS_LINE = /^ {0,3}<details\b/i;
const SETEXT_UNDERLINE = /^ {0,3}=+\s*$/;

const BOLD_PATTERN = /\*\*(?:[^*\n]|\*(?!\*))+\*\*|__(?:[^_\n]|_(?!_))+__/;
const STRIKE_PATTERN = /~~[^~\n]+~~/;
const INLINE_CODE_PATTERN = /`[^`\n]+`/;
const LINK_PATTERN = /!?\[[^\]\n]*\]\([^)\n]+\)/;
/** 单星号斜体：边界须为行首/空白/开括，内容首尾非空白（避开 `2 * 3 * 4`） */
const ITALIC_STAR_PATTERN = /(?:^|[\s([{"'])\*(?![*\s])[^*\n]*?[^*\s]\*(?=$|[\s.,!?;:)\]}"'])/m;
/** 单下划线斜体：同理避开 snake_case 词内下划线（`foo_bar_baz`） */
const ITALIC_UNDERSCORE_PATTERN = /(?:^|[\s([{"'])_(?![_\s])[^_\n]*?[^_\s]_(?=$|[\s.,!?;:)\]}"'])/m;

/** 行内数学 `$...$`：排除 `$$`、纯数字/货币（`$5$`、`$10,000$`）与首尾留白 */
function hasInlineMath(text: string): boolean {
  const re = /\$(?!\$)([^$\n]{1,120}?)\$(?!\$)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    const body = match[1];
    if (!body || body.trim() !== body) continue;
    if (/^[\d.,\s]+$/.test(body)) continue;
    return true;
  }
  return false;
}

/** 文档开头 YAML frontmatter（首行 ---、存在闭合行且块内有 key: 行） */
function hasFrontmatter(lines: string[]): boolean {
  if (lines.length < 3 || !FRONTMATTER_OPEN.test(lines[0].trim())) return false;
  let close = -1;
  const limit = Math.min(lines.length, 80);
  for (let i = 1; i < limit; i++) {
    if (FRONTMATTER_CLOSE.test(lines[i].trim())) {
      close = i;
      break;
    }
  }
  if (close < 2) return false;
  for (let i = 1; i < close; i++) {
    if (FRONTMATTER_KEY.test(lines[i])) return true;
  }
  return false;
}

/**
 * 剪贴板纯文本是否具有 Markdown 特征。
 * 面向"复制 Markdown 源码 → 粘贴到渲染视图"场景；普通散文/代码片段
 * 尽量不命中（单星号/下划线斜体、行内公式都做了保守边界）。
 */
export function looksLikeMarkdown(text: string): boolean {
  const normalized = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  if (!normalized.trim()) return false;
  const lines = normalized.split('\n');

  if (hasFrontmatter(lines)) return true;

  let tableRows = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (FENCE_LINE.test(line)) return true;
    if (HEADING_LINE.test(line)) return true;
    if (BLOCKQUOTE_LINE.test(line)) return true;
    if (LIST_LINE.test(line)) return true;
    if (THEMATIC_BREAK.test(line)) return true;
    if (MATH_FENCE_LINE.test(line)) return true;
    if (TOC_LINE.test(line)) return true;
    if (FOOTNOTE_DEF_LINE.test(line)) return true;
    if (DETAILS_LINE.test(line)) return true;
    // setext 标题：上一行有正文 + 本行 ===
    if (SETEXT_UNDERLINE.test(line) && i > 0 && lines[i - 1].trim().length > 0) return true;
    if (TABLE_DELIMITER.test(line) && line.includes('|')) {
      // 需有表头行/数据行才视为表格（孤立的分隔线不认）
      if (tableRows > 0 || lines.some((l) => l !== line && /^\s*\|?.*\|.*\|?\s*$/.test(l))) {
        return true;
      }
    }
    if (line.includes('|')) tableRows++;
  }

  if (BOLD_PATTERN.test(normalized)) return true;
  if (STRIKE_PATTERN.test(normalized)) return true;
  if (INLINE_CODE_PATTERN.test(normalized)) return true;
  if (LINK_PATTERN.test(normalized)) return true;
  if (hasInlineMath(normalized)) return true;
  if (ITALIC_STAR_PATTERN.test(normalized)) return true;
  if (ITALIC_UNDERSCORE_PATTERN.test(normalized)) return true;
  return false;
}

/**
 * 剪贴板 HTML 是否携带真正的富文本结构。
 * 没有语义标签（以及 Typewren 编辑器复制自带的 data-pm-slice）时视作
 * "纯文本包装"——例如源码模式 contenteditable 复制、浏览器对纯文本的
 * `<div>`/`<span>`/`<br>` 包装——此时允许按纯文本 Markdown 转换。
 * 真正的富文本 HTML（标题/加粗/列表/表格/链接/代码块…）仍走默认 HTML 解析。
 */
const RICH_HTML_TAG =
  /<\/?(?:h[1-6]|strong|b|em|i|u|s|del|strike|code|pre|ul|ol|li|blockquote|table|thead|tbody|tfoot|tr|td|th|a|img|hr|sub|sup|details|summary|mark|kbd|figure|figcaption|dl|dt|dd|audio|video|iframe|svg)\b/i;

export function isRichClipboardHtml(html: string): boolean {
  if (!html) return false;
  if (/data-pm-slice\s*=/.test(html)) return true;
  return RICH_HTML_TAG.test(html);
}
