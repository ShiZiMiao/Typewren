/* ============================================================
 * 模态对话框关闭时的 DOM 选区保留：
 * 设置/输入对话框打开时焦点移入控件，浏览器会在对话框移除（聚焦元素消失）时
 * 把文档选区重置到页面开头。焦点随即还给编辑器后，ProseMirror 的
 * DOMObserver 会把"选区被重置到文档开头"误判为浏览器 focus 后的选区丢失，
 * 于是 selectionToDOM + scrollToSelection 把编辑区滚回光标处——
 * 表现为「改编辑区宽度/字号后关掉设置，阅读位置大幅跳动」。
 * 打开时记住编辑区的 Range，关闭时先放回选区再还焦点，即可避免这次误判。
 * ============================================================ */

export interface SavedDomSelection {
  ranges: Range[];
}

/** 记录当前 DOM 选区（无可记录内容返回 null） */
export function captureDomSelection(): SavedDomSelection | null {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0) return null;
  const ranges: Range[] = [];
  for (let i = 0; i < selection.rangeCount; i++) {
    ranges.push(selection.getRangeAt(i).cloneRange());
  }
  return ranges.length > 0 ? { ranges } : null;
}

/**
 * 还原 DOM 选区并把焦点还给目标元素（不滚动）。
 * 顺序：先 focus（preventScroll），再放回 Range——focus 不会触发滚动，
 * 选区放回后 DOMObserver 看到的即是原光标位置而不是"文档开头"。
 */
export function restoreFocusWithSelection(
  previousFocus: HTMLElement | null,
  saved: SavedDomSelection | null
): void {
  if (previousFocus && previousFocus.isConnected) {
    previousFocus.focus({ preventScroll: true });
  }
  if (!saved) return;
  const selection = window.getSelection();
  if (!selection) return;
  // 联系的节点已被移除/改写过就放弃（Range.addRange 对游离节点会抛错或无效）
  const usable = saved.ranges.filter((r) => r.startContainer.isConnected);
  if (usable.length === 0) return;
  try {
    selection.removeAllRanges();
    for (const range of usable) selection.addRange(range);
  } catch {
    // 选区失效：交给浏览器默认行为
  }
}
