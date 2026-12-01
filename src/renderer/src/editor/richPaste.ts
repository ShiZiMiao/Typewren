import type { EditorView } from '@milkdown/kit/prose/view';

/* ============================================================
 * 富文本粘贴：data URI 图片先落盘再插入（0.8.4，混合复制配套）
 * 混合复制把图片内嵌成 data URI 放进剪贴板 HTML；若原样插回编辑器，
 * Markdown 里会写入巨大的 base64（跨文档粘贴时尤其糟）。这里在粘贴
 * 事件到达 PM 之前拦下，把每张 data URI 图片存成当前文档 assets 的
 * 文件、src 换成相对引用，再交给 PM 原生 HTML 解析插入（保留
 * data-pm-slice 的切片结构语义）。
 *
 * 监听必须挂 document **捕获阶段**：PM 的 paste 监听挂在编辑器 DOM 的
 * 目标阶段，同一元素上的监听按注册顺序执行——晚注册的监听拦不住它。
 * ============================================================ */

/**
 * 安装富文本粘贴处理。
 * @param localizeHtmlImages 把 HTML 里 data URI 图片落盘并改写 src 的回调，
 *   由 ImageService.localizeHtmlImages 提供（复用粘贴落盘/相对路径计算）。
 */
export function installRichPaste(
  view: EditorView,
  localizeHtmlImages: (html: string) => Promise<string>
): void {
  document.addEventListener(
    'paste',
    (event: ClipboardEvent) => {
      const target = event.target;
      // 只处理编辑器内的粘贴（源码模式 textarea / 对话框输入框不拦）
      if (!(target instanceof Node) || !view.dom.contains(target)) return;
      const html = event.clipboardData?.getData('text/html') ?? '';
      if (!html.includes('data:image/')) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      const insert = (htmlToInsert: string): void => {
        try {
          view.pasteHTML(htmlToInsert);
        } catch {
          // 编辑器已销毁等极端情况：忽略（粘贴内容已无法插入）
        }
      };
      void localizeHtmlImages(html).then(insert, () => insert(html));
    },
    true
  );
}
