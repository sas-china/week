// 谱脉 — 古籍书册排版渲染（参照 jiapu 样张：宣纸、版心鱼尾、竖排界行、朱砂索引）
// 四种行传体版式：欧式、苏式、牒记、现代
//
// 输出可打印的整页 HTML：每个 .zp-sheet 对应一张物理纸（@page 精确尺寸），
// 屏幕预览与浏览器打印（window.print / 另存为 PDF）共用同一份 DOM，所见即所得。
// 不含任何登录、付费或次数限制。

import type { PrintBookSettings, PrintData, PrintPerson } from './printAdapter';

export const PAPER_SPECS: Record<PrintBookSettings['paper'], { label: string; w: number; h: number }> = {
  a4: { label: 'A4（210 × 297 mm）', w: 210, h: 297 },
  d16k: { label: '大16开（210 × 285 mm）', w: 210, h: 285 },
  z16k: { label: '正16开（195 × 270 mm）', w: 195, h: 270 },
};

export const PRINT_STYLE_INFO: Record<PrintBookSettings['style'], { label: string; desc: string }> = {
  oushi: { label: '欧式', desc: '一世一横格，世代黑签领带，谱名大字配竖排行传自右向左装带' },
  sushi: { label: '苏式', desc: '世代黑签列于右缘，按世代分段：框线名讳大字、朱红配偶列、竖排行传多列' },
  diejii: { label: '牒记', desc: '按世排列：行内世代黑签领起，一人一栏框线名讳配竖排行传，配偶随列' },
  xiandai: { label: '现代', desc: '横排表格：关系／姓名／行传，按行高装页，简明易读' },
  diaoxian: { label: '吊线图', desc: '纵向吊线：始祖居上世代向下，双线框名讳、配偶珠垂挂，世代黑签列右缘' },
  shixi: { label: '世系图', desc: '竖排名·五世一图：圆珠领起、竖排名讳，承上接下连图' },
};

export const PRINT_MODE_INFO: Record<PrintBookSettings['printMode'], { label: string; desc: string }> = {
  tongzi: { label: '筒子页单面', desc: '左右两半共一个版心，打印后中缝对折装订（线装）' },
  duplex: { label: '单页双面', desc: '左右为两页独立版面，各带版心，适合双面打印平装' },
};

export interface PrintSheet {
  index: number;
  kind: 'cover' | 'toc' | 'body' | 'figure';
  /** 图式纸张（吊线长卷等自定义尺寸）；缺省用 settings 纸型 */
  size?: { w: number; h: number };
  /** 右半页正文（传统阅读顺序：先右后左） */
  rightHtml: string;
  /** 左半页正文 */
  leftHtml: string;
  /** 右半页书眉（该半页实际显示的世代） */
  headRight: string;
  /** 左半页书眉 */
  headLeft: string;
  /** 版心世代标识（此张纸实际显示的世代） */
  head: string;
  spineFoot: string;
  pageRight: number;
  pageLeft: number;
}

export function sheetSize(settings: PrintBookSettings): { w: number; h: number } {
  const p = PAPER_SPECS[settings.paper];
  return { w: p.w * 2, h: p.h };
}

function esc(text: string | number | undefined | null): string {
  return String(text == null ? '' : text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const CN_DIGITS = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九'];
function cnNum(num: number): string {
  if (num < 10) return CN_DIGITS[num] || String(num);
  if (num < 20) return `十${num === 10 ? '' : CN_DIGITS[num - 10]}`;
  if (num < 100) return `${CN_DIGITS[Math.floor(num / 10)]}十${num % 10 ? CN_DIGITS[num % 10] : ''}`;
  return String(num);
}
function shortGenLabel(gen: number): string {
  return `${cnNum(gen)}世`;
}
/** 按一批半页实际出现的世代生成「一世至五世」这样的标注 */
function genRangeLabel(gens: number[]): string {
  const sorted = Array.from(new Set(gens)).sort((a, b) => a - b);
  if (!sorted.length) return '';
  const first = sorted[0];
  const last = sorted[sorted.length - 1];
  return first === last ? shortGenLabel(first) : `${shortGenLabel(first)}至${shortGenLabel(last)}`;
}
function halfHead(settings: PrintBookSettings, gens: number[]): string {
  const range = genRangeLabel(gens);
  return range ? `${settings.book.fang ? settings.book.fang + '　' : ''}${range}` : '';
}

/** 年份逐位转汉字（1963 → 一九六三） */
function cnYearText(year: string | number): string {
  return String(year).replace(/\D/g, '').split('').map((d) => CN_DIGITS[Number(d)] || d).join('');
}

function lifeOf(p: PrintPerson): string {
  if (p.born && p.died) return `${cnYearText(p.born)}—${cnYearText(p.died)}`;
  if (p.born) return `生于${cnYearText(p.born)}年`;
  if (p.died) return `卒于${cnYearText(p.died)}年`;
  return '';
}

/** 行传中引用他人的占位符，两遍排版时替换为带页码的锚点链接 */
const refToken = (pid: string) => `@@ZPREF(${pid})@@`;

/** 谱面行传（朱砂「（见X页）」随文顺排，自然跟随竖排换列） */
function bioHtml(p: PrintPerson, data: PrintData, withRef = true): string {
  const life = lifeOf(p);
  const body = p.bio || life;
  let extra = '';
  if (withRef && p.zi.length) {
    const kids = p.zi.map((cid) => {
      const c = data.people[cid];
      return c ? `${esc(c.name)}${refToken(cid)}` : '';
    }).filter(Boolean).join('，');
    if (kids) extra = `子${cnNum(p.zi.length)}：${kids}。`;
  }
  return `${esc(body)}${extra}`;
}

/** 把占位符替换为可点击跳转的朱砂超链接（打印 PDF 亦保留内部链接） */
function resolveLinks(html: string, personPage: Map<string, number>, personSheet: Map<string, number>): string {
  return html.replace(/@@ZPREF\(([^)]+)\)@@/g, (_, pid: string) => {
    const page = personPage.get(pid);
    const sheet = personSheet.get(pid);
    if (!page || !sheet) return '';
    const cn = cnNum(page);
    return `<a class="zp-ref zp-link" href="#zp-sheet-${sheet}" data-zp-target="zp-sheet-${sheet}" title="点击跳转至第${cn}页">（见${cn}页）</a>`;
  });
}

/** 竖排大字姓名列 + 小字关系签（姓名与行传分列，互不挤压） */
function nameColumn(p: PrintPerson, extraClass = ''): string {
  return `<div class="zp-name-col ${extraClass}">
    ${p.label ? `<span class="zp-rel">${esc(p.label)}</span>` : ''}
    <span class="zp-name">${esc(p.name)}</span>
  </div>`;
}

/** 竖排小字行传块（列高写满自动向左换列，配界行） */
function bioColumn(p: PrintPerson, data: PrintData, extraClass = '', withRef = true): string {
  return `<div class="zp-bio-col ${extraClass}">${bioHtml(p, data, withRef)}</div>`;
}

function entryPersonIds(p: PrintPerson): string[] {
  return [p.id, ...p.pei];
}

/** 单人谱面条目：大字姓名列 + 行传多列 + 配偶条目（从右向左流） */
function entryHtml(p: PrintPerson, data: PrintData, style: PrintBookSettings['style']): string {
  const spouses = p.pei.map((sid) => data.people[sid]).filter(Boolean);
  let spouseHtml = '';
  if (style === 'oushi' || style === 'sushi') {
    spouseHtml = spouses.map((s) => `<div class="zp-entry zp-entry-spouse">
      ${nameColumn(s, 'zp-name-col-spouse')}
      ${bioColumn(s, data, 'zp-bio-col-spouse', false)}
    </div>`).join('');
  }
  return `<div class="zp-entry" data-gen="${p.gen}">
    ${nameColumn(p)}
    ${bioColumn(p, data)}
    ${spouseHtml}
  </div>`;
}

/** 半页外壳：书眉 + 正文 */
function halfShell(head: string, bodyHtml: string): string {
  return `<div class="zp-head">${esc(head)}</div><div class="zp-body">${bodyHtml}</div>`;
}

function spineHtml(settings: PrintBookSettings, head: string, foot: string, pageNo: number, side: 'outer' | 'inner'): string {
  const b = settings.book;
  return `<div class="zp-spine zp-spine-${side}">
    <span class="zp-spine-book">${esc(b.pu || '宗谱')}</span>
    ${b.juan ? `<span class="zp-spine-juan">${esc(b.juan)}</span>` : ''}
    <span class="zp-fishtail zp-fishtail-top" aria-hidden="true"></span>
    <span class="zp-spine-meta">${esc(head)}</span>
    ${pageNo > 0 ? `<span class="zp-spine-page">${cnNum(pageNo)}</span>` : ''}
    <span class="zp-fishtail zp-fishtail-bottom" aria-hidden="true"></span>
    <span class="zp-spine-foot">${esc(foot)}</span>
    ${b.tang ? `<span class="zp-spine-tang">${esc(b.tang)}</span>` : ''}
  </div>`;
}

/** 封面：签条式封面 + 题名页（参照样张 封面目录-1） */
function coverHalves(settings: PrintBookSettings): { right: string; left: string } {
  const b = settings.book;
  const pu = b.pu || '宗谱';
  const seal = (b.tang || pu).slice(0, 2);
  const left = `<div class="zp-cover-sign">
    <span class="zp-sign-juan">${esc(b.juan || '卷一')}</span>
    <span class="zp-sign-title">${esc(pu)}</span>
  </div>
  <div class="zp-seal zp-seal-left" aria-hidden="true">${esc(seal)}</div>`;
  const right = `<div class="zp-cover-title">
    <div class="zp-cover-fang">慎终追远</div>
    <div class="zp-cover-main">${esc(pu)}</div>
    ${b.author ? `<div class="zp-cover-author">${esc(b.author)}　编</div>` : ''}
    <div class="zp-cover-info">
      ${b.tang ? `<span>${esc(b.tang)}　藏版</span>` : ''}
      ${b.year ? `<span>${esc(b.year)}年 · ${esc(b.juan || '卷一')}</span>` : ''}
    </div>
    <div class="zp-seal zp-seal-right" aria-hidden="true">${esc(seal)}</div>
  </div>`;
  return { right, left };
}

/** 目录与序（参照样张 封面目录-3 / 5：竖排谱序，横排世代目录，人名带下划线可点击跳转） */
function tocHalves(
  settings: PrintBookSettings,
  bodySheetCount: number,
  data: PrintData,
  personPage: Map<string, number>,
  personSheet: Map<string, number>
): { right: string; left: string } {
  const groups: string[] = [];
  const linkClass = (id: string, name: string) => {
    const page = personPage.get(id);
    const sheet = personSheet.get(id);
    if (!page || !sheet) return `<span class="zp-toc-person">${esc(name)}</span>`;
    const cn = cnNum(page);
    return `<a class="zp-toc-person zp-link" href="#zp-sheet-${sheet}" data-zp-target="zp-sheet-${sheet}" title="点击跳转至第${cn}页">${esc(name)}<i>页${esc(cn)}</i></a>`;
  };
  for (let gen = data.minGen; gen <= data.maxGen; gen++) {
    const ids = data.gens.get(gen) || [];
    if (!ids.length) continue;
    const names = ids.map((id) => {
      const p = data.people[id];
      return p ? linkClass(id, p.name) : '';
    }).join('');
    groups.push(`<div class="zp-toc-group">
      <span class="zp-toc-gen">${esc(shortGenLabel(gen))}</span>
      <div class="zp-toc-names">${names}</div>
    </div>`);
  }
  if (!groups.length) {
    groups.push(`<div class="zp-toc-group"><span class="zp-toc-gen">卷首</span><div class="zp-toc-names"><span class="zp-toc-person">${esc(PRINT_STYLE_INFO[settings.style].label)}世系<i>共 ${bodySheetCount} 张</i></span></div></div>`);
  } else {
    groups.unshift(`<div class="zp-toc-group"><span class="zp-toc-gen">总目</span><div class="zp-toc-names"><span class="zp-toc-person">${esc(PRINT_STYLE_INFO[settings.style].label)}世系<i>共 ${bodySheetCount} 张</i></span></div></div>`);
  }
  const tocHtml = `<div class="zp-toc"><div class="zp-toc-heading">目录</div>${groups.join('')}</div>`;
  const preface = settings.preface.trim();
  const prefaceHtml = preface
    ? `<div class="zp-preface"><div class="zp-preface-heading">重修宗谱序</div><p>${esc(preface)}</p>
        ${settings.book.author ? `<div class="zp-preface-author">${esc(settings.book.author)}　谨识</div>` : ''}</div>`
    : `<div class="zp-preface"><div class="zp-preface-heading">重修宗谱序</div><p>谱牒之设，所以敬宗收族也。是编参酌旧牒，据实登载，凡生卒、婚配、子嗣分徙，一一详列，俾后人披卷了然，知木本水源之所自云。</p>
        <div class="zp-preface-author">${esc(settings.book.author || '族中同人')}　谨识</div></div>`;
  return { right: prefaceHtml, left: tocHtml };
}

/** 按容量切块 */
function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** 半页正文可用宽度（与 .zp-half/.zp-body 边距对齐，供各版式按宽/高打包） */
function halfContentWidth(settings: PrintBookSettings): number {
  const size = sheetSize(settings);
  const isTongzi = settings.printMode === 'tongzi';
  return size.w / 2 - (isTongzi ? 9 : 10) - 8 - 5;
}

/** 行传文本字数（引用占位符按 4 字计） */
function bioCharCount(p: PrintPerson, data: PrintData, withRef: boolean): number {
  const raw = bioHtml(p, data, withRef).replace(/@@ZPREF\(([^)]+)\)@@/g, '@@@@');
  return raw.replace(/<[^>]*>/g, '').length || 4;
}

interface HalfDraft {
  html: string;
  /** 该半页实际出现的世代 */
  gens: number[];
  /** 该半页出现的人物（用于建立姓名→页码映射） */
  personIds: string[];
  /** 图式半页：不显示书眉，正文区占满半页 */
  noHead?: boolean;
  /** 整页独立渲染（吊线长卷等，不走左右半页外壳） */
  raw?: boolean;
  /** 该页自定义纸张（mm） */
  size?: { w: number; h: number };
}

/** 欧式：世代横带，世代之间以横线分隔，带头右侧黑底白字世代签（无垂丝） */
function oushiBandHtml(gen: number, ids: string[], data: PrintData): string {
  const entries = ids.map((id) => data.people[id]).filter(Boolean)
    .map((p) => entryHtml(p, data, 'oushi')).join('');
  return `<div class="zp-band zp-band-oushi" data-gen="${gen}">
    <span class="zp-gen-edge">${esc(shortGenLabel(gen))}</span>
    <div class="zp-band-cols">${entries}</div>
  </div>`;
}

/** ===== 苏式（复刻 苏式-1 样张）：世代黑签列于右缘，按世代分段装行 =====
 * 一段一世：段内一人一条（框线名讳大字 + 朱红配偶列 + 竖排行传多列）自右向左流，
 * 行传装满整行再换行续排；每半页 3 行，世代签标在该世代段首行右缘。 */
const SU = {
  bioLH: 5.56,   // 行传列距 mm
  bioFS: 2.91,   // 行传字号 mm
  nameW: 9,      // 名讳框宽 mm
  peiW: 4.8,     // 配偶列宽 mm
  railW: 8,      // 右缘世代签轨宽 mm
  rowsPerHalf: 3, // 每半页段行数
};

interface SuSeg {
  id: string;
  /** 行传已排过的列数（跨行续排偏移） */
  s: number;
  /** 本行占用的列数 */
  span: number;
  /** 行传总列数 */
  k: number;
  /** 段首（带名讳框与配偶列） */
  first: boolean;
  peiIds: string[];
}

interface SuRow {
  /** 段首行标记的世代（续行为 null） */
  tagGen: number | null;
  /** 本行实际世代（用于书眉范围） */
  gen: number;
  segs: SuSeg[];
}

function suLayout(data: PrintData, settings: PrintBookSettings): { rows: SuRow[]; rowH: number; colG: number; colN: number } {
  const size = sheetSize(settings);
  const isTongzi = settings.printMode === 'tongzi';
  // 半页宽 - zp-half 左右 padding - zp-body padding-right - 右缘签轨
  const contentW = size.w / 2 - (isTongzi ? 9 : 10) - 8 - 5 - SU.railW;
  const contentH = size.h - 5 - 4 - 8;
  const rowH = contentH / SU.rowsPerHalf;
  const colN = Math.max(8, Math.floor(contentW / SU.bioLH));
  const colG = contentW / colN;
  // 每列可容字数：列高减上下留白
  const cpc = Math.max(6, Math.floor((rowH - 5) / (SU.bioFS * 1.1)));
  const nameUnits = Math.ceil(SU.nameW / SU.bioLH);
  const rows: SuRow[] = [];
  let cur: SuRow | null = null;
  let curGen = -1;
  let used = 0;
  const newRow = (gen: number, tag: boolean) => {
    cur = { tagGen: tag ? gen : null, gen, segs: [] };
    rows.push(cur);
    used = 0;
  };
  // 按世递增排列（与 苏式-1 样张一致：一世至五世顺序推进），世内保持档案顺序
  for (let g = data.minGen; g <= data.maxGen; g++) {
    const ids = (data.gens.get(g) || []).filter((id) => {
      const p = data.people[id];
      return p && !p.isSpouse;
    });
    ids.forEach((id) => {
      const p = data.people[id];
      if (p.gen !== curGen) {
        newRow(p.gen, true);
        curGen = p.gen;
      }
    const peiIds = p.pei.filter((sid) => data.people[sid]?.isSpouse);
    const k = Math.max(1, Math.ceil(bioCharCount(p, data, true) / cpc));
    const headUnits = nameUnits + peiIds.length;
    let c = 0;
    while (c < k) {
      const row = cur as SuRow;
      const rest = colN - used;
      const headNow = c === 0 ? headUnits : 0;
      if (rest < headNow + 1) {
        if (c === 0 && headNow + 1 > colN) {
          // 极端：名讳+配偶占满整行仍不够，允许首行溢出裁切
          const span = Math.max(1, colN - headNow);
          row.segs.push({ id, s: c, span: Math.min(k - c, span), k, first: true, peiIds });
          c += span;
          used = colN;
          if (c < k) newRow(curGen, false);
          continue;
        }
        newRow(curGen, false);
        continue;
      }
      const span = Math.min(k - c, rest - headNow);
      row.segs.push({ id, s: c, span, k, first: c === 0, peiIds: c === 0 ? peiIds : [] });
      c += span;
      used += span + headNow;
      if (c < k) newRow(curGen, false);
    }
    });
  }
  return { rows, rowH, colG, colN };
}

/** 半页苏式 HTML：行自上而下，行内条目自右向左，世代签列于右缘签轨 */
function suHalfHtml(rowsSlice: SuRow[], rowH: number, data: PrintData): string {
  const segHtml = (seg: SuSeg): string => {
    const p = data.people[seg.id];
    if (!p) return '';
    const headW = seg.first ? SU.nameW + seg.peiIds.length * SU.peiW : 0;
    const bioW = seg.k * SU.bioLH;
    const w = bioW + headW;
    const segW = seg.span * SU.bioLH + headW;
    const left = -seg.s * SU.bioLH;
    const head = seg.first
      ? `<div class="zp-su-frame">${esc(p.name)}</div>${seg.peiIds.map((sid) => {
          const s = data.people[sid];
          return s ? `<div class="zp-su-pei">${esc(`配${s.name}`)}</div>` : '';
        }).join('')}`
      : '';
    return `<div class="zp-su-seg" style="width:${segW.toFixed(2)}mm"><div class="zp-su-entry" style="width:${w.toFixed(2)}mm;left:${left.toFixed(2)}mm">${head}<div class="zp-su-bio" style="width:${bioW.toFixed(2)}mm">${bioHtml(p, data, !p.isSpouse)}</div></div></div>`;
  };
  const rowsHtml = rowsSlice.map((row, idx) =>
    `<div class="zp-su-row" style="top:${(idx * rowH).toFixed(2)}mm">${row.segs.map(segHtml).join('')}</div>`
  ).join('');
  const tagsHtml = rowsSlice.map((row, idx) =>
    row.tagGen != null
      ? `<div class="zp-su-tag" style="top:${(idx * rowH + 1.2).toFixed(2)}mm"><span><i>${esc(shortGenLabel(row.tagGen))}</i></span></div>`
      : ''
  ).join('');
  return `<div class="zp-sutab" style="--su-rowH:${rowH.toFixed(2)}mm;--su-colG:${SU.bioLH}mm">
    <div class="zp-su-rail">${tagsHtml}</div>
    ${rowsHtml}
  </div>`;
}

/** ===== 图式：吊线图（垂珠长卷）与世系图（五世一图）=====
 * 复刻 zupu 线上样张的图式引擎（zo/$o 与 Po/Do）：
 *  - 坐标一律用 px（96dpi，1mm = 96/25.4 px），仅页尺寸换算回 mm；
 *  - 所有基础尺寸乘 --u（纸宽/210，与线上 --u 一致）；
 *  - 吊线图：单幅长卷，世代分栏、 pearls 竖排、墨线吊连，页宽随谱系自适应；
 *  - 世系图：五世一图，框内竖排名讳、圆珠领起，「承上页／接下页」连图。 */
const ZP_IE = 96 / 25.4;

interface FigNode {
  id: string;
  gen: number;
  zi: string[];
}

/** 图式森林：从各支始祖（无父记录者）DFS 出主干人员 */
function figForest(data: PrintData): { nodes: Record<string, FigNode>; roots: string[]; order: string[] } {
  const nodes: Record<string, FigNode> = {};
  const roots: string[] = [];
  const order: string[] = [];
  const mains = data.order.filter((id) => data.people[id] && !data.people[id].isSpouse);
  // 子女归属去重：week 里父母双方各带同一份 zi，
  // 图式里每个孩子只挂一方名下（父亲优先；父亲缺席或为主干外配偶时挂母亲）
  const childOwner = new Map<string, string>();
  mains.forEach((pid) => {
    const p = data.people[pid];
    if (p.isSpouse) return;
    (p.zi || []).forEach((c) => {
      const cp = data.people[c];
      if (!cp || childOwner.has(c)) return;
      if (cp.fu === pid) childOwner.set(c, pid);
    });
  });
  mains.forEach((pid) => {
    const p = data.people[pid];
    if (p.isSpouse) return;
    (p.zi || []).forEach((c) => {
      const cp = data.people[c];
      if (!cp || childOwner.has(c)) return;
      childOwner.set(c, pid);
    });
  });
  const ziOf = new Map<string, string[]>();
  mains.forEach((pid) => {
    const list = (data.people[pid].zi || []).filter((c) => data.people[c] && childOwner.get(c) === pid);
    if (list.length) ziOf.set(pid, list);
  });
  const visit = (id: string) => {
    if (nodes[id] || !data.people[id]) return;
    const p = data.people[id];
    nodes[id] = { id, gen: p.gen, zi: (ziOf.get(id) || []).slice() };
    order.push(id);
    (ziOf.get(id) || []).forEach((c) => visit(c));
  };
  data.order.forEach((id) => {
    const p = data.people[id];
    if (p && !p.isSpouse && !p.fu) roots.push(id);
  });
  roots.forEach((id) => visit(id));
  // 兜底：父链断裂的孤立成员各自成根
  data.order.forEach((id) => {
    const p = data.people[id];
    if (p && !p.isSpouse && !nodes[id]) roots.push(id);
    if (p && !p.isSpouse) visit(id);
  });
  return { nodes, roots, order };
}

/** 纵向吊线图节点尺寸（复刻 吊线图-2 样张）：优先 DOM 实测，无 DOM 时按字数估算 */
interface DxvSize {
  w: number;
  h: number;
  spW: number;
  spHs: number[];
  spH: number;
  spGap: number;
  /** 含配偶珠垂挂的总高 */
  extH: number;
}

function dxvNodeSizes(data: PrintData, ids: string[], u: number): Record<string, DxvSize> {
  const spGap = Math.round(5 * u);
  const sizeOf = (p: PrintPerson): DxvSize => {
    const fs = 12.5 * u;
    const chars = Array.from(p.name).length + (p.label ? Array.from(p.label).length : 0);
    const w = Math.ceil(16 * u + chars * (fs + 1.5 * u));
    const h = Math.ceil(10 * u + fs * 1.5);
    const spW = p.isSpouse ? 0 : Math.ceil(p.pei.length ? 14 * u + 2.5 * 11 * u : 0);
    return { w, h, spW, spHs: [], spH: 0, spGap, extH: h };
  };
  if (typeof document === 'undefined') {
    const out: Record<string, DxvSize> = {};
    ids.forEach((id) => { out[id] = sizeOf(data.people[id]); });
    return out;
  }
  try {
    const probe = document.createElement('div');
    probe.style.cssText = 'position:absolute;left:-99999px;top:0;visibility:hidden;pointer-events:none;';
    probe.style.setProperty('--zp-u', String(u));
    probe.style.fontFamily = "'LXGWWenKai', 'KaiTi', 'STKaiti', 'Songti SC', 'SimSun', serif";
    const els: Record<string, HTMLElement> = {};
    ids.forEach((id) => {
      const p = data.people[id];
      const el = document.createElement('div');
      if (p.isSpouse) {
        el.className = 'zp-dxv-sp';
        el.textContent = p.name;
      } else {
        el.className = 'zp-dxv-node';
        el.innerHTML = `<div class="zp-dxv-box">${p.label ? `<i>${esc(p.label)}</i>` : ''}<b>${esc(p.name)}</b></div>`;
      }
      probe.appendChild(el);
      els[id] = el;
    });
    document.body.appendChild(probe);
    const measure = (el: HTMLElement) => {
      const r = el.getBoundingClientRect();
      return { w: Math.ceil(r.width), h: Math.ceil(r.height) };
    };
    const out: Record<string, DxvSize> = {};
    ids.forEach((id) => {
      const p = data.people[id];
      const m = measure(els[id]);
      const spHs: number[] = [];
      let spW = 0;
      if (!p.isSpouse) {
        p.pei.forEach((sid) => {
          if (!els[sid]) return;
          const sm = measure(els[sid]);
          spHs.push(sm.h);
          spW = Math.max(spW, sm.w);
        });
      }
      const spH = spHs.reduce((a, b) => a + b, 0) + Math.max(0, spHs.length - 1) * spGap;
      const extH = m.h + (spHs.length ? spGap + spH : 0);
      out[id] = { w: Math.max(m.w, spW), h: m.h, spW, spHs, spH, spGap, extH };
    });
    probe.remove();
    return out;
  } catch {
    const out: Record<string, DxvSize> = {};
    ids.forEach((id) => { out[id] = sizeOf(data.people[id]); });
    return out;
  }
}

/** 吊线图（纵向·复刻 吊线图-2 样张）：始祖居上、世代向下生长，
 * 节点为双线圆角框（称谓小字+名讳横排），配偶椭圆珠垂挂节点下方，
 * 世代黑签列于右缘，顶部题头条；页宽页高随谱系自适应（不低于所选卷高）。 */
function diaoxianFigure(data: PrintData, settings: PrintBookSettings): HalfDraft {
  const u = PAPER_SPECS[settings.paper].w / 210;
  const paper = PAPER_SPECS[settings.paper];
  // 纵向页面：高度自适应（下限为纸型高度），谱系小不强行拉高留白
  const minPageH = paper.h;
  const { nodes, roots, order } = figForest(data);
  if (!order.length) {
    return { html: '<div class="zp-empty">当前代数范围内没有可排版的人员</div>', gens: [], personIds: [] };
  }
  const spouseIds = Array.from(new Set(order.flatMap((id) => data.people[id].pei || [])))
    .filter((id) => data.people[id]?.isSpouse);
  const sizes = dxvNodeSizes(data, [...order, ...spouseIds], u);

  const H_GAP = Math.round(18 * u);   // 兄弟占位横向间隙
  const ROW_GAP = Math.round(34 * u); // 世代行距（含吊线段）
  const TREE_GAP = Math.round(36 * u);// 多支树横向间隙
  const TAG_W = Math.round(26 * u);   // 右缘世代签宽
  const TAG_GAP = Math.round(12 * u);
  const TITLE_H = Math.round(46 * u); // 顶部题头高
  const PAD = Math.round(14 * u);     // 框内边距

  // 每支树：横向整洁树（占位按珠宽，父子居中对齐）
  const kidsOf = (id: string) => nodes[id].zi.filter((c) => nodes[c]);
  interface DxvTree { xOf: Record<string, number>; w: number }
  const trees: DxvTree[] = roots.map((rootId) => {
    const j: Record<string, number> = {};
    const calc = (id: string): number => {
      const ks = kidsOf(id);
      let sum = 0;
      ks.forEach((k) => { sum += calc(k); });
      sum += H_GAP * Math.max(0, ks.length - 1);
      j[id] = Math.max(sizes[id].w, sum);
      return j[id];
    };
    calc(rootId);
    const xOf: Record<string, number> = {};
    const te = (id: string, le: number): void => {
      const ks = kidsOf(id);
      if (ks.length) {
        let cur = le;
        ks.forEach((k) => { te(k, cur); cur += j[k] + H_GAP; });
        const fx = xOf[ks[0]] + sizes[ks[0]].w / 2;
        const lx = xOf[ks[ks.length - 1]] + sizes[ks[ks.length - 1]].w / 2;
        xOf[id] = (fx + lx) / 2 - sizes[id].w / 2;
      } else {
        xOf[id] = le + (j[id] - sizes[id].w) / 2;
      }
    };
    te(rootId, 0);
    // 父珠居中可能越出树跨度（单传链），钳回 0..w
    let minX = 0;
    Object.keys(xOf).forEach((id) => { minX = Math.min(minX, xOf[id]); });
    if (minX < 0) Object.keys(xOf).forEach((id) => { xOf[id] -= minX; });
    let maxR = 0;
    Object.keys(xOf).forEach((id) => { maxR = Math.max(maxR, xOf[id] + sizes[id].w); });
    return { xOf, w: Math.max(j[rootId], maxR) };
  });

  // 树横向排布：第一支最右（传统右起）
  const treeSpan = trees.reduce((acc, t) => acc + t.w, 0) + TREE_GAP * Math.max(0, trees.length - 1);
  const treeLeft: number[] = [];
  {
    let fromRight = treeSpan;
    trees.forEach((t) => {
      fromRight -= t.w;
      treeLeft.push(fromRight);
      fromRight -= TREE_GAP;
    });
  }

  // 世代行（各支同代对齐一行）
  const gens = Array.from(new Set(order.map((id) => nodes[id].gen))).sort((a, b) => a - b);
  const rowH: Record<number, number> = {};
  const rowTop: Record<number, number> = {};
  let acc = 0;
  gens.forEach((g) => {
    let h = 0;
    order.forEach((id) => { if (nodes[id].gen === g) h = Math.max(h, sizes[id].extH); });
    rowTop[g] = acc;
    rowH[g] = h;
    acc += h + ROW_GAP;
  });
  const treeH = Math.max(1, acc - ROW_GAP);

  const OY = PAD + TITLE_H;
  const pos: Record<string, { x: number; y: number }> = {};
  trees.forEach((t, ti) => {
    Object.keys(t.xOf).forEach((id) => {
      pos[id] = { x: PAD + treeLeft[ti] + t.xOf[id], y: OY + rowTop[nodes[id].gen] };
    });
  });

  // 同世代行全局防撞：框线含称谓前缀可能宽于占位跨度（父珠居中越出槽位），
  // 配偶珠居中也会横向越出本人框——按有效半宽自左向右钳位，随后按实际占位定框宽
  const extHalf = (id: string) => Math.max(0, (sizes[id].spW - sizes[id].w) / 2);
  gens.forEach((g) => {
    const ids = order.filter((id) => nodes[id].gen === g).sort((a, b) => pos[a].x - pos[b].x);
    for (let i = 1; i < ids.length; i++) {
      const prev = ids[i - 1];
      const limit = pos[prev].x + sizes[prev].w + extHalf(prev) + H_GAP + extHalf(ids[i]);
      if (pos[ids[i]].x < limit) pos[ids[i]].x = limit;
    }
  });
  let spanR = PAD;
  Object.keys(pos).forEach((id) => {
    spanR = Math.max(spanR, pos[id].x + sizes[id].w + extHalf(id));
  });
  const treeSpanAct = spanR - PAD;

  const frameW = PAD + treeSpanAct + TAG_GAP + TAG_W;
  const frameH = OY + treeH + PAD;
  const widthMm = Math.max(paper.w, frameW / ZP_IE);
  const heightMm = Math.max(minPageH, frameH / ZP_IE);
  const size = { w: Math.round(widthMm * 100) / 100, h: Math.round(heightMm * 100) / 100 };
  const sheetHpx = heightMm * ZP_IE;
  const vPad = Math.max(8, (sheetHpx - frameH) / 2);

  // 吊线：父珠底中 → 垂线 → 半程横母线 → 各子珠顶中
  const lines: string[] = [];
  const dots: Array<{ x: number; y: number }> = [];
  Object.keys(nodes).forEach((id) => {
    const ks = nodes[id].zi.filter((c) => nodes[c] && pos[c]);
    if (!ks.length || !pos[id]) return;
    const cx = pos[id].x + sizes[id].w / 2;
    const y1 = pos[id].y + sizes[id].h;
    const busY = OY + rowTop[nodes[ks[0]].gen] - ROW_GAP / 2;
    lines.push(`M${cx.toFixed(2)} ${y1.toFixed(2)} V${busY.toFixed(2)}`);
    dots.push({ x: cx, y: y1 });
    const xs = ks.map((k) => pos[k].x + sizes[k].w / 2).sort((a, b) => a - b);
    if (xs.length > 1) lines.push(`M${xs[0].toFixed(2)} ${busY.toFixed(2)} H${xs[xs.length - 1].toFixed(2)}`);
    ks.forEach((k) => {
      const kx = pos[k].x + sizes[k].w / 2;
      lines.push(`M${kx.toFixed(2)} ${busY.toFixed(2)} V${pos[k].y.toFixed(2)}`);
      dots.push({ x: kx, y: pos[k].y });
    });
  });

  const lineColor = 'var(--zp-rule-strong, #5c5246)';
  const nodesHtml = order.map((id) => {
    const p = data.people[id];
    const ps = pos[id];
    if (!p || !ps) return '';
    const rel = p.label || (p.fu ? '' : '始祖');
    const sps = p.pei.map((sid) => data.people[sid]).filter(Boolean)
      .map((s) => `<div class="zp-dxv-sp">${esc(s.name)}</div>`).join('');
    return `<div class="zp-dxv-node${p.fu ? '' : ' is-root'}" style="left:${ps.x.toFixed(2)}px;top:${ps.y.toFixed(2)}px">
      <div class="zp-dxv-box">${rel ? `<i>${esc(rel)}</i>` : ''}<b>${esc(p.name)}</b></div>
      ${sps ? `<div class="zp-dxv-sps">${sps}</div>` : ''}
    </div>`;
  }).join('');

  const tagH = Math.round(48 * u);
  const tagsHtml = gens.map((g) =>
    `<div class="zp-dxv-tag" style="left:${(PAD + treeSpanAct + TAG_GAP).toFixed(2)}px;top:${(OY + rowTop[g] + Math.max(0, (rowH[g] - tagH) / 2)).toFixed(2)}px"><span><i>${esc(shortGenLabel(g))}</i></span></div>`
  ).join('');

  const b = settings.book;
  const titleHtml = `<div class="zp-dxv-title" style="left:${PAD}px;right:${PAD}px;top:${PAD}px;height:${TITLE_H}px">
    ${b.pu ? `<span class="zp-dxv-t-pu">${esc(b.pu)}</span>` : ''}
    ${b.juan ? `<span>${esc(b.juan)}</span>` : ''}
    ${b.fang ? `<span>${esc(b.fang)}</span>` : ''}
    ${b.tang ? `<span class="zp-dxv-t-tang">${esc(b.tang)}</span>` : ''}
  </div>`;

  const html = `<div class="zp-dxv-frame" style="width:${frameW.toFixed(2)}px;height:${frameH.toFixed(2)}px;margin:${vPad.toFixed(2)}px auto;--zp-u:${u}">
    <svg class="zp-dxv-lines" aria-hidden="true" viewBox="0 0 ${frameW.toFixed(2)} ${frameH.toFixed(2)}"><path d="${lines.join('')}" fill="none" stroke="${lineColor}" stroke-width="1" stroke-linecap="round"/>${dots.map((d) => `<circle cx="${d.x.toFixed(2)}" cy="${d.y.toFixed(2)}" r="1.7" fill="${lineColor}"/>`).join('')}</svg>
    ${titleHtml}
    ${nodesHtml}
    ${tagsHtml}
  </div>`;
  return { html, gens, personIds: [...order, ...spouseIds], raw: true, size };
}

/** 世系图框（与 PrintPage.css 的 .zp-half/.zp-body-fig 尺寸对齐） */
function sxFrameSize(settings: PrintBookSettings): { w: number; h: number } {
  const size = sheetSize(settings);
  const isTz = settings.printMode === 'tongzi';
  const wmm = size.w / 2 - (isTz ? 9 : 10) - 8 - 0.5;
  const hmm = size.h - 9 - 0.5;
  return { w: Math.round(wmm * ZP_IE), h: Math.round(hmm * ZP_IE) };
}

/** 名讳列高（复刻线上 m(x)）：圆珠 14 + 边距 7 + max(名长, 配名长, 称谓折行)×行高 */
function sxNodeHeight(p: PrintPerson, data: PrintData, u: number, nameLH: number, peiLH: number): number {
  const nameLen = Array.from(p.name).length;
  const m = nameLen * nameLH;
  const peis = p.pei.map((sid) => data.people[sid]).filter(Boolean).map((s) => `配${s.name}`);
  const g = peis.length ? Math.max(...peis.map((s) => Array.from(s).length)) * peiLH : 0;
  const label = p.label || '';
  const labelLen = Array.from(label).length;
  const z = label ? Math.max(labelLen > 2 ? labelLen - 2 : labelLen, 2) * peiLH + 2 * u : 0;
  return 14 * u + 7 * u + Math.max(m, g) + z;
}

/** 世系图（五世一图）：逐图布局 + 渲染（复刻线上 Po/Do） */
function shixiFigures(data: PrintData, settings: PrintBookSettings): HalfDraft[] {
  const u = PAPER_SPECS[settings.paper].w / 210;
  const { w: FW, h: FH } = sxFrameSize(settings);
  const TAG_W = 26 * u, TAG_GAP = 18 * u;
  const NAME_LH = 21 * u, PEI_LH = 13 * u;
  // 名讳竖排行高 21px，槽位略放宽；配偶列挂在节点左缘外侧（.zp-sx-peis right:100%），
  // 需一并计入占位宽度，否则相邻名讳会叠字
  const SLOT = () => 22 * u;
  const peiExtOf = (id: string): number => {
    const n = data.people[id]?.pei.length || 0;
    return n ? n * PEI_LH + (n - 1) * 2 * u + 3 * u : 0;
  };
  const footprintOf = (id: string): number => SLOT() + peiExtOf(id);
  const Y0 = 7 * u;

  const { nodes, order } = figForest(data);
  if (!order.length) {
    return [{ html: '<div class="zp-empty">当前代数范围内没有可排版的人员</div>', gens: [], personIds: [] }];
  }
  const mainOrder = order.filter((id) => !data.people[id].isSpouse);
  const gensAll = Array.from(new Set(mainOrder.map((id) => nodes[id].gen))).sort((a, b) => a - b);
  const firstGen = gensAll[0];
  const lastGen = gensAll[gensAll.length - 1];
  const lineColor = 'var(--zp-rule-strong, #5c5246)';
  const drafts: HalfDraft[] = [];

  const figLayout = (x: number, m: number, gapI: number) => {
    const inR = (id: string) => nodes[id].gen >= x && nodes[id].gen <= m;
    const inFigAll = mainOrder.filter(inR);
    const kids = (id: string) => nodes[id].zi.filter(inR);
    const j: Record<string, number> = {};
    const calc = (id: string): number => {
      const ks = kids(id);
      let sum = 0;
      ks.forEach((k) => { sum += calc(k); });
      sum += gapI * Math.max(0, ks.length - 1);
      // 跨度按「槽位 + 配偶列」计，子树合计不足时取自身占位
      j[id] = Math.max(footprintOf(id), sum);
      return j[id];
    };
    const roots = mainOrder.filter((id) => nodes[id].gen === x);
    roots.forEach((id) => calc(id));
    // 先算好全图各节点的横向跨度（calc 幂等，可重复调用）
    inFigAll.forEach((id) => calc(id));
    let totalW = 0;
    roots.forEach((id) => { totalW += j[id]; });
    totalW += gapI * Math.max(0, roots.length - 1);
    const xOf: Record<string, number> = {};
    const te = (id: string, le: number): void => {
      const ks = kids(id);
      if (ks.length) {
        let cursor = le;
        ks.forEach((k) => {
          te(k, cursor);
          cursor += j[k] + gapI;
        });
        xOf[id] = xOf[ks[0]];
      } else {
        // 叶子：槽位盒靠跨度右缘，配偶列占左侧
        xOf[id] = le + j[id] - SLOT();
      }
    };
    let ae = 0;
    roots.forEach((id) => {
      te(id, ae);
      ae += j[id] + gapI;
    });
    // 兜底：父链不在本图（如父为外围配偶）的成员，作为独立根接排
    inFigAll.forEach((id) => {
      if (xOf[id] == null) {
        te(id, ae);
        ae += j[id] + gapI;
        totalW += j[id] + gapI;
      }
    });
    return { xOf, totalW, roots };
  };

  const kn = (label: string): string => {
    const chars = Array.from(label);
    if (chars.length <= 2) return esc(label);
    return `${esc(chars.slice(0, -2).join(''))}<br>${esc(chars.slice(-2).join(''))}`;
  };

  let figIdx = 0;
  for (let x = firstGen; x <= lastGen; x += 4, figIdx++) {
    const M = Math.min(x + 4, lastGen);
    const inR = (id: string) => nodes[id].gen >= x && nodes[id].gen <= M;
    const areaW = FW - TAG_W - TAG_GAP;
    const rowH = (FH - 14) / 5;

    // 名讳槽宽自适应： slot 24l 起逐步收窄至 8l
    const slotGap = (slot: number) => areaW / Math.floor(areaW / (SLOT() + slot)) - SLOT();
    let slot = 24 * u;
    let lay = figLayout(x, M, slotGap(slot));
    while (lay.totalW > areaW && slot > 8 * u) {
      slot = Math.max(8 * u, slot - 2 * u);
      lay = figLayout(x, M, slotGap(slot));
    }
    // 传统右起：翻转横向位置
    const xOf: Record<string, number> = {};
    Object.keys(lay.xOf).forEach((id) => { xOf[id] = areaW - lay.xOf[id] - SLOT(); });
    // 同世防撞（含配偶列占位）：自右向左排，先按自然位置钳位保证不叠字；
    // 越出左缘时整行自右锚定等比缩位（间隙优先压缩），随后再钳位兜底
    const rowIds = new Map<number, string[]>();
    Object.keys(xOf).forEach((id) => {
      const g = nodes[id].gen;
      const list = rowIds.get(g);
      if (list) list.push(id);
      else rowIds.set(g, [id]);
    });
    rowIds.forEach((list) => {
      list.sort((a, b) => xOf[b] - xOf[a]);
      const nat = list.map((id) => xOf[id]);
      const clampRow = () => {
        for (let i = 1; i < list.length; i++) {
          const prev = list[i - 1];
          const limit = xOf[prev] - peiExtOf(prev) - SLOT() - 2;
          if (xOf[list[i]] > limit) xOf[list[i]] = limit;
        }
      };
      clampRow();
      const minX = Math.min(...list.map((id) => xOf[id]));
      if (minX < 0 && list.length > 1) {
        const xR = nat[0];
        const spanNat = xR - Math.min(...nat);
        if (spanNat > 0) {
          const k = xR / spanNat;
          list.forEach((id, i) => { xOf[id] = xR - (xR - nat[i]) * k; });
          clampRow();
        }
      }
    });
    const inFig = mainOrder.filter(inR);
    const colHOf = (id: string) => sxNodeHeight(data.people[id], data, u, NAME_LH, PEI_LH);
    const rowTop: Record<number, number> = {};
    let top = Y0;
    for (let g = x; g <= M; g++) { rowTop[g] = top; top += rowH; }
    const yOf: Record<string, number> = {};
    inFig.forEach((id) => { yOf[id] = rowTop[nodes[id].gen] + (rowH - colHOf(id)) / 2; });

    // 吊线：父珠下缘 → 半程横母线 → 各子珠顶
    const cxOf = (id: string) => xOf[id] + SLOT() / 2;
    const lines: string[] = [];
    const dots: Array<{ x: number; y: number }> = [];
    inFig.forEach((id) => {
      if (nodes[id].gen === M) return;
      const ks = nodes[id].zi.filter(inR);
      if (!ks.length) return;
      const T = (yOf[id] + colHOf(id) + Math.min(...ks.map((k) => yOf[k]))) / 2;
      lines.push(`M${cxOf(id)} ${yOf[id] + colHOf(id)} V${T}`);
      dots.push({ x: cxOf(id), y: yOf[id] + colHOf(id) });
      const xs = ks.map(cxOf).sort((a, b) => a - b);
      if (xs.length > 1) lines.push(`M${xs[0]} ${T} H${xs[xs.length - 1]}`);
      ks.forEach((k) => {
        lines.push(`M${cxOf(k)} ${T} V${yOf[k]}`);
        dots.push({ x: cxOf(k), y: yOf[k] });
      });
    });

    const tagY: Record<number, number> = {};
    let ty = Y0;
    for (let g = x; g <= M; g++) { tagY[g] = ty + rowH / 2 - 32 * u; ty += rowH; }
    const tagsHtml = Object.keys(tagY).map(Number).map((g) =>
      `<div class="zp-sx-tag" style="right:${(6 * u).toFixed(2)}px;top:${tagY[g].toFixed(2)}px"><span><i>${esc(shortGenLabel(g))}</i></span></div>`
    ).join('');

    const nodesHtml = inFig.map((id) => {
      const p = data.people[id];
      const ji = '';
      const peis = p.pei.map((sid) => data.people[sid]).filter(Boolean)
        .map((s) => `<div class="zp-sx-pei">${esc(`配${s.name}`)}</div>`).join('');
      return `<div class="zp-sx-node${p.fu ? '' : ' is-root'}" style="left:${xOf[id].toFixed(2)}px;top:${yOf[id].toFixed(2)}px;width:${SLOT().toFixed(2)}px">
        <i class="zp-sx-bead" aria-hidden="true"></i>
        <div class="zp-sx-name">${esc(p.name)}</div>
        ${p.label ? `<div class="zp-sx-label">${kn(p.label)}</div>` : ''}
        ${ji || peis ? `<div class="zp-sx-peis">${ji}${peis}</div>` : ''}
      </div>`;
    }).join('');

    const marks: Array<{ text: string; top: boolean }> = [];
    if (figIdx > 0) marks.push({ text: '承上页', top: true });
    if (M < lastGen) marks.push({ text: '接下页', top: false });
    const marksHtml = marks.map((mk) =>
      `<div class="zp-sx-mark" style="left:50%;transform:translateX(-50%);${mk.top ? 'top' : 'bottom'}:8px"><span>${mk.text}</span></div>`
    ).join('');

    const html = `<div class="zp-sx-frame" style="width:${FW}px;height:${FH}px;--zp-u:${u}">
      <svg class="zp-sx-lines" aria-hidden="true"><path d="${lines.join('')}" fill="none" stroke="${lineColor}" stroke-width="1" stroke-linecap="round"/>${dots.map((d) => `<circle cx="${d.x.toFixed(2)}" cy="${d.y.toFixed(2)}" r="1.7" fill="${lineColor}"/>`).join('')}</svg>
      ${nodesHtml}
      ${tagsHtml}
      ${marksHtml}
    </div>`;
    const gens: number[] = [];
    for (let g = x; g <= M; g++) gens.push(g);
    drafts.push({
      html,
      gens,
      personIds: inFig,
      noHead: true,
    });
  }
  return drafts;
}


/** ===== 牒记（复刻 牒记-1 样张）：按世排列，行内世代黑签领起 =====
 * 一世一段：黑签窄栏领起，之后一人一栏（称谓 + 框线名讳 + 竖排行传），
 * 配偶独立栏随行；行传在 20mm 栏宽内自动折列，列距按字数自适应。 */
const DJ = { tagW: 9, colW: 20, headH: 18, bioFS: 2.45 };

function djHalves(data: PrintData, settings: PrintBookSettings): Array<{ items: string[]; gens: number[]; persons: string[] }> {
  const contentW = halfContentWidth(settings);
  const contentH = sheetSize(settings).h - 5 - 4 - 8;
  const bioH = contentH - DJ.headH;
  const charsPerLine = Math.max(8, Math.floor((bioH - 2) / (DJ.bioFS * 1.15)));
  const colHtml = (p: PrintPerson, isSpouse: boolean): string => {
    const chars = bioCharCount(p, data, !isSpouse);
    const textCols = Math.max(1, Math.ceil(chars / charsPerLine));
    // 行距自适应：字多则收窄列距，保证不裁切
    const lh = Math.min(5.2, Math.max(3.3, (DJ.colW - 2) / textCols));
    const label = isSpouse ? '配' : p.label;
    return `<div class="zp-dj-col${isSpouse ? ' is-sp' : ''}" style="--dj-lh:${lh.toFixed(2)}mm">
      ${label ? `<span class="zp-dj-label">${esc(label)}</span>` : ''}
      <span class="zp-dj-name">${esc(p.name)}</span>
      <div class="zp-dj-bio">${bioHtml(p, data, !isSpouse)}</div>
    </div>`;
  };
  type Entry = { kind: 'tag' | 'col'; w: number; html: string; gen: number; persons: string[] };
  const entries: Entry[] = [];
  for (let g = data.minGen; g <= data.maxGen; g++) {
    const ids = (data.gens.get(g) || []).filter((id) => {
      const p = data.people[id];
      return p && !p.isSpouse;
    });
    if (!ids.length) continue;
    entries.push({ kind: 'tag', w: DJ.tagW, html: `<div class="zp-dj-tag"><span><i>${esc(shortGenLabel(g))}</i></span></div>`, gen: g, persons: [] });
    ids.forEach((id) => {
      const p = data.people[id];
      const persons = [id, ...p.pei.filter((sid) => data.people[sid]?.isSpouse)];
      let html = colHtml(p, false);
      p.pei.forEach((sid) => {
        const s = data.people[sid];
        if (s?.isSpouse) html += colHtml(s, true);
      });
      entries.push({ kind: 'col', w: DJ.colW * (1 + p.pei.filter((sid) => data.people[sid]?.isSpouse).length), html, gen: g, persons });
    });
  }
  // 装半页：整栏不可拆；世代签不孤悬（放不下时随下一栏挪到新半页）
  const halves: Array<{ items: string[]; gens: number[]; persons: string[] }> = [];
  let cur: { items: string[]; gens: number[]; persons: string[]; w: number } | null = null;
  const flush = () => {
    if (cur && cur.items.length) {
      halves.push({ items: cur.items, gens: Array.from(new Set(cur.gens)), persons: cur.persons });
    }
    cur = null;
  };
  for (let ei = 0; ei < entries.length; ei++) {
    const e = entries[ei];
    if (!cur) cur = { items: [], gens: [], persons: [], w: 0 };
    if (cur.w + e.w > contentW && cur.items.length) {
      const lastWasTag = cur.items[cur.items.length - 1].startsWith('<div class="zp-dj-tag"');
      if (lastWasTag) cur.items.pop();
      flush();
      cur = { items: [], gens: [], persons: [], w: 0 };
      if (lastWasTag) {
        // 世代签挪到新半页领起
        const tagEntry = entries[ei - 1];
        if (tagEntry?.kind === 'tag') {
          cur.items.push(tagEntry.html);
          cur.w += tagEntry.w;
          if (!cur.gens.includes(tagEntry.gen)) cur.gens.push(tagEntry.gen);
        }
      }
    }
    cur.items.push(e.html);
    cur.w += e.w;
    if (!cur.gens.includes(e.gen)) cur.gens.push(e.gen);
    cur.persons.push(...e.persons);
  }
  flush();
  return halves;
}

/** 现代：横排表格（关系 / 姓名 / 行传，按世代分节） */
function modernRowHtml(p: PrintPerson, data: PrintData): string {
  return `<tr class="zp-modern-row" data-gen="${p.gen}"><td class="zp-modern-rel">${esc(p.label)}</td><td class="zp-modern-name">${esc(p.name)}</td><td class="zp-modern-bio">${bioHtml(p, data)}</td></tr>`;
}

/** 生成所有书页（封面 + 目录 + 正文），页码按传统右→左顺序 */
export function buildPrintSheets(data: PrintData, settings: PrintBookSettings): PrintSheet[] {
  const foot = settings.book.juan || '卷一';
  const mainIds = data.order.filter((id) => !data.people[id]?.isSpouse);
  const style = settings.style;
  // 图式（吊线图/世系图）与线上一致：只排图形谱本身，不带封面目录
  const isFigStyle = style === 'diaoxian' || style === 'shixi';
  const prefixCount = isFigStyle ? 0 : (settings.showCover ? 1 : 0) + (settings.showToc ? 1 : 0);
  const drafts: HalfDraft[] = [];

  if (style === 'oushi') {
    // 按带宽装带：条目宽 = 谱名列 10mm + 行传列数×5.4mm + 配偶条目，
    // 世代内自右向左装满一带再开新带，避免固定 2 人挤压换行或大片留空
    const bandW = halfContentWidth(settings);
    const bandH = (sheetSize(settings).h - 5 - 4 - 8) / 4;
    const bioWOf = (p: PrintPerson, withRef: boolean): number => {
      const chars = bioCharCount(p, data, withRef);
      // 行传字号 6.7pt ≈ 2.36mm + 字距，每列约 (带高-边距)/2.6 字
      const cpc = Math.max(8, Math.floor((bandH - 2) / 2.6));
      const cols = Math.max(1, Math.ceil(chars / cpc));
      return Math.min(70, Math.max(12, cols * 5.4 + 1));
    };
    const entryWOf = (p: PrintPerson): number => {
      let w = 10 + bioWOf(p, true);
      p.pei.forEach((sid) => {
        const s = data.people[sid];
        if (s) w += 8.5 + bioWOf(s, false);
      });
      return w;
    };
    const bands: Array<{ gen: number; ids: string[] }> = [];
    for (let gen = data.minGen; gen <= data.maxGen; gen++) {
      const ids = (data.gens.get(gen) || []).filter((id) => mainIds.includes(id));
      let cur: string[] = [];
      let used = 0;
      ids.forEach((id) => {
        const p = data.people[id];
        if (!p) return;
        const w = entryWOf(p);
        if (cur.length && used + w > bandW) {
          bands.push({ gen, ids: cur });
          cur = [];
          used = 0;
        }
        cur.push(id);
        used += w;
      });
      if (cur.length) bands.push({ gen, ids: cur });
    }
    if (!bands.length) {
      drafts.push({ html: '<div class="zp-empty">当前代数范围内没有可排版的人员</div>', gens: [], personIds: [] });
    } else {
      chunk(bands, 4).forEach((group) => {
        const gens = Array.from(new Set(group.map((b) => b.gen)));
        const personIds = group.flatMap((b) => b.ids.flatMap((id) => entryPersonIds(data.people[id])));
        const html = group.map((b) => oushiBandHtml(b.gen, b.ids, data)).join('');
        drafts.push({ html: `<div class="zp-bands">${html}</div>`, gens, personIds });
      });
    }
  } else if (style === 'sushi') {
    // 苏式：世代分段装行，右缘世代签；每半页 3 行
    const { rows, rowH } = suLayout(data, settings);
    if (!rows.length) {
      drafts.push({ html: '<div class="zp-empty">当前代数范围内没有可排版的人员</div>', gens: [], personIds: [] });
    } else {
      for (let i = 0; i < rows.length; i += SU.rowsPerHalf) {
        const slice = rows.slice(i, i + SU.rowsPerHalf);
        drafts.push({
          html: suHalfHtml(slice, rowH, data),
          gens: Array.from(new Set(slice.map((r) => r.gen))),
          personIds: slice.flatMap((r) => r.segs.filter((s) => s.first).flatMap((s) => [s.id, ...s.peiIds])),
        });
      }
    }
  } else if (style === 'diaoxian') {
    // 吊线图（垂珠长卷）：单幅自定义宽页（与线上一致，图形谱不排封面目录）
    drafts.push(diaoxianFigure(data, settings));
  } else if (style === 'shixi') {
    // 世系图（五世一图）：一图一页，承上接下连图
    shixiFigures(data, settings).forEach((d) => drafts.push(d));
  } else if (style === 'diejii') {
    // 牒记：按世排列，行内世代签领起，一人一栏装满半页再换页
    const halves = djHalves(data, settings);
    if (!halves.length) {
      drafts.push({ html: '<div class="zp-empty">当前代数范围内没有可排版的人员</div>', gens: [], personIds: [] });
    } else halves.forEach((h) => {
      drafts.push({
        html: `<div class="zp-dj-flow">${h.items.join('')}</div>`,
        gens: h.gens,
        personIds: h.persons,
      });
    });
  } else if (style === 'xiandai') {
    // 按行高装页：行传按字数折算行数，装满半页再换页，避免固定 5 条大片留空
    const availH = sheetSize(settings).h - 5 - 4 - 8;
    const GEN_ROW_H = 6.8;
    const bioW = halfContentWidth(settings) * 0.68;
    const rowHOf = (p: PrintPerson): number => {
      const chars = bioCharCount(p, data, true);
      const cpl = Math.max(10, Math.floor((bioW - 4) / 3.05));
      const lines = Math.max(1, Math.ceil(chars / cpl));
      // 实测行高：8.5pt×1.65 行距 ≈ 5.0mm + 边框/内边距 6.6mm
      return 6.6 + lines * 5.0;
    };
    type ModernEntry = { gen: number; personIds: string[]; genRow: string; rows: string[]; h: number };
    const entries: ModernEntry[] = [];
    mainIds.forEach((id) => {
      const p = data.people[id];
      if (!p) return;
      const rows = [modernRowHtml(p, data)];
      let h = rowHOf(p);
      p.pei.forEach((sid) => {
        const s = data.people[sid];
        if (!s) return;
        rows.push(modernRowHtml(s, data));
        h += rowHOf(s);
      });
      entries.push({
        gen: p.gen,
        personIds: entryPersonIds(p),
        genRow: `<tr class="zp-modern-gen" data-gen="${p.gen}"><td colspan="3">${esc(shortGenLabel(p.gen))}</td></tr>`,
        rows,
        h,
      });
    });
    const halves: Array<{ rows: string[]; gens: number[]; ids: string[] }> = [];
    let cur: { rows: string[]; gens: number[]; ids: string[]; genSeen: Set<number>; used: number } | null = null;
    const flush = () => {
      if (cur && cur.rows.length) {
        halves.push({ rows: cur.rows, gens: Array.from(new Set(cur.gens)), ids: cur.ids });
      }
      cur = null;
    };
    entries.forEach((e) => {
      if (!cur) cur = { rows: [], gens: [], ids: [], genSeen: new Set<number>(), used: 0 };
      const isNew = !cur.genSeen.has(e.gen);
      const total = (isNew ? GEN_ROW_H : 0) + e.h;
      if (cur.rows.length && cur.used + total > availH) flush();
      if (!cur) cur = { rows: [], gens: [], ids: [], genSeen: new Set<number>(), used: 0 };
      const isNew2 = !cur.genSeen.has(e.gen);
      if (isNew2) {
        cur.rows.push(e.genRow);
        cur.used += GEN_ROW_H;
        cur.genSeen.add(e.gen);
        cur.gens.push(e.gen);
      }
      cur.rows.push(...e.rows);
      cur.ids.push(...e.personIds);
      cur.used += e.h;
    });
    flush();
    if (!halves.length) {
      drafts.push({ html: '<div class="zp-empty">当前代数范围内没有可排版的人员</div>', gens: [], personIds: [] });
    } else halves.forEach((half) => {
      drafts.push({
        html: `<table class="zp-modern-table"><thead><tr><th class="zp-th-rel">关系</th><th class="zp-th-name">姓名</th><th class="zp-th-bio">行传</th></tr></thead><tbody>${half.rows.join('')}</tbody></table>`,
        gens: half.gens,
        personIds: half.ids,
      });
    });
  }

  // 两遍排版：先确定每个人首次出现的正文页码，再回填下划线超链接
  const personPage = new Map<string, number>();
  const personSheet = new Map<string, number>();
  drafts.forEach((draft, i) => {
    const pageNo = Math.floor(i / 2) + 1;
    const sheetIdx = prefixCount + pageNo;
    draft.personIds.forEach((pid) => {
      if (!personPage.has(pid)) personPage.set(pid, pageNo);
      if (!personSheet.has(pid)) personSheet.set(pid, sheetIdx);
    });
  });

  const sheets: PrintSheet[] = [];
  for (let i = 0; i < drafts.length; i += 2) {
    const right = drafts[i];
    const left = drafts[i + 1];
    const pageNo = Math.floor(i / 2) + 1;
    const sheetGens = [...right.gens, ...(left?.gens || [])];
    if (right.raw) {
      // 图式整页（吊线长卷）：不走左右半页外壳，纸张随内容自适应
      sheets.push({
        index: prefixCount + pageNo,
        kind: 'figure',
        size: right.size,
        rightHtml: right.html,
        leftHtml: '',
        headRight: '', headLeft: '',
        head: halfHead(settings, sheetGens),
        spineFoot: foot,
        pageRight: pageNo,
        pageLeft: 0,
      });
      continue;
    }
    const shellOf = (d: HalfDraft | undefined, fallback: string): string => {
      if (!d) return fallback;
      const body = resolveLinks(d.html, personPage, personSheet);
      // 图式页不显示书眉，正文区占满半页
      return d.noHead ? `<div class="zp-body zp-body-fig">${body}</div>` : halfShell(halfHead(settings, d.gens), body);
    };
    sheets.push({
      index: prefixCount + pageNo,
      kind: 'body',
      rightHtml: shellOf(right, ''),
      leftHtml: left ? shellOf(left, '') : '',
      headRight: right.noHead ? '' : halfHead(settings, right.gens),
      headLeft: left && !left.noHead ? halfHead(settings, left.gens) : '',
      head: halfHead(settings, sheetGens),
      spineFoot: foot,
      pageRight: pageNo,
      pageLeft: left ? pageNo : 0,
    });
  }

  const bodySheetCount = sheets.length;
  const prefix: PrintSheet[] = [];
  if (settings.showCover && !isFigStyle) {
    const c = coverHalves(settings);
    prefix.push({
      index: 1, kind: 'cover',
      rightHtml: halfShell('', c.right),
      leftHtml: halfShell('', c.left),
      headRight: '', headLeft: '', head: '',
      spineFoot: '卷首', pageRight: 0, pageLeft: 0,
    });
  }
  if (settings.showToc && !isFigStyle) {
    const t = tocHalves(settings, bodySheetCount, data, personPage, personSheet);
    prefix.push({
      index: prefix.length + 1, kind: 'toc',
      rightHtml: halfShell('目录', t.right),
      leftHtml: halfShell('目录', t.left),
      headRight: '目录', headLeft: '目录', head: '目录',
      spineFoot: '卷首', pageRight: 0, pageLeft: 0,
    });
  }
  return [...prefix, ...sheets].map((s, i) => ({ ...s, index: i + 1 }));
}

/** 生成整套打印 HTML（样式类由 PrintPage.css 提供，@page 尺寸由此处动态注入） */
export function buildPrintDocumentHtml(sheets: PrintSheet[], settings: PrintBookSettings): string {
  const size = sheetSize(settings);
  // 图式（吊线长卷）纸张随内容自适应：用 CSS 命名页给对应 sheet 单独指定 @page 尺寸
  const customSheets = sheets.filter((s) => s.size);
  const pageCss = [
    `@page { size: ${size.w}mm ${size.h}mm; margin: 0; }`,
    ...customSheets.map((s) => `@page zp-fig-${s.index} { size: ${s.size!.w}mm ${s.size!.h}mm; margin: 0; }`),
  ].join('\n');
  const isTongzi = settings.printMode === 'tongzi';
  const halfW = isTongzi ? 'calc(50% - 9mm)' : 'calc(50% - 10mm)';
  const pages = sheets.map((s) => {
    const w = s.size?.w ?? size.w;
    const h = s.size?.h ?? size.h;
    const sheetStyle = `width:${w}mm;height:${h}mm;${s.size ? `page:zp-fig-${s.index};` : ''}`;
    if (s.kind === 'figure') {
      return `
    <section id="zp-sheet-${s.index}" class="zp-sheet zp-kind-figure" style="${sheetStyle}">${s.rightHtml}</section>`;
    }
    const spineLeft = spineHtml(settings, isTongzi ? s.head : s.headLeft, s.spineFoot, isTongzi ? s.pageRight : s.pageLeft, 'inner');
    const spineRight = spineHtml(settings, s.headRight, s.spineFoot, s.pageRight, 'outer');
    return `
    <section id="zp-sheet-${s.index}" class="zp-sheet zp-mode-${settings.printMode} zp-kind-${s.kind}" style="${sheetStyle}">
      <div class="zp-half zp-half-left" style="width:${halfW}">${s.leftHtml}</div>
      ${isTongzi
        ? spineLeft
        : `${spineLeft}<div class="zp-fold-gap" aria-hidden="true"></div>${spineRight}`}
      <div class="zp-half zp-half-right" style="width:${halfW}">${s.rightHtml}</div>
    </section>`;
  }).join('\n');
  return `<style>${pageCss}</style><div class="zp-document">${pages}</div>`;
}
