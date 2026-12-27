// 谱脉 — 服务器档案的文本加密信封
//
// 只加密档案里的文本数据（project.yrp / history/v-*.yrp / logs.json），
// 媒体文件仍是明文（浏览器要流式播放、容器内 ffmpeg 转码都要读原文件）。
//
// 信封结构 v2（60 字节头 + 密钥包裹 + AES-256-GCM 密文）：
//   [0..8)    MAGIC   "WEEKENV\0"
//   [8..12)   version u32 LE（1 = 旧格式，2 = 双钥匙格式）
//   [12..16)  iterations u32 LE（PBKDF2 轮数，随信封保存，改轮数不影响旧档案）
//   [16..48)  salt（32 字节）
//   [48..60)  iv（12 字节，用于密文本体）
//   [60..64)  blobA 长度 u32 LE
//   [..)      blobA = ivA(12) || GCM(PBKDF2(口令, salt), DEK)
//   [..)      blobB 长度 u32 LE（0 表示没有恢复代码）
//   [..)      blobB = ivB(12) || GCM(PBKDF2(恢复代码, salt), DEK)
//   [..)      密文本体 = GCM(DEK, iv)
//
// 也就是：每个文件一把随机 DEK，密文本体只认 DEK；口令与恢复代码各包裹一份 DEK。
// 口令丢了可以用恢复代码解开同一把 DEK，档案不用重建。
//
// 头部带 salt/iv，所以「是否设了口令」这类信息不必留在密文之外——meta 本身
// 就在被加密的 project.yrp 里。口令对错由 GCM 认证标签直接判定：解不开就是错。

import { gcmDecryptRaw, gcmEncryptRaw, yrjDecryptGcm, yrjEncryptGcm } from './yrjCrypto';

const MAGIC = [0x57, 0x45, 0x45, 0x4b, 0x45, 0x4e, 0x56, 0x00]; // "WEEKENV\0"
const VERSION_DUAL_KEY = 2;
const HEADER_SIZE = 60;
const DEK_SIZE = 32;
const WRAP_IV_SIZE = 12;

/** 新写入档案的 PBKDF2 轮数：局域网 HTTP 下没有 crypto.subtle，走纯 JS 派生，轮数太高解锁会明显卡顿 */
const DEFAULT_ITERATIONS = 60000;
/** 信封头部允许的最大 PBKDF2 轮数：损坏或被篡改的文件若带超大 iterations，纯 JS 派生会卡死主线程 */
const MAX_ITERATIONS = 500_000;
const GCM_TAG_SIZE = 16;

/** 与 .yrj 一致：口令缺失或不对时抛出的错误标识，界面据此弹出输入框 */
export const ARCHIVE_DECRYPT_ERROR = 'PASSWORD_REQUIRED_OR_INCORRECT';

/** 该档案是否要求加密（以「解密口令」是否存在为准） */
export function archiveRequiresEncryption(viewPasswordHash?: string): boolean {
  return !!viewPasswordHash;
}

/** 字节流是否是本信封的密文 */
export function isSealed(data: Uint8Array): boolean {
  if (data.length < HEADER_SIZE) return false;
  return MAGIC.every((b, i) => data[i] === b);
}

/**
 * 是否是双钥匙格式（v2）。只有 v2 才有 DEK 与恢复代码包裹，
 * v1（早期只有一把口令的信封）换恢复代码时必须跳过，否则会被改写成另一把钥匙。
 */
export function isDualKeySealed(data: Uint8Array): boolean {
  if (!isSealed(data)) return false;
  return new DataView(data.buffer, data.byteOffset, data.byteLength).getUint32(8, true) === VERSION_DUAL_KEY;
}

/** 解析并校验信封头：轮数越界/版本未知/长度不足一律按 ARCHIVE_DECRYPT_ERROR 处理，避免异常类型外泄或主线程卡死 */
function readSealedHeader(
  bytes: Uint8Array<ArrayBuffer>,
  dv: DataView
): { version: number; iterations: number; salt: Uint8Array<ArrayBuffer>; iv: Uint8Array<ArrayBuffer> } {
  if (bytes.length < HEADER_SIZE + GCM_TAG_SIZE) throw new Error(ARCHIVE_DECRYPT_ERROR);
  const version = dv.getUint32(8, true);
  if (version !== 1 && version !== VERSION_DUAL_KEY) throw new Error(ARCHIVE_DECRYPT_ERROR);
  const iterations = dv.getUint32(12, true) || DEFAULT_ITERATIONS;
  if (iterations > MAX_ITERATIONS) throw new Error(ARCHIVE_DECRYPT_ERROR);
  return {
    version,
    iterations,
    salt: bytes.slice(16, 48),
    iv: bytes.slice(48, HEADER_SIZE),
  };
}

/** 解析 v2 的两份密钥包裹并校验所有长度边界，避免损坏文件触发 RangeError 或超大 slice */
function readKeyWraps(
  bytes: Uint8Array<ArrayBuffer>,
  dv: DataView
): { blobA: Uint8Array<ArrayBuffer>; blobB: Uint8Array<ArrayBuffer>; cipher: Uint8Array<ArrayBuffer> } {
  // 至少要有 blobA 长度(4) + blobB 长度(4) + 密文 GCM 标签(16)
  if (bytes.length < HEADER_SIZE + 8 + GCM_TAG_SIZE) throw new Error(ARCHIVE_DECRYPT_ERROR);
  let off = HEADER_SIZE;
  const blobALen = dv.getUint32(off, true);
  off += 4;
  if (blobALen > bytes.length - off - 4 - GCM_TAG_SIZE) throw new Error(ARCHIVE_DECRYPT_ERROR);
  const blobA = bytes.slice(off, off + blobALen);
  off += blobALen;
  const blobBLen = dv.getUint32(off, true);
  off += 4;
  if (blobBLen > bytes.length - off - GCM_TAG_SIZE) throw new Error(ARCHIVE_DECRYPT_ERROR);
  const blobB = blobBLen ? bytes.slice(off, off + blobBLen) : new Uint8Array(0);
  off += blobBLen;
  // 非空包裹至少是 iv(12) + GCM 标签(16)
  if (blobA.length && blobA.length < WRAP_IV_SIZE + GCM_TAG_SIZE) throw new Error(ARCHIVE_DECRYPT_ERROR);
  if (blobB.length && blobB.length < WRAP_IV_SIZE + GCM_TAG_SIZE) throw new Error(ARCHIVE_DECRYPT_ERROR);
  return { blobA, blobB, cipher: bytes.slice(off) };
}

const SALT_PREFIX = 'week_archive_salt_';
const saltMemo = new Map<string, Uint8Array<ArrayBuffer>>();

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function hexToBytes(hex: string): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/** 本机为每个服务器档案固定一份 salt（头部同时携带，清掉也不影响解密旧档案） */
function archiveSalt(targetName: string): Uint8Array<ArrayBuffer> {
  const cached = saltMemo.get(targetName);
  if (cached) return cached;
  const key = SALT_PREFIX + targetName;
  let stored: string | null = null;
  try {
    stored = localStorage.getItem(key);
  } catch {
    stored = null;
  }
  let salt: Uint8Array<ArrayBuffer>;
  if (stored && /^[0-9a-f]{64}$/.test(stored)) {
    salt = hexToBytes(stored);
  } else {
    salt = crypto.getRandomValues(new Uint8Array(32));
    try {
      localStorage.setItem(key, bytesToHex(salt));
    } catch {
      // 存不下就只在本次内存里保留，代价是同一会话内可能多派生一次
    }
  }
  saltMemo.set(targetName, salt);
  return salt;
}

/** 用一个口令包裹 DEK：blob = iv(12) || 密文(含认证标签) */
async function wrapDek(
  secret: string,
  salt: Uint8Array<ArrayBuffer>,
  iterations: number,
  dek: Uint8Array<ArrayBuffer>
): Promise<Uint8Array<ArrayBuffer>> {
  const iv = crypto.getRandomValues(new Uint8Array(WRAP_IV_SIZE));
  const cipher = await yrjEncryptGcm(secret, salt, iv, dek, iterations);
  const blob = new Uint8Array(WRAP_IV_SIZE + cipher.length);
  blob.set(iv, 0);
  blob.set(cipher, WRAP_IV_SIZE);
  return blob;
}

/** 拆开包裹：拿到 DEK */
async function unwrapDek(
  secret: string,
  salt: Uint8Array<ArrayBuffer>,
  iterations: number,
  blob: Uint8Array<ArrayBuffer>
): Promise<Uint8Array<ArrayBuffer>> {
  const iv = blob.slice(0, WRAP_IV_SIZE);
  const cipher = blob.slice(WRAP_IV_SIZE);
  return yrjDecryptGcm(secret, salt, iv, cipher, iterations);
}

/**
 * 加密文本数据。同一档案的所有文本文件（工程数据、历史版本、日志）共用一份 salt，
 * 即共用一把派生密钥：HTTP 部署下没有 crypto.subtle，PBKDF2 走纯 JS 实现，
 * 每次保存都重新派生会在手机上明显卡顿，共用后只在首次派生一次。
 * salt 本身不保密（每个信封头部都带着），换 salt 需要重写整个档案，因此不随机轮换。
 *
 * recoveryCode 存在时，同一把 DEK 会额外被恢复代码包裹一份，
 * 于是「口令丢了」也能靠恢复代码解开文件（不必重建档案）。
 */
export async function sealBytes(
  targetName: string,
  plain: Uint8Array<ArrayBuffer>,
  password: string,
  recoveryCode?: string
): Promise<Uint8Array<ArrayBuffer>> {
  const header = new Uint8Array(HEADER_SIZE);
  header.set(MAGIC, 0);
  const dv = new DataView(header.buffer);
  dv.setUint32(8, VERSION_DUAL_KEY, true);
  dv.setUint32(12, DEFAULT_ITERATIONS, true);
  const salt = archiveSalt(targetName);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  header.set(salt, 16);
  header.set(iv, 48);

  const dek = crypto.getRandomValues(new Uint8Array(DEK_SIZE));
  const blobA = await wrapDek(password, salt, DEFAULT_ITERATIONS, dek);
  const blobB = recoveryCode
    ? await wrapDek(canonicalRecovery(recoveryCode), salt, DEFAULT_ITERATIONS, dek)
    : new Uint8Array(0);
  const cipher = await gcmEncryptRaw(dek, iv, plain);

  const out = new Uint8Array(HEADER_SIZE + 4 + blobA.length + 4 + blobB.length + cipher.length);
  const odv = new DataView(out.buffer);
  let off = 0;
  out.set(header, off);
  off += HEADER_SIZE;
  odv.setUint32(off, blobA.length, true);
  off += 4;
  out.set(blobA, off);
  off += blobA.length;
  odv.setUint32(off, blobB.length, true);
  off += 4;
  if (blobB.length) out.set(blobB, off);
  off += blobB.length;
  out.set(cipher, off);
  return out;
}

/** 解开密封结果，并说明是靠口令还是靠恢复代码解开的 */
export interface SealedOpenResult {
  bytes: Uint8Array<ArrayBuffer>;
  /** true = 用恢复代码解开的（只用于验证身份/重置密码，不能当作口令用于后续加密） */
  viaRecovery: boolean;
  /** 实际解开文件的那把秘密（口令或恢复代码） */
  usedSecret?: string;
}

/**
 * 解密密封。口令不对/缺失都抛 ARCHIVE_DECRYPT_ERROR（GCM 认证失败即口令错误），
 * 非密文则原样返回，方便调用方对明文档案复用同一段读取代码。
 *
 * password 与 recoveryCode 都给时，先试口令包裹，解不开再试恢复代码包裹；
 * 两者都填同一个值也无所谓（先口令后恢复码）。
 */
export async function openSealedBytesWithMeta(
  bytes: Uint8Array<ArrayBuffer>,
  password?: string,
  recoveryCode?: string
): Promise<SealedOpenResult> {
  if (!isSealed(bytes)) return { bytes, viaRecovery: false };
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const { version, iterations, salt, iv } = readSealedHeader(bytes, dv);

  if (version !== VERSION_DUAL_KEY) {
    // 旧格式（v1）：只有一把口令派生的密钥，没有恢复代码通道
    if (!password) throw new Error(ARCHIVE_DECRYPT_ERROR);
    try {
      const plain = await yrjDecryptGcm(password, salt, iv, bytes.slice(HEADER_SIZE), iterations);
      return { bytes: plain, viaRecovery: false };
    } catch {
      throw new Error(ARCHIVE_DECRYPT_ERROR);
    }
  }

  const { blobA, blobB, cipher } = readKeyWraps(bytes, dv);

  if (password && blobA.length) {
    try {
      const dek = await unwrapDek(password, salt, iterations, blobA);
      const plain = await gcmDecryptRaw(dek, iv, cipher);
      return { bytes: plain, viaRecovery: false, usedSecret: password };
    } catch {
      // 口令不对，继续试恢复代码
    }
  }

  const recoveryCandidates = expandRecoveryKeys([recoveryCode, password].filter((v): v is string => !!v));
  for (const secret of recoveryCandidates) {
    if (!blobB.length) break;
    try {
      const dek = await unwrapDek(secret, salt, iterations, blobB);
      const plain = await gcmDecryptRaw(dek, iv, cipher);
      return { bytes: plain, viaRecovery: true, usedSecret: secret };
    } catch {
      // 换一把
    }
  }

  throw new Error(ARCHIVE_DECRYPT_ERROR);
}

/** 只要明文，不需要知道是哪把钥匙解开的 */
export async function openSealedBytes(
  bytes: Uint8Array<ArrayBuffer>,
  password?: string,
  recoveryCode?: string
): Promise<Uint8Array<ArrayBuffer>> {
  const res = await openSealedBytesWithMeta(bytes, password, recoveryCode);
  return res.bytes;
}

/**
 * 换口令时重新密封，但**保留同一把 DEK 与原有的恢复代码包裹**。
 *
 * 这样用户离线保管的恢复代码在改口令后依然有效——恢复代码包裹的是 DEK，
 * DEK 不变，包裹就不变；只有口令包裹（blobA）换成新口令。
 * 恢复代码只在第一次设置时展示一次、本机不保存，所以日常保存不能丢 blobB，
 * 只能靠带着旧密文走这条「沿用 DEK」的路径。openKeys 是用来解开当前文件的口令/恢复代码候选。
 */
export async function resealSealedBytes(
  targetName: string,
  sealed: Uint8Array<ArrayBuffer>,
  plain: Uint8Array<ArrayBuffer>,
  newPassword: string,
  openKeys: string[],
  recoveryCode?: string,
  replaceRecovery = false,
  keepPasswordWrap = false
): Promise<Uint8Array<ArrayBuffer>> {
  if (!isSealed(sealed)) throw new Error(ARCHIVE_DECRYPT_ERROR);
  const dv = new DataView(sealed.buffer, sealed.byteOffset, sealed.byteLength);
  const { version, iterations, salt } = readSealedHeader(sealed, dv);
  if (version !== VERSION_DUAL_KEY) {
    // 旧格式没有 DEK 可保留：直接全新密封（顺带升级到双钥匙格式）
    return sealBytes(targetName, plain, newPassword, recoveryCode);
  }

  const { blobA, blobB } = readKeyWraps(sealed, dv);

  const keys = expandRecoveryKeys(openKeys.filter((k) => !!k));
  let dek: Uint8Array<ArrayBuffer> | null = null;
  for (const key of keys) {
    if (!blobA.length) break;
    try {
      dek = await unwrapDek(key, salt, iterations, blobA);
      break;
    } catch {
      // 换一把
    }
  }
  if (!dek) {
    for (const key of keys) {
      if (!blobB.length) break;
      try {
        dek = await unwrapDek(key, salt, iterations, blobB);
        break;
      } catch {
        // 换一把
      }
    }
  }
  if (!dek) throw new Error(ARCHIVE_DECRYPT_ERROR);

  const blobA2 = keepPasswordWrap ? blobA : await wrapDek(newPassword, salt, iterations, dek);
  // 默认保留原有恢复代码包裹（改口令时纸上的码继续有效）；
  // replaceRecovery=true 表示换一把恢复代码，重新包裹。
  const blobB2 = !replaceRecovery && blobB.length
    ? blobB
    : recoveryCode
      ? await wrapDek(canonicalRecovery(recoveryCode), salt, iterations, dek)
      : new Uint8Array(0);
  const iv2 = crypto.getRandomValues(new Uint8Array(12));
  const cipher2 = await gcmEncryptRaw(dek, iv2, plain);

  const header = new Uint8Array(HEADER_SIZE);
  header.set(MAGIC, 0);
  const hdv = new DataView(header.buffer);
  hdv.setUint32(8, VERSION_DUAL_KEY, true);
  hdv.setUint32(12, iterations, true);
  header.set(salt, 16);
  header.set(iv2, 48);

  const out = new Uint8Array(HEADER_SIZE + 4 + blobA2.length + 4 + blobB2.length + cipher2.length);
  const odv = new DataView(out.buffer);
  let pos = 0;
  out.set(header, pos);
  pos += HEADER_SIZE;
  odv.setUint32(pos, blobA2.length, true);
  pos += 4;
  out.set(blobA2, pos);
  pos += blobA2.length;
  odv.setUint32(pos, blobB2.length, true);
  pos += 4;
  if (blobB2.length) out.set(blobB2, pos);
  pos += blobB2.length;
  out.set(cipher2, pos);
  return out;
}

// ==================== 恢复代码 ====================
//
// 形如 XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XX（Crockford 风格 Base32：0-9 与去掉 I/L/O/U 的字母，共 32 个）。
// 恢复代码只在第一次设置只读密码时生成并展示一次，之后不可查看、不可修改，
// 也**不保存到本机**：由用户离线保管（抄写/打印），服务器上只留下被它包裹的
// DEK 密文（blobB）。拿到服务器文件的人没有恢复代码也解不开。
//
// 写入 blobB 时用归一化写法（大写、去掉连字符与空白）：用户输入时带不带连字符、
// 大小写不同都能打开；展示与打印仍按 4 位一组加连字符便于抄写。

const RECOVERY_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const LEGACY_RECOVERY_PREFIX = 'week_archive_rec_';
/** 归一化后的恢复代码：26 个字符，全部来自 RECOVERY_ALPHABET */
const RECOVERY_CODE_RE = /^[0-9A-HJKMNP-TV-Z]{26}$/;

/** 生成一个新的恢复代码（26 个字符 ≈ 130 位熵），返回便于抄写的分组写法 */
export function generateRecoveryCode(): string {
  const rnd = crypto.getRandomValues(new Uint8Array(32));
  let value = 0;
  let bits = 0;
  let out = '';
  for (let i = 0; i < rnd.length && out.length < 26; i++) {
    value = (value << 8) | rnd[i];
    bits += 8;
    while (bits >= 5 && out.length < 26) {
      out += RECOVERY_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  return out.match(/.{1,4}/g)!.join('-');
}

/** 归一化用户输入：大写并去掉空白与连字符 */
export function normalizeRecoveryCode(code: string): string {
  return (code || '').toUpperCase().replace(/[\s-]/g, '');
}

/** 归一化后的恢复代码按 4 位一组加连字符（展示/打印用） */
export function formatRecoveryCode(code: string): string {
  return normalizeRecoveryCode(code).match(/.{1,4}/g)?.join('-') || '';
}

/** 包裹 DEK 前的恢复代码：像恢复代码的一律用归一化写法，其余原样 */
function canonicalRecovery(code: string): string {
  const norm = normalizeRecoveryCode(code);
  return RECOVERY_CODE_RE.test(norm) ? norm : code;
}

/**
 * 旧版生成器越界时把 "undefined" 拼进了代码（如 `24un-defi-nedD-…`），
 * 当时 blobB 是拿这串混合大小写的原样文本包裹的。新版输入无论大小写、
 * 空格、有无连字符，都还原出那串原样形态再试，免得旧档案的恢复码失效。
 */
function legacyUndefinedVariant(norm: string): string {
  const mixed = norm.replace(/UNDEFINED/g, 'undefined');
  return mixed.match(/.{1,4}/g)?.join('-') || '';
}

/**
 * 展开候选钥匙：疑似恢复代码的，把归一化、原样、带连字符三种写法都列上。
 * 新写入的 blobB 用归一化写法；旧版曾用带连字符写法包裹，两种输入都能打开。
 * 不像恢复代码的普通口令不做展开，免得白白多跑几次 PBKDF2。
 */
function expandRecoveryKeys(keys: string[]): string[] {
  const out: string[] = [];
  const push = (v: string) => {
    if (v && !out.includes(v)) out.push(v);
  };
  for (const key of keys) {
    const norm = normalizeRecoveryCode(key);
    if (RECOVERY_CODE_RE.test(norm)) {
      push(norm);
      push(key);
      push(formatRecoveryCode(norm));
    } else {
      push(key);
      if (norm.includes('UNDEFINED')) {
        push(legacyUndefinedVariant(norm));
        push(norm);
      }
    }
  }
  return out;
}

/** 清掉旧版本留在本机的恢复代码（现在不保存到本地，打开档案时顺手清理遗留） */
export function forgetArchiveRecoveryCode(targetName?: string | null): void {
  if (!targetName) return;
  try {
    localStorage.removeItem(LEGACY_RECOVERY_PREFIX + targetName);
  } catch {
    // 忽略
  }
}

/** 密文里是否带着恢复代码包裹（v2 且 blobB 非空） */
export function hasRecoveryWrap(data: Uint8Array): boolean {
  if (!isDualKeySealed(data)) return false;
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const off = HEADER_SIZE + 4 + dv.getUint32(HEADER_SIZE, true);
  if (off + 4 > data.length) return false;
  return dv.getUint32(off, true) > 0;
}

// ==================== 解密口令保管 ====================
//
// 按服务器档案名（目录名 / 文件名）存，不按家谱名：家谱名在密文里，
// 打开前拿不到；改名也不影响已经记住的口令。

const VAULT_PREFIX = 'week_archive_pwd_';
const sessionVault = new Map<string, string>();

function vaultKey(targetName: string): string {
  return VAULT_PREFIX + targetName;
}

/**
 * 记住某个服务器档案的解密口令。
 * persist=false 时只留在内存（本次浏览，刷新后要重新输入）。
 */
export function rememberArchivePassword(targetName: string, password: string, persist = true): void {
  sessionVault.set(targetName, password);
  if (!persist) return;
  try {
    localStorage.setItem(vaultKey(targetName), password);
  } catch {
    // 存储不可用时只在内存里记着，下次刷新重新输入
  }
}

/** 取回口令：内存优先，其次本机保活 */
export function archivePassword(targetName?: string | null): string {
  if (!targetName) return '';
  const inMemory = sessionVault.get(targetName);
  if (inMemory !== undefined) return inMemory;
  try {
    const stored = localStorage.getItem(vaultKey(targetName)) || '';
    if (stored) sessionVault.set(targetName, stored);
    return stored;
  } catch {
    return '';
  }
}

export function forgetArchivePassword(targetName?: string | null): void {
  if (!targetName) return;
  sessionVault.delete(targetName);
  try {
    localStorage.removeItem(vaultKey(targetName));
  } catch {
    // 忽略
  }
}

/** 口令换了之后，本机保活的旧口令要立刻失效，否则下次打开会拿错钥匙 */
export function setArchivePassword(targetName: string, password: string): void {
  forgetArchivePassword(targetName);
  rememberArchivePassword(targetName, password);
}
