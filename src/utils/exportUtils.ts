// Week — 导出公共工具
//
// 图片（JPG/PNG）与 HTML 导出共享的逻辑：
// DOM 画布定位与包围盒计算、品牌标识常量、图片 data URL 化、
// 二进制 base64 编码、浏览器下载封装、族谱 PDF 统一命名。

import { useFamilyStore } from '../store/familyStore';

// ==================== 品牌标识常量 ====================

/** 品牌角标文字 */
export const BRAND_TEXT = '谱脉';
/** 软件官网 */
export const BRAND_WEBSITE = 'https://github.com/hcllmsx/yiranji';
/** 文件元数据中的软件标识 */
export const BRAND_AUTHOR = '谱脉 (Yiranji)';
/** 品牌 logo 资源地址（public 目录） */
export const BRAND_LOGO_URL = '/week-logo.png';

// ==================== 画布定位 ====================

/** 画布四周留白（逻辑 px） */
export const EXPORT_PAD_PX = 80;
/** WebView 渲染画布安全上限（px） */
export const MAX_CANVAS_PX = 8192;
/** 页面背景色（与画布主题一致的暖纸色） */
export const EXPORT_BACKGROUND = '#faf9f5';

/**
 * 获取家谱树画布的 viewport 元素（包含全部节点与连线的容器）
 */
export function getTreeViewport(): HTMLElement | null {
  return document.querySelector<HTMLElement>('.react-flow__viewport');
}

/**
 * 轮询等待家谱树画布挂载完成（从其他页面切换到 /tree 后使用）
 * @param timeoutMs 超时时间，默认 10 秒
 */
export async function waitTreeCanvasReady(timeoutMs = 10000): Promise<HTMLElement> {
  const startAt = Date.now();
  while (Date.now() - startAt < timeoutMs) {
    const viewport = getTreeViewport();
    if (viewport && viewport.querySelector('.react-flow__node')) {
      return viewport;
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error('等待家谱树画布加载超时，请重试');
}

/** 画布内容包围盒（React Flow 流坐标系） */
export interface TreeBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * 基于 DOM 实测计算全部人员节点的包围盒。
 *
 * React Flow 的节点包装元素位于 viewport 内，其 computed transform 即为
 * 流坐标系中的位置（viewport 自身的平移缩放不影响子节点 transform）。
 * 该方式与 React 组件状态完全解耦，天然包含用户手动拖拽后的自定义布局。
 */
export function getTreeDomBounds(viewport: HTMLElement): TreeBounds {
  const allNodeEls = Array.from(viewport.querySelectorAll<HTMLElement>('.react-flow__node'));
  if (allNodeEls.length === 0) {
    throw new Error('画布上没有人员节点，无法导出');
  }

  // 若未强制包含占位成员，则忽略被标记为 hidden 的占位节点，防止导出包围盒顶部/边缘留白
  const isForceInclude = viewport.classList.contains('export-include-placeholders');
  const nodeEls = isForceInclude
    ? allNodeEls
    : allNodeEls.filter((el) => {
        const inner = el.querySelector('.tree-person-node');
        return !inner || !inner.classList.contains('placeholder-hidden');
      });
  const targetEls = nodeEls.length > 0 ? nodeEls : allNodeEls;

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  targetEls.forEach((el) => {
    const m = new DOMMatrix(getComputedStyle(el).transform === 'none' ? '' : getComputedStyle(el).transform);
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const x = m.e; // translate X（流坐标）
    const y = m.f; // translate Y（流坐标）

    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x + w);
    maxY = Math.max(maxY, y + h);
  });

  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

// ==================== 图片 / 编码工具 ====================

/**
 * 将任意同源 URL 资源预取为 data URL（用于头像、logo 内联）
 */
export async function fetchAsDataUrl(url: string): Promise<string | null> {
  try {
    const resp = await fetch(url);
    if (!resp.ok) return null;
    const blob = await resp.blob();
    return await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as string);
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
  } catch {
    return null;
  }
}

/**
 * 将容器内所有非 data: 的图片（同源/跨源头像等）临时预取并替换为
 * data URL，确保 html-to-image 内嵌渲染时不会因跨域导致头像空白。
 * 返回恢复函数，导出结束后还原原始 src。
 */
export async function inlineImagesAsDataUrl(root: HTMLElement): Promise<() => void> {
  const imgs = Array.from(root.querySelectorAll('img'));
  const restored: Array<{ img: HTMLImageElement; src: string }> = [];

  await Promise.all(
    imgs.map(async (img) => {
      const src = img.getAttribute('src') || '';
      if (!src || src.startsWith('data:')) return;
      const dataUrl = await fetchAsDataUrl(src);
      if (dataUrl) {
        restored.push({ img, src });
        img.setAttribute('src', dataUrl);
      }
    })
  );

  return () => {
    restored.forEach(({ img, src }) => img.setAttribute('src', src));
  };
}

/**
 * ArrayBuffer 分块转 base64（避免大文件栈溢出）
 */
export function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunk = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + chunk)) as unknown as number[]);
  }
  return btoa(binary);
}

/**
 * 文本（UTF-8）转 base64
 */
export function textToBase64(text: string): string {
  return arrayBufferToBase64(new TextEncoder().encode(text).buffer as ArrayBuffer);
}

// ==================== 保存 ====================

export type SaveResult = 'saved' | 'cancelled';

/** 按扩展名推断导出文件的 MIME 类型（浏览器下载时用） */
function mimeFromFileName(fileName: string): string {
  const ext = fileName.slice(fileName.lastIndexOf('.') + 1).toLowerCase();
  switch (ext) {
    case 'png':
      return 'image/png';
    case 'jpg':
    case 'jpeg':
      return 'image/jpeg';
    case 'html':
    case 'htm':
      return 'text/html;charset=utf-8';
    case 'json':
      return 'application/json;charset=utf-8';
    case 'ged':
      return 'text/plain;charset=utf-8';
    case 'pdf':
      return 'application/pdf';
    default:
      return 'application/octet-stream';
  }
}

/** base64 字符串 → Blob（去掉可能存在的 data URL 前缀） */
export function base64ToBlob(base64Data: string, mime: string): Blob {
  const clean = base64Data.includes(',')
    ? base64Data.slice(base64Data.indexOf(',') + 1)
    : base64Data;
  const binary = atob(clean);
  const chunk = 0x8000;
  const parts: Uint8Array[] = [];
  for (let i = 0; i < binary.length; i += chunk) {
    const slice = binary.slice(i, i + chunk);
    const bytes = new Uint8Array(slice.length);
    for (let j = 0; j < slice.length; j++) bytes[j] = slice.charCodeAt(j);
    parts.push(bytes);
  }
  return new Blob(parts as unknown as BlobPart[], { type: mime });
}

/** 触发浏览器下载 */
export function downloadBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 2000);
}

/**
 * 导出文件：直接下载到浏览器「下载」目录。
 */
export async function saveExportFile(
  defaultName: string,
  _filterName: string,
  _extensions: string[],
  base64Data: string
): Promise<SaveResult> {
  downloadBlob(base64ToBlob(base64Data, mimeFromFileName(defaultName)), defaultName);
  return 'saved';
}

// ==================== 族谱 PDF 统一命名 ====================

/** 清理文件名片段中的非法字符与首尾空白 */
export function sanitizeExportPart(value?: string | null): string {
  return (value || '').replace(/[\\/:*?"<>|]/g, '').trim();
}

/**
 * 统一族谱 PDF 导出标题（浏览器「另存为 PDF」会自动补 .pdf 后缀）：
 *   原族谱排版：<家谱名>-谱脉-<版式>     例：示例族谱-谱脉-欧式.pdf
 *   古籍排版：  <家谱名>-谱脉-古籍<版式> 例：示例族谱-谱脉-古籍欧式.pdf
 */
export function buildBookExportTitle(
  name: string | undefined | null,
  styleLabel: string,
  ancient = false
): string {
  const n = sanitizeExportPart(name) || '家谱';
  const label = sanitizeExportPart(styleLabel) || '族谱';
  return `${n}-${BRAND_TEXT}-${ancient ? '古籍' : ''}${label}`;
}

/** 当前家谱用于导出文件名的名称：书名（谱名）优先，未填写时取家谱名称 */
export function getCurrentBookExportName(): string {
  const project = useFamilyStore.getState().project;
  return (
    sanitizeExportPart(project?.book?.pu) ||
    sanitizeExportPart(project?.meta?.familyName) ||
    '家谱'
  );
}
