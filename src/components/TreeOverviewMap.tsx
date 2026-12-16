// 家谱树总览缩略图（放大镜样式）
//
// 相比 React Flow 自带的 MiniMap：
// - viewBox 仅由全部人员节点的包围盒决定，缩放/平移画布时缩略图整体保持稳定，
//   只有视口指示框随之移动或缩放；
// - 外框描边清晰并带悬浮光晕，固定在画布右下角，尺寸随窗口宽度自适应；
// - 点击缩略图任意位置，主画布平滑定位到对应位置。

import type { MouseEvent } from 'react';
import { Panel, useReactFlow, useStore } from '@xyflow/react';

/** 缩略图宽高比（需与 .tree-minimap 的 aspect-ratio 保持一致） */
const MAP_ASPECT = 4 / 3;
/** 设计基准宽度（px）：世界坐标线宽按该宽度换算成屏幕像素 */
const DESIGN_WIDTH = 200;

interface OverviewRect {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export default function TreeOverviewMap() {
  // 订阅完整状态：nodeLookup 会被 React Flow 原地修改（拖拽、测量），
  // 依赖整个 state 的更新通知才能拿到最新节点坐标
  const flow = useStore((s) => s);
  const { setCenter, getZoom } = useReactFlow();

  const rects: OverviewRect[] = [];
  flow.nodeLookup.forEach((node) => {
    if (node.hidden) return;
    const width = node.measured?.width ?? 0;
    const height = node.measured?.height ?? 0;
    if (!width || !height) return;
    const pos = node.internals.positionAbsolute;
    rects.push({ id: node.id, x: pos.x, y: pos.y, width, height });
  });

  if (rects.length === 0) return null;

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const r of rects) {
    minX = Math.min(minX, r.x);
    minY = Math.min(minY, r.y);
    maxX = Math.max(maxX, r.x + r.width);
    maxY = Math.max(maxY, r.y + r.height);
  }

  const contentW = Math.max(maxX - minX, 1);
  const contentH = Math.max(maxY - minY, 1);
  const pad = Math.max(contentW, contentH) * 0.07 + 24;
  let vbW = contentW + pad * 2;
  let vbH = contentH + pad * 2;
  if (vbW / vbH > MAP_ASPECT) {
    vbH = vbW / MAP_ASPECT;
  } else {
    vbW = vbH * MAP_ASPECT;
  }
  const vbX = (minX + maxX) / 2 - vbW / 2;
  const vbY = (minY + maxY) / 2 - vbH / 2;

  // 世界坐标 → 屏幕像素换算（让线宽、圆角在不同规模的家谱下观感一致）
  const unit = vbW / DESIGN_WIDTH;

  const zoom = flow.transform[2] || 1;
  const viewX = -flow.transform[0] / zoom;
  const viewY = -flow.transform[1] / zoom;
  const viewW = flow.width / zoom;
  const viewH = flow.height / zoom;
  const hasViewport = viewW > 0 && viewH > 0;

  const handleClick = (event: MouseEvent<SVGSVGElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    if (!box.width || !box.height) return;
    const fx = (event.clientX - box.left) / box.width;
    const fy = (event.clientY - box.top) / box.height;
    setCenter(vbX + fx * vbW, vbY + fy * vbH, { zoom: getZoom(), duration: 300 });
  };

  return (
    <Panel position="bottom-right" className="tree-minimap">
      <svg
        className="tree-minimap-svg"
        viewBox={`${vbX} ${vbY} ${vbW} ${vbH}`}
        preserveAspectRatio="xMidYMid meet"
        role="img"
        aria-label="家谱全图缩略图，点击可快速定位"
        onClick={handleClick}
      >
        <rect className="tree-minimap-bg" x={vbX} y={vbY} width={vbW} height={vbH} />
        {rects.map((r) => (
          <rect
            key={r.id}
            className="tree-minimap-node"
            x={r.x}
            y={r.y}
            width={r.width}
            height={r.height}
            rx={Math.min(r.width, r.height) * 0.14}
            ry={Math.min(r.width, r.height) * 0.14}
            strokeWidth={unit}
          />
        ))}
        {hasViewport && (
          <>
            <path
              className="tree-minimap-mask"
              d={`M${vbX},${vbY}h${vbW}v${vbH}h${-vbW}z M${viewX},${viewY}h${viewW}v${viewH}h${-viewW}z`}
              fillRule="evenodd"
              pointerEvents="none"
            />
            <rect
              className="tree-minimap-viewport"
              x={viewX}
              y={viewY}
              width={viewW}
              height={viewH}
              rx={2 * unit}
              strokeWidth={1.6 * unit}
              pointerEvents="none"
            />
          </>
        )}
      </svg>
    </Panel>
  );
}
