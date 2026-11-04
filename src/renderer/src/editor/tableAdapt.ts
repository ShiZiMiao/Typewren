/* ============================================================
 * 表格宽度自适应：轻微超宽换行、≥TABLE_WRAP_THRESHOLD× 显示宽才横向滚动
 *
 * 三态判定（classifyTableMode，纯函数）：
 * - fit   ：表宽 ≤ 显示宽 → 不加类，现状外观（nowrap + max-content）
 * - wrap  ：显示宽 < 表宽 < 阈值× 显示宽 → 加 .table-wrap-mode，换行铺满
 * - scroll：表宽 ≥ 阈值× 显示宽 → 不加类，包裹层横向滚动（现状外观）
 *
 * 测量用「规范态强制测量」：先摘掉 .table-wrap-mode 回到默认
 * （nowrap + max-content）再读 table.offsetWidth，测量值与当前模式
 * 无关——历史上 JS 阈值方案（git 2f10353）在当前模式下测 scrollWidth
 * （换行态测出窄值 → 判滚动态 → 又测出宽值 → 判换行态）来回抖动，
 * 根因即测量依赖被测态；规范态测量是纯函数输入，无需滞回。
 *
 * 调度一律异步（setTimeout(0) 脏标记合并）：NodeView/插件 update 里
 * 同步改 DOM 曾引发 PM 视图无限循环（git 61f19d6）；class 切换发生在
 * wrapper（NodeView dom）上，须由 tableScrollView 的 ignoreMutation 豁免。
 *
 * 单位口径：table.offsetWidth 与 wrapper.clientWidth 同为局部单位，
 * CSS zoom（--content-zoom）下二者同缩放，比值不变，无需 zoom 换算。
 * ============================================================ */

/** 表宽超过显示宽多少倍才允许横向滚动（以内换行铺满）。
 *  当前 2×（2026-11-03 试行 1.5/1.75/2 后定 2）——调阈值只改这一处，导出内联脚本同值 */
export const TABLE_WRAP_THRESHOLD = 2;

/** 换行态类名（挂在 .table-scroll-wrapper 上，editor.css 响应） */
export const TABLE_WRAP_CLASS = 'table-wrap-mode';

export type TableMode = 'fit' | 'wrap' | 'scroll';

/** 纯函数：按「自然宽 vs 显示宽」判定表格布局模式（显示宽无效时保守取 scroll） */
export function classifyTableMode(naturalWidth: number, displayWidth: number): TableMode {
  if (!(displayWidth > 0)) return 'scroll';
  if (naturalWidth <= displayWidth) return 'fit';
  if (naturalWidth < displayWidth * TABLE_WRAP_THRESHOLD) return 'wrap';
  return 'scroll';
}

/** 批量适配：摘类回规范态 → 批量读宽（一次强制回流）→ 按判定切类 */
export function applyTableModes(root: ParentNode): void {
  const wrappers = Array.from(root.querySelectorAll<HTMLElement>('.table-scroll-wrapper'));
  if (wrappers.length === 0) return;
  for (const w of wrappers) w.classList.remove(TABLE_WRAP_CLASS);
  // 先全部读数再统一写类：读写交错会让每个写后的读都强制一次回流
  const dims = wrappers.map((w) => {
    const table = w.querySelector('table');
    return { wrapper: w, natural: table?.offsetWidth ?? 0, display: w.clientWidth };
  });
  for (const d of dims) {
    d.wrapper.classList.toggle(
      TABLE_WRAP_CLASS,
      classifyTableMode(d.natural, d.display) === 'wrap'
    );
  }
}

/** 已安装的适配根（PM 视图根）；未安装时 fallback 全文档 */
const roots = new Set<HTMLElement>();
let scheduled = false;

/** 调度一次异步重测（多次调用合并为一趟；setTimeout 而非 rAF——无头下 rAF 可能被节流） */
export function scheduleTableAdaptation(): void {
  if (scheduled) return;
  scheduled = true;
  window.setTimeout(() => {
    scheduled = false;
    if (roots.size === 0) {
      applyTableModes(document);
      return;
    }
    for (const root of roots) applyTableModes(root);
  }, 0);
}

/**
 * 挂载自适应：初始测一次 + 容器尺寸变化（窗口 resize / 侧栏收起 /
 * --editor-max-width）重测。window resize 兜底视口单位变化。
 */
export function installTableAdaptation(pmRoot: HTMLElement): () => void {
  roots.add(pmRoot);
  const onResize = (): void => scheduleTableAdaptation();
  window.addEventListener('resize', onResize);
  const observer = new ResizeObserver(() => scheduleTableAdaptation());
  observer.observe(pmRoot);
  scheduleTableAdaptation();
  return () => {
    observer.disconnect();
    window.removeEventListener('resize', onResize);
    roots.delete(pmRoot);
  };
}
