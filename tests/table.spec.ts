import { test, expect } from '@playwright/test';
import { launchApp, closeApp, loadContent, sendCommand, type AppHandle } from './helpers';
import { TABLE_WRAP_THRESHOLD } from '../src/renderer/src/editor/tableAdapt';

let app: AppHandle;

test.beforeAll(async () => {
  app = await launchApp();
});

test.afterAll(async () => {
  await closeApp(app);
});

// ========== 表格显示（纯 CSS 方案：根节点不设横向滚动，包裹层承载滚动条） ==========

test.describe('表格显示', () => {
  test('编辑器存在', async () => {
    const editor = app.window.locator('.ProseMirror');
    await expect(editor).toBeVisible();
  });

  test('表格样式变量存在', async () => {
    const hasTableStyles = await app.window.evaluate(() => {
      const style = getComputedStyle(document.documentElement);
      return {
        hasBorder: style.getPropertyValue('--border-strong') !== '',
        hasTableHeadBg: style.getPropertyValue('--table-head-bg') !== ''
      };
    });

    expect(hasTableStyles.hasBorder).toBeTruthy();
    expect(hasTableStyles.hasTableHeadBg).toBeTruthy();
  });

  test('PM 根节点不承载横向滚动（overflow-x: visible）', async () => {
    // AGENTS.md 决策 #10：勿在 PM 设 overflow-x:auto，否则截断表格溢出。
    const overflowX = await app.window
      .locator('.ProseMirror')
      .evaluate((el: Element) => getComputedStyle(el).overflowX);
    expect(overflowX).toBe('visible');
  });

  test('.table-scroll-wrapper 承载横向滚动', async () => {
    await loadContent(app, '| 一 | 二 |\n| --- | --- |\n| a | b |');
    const overflowX = await app.window
      .locator('.table-scroll-wrapper')
      .evaluate((el: Element) => getComputedStyle(el).overflowX);
    expect(['auto', 'scroll']).toContain(overflowX);
  });

  test('宽表格布局契约（不换行 + 包裹层自动滚动 + 表撑内容宽）', async () => {
    await loadContent(
      app,
      `| 列一 | 列二 | 列三 |\n| --- | --- | --- |\n| ${'内容内容'.repeat(60)} | B | C |`
    );
    const contract = await app.window.evaluate(() => {
      const table = document.querySelector('.table-scroll-wrapper table') as HTMLElement | null;
      const td = table?.querySelector('tbody td') as HTMLElement | null;
      const wrapper = document.querySelector('.table-scroll-wrapper') as HTMLElement;
      return {
        tableExists: !!table,
        tableDisplay: table ? getComputedStyle(table).display : '',
        tableWidth: table ? getComputedStyle(table).width : '',
        tableMinWidth: table ? getComputedStyle(table).minWidth : '',
        wrapperOverflowX: getComputedStyle(wrapper).overflowX,
        tdWhiteSpace: td ? getComputedStyle(td).whiteSpace : ''
      };
    });
    expect(contract.tableExists).toBe(true);
    expect(contract.tableDisplay).toBe('table');
    // 计算样式会把 width 求值为实际像素，只校验可解析的 min-width 与不换行/滚动契约
    expect(contract.tableMinWidth).toContain('%');
    expect(['auto', 'scroll']).toContain(contract.wrapperOverflowX);
    expect(contract.tdWhiteSpace).toBe('nowrap');
  });

  test('编辑器宽度自适应', async () => {
    const editor = app.window.locator('.ProseMirror');
    const editorBox = await editor.boundingBox();

    expect(editorBox).toBeTruthy();
    if (editorBox) {
      expect(editorBox.width).toBeGreaterThan(0);
      expect(editorBox.height).toBeGreaterThan(0);
    }
  });

  test('编辑器可纵向滚动', async () => {
    await loadContent(app, '');
    await app.window.locator('.ProseMirror').click();
    for (let i = 0; i < 50; i++) {
      await app.window.keyboard.type(`Line ${i + 1}: this is a long test line`);
      await app.window.keyboard.press('Enter');
    }
    await app.window.waitForTimeout(500);

    const hasVerticalScroll = await app.window
      .locator('#editor-container')
      .evaluate((el: HTMLElement) => el.scrollHeight > el.clientHeight);

    expect(hasVerticalScroll).toBeTruthy();
  });
});

// ========== 表格宽度自适应（阈值 TABLE_WRAP_THRESHOLD：轻微超宽换行、超阈值才滚动） ==========
/** 换行档构造目标倍数：(1, 阈值) 区间中点，两头留余量防字体度量漂移 */
const WRAP_MID = (1 + TABLE_WRAP_THRESHOLD) / 2;

/** 构造 N 列 ×2 行的均匀表格（每格都是 4 个中文字，列宽一致便于按列数控宽） */
function uniformTable(cols: number): string {
  const cell = '内容内容';
  const row = `| ${Array.from({ length: cols }, () => cell).join(' | ')} |`;
  const head = `| ${Array.from({ length: cols }, () => '表头').join(' | ')} |`;
  const sep = `| ${Array.from({ length: cols }, () => '---').join(' | ')} |`;
  return `${head}\n${sep}\n${row}`;
}

/** 读取表格三态判定所需的实测值（摘类测规范态自然宽，随后恢复） */
function measureTable(): Promise<{
  natural: number;
  display: number;
  colWidth: number;
  cols: number;
  wrapClass: boolean;
  tdWhiteSpace: string;
  scrollable: boolean;
  tableWidth: number;
}> {
  return app.window.evaluate(() => {
    const wrapper = document.querySelector('.table-scroll-wrapper') as HTMLElement;
    const table = wrapper.querySelector('table') as HTMLElement;
    const hadWrap = wrapper.classList.contains('table-wrap-mode');
    // 规范态强制测量：摘掉换行类还原 nowrap + max-content 后再读自然宽
    wrapper.classList.remove('table-wrap-mode');
    const natural = table.offsetWidth;
    const display = wrapper.clientWidth;
    const cols = table.querySelector('tr')?.children.length ?? 0;
    const colWidth = cols > 0 ? natural / cols : 0;
    if (hadWrap) wrapper.classList.add('table-wrap-mode');
    const td = table.querySelector('tbody td') as HTMLElement | null;
    return {
      natural,
      display,
      colWidth,
      cols,
      wrapClass: wrapper.classList.contains('table-wrap-mode'),
      tdWhiteSpace: td ? getComputedStyle(td).whiteSpace : '',
      scrollable: wrapper.scrollWidth > wrapper.clientWidth + 1,
      tableWidth: table.offsetWidth
    };
  });
}

test.describe('表格宽度自适应', () => {
  test('超阈值宽表：保持不换行 + 包裹层横向滚动（现状档）', async () => {
    // 40 列均匀表在常规编辑区宽度下必超阈值倍，具体以下方实测前置为准
    await loadContent(app, uniformTable(40));
    await app.window.waitForTimeout(300);
    const m = await measureTable();

    // 前置：确实落在超阈值档（防字体度量漂移导致测错档）
    expect(m.natural).toBeGreaterThanOrEqual(m.display * TABLE_WRAP_THRESHOLD);
    expect(m.wrapClass).toBe(false);
    expect(m.tdWhiteSpace).toBe('nowrap');
    expect(m.scrollable).toBe(true);
  });

  test('轻微超宽（低于阈值）：换行铺满、无横向滚动条', async () => {
    // 两步构造：先用探针表实测列宽与显示宽，再算出目标列数
    // 使自然宽落在换行档区间中部
    await loadContent(app, uniformTable(20));
    await app.window.waitForTimeout(300);
    const probe = await measureTable();
    expect(probe.natural).toBeGreaterThan(probe.display); // 探针表必超宽
    const cols = Math.max(2, Math.round((probe.display * WRAP_MID) / probe.colWidth));

    await loadContent(app, uniformTable(cols));
    await app.window.waitForTimeout(300);
    const m = await measureTable();

    // 前置：确实落在 (显示宽, 阈值× 显示宽) 档
    expect(m.natural).toBeGreaterThan(m.display);
    expect(m.natural).toBeLessThan(m.display * TABLE_WRAP_THRESHOLD);
    expect(m.wrapClass).toBe(true);
    expect(m.tdWhiteSpace).toBe('normal');
    // 换行后必须无横向滚动条，且表宽贴合显示宽
    expect(m.scrollable).toBe(false);
    expect(Math.abs(m.tableWidth - m.display)).toBeLessThanOrEqual(2);
  });

  test('未超宽：保持现状不换行、无滚动', async () => {
    await loadContent(app, '| 一 | 二 |\n| --- | --- |\n| a | b |');
    await app.window.waitForTimeout(300);
    const m = await measureTable();

    expect(m.natural).toBeLessThanOrEqual(m.display);
    expect(m.wrapClass).toBe(false);
    expect(m.tdWhiteSpace).toBe('nowrap');
    expect(m.scrollable).toBe(false);
  });

  test('换行档序号列不拆行（两位数保底单行）', async () => {
    // 复刻用户实测场景：窄序号列（两位数）+ 多列内容把表撑进换行档。
    // 曾用 overflow-wrap:anywhere → 序号列 min-content 只剩 1 字符宽，
    // 被内容列挤扁后 "10" 拆成 "1"/"0" 两行（观感差）；break-word +
    // min-width:min-content 保底整 token 单行。
    const numTable = (cols: number): string => {
      const cells = Array.from({ length: cols - 1 }, () => '内容内容');
      return [
        `| # | ${cells.join(' | ')} |`,
        `| --- | ${Array.from({ length: cols - 1 }, () => '---').join(' | ')} |`,
        `| 10 | ${cells.join(' | ')} |`,
        `| 11 | ${cells.join(' | ')} |`
      ].join('\n');
    };

    await loadContent(app, uniformTable(20));
    await app.window.waitForTimeout(300);
    const probe = await measureTable();
    // 首列序号比内容列窄，+1 补偿，防构造宽跌破显示宽
    const cols = Math.max(2, Math.round((probe.display * WRAP_MID) / probe.colWidth) + 1);

    await loadContent(app, numTable(cols));
    await app.window.waitForTimeout(300);
    const m = await measureTable();

    // 前置：确实落在换行档
    expect(m.natural).toBeGreaterThan(m.display);
    expect(m.natural).toBeLessThan(m.display * TABLE_WRAP_THRESHOLD);
    expect(m.wrapClass).toBe(true);

    // 核心断言：序号单元格的文本只占 1 个行盒（拆行时 "10" 会得 2 个）。
    // 行盒按文本节点 Range 计数——selectNodeContents(td) 会把 <p> 元素框
    // 也计入 rect，单行也会得 2 个（实测踩过，勿改回）
    const lineBoxes = await app.window.evaluate(() => {
      const td = document.querySelector('.table-scroll-wrapper table tbody td');
      if (!td) return -1;
      const walker = document.createTreeWalker(td, NodeFilter.SHOW_TEXT);
      let rects = 0;
      while (walker.nextNode()) {
        const range = document.createRange();
        range.selectNodeContents(walker.currentNode);
        rects += range.getClientRects().length;
      }
      return rects;
    });
    expect(lineBoxes).toBe(1);

    // 契约锁定：换行态是 break-word（anywhere 会压 min-content 致拆行）
    const overflowWrap = await app.window
      .locator('.table-scroll-wrapper table tbody td')
      .first()
      .evaluate((el: Element) => getComputedStyle(el).overflowWrap);
    expect(overflowWrap).toBe('break-word');
  });

  test('容器变窄触发重测：换行档翻转为滚动档', async () => {
    // 构造换行档表格（同上用例的两步法）
    await loadContent(app, uniformTable(20));
    await app.window.waitForTimeout(300);
    const probe = await measureTable();
    const cols = Math.max(2, Math.round((probe.display * WRAP_MID) / probe.colWidth));
    await loadContent(app, uniformTable(cols));
    await app.window.waitForTimeout(300);
    const before = await measureTable();
    expect(before.wrapClass).toBe(true); // 前置：起始为换行档

    // 收窄 --editor-max-width → ProseMirror 变窄 → 重测翻转档位。
    // 触发走 window resize 兜底监听（与 ResizeObserver 同一 scheduleTableAdaptation
    // 收口）：--test 隐藏窗口下 RO 回调在渲染循环交付、可能被节流（同 rAF 坑），
    // e2e 不赌 RO 时序；RO 在真实可见窗口负责侧栏收起等非 resize 场景。
    await app.window.evaluate(() => {
      document.documentElement.style.setProperty('--editor-max-width', '360px');
      window.dispatchEvent(new Event('resize'));
    });
    await expect
      .poll(async () => (await measureTable()).wrapClass, { timeout: 5000 })
      .toBe(false);
    const after = await measureTable();
    expect(after.tdWhiteSpace).toBe('nowrap');
    expect(after.scrollable).toBe(true);

    // 还原，防影响后续用例
    await app.window.evaluate(() => {
      document.documentElement.style.removeProperty('--editor-max-width');
    });
    await app.window.waitForTimeout(400);
  });
});

// ========== 表格交互（表头插入 + 工具条） ==========

/** 合成点击某单元格（与真实点击同一入口：PM 的 handleClick → 选中进入表格） */
async function clickCell(row: number, col: number): Promise<void> {
  await app.window.evaluate(
    ({ r, c }: { r: number; c: number }) => {
      const cell = document
        .querySelectorAll('.table-scroll-wrapper table tbody tr')
        [r]?.querySelectorAll('td, th')[c] as HTMLElement | undefined;
      if (!cell) return;
      const rect = cell.getBoundingClientRect();
      const x = rect.left + Math.min(6, rect.width / 2);
      const y = rect.top + Math.min(6, rect.height / 2);
      for (const type of ['pointerdown', 'pointerup', 'click'] as const) {
        cell.dispatchEvent(new PointerEvent(type, { bubbles: true, clientX: x, clientY: y }));
      }
    },
    { r: row, c: col }
  );
  await app.window.waitForTimeout(300);
}

/** 点击表格工具条的按钮（title 定位） */
async function clickToolButton(title: string): Promise<void> {
  await app.window.evaluate((t: string) => {
    const btn = [
      ...document.querySelectorAll<HTMLButtonElement>('#typewren-table-tools button')
    ].find((b) => b.title === t);
    if (btn) btn.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
  }, title);
  await app.window.waitForTimeout(300);
}

/** 读取表头单元格数量 */
function headerCellCount(): Promise<number> {
  return app.window.locator('.table-scroll-wrapper table tr').first().locator('th, td').count();
}

test.describe('表格交互', () => {
  test('插入默认 3 列表格', async () => {
    await loadContent(app, '');
    await app.window.locator('.ProseMirror').click();
    await sendCommand(app, 'insert:table');
    await expect(app.window.locator('.table-scroll-wrapper table')).toHaveCount(1, {
      timeout: 5000
    });

    const headerCells = await headerCellCount();
    const bodyRows = await app.window.locator('.table-scroll-wrapper table tbody tr').count();
    expect(headerCells).toBe(3);
    expect(bodyRows).toBeGreaterThanOrEqual(2);
  });

  test('光标在表格内时工具条可见，可增列', async () => {
    await loadContent(app, '| 一 | 二 |\n| --- | --- |\n| a | b |');
    await clickCell(0, 0);

    const toolbar = app.window.locator('#typewren-table-tools');
    await expect(toolbar).toHaveClass(/visible/, { timeout: 5000 });

    await clickToolButton('在右侧插入列');
    expect(await headerCellCount()).toBe(3);
  });

  test('工具条增行', async () => {
    await loadContent(app, '| 一 | 二 |\n| --- | --- |\n| a | b |');
    await clickCell(0, 0);

    const toolbar = app.window.locator('#typewren-table-tools');
    await expect(toolbar).toHaveClass(/visible/, { timeout: 5000 });
    const rowsBefore = await app.window.locator('.table-scroll-wrapper table tbody tr').count();

    await clickToolButton('在下方插入行');
    const rowsAfter = await app.window.locator('.table-scroll-wrapper table tbody tr').count();
    expect(rowsAfter).toBe(rowsBefore + 1);
  });

  test('工具条删除当前列', async () => {
    await loadContent(app, '| 一 | 二 |\n| --- | --- |\n| a | b |');
    await clickCell(0, 0);

    const toolbar = app.window.locator('#typewren-table-tools');
    await expect(toolbar).toHaveClass(/visible/, { timeout: 5000 });
    await clickToolButton('删除当前列');

    expect(await headerCellCount()).toBe(1);
  });

  test('工具条删除整个表格', async () => {
    await loadContent(app, '| 一 | 二 |\n| --- | --- |\n| a | b |');
    await clickCell(0, 0);

    const toolbar = app.window.locator('#typewren-table-tools');
    await expect(toolbar).toHaveClass(/visible/, { timeout: 5000 });
    await clickToolButton('删除整个表格');

    await expect(app.window.locator('.table-scroll-wrapper table')).toHaveCount(0);
  });
});
