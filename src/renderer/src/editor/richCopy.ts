import type { EditorView } from '@milkdown/kit/prose/view';

import { decodeImageRef, getImageDocDirProvider } from './imageView';
import { fromLocalImageUrl, resolveImageSrc } from '../../../shared/imageUrl';

/* ============================================================
 * 混合选区富文本复制（0.8.4，issue #2 后续）
 * 选中文字 + 图片一起复制时，PM 默认 HTML 里的 <img src> 是文档内相对
 * 路径（./assets/x.png）——外部富文本目标（浏览器/Word/笔记软件）按自己的
 * 基址解析必然裂图。这里在选区含图片时接管复制：把每张本地图片读成
 * data URI 内嵌进 HTML（外加纯文本），交主进程写剪贴板，粘贴方无需访问
 * 文档目录即可显示图片。
 * - 只处理本地图片（typewren-img 可解析的路径）；http(s) 等外链原样保留；
 * - 单张图片选区仍走 copySelectedImage 的位图路径（聊天软件可直接粘贴）；
 * - 粘贴回 Typewren 时由 richPaste.ts 把 data URI 落盘回 assets，避免
 *   base64 写进 Markdown（见 imagePasteService.localizeHtmlImages）。
 * ============================================================ */

/** 选区是否包含图片节点（混合复制接管条件；单图选区由 copySelectedImage 先处理） */
export function selectionContainsImage(view: EditorView): boolean {
  const { from, to } = view.state.selection;
  let found = false;
  view.state.doc.nodesBetween(from, to, (node) => {
    if (node.type.name === 'image') {
      found = true;
      return false;
    }
    return undefined;
  });
  return found;
}

/** 把序列化 HTML 里的本地图片 src 换成 data URI（原地修改，读不到则保持原样） */
async function embedLocalImages(root: HTMLElement): Promise<void> {
  const docDir = getImageDocDirProvider()();
  const images = Array.from(root.querySelectorAll('img'));
  await Promise.all(
    images.map(async (img) => {
      const src = img.getAttribute('src') ?? '';
      if (!src || src.startsWith('data:')) return;
      try {
        // 与编辑器显示同一解析口径：相对引用按文档目录、绝对路径/历史编码统一
        const localPath = fromLocalImageUrl(resolveImageSrc(decodeImageRef(src), docDir));
        if (!localPath) return; // http(s)/blob 等外部引用：目标应用自行加载
        const dataUrl = await window.typewren.readImageDataUrl(localPath);
        if (dataUrl) img.setAttribute('src', dataUrl);
      } catch {
        // 单张图片读取/协议失败：保持原 src，不拖垮整段复制
      }
    })
  );
}

/**
 * 复制事件代数：每次 copy 事件自增。混合复制是异步链路（读盘 + base64 + IPC），
 * 若期间用户又复制了别的内容（文本/单图），迟到的富文本写入不得覆盖新剪贴板，
 * 写回前用代数校验丢弃陈旧结果。
 */
let copyEpoch = 0;

/** 每个 copy 事件入口调用一次（含不接管的普通复制），返回本次代数 */
export function markCopyEvent(): number {
  copyEpoch += 1;
  return copyEpoch;
}

/**
 * 混合选区（文字 + 图片）复制：HTML 内嵌图片 data URI + 纯文本。
 * 先同步序列化再 await（序列化后选区变化不影响已取的快照）。
 * @param epoch markCopyEvent() 的返回值；写回时已过期则静默丢弃。
 */
export async function copyRichSelection(view: EditorView, epoch: number): Promise<void> {
  const { dom, text } = view.serializeForClipboard(view.state.selection.content());
  try {
    await embedLocalImages(dom);
  } catch {
    // 内嵌链路异常：退回原始引用（文字仍可粘贴），不阻断复制
  }
  if (epoch !== copyEpoch) return; // 期间发生了新的复制，丢弃本次结果
  window.typewren.writeRichClipboard(dom.innerHTML, text);
}
