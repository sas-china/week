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
  sushi: { label: '苏式', desc: '表栏排版：世代黑签占栏领起，一人一栏界行分明，行传跨栏续排（复刻线上样张）' },
  diejii: { label: '牒记', desc: '一人一竖栏：栏顶名讳、行传相续，无栏线无界行，配偶随列' },
  xiandai: { label: '现代', desc: '横排表格：关系／姓名／行传，按行高装页，简明易读' },
  diaoxian: { label: '吊线图', desc: '垂珠长卷：珠式人名竖排，父子以墨线吊连、世代分栏，卷高随谱系自适应（复刻线上样张）' },
  shixi: { label: '世系图', desc: '竖排名·五世一图：圆珠领起、竖排名讳，承上接下连图（复刻线上样张）' },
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

/** ===== 苏式表栏：复刻 zupu 线上样张（世代黑签 + 一人一栏 + 竖排行传 + 跨栏续排） =====
 * 布局参数按样张 --u=1 时的 px 值换算为 mm（1mm ≈ 3.7795px） */
const SUTAB = {
  bioLH: 5.56, // 行传列距 mm（样张 --bio-lh 21px）
  bioFS: 2.91, // 行传字号 mm（样张 --bio-fs 11px）
  headH: 27.5, // 栏头（谱名区）高 mm（样张 --headH 104px）
  nameFS: 6.35, // 谱名字号 mm（24px）
  peiNameFS: 4.2, // 配偶谱名字号 mm（16px）
  tagCols: 2, // 世代签占栏数（样张 tagcol flex-basis = colG×2）
  bioPadB: 2.1, // 行传列向留白 mm（--padB 8px）
};

interface SutabItem {
  /** 世代签（占据 tagCols 栏） */
  tag?: number;
  id?: string;
  /** 行传已排过的列数（跨栏续排偏移） */
  s?: number;
  /** 本半页占用的栏数 */
  span?: number;
  /** 行传总栏数 */
  k?: number;
}

interface SutabHalf {
  items: SutabItem[];
  gens: number[];
  personIds: string[];
}

/** 半页表栏的可用内容区（与 PrintPage.css 的 .zp-half/.zp-head/.zp-body 边距对齐） */
function sutabContent(settings: PrintBookSettings): { w: number; h: number } {
  const size = sheetSize(settings);
  const isTongzi = settings.printMode === 'tongzi';
  // 半页宽 - zp-half 左右 padding 4mm×2 - zp-body padding-right 5mm
  const w = size.w / 2 - (isTongzi ? 9 : 10) - 8 - 5;
  // 页高 - zp-half 上下 padding 5+4mm - 书眉区约 8mm - 栏头高
  const h = size.h - 5 - 4 - 8 - SUTAB.headH;
  return { w, h };
}

/** 每人行传所需栏数：照样张 zt()——字符数×字号/栏高，向上取偶，最少 2 栏 */
function sutabColsOf(id: string, data: PrintData, bioH: number): number {
  const p = data.people[id];
  if (!p) return 2;
  // 引用占位符按「（见X页）」约 4 字计
  const raw = bioHtml(p, data, !p.isSpouse).replace(/@@ZPREF\([^)]+\)@@/g, '@@@@');
  const chars = raw.replace(/<[^>]*>/g, '').length || 4;
  const k = Math.max(2, Math.ceil((chars * SUTAB.bioFS) / bioH - 0.05));
  return k % 2 ? k + 1 : k;
}

/** 表栏分页（照样张 pt()）：世代签占 2 栏领起，一人一栏，放不下时行传跨半页续排 */
function sutabPack(
  entries: string[],
  data: PrintData,
  settings: PrintBookSettings
): { halves: SutabHalf[]; colG: number } {
  const { w: contentW, h: bioH } = sutabContent(settings);
  const N = Math.max(4, 2 * Math.floor(contentW / 2 / SUTAB.bioLH));
  const colG = contentW / N;
  const E = N;
  const halves: SutabHalf[] = [];
  let cur: SutabItem[] = [];
  let used = 0;
  let lastGen = -1;
  let gens: number[] = [];
  let personIds: string[] = [];
  const flush = () => {
    if (!cur.length) return;
    halves.push({ items: cur, gens, personIds });
    cur = [];
    used = 0;
    gens = [];
    personIds = [];
  };
  for (const id of entries) {
    const p = data.people[id];
    if (!p) continue;
    if (p.gen !== lastGen) {
      // 换代：剩余空间放不下世代签（2 栏）则先收页，新页以世代签领起
      if (used + SUTAB.tagCols > E) flush();
      cur.push({ tag: p.gen });
      used += SUTAB.tagCols;
      lastGen = p.gen;
      gens.push(p.gen);
    }
    const k = sutabColsOf(id, data, bioH);
    personIds.push(id);
    let c = 0;
    while (c < k) {
      const rest = E - used;
      if (rest <= 0) {
        flush();
        continue;
      }
      const d = Math.min(k - c, rest);
      cur.push({ id, s: c, span: d, k });
      c += d;
      used += d;
      if (c < k) flush();
    }
  }
  flush();
  return { halves, colG };
}

/** 半页表栏 HTML：世代签 + 各人栏（传统右起，DOM 顺序即右→左阅读序） */
function sutabHalfHtml(half: SutabHalf, colG: number, data: PrintData): string {
  const items = half.items
    .map((it) => {
      if (it.tag != null) {
        return `<div class="zp-tagcol"><div class="zp-tagbox"><span><i>${esc(shortGenLabel(it.tag))}</i></span></div></div>`;
      }
      const p = data.people[it.id!];
      if (!p) return '';
      const w = (it.k! * colG).toFixed(2);
      const left = (-it.s! * colG).toFixed(2);
      const segW = (it.span! * colG).toFixed(2);
      const head =
        it.s === 0
          ? `<div class="zp-phead">${p.label ? `<div class="zp-plabel">${esc(p.label)}</div>` : ''}<div class="zp-pname">${esc(p.name)}</div></div>`
          : '';
      return `<div class="zp-pseg" style="width:${segW}mm"><div class="zp-person${p.isSpouse ? ' is-pei' : ''}" style="width:${w}mm;left:${left}mm">${head}<div class="zp-pbio" style="width:${w}mm"><div class="zp-pbio-in">${bioHtml(p, data, !p.isSpouse)}</div></div></div></div>`;
    })
    .join('');
  return `<div class="zp-sutab" style="--sutab-colG:${colG.toFixed(2)}mm">${items}</div>`;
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

interface DxSize {
  w: number;
  h: number;
  spW: number;
  spH: number;
  spHs: number[];
  spGap: number;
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

/** 珠（pearl）尺寸：优先用 DOM 实测（与线上 Bn() 一致），无 DOM 时按字数估算 */
function dxPearlSizes(data: PrintData, ids: string[], u: number): Record<string, DxSize> {
  const sizeOf = (p: PrintPerson): DxSize => {
    const nameLen = Array.from(p.name).length;
    if (p.isSpouse) {
      // 圆珠：内边距 5px 3px，名 11px
      return {
        w: Math.ceil(6 * u + 11 * u * 1.12),
        h: Math.ceil(10 * u + nameLen * 11 * u * 1.11),
        spW: 0, spH: 0, spHs: [], spGap: Math.round(4 * u),
      };
    }
    return {
      w: Math.ceil(8 * u + 15 * u * 1.12),
      h: Math.ceil(14 * u + nameLen * (15 * u + 15 * u * 0.08)),
      spW: 0, spH: 0, spHs: [], spGap: Math.round(4 * u),
    };
  };
  if (typeof document === 'undefined') {
    const out: Record<string, DxSize> = {};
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
      el.className = `zp-dx-pearl${p.isSpouse ? ' is-sp' : ''}`;
      el.innerHTML = `<div class="zp-dx-n">${esc(p.name)}</div>`;
      probe.appendChild(el);
      els[id] = el;
    });
    document.body.appendChild(probe);
    const out: Record<string, DxSize> = {};
    const measure = (el: HTMLElement) => {
      const r = el.getBoundingClientRect();
      return { w: Math.ceil(r.width), h: Math.ceil(r.height) };
    };
    ids.forEach((id) => {
      const p = data.people[id];
      const size: DxSize = { w: 0, h: 0, spW: 0, spH: 0, spHs: [], spGap: Math.round(4 * u) };
      const m = measure(els[id]);
      size.w = m.w; size.h = m.h;
      if (!p.isSpouse) {
        p.pei.forEach((sid) => {
          const s = data.people[sid];
          if (!s || !els[sid]) return;
          const sm = measure(els[sid]);
          size.spHs.push(sm.h);
          size.spW = Math.max(size.spW, sm.w);
        });
        size.spH = size.spHs.reduce((a, b2) => a + b2, 0) + Math.max(size.spHs.length - 1, 0) * size.spGap;
      }
      out[id] = size;
    });
    probe.remove();
    return out;
  } catch {
    const out: Record<string, DxSize> = {};
    ids.forEach((id) => { out[id] = sizeOf(data.people[id]); });
    return out;
  }
}

/** 垂珠竖向整洁树（复刻线上 zo 的 C(A)）：同深度轮廓碰撞消解，父子居中对齐 */
function dxTidyLayout(
  nodes: Record<string, FigNode>,
  rootId: string,
  gap: number,
  heightOf: (id: string) => number,
  extHeightOf: (id: string) => number
): { yOf: Record<string, number>; treeH: number } {
  const off: Record<string, number> = {};
  const contours: Record<string, Array<{ d: number; l: number; r: number }>> = {};
  const kids = (id: string) => nodes[id].zi.filter((c) => nodes[c]);
  const layout = (id: string): void => {
    const q = kids(id);
    // 先递归布局各子树（与线上 I(j) 一致），再处理自身轮廓
    q.forEach((c) => layout(c));
    if (!q.length) {
      // 轮廓按「有效高度」计（配偶堆叠可能高过本人珠），避免上下邻珠重叠
      contours[id] = [{ d: 0, l: 0, r: extHeightOf(id) }];
      return;
    }
    q.forEach((z, i) => {
      off[z] = i === 0 ? 0 : off[q[i - 1]] + extHeightOf(q[i - 1]) + gap;
    });
    q.forEach((z, i) => {
      let moved = true;
      while (moved) {
        moved = false;
        for (let le = 0; le < i; le++) {
          const a = q[le];
          for (const s1 of contours[a]) {
            for (const s2 of contours[z]) {
              if (s1.d !== s2.d) continue;
              const l1 = off[a] + s1.l;
              const r1 = off[a] + s1.r;
              const l2 = off[z] + s2.l;
              const r2 = off[z] + s2.r;
              if (l2 < r1 + gap && l1 < r2 + gap) {
                off[z] = r1 + gap - s2.l;
                moved = true;
              }
            }
          }
        }
      }
    });
    // 父珠居中于子女跨度
    const first = off[q[0]] + heightOf(q[0]) / 2;
    const last = off[q[q.length - 1]] + heightOf(q[q.length - 1]) / 2;
    const shift = heightOf(id) / 2 - (first + last) / 2;
    q.forEach((z) => { off[z] += shift; });
    // 合并子轮廓（深度以世代差计）
    const merged: Array<{ d: number; l: number; r: number }> = [];
    q.forEach((z) => {
      contours[z].forEach((seg) => {
        const d = seg.d + nodes[z].gen - nodes[id].gen;
        const l = off[z] + seg.l;
        const r = off[z] + seg.r;
        const hit = merged.find((s) => s.d === d);
        if (hit) {
          hit.l = Math.min(hit.l, l);
          hit.r = Math.max(hit.r, r);
        } else merged.push({ d, l, r });
      });
    });
    contours[id] = merged;
  };
  layout(rootId);
  const yOf: Record<string, number> = {};
  const place = (id: string, base: number): void => {
    yOf[id] = base;
    kids(id).forEach((c) => place(c, base + off[c]));
  };
  place(rootId, 0);
  const all = Object.keys(yOf);
  const min = Math.min(...all.map((id) => yOf[id]));
  if (min < 0) all.forEach((id) => { yOf[id] -= min; });
  const treeH = Math.max(...all.map((id) => yOf[id] + extHeightOf(id)));
  return { yOf, treeH };
}

/** 吊线图（垂珠长卷）：单幅自定义宽页 */
function diaoxianFigure(data: PrintData, settings: PrintBookSettings): HalfDraft {
  const u = PAPER_SPECS[settings.paper].w / 210;
  const dxW = Math.max(297, Math.round(settings.dxWidth || 600));
  const MT = 28, MB = 22, ML = 10.5, MR = 10.5; // mm（线上默认页边距）
  let contentH = dxW * ZP_IE - (MT + MB) * ZP_IE;
  const COL_GAP = 34, SPINE_W = 56, SPINE_GAP = 12, TAG_OFF = 24, TAG_W = 26;
  const MIN_GAP = 22, GAP_MIN = 4;

  const { nodes, roots, order } = figForest(data);
  if (!order.length) {
    return { html: '<div class="zp-empty">当前代数范围内没有可排版的人员</div>', gens: [], personIds: [] };
  }
  const spouseIds = Array.from(new Set(order.flatMap((id) => data.people[id].pei || [])))
    .filter((id) => data.people[id]?.isSpouse);
  const sizes = dxPearlSizes(data, [...order, ...spouseIds], u);
  const heightOf = (id: string) => sizes[id].h;
  // 有效高度：本人珠与配偶堆叠取大者（配偶珠纵向居中，会上下越出本人珠范围）
  const extHeightOf = (id: string) => Math.max(sizes[id].h, sizes[id].spH);
  const extW = (id: string) => sizes[id].w + (sizes[id].spW ? 8 + sizes[id].spW : 0);

  // 逐支树布局，再横向并卷（传统右起：第一支最右）
  interface DxTree {
    colX: Record<number, number>;
    colW: Record<number, number>;
    gens: number[];
    w: number;
    left: number;
    yOf: Record<string, number>;
    treeH: number;
  }
  const trees: DxTree[] = [];
  roots.forEach((rootId) => {
    // 纵向间距自 MIN_GAP 收窄至下限；仍超高的树不再压缩——
    // 长卷高度自适应加高（压缩会让珠与珠叠字）
    let gap = MIN_GAP;
    let res = dxTidyLayout(nodes, rootId, gap, heightOf, extHeightOf);
    while (res.treeH > contentH && gap > GAP_MIN) {
      gap = Math.max(GAP_MIN, gap - 2);
      res = dxTidyLayout(nodes, rootId, gap, heightOf, extHeightOf);
    }
    // 同列防撞兜底：轮廓算法只比较同深度轮廓段，跨深度相邻（如堂支隔代相邻）
    // 可能仍叠珠；按世代列自上而下钳位（含配偶堆叠越出部分），长卷随后自适应加高
    const colIds = new Map<number, string[]>();
    Object.keys(res.yOf).forEach((id) => {
      const g = nodes[id].gen;
      const list = colIds.get(g);
      if (list) list.push(id);
      else colIds.set(g, [id]);
    });
    colIds.forEach((ids) => {
      ids.sort((a, b) => res.yOf[a] - res.yOf[b]);
      for (let i = 1; i < ids.length; i++) {
        const ps = sizes[ids[i - 1]];
        const cs = sizes[ids[i]];
        const prevBottom = res.yOf[ids[i - 1]] + Math.max(ps.h, (ps.h + ps.spH) / 2);
        const curTopOffset = Math.min(0, (cs.h - cs.spH) / 2);
        if (res.yOf[ids[i]] + curTopOffset < prevBottom + gap) {
          res.yOf[ids[i]] = prevBottom + gap - curTopOffset;
        }
      }
    });
    {
      let maxY = 0;
      Object.keys(res.yOf).forEach((id) => {
        const s = sizes[id];
        maxY = Math.max(maxY, res.yOf[id] + Math.max(s.h, (s.h + s.spH) / 2));
      });
      res.treeH = maxY;
    }
    const top = Math.max(0, (contentH - res.treeH) / 2);
    const yOf: Record<string, number> = {};
    Object.keys(res.yOf).forEach((id) => { yOf[id] = res.yOf[id] + top; });
    const colW: Record<number, number> = {};
    Object.keys(nodes).forEach((id) => {
      if (!yOf[id] && yOf[id] !== 0) return;
      const g = nodes[id].gen;
      colW[g] = Math.max(colW[g] || 0, extW(id));
    });
    const gens = Object.keys(colW).map(Number).sort((a, b) => a - b);
    const w = gens.reduce((acc, g) => acc + colW[g], 0) + COL_GAP * (gens.length - 1) + TAG_OFF;
    const colX: Record<number, number> = {};
    let cursor = w - TAG_OFF;
    gens.forEach((g) => {
      cursor -= colW[g];
      colX[g] = cursor;
      cursor -= COL_GAP;
    });
    trees.push({ colX, colW, gens, w, left: 0, yOf, treeH: res.treeH });
  });
  // 长卷高度自适应：取各支所需最大高度（不低于所选幅宽）
  const minContentH = dxW * ZP_IE - (MT + MB) * ZP_IE;
  const needContentH = Math.max(minContentH, ...trees.map((t) => t.treeH), 1);
  if (needContentH > contentH) {
    // 中心距以珠心为准，加高后把各支重新垂直居中
    const dCenter = (needContentH - contentH) / 2;
    trees.forEach((t) => {
      Object.keys(t.yOf).forEach((id) => { t.yOf[id] += dCenter; });
    });
    contentH = needContentH;
  }
  // 并卷：rtl，第一支在最右
  const treeSpan = trees.reduce((acc, t) => acc + t.w, 0) + COL_GAP * Math.max(0, trees.length - 1);
  let fromRight = treeSpan;
  trees.forEach((t) => {
    fromRight -= t.w;
    t.left = fromRight;
    fromRight -= COL_GAP;
  });

  const contentW = treeSpan + SPINE_GAP + SPINE_W;
  const totalW = (ML + MR) * ZP_IE + contentW;
  const widthMm = totalW / ZP_IE;
  const heightMm = (contentH + (MT + MB) * ZP_IE) / ZP_IE;
  const size = { w: Math.round(widthMm * 100) / 100, h: Math.round(heightMm * 100) / 100 };

  const lines: string[] = [];
  const dots: Array<{ x: number; y: number }> = [];
  const pearlPos: Record<string, { x: number; y: number }> = {};
  const tagHtmls: string[] = [];
  trees.forEach((t) => {
    const pxOf = (id: string) => t.left + TAG_OFF + t.colX[nodes[id].gen] + t.colW[nodes[id].gen] - sizes[id].w;
    const cyOf = (id: string) => t.yOf[id] + sizes[id].h / 2;
    const spExt = (id: string) => (sizes[id].spW ? 8 + sizes[id].spW : 0);
    const edgeL = (id: string) => pxOf(id) - spExt(id); // rtl：珠左缘（配偶一侧）
    Object.keys(t.yOf).forEach((id) => { pearlPos[id] = { x: pxOf(id), y: t.yOf[id] }; });
    Object.keys(nodes).forEach((id) => {
      if (t.yOf[id] == null) return;
      const kids = nodes[id].zi.filter((c) => t.yOf[c] != null);
      if (!kids.length) return;
      const x1 = pxOf(id);
      const bus = edgeL(id) - COL_GAP / 2;
      lines.push(`M${x1} ${cyOf(id)} H${bus}`);
      dots.push({ x: edgeL(id), y: cyOf(id) });
      const ys = kids.map(cyOf).sort((a, b) => a - b);
      if (ys.length > 1) lines.push(`M${bus} ${ys[0]} V${ys[ys.length - 1]}`);
      kids.forEach((c) => {
        lines.push(`M${bus} ${cyOf(c)} H${pxOf(c) + sizes[c].w}`);
        dots.push({ x: pxOf(c) + sizes[c].w, y: cyOf(c) });
      });
    });
    t.gens.forEach((g) => {
      tagHtmls.push(
        `<div class="zp-dx-tag" style="width:${TAG_W}px;left:${t.left + TAG_OFF + t.colX[g] + t.colW[g] - TAG_W}px;top:10px"><span><i>${esc(shortGenLabel(g))}</i></span></div>`
      );
    });
  });

  const lineColor = 'var(--zp-rule-strong, #5c5246)';
  const pearlsHtml = [...order, ...spouseIds].map((id) => {
    const p = data.people[id];
    const pos = pearlPos[id];
    if (!p || !pos) return '';
    if (p.isSpouse) {
      // 长卷 rtl：配偶珠靠锚点左缘外侧，纵向居中排列
      const anchorPei = (() => {
        for (const pid of order) {
          const pp = data.people[pid];
          if (pp && !pp.isSpouse && pp.pei.includes(id)) return pid;
        }
        return '';
      })();
      const ap = anchorPei ? pearlPos[anchorPei] : null;
      const asz = anchorPei ? sizes[anchorPei] : null;
      const own = sizes[id];
      if (!ap || !asz || !own) return '';
      const idx = data.people[anchorPei].pei.indexOf(id);
      let top = ap.y + (asz.h - asz.spH) / 2;
      for (let i = 0; i < idx; i++) top += asz.spHs[i] + asz.spGap;
      const left = ap.x - (8 + own.w);
      return `<div class="zp-dx-pearl is-sp" style="left:${left.toFixed(2)}px;top:${top.toFixed(2)}px"><div class="zp-dx-n">${esc(p.name)}</div></div>`;
    }
    return `<div class="zp-dx-pearl${p.fu ? '' : ' is-root'}" style="left:${pos.x.toFixed(2)}px;top:${pos.y.toFixed(2)}px"><div class="zp-dx-n">${esc(p.name)}</div></div>`;
  }).join('');

  const b = settings.book;
  const spineHtmlDx = `<div class="zp-dx-spine" style="left:${(treeSpan + SPINE_GAP).toFixed(2)}px">
    ${b.pu ? `<span class="zp-dx-sp-pu">${esc(b.pu)}</span>` : ''}
    ${b.juan ? `<span class="zp-dx-sp-juan">${esc(b.juan)}</span>` : ''}
    ${b.fang ? `<span class="zp-dx-sp-fang">${esc(b.fang)}</span>` : ''}
    ${b.tang ? `<span class="zp-dx-sp-tang">${esc(b.tang)}</span>` : ''}
    <span class="zp-dx-sp-no">卷首</span>
  </div>`;

  const html = `<div class="zp-dx-frame" style="width:${contentW.toFixed(2)}px;height:${contentH.toFixed(2)}px;margin:${(MT * ZP_IE).toFixed(2)}px ${(MR * ZP_IE).toFixed(2)}px ${(MB * ZP_IE).toFixed(2)}px ${(ML * ZP_IE).toFixed(2)}px;--zp-u:${u}">
    <svg class="zp-dx-lines" aria-hidden="true"><path d="${lines.join('')}" fill="none" stroke="${lineColor}" stroke-width="0.9" stroke-linecap="round"/>${dots.map((d) => `<circle cx="${d.x.toFixed(2)}" cy="${d.y.toFixed(2)}" r="1.6" fill="${lineColor}"/>`).join('')}</svg>
    ${pearlsHtml}
    ${spineHtmlDx}
    ${tagHtmls.join('')}
  </div>`;
  return { html, gens: Array.from(new Set(order.map((id) => nodes[id].gen))), personIds: [...order, ...spouseIds], raw: true, size };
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


function diejiiColsHtml(ids: string[], data: PrintData): string {
  const colOf = (p: PrintPerson, colCls: string, headCls: string) => {
    const len = Math.max(3, Array.from(p.name).length);
    return `<div class="zp-diejii-col ${colCls}" style="--zp-name-len:${len}">
      <div class="zp-diejii-head ${headCls}">
        ${p.label ? `<span class="zp-rel">${esc(p.label)}</span>` : ''}
        <span class="zp-name">${esc(p.name)}</span>
      </div>`;
  };
  return ids.map((id) => {
    const p = data.people[id];
    if (!p) return '';
    const main = `${colOf(p, '', '')}
      ${bioColumn(p, data, 'zp-bio-col-diejii')}
    </div>`;
    const spouses = p.pei.map((sid) => data.people[sid]).filter(Boolean)
      .map((s) => `${colOf(s, 'zp-diejii-col-spouse', 'zp-diejii-head-spouse')}
        ${bioColumn(s, data, 'zp-bio-col-spouse', false)}
      </div>`).join('');
    return main + spouses;
  }).join('');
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
    // 苏式表栏：阅读顺序即 data.order（本人→配偶→子女，DFS），配偶条目紧随本人
    const entries = data.order.filter((id) => data.people[id]);
    const { halves, colG } = sutabPack(entries, data, settings);
    if (!halves.length) {
      drafts.push({ html: '<div class="zp-empty">当前代数范围内没有可排版的人员</div>', gens: [], personIds: [] });
    } else {
      halves.forEach((half) => {
        drafts.push({
          html: sutabHalfHtml(half, colG, data),
          gens: half.gens,
          personIds: half.personIds,
        });
      });
    }
  } else if (style === 'diaoxian') {
    // 吊线图（垂珠长卷）：单幅自定义宽页（与线上一致，图形谱不排封面目录）
    drafts.push(diaoxianFigure(data, settings));
  } else if (style === 'shixi') {
    // 世系图（五世一图）：一图一页，承上接下连图
    shixiFigures(data, settings).forEach((d) => drafts.push(d));
  } else if (style === 'diejii') {
    // 按栏宽装页：一人（含配偶各 1 栏）× 20mm，装满半页再换页，避免固定 5 人大片留空
    const COL = 20;
    const maxCols = Math.max(3, Math.floor(halfContentWidth(settings) / COL));
    const groups: string[][] = [];
    let cur: string[] = [];
    let used = 0;
    mainIds.forEach((id) => {
      const p = data.people[id];
      if (!p) return;
      const cols = Math.min(maxCols, 1 + p.pei.length);
      if (cur.length && used + cols > maxCols) {
        groups.push(cur);
        cur = [];
        used = 0;
      }
      cur.push(id);
      used += cols;
    });
    if (cur.length) groups.push(cur);
    if (!groups.length) {
      drafts.push({ html: '<div class="zp-empty">当前代数范围内没有可排版的人员</div>', gens: [], personIds: [] });
    } else groups.forEach((ids) => {
      const personIds = ids.flatMap((id) => entryPersonIds(data.people[id]));
      drafts.push({
        html: `<div class="zp-diejii">${diejiiColsHtml(ids, data)}</div>`,
        gens: ids.map((id) => data.people[id].gen),
        personIds,
      });
    });
  } else if (style === 'xiandai') {
    // 按行高装页：行传按字数折算行数，装满半页再换页，避免固定 5 条大片留空
    const availH = sheetSize(settings).h - 5 - 4 - 8;
    const GEN_ROW_H = 6.8;
    const bioW = halfContentWidth(settings) * 0.68;
    const rowHOf = (p: PrintPerson): number => {
      const chars = bioCharCount(p, data, true);
      const cpl = Math.max(10, Math.floor((bioW - 4) / 3.0));
      const lines = Math.max(1, Math.ceil(chars / cpl));
      return 6.4 + lines * 4.5;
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
