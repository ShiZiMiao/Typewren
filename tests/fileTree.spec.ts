import { test, expect } from '@playwright/test';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { closeApp, launchApp, loadContent, setDialog } from './helpers';

/* ============================================================
 * 文件树面板（docRegistry + dir:list 子树校验）
 * ============================================================ */

const RUN_ID = `${process.pid}-${Date.now()}`;
const WORK_DIR = join(tmpdir(), `typewren-filetree-test-${RUN_ID}`);

test.beforeAll(() => {
  if (existsSync(WORK_DIR)) rmSync(WORK_DIR, { recursive: true, force: true });
  mkdirSync(join(WORK_DIR, 'notes', 'sub'), { recursive: true });
  writeFileSync(join(WORK_DIR, 'notes', 'alpha.md'), '# Alpha\n');
  writeFileSync(join(WORK_DIR, 'notes', 'beta.md'), '# Beta\n');
  writeFileSync(join(WORK_DIR, 'notes', 'other.txt'), 'not markdown');
  writeFileSync(join(WORK_DIR, 'notes', 'sub', 'deep.md'), '# Deep\n');
});

test('文件树：tab 切换列出同目录 md、点击进入子目录导航', async () => {
  const app = await launchApp();
  try {
    await loadContent(app, '# 文件树测试', join(WORK_DIR, 'notes', 'alpha.md'));
    await app.window.waitForTimeout(400);

    // 默认在大纲 tab → 切到「文件」tab（侧栏卡片切换）
    await app.window.locator('#side-panel .side-tab[data-tab="files"]').click();
    await app.window.waitForTimeout(400);

    // 列出 alpha/beta/sub（other.txt 应被过滤）
    const items = app.window.locator('#filetree-items .filetree-item');
    await expect(items).toHaveCount(3);
    await expect(items.filter({ hasText: 'alpha.md' })).toHaveCount(1);
    await expect(items.filter({ hasText: 'beta.md' })).toHaveCount(1);
    await expect(items.filter({ hasText: 'other' })).toHaveCount(0);

    // 当前文档高亮
    await expect(app.window.locator('.ProseMirror h1')).toHaveText('文件树测试');

    // 点击子树进入
    await app.window.locator('#filetree-items .filetree-item', { hasText: 'sub' }).click();
    await expect(
      app.window.locator('#filetree-items .filetree-item', { hasText: 'deep.md' })
    ).toHaveCount(1);
    await expect(
      app.window.locator('#filetree-items .filetree-nav', { hasText: '返回上级' })
    ).toBeVisible();

    // 返回上级
    await app.window.locator('#filetree-items .filetree-nav', { hasText: '返回上级' }).click();
    await expect(items.filter({ hasText: 'alpha.md' })).toHaveCount(1);
  } finally {
    await closeApp(app);
  }
});

test('保存后文件树显示同目录文件', async () => {
  const app = await launchApp();
  try {
    await loadContent(app, '# 未命名', '');
    await app.window.waitForTimeout(400);
    // tab 先切到文件卡片
    await app.window.locator('#side-panel .side-tab[data-tab="files"]').click();
    await app.window.waitForTimeout(300);
    await expect(app.window.locator('#filetree-items .filetree-empty')).toHaveText(
      /保存文档后显示/
    );
  } finally {
    await closeApp(app);
  }
});

test('文件树点击文档：当前窗口就地打开（不新开窗口）；Ctrl+点击新窗口', async () => {
  const app = await launchApp();
  try {
    await loadContent(app, '# Alpha', join(WORK_DIR, 'notes', 'alpha.md'));
    await app.window.waitForTimeout(400);
    await app.window.locator('#side-panel .side-tab[data-tab="files"]').click();
    await app.window.waitForTimeout(400);

    const winCount = (): Promise<number> =>
      app.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length);

    // 普通点击 beta.md：当前窗口就地打开，窗口数保持 1
    await app.window.locator('#filetree-items .filetree-item', { hasText: 'beta.md' }).click();
    await app.window.waitForTimeout(600);
    expect(await winCount()).toBe(1);
    await expect(app.window.locator('#titlebar-title')).toContainText('beta.md');
    await expect(app.window.locator('.ProseMirror h1')).toHaveText('Beta');

    // Ctrl+点击 alpha.md：新窗口打开，窗口数变 2
    await app.window
      .locator('#filetree-items .filetree-item', { hasText: 'alpha.md' })
      .click({ modifiers: ['Control'] });
    await expect.poll(winCount, { timeout: 8000 }).toBe(2);
  } finally {
    await closeApp(app);
  }
});

test('文件树就地打开：脏文档走保存确认（取消则保持原文档）', async () => {
  const app = await launchApp();
  try {
    await loadContent(app, '# Alpha', join(WORK_DIR, 'notes', 'alpha.md'));
    await app.window.waitForTimeout(300);
    await app.window.locator('#side-panel .side-tab[data-tab="files"]').click();
    await app.window.waitForTimeout(300);

    // 编辑成脏
    await app.window.locator('.ProseMirror').click();
    await app.window.keyboard.type('未保存改动');
    await expect(app.window.locator('#titlebar-title')).toContainText('●');

    // 关闭保护/放弃更改确认选「取消」（discard=2）
    await setDialog(app, { discard: 2 });
    await app.window.locator('#filetree-items .filetree-item', { hasText: 'beta.md' }).click();
    await app.window.waitForTimeout(500);
    // 取消后仍停留在 alpha 且保持脏
    await expect(app.window.locator('#titlebar-title')).toContainText('alpha.md');
    await expect(app.window.locator('#titlebar-title')).toContainText('●');
  } finally {
    await closeApp(app);
  }
});
