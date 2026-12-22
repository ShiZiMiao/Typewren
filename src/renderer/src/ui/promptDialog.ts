/* ============================================================
 * 轻量模态输入框 —— window.prompt 的替代实现
 * Electron 渲染进程不支持 window.prompt（调用直接抛错），
 * 菜单里的「插入链接 / 插入图片」因此改用自研对话框：
 * 单输入 + 确定/取消，Enter 确认、Esc 取消、点遮罩取消。
 * 返回 Promise<string | null>（null = 取消/关闭）。
 * ============================================================ */

import { captureDomSelection, restoreFocusWithSelection } from './domSelection';

export interface PromptDialogOptions {
  /** 标题（同时作为对话框 aria-label） */
  title: string;
  /** 输入框上方说明文字 */
  label?: string;
  /** 初始值（打开时全选，便于覆盖输入） */
  defaultValue?: string;
  /** 占位提示 */
  placeholder?: string;
  confirmText?: string;
  cancelText?: string;
}

export function promptDialog(options: PromptDialogOptions): Promise<string | null> {
  const previousFocus = document.activeElement as HTMLElement | null;
  const previousSelection = captureDomSelection();

  const overlay = document.createElement('div');
  overlay.className = 'prompt-overlay';

  const dialog = document.createElement('div');
  dialog.className = 'prompt-dialog';
  dialog.id = 'prompt-dialog';
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  dialog.setAttribute('aria-label', options.title);

  const title = document.createElement('div');
  title.className = 'prompt-title';
  title.textContent = options.title;

  const input = document.createElement('input');
  input.id = 'prompt-input';
  input.type = 'text';
  input.spellcheck = false;
  if (options.label) {
    const label = document.createElement('label');
    label.className = 'prompt-label';
    label.textContent = options.label;
    label.htmlFor = input.id;
    dialog.append(title, label, input);
  } else {
    dialog.append(title, input);
  }
  if (options.placeholder) input.placeholder = options.placeholder;

  const actions = document.createElement('div');
  actions.className = 'prompt-actions';

  const btnCancel = document.createElement('button');
  btnCancel.id = 'prompt-cancel';
  btnCancel.type = 'button';
  btnCancel.className = 'prompt-btn';
  btnCancel.textContent = options.cancelText ?? '取消';

  const btnOk = document.createElement('button');
  btnOk.id = 'prompt-ok';
  btnOk.type = 'button';
  btnOk.className = 'prompt-btn prompt-btn-primary';
  btnOk.textContent = options.confirmText ?? '确定';

  actions.append(btnCancel, btnOk);
  dialog.append(actions);
  overlay.append(dialog);
  document.body.append(overlay);

  let settled = false;
  const close = (value: string | null): void => {
    if (settled) return;
    settled = true;
    overlay.remove();
    // 焦点还给打开前的元素并恢复原选区（preventScroll：不滚动编辑区跳离阅读位置；
    // 选区还原避免 PM 的 DOMObserver 把选区重置误判为归零而 scrollToSelection）
    restoreFocusWithSelection(previousFocus, previousSelection);
    resolve(value);
  };

  let resolve!: (value: string | null) => void;
  const promise = new Promise<string | null>((r) => {
    resolve = r;
  });

  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      close(input.value);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      close(null);
    }
  });
  btnOk.addEventListener('click', () => close(input.value));
  btnCancel.addEventListener('click', () => close(null));
  // 点击遮罩（非对话框区域）视为取消
  overlay.addEventListener('click', (event) => {
    if (event.target === overlay) close(null);
  });

  // Esc 兜底 + Tab 焦点圈：aria-modal 的对话框焦点不能 Tab 逃逸到背后的
  // 编辑器（逃出后 Esc/Enter 语义全乱）。只在 输入框/取消/确定 三者间循环。
  const focusables: HTMLElement[] = [input, btnCancel, btnOk];
  overlay.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      close(null);
      return;
    }
    if (event.key !== 'Tab') return;
    event.preventDefault();
    const current = focusables.indexOf(document.activeElement as HTMLElement);
    const step = event.shiftKey ? -1 : 1;
    // 焦点在圈外（含刚打开未聚焦）时：Tab → 首元素、Shift+Tab → 末元素
    const next = current === -1 ? (event.shiftKey ? focusables.length - 1 : 0) : current + step;
    focusables[(next + focusables.length) % focusables.length].focus();
  });

  input.value = options.defaultValue ?? '';
  // setTimeout(0) 而非 rAF：无头/后台窗口 rAF 被 Chromium 节流，
  // 初始聚焦可能永不执行（测试 Esc 关闭前必须先显式 focus 的老坑）
  window.setTimeout(() => {
    input.focus();
    input.select();
  }, 0);

  return promise;
}
