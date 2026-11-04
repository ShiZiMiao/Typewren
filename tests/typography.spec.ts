import { test, expect } from '@playwright/test';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchApp, closeApp, loadContent, sendCommand, type AppHandle } from './helpers';

let app: AppHandle;

const WORK_DIR = join(tmpdir(), 'typewren-typography-test');
const ROUNDTRIP_PATH = join(WORK_DIR, 'roundtrip.md');

test.beforeAll(async () => {
  if (existsSync(WORK_DIR)) rmSync(WORK_DIR, { recursive: true, force: true });
  mkdirSync(WORK_DIR, { recursive: true });
  app = await launchApp();
});

test.afterAll(async () => {
  await closeApp(app);
});

/** 统计元素内文本渲染出的"视觉行"数：range 行内碎片 rect 按行顶聚类
 * （行内 code/原子节点会把同一行劈成多个 rect，行顶差 <10px 视作同一行） */
function countVisualLines(selector: string): Promise<number> {
  return app.window.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) return -1;
    const range = document.createRange();
    range.selectNodeContents(el);
    const tops = [...range.getClientRects()].map((r) => r.top).sort((a, b) => a - b);
    let lines = 0;
    let last = -Infinity;
    for (const t of tops) {
      if (t - last > 10) {
        lines += 1;
        last = t;
      }
    }
    return lines;
  }, selector);
}

test.describe('软换行渲染与 Typora 对齐排版', () => {
  test('软换行（单 \\n）渲染为真换行，多行块不糊成一段', async () => {
    await loadContent(app, '> 第一行内容\n> 第二行内容\n> 第三行内容\n\n正文甲\n正文乙', '');
    expect(await countVisualLines('.ProseMirror blockquote p')).toBe(3);
    expect(await countVisualLines('.ProseMirror > p')).toBe(2);
  });

  test('硬换行（行尾两空格 + \\n）仍渲染为换行', async () => {
    await loadContent(app, '硬换行甲  \n硬换行乙', '');
    expect(await countVisualLines('.ProseMirror > p')).toBe(2);
  });

  test('软换行保存往返：单 \\n 原样保留（不并行、不改写硬换行）', async () => {
    const content = '# 标题\n\n> 第一行内容\n> 第二行内容\n> 第三行内容\n\n段落甲\n段落乙\n';
    writeFileSync(ROUNDTRIP_PATH, content, 'utf-8');
    await loadContent(app, content, ROUNDTRIP_PATH);
    // 末尾追加一字置脏（干净态 save 不写盘）
    await app.window.locator('.ProseMirror').click();
    await app.window.keyboard.press('Control+End');
    await app.window.keyboard.type('X');
    await app.window.waitForTimeout(300);
    await sendCommand(app, 'save');
    await expect
      .poll(() => readFileSync(ROUNDTRIP_PATH, 'utf-8'))
      .toBe(content.replace('段落乙\n', '段落乙X\n'));
  });

  test('Typora 对齐：标题字号/下划线、引用白底竖条、行内码无边框、表格紧凑', async () => {
    await loadContent(
      app,
      '# 大标题\n\n## 小节\n\n> 引用一\n> 引用二\n\n行内 `code`。\n\n| 层 | 症状 |\n| --- | --- |\n| L1 | 断档 |',
      ''
    );
    const styles = await app.window.evaluate(() => {
      const g = (s: string, p: string): string | null => {
        const el = document.querySelector(s);
        return el ? getComputedStyle(el).getPropertyValue(p) : null;
      };
      return {
        h1Size: g('.ProseMirror h1', 'font-size'),
        h1Rule: g('.ProseMirror h1', 'border-bottom-width'),
        h2Rule: g('.ProseMirror h2', 'border-bottom-width'),
        ruleColor: g('.ProseMirror h1', 'border-bottom-color'),
        quoteBg: g('.ProseMirror blockquote', 'background-color'),
        quoteBar: g('.ProseMirror blockquote', 'border-left-color'),
        codeBorder: g('.ProseMirror p code', 'border-top-width'),
        tdPMargin: g('.ProseMirror td > p', 'margin-top'),
        thBg: g('.ProseMirror th', 'background-color'),
        thWeight: g('.ProseMirror th', 'font-weight')
      };
    });
    expect(styles.h1Size).toBe('36px');
    expect(styles.h1Rule).toBe('1px');
    expect(styles.h2Rule).toBe('1px');
    expect(styles.ruleColor).toBe('rgb(231, 231, 231)');
    expect(styles.quoteBg).toBe('rgba(0, 0, 0, 0)');
    expect(styles.quoteBar).toBe('rgb(223, 226, 229)');
    expect(styles.codeBorder).toBe('0px');
    expect(styles.tdPMargin).toBe('0px');
    expect(styles.thBg).toBe('rgb(248, 248, 248)');
    expect(styles.thWeight).toBe('500');
  });

  test('大纲侧栏长标题换行展示（不省略号截断）', async () => {
    await loadContent(
      app,
      '# 开始\n\n## 一段非常长的大纲标题用来验证侧栏换行展示而不是省略号截断\n\n### 后续小节',
      ''
    );
    const item = app.window.locator('.outline-item').nth(1);
    await expect(item).toContainText('一段非常长的大纲标题');
    const info = await item.evaluate((el) => ({
      ws: getComputedStyle(el).whiteSpace,
      h: el.getBoundingClientRect().height
    }));
    expect(info.ws).toBe('normal');
    // 26 字标题在 200px 侧栏里必折 2 行：高度应超过单行（13px 字 × 1.45 + 8px 内距 ≈ 27px）
    expect(info.h).toBeGreaterThan(34);
  });
});
