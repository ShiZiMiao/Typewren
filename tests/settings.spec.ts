import { test, expect } from '@playwright/test';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { closeApp, launchApp, loadContent, sendCommand, type AppHandle } from './helpers';

/* ============================================================
 * 偏好设置（第一优先任务）：对话框读写、即时生效、重启保留、自动保存
 * 用独立 --user-data-dir 隔离 settings.json / localStorage，
 * 避免与其它 spec 共用默认配置互相污染。
 * ============================================================ */

let app: AppHandle;
let dataDir: string;
let docPath: string;

function settingsFile(): string {
  return join(dataDir, 'settings.json');
}

function readSettingsFile(): Record<string, unknown> {
  return JSON.parse(readFileSync(settingsFile(), 'utf-8'));
}

const MS_YH = "'Microsoft YaHei', 'PingFang SC', sans-serif";

test.beforeAll(async () => {
  dataDir = mkdtempSync(join(tmpdir(), 'typewren-settings-'));
  docPath = join(dataDir, 'autosave-doc.md');
  app = await launchApp([`--user-data-dir=${dataDir}`]);
});

test.afterAll(async () => {
  await closeApp(app);
});

async function openSettings(): Promise<void> {
  await sendCommand(app, 'file:preferences');
  await expect(app.window.locator('#settings-dialog')).toBeVisible({ timeout: 5000 });
}

test.describe('偏好设置', () => {
  test('菜单含「偏好设置…」入口（文件菜单，带快捷键）', async () => {
    const found = await app.app.evaluate(({ Menu }) => {
      const menu = Menu.getApplicationMenu();
      const file = menu?.items.find((i) => i.label === '文件');
      return file?.submenu?.items.some((i) => i.label === '偏好设置…') ?? false;
    });
    expect(found).toBe(true);
  });

  test('打开对话框并展示默认值', async () => {
    await openSettings();
    await expect(app.window.locator('#settings-font-size')).toHaveValue('16');
    await expect(app.window.locator('#settings-line-height')).toHaveValue('1.6');
    await expect(app.window.locator('#settings-editor-width')).toHaveValue('1200');
    await expect(app.window.locator('#settings-theme')).toHaveValue('system');
    await expect(app.window.locator('#settings-autosave')).not.toBeChecked();
    await expect(app.window.locator('#settings-draft-interval')).toHaveValue('30');
    // 粘贴 Markdown 自动转换默认开启
    await expect(app.window.locator('#settings-markdown-paste')).toBeChecked();
  });

  test('排版修改即时生效（字号/行距/宽度/字体）', async () => {
    await app.window.locator('#settings-font-size').fill('20');
    await app.window.locator('#settings-line-height').fill('2');
    await app.window.locator('#settings-editor-width').fill('1400');
    await app.window.locator('#settings-font-family').selectOption(MS_YH);
    await app.window.waitForTimeout(300);

    const pm = app.window.locator('.ProseMirror');
    const font = await pm.evaluate((el) => getComputedStyle(el as HTMLElement).fontSize);
    expect(font).toBe('20px');
    const vars = await app.window.evaluate(() => {
      const st = getComputedStyle(document.documentElement);
      return {
        lineHeight: st.getPropertyValue('--editor-line-height').trim(),
        width: st.getPropertyValue('--editor-max-width').trim(),
        family: st.getPropertyValue('--editor-font-family').trim()
      };
    });
    expect(vars.lineHeight).toBe('2');
    expect(vars.width).toBe('min(90vw, 1400px)');
    expect(vars.family).toBe(MS_YH);
    const familyComputed = await pm.evaluate(
      (el) => getComputedStyle(el as HTMLElement).fontFamily
    );
    expect(familyComputed).toContain('Microsoft YaHei');
  });

  test('主题下拉切换生效', async () => {
    await app.window.locator('#settings-theme').selectOption('dark');
    // theme 走 nativeTheme 时钟（广播或 300ms 兜底）
    await app.window.waitForTimeout(600);
    const theme = await app.window.evaluate(() => document.documentElement.dataset.theme);
    expect(theme).toBe('dark');
  });

  test('拼写检查开关生效（编辑器 spellcheck 属性）', async () => {
    await app.window.locator('#settings-spellcheck').check();
    await app.window.waitForTimeout(200);
    expect(
      await app.window.evaluate(() =>
        document.querySelector('.ProseMirror')?.getAttribute('spellcheck')
      )
    ).toBe('true');
  });

  test('自动保存：开启后定时写盘（无需 Ctrl+S）', async () => {
    await app.window.locator('#settings-autosave').check();
    await app.window.locator('#settings-autosave-interval').fill('5');
    await app.window.waitForTimeout(300);

    // 模态设置框会拦截编辑器点击：先关闭再编辑
    await app.window.locator('#settings-close').click();
    await expect(app.window.locator('#settings-dialog')).toBeHidden({ timeout: 3000 });

    writeFileSync(docPath, '初始内容', 'utf-8');
    await loadContent(app, '初始内容', docPath);
    await app.window.locator('.ProseMirror').click();
    await app.window.keyboard.press('Control+End');
    await app.window.keyboard.type('追加文本');

    // 5s 间隔自动保存：轮询磁盘内容直到出现追加文本
    await expect
      .poll(
        () => {
          try {
            return readFileSync(docPath, 'utf-8');
          } catch {
            return '';
          }
        },
        { timeout: 12000, intervals: [500] }
      )
      .toContain('追加文本');
  });

  test('settings.json 持久化内容正确（自置设置后断言，不依赖前序用例写入值）', async () => {
    // 顺序解耦：旧实现硬编码前序用例（排版/主题/拼写/自动保存）改出的值，
    // 单独重跑或调序即假失败。本用例自行写入完整设置再断言落盘内容；
    // 这些值同时是「重启后设置保留」的前置状态（它只依赖本用例的落盘结果）
    const profile = {
      fontFamily: MS_YH,
      fontSize: 20,
      lineHeight: 2,
      editorWidth: 1400,
      theme: 'dark',
      autoSave: true,
      autoSaveInterval: 5,
      spellcheck: true,
      draftInterval: 30,
      autoPairs: true
    };
    await app.window.evaluate((s) => {
      (window as unknown as { typewren: { setSettings(x: unknown): void } }).typewren.setSettings(
        s
      );
    }, profile);
    // 落盘有 300ms 防抖（合并逐击键的设置写），轮询到内容一致
    await expect
      .poll(
        () => {
          try {
            return readSettingsFile();
          } catch {
            return {};
          }
        },
        { timeout: 5000 }
      )
      .toMatchObject(profile);
  });

  test('重启后设置保留（排版/主题/对话框回显）', async () => {
    await closeApp(app);
    app = await launchApp([`--user-data-dir=${dataDir}`]);

    // 启动即生效：无需打开对话框，编辑器排版已是设置值
    const font = await app.window
      .locator('.ProseMirror')
      .evaluate((el) => getComputedStyle(el as HTMLElement).fontSize);
    expect(font).toBe('20px');
    expect(await app.window.evaluate(() => document.documentElement.dataset.theme)).toBe('dark');

    await openSettings();
    await expect(app.window.locator('#settings-font-size')).toHaveValue('20');
    await expect(app.window.locator('#settings-line-height')).toHaveValue('2');
    await expect(app.window.locator('#settings-font-family')).toHaveValue(MS_YH);
    await expect(app.window.locator('#settings-theme')).toHaveValue('dark');
    await expect(app.window.locator('#settings-autosave')).toBeChecked();
  });

  test('Esc 关闭对话框', async () => {
    await app.window.keyboard.press('Escape');
    await expect(app.window.locator('#settings-dialog')).toBeHidden({ timeout: 3000 });
  });
});

test.describe('宽度调整保持阅读位置（滚动锚定）', () => {
  test('改编辑区宽度（对话框打开时）与窗口缩放都不把阅读位置甩回光标/文档头', async () => {
    // 独立实例：避免复用前序测试的 1400 宽度/字号设置
    const local = await launchApp();
    /** 取编辑区视口顶部第一个可见段落的文本（用于断言位置未跳） */
    const topVisibleText = (): Promise<string> =>
      local.window.evaluate(() => {
        const c = document.getElementById('editor-container');
        if (!c) return '';
        const cTop = c.getBoundingClientRect().top;
        for (const el of Array.from(document.querySelectorAll('.ProseMirror > *'))) {
          const r = el.getBoundingClientRect();
          if (r.bottom > cTop + 2) return (el.textContent ?? '').trim().slice(0, 12);
        }
        return '';
      });
    try {
      const paragraphs = Array.from(
        { length: 80 },
        (_, i) =>
          `第 ${i + 1} 段：这是用于验证宽度调整时内容位置是否保持的一段中文示例文本，包含足够多字符以便换行。`
      ).join('\n\n');
      await loadContent(local, `${paragraphs}\n`);

      // 光标落在前部段落，再滚到文档中部阅读（光标不在视口内）
      await local.window.locator('.ProseMirror > p').nth(10).click();
      await local.window.waitForTimeout(200);
      await local.window.evaluate(() => {
        const c = document.getElementById('editor-container')!;
        c.scrollTop = 1500;
      });
      await local.window.waitForTimeout(350);
      const before = await topVisibleText();
      const scrollBefore = await local.window.evaluate(
        () => document.getElementById('editor-container')!.scrollTop
      );
      // 只断言落在文档中部（不在文档头/尾）——具体段号随字体度量平台差异变化，
      // 硬编码段号在 CI 上会误报（同一 scrollTop 本地/CI 段号不同）
      const beforeNo = Number((before.match(/^第 (\d+) 段/) ?? [])[1] ?? NaN);
      expect(beforeNo).toBeGreaterThan(2);
      expect(beforeNo).toBeLessThan(75);
      /** 顶部段落序号（容许 ±1 段：窗口变宽时顶部被裁掉一部分的块变矮后
       *  可能整段滑出视口，顶部的第一个可见段落顺延为下一段，非位置丢失） */
      const topParagraphNo = async (): Promise<number> => {
        const m = (await topVisibleText()).match(/^第 (\d+) 段/);
        return m ? Number(m[1]) : NaN;
      };
      const expectNear = async (): Promise<void> => {
        const afterNo = await topParagraphNo();
        expect(Math.abs(afterNo - beforeNo)).toBeLessThanOrEqual(1);
      };

      // 通过偏好设置改编辑区宽度 → 关闭对话框后阅读位置不变（不被滚回光标处）
      await sendCommand(local, 'file:preferences');
      await expect(local.window.locator('#settings-dialog')).toBeVisible({ timeout: 5000 });
      await local.window.locator('#settings-editor-width').fill('900');
      await local.window.waitForTimeout(300);
      await local.window.keyboard.press('Escape');
      await expect(local.window.locator('#settings-dialog')).toBeHidden({ timeout: 3000 });
      await local.window.waitForTimeout(350);
      await expectNear();
      const scrollAfter = await local.window.evaluate(
        () => document.getElementById('editor-container')!.scrollTop
      );
      // 宽度变窄后换行增多、scrollTop 可增大，但不应退回光标/文档头部
      expect(scrollAfter).toBeGreaterThanOrEqual(scrollBefore - 5);

      // 窗口宽度变化（编辑区可用宽度变化）同样保持顶部内容
      await sendCommand(local, 'view:zoom-reset');
      for (const width of [1300, 1100, 1000]) {
        await local.app.evaluate(({ BrowserWindow }, w) => {
          BrowserWindow.getAllWindows()[0].setSize(w, 900);
        }, width);
        await local.window.waitForTimeout(350);
        await expectNear();
      }

      // 侧边栏收起 / 展开（可用宽度变化）同样保持顶部内容
      await sendCommand(local, 'view:outline');
      await local.window.waitForTimeout(400);
      await expectNear();
      await sendCommand(local, 'view:outline');
      await local.window.waitForTimeout(400);
      await expectNear();
    } finally {
      await closeApp(local);
    }
  });
});
