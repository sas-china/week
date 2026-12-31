// 谱脉 — 古籍书册排版渲染（宣纸、版心鱼尾、朱砂索引）
// 五种版式沿用上游 zhousai20/week bookExport 的结构与类名：
//   欧式（横行体 eu-row）· 苏式（垂丝图 sz-tree）· 宝塔式（pg-row）· 牒记式（dj-item）· 现代式（md-card）
// 内容取自 PrintData（世代范围过滤、谱名、农历生卒、行传），外观由 PrintPage.css
// 的 .zp-book-flow 区块按宣纸墨色调色，与族谱排版的五种 PDF 版式一一对应。
//
// 输出可打印的整页 HTML：每个 .zp-sheet 对应一张物理纸（@page 精确尺寸），
// 屏幕预览与浏览器打印（window.print / 另存为 PDF）共用同一份 DOM，所见即所得。

import type { PrintBookSettings, PrintData, PrintPerson } from './printAdapter';

export const PAPER_SPECS: Record<PrintBookSettings['paper'], { label: string; w: number; h: number }> = {
  a4: { label: 'A4（210 × 297 mm）', w: 210, h: 297 },
  d16k: { label: '大16开（210 × 285 mm）', w: 210, h: 285 },
  z16k: { label: '正16开（195 × 270 mm）', w: 195, h: 270 },
};

export const PRINT_STYLE_INFO: Record<PrintBookSettings['style'], { label: string; desc: string }> = {
  oushi: { label: '欧式', desc: '横行体世系：一世一行，同辈横向排开，世代脉络一目了然' },
  sushi: { label: '苏式', desc: '垂丝图：自上而下逐层悬挂，父子以竖线相连，长幼有序' },
  pagoda: { label: '宝塔式', desc: '塔形世系：始祖居顶，后代逐世居中展开，形似宝塔' },
  diejii: { label: '牒记式', desc: '牒记文体：以文字记述每人生平、婚配与子嗣' },
  xiandai: { label: '现代式', desc: '档案卡片：按世分节陈列成员信息，简洁易读' },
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

/** 目录与序（竖排谱序，横排世代目录，人名带下划线可点击跳转） */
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

/** 半页正文可用宽度（与 .zp-half/.zp-body 边距对齐） */
function halfContentWidth(settings: PrintBookSettings): number {
  const size = sheetSize(settings);
  const isTongzi = settings.printMode === 'tongzi';
  return size.w / 2 - (isTongzi ? 9 : 10) - 8 - 5;
}

/** ===== 上游五种版式（bookExport）的古籍化渲染 =====
 * 结构与类名与 bookExport.ts 的 RENDER_CSS 一致（chip / eu-row / sz-tree / pg-row /
 * dj-item / md-card），内容取自 PrintData；按块估算高度装半页，
 * 右缘世代黑签标出各世代段首（垂丝树节点自带世代标注，不加签）。 */

const PX = 96 / 25.4; // mm → px（96dpi，与浏览器渲染一致）

interface FlowBlock {
  html: string;
  /** 估算高度 px */
  h: number;
  gen: number;
  ids: string[];
}

/** 半页正文尺寸（px）：扣除半页上下内边距、书眉与右缘签轨 */
function bookBox(settings: PrintBookSettings): { w: number; h: number } {
  const paper = PAPER_SPECS[settings.paper];
  const w = (halfContentWidth(settings) - 11) * PX; // 11mm：右缘世代签轨
  const h = (paper.h - 5 - 4 - 8) * PX;
  return { w: Math.max(160, w), h: Math.max(400, h) };
}

/** 成员配偶注（「配 王氏」/「适 张某某」，与上游 spouseText 一致） */
function spouseLineOf(p: PrintPerson, data: PrintData): string {
  const names = p.pei
    .map((sid) => data.people[sid])
    .filter((s): s is PrintPerson => !!s)
    .map((s) => `${p.gender === 'female' ? '适' : '配'} ${s.name}`);
  return names.join(' · ');
}

/** 上游 renderChip：姓名大字 + 生卒小字 + 配偶注 */
function chipHtml(p: PrintPerson, data: PrintData): string {
  const life = lifeOf(p);
  const spouseLine = spouseLineOf(p, data);
  return `<span class="chip ${p.gender === 'female' ? 'chip-f' : 'chip-m'}">` +
    `<span class="chip-name">${esc(p.label ? p.label + ' ' : '')}${esc(p.name)}</span>` +
    (life ? `<span class="chip-life">${esc(life)}</span>` : '') +
    (spouseLine ? `<span class="chip-spouse">${esc(spouseLine)}</span>` : '') +
    `</span>`;
}

/** 贪心装半页：块不可拆，装满换页；记录各世代段首 y 供右缘黑签定位 */
function packHalves(
  blocks: FlowBlock[],
  box: { w: number; h: number },
  withTags: boolean
): Array<{ html: string; gens: number[]; ids: string[] }> {
  const halves: Array<{ html: string; gens: number[]; ids: string[] }> = [];
  let cur: { parts: string[]; h: number; gens: number[]; ids: string[]; tagSpots: Array<{ gen: number; y: number }> } | null = null;
  const flush = () => {
    if (!cur || !cur.parts.length) {
      cur = null;
      return;
    }
    const tagsHtml = withTags
      ? cur.tagSpots.map((t) => `<div class="zp-bk-tag" style="top:${t.y.toFixed(0)}px"><span><i>${esc(shortGenLabel(t.gen))}</i></span></div>`).join('')
      : '';
    halves.push({ html: cur.parts.join('') + tagsHtml, gens: cur.gens, ids: cur.ids });
    cur = null;
  };
  for (const b of blocks) {
    if (!cur) cur = { parts: [], h: 0, gens: [], ids: [], tagSpots: [] };
    if (cur.parts.length && cur.h + b.h > box.h) {
      flush();
      cur = { parts: [], h: 0, gens: [], ids: [], tagSpots: [] };
    }
    const firstOfGen = !cur.gens.includes(b.gen);
    if (firstOfGen && withTags) cur.tagSpots.push({ gen: b.gen, y: cur.h });
    cur.parts.push(b.html);
    cur.h += b.h;
    if (firstOfGen) cur.gens.push(b.gen);
    cur.ids.push(...b.ids);
  }
  flush();
  return halves;
}

/** 章首标题块（与上游 chapter-title 结构一致） */
function chapterBlock(style: PrintBookSettings['style'], data: PrintData): FlowBlock {
  const label = PRINT_STYLE_INFO[style].label;
  const small: Record<PrintBookSettings['style'], string> = {
    oushi: '欧式 · 横行体',
    sushi: '苏式 · 垂丝图',
    pagoda: '宝塔式',
    diejii: '牒记式 · 世系录',
    xiandai: '现代式 · 成员档案',
  };
  const html = `<div class="bk-chapter"><h2 class="chapter-title">${esc(label)}世系 <small>${esc(small[style])} · 共 ${data.memberCount} 人</small></h2></div>`;
  return { html, h: 110, gen: data.minGen, ids: [] };
}

/** 欧式（横行体）：一世一行，同辈自左向右排开 */
function oushiBlocks(data: PrintData, box: { w: number; h: number }): FlowBlock[] {
  const blocks: FlowBlock[] = [];
  const chipW = 124; // 单 chip 估算宽 px
  const chipH = 64;
  for (let gen = data.minGen; gen <= data.maxGen; gen++) {
    const ids = (data.gens.get(gen) || []).filter((id) => !data.people[id]?.isSpouse);
    if (!ids.length) continue;
    const chips: string[] = [];
    const chipIds: string[] = [];
    ids.forEach((id) => {
      const p = data.people[id];
      chips.push(chipHtml(p, data));
      chipIds.push(id, ...p.pei);
      p.pei.forEach((sid) => {
        const s = data.people[sid];
        if (s?.isSpouse) chips.push(chipHtml(s, data));
      });
    });
    const perRow = Math.max(1, Math.floor(box.w / chipW));
    const rows = Math.ceil(chips.length / perRow);
    blocks.push({
      html: `<div class="eu-row" data-gen="${gen}"><span class="eu-gen">${esc(shortGenLabel(gen))}</span><div class="eu-members">${chips.join('')}</div></div>`,
      h: 26 + rows * chipH,
      gen,
      ids: chipIds,
    });
  }
  return blocks;
}

/** 苏式（垂丝图）：嵌套层级，父子以竖线相连 */
function sushiBlocks(data: PrintData): FlowBlock[] {
  const blocks: FlowBlock[] = [];
  const nodeH = 34;
  const renderBranch = (id: string, gen: number): { html: string; nodes: number; ids: string[] } => {
    const p = data.people[id];
    if (!p) return { html: '', nodes: 0, ids: [] };
    const life = lifeOf(p);
    const spouseLine = spouseLineOf(p, data);
    const kids = p.zi
      .map((cid) => data.people[cid])
      .filter((c): c is PrintPerson => !!c && c.gen === gen + 1)
      .map((c) => renderBranch(c.id, c.gen));
    const childBlock = kids.some((k) => k.html) ? `<ul>${kids.map((k) => k.html).join('')}</ul>` : '';
    const nodes = 1 + kids.reduce((s, k) => s + k.nodes, 0);
    const ids = [id, ...p.pei, ...kids.flatMap((k) => k.ids)];
    return {
      html: `<li><div class="sz-node"><span class="sz-gen">${esc(shortGenLabel(gen))}</span><span class="sz-name">${esc(p.label ? p.label + ' ' : '')}${esc(p.name)}</span>${life ? `<span class="sz-life">${esc(life)}</span>` : ''}${spouseLine ? `<span class="sz-spouse">${esc(spouseLine)}</span>` : ''}</div>${childBlock}</li>`,
      nodes,
      ids,
    };
  };
  for (let gen = data.minGen; gen <= data.maxGen; gen++) {
    const rootIds = (data.gens.get(gen) || []).filter((id) => {
      const p = data.people[id];
      return p && !p.isSpouse && (!p.fu || !data.people[p.fu] || data.people[p.fu].gen < data.minGen);
    });
    rootIds.forEach((id) => {
      const br = renderBranch(id, gen);
      if (!br.html) return;
      blocks.push({
        html: `<div class="sz-branch"><ul class="sz-tree">${br.html}</ul></div>`,
        h: 10 + br.nodes * nodeH,
        gen,
        ids: br.ids,
      });
    });
  }
  return blocks;
}

/** 宝塔式：始祖居顶，后代逐世居中展开 */
function pagodaBlocks(data: PrintData, box: { w: number; h: number }): FlowBlock[] {
  const blocks: FlowBlock[] = [];
  const chipW = 124;
  const chipH = 64;
  for (let gen = data.minGen; gen <= data.maxGen; gen++) {
    const ids = (data.gens.get(gen) || []).filter((id) => !data.people[id]?.isSpouse);
    if (!ids.length) continue;
    const chips: string[] = [];
    const chipIds: string[] = [];
    ids.forEach((id) => {
      const p = data.people[id];
      chips.push(chipHtml(p, data));
      chipIds.push(id, ...p.pei);
      p.pei.forEach((sid) => {
        const s = data.people[sid];
        if (s?.isSpouse) chips.push(chipHtml(s, data));
      });
    });
    const perRow = Math.max(1, Math.floor((box.w * 0.9) / chipW));
    const rows = Math.ceil(chips.length / perRow);
    blocks.push({
      html: `${gen > data.minGen ? '<div class="pg-link" aria-hidden="true"></div>' : ''}<div class="pg-row" data-gen="${gen}"><span class="pg-gen">${esc(shortGenLabel(gen))}</span><div class="pg-members">${chips.join('')}</div></div>`,
      h: (gen > data.minGen ? 18 : 0) + 10 + rows * chipH,
      gen,
      ids: chipIds,
    });
  }
  return blocks;
}

/** 牒记式：以文字记述每人生平、婚配与子嗣（按世分块，块内条目分小组防超高） */
function diejiiBlocks(data: PrintData, box: { w: number; h: number }): FlowBlock[] {
  const blocks: FlowBlock[] = [];
  const cpl = Math.max(10, Math.floor((box.w - 28) / 15.2)); // 每行字数（13.5px 宋体 + 字距）
  for (let gen = data.minGen; gen <= data.maxGen; gen++) {
    const ids = (data.gens.get(gen) || []).filter((id) => !data.people[id]?.isSpouse);
    if (!ids.length) continue;
    type Item = { html: string; h: number; ids: string[] };
    const items: Item[] = ids.map((id) => {
      const p = data.people[id];
      const life = lifeOf(p);
      const place = p.place ? `，居${esc(p.place)}` : '';
      const spouses = p.pei.map((sid) => data.people[sid]).filter((s): s is PrintPerson => !!s);
      const spousePart = spouses.length
        ? `，${spouses.map((s) => `${p.gender === 'female' ? '适' : '配'} ${esc(s.name)}`).join('，')}`
        : '';
      const childNames = p.zi.map((cid) => data.people[cid]).filter((c): c is PrintPerson => !!c).map((c) => esc(c.name));
      const childPart = childNames.length ? `，子女：${childNames.join('、')}` : '';
      const bioRaw = p.bio ? esc(p.bio).replace(/[。．.]+\s*$/, '') : '';
      const bio = bioRaw ? `。${bioRaw}` : '';
      const tail = bioRaw ? '' : '。';
      const text = `${life ? `，${esc(life)}` : ''}${place}${spousePart}${childPart}${bio}${tail}`;
      const lines = Math.max(1, Math.ceil((text.length + 2) / cpl));
      return {
        html: `<p class="dj-item"><b>${esc(p.label ? p.label + ' ' : '')}${esc(p.name)}</b>${text}</p>`,
        h: lines * 23 + 10,
        ids: [id, ...p.pei],
      };
    });
    // 条目分组：每组高度不超过半页一半，世代标题与首组同页
    const groups: Item[][] = [];
    let cur: Item[] = [];
    let curH = 0;
    const groupCap = box.h / 2 - 40;
    items.forEach((it) => {
      if (cur.length && curH + it.h > groupCap) {
        groups.push(cur);
        cur = [];
        curH = 0;
      }
      cur.push(it);
      curH += it.h;
    });
    if (cur.length) groups.push(cur);
    groups.forEach((g, gi) => {
      blocks.push({
        html: `${gi === 0 ? `<div class="dj-gen-block"><h3 class="dj-gen-title">${esc(shortGenLabel(gen))}</h3>` : '<div class="dj-gen-block">'}${g.map((it) => it.html).join('')}</div>`,
        h: (gi === 0 ? 40 : 8) + g.reduce((s, it) => s + it.h, 0),
        gen,
        ids: g.flatMap((it) => it.ids),
      });
    });
  }
  return blocks;
}

/** 现代式：按世分节的成员档案卡片 */
function xiandaiBlocks(data: PrintData, box: { w: number; h: number }): FlowBlock[] {
  const blocks: FlowBlock[] = [];
  const cardW = 214;
  const cardH = 104;
  for (let gen = data.minGen; gen <= data.maxGen; gen++) {
    const ids = (data.gens.get(gen) || []).filter((id) => !data.people[id]?.isSpouse);
    if (!ids.length) continue;
    const cards = ids.map((id) => {
      const p = data.people[id];
      const life = lifeOf(p);
      const spouseLine = spouseLineOf(p, data);
      const childNames = p.zi.map((cid) => data.people[cid]).filter((c): c is PrintPerson => !!c).map((c) => esc(c.name));
      return `<div class="md-card">
  <div class="md-name">${esc(p.label ? p.label + ' ' : '')}${esc(p.name)}<span class="md-sex">${p.gender === 'female' ? '女' : '男'}</span></div>
  ${life ? `<div class="md-line">${esc(life)}</div>` : ''}
  ${spouseLine ? `<div class="md-line">${esc(spouseLine)}</div>` : ''}
  ${p.place ? `<div class="md-line">居 ${esc(p.place)}</div>` : ''}
  ${childNames.length ? `<div class="md-line md-children">子女：${childNames.join('、')}</div>` : ''}
</div>`;
    });
    // 卡片分组：按每行可容卡片数分块，防止单块超高
    const perRow = Math.max(1, Math.floor(box.w / cardW));
    const perGroup = Math.max(1, perRow * 4);
    for (let i = 0; i < cards.length; i += perGroup) {
      const slice = cards.slice(i, i + perGroup);
      const idSlice = ids.slice(i, i + perGroup).flatMap((id) => [id, ...data.people[id].pei]);
      const rows = Math.ceil(slice.length / perRow);
      blocks.push({
        html: `${i === 0 ? `<div class="md-gen"><h3 class="md-gen-title">${esc(shortGenLabel(gen))}</h3>` : '<div class="md-gen">'}<div class="md-grid">${slice.join('')}</div></div>`,
        h: (i === 0 ? 34 : 8) + rows * (cardH + 10),
        gen,
        ids: idSlice,
      });
    }
  }
  return blocks;
}

/** 生成所有书页（封面 + 目录 + 正文），页码按传统右→左顺序 */
export function buildPrintSheets(data: PrintData, settings: PrintBookSettings): PrintSheet[] {
  const foot = settings.book.juan || '卷一';
  const style = settings.style;
  const prefixCount = (settings.showCover ? 1 : 0) + (settings.showToc ? 1 : 0);
  const box = bookBox(settings);
  const drafts: Array<{ html: string; gens: number[]; personIds: string[] }> = [];

  const pack = (blocks: FlowBlock[], withTags: boolean) => {
    const all = [chapterBlock(style, data), ...blocks];
    const halves = packHalves(all, box, withTags);
    if (!halves.length) {
      drafts.push({ html: '<div class="zp-empty">当前代数范围内没有可排版的人员</div>', gens: [], personIds: [] });
    } else {
      halves.forEach((hf) => {
        drafts.push({ html: `<div class="zp-book-flow">${hf.html}</div>`, gens: hf.gens, personIds: hf.ids });
      });
    }
  };

  if (style === 'oushi') {
    pack(oushiBlocks(data, box), false);
  } else if (style === 'sushi') {
    pack(sushiBlocks(data), false);
  } else if (style === 'pagoda') {
    pack(pagodaBlocks(data, box), false);
  } else if (style === 'diejii') {
    pack(diejiiBlocks(data, box), true);
  } else {
    pack(xiandaiBlocks(data, box), true);
  }

  // 两遍排版：先确定每个人首次出现的正文页码，再供目录回填页码链接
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
    const shellOf = (d: { html: string; gens: number[] } | undefined): string =>
      d ? halfShell(halfHead(settings, d.gens), d.html) : '';
    sheets.push({
      index: prefixCount + pageNo,
      kind: 'body',
      rightHtml: shellOf(right),
      leftHtml: shellOf(left),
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
  const isTongzi = settings.printMode === 'tongzi';
  const halfW = isTongzi ? 'calc(50% - 9mm)' : 'calc(50% - 10mm)';
  const pages = sheets.map((s) => `
    <section id="zp-sheet-${s.index}" class="zp-sheet zp-mode-${settings.printMode} zp-kind-${s.kind}" style="width:${size.w}mm;height:${size.h}mm">
      <div class="zp-half zp-half-left" style="width:${halfW}">${s.leftHtml}</div>
      ${isTongzi
        ? spineHtml(settings, s.head, s.spineFoot, s.pageRight, 'inner')
        : `${spineHtml(settings, s.headLeft, s.spineFoot, s.pageLeft, 'inner')}<div class="zp-fold-gap" aria-hidden="true"></div>${spineHtml(settings, s.headRight, s.spineFoot, s.pageRight, 'outer')}`}
      <div class="zp-half zp-half-right" style="width:${halfW}">${s.rightHtml}</div>
    </section>`).join('\n');
  return `<style>${pageCss}</style><div class="zp-document">${pages}</div>`;
}
