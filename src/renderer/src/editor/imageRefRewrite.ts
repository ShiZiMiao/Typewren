import { Fragment, type Node as ProseNode } from '@milkdown/kit/prose/model';

import { decodeImageRef } from './imageView';

/* ============================================================
 * 图片引用重写（未保存文档首次保存迁移 assets 用）
 * - collectAbsoluteImageRefs：从 Markdown 收集绝对路径图片引用（Markdown 语法
 *   ![alt](path) 与原始 HTML <img src="path">，经 decodeImageRef 解码）；
 * - rewriteImageRefsInMarkdown：把命中映射表的引用改写为新路径（保留其余文本
 *   逐字不变，源码模式内容不做重新序列化）；
 * - rewriteDocImageSrcs：深拷贝 PM 文档并重写命中的 image 节点 attrs.src
 *   （用于保存链路的基线文档成对变换）。
 * 路径匹配口径与 imageView 一致：正斜杠归一；Windows 大小写不敏感（小写比较）。
 * ============================================================ */

const WINDOWS_ABSOLUTE = /^[A-Za-z]:[\\/]/;
const WINDOWS_ESCAPED_ABSOLUTE = /^[A-Za-z]:%5C/i;

/** Markdown 图片引用路径编码（与 decodeImageRef 成对：encodeURI 不转义 ( ) # ?） */
export function encodeMarkdownPath(p: string): string {
  return encodeURI(p).replace(/[()#?]/g, (ch) => {
    return `%${ch.charCodeAt(0).toString(16).toUpperCase()}`;
  });
}

function normalizePath(p: string): string {
  return p.replace(/\\/g, '/');
}

/** 匹配表的键：正斜杠 + 可选大小写折叠 */
export function imageRefKey(p: string, caseInsensitive: boolean): string {
  const normalized = normalizePath(p);
  return caseInsensitive ? normalized.toLowerCase() : normalized;
}

function isAbsoluteImageRef(src: string): boolean {
  const decoded = decodeImageRef(src.trim());
  return WINDOWS_ABSOLUTE.test(decoded) || decoded.startsWith('/');
}

/** 从 Markdown 收集绝对路径图片引用（去重；返回正斜杠原路径） */
export function collectAbsoluteImageRefs(markdown: string): string[] {
  const found = new Set<string>();
  const add = (raw: string): void => {
    const src = raw.trim();
    if (!src || !isAbsoluteImageRef(src)) return;
    found.add(normalizePath(decodeImageRef(src)));
  };

  // Markdown 图片语法：![alt](dest) / ![alt](dest "title") / <dest>
  const mdRe = /!\[[^\]]*\]\(([^)\n]+)\)/g;
  let m: RegExpExecArray | null;
  while ((m = mdRe.exec(markdown)) !== null) {
    let dest = m[1].trim();
    if (dest.startsWith('<') && dest.endsWith('>')) dest = dest.slice(1, -1);
    // 剥去可选 title（空白后跟引号串）
    const titleIdx = dest.search(/\s+["']/);
    if (titleIdx >= 0) dest = dest.slice(0, titleIdx).trim();
    add(dest);
  }

  // 原始 HTML <img src="...">
  const imgRe = /<img\b[^>]*?\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
  while ((m = imgRe.exec(markdown)) !== null) {
    add(m[1] ?? m[2] ?? '');
  }

  return [...found];
}

/** 构造映射查找表：from（任意斜杠/大小写）→ 新 Markdown 引用 */
export function buildImageRefLookup(
  mapping: { from: string; to: string }[],
  caseInsensitive: boolean
): Map<string, string> {
  const map = new Map<string, string>();
  for (const item of mapping) {
    const fromKey = imageRefKey(item.from, caseInsensitive);
    const toName = normalizePath(item.to).split('/').pop() ?? '';
    if (!fromKey || !toName) continue;
    map.set(fromKey, `./assets/${encodeMarkdownPath(toName)}`);
  }
  return map;
}

/**
 * 重写 Markdown 文本中的图片引用（命中映射表的替换为新引用，其余逐字保留）。
 * 处理 Markdown 语法与原始 HTML <img src>；路径先按 decodeImageRef 口径解码再匹配。
 */
export function rewriteImageRefsInMarkdown(
  markdown: string,
  lookup: Map<string, string>,
  caseInsensitive: boolean
): string {
  if (lookup.size === 0) return markdown;
  const resolve = (raw: string): string | null => {
    const src = raw.trim();
    if (!src) return null;
    const isLocal =
      WINDOWS_ABSOLUTE.test(src) ||
      WINDOWS_ESCAPED_ABSOLUTE.test(src) ||
      src.startsWith('/') ||
      !/^[A-Za-z][A-Za-z0-9+.-]*:/.test(src);
    if (!isLocal) return null;
    const decoded = decodeImageRef(src);
    return lookup.get(imageRefKey(decoded, caseInsensitive)) ?? null;
  };

  let out = markdown.replace(/!\[([^\]]*)\]\(([^)\n]+)\)/g, (whole, alt: string, inner: string) => {
    const trimmed = inner.trim();
    let dest = trimmed;
    let suffix = '';
    if (dest.startsWith('<') && dest.includes('>')) {
      const end = dest.indexOf('>');
      suffix = dest.slice(end + 1);
      dest = dest.slice(1, end);
    } else {
      const titleIdx = dest.search(/\s+["']/);
      if (titleIdx >= 0) {
        suffix = dest.slice(titleIdx);
        dest = dest.slice(0, titleIdx);
      }
    }
    const next = resolve(dest);
    if (next === null) return whole;
    return `![${alt}](${next}${suffix})`;
  });

  out = out.replace(
    /(<img\b[^>]*?\bsrc\s*=\s*)(?:"([^"]*)"|'([^']*)')/gi,
    (whole, prefix: string, dq: string | undefined, sq: string | undefined) => {
      const raw = dq ?? sq ?? '';
      const next = resolve(raw);
      if (next === null) return whole;
      return `${prefix}"${next}"`;
    }
  );
  return out;
}

/**
 * 深拷贝 PM 文档并重写命中映射表的 image 节点 attrs.src。
 * 返回新文档；未命中任何节点时返回原文档（保持基线同一性即可）。
 */
export function rewriteDocImageSrcs(
  doc: ProseNode,
  lookup: Map<string, string>,
  caseInsensitive: boolean
): ProseNode {
  if (lookup.size === 0) return doc;
  let changed = false;

  const rewrite = (node: ProseNode): ProseNode => {
    let next = node;
    if (node.type.name === 'image') {
      const src = String(node.attrs.src ?? '');
      const decoded = decodeImageRef(src);
      const replaced = lookup.get(imageRefKey(decoded, caseInsensitive));
      if (replaced) {
        changed = true;
        next = node.type.create({ ...node.attrs, src: replaced }, node.content, node.marks);
        return next;
      }
    }
    if (node.childCount === 0) return next;
    const children: ProseNode[] = [];
    node.forEach((child) => {
      children.push(rewrite(child));
    });
    if (children.some((child, i) => child !== node.child(i))) {
      next = node.copy(Fragment.fromArray(children));
    }
    return next;
  };

  const result = rewrite(doc);
  return changed ? result : doc;
}
