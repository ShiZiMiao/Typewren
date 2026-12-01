import { NodeSelection } from '@milkdown/kit/prose/state';
import type { EditorView } from '@milkdown/kit/prose/view';

/* ============================================================
 * 选中图片复制位图（0.8.4，issue #2）
 * PM 默认的 copy 只写 text/html——图片节点序列化成
 * `<img src="./assets/x.png">`（相对路径），外部聊天软件拿不到位图，
 * 粘贴出来是空白/坏图。这里在"整份选区恰好是一张图片"时接管复制：
 * 把图片可见区域中心坐标交给主进程 webContents.copyImageAt 写 PNG。
 * 限制：仅精确的单图选区（点击图片 = NodeSelection；或文本选区恰好
 * 覆盖一张图）；图文混选、残缺图片、完全滚出视口时退回 PM 默认行为。
 * ============================================================ */

/** 选区是否恰好覆盖一张图片；是则返回该图片节点位置 */
function selectedImagePos(view: EditorView): number | null {
  const { selection } = view.state;
  if (selection instanceof NodeSelection) {
    return selection.node.type.name === 'image' ? selection.from : null;
  }
  // 文本选区：起点紧邻一张图片，且终点正好在其末尾（选区内容只有这张图）
  const nodeAfter = selection.$from.nodeAfter;
  if (
    nodeAfter &&
    nodeAfter.type.name === 'image' &&
    selection.$from.pos + nodeAfter.nodeSize === selection.to
  ) {
    return selection.$from.pos;
  }
  return null;
}

/**
 * 选中图片时请主进程写位图并返回 true（调用方负责 preventDefault）。
 * 未接管返回 false，交给 ProseMirror 默认的 HTML 复制。
 */
export function copySelectedImage(view: EditorView): boolean {
  const pos = selectedImagePos(view);
  if (pos === null) return false;
  const dom = view.nodeDOM(pos);
  if (!(dom instanceof HTMLImageElement)) return false;
  // 未加载 / 加载失败（文件缺失）没有可复制位图
  if (!dom.complete || dom.naturalWidth === 0 || dom.naturalHeight === 0) return false;
  const rect = dom.getBoundingClientRect();
  // 只命中视口内已渲染像素：取图片可见区域中心（完全不可见时退回默认复制）
  const left = Math.max(rect.left, 0);
  const top = Math.max(rect.top, 0);
  const right = Math.min(rect.right, window.innerWidth);
  const bottom = Math.min(rect.bottom, window.innerHeight);
  if (right <= left || bottom <= top) return false;
  // 用 floor 而不是 round：copyImageAt 是整数像素命中测试，1px 小图（测试素材就是）
  // 在 round 下可能落到右/下边界之外（rect 296..297、中心 296.5 → round 297 = 图外）
  window.typewren.copyImageAt(Math.floor((left + right) / 2), Math.floor((top + bottom) / 2));
  return true;
}
