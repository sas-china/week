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
  oushi: { label: '欧式', desc: '一世一横格，大字谱名配竖排行传，世代横带分明' },
  sushi: { label: '苏式', desc: '垂丝世系，父子以朱砂垂丝相连，脉络清晰' },
  diejii: { label: '牒记', desc: '一人一栏，栏顶大字领起、行传竖排多列' },
  xiandai: { label: '现代', desc: '横排表格：关系／姓名／行传，简明易读' },
};

export const PRINT_MODE_INFO: Record<PrintBookSettings['printMode'], { label: string; desc: string }> = {
  tongzi: { label: '筒子页单面', desc: '左右两半共一个版心，打印后中缝对折装订（线装）' },
  duplex: { label: '单页双面', desc: '左右为两页独立版面，各带版心，适合双面打印平装' },
};

export interface PrintSheet {
  index: number;
  kind: 'cover' | 'toc' | 'body';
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

function lifeOf(p: PrintPerson): string {
  if (p.born && p.died) return `${p.born}—${p.died}`;
  if (p.born) return `生于${p.born}年`;
  if (p.died) return `卒于${p.died}年`;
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

interface HalfDraft {
  html: string;
  /** 该半页实际出现的世代 */
  gens: number[];
  /** 该半页出现的人物（用于建立姓名→页码映射） */
  personIds: string[];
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

/** 苏式：垂丝世系，父子以朱砂细线相连，无横格分隔线；每代等宽排布使垂丝精确对齐谱名 */
function sushiBandHtml(bands: Array<{ gen: number; ids: string[] }>, data: PrintData): string {
  const out: string[] = [];
  const xOf = (idx: number, count: number) => 1 - (idx + 0.1) / count;
  bands.forEach((band, i) => {
    const entries = band.ids.map((id) => data.people[id]).filter(Boolean)
      .map((p) => entryHtml(p, data, 'sushi')).join('');
    out.push(`<div class="zp-band zp-band-sushi" data-gen="${band.gen}" style="--zp-cell-count:${band.ids.length}">
      <span class="zp-gen-edge">${esc(shortGenLabel(band.gen))}</span>
      <div class="zp-band-cols">${entries}</div>
    </div>`);
    const next = bands[i + 1];
    if (!next || next.gen !== band.gen + 1) return;
    const paths: string[] = [];
    band.ids.forEach((pid, pi) => {
      const p = data.people[pid];
      if (!p) return;
      p.zi.forEach((cid) => {
        const ci = next.ids.indexOf(cid);
        if (ci < 0) return;
        const px = (xOf(pi, band.ids.length) * 1000).toFixed(1);
        const cx = (xOf(ci, next.ids.length) * 1000).toFixed(1);
        paths.push(`<path d="M ${px} 0 V 5 H ${cx} V 10"/>`);
      });
    });
    if (paths.length) {
      out.push(`<div class="zp-sushi-gap"><svg viewBox="0 0 1000 10" preserveAspectRatio="none" aria-hidden="true">${paths.join('')}</svg></div>`);
    }
  });
  return out.join('');
}

/** 牒记：一人一栏，栏顶大字领起，栏内行传竖排多列；配偶各占一栏紧随其后 */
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
  const prefixCount = (settings.showCover ? 1 : 0) + (settings.showToc ? 1 : 0);
  const drafts: HalfDraft[] = [];

  if (style === 'oushi' || style === 'sushi') {
    // 苏式为每代等宽格，正16开半页较窄，每格只放 1 人，避免「主干＋配偶」溢出压到相邻格与世代签
    const bandSize = style === 'sushi' && sheetSize(settings).w < 205 ? 1 : 2;
    const bands: Array<{ gen: number; ids: string[] }> = [];
    for (let gen = data.minGen; gen <= data.maxGen; gen++) {
      const ids = (data.gens.get(gen) || []).filter((id) => mainIds.includes(id));
      chunk(ids, bandSize).forEach((piece) => bands.push({ gen, ids: piece }));
    }
    if (!bands.length) {
      drafts.push({ html: '<div class="zp-empty">当前代数范围内没有可排版的人员</div>', gens: [], personIds: [] });
    } else {
      chunk(bands, 4).forEach((group) => {
        const gens = Array.from(new Set(group.map((b) => b.gen)));
        const personIds = group.flatMap((b) => b.ids.flatMap((id) => entryPersonIds(data.people[id])));
        const html = style === 'sushi'
          ? sushiBandHtml(group, data)
          : group.map((b) => oushiBandHtml(b.gen, b.ids, data)).join('');
        drafts.push({ html: `<div class="zp-bands">${html}</div>`, gens, personIds });
      });
    }
  } else if (style === 'diejii') {
    const groups = chunk(mainIds, 5);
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
    const entryRows: Array<{ html: string[]; gen: number; personIds: string[] }> = [];
    mainIds.forEach((id) => {
      const p = data.people[id];
      if (!p) return;
      const html = [`<tr class="zp-modern-gen" data-gen="${p.gen}"><td colspan="3">${esc(shortGenLabel(p.gen))}</td></tr>`, modernRowHtml(p, data)];
      const ids = entryPersonIds(p);
      p.pei.forEach((sid) => {
        const s = data.people[sid];
        if (s) html.push(modernRowHtml(s, data));
      });
      entryRows.push({ html, gen: p.gen, personIds: ids });
    });
    if (!entryRows.length) {
      drafts.push({ html: '<div class="zp-empty">当前代数范围内没有可排版的人员</div>', gens: [], personIds: [] });
    } else chunk(entryRows, 5).forEach((group) => {
      drafts.push({
        html: `<table class="zp-modern-table"><thead><tr><th class="zp-th-rel">关系</th><th class="zp-th-name">姓名</th><th class="zp-th-bio">行传</th></tr></thead><tbody>${group.flatMap((r) => r.html).join('')}</tbody></table>`,
        gens: Array.from(new Set(group.map((r) => r.gen))),
        personIds: group.flatMap((r) => r.personIds),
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
    sheets.push({
      index: prefixCount + pageNo,
      kind: 'body',
      rightHtml: halfShell(halfHead(settings, right.gens), resolveLinks(right.html, personPage, personSheet)),
      leftHtml: left ? halfShell(halfHead(settings, left.gens), resolveLinks(left.html, personPage, personSheet)) : '',
      headRight: halfHead(settings, right.gens),
      headLeft: left ? halfHead(settings, left.gens) : '',
      head: halfHead(settings, sheetGens),
      spineFoot: foot,
      pageRight: pageNo,
      pageLeft: left ? pageNo : 0,
    });
  }

  const bodySheetCount = sheets.length;
  const prefix: PrintSheet[] = [];
  if (settings.showCover) {
    const c = coverHalves(settings);
    prefix.push({
      index: 1, kind: 'cover',
      rightHtml: halfShell('', c.right),
      leftHtml: halfShell('', c.left),
      headRight: '', headLeft: '', head: '',
      spineFoot: '卷首', pageRight: 0, pageLeft: 0,
    });
  }
  if (settings.showToc) {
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
  const pageCss = `@page { size: ${size.w}mm ${size.h}mm; margin: 0; }`;
  const sheetStyle = `width:${size.w}mm;height:${size.h}mm;`;
  const isTongzi = settings.printMode === 'tongzi';
  const halfW = isTongzi ? 'calc(50% - 9mm)' : 'calc(50% - 10mm)';
  const pages = sheets.map((s) => {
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
