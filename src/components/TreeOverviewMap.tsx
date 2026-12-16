// 家谱树总览缩略图（放大镜样式）
//
// 相比 React Flow 自带的 MiniMap：
// - viewBox 仅由全部人员节点的包围盒决定，缩放/平移画布时缩略图整体保持稳定，
//   只有视口指示框随之移动或缩放；
// - 外框描边清晰并带悬浮光晕，固定在画布右下角，尺寸随窗口宽度自适应；
// - 点击缩略图任意位置，主画布平滑定位到对应位置。

import { useRef } from 'react';
import type { MouseEvent, PointerEvent } from 'react';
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
  // 拖拽状态：按住缩略图拖动可连续移动主画布；轻点仍保持平滑定位
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    moved: boolean;
    startCenterX: number;
    startCenterY: number;
    boxWidth: number;
    boxHeight: number;
  } | null>(null);
  const suppressClickRef = useRef(false);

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

  const moveViewportToPoint = (
    svg: SVGSVGElement,
    clientX: number,
    clientY: number
  ) => {
    const box = svg.getBoundingClientRect();
    if (!box.width || !box.height) return;
    const fx = Math.min(1, Math.max(0, (clientX - box.left) / box.width));
    const fy = Math.min(1, Math.max(0, (clientY - box.top) / box.height));
    setCenter(vbX + fx * vbW, vbY + fy * vbH, {
      zoom: getZoom(),
      duration: 300,
    });
  };

  const handlePointerDown = (event: PointerEvent<SVGSVGElement>) => {
    if (dragRef.current) return;
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    const box = event.currentTarget.getBoundingClientRect();
    if (!box.width || !box.height) return;
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      moved: false,
      // 记录拖动起点的视口中心，按手指位移相对平移，避免按下的瞬间画面跳变
      startCenterX: viewX + viewW / 2,
      startCenterY: viewY + viewH / 2,
      boxWidth: box.width,
      boxHeight: box.height,
    };
    suppressClickRef.current = false;
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // 忽略不支持指针捕获的环境
    }
  };

  const handlePointerMove = (event: PointerEvent<SVGSVGElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    if (!drag.moved) {
      if (dx * dx + dy * dy < 9) return;
      drag.moved = true;
      suppressClickRef.current = true;
    }
    const centerX = Math.min(
      vbX + vbW,
      Math.max(vbX, drag.startCenterX + (dx / drag.boxWidth) * vbW)
    );
    const centerY = Math.min(
      vbY + vbH,
      Math.max(vbY, drag.startCenterY + (dy / drag.boxHeight) * vbH)
    );
    setCenter(centerX, centerY, { zoom: getZoom(), duration: 0 });
  };

  const handlePointerEnd = (event: PointerEvent<SVGSVGElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    if (drag.moved) {
      // 拖拽结束后浏览器仍可能补发 click（部分移动端会延迟派发）；
      // 保留抑制标记直到该 click 被消费，或下一次 pointerdown 重新归零，
      // 避免松手后误触发轻点定位造成画面“漂移”。
      suppressClickRef.current = true;
    }
    try {
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
    } catch {
      // 忽略不支持指针捕获的环境
    }
  };

  const handleClick = (event: MouseEvent<SVGSVGElement>) => {
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      return;
    }
    moveViewportToPoint(event.currentTarget, event.clientX, event.clientY);
  };

  return (
    <Panel position="bottom-right" className="tree-minimap">
      <svg
        className="tree-minimap-svg"
        viewBox={`${vbX} ${vbY} ${vbW} ${vbH}`}
        preserveAspectRatio="xMidYMid meet"
        role="img"
        aria-label="家谱全图缩略图，点击可快速定位，按住拖动可移动视图"
        onClick={handleClick}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerEnd}
        onPointerCancel={handlePointerEnd}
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
