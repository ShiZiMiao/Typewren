import { test, expect } from '@playwright/test';
import { closeApp, launchApp, loadContent, type AppHandle } from './helpers';

/* ============================================================
 * 已有链接编辑条（linkEditBar.ts）：
 * 光标/选区落在链接文字内 → 浮层出现并预填 URL；
 * 应用改地址、非法地址拒绝、移除链接保文字、Esc 关闭、点击外部关闭。
 * ============================================================ */

let app: AppHandle;

test.beforeAll(async () => {
  app = await launchApp();
});

test.afterAll(async () => {
  await closeApp(app);
});

test('点击链接弹出编辑条：预填地址、可改地址、移除链接、非法地址拒绝', async () => {
  await loadContent(app, '点 [milkdown](https://milkdown.dev) 链接\n');
  const link = app.window.locator('.ProseMirror a');
  await expect(link).toHaveCount(1);

  await link.click();
  await expect(app.window.locator('#link-edit-bar')).toBeVisible({ timeout: 5000 });
  await expect(app.window.locator('#link-edit-input')).toHaveValue('https://milkdown.dev');

  // 应用新地址
  await app.window.locator('#link-edit-input').fill('https://example.org/new');
  await app.window.locator('#link-edit-apply').click();
  await app.window.waitForTimeout(200);
  await expect(link).toHaveAttribute('href', 'https://example.org/new');

  // 非法协议不生效并提示
  await link.click();
  await app.window.waitForTimeout(200);
  await app.window.locator('#link-edit-input').fill('javascript:alert(1)');
  await app.window.locator('#link-edit-apply').click();
  await app.window.waitForTimeout(150);
  await expect(app.window.locator('.link-edit-hint')).toContainText('地址无效');
  await expect(link).toHaveAttribute('href', 'https://example.org/new');

  // 移除链接：文字保留、链接消失
  await app.window.locator('#link-edit-remove').click();
  await app.window.waitForTimeout(200);
  await expect(app.window.locator('.ProseMirror a')).toHaveCount(0);
  await expect(app.window.locator('.ProseMirror p')).toContainText('milkdown');

  // Esc 关闭浮层
  await loadContent(app, '[示例](https://example.com)\n');
  await app.window.locator('.ProseMirror a').click();
  await expect(app.window.locator('#link-edit-bar')).toBeVisible({ timeout: 5000 });
  await app.window.keyboard.press('Escape');
  await expect(app.window.locator('#link-edit-bar')).toBeHidden();

  // 点击外部关闭浮层
  await app.window.locator('.ProseMirror a').click();
  await expect(app.window.locator('#link-edit-bar')).toBeVisible({ timeout: 5000 });
  await app.window.locator('#titlebar').click();
  await expect(app.window.locator('#link-edit-bar')).toBeHidden();
});

test('真实鼠标点击输入框可聚焦并键入（回归：mousedown preventDefault 致输入落入正文）', async () => {
  await loadContent(app, '点 [milkdown](https://milkdown.dev) 链接\n');
  await app.window.locator('.ProseMirror a').click();
  await expect(app.window.locator('#link-edit-bar')).toBeVisible({ timeout: 5000 });

  const input = app.window.locator('#link-edit-input');
  // Playwright click 走真实鼠标事件（含 mousedown），与此前 .fill() 绕过聚焦不同
  await input.click();
  await expect(input).toBeFocused();
  await app.window.keyboard.press('Control+a');
  await app.window.keyboard.type('https://example.org/typed');
  await expect(input).toHaveValue('https://example.org/typed');
  // 正文不能被键入内容污染
  await expect(app.window.locator('.ProseMirror p')).toContainText('点 milkdown 链接');
  await expect(app.window.locator('.ProseMirror')).not.toContainText('example.org/typed');

  // Enter 应用后链接地址更新
  await app.window.keyboard.press('Enter');
  await app.window.waitForTimeout(200);
  await expect(app.window.locator('.ProseMirror a')).toHaveAttribute(
    'href',
    'https://example.org/typed'
  );
});
