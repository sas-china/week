// 日志 IP 归属地（可选在线查询）：
// 归属地数据源由服务端按部署变量 YRJ_IP_GEO_ONLINE_URL 决定，项目本身不内置任何第三方服务；
// 部署者留空该变量时，服务端返回 enabled:false，前端维持「仅显示登录 IP」的原有行为，
// 不发任何额外请求，也不会把 IP 发给任何第三方。

const CACHE_KEY = 'week_ip_geo_label_cache_v1';
// 归属地变化极慢，成功结果缓存 30 天（localStorage 持久保存，重启/刷新都不再重复查询）
const CACHE_TTL_MS = 30 * 24 * 3600 * 1000;
const FAIL_TTL_MS = 60 * 1000; // 失败/空结果短时限流，避免渲染时反复打接口
const MAX_CACHE_ENTRIES = 2000;
const API_TIMEOUT_MS = 8000;

type CacheShape = Record<string, { label: string; expires: number }>;

let disabled = false;

function readCache(): CacheShape {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as CacheShape;
    if (!parsed || typeof parsed !== 'object') return {};
    const now = Date.now();
    const fresh: CacheShape = {};
    for (const [ip, entry] of Object.entries(parsed)) {
      if (entry && typeof entry.label === 'string' && typeof entry.expires === 'number' && entry.expires > now) {
        fresh[ip] = entry;
      }
    }
    return fresh;
  } catch {
    return {};
  }
}

function writeCache(cache: CacheShape) {
  try {
    const keys = Object.keys(cache);
    if (keys.length > MAX_CACHE_ENTRIES) {
      for (const key of keys.slice(0, keys.length - MAX_CACHE_ENTRIES)) delete cache[key];
    }
    localStorage.setItem(CACHE_KEY, JSON.stringify(cache));
  } catch {
    // 存储空间不足等场景静默忽略，不影响正常展示
  }
}

/** 内网/回环/保留地址不做归属地查询（服务端也会拦截，这里提前省一次请求） */
export function isPrivateIp(rawIp: string): boolean {
  const ip = rawIp.trim().replace(/^\[|\](:\d+)?$|%\w+$/g, '').toLowerCase();
  if (!ip) return true;
  const v4 = ip.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    if (a === 0 || a === 10 || a === 127 || a >= 224) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }
  if (ip === '::' || ip === '::1') return true;
  if (ip.startsWith('fe8') || ip.startsWith('fe9') || ip.startsWith('fea') || ip.startsWith('feb')) return true;
  if (ip.startsWith('fc') || ip.startsWith('fd')) return true;
  if (ip.startsWith('ff')) return true;
  if (ip.startsWith('2001:db8:')) return true;
  return false;
}

/** 查询日志 IP 的归属地：服务端未启用时返回空串并记住「已停用」，后续不再发请求 */
export async function getIpGeoLabel(rawIp: string): Promise<string> {
  const ip = rawIp.trim();
  if (!ip || disabled) return '';
  const cache = readCache();
  const hit = cache[ip];
  if (hit) return hit.label;
  if (isPrivateIp(ip)) return '';
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), API_TIMEOUT_MS);
    let res: Response;
    try {
      res = await fetch(`/api/ip-geo?ip=${encodeURIComponent(ip)}`, {
        cache: 'no-store',
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }
    const data = (await res.json()) as { label?: unknown; enabled?: unknown };
    if (data && data.enabled === false) {
      disabled = true;
      return '';
    }
    const label = typeof data?.label === 'string' ? data.label.trim() : '';
    cache[ip] = { label, expires: Date.now() + (label ? CACHE_TTL_MS : FAIL_TTL_MS) };
    writeCache(cache);
    return label;
  } catch {
    cache[ip] = { label: '', expires: Date.now() + FAIL_TTL_MS };
    writeCache(cache);
    return '';
  }
}
