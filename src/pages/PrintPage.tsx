import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { useFamilyStore } from '../store/familyStore';
import {
  buildPrintData,
  loadPrintSettings,
  savePrintSettings,
  printGenLabel,
  type PrintBookSettings,
} from '../utils/printAdapter';
import {
  buildPrintDocumentHtml,
  buildPrintSheets,
  PAPER_SPECS,
  PRINT_MODE_INFO,
  PRINT_STYLE_INFO,
  sheetSize,
} from '../utils/printBook';
import './PrintPage.css';

/** 古籍排版页（宣纸古籍书册版式复刻 · 浏览器直接打印 / 另存 PDF） */
export default function PrintPage() {
  const project = useFamilyStore((s) => s.project);
  const [settings, setSettings] = useState<PrintBookSettings>(() =>
    loadPrintSettings(project?.meta)
  );
  const [previewScale, setPreviewScale] = useState<number>(0.5);
  const [fittedScale, setFittedScale] = useState<number>(0.5);
  const [fitWidth, setFitWidth] = useState(true);
  const [bookPanelOpen, setBookPanelOpen] = useState(false);
  const [printing, setPrinting] = useState(false);
  const stageRef = useRef<HTMLDivElement | null>(null);

  // 项目切换时重新载入本机书页设置
  useEffect(() => {
    if (project?.meta) setSettings(loadPrintSettings(project.meta));
  }, [project?.meta?.familyName, project?.meta?.surname]);

  useEffect(() => {
    savePrintSettings(settings);
  }, [settings]);

  const patch = (partial: Partial<PrintBookSettings>) =>
    setSettings((prev) => ({ ...prev, ...partial }));
  const patchBook = (partial: Partial<PrintBookSettings['book']>) =>
    setSettings((prev) => ({ ...prev, book: { ...prev.book, ...partial } }));

  // 全量数据用于推导可选代数上限
  const fullData = useMemo(() => {
    if (!project) return null;
    return buildPrintData(project, {
      startGen: 1,
      rangeCount: 'all',
      includeDaughters: true,
      includePlaceholders: settings.includePlaceholders,
    });
  }, [project, settings.includePlaceholders]);
  const maxGen = Math.max(1, fullData?.maxGen || 1);

  const data = useMemo(() => {
    if (!project) return null;
    return buildPrintData(project, {
      startGen: Math.min(settings.startGen, maxGen),
      rangeCount: settings.rangeCount,
      includeDaughters: settings.includeDaughters,
      includePlaceholders: settings.includePlaceholders,
    });
  }, [project, settings.startGen, settings.rangeCount, settings.includeDaughters, settings.includePlaceholders, maxGen]);

  const sheets = useMemo(() =>
    data ? buildPrintSheets(data, settings) : []
  , [data, settings]);

  const documentHtml = useMemo(() =>
    buildPrintDocumentHtml(sheets, settings)
  , [sheets, settings]);

  const size = sheetSize(settings);
  // 图式（吊线长卷）纸张随内容自适应：预览按每张纸实际尺寸计算
  const sheetDims = sheets.map((s) => s.size || size);
  const maxSheetW = Math.max(size.w, ...sheetDims.map((d) => d.w));
  const totalSheetH = sheetDims.reduce((acc, d) => acc + d.h, 0);
  const sheetPxW = (maxSheetW / 25.4) * 96;

  // 适应预览区宽度
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const recalc = () => {
      const avail = el.clientWidth - 48;
      setFittedScale(Math.min(1, Math.max(0.2, avail / sheetPxW)));
    };
    recalc();
    const observer = new ResizeObserver(recalc);
    observer.observe(el);
    return () => observer.disconnect();
  }, [sheetPxW]);

  const effectiveScale = fitWidth ? fittedScale : previewScale;

  useEffect(() => {
    const onAfterPrint = () => setPrinting(false);
    window.addEventListener('afterprint', onAfterPrint);
    return () => window.removeEventListener('afterprint', onAfterPrint);
  }, []);

  const handlePrint = () => {
    // 同步渲染打印专用 portal 后再唤起浏览器打印，避免首帧为空
    flushSync(() => setPrinting(true));
    try {
      window.print();
    } finally {
      setPrinting(false);
    }
  };

  /** 预览中点击带下划线的朱砂索引 / 目录人名，平滑跳转到对应书页 */
  const handlePreviewClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const el = e.target as Element | null;
    const anchor = el?.closest?.('a[data-zp-target]');
    if (!anchor) return;
    e.preventDefault();
    const targetId = anchor.getAttribute('data-zp-target');
    const stage = stageRef.current;
    if (!targetId || !stage) return;
    const sheet = stage.querySelector<HTMLElement>(`#${targetId}`);
    if (!sheet) return;
    // 预览区随页面整体滚动，scrollIntoView 会同时滚动外层容器与窗口
    sheet.scrollIntoView({ behavior: 'smooth', block: 'start' });
    sheet.classList.remove('zp-sheet-flash');
    void sheet.offsetWidth;
    sheet.classList.add('zp-sheet-flash');
  };

  if (!project || !data) {
    return <div className="print-page-empty">请先打开家谱档案</div>;
  }

  const printDocument = (
    <div
      className="zp-document"
      dangerouslySetInnerHTML={{ __html: documentHtml }}
    />
  );

  return (
    <div className="print-page">
      {/* 工具栏：屏幕显示，打印时隐藏 */}
      <div className="print-toolbar">
        <div className="print-toolbar-head">
          <div>
            <h2 className="print-toolbar-title">古籍排版</h2>
            <p className="print-toolbar-sub">
              宣纸古籍书册版式 · {PRINT_STYLE_INFO[settings.style].label} · {PAPER_SPECS[settings.paper].label} · {PRINT_MODE_INFO[settings.printMode].label} · 共 {sheets.length} 张
            </p>
          </div>
          <div className="print-toolbar-actions">
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setBookPanelOpen((v) => !v)}>
              {bookPanelOpen ? '收起书籍信息' : '书籍信息 / 序'}
            </button>
            <button type="button" className="btn btn-primary btn-sm" onClick={handlePrint}>
              🖨️ 打印 / 另存为 PDF
            </button>
          </div>
        </div>

        <div className="print-toolbar-grid">
          <div className="print-control-group">
            <span className="print-control-label">版式</span>
            <div className="print-pill-row">
              {(Object.keys(PRINT_STYLE_INFO) as PrintBookSettings['style'][]).map((key) => (
                <button
                  key={key}
                  type="button"
                  className={`print-pill ${settings.style === key ? 'active' : ''}`}
                  onClick={() => patch({ style: key })}
                  title={PRINT_STYLE_INFO[key].desc}
                >
                  {PRINT_STYLE_INFO[key].label}
                </button>
              ))}
            </div>
          </div>

          <div className="print-control-group">
            <span className="print-control-label">纸型</span>
            <div className="print-pill-row">
              {(Object.keys(PAPER_SPECS) as PrintBookSettings['paper'][]).map((key) => (
                <button
                  key={key}
                  type="button"
                  className={`print-pill ${settings.paper === key ? 'active' : ''}`}
                  onClick={() => patch({ paper: key })}
                >
                  {PAPER_SPECS[key].label.split('（')[0]}
                </button>
              ))}
            </div>
          </div>

          <div className="print-control-group">
            <span className="print-control-label">印法 / 装订</span>
            <div className="print-pill-row">
              {(Object.keys(PRINT_MODE_INFO) as PrintBookSettings['printMode'][]).map((key) => (
                <button
                  key={key}
                  type="button"
                  className={`print-pill ${settings.printMode === key ? 'active' : ''}`}
                  onClick={() => patch({ printMode: key })}
                >
                  {PRINT_MODE_INFO[key].label}
                </button>
              ))}
            </div>
          </div>

          {settings.style === 'diaoxian' && (
            <div className="print-control-group">
              <span className="print-control-label">长卷高度</span>
              <div className="print-pill-row">
                {([[420, '短卷'], [600, '标准'], [800, '长卷']] as Array<[number, string]>).map(([v, label]) => (
                  <button
                    key={v}
                    type="button"
                    className={`print-pill ${Math.round(settings.dxWidth || 600) === v ? 'active' : ''}`}
                    onClick={() => patch({ dxWidth: v })}
                    title={`卷高 ${v}mm 起，谱系超出自动加高`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="print-control-group">
            <span className="print-control-label">代数范围</span>
            <div className="print-select-row">
              <select
                className="print-select"
                value={Math.min(settings.startGen, maxGen)}
                onChange={(e) => patch({ startGen: Number(e.target.value) })}
                aria-label="起始代数"
              >
                {Array.from({ length: maxGen }, (_, i) => i + 1).map((g) => (
                  <option key={g} value={g}>{printGenLabel(g)}起</option>
                ))}
              </select>
              <select
                className="print-select"
                value={String(settings.rangeCount)}
                onChange={(e) => patch({ rangeCount: e.target.value === 'all' ? 'all' : Number(e.target.value) })}
                aria-label="代数跨度"
              >
                <option value="all">全部</option>
                {[1, 2, 3, 5, 10].map((n) => (
                  <option key={n} value={n}>{n} 代</option>
                ))}
              </select>
              <span className="print-meta">适配 {data.memberCount} 人</span>
            </div>
          </div>

          <div className="print-control-group print-checks">
            <label className="print-check">
              <input type="checkbox" checked={settings.includeDaughters} onChange={(e) => patch({ includeDaughters: e.target.checked })} />
              <span>女儿入谱</span>
            </label>
            <label className="print-check">
              <input type="checkbox" checked={settings.includePlaceholders} onChange={(e) => patch({ includePlaceholders: e.target.checked })} />
              <span>含占位成员</span>
            </label>
            <label className="print-check">
              <input type="checkbox" checked={settings.showCover} onChange={(e) => patch({ showCover: e.target.checked })} />
              <span>封面</span>
            </label>
            <label className="print-check">
              <input type="checkbox" checked={settings.showToc} onChange={(e) => patch({ showToc: e.target.checked })} />
              <span>目录与序</span>
            </label>
          </div>
        </div>

        {bookPanelOpen && (
          <div className="print-book-panel">
            <div className="print-book-fields">
              <label><span>书名</span><input value={settings.book.pu} onChange={(e) => patchBook({ pu: e.target.value })} placeholder={`${project.meta.surname}氏宗谱`} /></label>
              <label><span>卷次</span><input value={settings.book.juan} onChange={(e) => patchBook({ juan: e.target.value })} placeholder="卷一" /></label>
              <label><span>房号</span><input value={settings.book.fang} onChange={(e) => patchBook({ fang: e.target.value })} placeholder="如：文渊公房" /></label>
              <label><span>堂号</span><input value={settings.book.tang} onChange={(e) => patchBook({ tang: e.target.value })} placeholder="如：敦本堂" /></label>
              <label><span>修谱年</span><input value={settings.book.year} onChange={(e) => patchBook({ year: e.target.value })} placeholder="2026" /></label>
              <label><span>编者</span><input value={settings.book.author} onChange={(e) => patchBook({ author: e.target.value })} placeholder="署名" /></label>
            </div>
            <label className="print-preface-field">
              <span>谱序（印在目录页右半，留空则显示成书说明）</span>
              <textarea value={settings.preface} onChange={(e) => patch({ preface: e.target.value })} rows={3} placeholder="输入谱序正文…" />
            </label>
          </div>
        )}
      </div>

      {/* 预览缩放条 */}
      <div className="print-preview-bar">
        <span>预览缩放</span>
        <button
          type="button"
          className={`print-pill ${fitWidth ? 'active' : ''}`}
          onClick={() => setFitWidth(true)}
        >
          适应宽度
        </button>
        {[0.35, 0.5, 0.75, 1].map((s) => (
          <button
            key={s}
            type="button"
            className={`print-pill ${!fitWidth && previewScale === s ? 'active' : ''}`}
            onClick={() => { setFitWidth(false); setPreviewScale(s); }}
          >
            {Math.round(s * 100)}%
          </button>
        ))}
        <span className="print-preview-hint">打印时自动按纸型原尺寸输出（{size.w} × {size.h} mm{settings.style === 'diaoxian' ? ' · 长卷卷高随谱系自适应加高' : ''}），可在打印对话框选「另存为 PDF」</span>
      </div>

      {/* 屏幕预览区 */}
      <div className="print-preview-stage" ref={stageRef} onClick={handlePreviewClick}>
        <div
          className="print-preview-scale"
          style={{
            transform: `scale(${effectiveScale})`,
            width: `${sheetPxW}px`,
            height: `${totalSheetH * (96 / 25.4) * effectiveScale + 32}px`,
          }}
        >
          {printDocument}
        </div>
      </div>

      {/* 打印专用区：仅在触发打印时挂到 body 下，打印样式只保留这一块 */}
      {printing && createPortal(
        <div className="zp-print-portal">{printDocument}</div>,
        document.body
      )}
    </div>
  );
}
