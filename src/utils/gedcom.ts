// Week — GEDCOM 5.5.1 家谱标准格式导入 / 导出
//
// 导入：解析 .ged（GEDCOM 5.5.1）文件，映射为 Week 的 FamilyProject 人员与关系模型；
// 导出：把 FamilyProject 写成通用的 GEDCOM 5.5.1（UTF-8）文本，可被其他家谱软件读取。

import { v4 as uuidv4 } from 'uuid';
import type {
  ChildRelationType,
  FamilyMeta,
  FamilyProject,
  Gender,
  Person,
  SpouseRelationType,
} from '../types';
import { CURRENT_DATA_VERSION, createAdoptiveGroupId, getAdoptiveGroups } from '../types';

const MONTH_NAMES = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const MONTH_INDEX: Record<string, number> = {
  JAN: 1, FEB: 2, MAR: 3, APR: 4, MAY: 5, JUN: 6,
  JUL: 7, AUG: 8, SEP: 9, OCT: 10, NOV: 11, DEC: 12,
};

/** 常见复姓，用于无斜杠中文姓名的姓 / 名拆分 */
const COMPOUND_SURNAMES = new Set<string>([
  '欧阳', '太史', '端木', '上官', '司马', '东方', '独孤', '南宫', '万俟', '闻人',
  '夏侯', '诸葛', '尉迟', '公羊', '赫连', '澹台', '皇甫', '宗政', '濮阳', '公冶',
  '太叔', '申屠', '公孙', '慕容', '仲孙', '钟离', '长孙', '宇文', '司徒', '鲜于',
  '司空', '闾丘', '子车', '亓官', '司寇', '巫马', '公西', '颛孙', '壤驷', '公良',
  '漆雕', '乐正', '宰父', '谷梁', '拓跋', '夹谷', '轩辕', '令狐', '段干', '百里',
  '呼延', '东郭', '南门', '羊舌', '微生', '公户', '公玉', '公仪', '梁丘', '公仲',
  '公上', '公门', '公山', '公坚', '左丘', '公伯', '西门', '公祖', '第五', '公乘',
  '贯丘', '公皙', '南荣', '东里', '东宫', '仲长', '子书', '子桑', '即墨', '达奚',
]);

// ==================== GEDCOM 文本解码 ====================

/** 把 .ged 文件字节解码为文本：自动识别 BOM / UTF-16 / UTF-8 / GB18030 */
export function decodeGedcomText(bytes: Uint8Array): string {
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return new TextDecoder('utf-8').decode(bytes.subarray(3));
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  }
  // 无 BOM 的 UTF-16：ASCII 字符的高字节为 0
  const sampleLen = Math.min(bytes.length, 400);
  let zeroOdd = 0;
  let zeroEven = 0;
  for (let i = 0; i < sampleLen; i += 2) {
    if (bytes[i] === 0) zeroEven++;
    if (i + 1 < sampleLen && bytes[i + 1] === 0) zeroOdd++;
  }
  const pairs = Math.floor(sampleLen / 2);
  if (pairs > 0 && zeroOdd > pairs * 0.4) return new TextDecoder('utf-16le').decode(bytes);
  if (pairs > 0 && zeroEven > pairs * 0.4) return new TextDecoder('utf-16be').decode(bytes);
  // 无 BOM：优先严格按 UTF-8 解码，失败则按 GB18030（常见于中文旧版家谱软件）
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    try {
      return new TextDecoder('gb18030').decode(bytes);
    } catch {
      return new TextDecoder('utf-8').decode(bytes);
    }
  }
}

// ==================== 行 / 节点解析 ====================

interface GedNode {
  level: number;
  xref?: string;
  tag: string;
  value: string;
  children: GedNode[];
}

function parseGedcomNodes(text: string): GedNode[] {
  const roots: GedNode[] = [];
  const stack: GedNode[] = [];
  const source = text.replace(/^\uFEFF/, '');
  const rawLines = source.split(/\r\n|\n|\r/);

  for (const rawLine of rawLines) {
    if (!rawLine.trim()) continue;
    const match = /^\s*(\d+)\s+(?:(@[^@]+@)\s+)?([A-Za-z0-9_]+)(?:\s(.*))?$/.exec(rawLine);
    if (!match) continue;
    const level = parseInt(match[1], 10);
    const node: GedNode = {
      level,
      xref: match[2] || undefined,
      tag: match[3].toUpperCase(),
      value: (match[4] ?? '').trim(),
      children: [],
    };

    while (stack.length > 0 && stack[stack.length - 1].level >= level) stack.pop();
    if (level === 0) {
      roots.push(node);
      stack.length = 0;
      stack.push(node);
    } else if (stack.length > 0) {
      stack[stack.length - 1].children.push(node);
      stack.push(node);
    } else if (roots.length > 0) {
      // 非法跳级（找不到上级节点）：挂到上一个顶层记录下，避免内容丢失
      const parent = roots[roots.length - 1];
      parent.children.push(node);
      stack.push(parent, node);
    } else {
      roots.push(node);
      stack.push(node);
    }
  }
  return roots;
}

function childNode(node: GedNode | undefined, tag: string): GedNode | undefined {
  return node?.children.find((c) => c.tag === tag);
}

function unescapeAt(value: string): string {
  return value.replace(/@@/g, '@');
}

function escapeAt(value: string): string {
  return value.replace(/@/g, '@@');
}

function singleLine(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
}

/** 取节点文本，自动拼接子级 CONT（换行）/ CONC（续行） */
function collectText(node: GedNode): string {
  let out = unescapeAt(node.value);
  for (const child of node.children) {
    if (child.tag === 'CONT') out += '\n' + unescapeAt(child.value);
    else if (child.tag === 'CONC') out += unescapeAt(child.value);
  }
  return out;
}

// ==================== 日期解析 / 格式化 ====================

function buildSolarDate(year: number, month: number, day: number): string | undefined {
  if (!Number.isFinite(year) || year < 1 || year > 9999) return undefined;
  const m = Number.isFinite(month) && month >= 1 && month <= 12 ? month : 1;
  const isLeap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const monthDays = [31, isLeap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  let d = Number.isFinite(day) && day >= 1 ? day : 1;
  if (d > monthDays[m - 1]) d = monthDays[m - 1];
  return `${String(year).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}T00:00:00`;
}

/** 解析 GEDCOM DATE 值（支持 ABT/BEF/AFT/BET…AND、DD MMM YYYY、ISO、中文日期等） */
export function parseGedcomDate(raw: string): string | undefined {
  if (!raw) return undefined;
  const upper = raw.replace(/\([^)]*\)/g, ' ').toUpperCase().trim();
  if (!upper) return undefined;
  const cleaned = upper
    .replace(/\b(?:ABT|ABOUT|EST|ESTIMATED|CAL|CALCULATED|BEF|BEFORE|AFT|AFTER|FROM|TO|BET|BETWEEN|AND|INT|INTERPRETED)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return undefined;

  // 中文：1990年1月15日
  let m = /(\d{4})\s*年\s*(\d{1,2})\s*月(?:\s*(\d{1,2})\s*[日号])?/.exec(cleaned);
  if (m) return buildSolarDate(+m[1], +m[2], m[3] ? +m[3] : 1);

  // ISO / 点分：1990-01-15、1990/1/15、1990.01.15
  m = /(\d{4})\s*[-/.]\s*(\d{1,2})(?:\s*[-/.]\s*(\d{1,2}))?/.exec(cleaned);
  if (m) return buildSolarDate(+m[1], +m[2], m[3] ? +m[3] : 1);

  // GEDCOM 标准：15 JAN 1990 / JAN 1990 / 15 JAN 1990
  m = /(?:(\d{1,2})\s*)?(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)[A-Z]*\.?\s*(\d{3,4})?/.exec(cleaned);
  if (m && m[3]) return buildSolarDate(+m[3], MONTH_INDEX[m[2]], m[1] ? +m[1] : 1);

  // 数字日期：15/01/1990（按日/月/年）
  m = /(\d{1,2})\s*[-/.]\s*(\d{1,2})\s*[-/.]\s*(\d{4})/.exec(cleaned);
  if (m) return buildSolarDate(+m[3], +m[2], +m[1]);

  // 仅年份
  m = /\b(\d{3,4})\b/.exec(cleaned);
  if (m) return buildSolarDate(+m[1], 1, 1);

  return undefined;
}

function formatGedcomDate(value?: string): string | undefined {
  if (!value) return undefined;
  const iso = parseGedcomDate(value);
  if (!iso) return undefined;
  const year = iso.slice(0, 4);
  const monthIdx = parseInt(iso.slice(5, 7), 10) - 1;
  const day = iso.slice(8, 10);
  if (monthIdx < 0 || monthIdx > 11) return undefined;
  return `${day} ${MONTH_NAMES[monthIdx]} ${year}`;
}

// ==================== 姓名 / 事件提取 ====================

function isCjkText(text: string): boolean {
  return /[\u3400-\u9fff]/.test(text);
}

function splitChineseName(raw: string): { surname: string; givenName: string } {
  const compact = raw.replace(/[\s·•]/g, '');
  if (!compact) return { surname: '', givenName: '' };
  if (compact.length >= 2 && COMPOUND_SURNAMES.has(compact.slice(0, 2))) {
    return { surname: compact.slice(0, 2), givenName: compact.slice(2) };
  }
  return { surname: compact.slice(0, 1), givenName: compact.slice(1) };
}

function parseGedName(nameNode?: GedNode): { surname: string; givenName: string } {
  if (!nameNode) return { surname: '', givenName: '未命名' };
  const raw = singleLine(collectText(nameNode));
  const givnNode = childNode(nameNode, 'GIVN');
  const surnNode = childNode(nameNode, 'SURN');
  let givenName = givnNode ? singleLine(collectText(givnNode)) : '';
  let surname = surnNode ? singleLine(collectText(surnNode)) : '';

  const slash = /^(.*?)\/(.*?)\/(.*)$/.exec(raw);
  if (slash) {
    const givenFromRaw = `${slash[1].trim()} ${slash[3].trim()}`.trim().replace(/\s+/g, ' ');
    if (!surname) surname = slash[2].trim();
    if (!givenName) givenName = givenFromRaw;
  } else if (!givenName && !surname && raw) {
    if (isCjkText(raw)) {
      const split = splitChineseName(raw);
      surname = split.surname;
      givenName = split.givenName;
    } else {
      const tokens = raw.split(/\s+/).filter(Boolean);
      if (tokens.length >= 2) {
        surname = tokens[tokens.length - 1];
        givenName = tokens.slice(0, -1).join(' ');
      } else {
        givenName = tokens[0] || '';
      }
    }
  } else if (!givenName && raw) {
    // 只有 SURN 子标签：从原文里去掉姓氏与斜杠得到名
    givenName = raw.replace(/\//g, ' ').replace(surname, ' ').replace(/\s+/g, ' ').trim();
  }

  if (!surname && !givenName) return { surname: '', givenName: '未命名' };
  return { surname, givenName };
}

function parseSex(raw?: string): Gender | undefined {
  const value = (raw || '').trim().toUpperCase();
  if (value === 'M' || value === 'MALE' || value === '男') return 'male';
  if (value === 'F' || value === 'FEMALE' || value === '女') return 'female';
  return undefined;
}

function eventDate(node?: GedNode): string | undefined {
  const dateNode = childNode(node, 'DATE');
  return dateNode ? parseGedcomDate(collectText(dateNode)) : undefined;
}

function eventPlace(node?: GedNode): string | undefined {
  const placeNode = childNode(node, 'PLAC') || childNode(node, 'ADDR');
  if (!placeNode) return undefined;
  const place = singleLine(collectText(placeNode));
  return place || undefined;
}

// ==================== 导入：GEDCOM → FamilyProject ====================

interface RawIndividual {
  xref: string;
  surname: string;
  givenName: string;
  gender?: Gender;
  birthDate?: string;
  birthPlace?: string;
  deathDate?: string;
  deceased: boolean;
  residencePlace?: string;
  bio?: string;
  famc: Array<{ famId: string; pedi?: string }>;
  fams: string[];
}

interface RawFamily {
  xref: string;
  husb?: string;
  wife?: string;
  children: Array<{ id: string; pedi?: string }>;
  marriageDate?: string;
  hasDivorce: boolean;
  divorceDate?: string;
}

type PediKind = 'birth' | 'adopted' | 'step';

function normalizePedi(pedi?: string): PediKind {
  const value = (pedi || '').trim().toLowerCase();
  if (value === 'adopted' || value === 'foster') return 'adopted';
  if (value === 'step') return 'step';
  return 'birth';
}

export interface GedcomImportOptions {
  /** 家谱名称（默认取文件去掉 .ged 后的名称） */
  familyName?: string;
  /** 姓氏（默认统计人员中最常见的姓氏） */
  surname?: string;
}

export interface GedcomImportResult {
  project: FamilyProject;
  personCount: number;
  familyCount: number;
}

/** 解析 GEDCOM 文本为 Week 家谱工程 */
export function parseGedcomText(text: string, options: GedcomImportOptions = {}): GedcomImportResult {
  const records = parseGedcomNodes(text);
  const noteRecords = new Map<string, GedNode>();
  for (const rec of records) {
    if (rec.xref && rec.tag === 'NOTE') noteRecords.set(rec.xref, rec);
  }

  const noteTextFromNode = (node: GedNode): string => {
    const raw = node.value.trim();
    if (/^@[^@]+@$/.test(raw) && noteRecords.has(raw)) {
      return collectText(noteRecords.get(raw)!).trim();
    }
    return collectText(node).trim();
  };

  // 1) 人员记录
  const rawIndividuals: RawIndividual[] = [];
  const rawByXref = new Map<string, RawIndividual>();
  for (const rec of records) {
    if (rec.tag !== 'INDI' || !rec.xref) continue;
    const { surname, givenName } = parseGedName(childNode(rec, 'NAME'));
    const sexNode = childNode(rec, 'SEX');
    const birtNode = childNode(rec, 'BIRT');
    const deatNode = childNode(rec, 'DEAT');
    const famc: RawIndividual['famc'] = [];
    const fams: string[] = [];
    const notes: string[] = [];
    const resiPlaces: string[] = [];

    for (const sub of rec.children) {
      if (sub.tag === 'FAMC') {
        const famId = sub.value.trim();
        if (!famId) continue;
        const pediNode = childNode(sub, 'PEDI');
        famc.push({ famId, pedi: pediNode ? singleLine(collectText(pediNode)).toLowerCase() : undefined });
      } else if (sub.tag === 'FAMS') {
        const famId = sub.value.trim();
        if (famId) fams.push(famId);
      } else if (sub.tag === 'NOTE') {
        const note = noteTextFromNode(sub);
        if (note) notes.push(note);
      } else if (sub.tag === 'RESI') {
        const place = eventPlace(sub);
        if (place) resiPlaces.push(place);
      }
    }

    const birthDate = eventDate(birtNode);
    const deathDate = eventDate(deatNode);
    const raw: RawIndividual = {
      xref: rec.xref,
      surname,
      givenName,
      gender: sexNode ? parseSex(singleLine(collectText(sexNode))) : undefined,
      birthDate,
      birthPlace: eventPlace(birtNode),
      deathDate,
      deceased: Boolean(deatNode) || Boolean(deathDate),
      residencePlace: resiPlaces[0],
      bio: notes.length > 0 ? notes.join('\n\n') : undefined,
      famc,
      fams,
    };
    rawIndividuals.push(raw);
    rawByXref.set(raw.xref, raw);
  }

  // 2) 家庭记录
  const families = new Map<string, RawFamily>();
  for (const rec of records) {
    if (rec.tag !== 'FAM' || !rec.xref) continue;
    const fam: RawFamily = { xref: rec.xref, children: [], hasDivorce: false };
    for (const sub of rec.children) {
      if (sub.tag === 'HUSB') {
        fam.husb = sub.value.trim() || undefined;
      } else if (sub.tag === 'WIFE') {
        fam.wife = sub.value.trim() || undefined;
      } else if (sub.tag === 'CHIL') {
        const id = sub.value.trim();
        if (id) fam.children.push({ id });
      } else if (sub.tag === 'MARR') {
        fam.marriageDate = eventDate(sub) || fam.marriageDate;
      } else if (sub.tag === 'DIV' || sub.tag === 'DIVF') {
        fam.hasDivorce = true;
        fam.divorceDate = eventDate(sub) || fam.divorceDate;
      }
    }
    families.set(fam.xref, fam);
  }

  if (rawIndividuals.length === 0) {
    throw new Error('未在文件中找到 GEDCOM 人员记录（INDI），请确认是标准的 .ged 家谱文件');
  }

  // 3) 利用家庭记录补全缺失信息
  for (const fam of families.values()) {
    const husb = fam.husb ? rawByXref.get(fam.husb) : undefined;
    const wife = fam.wife ? rawByXref.get(fam.wife) : undefined;
    if (husb && !husb.gender) husb.gender = 'male';
    if (wife && !wife.gender) wife.gender = 'female';
  }
  // 仅有 FAMS 指向时补全配偶槽位
  for (const raw of rawIndividuals) {
    for (const famId of raw.fams) {
      const fam = families.get(famId);
      if (!fam || fam.husb === raw.xref || fam.wife === raw.xref) continue;
      if (!raw.gender) {
        if (!fam.husb && fam.wife) raw.gender = 'male';
        else if (!fam.wife && fam.husb) raw.gender = 'female';
      }
      if (raw.gender === 'female' && !fam.wife) fam.wife = raw.xref;
      else if (raw.gender === 'male' && !fam.husb) fam.husb = raw.xref;
      else if (!fam.husb) fam.husb = raw.xref;
      else if (!fam.wife) fam.wife = raw.xref;
    }
  }
  // 仅有 FAMC 指向时补全子女列表
  for (const raw of rawIndividuals) {
    for (const famc of raw.famc) {
      const fam = families.get(famc.famId);
      if (!fam) continue;
      if (!fam.children.some((c) => c.id === raw.xref)) {
        fam.children.push({ id: raw.xref, pedi: famc.pedi });
      }
    }
  }

  // 4) 生成 Person 对象
  const now = new Date().toISOString();
  const idByXref = new Map<string, string>();
  const personsById: Record<string, Person> = {};
  const personList: Person[] = [];
  for (const raw of rawIndividuals) {
    const id = uuidv4();
    const birthPlace = raw.birthPlace;
    const residencePlace = raw.residencePlace;
    const person: Person = {
      id,
      surname: raw.surname,
      givenName: raw.givenName,
      gender: raw.gender || 'male',
      birthDateSolar: raw.birthDate,
      birthTimePrecision: 'date',
      deathDateSolar: raw.deathDate,
      deathTimePrecision: 'date',
      isAlive: !raw.deceased,
      birthPlace,
      residencePlace,
      birthPlaceMode: birthPlace ? 'custom' : undefined,
      residencePlaceMode: residencePlace ? 'custom' : undefined,
      bio: raw.bio,
      photos: [],
      audioFiles: [],
      videoFiles: [],
      relations: { spouses: [], children: [] },
      isDefaultPerspective: false,
      createdAt: now,
      updatedAt: now,
    };
    idByXref.set(raw.xref, id);
    personsById[id] = person;
    personList.push(person);
  }

  const getPerson = (xref?: string): Person | undefined => {
    if (!xref) return undefined;
    const id = idByXref.get(xref);
    return id ? personsById[id] : undefined;
  };

  const familyList = Array.from(families.values());
  const famParents = (fam: RawFamily): Person[] => {
    const list = [getPerson(fam.husb), getPerson(fam.wife)].filter((p): p is Person => Boolean(p));
    return list.filter((p, index) => list.findIndex((x) => x.id === p.id) === index);
  };

  const childWeight: Record<ChildRelationType, number> = { biological: 3, adopted: 2, step: 1 };
  const addChildEntry = (parent: Person, child: Person, type: ChildRelationType) => {
    const existing = parent.relations.children.find((c) => c.id === child.id);
    if (!existing) parent.relations.children.push({ id: child.id, type });
    else if (childWeight[type] > childWeight[existing.type]) existing.type = type;
  };

  const spouseLink = (a: Person, b: Person, fam: RawFamily) => {
    if (a.id === b.id) return;
    const type: SpouseRelationType = fam.hasDivorce || fam.divorceDate ? 'divorced' : 'married';
    const apply = (from: Person, to: Person) => {
      let rel = from.relations.spouses.find((s) => s.id === to.id);
      if (!rel) {
        rel = { id: to.id, type };
        from.relations.spouses.push(rel);
      } else if (type === 'divorced') {
        rel.type = 'divorced';
      }
      if (fam.marriageDate && !rel.marriageDate) rel.marriageDate = fam.marriageDate;
      if (fam.divorceDate && !rel.divorceDate) rel.divorceDate = fam.divorceDate;
    };
    apply(a, b);
    apply(b, a);
  };

  // 5) 配偶关系
  for (const fam of familyList) {
    const a = getPerson(fam.husb);
    const b = getPerson(fam.wife);
    if (a && b) spouseLink(a, b, fam);
  }

  const pediOf = (fam: RawFamily, childXref: string): PediKind => {
    const raw = rawByXref.get(childXref);
    const famc = raw?.famc.find((f) => f.famId === fam.xref);
    const entry = fam.children.find((c) => c.id === childXref);
    return normalizePedi(famc?.pedi || entry?.pedi);
  };

  // 6) 亲生父母子女关系（优先处理，确保亲生关系压过收养 / 继关系）
  for (const fam of familyList) {
    const parents = famParents(fam);
    if (parents.length === 0) continue;
    const father = parents.find((p) => p.gender === 'male');
    const mother = parents.find((p) => p.gender === 'female');
    for (const childRef of fam.children) {
      const child = getPerson(childRef.id);
      if (!child || parents.some((p) => p.id === child.id)) continue;
      if (pediOf(fam, childRef.id) !== 'birth') continue;
      if (father && (!child.relations.father || child.relations.father === father.id)) {
        child.relations.father = father.id;
        addChildEntry(father, child, 'biological');
      }
      if (mother && (!child.relations.mother || child.relations.mother === mother.id)) {
        child.relations.mother = mother.id;
        addChildEntry(mother, child, 'biological');
      }
    }
  }

  const hasAdoptiveParent = (child: Person, parentId: string): boolean =>
    getAdoptiveGroups(child.relations).some((g) => g.fatherId === parentId || g.motherId === parentId);

  const isExistingParent = (child: Person, parentId: string): boolean => {
    const r = child.relations;
    return (
      r.father === parentId ||
      r.mother === parentId ||
      r.stepFather === parentId ||
      r.stepMother === parentId ||
      hasAdoptiveParent(child, parentId)
    );
  };

  const addAdoptiveParents = (child: Person, parents: Person[]) => {
    if (parents.length === 0) return;
    let fatherSlot: string | undefined;
    let motherSlot: string | undefined;
    if (parents.length === 1) {
      if (parents[0].gender === 'male') fatherSlot = parents[0].id;
      else motherSlot = parents[0].id;
    } else {
      const male = parents.find((p) => p.gender === 'male');
      const female = parents.find((p) => p.gender === 'female');
      if (male && female) {
        fatherSlot = male.id;
        motherSlot = female.id;
      } else {
        fatherSlot = parents[0].id;
        motherSlot = parents[1].id;
      }
    }
    const groups = child.relations.adoptiveParents || (child.relations.adoptiveParents = []);
    const existing = groups.find(
      (g) => (fatherSlot && g.fatherId === fatherSlot) || (motherSlot && g.motherId === motherSlot)
    );
    if (existing) {
      if (fatherSlot && !existing.fatherId) existing.fatherId = fatherSlot;
      if (motherSlot && !existing.motherId) existing.motherId = motherSlot;
    } else {
      groups.push({ id: createAdoptiveGroupId(), fatherId: fatherSlot, motherId: motherSlot });
    }
    for (const parent of parents) addChildEntry(parent, child, 'adopted');
  };

  // 7) 收养 / 继父母子女关系
  for (const fam of familyList) {
    const parents = famParents(fam);
    if (parents.length === 0) continue;
    for (const childRef of fam.children) {
      const child = getPerson(childRef.id);
      if (!child || parents.some((p) => p.id === child.id)) continue;
      const pedi = pediOf(fam, childRef.id);
      if (pedi === 'adopted') {
        const eligible = parents.filter((p) => {
          const isBioSameRole = p.gender === 'male' ? child.relations.father === p.id : child.relations.mother === p.id;
          return !isBioSameRole;
        });
        addAdoptiveParents(child, eligible);
      } else if (pedi === 'step') {
        for (const parent of parents) {
          if (isExistingParent(child, parent.id)) continue;
          if (parent.gender === 'male') {
            if (child.relations.stepFather) continue;
            child.relations.stepFather = parent.id;
          } else {
            if (child.relations.stepMother) continue;
            child.relations.stepMother = parent.id;
          }
          addChildEntry(parent, child, 'step');
        }
      }
    }
  }

  // 8) 默认视角：优先选没有父母、有后代且最早出生的男性
  const rootCandidates = personList.filter((p) => {
    const r = p.relations;
    return !r.father && !r.mother && !r.stepFather && !r.stepMother && getAdoptiveGroups(r).length === 0;
  });
  const perspectivePool = rootCandidates.length > 0 ? rootCandidates.slice() : personList.slice();
  perspectivePool.sort((a, b) => {
    const aHasChild = a.relations.children.length > 0 ? 0 : 1;
    const bHasChild = b.relations.children.length > 0 ? 0 : 1;
    if (aHasChild !== bHasChild) return aHasChild - bHasChild;
    const aLinked = a.relations.spouses.length > 0 ? 0 : 1;
    const bLinked = b.relations.spouses.length > 0 ? 0 : 1;
    if (aLinked !== bLinked) return aLinked - bLinked;
    const aMale = a.gender === 'male' ? 0 : 1;
    const bMale = b.gender === 'male' ? 0 : 1;
    if (aMale !== bMale) return aMale - bMale;
    const aBirth = a.birthDateSolar || '9999-99-99';
    const bBirth = b.birthDateSolar || '9999-99-99';
    if (aBirth !== bBirth) return aBirth < bBirth ? -1 : 1;
    return 0;
  });
  const perspective = perspectivePool[0];
  if (perspective) perspective.isDefaultPerspective = true;

  // 9) 姓氏 / 家谱名称
  const surnameCounts = new Map<string, number>();
  for (const person of personList) {
    const s = person.surname.trim();
    if (s) surnameCounts.set(s, (surnameCounts.get(s) || 0) + 1);
  }
  let surname = options.surname?.trim() || '';
  if (!surname) {
    let best = '';
    let bestCount = 0;
    for (const [s, count] of surnameCounts) {
      if (count > bestCount) {
        best = s;
        bestCount = count;
      }
    }
    surname = best || '家';
  }
  const familyName = options.familyName?.trim() || `${surname}氏-Week`;

  const meta: FamilyMeta = {
    version: CURRENT_DATA_VERSION,
    familyName,
    surname,
    hasPassword: false,
    createdAt: now,
    updatedAt: now,
    ...(perspective ? { defaultPerspectiveId: perspective.id } : {}),
  };

  return {
    project: { meta, persons: personsById },
    personCount: personList.length,
    familyCount: familyList.length,
  };
}

/** 字节流导入入口（网页版 file input 得到 ArrayBuffer 后调用） */
export function importGedcomBytes(bytes: Uint8Array, options: GedcomImportOptions = {}): GedcomImportResult {
  const text = decodeGedcomText(bytes);
  return parseGedcomText(text, options);
}

// ==================== 导出：FamilyProject → GEDCOM ====================

interface FamilyDraft {
  key: string;
  husbandId?: string;
  wifeId?: string;
  children: Map<string, PediKind>;
  marriageDate?: string;
  hasDivorce: boolean;
  divorceDate?: string;
}

const PEDI_WEIGHT: Record<PediKind, number> = { birth: 3, adopted: 2, step: 1 };

function splitGedcomChunks(value: string, maxLen = 200): string[] {
  if (value.length <= maxLen) return [value];
  const chunks: string[] = [];
  for (let i = 0; i < value.length; i += maxLen) chunks.push(value.slice(i, i + maxLen));
  return chunks;
}

function pushNoteLines(out: string[], tag: string, text: string) {
  const sourceLines = text.replace(/\r\n|\r/g, '\n').split('\n');
  let started = false;
  for (const rawLine of sourceLines) {
    const chunks = splitGedcomChunks(escapeAt(rawLine));
    chunks.forEach((chunk, index) => {
      if (!started) {
        out.push(chunk ? `1 ${tag} ${chunk}` : `1 ${tag}`);
        started = true;
      } else if (index === 0) {
        out.push(chunk ? `2 CONT ${chunk}` : '2 CONT');
      } else {
        out.push(chunk ? `2 CONC ${chunk}` : '2 CONC');
      }
    });
  }
}

/** 把家谱工程导出为 GEDCOM 5.5.1 文本（UTF-8，带 BOM，CRLF 换行） */
export function exportProjectToGedcom(project: FamilyProject): string {
  const persons = Object.values(project.persons || {});
  if (persons.length === 0) {
    throw new Error('当前家谱还没有成员，无法导出 GEDCOM 文件');
  }
  const byId: Record<string, Person> = project.persons;
  const personXref = new Map<string, string>();
  persons.forEach((p, index) => personXref.set(p.id, `I${index + 1}`));

  // ---------- 家庭（FAM）归并 ----------
  const familyMap = new Map<string, FamilyDraft>();
  const pairKeyOf = (aId: string, bId: string) => [aId, bId].sort().join('|');

  const pairFamily = (a: Person, b: Person): FamilyDraft => {
    const key = 'couple:' + pairKeyOf(a.id, b.id);
    let fam = familyMap.get(key);
    if (!fam) {
      let husband = a;
      let wife = b;
      if (a.gender === 'female' && b.gender === 'male') {
        husband = b;
        wife = a;
      }
      fam = { key, husbandId: husband.id, wifeId: wife.id, children: new Map(), hasDivorce: false };
      familyMap.set(key, fam);
    }
    return fam;
  };

  const singleFamily = (parent: Person): FamilyDraft => {
    const key = 'single:' + parent.id;
    let fam = familyMap.get(key);
    if (!fam) {
      fam = {
        key,
        ...(parent.gender === 'female' ? { wifeId: parent.id } : { husbandId: parent.id }),
        children: new Map(),
        hasDivorce: false,
      };
      familyMap.set(key, fam);
    }
    return fam;
  };

  const addChildToFamily = (fam: FamilyDraft, childId: string, pedi: PediKind) => {
    const existing = fam.children.get(childId);
    if (!existing || PEDI_WEIGHT[pedi] > PEDI_WEIGHT[existing]) {
      fam.children.set(childId, pedi);
    }
  };

  // 1) 以配偶关系建立夫妻家庭
  for (const person of persons) {
    for (const spouse of person.relations?.spouses || []) {
      const other = spouse?.id ? byId[spouse.id] : undefined;
      if (!other || other.id === person.id) continue;
      const fam = pairFamily(person, other);
      if (spouse.marriageDate && !fam.marriageDate) fam.marriageDate = spouse.marriageDate;
      if (spouse.divorceDate && !fam.divorceDate) fam.divorceDate = spouse.divorceDate;
      if (spouse.type === 'divorced' || spouse.divorceDate) fam.hasDivorce = true;
    }
  }

  // 2) 以子女侧关系为准归入家庭
  const authoritativeChildIds = new Set<string>();
  for (const child of persons) {
    const rel = child.relations || { spouses: [], children: [] };
    const father = rel.father && rel.father !== child.id ? byId[rel.father] : undefined;
    const mother = rel.mother && rel.mother !== child.id ? byId[rel.mother] : undefined;
    const links: Array<{ fam: FamilyDraft; pedi: PediKind }> = [];

    if (father || mother) {
      const fam = father && mother ? pairFamily(father, mother) : singleFamily((father || mother)!);
      links.push({ fam, pedi: 'birth' });
    }
    for (const group of getAdoptiveGroups(rel)) {
      const af = group.fatherId ? byId[group.fatherId] : undefined;
      const am = group.motherId ? byId[group.motherId] : undefined;
      const parents = [af, am].filter((p): p is Person => Boolean(p && p.id !== child.id));
      if (parents.length === 0) continue;
      const fam = parents.length >= 2 ? pairFamily(parents[0], parents[1]) : singleFamily(parents[0]);
      links.push({ fam, pedi: 'adopted' });
    }
    const stepFather = rel.stepFather && rel.stepFather !== child.id ? byId[rel.stepFather] : undefined;
    if (stepFather) {
      const partner = mother && mother.id !== stepFather.id ? mother : undefined;
      const fam = partner ? pairFamily(stepFather, partner) : singleFamily(stepFather);
      links.push({ fam, pedi: 'step' });
    }
    const stepMother = rel.stepMother && rel.stepMother !== child.id ? byId[rel.stepMother] : undefined;
    if (stepMother) {
      const partner = father && father.id !== stepMother.id ? father : undefined;
      const fam = partner ? pairFamily(stepMother, partner) : singleFamily(stepMother);
      links.push({ fam, pedi: 'step' });
    }

    if (links.length > 0) authoritativeChildIds.add(child.id);
    for (const link of links) addChildToFamily(link.fam, child.id, link.pedi);
  }

  // 3) 父母侧 children 列表补缺（子女自身没有任何家庭归属时才使用）
  for (const parent of persons) {
    for (const entry of parent.relations?.children || []) {
      const child = entry?.id ? byId[entry.id] : undefined;
      if (!child || child.id === parent.id) continue;
      if (authoritativeChildIds.has(child.id)) continue;
      const pedi: PediKind = entry.type === 'adopted' ? 'adopted' : entry.type === 'step' ? 'step' : 'birth';
      addChildToFamily(singleFamily(parent), child.id, pedi);
    }
  }

  const familyList = Array.from(familyMap.values());
  const famXref = new Map<string, string>();
  familyList.forEach((fam, index) => famXref.set(fam.key, `F${index + 1}`));

  const famsBySpouse = new Map<string, string[]>();
  const famsByChild = new Map<string, Array<{ xref: string; pedi: PediKind }>>();
  for (const fam of familyList) {
    const xref = famXref.get(fam.key)!;
    for (const pid of [fam.husbandId, fam.wifeId]) {
      if (!pid) continue;
      const list = famsBySpouse.get(pid) || [];
      list.push(xref);
      famsBySpouse.set(pid, list);
    }
    for (const [childId, pedi] of fam.children) {
      const list = famsByChild.get(childId) || [];
      list.push({ xref, pedi });
      famsByChild.set(childId, list);
    }
  }

  // ---------- 输出文本 ----------
  const lines: string[] = [];
  const today = formatGedcomDate(new Date().toISOString()) || '01 JAN 2000';
  lines.push(
    '0 HEAD',
    '1 SOUR WEEK',
    '2 NAME Week',
    '2 VERS 1.0',
    '1 GEDC',
    '2 VERS 5.5.1',
    '2 FORM LINEAGE-LINKED',
    '1 CHAR UTF-8',
    '1 SUBM @U1@',
    `1 DATE ${today}`,
    '0 @U1@ SUBM',
    '1 NAME Week'
  );

  const cleanNamePart = (value?: string) => singleLine(value || '').replace(/\//g, '／');

  const birthSortKey = (id: string) => byId[id]?.birthDateSolar || '9999-99-99';

  for (const person of persons) {
    const xref = personXref.get(person.id)!;
    const surname = cleanNamePart(person.surname);
    const givenName = cleanNamePart(person.givenName);
    lines.push(`0 @${xref}@ INDI`);
    if (surname && givenName) lines.push(`1 NAME ${escapeAt(givenName)} /${escapeAt(surname)}/`);
    else if (surname) lines.push(`1 NAME /${escapeAt(surname)}/`);
    else lines.push(`1 NAME ${escapeAt(givenName || '未命名')}`);
    if (givenName) lines.push(`2 GIVN ${escapeAt(givenName)}`);
    if (surname) lines.push(`2 SURN ${escapeAt(surname)}`);
    lines.push(`1 SEX ${person.gender === 'female' ? 'F' : 'M'}`);

    const birthDate = formatGedcomDate(person.birthDateSolar);
    const birthPlace = singleLine(person.birthPlace || '');
    if (birthDate || birthPlace) {
      lines.push('1 BIRT');
      if (birthDate) lines.push(`2 DATE ${birthDate}`);
      if (birthPlace) lines.push(`2 PLAC ${escapeAt(birthPlace)}`);
    }

    if (!person.isAlive || person.deathDateSolar) {
      const deathDate = formatGedcomDate(person.deathDateSolar);
      lines.push('1 DEAT');
      if (deathDate) lines.push(`2 DATE ${deathDate}`);
    }

    const residence = singleLine(person.residencePlace || '');
    if (residence) {
      lines.push('1 RESI');
      lines.push(`2 PLAC ${escapeAt(residence)}`);
    }

    if (person.bio && person.bio.trim()) {
      pushNoteLines(lines, 'NOTE', person.bio);
    }

    for (const famc of famsByChild.get(person.id) || []) {
      lines.push(`1 FAMC @${famc.xref}@`);
      if (famc.pedi === 'adopted') lines.push('2 PEDI adopted');
      else if (famc.pedi === 'step') lines.push('2 PEDI step');
    }
    for (const fams of famsBySpouse.get(person.id) || []) {
      lines.push(`1 FAMS @${fams}@`);
    }
  }

  for (const fam of familyList) {
    lines.push(`0 @${famXref.get(fam.key)!}@ FAM`);
    if (fam.husbandId && personXref.has(fam.husbandId)) {
      lines.push(`1 HUSB @${personXref.get(fam.husbandId)}@`);
    }
    if (fam.wifeId && personXref.has(fam.wifeId)) {
      lines.push(`1 WIFE @${personXref.get(fam.wifeId)}@`);
    }
    const children = Array.from(fam.children.entries()).sort((a, b) => {
      const ka = birthSortKey(a[0]);
      const kb = birthSortKey(b[0]);
      if (ka === kb) return 0;
      return ka < kb ? -1 : 1;
    });
    for (const [childId] of children) {
      if (personXref.has(childId)) lines.push(`1 CHIL @${personXref.get(childId)}@`);
    }
    const marriageDate = formatGedcomDate(fam.marriageDate);
    if (marriageDate) {
      lines.push('1 MARR');
      lines.push(`2 DATE ${marriageDate}`);
    }
    if (fam.hasDivorce) {
      lines.push('1 DIV');
      const divorceDate = formatGedcomDate(fam.divorceDate);
      if (divorceDate) lines.push(`2 DATE ${divorceDate}`);
    }
  }

  lines.push('0 TRLR');
  return '\uFEFF' + lines.join('\r\n') + '\r\n';
}
