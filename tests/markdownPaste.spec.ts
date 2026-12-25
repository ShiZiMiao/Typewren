import { test, expect } from '@playwright/test';
import { closeApp, launchApp, loadContent, sendCommand, type AppHandle } from './helpers';

/* ============================================================
 * 渲染视图粘贴纯文本 Markdown 自动转换：
 * - 剪贴板纯文本有 Markdown 特征 → Milkdown 解析成富文本节点插入；
 * - 单段落（**粗体** / [链接](url)）在光标处行内插入；
 * - 普通文本 / 代码块内 / 表格单元格 / Shift+粘贴 / 开关关闭时不转换。
 *
 * 用合成 ClipboardEvent（DataTransfer 写 text/plain）派发——与真实粘贴
 * 同一入口（PM 的 paste 处理在 view.dom 目标阶段），但不占用系统剪贴板，
 * 避免全量运行时与 contextMenu.spec 的真实剪贴板用例互相干扰。
 * ============================================================ */

let app: AppHandle;

test.beforeAll(async () => {
  app = await launchApp();
});

test.afterAll(async () => {
  await closeApp(app);
});

/**
 * 在目标元素上派发纯文本粘贴（无 HTML）。
 * 真实粘贴以焦点元素为 target 冒泡到 view.dom；这里直接派发到 view.dom /
 * 表格单元格（bubbles: true 仍会走到 PM 的 paste 监听）。
 */
function pasteText(targetSelector: string, text: string): Promise<void> {
  return app.window.evaluate(
    ({ selector, value }) => {
      const target = document.querySelector(selector);
      if (!target) throw new Error(`target not found: ${selector}`);
      const dt = new DataTransfer();
      dt.setData('text/plain', value);
      target.dispatchEvent(
        new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })
      );
    },
    { selector: targetSelector, value: text }
  );
}

test.describe('Markdown 纯文本粘贴转换', () => {
  test('块级 Markdown（标题/列表/代码块/表格）自动渲染为富文本节点', async () => {
    await loadContent(app, '');
    const md = [
      '# 粘贴标题',
      '',
      '- 列表一',
      '- 列表二',
      '',
      '```js',
      'const a = 1;',
      '```',
      '',
      '| 列一 | 列二 |',
      '| --- | --- |',
      '| 值一 | 值二 |'
    ].join('\n');
    await pasteText('.ProseMirror', md);

    const pm = app.window.locator('.ProseMirror');
    await expect(pm.locator('h1')).toContainText('粘贴标题', { timeout: 5000 });
    await expect(pm.locator('ul li')).toHaveCount(2);
    await expect(pm.locator('pre code')).toContainText('const a = 1;');
    await expect(pm.locator('table th')).toHaveCount(2);
    // 原 Markdown 标记不再以纯文本形态出现在正文里
    expect(await pm.textContent()).not.toContain('# 粘贴标题');
    expect(await pm.textContent()).not.toContain('| 列一 |');
  });

  test('单段落行内 Markdown（**粗体**）在光标处行内插入，不拆段', async () => {
    await loadContent(app, '前文后文');
    await app.window.locator('.ProseMirror p').click();
    // 无头窗口里 End/方向键对 PM 光标定位不可靠：直接设 DOM 选区到"前文|后文"
    await app.window.evaluate(() => {
      const p = document.querySelector('.ProseMirror p');
      const textNode = p?.firstChild;
      if (!textNode) return;
      const range = document.createRange();
      range.setStart(textNode, 2);
      range.collapse(true);
      const sel = window.getSelection()!;
      sel.removeAllRanges();
      sel.addRange(range);
    });
    await app.window.waitForTimeout(100);
    await pasteText('.ProseMirror', '**重点**');

    const p = app.window.locator('.ProseMirror p');
    await expect(p.locator('strong')).toHaveText('重点');
    await expect(p).toHaveText('前文重点后文');
    // 仍是同一个段落（未拆段）
    await expect(app.window.locator('.ProseMirror > p')).toHaveCount(1);
  });

  test('普通文本不转换（保持原样粘贴）', async () => {
    await loadContent(app, '');
    await pasteText('.ProseMirror', '这是一段普通文本，没有任何 Markdown 语法。\n第二行。');
    const pm = app.window.locator('.ProseMirror');
    await expect(pm).toContainText('这是一段普通文本，没有任何 Markdown 语法。');
    await expect(pm.locator('strong, h1, ul, pre')).toHaveCount(0);
    expect(await pm.textContent()).toContain('第二行。');
  });

  test('代码块内粘贴 Markdown 保持字面文本', async () => {
    await loadContent(app, '```\nline\n```');
    const code = app.window.locator('.ProseMirror pre code');
    await code.click();
    await pasteText('.ProseMirror pre', '# 不是标题\n**不是粗体**');
    await expect(code).toContainText('# 不是标题');
    await expect(code).toContainText('**不是粗体**');
    await expect(app.window.locator('.ProseMirror h1')).toHaveCount(0);
  });

  test('开关关闭后不再转换（设置项 edit:markdown-paste 切回）', async () => {
    await loadContent(app, '');
    await sendCommand(app, 'edit:markdown-paste'); // 关
    await pasteText('.ProseMirror', '# 关闭后不转换\n\n**仍是纯文本**');
    const pm = app.window.locator('.ProseMirror');
    await expect(pm).toContainText('# 关闭后不转换');
    await expect(pm.locator('h1, strong')).toHaveCount(0);

    // 恢复开启（避免给后续用例留副作用）
    await sendCommand(app, 'edit:markdown-paste');
    await loadContent(app, '');
    await pasteText('.ProseMirror', '# 恢复开启');
    await expect(pm.locator('h1')).toContainText('恢复开启');
  });

  test('表格单元格内粘贴 Markdown：行内格式保留，多行用单元格换行，表格结构不破坏', async () => {
    await loadContent(app, '| 列一 | 列二 |\n| --- | --- |\n| 值一 | 值二 |\n');
    const cell = app.window.locator('.ProseMirror td').first();
    await cell.click();
    await app.window.waitForTimeout(200);
    await pasteText('.ProseMirror td', '# 标题\n\n**粗体**');
    // 表格仍是 2x2 结构，未被拆坏/撑列
    await expect(app.window.locator('.ProseMirror table')).toHaveCount(1);
    await expect(app.window.locator('.ProseMirror th')).toHaveCount(2);
    await expect(app.window.locator('.ProseMirror td')).toHaveCount(2);
    await expect(app.window.locator('.ProseMirror h1')).toHaveCount(0);
    // 单元格内：标题行保留字面文本，行间是 cell_break 换行，粗体行解析为 strong
    const firstCell = app.window.locator('.ProseMirror td').first();
    await expect(firstCell).toContainText('# 标题');
    await expect(firstCell.locator('br[data-type="cell-break"]')).toHaveCount(1);
    await expect(firstCell.locator('strong')).toHaveText('粗体');
  });

  test('Shift+粘贴按纯文本粘贴，不做转换', async () => {
    await loadContent(app, '');
    // 合成 Shift 按键态（插件在 window 捕获阶段记录 shiftHeld）
    await app.window.evaluate(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Shift', shiftKey: true }));
    });
    await pasteText('.ProseMirror', '# Shift 不转换');
    await app.window.evaluate(() => {
      window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Shift', shiftKey: false }));
    });
    const pm = app.window.locator('.ProseMirror');
    await expect(pm).toContainText('# Shift 不转换');
    await expect(pm.locator('h1')).toHaveCount(0);
  });
});
