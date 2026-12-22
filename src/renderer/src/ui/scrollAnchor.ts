import { screenPxToLocal } from './zoom';

/* ============================================================
 * 编辑区滚动锚定：宽度 / 字号 / 行距变化导致内容重排时，
 * 保持视口顶部的内容块停在原来的位置（不随 reflow 跳动）。
 *
 * 两类触发：
 * 1. 设置变更（偏好设置里的编辑区宽度 / 字号 / 行距）：applyTypography
 *    经 withEditorScrollPreserved 同步包裹——写入 CSS 变量前捕获顶部块，
 *    写入后在同一调用内按新布局回算 scrollTop 偏移；
 * 2. 窗口缩放 / 侧边栏展开收起（编辑区可用宽度变化）：installEditorScrollAnchor
 *    持续记录滚动停稳时的锚点，ResizeObserver + window resize 发现内容宽度
 *    变化即回锚（只认宽度变化；高度变化来自文档编辑，不触发）。
 *
 * 坐标注意：getBoundingClientRect 是屏幕像素（#editor-container 带 CSS zoom），
 * scrollTop 是局部单位，偏移量必须经 screenPxToLocal 换算（同 positionSync）。
 * ============================================================ */

export interface EditorScrollAnchor {
  el: Element;
  /** 锚点块顶边相对编辑区视口顶边的偏移（屏幕像素，可为负=顶部被裁掉一部分） */
  offset: number;
}

function editorContainer(): HTMLElement | null {
  return document.getElementById('editor-container');
}

/** 取下一个滚动位置对应的锚点：视口顶边第一个仍可见的顶层块 */
export function captureEditorScrollAnchor(): EditorScrollAnchor | null {
  const container = editorContainer();
  if (!container) return null;
  const pm = container.querySelector('.ProseMirror');
  if (!pm) return null;
  // 顶部（未滚动）无需锚定：滚回 0 即可
  if (container.scrollTop <= 0) return null;
  const containerTop = container.getBoundingClientRect().top;
  for (const child of Array.from(pm.children)) {
    if (!(child instanceof HTMLElement)) continue;
    const rect = child.getBoundingClientRect();
    if (rect.height === 0) continue;
    if (rect.bottom > containerTop + 0.5) {
      return { el: child, offset: rect.top - containerTop };
    }
  }
  return null;
}

/** 按当前布局把锚点块带回原偏移（无变化时不写 scrollTop） */
export function restoreEditorScrollAnchor(anchor: EditorScrollAnchor): void {
  const container = editorContainer();
  if (!container || !anchor.el.isConnected) return;
  const containerTop = container.getBoundingClientRect().top;
  const currentOffset = anchor.el.getBoundingClientRect().top - containerTop;
  const deltaScreen = currentOffset - anchor.offset;
  if (Math.abs(deltaScreen) < 0.5) return;
  const deltaLocal = screenPxToLocal(container, deltaScreen);
  container.scrollTop = Math.max(0, container.scrollTop + deltaLocal);
}

/** 同步包裹一次会触发重排的样式写入（CSS 变量改动后立即回锚） */
export function withEditorScrollPreserved<T>(fn: () => T): T {
  const anchor = captureEditorScrollAnchor();
  const result = fn();
  if (anchor) restoreEditorScrollAnchor(anchor);
  return result;
}

/** 持续跟踪窗口缩放 / 侧边栏开合带来的内容宽度变化（一次装配） */
export function installEditorScrollAnchor(pmDom: HTMLElement): void {
  const container = editorContainer();
  if (!container) return;

  let anchor: EditorScrollAnchor | null = captureEditorScrollAnchor();
  let lastWidth = pmDom.clientWidth;
  let captureTimer: number | undefined;
  let restoring = false;

  const refreshAnchor = (): void => {
    if (restoring) return;
    anchor = captureEditorScrollAnchor();
  };

  // 滚动停稳后更新锚点（用户滚到哪，锚就在哪）
  container.addEventListener(
    'scroll',
    () => {
      if (restoring) return;
      if (captureTimer !== undefined) return;
      captureTimer = window.setTimeout(() => {
        captureTimer = undefined;
        refreshAnchor();
      }, 60);
    },
    { passive: true }
  );

  const onResize = (): void => {
    const width = pmDom.clientWidth;
    if (width === lastWidth) return;
    lastWidth = width;
    if (!anchor) return;
    restoring = true;
    try {
      restoreEditorScrollAnchor(anchor);
    } finally {
      restoring = false;
    }
    // 回锚后视口内容已稳定，重新记录一次（避免使用过期偏移）
    anchor = captureEditorScrollAnchor();
  };

  if (typeof ResizeObserver !== 'undefined') {
    const observer = new ResizeObserver(onResize);
    observer.observe(pmDom);
  }
  window.addEventListener('resize', onResize);

  // 内容变化后（例如改字号导致的段落高度变化）滚动停稳同样刷新锚点
  pmDom.addEventListener(
    'input',
    () => {
      if (captureTimer !== undefined) return;
      captureTimer = window.setTimeout(() => {
        captureTimer = undefined;
        refreshAnchor();
      }, 100);
    },
    { passive: true }
  );
}
