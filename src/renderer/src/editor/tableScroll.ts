/* ============================================================
 * 表格横向滚动增强（与换行/宽度判定解耦）
 *
 * 换行与溢出完全由 CSS 决定（editor.css）：单元格始终可换行，
 * 只有列最小宽度总和超过容器宽时才溢出。本模块只负责溢出时的
 * 滚动体验：
 * - 粘性横向滚动条（position:sticky;bottom:0）：长表格滚动到任意
 *   位置都能在视口底部直接拖动，不必滚到表格最底部找原生滚动条
 * - 左右滚动阴影（scroll-shadow-left/right 类，CSS 渐变提示）
 * 若环境量不到滚动条厚度（覆盖式滚动条），退回原生滚动条。
 * ============================================================ */

export interface TableScrollState {
  overflow: boolean;
  canScrollLeft: boolean;
  canScrollRight: boolean;
}

/** 纯函数：按当前 scrollLeft 计算溢出与左右可滚状态（容忍亚像素误差） */
export function computeTableScrollState(
  scrollLeft: number,
  clientWidth: number,
  scrollWidth: number
): TableScrollState {
  const maxScroll = Math.max(0, scrollWidth - clientWidth);
  const overflow = maxScroll > 1;
  const pos = Math.min(Math.max(scrollLeft, 0), maxScroll);
  return {
    overflow,
    canScrollLeft: overflow && pos > 1,
    canScrollRight: overflow && pos < maxScroll - 1
  };
}

export interface TableScrollBox {
  /** NodeView 根元素（.table-scroll-wrapper：焦点模式 decoration 落点，不滚动） */
  dom: HTMLDivElement;
  /** PM 内容挂载点（tbody） */
  contentDOM: HTMLTableSectionElement;
  /** 内容变化后触发一次尾沿合并同步（默认 50ms；不阻塞输入热路径） */
  schedule: (delay?: number) => void;
  destroy: () => void;
}

export function createTableScrollBox(): TableScrollBox {
  const dom = document.createElement('div');
  dom.className = 'table-scroll-wrapper';

  const viewport = document.createElement('div');
  viewport.className = 'table-scroll-viewport';

  const table = document.createElement('table');
  const tbody = document.createElement('tbody');
  table.appendChild(tbody);
  viewport.appendChild(table);

  const scrollbar = document.createElement('div');
  scrollbar.className = 'table-sticky-scrollbar';
  scrollbar.setAttribute('aria-hidden', 'true');
  scrollbar.tabIndex = -1;
  const spacer = document.createElement('div');
  spacer.className = 'table-sticky-spacer';
  scrollbar.appendChild(spacer);
  scrollbar.style.display = 'none';

  dom.appendChild(viewport);
  dom.appendChild(scrollbar);

  let stickySupported: boolean | null = null;
  let lastViewportLeft = 0;
  let lastScrollbarLeft = 0;
  let timer: number | undefined;
  let destroyed = false;

  /** 量代理滚动条厚度：Chromium 覆盖式滚动条厚度为 0 → 退回原生滚动条 */
  function supportsStickyScrollbar(): boolean {
    if (stickySupported !== null) return stickySupported;
    const prevDisplay = scrollbar.style.display;
    scrollbar.style.display = '';
    const thickness = scrollbar.offsetHeight - scrollbar.clientHeight;
    scrollbar.style.display = prevDisplay;
    stickySupported = thickness > 0;
    if (!stickySupported) {
      scrollbar.style.display = 'none';
      dom.classList.remove('has-sticky-scrollbar');
    }
    return stickySupported;
  }

  function applyShadowClasses(state: TableScrollState): void {
    dom.classList.toggle('scroll-shadow-left', state.canScrollLeft);
    dom.classList.toggle('scroll-shadow-right', state.canScrollRight);
  }

  function sync(): void {
    if (destroyed || !viewport.isConnected || viewport.clientWidth === 0) return;

    const state = computeTableScrollState(
      viewport.scrollLeft,
      viewport.clientWidth,
      viewport.scrollWidth
    );
    applyShadowClasses(state);

    if (!supportsStickyScrollbar()) {
      lastViewportLeft = viewport.scrollLeft;
      return;
    }

    dom.classList.add('has-sticky-scrollbar');
    const spacerWidth = `${viewport.scrollWidth}px`;
    if (spacer.style.width !== spacerWidth) spacer.style.width = spacerWidth;
    scrollbar.style.display = state.overflow ? '' : 'none';

    if (state.overflow) {
      // 防两个滚动容器的 scroll 事件互相回写造成抖动（同 Lexical 的 lastX 守卫）
      if (scrollbar.scrollLeft !== viewport.scrollLeft) {
        scrollbar.scrollLeft = viewport.scrollLeft;
      }
      lastViewportLeft = viewport.scrollLeft;
      lastScrollbarLeft = scrollbar.scrollLeft;
    } else {
      lastViewportLeft = viewport.scrollLeft;
      lastScrollbarLeft = 0;
    }
  }

  function schedule(delay = 50): void {
    if (destroyed) return;
    if (timer !== undefined) window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      timer = undefined;
      sync();
    }, delay);
  }

  const onViewportScroll = (): void => {
    if (viewport.scrollLeft === lastViewportLeft) return;
    lastViewportLeft = viewport.scrollLeft;
    if (dom.classList.contains('has-sticky-scrollbar')) {
      scrollbar.scrollLeft = lastViewportLeft;
      lastScrollbarLeft = scrollbar.scrollLeft;
    }
    applyShadowClasses(
      computeTableScrollState(viewport.scrollLeft, viewport.clientWidth, viewport.scrollWidth)
    );
  };

  const onScrollbarScroll = (): void => {
    if (scrollbar.scrollLeft === lastScrollbarLeft) return;
    lastScrollbarLeft = scrollbar.scrollLeft;
    viewport.scrollLeft = lastScrollbarLeft;
    lastViewportLeft = viewport.scrollLeft;
    applyShadowClasses(
      computeTableScrollState(viewport.scrollLeft, viewport.clientWidth, viewport.scrollWidth)
    );
  };

  const onWindowResize = (): void => schedule(60);

  viewport.addEventListener('scroll', onViewportScroll, { passive: true });
  scrollbar.addEventListener('scroll', onScrollbarScroll, { passive: true });
  window.addEventListener('resize', onWindowResize);

  let observer: ResizeObserver | null = null;
  if (typeof ResizeObserver !== 'undefined') {
    observer = new ResizeObserver(() => schedule(60));
    observer.observe(viewport);
    observer.observe(table);
  }

  // 首帧挂载后同步（不依赖 ResizeObserver 时序：无头窗口下 RO 可能被节流）
  schedule(0);

  return {
    dom,
    contentDOM: tbody,
    schedule,
    destroy(): void {
      destroyed = true;
      if (timer !== undefined) window.clearTimeout(timer);
      viewport.removeEventListener('scroll', onViewportScroll);
      scrollbar.removeEventListener('scroll', onScrollbarScroll);
      window.removeEventListener('resize', onWindowResize);
      observer?.disconnect();
    }
  };
}
