/* ============================================================
 * 图片灯箱预览：双击编辑器内图片 → 全屏遮罩展示大图
 * 单例 #image-lightbox 挂 body；点击任意处 / Esc 关闭；
 * 文本选中/单击选图（供复制）行为不变。
 * ============================================================ */

const LIGHTBOX_ID = 'image-lightbox';

let activeKeyHandler: ((event: KeyboardEvent) => void) | null = null;

export function openImageLightbox(src: string, alt = ''): void {
  if (!src) return;
  closeImageLightbox();

  const overlay = document.createElement('div');
  overlay.id = LIGHTBOX_ID;
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-label', '图片预览');

  const img = document.createElement('img');
  img.id = 'image-lightbox-img';
  img.src = src;
  img.alt = alt;
  overlay.appendChild(img);

  overlay.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    closeImageLightbox();
  });
  activeKeyHandler = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeImageLightbox();
    }
  };
  document.addEventListener('keydown', activeKeyHandler, true);

  document.body.appendChild(overlay);
}

export function closeImageLightbox(): void {
  if (activeKeyHandler) {
    document.removeEventListener('keydown', activeKeyHandler, true);
    activeKeyHandler = null;
  }
  document.getElementById(LIGHTBOX_ID)?.remove();
}
