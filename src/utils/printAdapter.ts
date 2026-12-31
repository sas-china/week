// 谱脉 — 古籍排版打印数据适配层（参照 jiapu / ZPPaiBan 的 setData 契约）
//
// 把 week 的 FamilyProject 转换为书页排版所需的 { people, order, gens } 结构：
//   - 世代由父系链推导（含养父兜底），配偶与锚点同世
//   - 长幼序取 meta.siblingOrder（同辈手写排序）→ 出生日期 → 建档时间
//   - 配偶以婚次标注「元配 / 继配 / 配」，女儿可开关
//   - 行传为「起首 + 履历 + 生卒 + 籍贯」的顺叙文本，纯函数，不改动原档案

import type { FamilyProject, Gender, Person, FamilyMeta, LunarDate } from '../types';
import { getAdoptiveFathers } from '../types';
import { getFullName, solarToLunar } from './index';
import { compareSiblings } from './siblingOrder';

const CN_DIGITS = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九'];

/** 传统中文序数（1→一，10→十，12→十二，21→二十一） */
function chineseNum(num: number): string {
  if (num <= 0) return '一';
  if (num < 10) return CN_DIGITS[num];
  if (num < 20) return `十${num === 10 ? '' : CN_DIGITS[num - 10]}`;
  if (num < 100) return `${CN_DIGITS[Math.floor(num / 10)]}十${num % 10 ? CN_DIGITS[num % 10] : ''}`;
  return String(num);
}

/** 年份逐位转汉字（1963 → 一九六三） */
function cnYearText(year: number): string {
  return String(year).split('').map((d) => CN_DIGITS[Number(d)] ?? d).join('');
}

// 农历月/日传统叫法（谱面用）
const LN_MONTHS = ['', '正', '二', '三', '四', '五', '六', '七', '八', '九', '十', '冬', '腊'];
const LN_DAYS = [
  '', '初一', '初二', '初三', '初四', '初五', '初六', '初七', '初八', '初九', '初十',
  '十一', '十二', '十三', '十四', '十五', '十六', '十七', '十八', '十九', '二十',
  '廿一', '廿二', '廿三', '廿四', '廿五', '廿六', '廿七', '廿八', '廿九', '三十',
];

function lunarDateText(l: LunarDate): string {
  const m = `${l.isLeap ? '闰' : ''}${LN_MONTHS[l.month] || l.month}月`;
  const d = LN_DAYS[l.day] || String(l.day);
  return `${cnYearText(l.year)}年${m}${d}`;
}

/** 谱面日期统一取农历：优先档案中已录入的农历，其次由公历换算；仅知年份时只书年 */
function datePartOf(person: Person, kind: 'birth' | 'death'): string {
  const lunar = kind === 'birth' ? person.birthDateLunar : person.deathDateLunar;
  const solar = kind === 'birth' ? person.birthDateSolar : person.deathDateSolar;
  if (lunar && lunar.year) return lunarDateText(lunar);
  if (solar) {
    // 仅年份（无月日）时不做换算，避免默认成正月初一
    if (/^\d{4}$/.test(solar.trim()) || !/-\d{1,2}/.test(solar.trim())) {
      const y = yearOf(solar);
      return y ? `${cnYearText(Number(y))}年` : '';
    }
    const conv = solarToLunar(solar);
    if (conv) return lunarDateText(conv);
    const y = yearOf(solar);
    return y ? `${cnYearText(Number(y))}年` : '';
  }
  return '';
}

export interface PrintOptions {
  startGen: number;
  rangeCount: number | 'all';
  includeDaughters: boolean;
  includePlaceholders: boolean;
}

export interface PrintPerson {
  id: string;
  /** 谱名（谱面大字） */
  name: string;
  /** 身份标签：始祖 / 长子 / 次子 / 长女 / 配 / 元配 / 继配 */
  label: string;
  gen: number;
  gender: Gender;
  born: string;
  died: string;
  /** 籍贯或居住地（谱面小字） */
  place: string;
  /** 行传叙事文本 */
  bio: string;
  /** 是否以外来配偶身份入谱（不单独占主干序列） */
  isSpouse: boolean;
  fu?: string;
  mu?: string;
  pei: string[];
  zi: string[];
}

export interface PrintData {
  people: Record<string, PrintPerson>;
  /** 阅读顺序：DFS 根序 + 配偶随夫 */
  order: string[];
  /** 按世代分组的主干人员（不含外来配偶） */
  gens: Map<number, string[]>;
  minGen: number;
  maxGen: number;
  memberCount: number;
  genRange: [number, number];
}

export function printGenLabel(gen: number): string {
  return `第${chineseNum(gen)}世`;
}

const yearOf = (date?: string): string => {
  if (!date) return '';
  const m = date.match(/^(\d{4})/);
  return m ? m[1] : '';
};

const normText = (text?: string): string =>
  String(text || '')
    .trim()
    .replace(/\s*\n\s*/g, '。')
    .replace(/[ \t]+/g, ' ')
    .replace(/。+/g, '。')
    .replace(/^。|。$/g, '');

function endSentence(s: string): string {
  return s && !/[。；;.!?]$/.test(s) ? `${s}。` : s;
}

/** 从父母链推导世代（防环）；无父母者为第 1 世，配偶随锚点同世 */
function buildGenerationMap(persons: Record<string, Person>): Map<string, number> {
  const cache = new Map<string, number>();
  const parentOf = (id: string): string | undefined => {
    const p = persons[id];
    if (!p) return undefined;
    if (p.relations.father && persons[p.relations.father]) return p.relations.father;
    const adoptive = getAdoptiveFathers(p.relations).find((fid) => persons[fid]);
    if (adoptive) return adoptive;
    if (p.relations.mother && persons[p.relations.mother]) return p.relations.mother;
    return undefined;
  };

  const resolve = (id: string, stack: Set<string>): number => {
    if (cache.has(id)) return cache.get(id)!;
    if (stack.has(id)) return 1;
    stack.add(id);
    const parent = parentOf(id);
    const gen = parent ? resolve(parent, stack) + 1 : 1;
    stack.delete(id);
    cache.set(id, gen);
    return gen;
  };

  Object.keys(persons).forEach((id) => resolve(id, new Set()));
  // 外来配偶常无父母记录：与锚点同世，避免被误算作第 1 世
  for (let pass = 0; pass < 3; pass++) {
    let changed = false;
    for (const [id, p] of Object.entries(persons)) {
      if (parentOf(id)) continue;
      const self = cache.get(id) || 1;
      for (const sp of p.relations.spouses || []) {
        const spGen = cache.get(sp.id);
        if (spGen && spGen !== self) {
          const spHasParent = !!parentOf(sp.id);
          if (spHasParent || spGen > self) {
            cache.set(id, spGen);
            changed = true;
            break;
          }
        }
      }
    }
    if (!changed) break;
  }
  return cache;
}

/** 找出以某人为锚点的配偶（婚次决定「元配 / 继配 / 配」） */
function spouseLabelOf(orderType: string | undefined, total: number, idx: number): string {
  if (total <= 1) return '配';
  if (orderType === 'first' || idx === 0) return '元配';
  if (orderType === 'second') return '继配';
  if (orderType === 'third') return '三配';
  return '侧室';
}

function childLabelOf(gender: Gender, rank: number, total: number): string {
  if (gender === 'female') return rank === 1 && total === 1 ? '长女' : `${chineseNum(rank)}女`;
  if (total === 1 || rank === 1) return '长子';
  if (rank === total) return '幼子';
  return `${chineseNum(rank)}子`;
}

/** 行传（参照 jiapu bioText.js 乙·时序顺叙；week 无字/号/葬地字段，故据实省略） */
function buildBio(
  person: Person,
  persons: Record<string, Person>,
  spouses: PrintPerson[],
  isDaughter: boolean
): string {
  const name = getFullName(person.surname, person.givenName) || '未详';
  const head = isDaughter && person.relations.father && persons[person.relations.father]
    ? `${getFullName(persons[person.relations.father].surname, persons[person.relations.father].givenName)}之女，`
    : `${name}，`;

  const parts: string[] = [];
  const bio = normText(person.bio);
  if (bio) parts.push(endSentence(bio));

  // 谱面生卒统一用农历（一九六三年正月初八）
  const born = datePartOf(person, 'birth');
  const died = datePartOf(person, 'death');
  if (born && died) parts.push(`生于${born}，卒于${died}。`);
  else if (born) parts.push(`生于${born}。`);
  else if (died) parts.push(`卒于${died}。`);

  const place = person.birthPlace || person.residencePlace || '';
  if (place) parts.push(endSentence(`${place}人`));

  const marriage = spouses.map((s) => `${s.label}${s.name}`).join('，');
  if (marriage && person.gender === 'male') parts.push(endSentence(marriage));

  return head + parts.join('');
}

export function buildPrintData(project: FamilyProject, options: PrintOptions): PrintData {
  const allPersons = project.persons;
  const genMap = buildGenerationMap(allPersons);
  const siblingOrder = project.meta.siblingOrder || {};

  // 1. 过滤占位成员
  const kept = new Set<string>();
  for (const [id, p] of Object.entries(allPersons)) {
    if (!options.includePlaceholders && p.isAutoGenerated) continue;
    kept.add(id);
  }

  const maxGenRaw = Math.max(1, ...Array.from(kept).map((id) => genMap.get(id) || 1));
  const endGen = options.rangeCount === 'all'
    ? maxGenRaw
    : Math.min(maxGenRaw, options.startGen + Math.max(1, options.rangeCount) - 1);

  // 2. 按后代范围过滤主干人员（配偶随后按锚点决定；女儿按开关决定）
  const isChildOfSomeone = (id: string) => {
    const p = allPersons[id];
    if (!p) return false;
    return !!(p.relations.father || p.relations.mother || getAdoptiveFathers(p.relations).length > 0);
  };

  const spousesOf = new Map<string, Array<{ id: string; label: string }>>();
  for (const [id, p] of Object.entries(allPersons)) {
    if (!kept.has(id)) continue;
    for (const sp of p.relations.spouses || []) {
      if (!kept.has(sp.id) || !allPersons[sp.id]) continue;
      const list = spousesOf.get(id) || [];
      if (!list.some((x) => x.id === sp.id)) {
        list.push({ id: sp.id, label: spouseLabelOf(sp.orderType, (p.relations.spouses || []).length, list.length) });
      }
      spousesOf.set(id, list);
    }
  }
  // week 的配偶关系是双向的（夫与妻各自在 spouses 里列出对方），
  // 所以不能把所有出现在 spouses 中的人一概视为「外来配偶」，
  // 否则有配偶的本族男性也会被误判并被排除出世代表。
  // 判定规则：有父母记录者必为本族成员；双方都无父母时，通常男方是始祖、女方嫁入。
  const outsiderOf = new Map<string, string>();
  for (const [id, p] of Object.entries(allPersons)) {
    if (!kept.has(id)) continue;
    for (const sp of p.relations.spouses || []) {
      if (!kept.has(sp.id) || !allPersons[sp.id]) continue;
      const other = allPersons[sp.id];
      const aHasParents = isChildOfSomeone(id);
      const bHasParents = isChildOfSomeone(sp.id);
      let outsider = '';
      let anchor = '';
      if (aHasParents && !bHasParents) {
        outsider = sp.id; anchor = id;
      } else if (!aHasParents && bHasParents) {
        outsider = id; anchor = sp.id;
      } else if (!aHasParents && !bHasParents) {
        if (p.gender === 'male' && other.gender !== 'male') {
          outsider = sp.id; anchor = id;
        } else if (other.gender === 'male' && p.gender !== 'male') {
          outsider = id; anchor = sp.id;
        } else if (p.gender === 'female' && other.gender !== 'female') {
          outsider = id; anchor = sp.id;
        } else if (other.gender === 'female' && p.gender !== 'female') {
          outsider = sp.id; anchor = id;
        }
      }
      if (outsider && anchor && !outsiderOf.has(outsider)) outsiderOf.set(outsider, anchor);
    }
  }
  const wifeAnchor = new Set<string>(outsiderOf.keys());

  const mainIds = new Set<string>();
  for (const id of kept) {
    const p = allPersons[id];
    const gen = genMap.get(id) || 1;
    if (gen < options.startGen || gen > endGen) continue;
    const isDaughter = p.gender === 'female' && isChildOfSomeone(id) && !wifeAnchor.has(id);
    if (isDaughter && !options.includeDaughters) continue;
    mainIds.add(id);
  }
  // 配偶随锚点保留
  const anchorIds = new Set(mainIds);
  spousesOf.forEach((list, anchorId) => {
    if (!anchorIds.has(anchorId)) return;
    list.forEach((s) => mainIds.add(s.id));
  });

  // 3. 子女列表：以父亲为主、兼顾母亲；按同辈排序，仅保留入谱者
  const childrenOf = (id: string): string[] => {
    const p = allPersons[id];
    if (!p) return [];
    const ids = new Set<string>();
    (p.relations.children || []).forEach((c) => ids.add(c.id));
    (p.relations.spouses || []).forEach((sp) => {
      (allPersons[sp.id]?.relations.children || []).forEach((c) => ids.add(c.id));
    });
    return Array.from(ids)
      .filter((cid) => mainIds.has(cid) && cid !== id)
      .sort((a, b) => compareSiblings(allPersons[a], allPersons[b], siblingOrder));
  };

  // 4. 计算身份标签：兄弟组内按长幼序编号
  const labelOf = new Map<string, string>();
  const brotherGroups = new Map<string, string[]>();
  for (const id of mainIds) {
    const p = allPersons[id];
    const father = p.relations.father || getAdoptiveFathers(p.relations)[0] || '';
    const key = `${father || 'root'}|${p.gender}`;
    const list = brotherGroups.get(key) || [];
    list.push(id);
    brotherGroups.set(key, list);
  }
  brotherGroups.forEach((list, key) => {
    const sorted = list.sort((a, b) => compareSiblings(allPersons[a], allPersons[b], siblingOrder));
    const gender = allPersons[sorted[0]]?.gender || 'male';
    const isRoot = key.startsWith('root|');
    sorted.forEach((id, idx) => {
      labelOf.set(id, isRoot && gender === 'male' && sorted.length === 1
        ? '始祖'
        : childLabelOf(gender, idx + 1, sorted.length));
    });
  });
  // 只给「外来配偶」覆盖配偶称谓，避免把本族男性（始祖/长子）覆盖成「配」
  spousesOf.forEach((list, anchorId) => {
    if (!mainIds.has(anchorId)) return;
    list.forEach((s) => {
      if (wifeAnchor.has(s.id)) labelOf.set(s.id, s.label);
    });
  });

  // 5. 组装 PrintPerson
  const people: Record<string, PrintPerson> = {};
  for (const id of mainIds) {
    const p = allPersons[id];
    const gen = genMap.get(id) || 1;
    const spList = spousesOf.get(id) || [];
    const isSpouse = wifeAnchor.has(id);
    const children = isSpouse ? [] : childrenOf(id);
    const isDaughter = p.gender === 'female' && isChildOfSomeone(id) && !isSpouse;
    const spousePersons = spList.map((s) => people[s.id]).filter(Boolean);
    people[id] = {
      id,
      name: getFullName(p.surname, p.givenName) || '未详',
      label: labelOf.get(id) || (isSpouse ? '配' : ''),
      gen,
      gender: p.gender,
      born: yearOf(p.birthDateSolar),
      died: yearOf(p.deathDateSolar),
      place: p.birthPlace || p.residencePlace || '',
      bio: buildBio(p, allPersons, spousePersons, isDaughter),
      isSpouse,
      fu: p.relations.father && mainIds.has(p.relations.father) ? p.relations.father : undefined,
      mu: p.relations.mother && mainIds.has(p.relations.mother) ? p.relations.mother : undefined,
      pei: spList.map((s) => s.id).filter((sid) => mainIds.has(sid)),
      zi: children,
    };
  }

  // 6. 世代分栏：直接按推导出的世代汇总所有本族主干成员（不依赖 DFS 可达性，
  //    这样即使父子链断裂或存在多位始祖，每一代也不会漏排）
  const gens = new Map<number, string[]>();
  for (const id of mainIds) {
    if (people[id].isSpouse) continue;
    const list = gens.get(people[id].gen) || [];
    list.push(id);
    gens.set(people[id].gen, list);
  }

  // 7. DFS 阅读顺序 + 配偶随夫
  const order: string[] = [];
  const visited = new Set<string>();
  const emit = (id: string) => {
    if (visited.has(id) || !people[id]) return;
    visited.add(id);
    order.push(id);
    const item = people[id];
    item.pei.forEach((sid) => emit(sid));
    item.zi.forEach((cid) => emit(cid));
  };

  const roots = Array.from(mainIds)
    .filter((id) => !people[id].isSpouse && !people[id].fu && !people[id].mu)
    .sort((a, b) => compareSiblings(allPersons[a], allPersons[b], siblingOrder));
  roots.forEach((id) => emit(id));
  // 兜底：父链断裂或成环的孤立成员各自成根
  Array.from(mainIds)
    .filter((id) => !people[id].isSpouse && !visited.has(id))
    .sort((a, b) => (people[a].gen - people[b].gen) || compareSiblings(allPersons[a], allPersons[b], siblingOrder))
    .forEach((id) => emit(id));
  Array.from(mainIds).forEach((id) => emit(id));

  gens.forEach((list) => list.sort((a, b) => compareSiblings(allPersons[a], allPersons[b], siblingOrder)));

  return {
    people,
    order,
    gens,
    minGen: options.startGen,
    maxGen: endGen,
    memberCount: mainIds.size,
    genRange: [options.startGen, endGen],
  };
}

/** 书页设置：不写入家谱档案，仅保存在本机浏览器 */
export interface PrintBookSettings {
  style: 'oushi' | 'sushi' | 'pagoda' | 'diejii' | 'xiandai';
  paper: 'a4' | 'd16k' | 'z16k';
  printMode: 'tongzi' | 'duplex';
  /** 吊线图长卷幅宽（mm，297 起步） */
  dxWidth: number;
  showCover: boolean;
  showToc: boolean;
  startGen: number;
  rangeCount: number | 'all';
  includeDaughters: boolean;
  includePlaceholders: boolean;
  book: {
    pu: string;
    juan: string;
    fang: string;
    tang: string;
    year: string;
    author: string;
  };
  preface: string;
}

export function defaultPrintSettings(meta?: Partial<FamilyMeta>): PrintBookSettings {
  return {
    style: 'oushi',
    paper: 'a4',
    printMode: 'tongzi',
    dxWidth: 600,
    showCover: true,
    showToc: true,
    startGen: 1,
    rangeCount: 'all',
    includeDaughters: true,
    includePlaceholders: false,
    book: {
      pu: meta?.familyName || `${meta?.surname || ''}氏宗谱`,
      juan: '卷一',
      fang: '',
      tang: '',
      year: String(new Date().getFullYear()),
      author: '',
    },
    preface: meta?.description || '',
  };
}

const PRINT_SETTINGS_KEY = 'week_print_book_settings_v1';

export function loadPrintSettings(meta?: Partial<FamilyMeta>): PrintBookSettings {
  const base = defaultPrintSettings(meta);
  try {
    const raw = localStorage.getItem(PRINT_SETTINGS_KEY);
    if (!raw) return base;
    const saved = JSON.parse(raw) as Partial<PrintBookSettings>;
    // 与族谱排版的五种 PDF 版式对齐；旧版式（吊线图/世系图）已下线，自动迁移到苏式
    const validStyles: PrintBookSettings['style'][] = ['oushi', 'sushi', 'pagoda', 'diejii', 'xiandai'];
    const rawStyle = saved.style as string | undefined;
    const savedStyle = rawStyle === 'diaoxian' || rawStyle === 'shixi' ? ('sushi' as const) : rawStyle as PrintBookSettings['style'] | undefined;
    return {
      ...base,
      ...saved,
      // 旧版本保存的图谱类版式已下线，回落到默认版式
      style: savedStyle && validStyles.includes(savedStyle) ? savedStyle : base.style,
      book: { ...base.book, ...saved.book },
    };
  } catch {
    return base;
  }
}

export function savePrintSettings(settings: PrintBookSettings): void {
  try {
    localStorage.setItem(PRINT_SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // 隐私模式或存储满时静默忽略，不影响当次打印
  }
}
