/* ============================================================
 * 搜索匹配器（纯函数，unit-ui.spec 直测）
 * 支持选项：区分大小写 / 全词 / 正则。
 * - 返回非重叠匹配区间 [{ start, end }]（end 为开区间）；
 * - 正则无效返回 null（调用方显示「正则无效」并停止高亮）；
 * - 全词边界按 ASCII 单词字符 [A-Za-z0-9_] 判定：中文词组邻接汉字不误伤
 *   （「的」在「我的文档」里仍算命中，「foo」在「foobar」里不算）；
 * - 正则零长匹配跳过并推进一字符，避免死循环；
 * - 关键词为空返回空数组。
 * ============================================================ */

export interface SearchOptions {
  caseSensitive?: boolean;
  wholeWord?: boolean;
  regex?: boolean;
}

export interface MatchRange {
  start: number;
  end: number;
}

const WORD_CHAR = /[A-Za-z0-9_]/;

function isWordChar(text: string, index: number): boolean {
  if (index < 0 || index >= text.length) return false;
  return WORD_CHAR.test(text[index]);
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 在 text 中查找全部非重叠匹配。
 * 返回 null 表示正则表达式无效（仅 regex 选项时）。
 */
export function findMatches(
  text: string,
  query: string,
  options: SearchOptions = {}
): MatchRange[] | null {
  if (!query) return [];
  const caseSensitive = options.caseSensitive === true;
  const wholeWord = options.wholeWord === true;
  const regex = options.regex === true;

  let pattern: string;
  if (regex) {
    pattern = query;
    // 全词与正则可叠加：只用单词边界包裹（若用户已写分组也不破坏语义）
    if (wholeWord) pattern = `(?:${pattern})`;
  } else {
    pattern = escapeRegExp(query);
  }

  let re: RegExp;
  try {
    re = new RegExp(pattern, caseSensitive ? 'g' : 'gi');
  } catch {
    return regex ? null : [];
  }

  const matches: MatchRange[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const matchText = m[0];
    if (matchText.length === 0) {
      // 零长匹配：跳过并推进，避免死循环
      re.lastIndex += 1;
      if (re.lastIndex > text.length) break;
      continue;
    }
    const start = m.index;
    const end = start + matchText.length;
    if (wholeWord) {
      const beforeWord = isWordChar(text, start - 1);
      const afterWord = isWordChar(text, end);
      // 仅当匹配首/尾是单词字符时才要求对应侧边界（纯中文/标点匹配不受邻接影响）
      const startsWord = WORD_CHAR.test(matchText[0]);
      const endsWord = WORD_CHAR.test(matchText[matchText.length - 1]);
      if ((startsWord && beforeWord) || (endsWord && afterWord)) continue;
    }
    matches.push({ start, end });
  }
  return matches;
}
