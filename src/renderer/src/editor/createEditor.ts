import {
  defaultValueCtx,
  Editor,
  editorViewCtx,
  editorViewOptionsCtx,
  rootCtx
} from '@milkdown/kit/core';
import { commonmark } from '@milkdown/kit/preset/commonmark';
import { gfm, tableSchema } from '@milkdown/kit/preset/gfm';
import { NodeSelection, Plugin } from '@milkdown/kit/prose/state';
import type { Node as ProseNode } from '@milkdown/kit/prose/model';
import type { EditorView, NodeView } from '@milkdown/kit/prose/view';
import { history } from '@milkdown/kit/plugin/history';
import { trailing } from '@milkdown/kit/plugin/trailing';
import { cursor } from '@milkdown/kit/plugin/cursor';
import { $prose, $view } from '@milkdown/kit/utils';

import { highlight, configureCodeHighlight } from './highlight';
import { applyStrikethroughFixes } from './strikethroughFix';
import { tabKeyPlugin } from './tabKey';
import {
  cellBreakSchema,
  remarkTableBreaksPlugin,
  tableBreakKeymap,
  tableBreakStringifyPlugin
} from './tableBreaks';
import { codeBlockLanguageView } from './codeBlockView';
import { frontmatterSchema, frontmatterView, remarkFrontmatterPlugin } from './frontmatter';
import { rawHtmlView } from './rawHtml';
import { detailsSchema, detailsStringifyPlugin, detailsView, remarkDetailsPlugin } from './details';
import {
  interactiveQuizRemarkPlugin,
  interactiveQuizSchema,
  interactiveQuizStringifyPlugin,
  interactiveQuizView
} from './interactiveQuiz';
import {
  blockMathEmptyInputRule,
  blockMathFullInputRule,
  inlineMathInputRule,
  mathBlockSchema,
  mathBlockView,
  mathInlineSchema,
  mathInlineView,
  remarkMathPlugin
} from './math';
import {
  mermaidBlockSchema,
  mermaidBlockView,
  mermaidInputConvert,
  remarkMermaidPlugin
} from './mermaid';
import { remarkTocPlugin, tocRefreshPlugin, tocSchema, tocView } from './toc';
import { imageSrcView, imageLightboxPlugin } from './imageView';
import { copySelectedImage } from './imageCopy';
import { copyRichSelection, markCopyEvent, selectionContainsImage } from './richCopy';
import { createTableScrollBox } from './tableScroll';
import { tableTools } from './tableTools';
import { taskListToggle } from './taskToggle';
import { linkOpenPlugin } from './linkOpen';
import { linkEditBarPlugin } from './linkEditBar';
import { handleMarkdownPaste, markdownPastePlugin } from './markdownPaste';
import { footnoteNavPlugin } from './footnoteNav';
import { writingPlugin, WritingModes, type WritingModesLike } from '../ui/writingModes';

/** 写作模式实例的晚绑定槽（createEditor 之后由主装配设置） */
let writingModesSlot: WritingModes | null = null;

export function bindWritingModes(modes: WritingModes): void {
  writingModesSlot = modes;
}

/** 装配期间的空实现（插件 update 先于 bind 触发时不会崩） */
class NullModes implements WritingModesLike {
  get isFocus(): boolean {
    return false;
  }
  get isTypewriter(): boolean {
    return false;
  }
  scrollToCenter(): void {}
  attach(): void {}
}

/* ============================================================
 * Typewren 编辑器装配
 * 单栏所见即所得由 Milkdown(ProseMirror) 原生提供：
 * 输入规则即时转换语法 → 渲染态展示；仅选中节点临时可编辑。
 * ============================================================ */

export interface ViewChangeKind {
  kind: 'doc' | 'selection';
}

export interface CreateEditorOptions {
  /** 编辑器挂载点 */
  root: HTMLElement;
  /** 初始 Markdown 内容 */
  initialMarkdown: string;
  /** 视图变化 —— 脏状态检测 / 状态栏与大纲联动（doc 分支 = 文档内容变化） */
  onViewChanged: (change: ViewChangeKind) => void;
  /**
   * 粘贴拦截（可选）：返回 true 表示已处理（如图片落盘），
   * 不再交给 ProseMirror 默认行为。
   */
  onPaste?: (event: ClipboardEvent) => boolean;
}

export interface EditorInstance {
  editor: Editor;
  view(): EditorView;
  focus(): void;
}

export async function createEditor(options: CreateEditorOptions): Promise<EditorInstance> {
  /** 文档 / 选区变化通知插件 */
  const viewEvents = $prose(() => {
    return new Plugin({
      view(_view: EditorView) {
        const notify = (current: EditorView['state'], previous: EditorView['state']): void => {
          // doc 实例同一性短路：无步事务复用同一 doc 对象（O(1)，勿换回 doc.eq）
          if (previous.doc !== current.doc) {
            options.onViewChanged({ kind: 'doc' });
          } else if (!previous.selection.eq(current.selection)) {
            options.onViewChanged({ kind: 'selection' });
          }
        };
        return {
          update(view: EditorView, prevState: EditorView['state']): void {
            notify(view.state, prevState);
          }
        };
      }
    });
  });

  /** 空文档占位提示 */
  const emptyDocPlaceholder = $prose(() => {
    return new Plugin({
      view(view: EditorView) {
        const apply = (v: EditorView): void => {
          const doc = v.state.doc;
          const isEmpty =
            doc.childCount === 0 ||
            (doc.childCount === 1 &&
              doc.firstChild?.type.name === 'paragraph' &&
              doc.firstChild.textContent.length === 0);
          v.dom.classList.toggle('is-doc-empty', isEmpty);
        };

        apply(view);
        return {
          update(v: EditorView): void {
            apply(v);
          }
        };
      }
    });
  });

  /**
   * 表格横向滚动包裹层（nodeView 方案）：
   * 必须经 $view 宏注册 —— 若直接写进 editorViewOptionsCtx.nodeViews，
   * 会在 view 构造时被展开的 options 整体覆盖，导致其它 $view 注册的
   * nodeViews（如数学公式）全部失效（行内/块级公式在编辑器中不可见）。
   * 换行与溢出由 CSS 决定（单元格始终可换行 + 最小列宽兜底），
   * tableScroll.ts 只负责溢出时的粘性滚动条与滚动阴影；update 里只挂
   * 异步尾沿同步，不在输入热路径读布局（同步改 DOM 曾引发 PM 视图
   * 无限循环，git 61f19d6）。
   */
  const tableScrollView = $view(tableSchema.node, () => {
    return (_node: ProseNode, _view: EditorView, _getPos: () => number | undefined): NodeView => {
      const box = createTableScrollBox();
      return {
        dom: box.dom,
        contentDOM: box.contentDOM,
        update: (n: ProseNode) => {
          if (n.type.name !== 'table') return false;
          box.schedule();
          return true;
        },
        destroy: () => box.destroy(),
        // 阴影类/粘性滚动条/尺寸同步都发生在 contentDOM 之外，
        // 交还 PM 按"contentDOM 之外一律忽略"处理，否则 DOMObserver 会把
        // 视图自身维护的类变化当外部修改触发整视图重建（同 codeBlockView）
        ignoreMutation: (mutation: MutationRecord | { type: 'selection'; target: Node }) =>
          !box.contentDOM.contains(mutation.target) && mutation.type !== 'selection'
      };
    };
  });

  const editor = await Editor.make()
    .config((ctx) => {
      ctx.set(rootCtx, options.root);
      ctx.set(defaultValueCtx, options.initialMarkdown);

      ctx.update(editorViewOptionsCtx, (prev) => ({
        ...prev,
        attributes: {
          ...prev.attributes,
          // 拼写检查属性由 ui/spellcheck.ts 全权管理（菜单开关），
          // 不能写死在这里：attributes 会在每次视图更新时重写，覆盖开关状态
          class: 'typewren-prosemirror'
        },
        handlePaste: (view, event) => {
          // 图片/富文本未命中时：纯文本 Markdown 自动转换（见 markdownPaste.ts）。
          // 必须在 direct props 层拦截：prosemirror-tables 的 handlePaste 注册在
          // 插件层（gfm），表格单元格内粘贴多行会先把文本拆成多列。
          if (options.onPaste && options.onPaste(event)) return true;
          return handleMarkdownPaste(ctx, view, event);
        },
        handleDOMEvents: {
          ...prev.handleDOMEvents,
          // 复制图片：
          // - 选区恰好一张图 → 写真实位图（聊天软件可直接粘贴，issue #2）
          // - 选区含图片的混合内容（文字+图/多图）→ HTML 内嵌图片 data URI，
          //   外部富文本目标可完整粘贴（见 richCopy.ts）
          copy: (view, event) => {
            const epoch = markCopyEvent();
            if (copySelectedImage(view)) {
              event.preventDefault();
              return true;
            }
            if (!selectionContainsImage(view)) return false;
            event.preventDefault();
            void copyRichSelection(view, epoch);
            return true;
          }
        },
        handleKeyDown: (view, event) => {
          const sel = view.state.selection;
          if (sel instanceof NodeSelection && sel.node.type.name === 'interactive_quiz') {
            const key = event.key;
            // 打印字符 / IME（Process/Unidentified）在 quiz 节点被选中时拦截：
            // 输入会触发 PM "输入替换节点"（中文经 composition 连 handleTextInput
            // 都绕开直接删卡）；Backspace/Delete/箭头/Enter 放行（可离开/删除）
            if (key === 'Process' || key === 'Unidentified') return true;
            if (key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
              return true;
            }
          }
          return false;
        },
        // 答题卡片被 NodeSelection 选中时（如 Ctrl+End 落在卡片、卡片后无文本
        // 块时 PM 会选中该 atom），打印字符输入会触发 PM "输入替换节点"把整卡
        // 删掉——吃掉输入（方向键/Enter 仍可离开该选择，见 quiz.ts）
        handleTextInput: (view, _from, _to, text) => {
          if (text.length === 0) return false;
          const sel = view.state.selection;
          if (sel instanceof NodeSelection && sel.node.type.name === 'interactive_quiz') {
            return true;
          }
          return false;
        }
      }));

      configureCodeHighlight(ctx);

      // Fix strikethrough: single ~ parsed as strikethrough + ~~ escaped as \~\~
      applyStrikethroughFixes(ctx);
    })
    // 表格单元格 <br> → cellBreak：必须在 commonmark 的 remarkPreserveEmptyLine
    // 之前注册（commonmark 会把单元格内的 <br> html 节点全部删掉）
    .use(remarkTableBreaksPlugin)
    .use(commonmark)
    .use(cellBreakSchema)
    .use(tableBreakStringifyPlugin)
    .use(tableBreakKeymap)
    // Raw HTML 块：普通标签净化后真渲染、script/style 按浏览器行为隐藏
    // （见 rawHtml.ts）；<details> 折叠块由 details.ts 容器节点承接
    .use(rawHtmlView)
    // YAML Front Matter：文档开头 --- 元信息块解析为 Typora 式卡片（见 frontmatter.ts）
    .use(remarkFrontmatterPlugin)
    .use(frontmatterSchema)
    .use(frontmatterView)
    // <details>/<summary> 折叠块：mdast 合并 + 容器节点（summary 收起/展开，
    // 内部 markdown 真正可编辑，见 details.ts）
    .use(remarkDetailsPlugin)
    .use(detailsStringifyPlugin)
    .use(detailsSchema)
    .use(detailsView)
    // <InteractiveQuiz …/> 答题卡片：安全解析 script 里的 quizData 渲染
    // （VitePress 组件形态，序列化还原原始标签，见 quiz.ts）
    .use(interactiveQuizRemarkPlugin)
    .use(interactiveQuizStringifyPlugin)
    .use(interactiveQuizSchema)
    .use(interactiveQuizView)
    // 代码块语言角标：可点击修改语言 / 空语言自动识别（pre>code 结构不变，
    // prosemirror-highlight 的 inline decorations 不受影响）
    .use(codeBlockLanguageView)
    // 图片节点视图：本地引用解析为 typewren-img://（见 imageView.ts）
    .use(imageSrcView)
    .use(imageLightboxPlugin)
    .use(gfm)
    .use(highlight)
    .use(history)
    .use(trailing)
    .use(cursor)
    .use(remarkMathPlugin)
    .use(mathBlockSchema)
    .use(mathInlineSchema)
    .use(mathBlockView)
    .use(mathInlineView)
    .use(blockMathFullInputRule)
    .use(blockMathEmptyInputRule)
    .use(inlineMathInputRule)
    .use(remarkMermaidPlugin)
    .use(mermaidBlockSchema)
    .use(mermaidBlockView)
    .use(mermaidInputConvert)
    .use(remarkTocPlugin)
    .use(tocSchema)
    .use(tocView)
    .use(tocRefreshPlugin)
    .use(tableTools)
    .use(taskListToggle)
    .use(tableScrollView)
    .use(viewEvents)
    .use(emptyDocPlaceholder)
    // Ctrl/Cmd+点击超链接跳转（主进程裁决，见 linkOpen.ts）
    .use(linkOpenPlugin)
    // 已有链接编辑条（光标在链接内浮现：改地址 / 移除链接）
    .use(linkEditBarPlugin)
    // Shift 按键跟踪（Markdown 粘贴的"纯文本粘贴"判定用，见 markdownPaste.ts）
    .use(markdownPastePlugin)
    // 脚注引用点击跳转对应定义并短暂高亮
    .use(footnoteNavPlugin)
    .use(writingPlugin(() => writingModesSlot ?? new NullModes()))
    // Tab 按上下文分派（代码块 \t / 列表缩进 / 表格下一格 / 正文制表符）
    .use(tabKeyPlugin)
    .create();

  function view(): EditorView {
    return editor.action((ctx) => ctx.get(editorViewCtx));
  }

  return {
    editor,
    view,
    focus: () => view().focus()
  };
}
