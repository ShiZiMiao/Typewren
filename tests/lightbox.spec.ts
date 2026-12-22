import { test, expect } from '@playwright/test';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { closeApp, launchApp, loadContent, type AppHandle } from './helpers';
import { PNG_BASE64 } from './fixtures/png';

/* ============================================================
 * 图片灯箱预览（imageView.imageLightboxPlugin + ui/imageLightbox.ts）
 * 双击图片打开全屏遮罩，Esc / 点击遮罩关闭；单击选图（供复制）不变。
 * ============================================================ */

let app: AppHandle;

test.beforeAll(async () => {
  app = await launchApp();
});

test.afterAll(async () => {
  await closeApp(app);
});

test('双击图片打开灯箱，Esc 或点击关闭；单击仍是选中图片', async () => {
  const dir = join(tmpdir(), `typewren-lightbox-${process.pid}-${Date.now()}`);
  const { mkdirSync, writeFileSync, rmSync } = await import('node:fs');
  mkdirSync(join(dir, 'assets'), { recursive: true });
  writeFileSync(join(dir, 'assets', 'pic.png'), Buffer.from(PNG_BASE64, 'base64'));
  const doc = join(dir, 'doc.md');
  writeFileSync(doc, '![图片](./assets/pic.png)\n', 'utf-8');

  try {
    await loadContent(app, '![图片](./assets/pic.png)\n', doc);
    const img = app.window.locator('.ProseMirror img[src^="typewren-img://local/"]');
    await expect(img).toHaveCount(1, { timeout: 8000 });

    // 单击选中图片（供复制）行为不变；不打开灯箱
    await img.click();
    await expect(img).toHaveClass(/ProseMirror-selectednode/);
    await expect(app.window.locator('#image-lightbox')).toHaveCount(0);

    // 双击 → 打开灯箱，图片 src 与编辑器一致
    await img.dblclick();
    await expect(app.window.locator('#image-lightbox')).toBeVisible({ timeout: 5000 });
    const lbSrc = await app.window.locator('#image-lightbox img').getAttribute('src');
    expect(lbSrc).toBe(await img.getAttribute('src'));

    // Esc 关闭
    await app.window.keyboard.press('Escape');
    await expect(app.window.locator('#image-lightbox')).toHaveCount(0);

    // 再次双击后点击遮罩关闭
    await img.dblclick();
    await expect(app.window.locator('#image-lightbox')).toBeVisible({ timeout: 5000 });
    await app.window.locator('#image-lightbox').click({ position: { x: 4, y: 4 } });
    await expect(app.window.locator('#image-lightbox')).toHaveCount(0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
