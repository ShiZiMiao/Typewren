import { test, expect } from '@playwright/test';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { closeApp, launchApp, loadContent, type AppHandle } from './helpers';
import { PNG_BASE64 } from './fixtures/png';

/* ============================================================
 * 右键菜单 / 复制图片 / 混合复制（issue #2，0.8.4）
 * 菜单本身在 --test 下不真实弹出（防弹到屏幕左上角），故本 spec 覆盖
 * 复制链路（Ctrl+C / 编辑菜单 role copy）、混合选区富文本复制、
 * data URI 粘贴落盘、文本复制回归、全选不误写位图、内容区缩放后的坐标换算；
 * 菜单项构成由 unit.spec 的 buildContextMenuSpec 覆盖。
 * ============================================================ */

const WORK_DIR = join(tmpdir(), 'typewren-ctxmenu-test');
const ASSETS_DIR = join(WORK_DIR, 'assets');
const DOC_PATH = join(WORK_DIR, 'doc.md');
const DOC_MD = '# 图片复制\n\n![复制测试](./assets/pic.png)\n\n段落文字内容\n';
const IMAGE_SELECTOR = '.ProseMirror img[src^="typewren-img://"]';
/** fixtures/png.ts 的 1×1 PNG（顺带验证整数像素命中不偏移） */
const IMAGE_SIZE = { width: 1, height: 1 };

/** 混合复制粘贴的目标文档（每次运行独立目录，验证图片转存到目标 assets） */
const TARGET_DIR = mkdtempSync(join(tmpdir(), 'typewren-ctxmenu-target-'));
const TARGET_ASSETS = join(TARGET_DIR, 'assets');
const TARGET_DOC = join(TARGET_DIR, 'target.md');

interface ClipboardSnapshot {
  types: string[];
  text: string;
  html: string;
  image: { width: number; height: number } | null;
}

let app: AppHandle;

async function clearClipboard(): Promise<void> {
  await app.app.evaluate(({ clipboard }) => clipboard.clear());
}

/** 读系统剪贴板（类型 / 文本 / HTML / PNG 尺寸） */
async function readClipboard(): Promise<ClipboardSnapshot> {
  return app.app.evaluate(async ({ clipboard, nativeImage }) => {
    const items = await clipboard.read();
    const types = [...new Set(items.flatMap((item) => item.types))].filter(
      (type) => !type.startsWith('electron application/')
    );
    let text = '';
    try {
      text = await clipboard.readText();
    } catch {
      text = '';
    }
    let html = '';
    let image: { width: number; height: number } | null = null;
    for (const item of items) {
      if (item.types.includes('text/html')) {
        const payload = await item.getType('text/html');
        if (payload instanceof Blob) html = await payload.text();
      }
      if (!item.types.includes('image/png')) continue;
      const payload = await item.getType('image/png');
      if (!(payload instanceof Blob)) continue;
      const decoded = nativeImage.createFromBuffer(Buffer.from(await payload.arrayBuffer()));
      if (!decoded.isEmpty()) image = decoded.getSize();
    }
    return { types, text, html, image };
  });
}

/** 等剪贴板出现指定位图（写盘/IPC/Chromium 解码都是异步链路） */
async function expectClipboardImage(): Promise<void> {
  await expect.poll(async () => (await readClipboard()).image).toEqual(IMAGE_SIZE);
}

test.beforeAll(async () => {
  if (!existsSync(ASSETS_DIR)) mkdirSync(ASSETS_DIR, { recursive: true });
  writeFileSync(join(ASSETS_DIR, 'pic.png'), Buffer.from(PNG_BASE64, 'base64'));
  writeFileSync(DOC_PATH, DOC_MD);
  mkdirSync(TARGET_ASSETS, { recursive: true });
  app = await launchApp();
});

test.afterAll(async () => {
  await clearClipboard();
  await closeApp(app);
});

test.beforeEach(async () => {
  await loadContent(app, DOC_MD, DOC_PATH);
  await app.window.waitForSelector(IMAGE_SELECTOR, { timeout: 10000 });
  // 图片必须真实解码后才可复制（imageCopy 对未加载图片会退回默认复制）
  await app.window.waitForFunction(
    (selector) => {
      const img = document.querySelector(selector) as HTMLImageElement | null;
      return img !== null && img.complete && img.naturalWidth > 0;
    },
    IMAGE_SELECTOR,
    { timeout: 10000 }
  );
  await clearClipboard();
});

test.describe('选中图片复制位图', () => {
  test('Ctrl+C：剪贴板出现 image/png（不再只有相对路径 HTML）', async () => {
    await app.window.locator(IMAGE_SELECTOR).click();
    await expect(app.window.locator(IMAGE_SELECTOR)).toHaveClass(/ProseMirror-selectednode/);
    await app.window.keyboard.press('Control+c');
    await expectClipboardImage();
    expect((await readClipboard()).types).toContain('image/png');
  });

  test('编辑菜单「复制」（webContents.copy）走同一链路', async () => {
    await app.window.locator(IMAGE_SELECTOR).click();
    await expect(app.window.locator(IMAGE_SELECTOR)).toHaveClass(/ProseMirror-selectednode/);
    await app.app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0].webContents.copy();
    });
    await expectClipboardImage();
  });

  test('内容区缩放 120% 后复制图片坐标仍正确', async () => {
    await app.window.keyboard.press('Control+Shift+D');
    await app.window.keyboard.press('Control+=');
    await app.window.keyboard.press('Control+=');
    await expect
      .poll(() =>
        app.window.evaluate(() =>
          getComputedStyle(document.documentElement).getPropertyValue('--content-zoom').trim()
        )
      )
      .toBe('1.2');

    await app.window.locator(IMAGE_SELECTOR).click();
    await expect(app.window.locator(IMAGE_SELECTOR)).toHaveClass(/ProseMirror-selectednode/);
    await app.window.keyboard.press('Control+c');
    await expectClipboardImage();

    await app.window.keyboard.press('Control+Shift+D');
  });
});

test.describe('普通复制不受影响', () => {
  test('文本选区 Ctrl+C 仍是 text/plain，无位图', async () => {
    await app.window.locator('.ProseMirror p').last().click();
    await app.window.keyboard.press('End');
    await app.window.keyboard.press('Shift+Home');
    await app.window.keyboard.press('Control+c');
    await expect.poll(async () => (await readClipboard()).text).toContain('段落文字内容');
    const snapshot = await readClipboard();
    expect(snapshot.types).toContain('text/plain');
    expect(snapshot.image).toBeNull();
  });

  test('全选（文字+图片混选）不写位图，仍复制文本', async () => {
    await app.window.locator('.ProseMirror p').last().click();
    await app.window.keyboard.press('Control+a');
    await app.window.keyboard.press('Control+c');
    await expect.poll(async () => (await readClipboard()).text).toContain('段落文字内容');
    expect((await readClipboard()).image).toBeNull();
  });
});

test.describe('混合复制（文字 + 图片）', () => {
  /** 全选并复制，等异步富文本写剪贴板完成 */
  async function copyAllRich(): Promise<ClipboardSnapshot> {
    await app.window.locator('.ProseMirror p').last().click();
    await app.window.keyboard.press('Control+a');
    await app.window.keyboard.press('Control+c');
    await expect.poll(async () => (await readClipboard()).html).toContain('data:image/png;base64,');
    return readClipboard();
  }

  test('全选复制：HTML 内嵌图片 data URI，纯文本保留，不写位图', async () => {
    const snapshot = await copyAllRich();
    expect(snapshot.types).toContain('text/html');
    expect(snapshot.types).toContain('text/plain');
    expect(snapshot.text).toContain('段落文字内容');
    // 混合内容不写 image/png（单图选区才走位图；见上面的用例）
    expect(snapshot.image).toBeNull();
  });

  test('文字 + 多张图片：每张图片都内嵌为 data URI', async () => {
    const multi = '# 多图\n\n![一](./assets/pic.png)\n\n中间文字\n\n![二](./assets/pic.png)\n';
    await loadContent(app, multi, DOC_PATH);
    const snapshot = await copyAllRich();
    const embedded = snapshot.html.match(/src="data:image\/png;base64,/g) ?? [];
    expect(embedded).toHaveLength(2);
    expect(snapshot.text).toContain('中间文字');
  });

  test('粘贴到另一目录文档：data URI 图片落盘到目标 assets，不写进 Markdown', async () => {
    await copyAllRich();

    // 打开另一个目录的空文档并粘贴
    await loadContent(app, '# 目标文档\n\n', TARGET_DOC);
    await app.window.locator('.ProseMirror').click();
    await app.window.keyboard.press('Control+v');
    await expect(app.window.locator(IMAGE_SELECTOR)).toHaveCount(1, { timeout: 10000 });

    // 图片被转存到目标文档同目录 assets（而不是把 base64 写进文档）
    const src = await app.window.locator(IMAGE_SELECTOR).first().getAttribute('src');
    const slashes = (p: string): string => p.split('\\').join('/');
    const decoded = slashes(decodeURIComponent(src!.slice('typewren-img://local/'.length)));
    expect(decoded.startsWith(`${slashes(TARGET_DIR)}/assets/`)).toBe(true);
    expect(readdirSync(TARGET_ASSETS)).toHaveLength(1);

    const editorHtml = await app.window.locator('.ProseMirror').innerHTML();
    expect(editorHtml).not.toContain('data:image');
  });
});
