import { test, expect } from '@playwright/test';
import { launchApp, closeApp, loadContent, sendCommand, type AppHandle } from './helpers';

let app: AppHandle;

test.beforeAll(async () => {
  app = await launchApp();
});

test.afterAll(async () => {
  await closeApp(app);
});

// ========== 表格显示（单元格始终可换行；视口承载横向滚动，外层不滚动） ==========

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
        hasTableHeadBg: style.getPropertyValue('--table-head-bg') !== '',
        hasScrollShadow: style.getPropertyValue('--table-scroll-shadow') !== ''
      };
    });

    expect(hasTableStyles.hasBorder).toBeTruthy();
    expect(hasTableStyles.hasTableHeadBg).toBeTruthy();
    expect(hasTableStyles.hasScrollShadow).toBeTruthy();
  });

  test('PM 根节点不承载横向滚动（overflow-x: visible）', async () => {
    // AGENTS.md 决策 #10：勿在 PM 设 overflow-x:auto，否则截断表格溢出。
    const overflowX = await app.window
      .locator('.ProseMirror')
      .evaluate((el: Element) => getComputedStyle(el).overflowX);
    expect(overflowX).toBe('visible');
  });

  test('.table-scroll-viewport 承载横向滚动（外层 wrapper 不滚动）', async () => {
    await loadContent(app, '| 一 | 二 |\n| --- | --- |\n| a | b |');
    const styles = await app.window.evaluate(() => {
      const wrapper = document.querySelector('.table-scroll-wrapper') as HTMLElement;
      const viewport = document.querySelector('.table-scroll-viewport') as HTMLElement;
      return {
        wrapperOverflowX: getComputedStyle(wrapper).overflowX,
        viewportOverflowX: getComputedStyle(viewport).overflowX
      };
    });
    expect(styles.wrapperOverflowX).toBe('visible');
    expect(['auto', 'scroll']).toContain(styles.viewportOverflowX);
  });

  test('表格布局契约（单元格可换行 + 表宽 100% + 视口承载滚动）', async () => {
    await loadContent(
      app,
      `| 列一 | 列二 | 列三 |\n| --- | --- | --- |\n| ${'内容内容'.repeat(60)} | B | C |`
    );
    const contract = await app.window.evaluate(() => {
      const table = document.querySelector('.table-scroll-viewport table') as HTMLElement;
      const td = table.querySelector('tbody td') as HTMLElement;
      const wrapper = document.querySelector('.table-scroll-wrapper') as HTMLElement;
      const viewport = document.querySelector('.table-scroll-viewport') as HTMLElement;
      return {
        tableDisplay: getComputedStyle(table).display,
        tableWidth: table.offsetWidth,
        display: viewport.clientWidth,
        tdWhiteSpace: getComputedStyle(td).whiteSpace,
        tdOverflowWrap: getComputedStyle(td).overflowWrap,
        tdMinWidth: parseFloat(getComputedStyle(td).minWidth),
        wrapperOverflowX: getComputedStyle(wrapper).overflowX,
        viewportOverflowX: getComputedStyle(viewport).overflowX
      };
    });
    expect(contract.tableDisplay).toBe('table');
    expect(Math.abs(contract.tableWidth - contract.display)).toBeLessThanOrEqual(2);
    expect(contract.tdWhiteSpace).toBe('normal');
    expect(contract.tdOverflowWrap).toBe('anywhere');
    expect(contract.tdMinWidth).toBeGreaterThanOrEqual(60);
    expect(contract.wrapperOverflowX).toBe('visible');
    expect(['auto', 'scroll']).toContain(contract.viewportOverflowX);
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

// ========== 表格宽度与横向滚动（始终换行 + 最小列宽兜底，无阈值模式切换） ==========

/** 构造 N 列 ×2 行的均匀表格（每格都是 4 个中文字） */
function uniformTable(cols: number): string {
  const cell = '内容内容';
  const row = `| ${Array.from({ length: cols }, () => cell).join(' | ')} |`;
  const head = `| ${Array.from({ length: cols }, () => '表头').join(' | ')} |`;
  const sep = `| ${Array.from({ length: cols }, () => '---').join(' | ')} |`;
  return `${head}\n${sep}\n${row}`;
}

/** 读取当前表格的换行/溢出/粘性滚动条状态 */
function measureTable(): Promise<{
  display: number;
  tableWidth: number;
  cols: number;
  colMinWidth: number;
  tdWhiteSpace: string;
  overflowWrap: string;
  scrollable: boolean;
  stickyVisible: boolean;
  hasStickyClass: boolean;
  shadowLeft: boolean;
  shadowRight: boolean;
  modeClasses: number;
}> {
  return app.window.evaluate(() => {
    const wrapper = document.querySelector('.table-scroll-wrapper') as HTMLElement;
    const viewport = wrapper.querySelector('.table-scroll-viewport') as HTMLElement;
    const table = viewport.querySelector('table') as HTMLElement;
    const td = table.querySelector('tbody td') as HTMLElement | null;
    const sticky = wrapper.querySelector('.table-sticky-scrollbar') as HTMLElement | null;
    const cols = table.querySelector('tr')?.children.length ?? 0;
    return {
      display: viewport.clientWidth,
      tableWidth: table.offsetWidth,
      cols,
      colMinWidth: td ? parseFloat(getComputedStyle(td).minWidth) : 0,
      tdWhiteSpace: td ? getComputedStyle(td).whiteSpace : '',
      overflowWrap: td ? getComputedStyle(td).overflowWrap : '',
      scrollable: viewport.scrollWidth > viewport.clientWidth + 1,
      stickyVisible: !!sticky && getComputedStyle(sticky).display !== 'none',
      hasStickyClass: wrapper.classList.contains('has-sticky-scrollbar'),
      shadowLeft: wrapper.classList.contains('scroll-shadow-left'),
      shadowRight: wrapper.classList.contains('scroll-shadow-right'),
      modeClasses: document.querySelectorAll('.table-wrap-mode').length
    };
  });
}

test.describe('表格宽度与横向滚动', () => {
  test('长文本单元格在单元格内换行，不触发横向滚动', async () => {
    const longText = '很长的说明文字'.repeat(40);
    await loadContent(
      app,
      `| 名称 | 说明 | 备注 |\n| --- | --- | --- |\n| 项目 | ${longText} | 无 |`
    );
    await app.window.waitForTimeout(300);
    const m = await measureTable();

    expect(m.display).toBeGreaterThan(0);
    expect(m.tdWhiteSpace).toBe('normal');
    expect(m.scrollable).toBe(false);
    expect(m.stickyVisible).toBe(false);
    expect(Math.abs(m.tableWidth - m.display)).toBeLessThanOrEqual(2);
    expect(m.modeClasses).toBe(0);

    // 长文本必须真的折成多行（不是被 nowrap/溢出藏起来）
    const lineBoxes = await app.window.evaluate(() => {
      const td = document.querySelectorAll('.table-scroll-viewport table tbody td')[1];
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
    expect(lineBoxes).toBeGreaterThan(2);
  });

  test('列最小宽总和超过容器才出现横向滚动条（单元格仍可换行）', async () => {
    await loadContent(app, uniformTable(40));
    await app.window.waitForTimeout(300);
    const m = await measureTable();

    expect(m.display).toBeGreaterThan(0);
    expect(m.colMinWidth).toBeGreaterThan(0);
    expect(40 * m.colMinWidth).toBeGreaterThan(m.display);
    expect(m.scrollable).toBe(true);
    expect(m.tableWidth).toBeGreaterThan(m.display);
    expect(m.tdWhiteSpace).toBe('normal');
    expect(m.hasStickyClass).toBe(true);
    expect(m.stickyVisible).toBe(true);
    expect(m.shadowLeft).toBe(false);
    expect(m.shadowRight).toBe(true);
    expect(m.modeClasses).toBe(0);
  });

  test('窄表撑满版心、无滚动条、无粘性滚动条', async () => {
    await loadContent(app, '| 一 | 二 |\n| --- | --- |\n| a | b |');
    await app.window.waitForTimeout(300);
    const m = await measureTable();

    expect(m.scrollable).toBe(false);
    expect(m.stickyVisible).toBe(false);
    expect(m.tdWhiteSpace).toBe('normal');
    expect(Math.abs(m.tableWidth - m.display)).toBeLessThanOrEqual(2);
    expect(m.shadowLeft || m.shadowRight).toBe(false);
  });

  test('序号列不拆行（显式最小列宽兜底）', async () => {
    // 复刻用户实测场景：窄序号列（两位数）+ 很多内容列。
    // anywhere 会压 min-content，但显式 min-width:5em 把列托在可读宽度之上，
    // "10" 不会被挤成 "1"/"0" 两行（min-width 勿改成 0/min-content）。
    const numTable = (cols: number): string => {
      const cells = Array.from({ length: cols - 1 }, () => '内容内容');
      return [
        `| # | ${cells.join(' | ')} |`,
        `| --- | ${Array.from({ length: cols - 1 }, () => '---').join(' | ')} |`,
        `| 10 | ${cells.join(' | ')} |`,
        `| 11 | ${cells.join(' | ')} |`
      ].join('\n');
    };

    await loadContent(app, numTable(30));
    await app.window.waitForTimeout(300);
    const m = await measureTable();
    expect(m.scrollable).toBe(true); // 前置：列数足以溢出
    expect(m.overflowWrap).toBe('anywhere');

    // 核心断言：序号单元格的文本只占 1 个行盒（拆行时 "10" 会得 2 个）。
    // 行盒按文本节点 Range 计数——selectNodeContents(td) 会把 <p> 元素框
    // 也计入 rect，单行也会得 2 个（实测踩过，勿改回）
    const lineBoxes = await app.window.evaluate(() => {
      const td = document.querySelector('.table-scroll-viewport table tbody td');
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
  });

  test('粘性滚动条与视口双向同步并驱动左右阴影', async () => {
    await loadContent(app, uniformTable(40));
    await app.window.waitForTimeout(300);

    const initial = await app.window.evaluate(() => {
      const wrapper = document.querySelector('.table-scroll-wrapper') as HTMLElement;
      const viewport = wrapper.querySelector('.table-scroll-viewport') as HTMLElement;
      const scrollbar = wrapper.querySelector('.table-sticky-scrollbar') as HTMLElement;
      const style = getComputedStyle(scrollbar);
      return {
        viewportLeft: viewport.scrollLeft,
        proxyLeft: scrollbar.scrollLeft,
        proxyDisplay: style.display,
        proxyPosition: style.position,
        proxyBottom: style.bottom,
        proxyScrollWidth: scrollbar.scrollWidth,
        viewportScrollWidth: viewport.scrollWidth,
        shadowLeft: wrapper.classList.contains('scroll-shadow-left'),
        shadowRight: wrapper.classList.contains('scroll-shadow-right')
      };
    });
    expect(initial.proxyDisplay).not.toBe('none');
    expect(initial.proxyPosition).toBe('sticky');
    expect(initial.proxyBottom).toBe('0px');
    // spacer 宽度 = 视口 scrollWidth，代理滚动条才能同步滚动范围
    expect(initial.proxyScrollWidth).toBeGreaterThanOrEqual(initial.viewportScrollWidth - 1);
    expect(initial.shadowLeft).toBe(false);
    expect(initial.shadowRight).toBe(true);

    // 拖代理滚动条 → 视口跟随
    const afterProxy = await app.window.evaluate(async () => {
      const wrapper = document.querySelector('.table-scroll-wrapper') as HTMLElement;
      const viewport = wrapper.querySelector('.table-scroll-viewport') as HTMLElement;
      const scrollbar = wrapper.querySelector('.table-sticky-scrollbar') as HTMLElement;
      scrollbar.scrollLeft = 120;
      scrollbar.dispatchEvent(new Event('scroll'));
      await new Promise((r) => setTimeout(r, 50));
      return {
        viewportLeft: viewport.scrollLeft,
        proxyLeft: scrollbar.scrollLeft,
        shadowLeft: wrapper.classList.contains('scroll-shadow-left'),
        shadowRight: wrapper.classList.contains('scroll-shadow-right')
      };
    });
    expect(afterProxy.viewportLeft).toBeGreaterThan(0);
    expect(afterProxy.proxyLeft).toBeGreaterThan(0);
    expect(afterProxy.shadowLeft).toBe(true);
    expect(afterProxy.shadowRight).toBe(true);

    // 滚到最右 → 代理跟随、右侧阴影消失
    const atEnd = await app.window.evaluate(async () => {
      const wrapper = document.querySelector('.table-scroll-wrapper') as HTMLElement;
      const viewport = wrapper.querySelector('.table-scroll-viewport') as HTMLElement;
      const scrollbar = wrapper.querySelector('.table-sticky-scrollbar') as HTMLElement;
      viewport.scrollLeft = viewport.scrollWidth;
      viewport.dispatchEvent(new Event('scroll'));
      await new Promise((r) => setTimeout(r, 50));
      return {
        proxyLeft: scrollbar.scrollLeft,
        viewportLeft: viewport.scrollLeft,
        shadowLeft: wrapper.classList.contains('scroll-shadow-left'),
        shadowRight: wrapper.classList.contains('scroll-shadow-right')
      };
    });
    expect(atEnd.viewportLeft).toBeGreaterThan(0);
    expect(atEnd.proxyLeft).toBeGreaterThan(0);
    expect(atEnd.shadowLeft).toBe(true);
    expect(atEnd.shadowRight).toBe(false);
  });

  test('长表格滚动时粘性滚动条贴在编辑区底部', async () => {
    const cols = 20;
    const rows = 40;
    const md = [
      '# 标题',
      '',
      `| ${Array.from({ length: cols }, () => '表头').join(' | ')} |`,
      `| ${Array.from({ length: cols }, () => '---').join(' | ')} |`,
      ...Array.from(
        { length: rows },
        () => `| ${Array.from({ length: cols }, () => '内容内容').join(' | ')} |`
      ),
      '',
      '表后段落。'
    ].join('\n');
    await loadContent(app, md);
    await app.window.waitForTimeout(800);

    const geo = await app.window.evaluate(async () => {
      const editor = document.getElementById('editor-container') as HTMLElement;
      const wrapper = document.querySelector('.table-scroll-wrapper') as HTMLElement;
      const sticky = wrapper.querySelector('.table-sticky-scrollbar') as HTMLElement;
      const snap = (): {
        editorBottom: number;
        stickyTop: number;
        stickyBottom: number;
        wrapperBottom: number;
        scrollTop: number;
      } => {
        const e = editor.getBoundingClientRect();
        const s = sticky.getBoundingClientRect();
        const w = wrapper.getBoundingClientRect();
        return {
          editorBottom: Math.round(e.bottom),
          stickyTop: Math.round(s.top),
          stickyBottom: Math.round(s.bottom),
          wrapperBottom: Math.round(w.bottom),
          scrollTop: editor.scrollTop
        };
      };
      editor.scrollTop = 0;
      await new Promise((r) => setTimeout(r, 50));
      const top = snap();
      editor.scrollTop = 600;
      await new Promise((r) => setTimeout(r, 50));
      const mid = snap();
      editor.scrollTop = editor.scrollHeight;
      await new Promise((r) => setTimeout(r, 50));
      const end = snap();
      editor.scrollTop = 0;
      return {
        top,
        mid,
        end,
        scrollHeight: editor.scrollHeight,
        clientHeight: editor.clientHeight
      };
    });

    // 前置：文档确实高于编辑区，需要纵向滚动
    expect(geo.scrollHeight).toBeGreaterThan(geo.clientHeight + 1000);
    // 表格还没滚完时：滚动条贴在编辑区视口底部（而非留在遥远的表尾）
    expect(Math.abs(geo.top.stickyBottom - geo.top.editorBottom)).toBeLessThanOrEqual(2);
    expect(Math.abs(geo.mid.stickyBottom - geo.mid.editorBottom)).toBeLessThanOrEqual(2);
    // 滚到表格底部后：滚动条回到表尾位置，不再悬浮
    expect(Math.abs(geo.end.stickyBottom - geo.end.wrapperBottom)).toBeLessThanOrEqual(2);
  });

  test('容器变窄：表格自然从换行过渡到横向滚动，单元格始终保持可换行', async () => {
    await loadContent(app, uniformTable(6));
    await app.window.waitForTimeout(300);
    const before = await measureTable();
    expect(before.display).toBeGreaterThan(before.cols * before.colMinWidth);
    expect(before.scrollable).toBe(false);
    expect(before.tdWhiteSpace).toBe('normal');

    // 收窄 --editor-max-width → 视口变窄 → 列最小宽总和超过容器。
    // 触发走 window resize 兜底监听（--test 隐藏窗口下 RO 回调可能被节流，
    // 同 rAF 坑家族；RO 在真实可见窗口负责非 resize 场景）。
    await app.window.evaluate(() => {
      document.documentElement.style.setProperty('--editor-max-width', '360px');
      window.dispatchEvent(new Event('resize'));
    });
    await expect.poll(async () => (await measureTable()).scrollable, { timeout: 5000 }).toBe(true);
    // 滚动条同步走尾沿合并（60ms），等它真正显示后再断言
    await expect
      .poll(async () => (await measureTable()).stickyVisible, { timeout: 5000 })
      .toBe(true);
    const narrow = await measureTable();
    expect(narrow.tdWhiteSpace).toBe('normal');
    expect(narrow.modeClasses).toBe(0);
    expect(narrow.hasStickyClass).toBe(true);
    expect(narrow.stickyVisible).toBe(true);

    // 还原，防影响后续用例
    await app.window.evaluate(() => {
      document.documentElement.style.removeProperty('--editor-max-width');
      window.dispatchEvent(new Event('resize'));
    });
    await expect.poll(async () => (await measureTable()).scrollable, { timeout: 5000 }).toBe(false);
    await expect
      .poll(async () => (await measureTable()).stickyVisible, { timeout: 5000 })
      .toBe(false);
    const restored = await measureTable();
    expect(restored.tdWhiteSpace).toBe('normal');
    expect(restored.shadowLeft || restored.shadowRight).toBe(false);
    await app.window.waitForTimeout(200);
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

// ========== Tab / Enter / 对齐（0.8.5 交互修复） ==========

test.describe('表格与列表键盘交互', () => {
  test('列表项 Tab 缩进、Shift+Tab 提升（不再插入字面 \t）', async () => {
    await loadContent(app, '- 甲\n- 乙\n');
    await app.window.locator('.ProseMirror li').nth(1).click();
    await app.window.waitForTimeout(150);
    await app.window.keyboard.press('Tab');
    await app.window.waitForTimeout(200);
    // 乙成为嵌套在甲下的子列表项
    expect(await app.window.locator('.ProseMirror li li').count()).toBe(1);
    expect(await app.window.locator('.ProseMirror').textContent()).not.toContain('\t');
    await app.window.keyboard.press('Shift+Tab');
    await app.window.waitForTimeout(200);
    expect(await app.window.locator('.ProseMirror li li').count()).toBe(0);
    expect(await app.window.locator('.ProseMirror > ul > li').count()).toBe(2);
  });

  test('表格单元格 Tab 前进、末格自动加行、Shift+Tab 回退', async () => {
    await loadContent(app, '| 一 | 二 |\n| --- | --- |\n| a | b |');
    await app.window.locator('.ProseMirror td').first().click();
    await app.window.waitForTimeout(150);
    await app.window.keyboard.press('Tab');
    await app.window.waitForTimeout(200);
    // Tab 未插入字面制表符
    expect(await app.window.locator('.ProseMirror table').textContent()).not.toContain('\t');
    // 移到第 2 格（选区在 b 所在单元格内）
    const inSecondCell = await app.window.evaluate(() => {
      const sel = window.getSelection();
      const el = sel?.anchorNode?.parentElement;
      const cell = el?.closest('td, th');
      return cell ? cell.textContent : null;
    });
    expect(inSecondCell).toBe('b');

    // 从末格（b）再按 Tab → 追加新行
    const rowsBefore = await app.window.locator('.table-scroll-wrapper table tr').count();
    await app.window.keyboard.press('Tab');
    await app.window.waitForTimeout(250);
    expect(await app.window.locator('.table-scroll-wrapper table tr').count()).toBe(rowsBefore + 1);

    // Shift+Tab 回退（不抛错、仍留在表格内）
    await app.window.keyboard.press('Shift+Tab');
    await app.window.waitForTimeout(200);
    const stillInCell = await app.window.evaluate(() => {
      const el = window.getSelection()?.anchorNode?.parentElement ?? null;
      return !!el?.closest('td, th');
    });
    expect(stillInCell).toBe(true);
  });

  test('单元格内 Enter 插入 <br> 换行不离开表格，Ctrl+Enter 退出表格', async () => {
    await loadContent(app, '| 一 | 二 |\n| --- | --- |\n| a | b |');
    await app.window.locator('.ProseMirror td').first().click();
    await app.window.waitForTimeout(150);
    await app.window.keyboard.type('甲');
    await app.window.keyboard.press('Enter');
    await app.window.keyboard.type('乙');
    await app.window.waitForTimeout(250);

    const cellHtml = await app.window.evaluate(
      () => document.querySelector('.ProseMirror td')?.innerHTML ?? ''
    );
    expect(cellHtml).toContain('甲');
    expect(cellHtml).toContain('乙');
    expect(cellHtml).toContain('<br');
    // 光标仍在表格内
    const caretInCell = await app.window.evaluate(() => {
      const el = window.getSelection()?.anchorNode?.parentElement ?? null;
      return !!el?.closest('td, th');
    });
    expect(caretInCell).toBe(true);

    // 保存往返：源码模式应出现 <br>，重开后仍是单元格内换行
    await sendCommand(app, 'view:source');
    await app.window.waitForTimeout(200);
    const source = (await app.window.locator('#source-textarea').textContent()) ?? '';
    expect(source).toContain('<br>');
    await sendCommand(app, 'view:source');
    await app.window.waitForTimeout(250);
    expect(await app.window.locator('.ProseMirror td br').count()).toBeGreaterThanOrEqual(1);

    // Ctrl+Enter 退出表格：光标落到表格下方的新段落
    await app.window.locator('.ProseMirror td').first().click();
    await app.window.waitForTimeout(150);
    await app.window.keyboard.press('Control+Enter');
    await app.window.waitForTimeout(250);
    const afterExit = await app.window.evaluate(() => {
      const sel = window.getSelection();
      const node = sel?.anchorNode ?? null;
      const el = node instanceof Element ? node : (node?.parentElement ?? null);
      const p = el?.closest('p') ?? null;
      return {
        inCell: !!el?.closest('td, th'),
        inParagraph: !!p,
        afterTable: !!(
          p &&
          document.querySelector('.table-scroll-wrapper')?.compareDocumentPosition(p) ===
            Node.DOCUMENT_POSITION_FOLLOWING
        )
      };
    });
    expect(afterExit.inCell).toBe(false);
    expect(afterExit.inParagraph).toBe(true);
    expect(afterExit.afterTable).toBe(true);
  });

  test('工具条对齐按钮：整列（含表头）设置对齐并序列化为 :-:', async () => {
    await loadContent(app, '| 一 | 二 |\n| --- | --- |\n| a | b |');
    await app.window.locator('.ProseMirror td').first().click();
    await app.window.waitForTimeout(250);

    const toolbar = app.window.locator('#typewren-table-tools');
    await expect(toolbar).toHaveClass(/visible/, { timeout: 5000 });
    await clickToolButton('居中对齐');

    const firstColStyles = await app.window.evaluate(() =>
      [...document.querySelectorAll('.ProseMirror table tr')].map(
        (tr) => (tr.querySelector('th, td') as HTMLElement | null)?.getAttribute('style') ?? ''
      )
    );
    expect(firstColStyles.every((s) => s.includes('center'))).toBe(true);

    await sendCommand(app, 'view:source');
    await app.window.waitForTimeout(200);
    const source = (await app.window.locator('#source-textarea').textContent()) ?? '';
    expect(source).toContain(':-:');
    await sendCommand(app, 'view:source');
  });
});
