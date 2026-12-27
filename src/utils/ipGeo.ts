// Week — 登录 IP 归属地（同时支持 IPv4 与 IPv6）
//
// 内网 / 本机 / 保留地址在本地直接判定；公网 IP 通过同源 /api/ip-geo
// 查询容器内 ip2region 离线库（IPv4 + IPv6，不向第三方发送 IP），
// 结果按 IP 缓存在 localStorage，避免反复请求。

export type IpKind = 'public' | 'local' | 'private' | 'reserved';

export interface ParsedIp {
  version: 'ipv4' | 'ipv6';
  /** 规范化后的 IP：IPv4 点分十进制或压缩后的 IPv6；IPv4 映射地址会转回 IPv4 */
  normalized: string;
  kind: IpKind;
}

const KIND_LABELS: Record<Exclude<IpKind, 'public'>, string> = {
  local: '本机',
  private: '内网地址',
  reserved: '保留地址',
};

// 缓存 1 分钟：手动更新地址库后最多 1 分钟即可刷新；升 v3 让旧的 30 天缓存立即作废
const CACHE_KEY = 'week_ip_geo_cache_v3';
const CACHE_TTL_MS = 60 * 1000;
// 失败限流 10 秒：容器首次启动解压内置地址库（未挂载 /ipgeo 时每次重建都会发生）可能稍慢，
// 限流太久会让刚打开页面时短暂查不到归属地，且刷新后仍不重试
const FAIL_TTL_MS = 10 * 1000;
const MAX_CACHE_ENTRIES = 500;
const API_TIMEOUT_MS = 25 * 1000;

interface GeoCacheEntry {
  label: string;
  time: number;
}

let geoCache: Record<string, GeoCacheEntry> | null = null;
const inflight = new Map<string, Promise<string>>();
const failedUntil = new Map<string, number>();

function parseIPv4(s: string): number[] | null {
  const parts = s.split('.');
  if (parts.length !== 4) return null;
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (n < 0 || n > 255) return null;
    nums.push(n);
  }
  return nums;
}

function parseIPv6Groups(input: string): number[] | null {
  if (!input.includes(':')) return null;
  let s = input;
  const lastColon = s.lastIndexOf(':');
  const tail = s.slice(lastColon + 1);
  if (tail.includes('.')) {
    const v4 = parseIPv4(tail);
    if (!v4) return null;
    const hi = ((v4[0] << 8) | v4[1]).toString(16);
    const lo = ((v4[2] << 8) | v4[3]).toString(16);
    s = `${s.slice(0, lastColon + 1)}${hi}:${lo}`;
  }
  const parts = s.split('::');
  if (parts.length > 2) return null;
  const parse = (p: string) => (p ? p.split(':') : []);
  const head = parse(parts[0]);
  const rest = parts.length === 2 ? parse(parts[1]) : [];
  const all = head.concat(rest);
  if (!all.every((g) => /^[0-9a-f]{1,4}$/.test(g))) return null;
  let groups: string[];
  if (parts.length === 2) {
    const missing = 8 - all.length;
    if (missing < 1) return null;
    groups = [...head, ...Array<string>(missing).fill('0'), ...rest];
  } else {
    if (all.length !== 8) return null;
    groups = all;
  }
  return groups.map((g) => Number.parseInt(g, 16));
}

function formatIPv6(groups: number[]): string {
  let bestStart = -1;
  let bestLen = 0;
  for (let i = 0; i < 8; ) {
    if (groups[i] !== 0) {
      i++;
      continue;
    }
    let j = i;
    while (j < 8 && groups[j] === 0) j++;
    if (j - i > bestLen && j - i >= 2) {
      bestStart = i;
      bestLen = j - i;
    }
    i = j;
  }
  if (bestLen < 2) return groups.map((x) => x.toString(16)).join(':');
  const left = groups.slice(0, bestStart).map((x) => x.toString(16)).join(':');
  const right = groups.slice(bestStart + bestLen).map((x) => x.toString(16)).join(':');
  return `${left}::${right}`;
}

function classifyIPv4(o: number[]): ParsedIp {
  const [a, b, c] = o;
  let kind: IpKind = 'public';
  if (a === 127) {
    kind = 'local';
  } else if (
    a === 10 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 169 && b === 254) ||
    (a === 100 && b >= 64 && b <= 127)
  ) {
    kind = 'private';
  } else if (
    a === 0 ||
    a >= 224 ||
    (a === 192 && b === 0 && (c === 0 || c === 2)) ||
    (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
    (a === 203 && b === 0 && c === 113)
  ) {
    kind = 'reserved';
  }
  return { version: 'ipv4', normalized: o.join('.'), kind };
}

function classifyIPv6(g: number[]): ParsedIp {
  const normalized = formatIPv6(g);
  let kind: IpKind = 'public';
  if (g.every((x) => x === 0) || (g.slice(0, 7).every((x) => x === 0) && g[7] === 1)) {
    kind = 'local';
  } else if (
    (g[0] & 0xffc0) === 0xfe80 ||
    (g[0] & 0xffc0) === 0xfec0 ||
    (g[0] & 0xfe00) === 0xfc00
  ) {
    kind = 'private';
  } else if ((g[0] & 0xff00) === 0xff00 || (g[0] === 0x2001 && g[1] === 0x0db8)) {
    kind = 'reserved';
  }
  return { version: 'ipv6', normalized, kind };
}

/** 解析 IPv4 / IPv6（兼容方括号、端口、%zone 与 IPv4 映射地址），非法返回 null */
export function parseIp(raw: string): ParsedIp | null {
  let s = raw.trim();
  if (!s || s === '未知') return null;
  if (
    s.length >= 2 &&
    ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'")))
  ) {
    s = s.slice(1, -1).trim();
  }
  if (!s) return null;
  if (s.startsWith('[')) {
    const end = s.indexOf(']');
    if (end > 0) s = s.slice(1, end);
  } else {
    const withPort = s.match(/^(\d{1,3}(?:\.\d{1,3}){3}):\d+$/);
    if (withPort) s = withPort[1];
  }
  const zone = s.indexOf('%');
  if (zone >= 0) s = s.slice(0, zone);
  s = s.toLowerCase();
  if (!s) return null;

  const v4 = parseIPv4(s);
  if (v4) return classifyIPv4(v4);
  if (!s.includes(':')) return null;
  let groups = parseIPv6Groups(s);
  if (!groups) {
    // 部分反向代理会把 IPv6 写成未加方括号的「地址:端口」，整体解析失败时再尝试去掉末尾端口
    const withPort = s.match(/^(.+):(\d{1,5})$/);
    const port = withPort ? Number(withPort[2]) : 0;
    if (!withPort || !withPort[1].includes(':') || port < 1 || port > 65535) return null;
    groups = parseIPv6Groups(withPort[1]);
    if (!groups) return null;
  }
  if (groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff) {
    const mapped = [groups[6] >> 8, groups[6] & 0xff, groups[7] >> 8, groups[7] & 0xff];
    return classifyIPv4(mapped);
  }
  return classifyIPv6(groups);
}

/** 规范化 IP 字符串（用于日志记录与缓存键），非法返回空字符串 */
export function normalizeIp(raw: string): string {
  return parseIp(raw)?.normalized ?? '';
}

function loadCache(): Record<string, GeoCacheEntry> {
  if (geoCache) return geoCache;
  const next: Record<string, GeoCacheEntry> = {};
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(CACHE_KEY) : null;
    if (raw) {
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === 'object') {
        for (const [ip, value] of Object.entries(parsed as Record<string, unknown>)) {
          if (!value || typeof value !== 'object') continue;
          const entry = value as Record<string, unknown>;
          if (typeof entry.label === 'string' && typeof entry.time === 'number') {
            next[ip] = { label: entry.label, time: entry.time };
          }
        }
      }
    }
  } catch {
    // 本地缓存损坏或不可用时忽略，重新查询即可
  }
  geoCache = next;
  return next;
}

function saveCacheEntry(ip: string, label: string): void {
  const cache = loadCache();
  cache[ip] = { label, time: Date.now() };
  try {
    const kept = Object.entries(cache)
      .sort((a, b) => b[1].time - a[1].time)
      .slice(0, MAX_CACHE_ENTRIES);
    geoCache = Object.fromEntries(kept);
    localStorage.setItem(CACHE_KEY, JSON.stringify(geoCache));
  } catch {
    // 写入失败时保留内存缓存
  }
}

function readCachedLabel(ip: string): string {
  const cache = loadCache();
  const entry = cache[ip];
  if (!entry) return '';
  if (Date.now() - entry.time > CACHE_TTL_MS) {
    delete cache[ip];
    return '';
  }
  return entry.label;
}

async function fetchGeoLabel(ip: string): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), API_TIMEOUT_MS);
  try {
    const res = await fetch(`/api/ip-geo?ip=${encodeURIComponent(ip)}`, {
      signal: controller.signal,
      cache: 'no-store',
    });
    if (!res.ok) return '';
    const data = (await res.json()) as { label?: unknown };
    return typeof data?.label === 'string' ? data.label.trim() : '';
  } catch {
    return '';
  } finally {
    clearTimeout(timer);
  }
}

/** 同步读取已缓存 / 可本地判定的归属地，未命中返回空字符串 */
export function getIpLocationLabel(ip: string): string {
  const parsed = parseIp(ip);
  if (!parsed) return '';
  if (parsed.kind !== 'public') return KIND_LABELS[parsed.kind];
  return readCachedLabel(parsed.normalized);
}

/** 查询 IP 归属地，内网地址直接返回本地标注，失败返回空字符串 */
export function resolveIpLocation(ip: string): Promise<string> {
  const parsed = parseIp(ip);
  if (!parsed) return Promise.resolve('');
  if (parsed.kind !== 'public') return Promise.resolve(KIND_LABELS[parsed.kind]);
  const key = parsed.normalized;
  const cached = readCachedLabel(key);
  if (cached) return Promise.resolve(cached);
  const failedAt = failedUntil.get(key);
  if (failedAt && Date.now() < failedAt) return Promise.resolve('');
  const running = inflight.get(key);
  if (running) return running;

  const task = fetchGeoLabel(key)
    .then((label) => {
      if (label) {
        failedUntil.delete(key);
        saveCacheEntry(key, label);
      } else {
        failedUntil.set(key, Date.now() + FAIL_TTL_MS);
      }
      return label;
    })
    .finally(() => {
      inflight.delete(key);
    });
  inflight.set(key, task);
  return task;
}
