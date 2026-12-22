/* ============================================================
 * 导出成功提示卡（右下角非模态浮层，仿 updateToast）
 * 导出完成后显示「已导出 HTML：xxx.html」，几秒自动收起、可手动关闭；
 * 带目标路径时提供「在文件夹中显示」（复用 file:show-in-folder 白名单）。
 * 与 #update-download-panel 独立（不同 id/类名，互不影响）。
 * ============================================================ */

const AUTO_HIDE_MS = 6000;

export class ExportToast {
  private panel: HTMLElement;
  private titleEl: HTMLElement;
  private pathEl: HTMLElement;
  private revealBtn: HTMLButtonElement;
  private hideTimer: number | undefined;
  private currentPath = '';

  constructor() {
    const panel = document.createElement('aside');
    panel.id = 'export-toast';
    panel.setAttribute('role', 'status');
    panel.setAttribute('aria-live', 'polite');
    panel.classList.add('hidden');

    const head = document.createElement('div');
    head.className = 'et-head';
    const title = document.createElement('span');
    title.className = 'et-title';
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'et-close';
    closeBtn.title = '关闭提示';
    closeBtn.textContent = '✕';
    head.append(title, closeBtn);

    const pathEl = document.createElement('div');
    pathEl.className = 'et-path';

    const actions = document.createElement('div');
    actions.className = 'et-actions';
    const revealBtn = document.createElement('button');
    revealBtn.type = 'button';
    revealBtn.className = 'et-btn';
    revealBtn.textContent = '在文件夹中显示';
    actions.appendChild(revealBtn);

    panel.append(head, pathEl, actions);
    document.body.appendChild(panel);

    this.panel = panel;
    this.titleEl = title;
    this.pathEl = pathEl;
    this.revealBtn = revealBtn;

    closeBtn.addEventListener('click', () => this.hide());
    revealBtn.addEventListener('click', () => {
      if (this.currentPath) window.typewren.showInFolder(this.currentPath);
    });
  }

  /** 展示一次导出成功提示（label 如 "HTML" / "PDF"；path 可为空串） */
  show(label: string, path: string): void {
    window.clearTimeout(this.hideTimer);
    this.currentPath = path;
    this.titleEl.textContent = path ? `已导出 ${label}：${baseName(path)}` : `已导出 ${label}`;
    this.pathEl.textContent = path;
    this.pathEl.title = path;
    this.pathEl.style.display = path ? '' : 'none';
    this.revealBtn.style.display = path ? '' : 'none';
    this.panel.classList.remove('hidden');
    this.hideTimer = window.setTimeout(() => this.hide(), AUTO_HIDE_MS);
  }

  hide(): void {
    window.clearTimeout(this.hideTimer);
    this.hideTimer = undefined;
    this.panel.classList.add('hidden');
  }
}

function baseName(filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/');
  return normalized.slice(normalized.lastIndexOf('/') + 1);
}

let instance: ExportToast | null = null;

/** 单例入口（命令路由成功路径调用） */
export function showExportToast(label: string, path: string): void {
  if (!instance) instance = new ExportToast();
  instance.show(label, path);
}
