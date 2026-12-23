// 谱脉 — 网页端服务器档案读写
//
// 支持两种服务器存储格式：
//   1. 单文件 .yrj（桌面版「另存为 → YRJ 档案」导出的容器格式）
//   2. 文件夹档案 <目录>/project.yrp + media/** + sync.json
//      （与桌面版本地工作区目录格式相同，两端共用同一份数据）
//
// 网页端编辑后可直接写回服务器（nginx dav_module 提供 PUT）：
//   - .yrj 档案：重新打包整个容器 PUT 覆盖
//   - 文件夹档案：PUT project.yrp + 新增媒体文件 + 更新 sync.json
//     （sync.json 的 projectUpdatedAt 让桌面版同步时能检测到网页端的修改）

import type { FamilyProject, Person } from '../types';
import { yrjDecryptGcm } from './yrjCrypto';
import { sha256, hasWebUnlock, hasWebViewUnlock, webUnlockScope } from './index';
import {
  ARCHIVE_DECRYPT_ERROR,
  archivePassword,
  archiveRequiresEncryption,
  forgetArchivePassword,
  forgetArchiveRecoveryCode,
  hasRecoveryWrap,
  isDualKeySealed,
  isSealed,
  openSealedBytes,
  openSealedBytesWithMeta,
  rememberArchivePassword,
  resealSealedBytes,
  sealBytes,
} from './archiveCrypto';

const DATA_BASE = '/data/';
const MAGIC = [0x59, 0x49, 0x52, 0x41, 0x4e, 0x4a, 0x49, 0x00]; // "YIRANJI\0"
const HEADER_SIZE = 57;
const YRP_MAGIC = [0x59, 0x49, 0x52, 0x41, 0x4e, 0x4a, 0x50, 0x00]; // "YIRANJP\0"
const YRP_HEADER_SIZE = 16;

/** 文件夹档案内的历史版本快照目录与文件名（v-<旧版本修改时间戳毫秒>.yrp） */
const HISTORY_DIR = 'history/';
const HISTORY_NAME_RE = /^v-(\d+)\.yrp$/;
/** 历史快照引用的附件备份清单（明文，仅记录 media/ 下的相对路径） */
const HISTORY_MEDIA_NAME_RE = /^v-(\d+)\.media\.json$/;
const ARCHIVE_API_BASE = '/api/archive/';
const DAY_MS = 24 * 60 * 60 * 1000;

/** 首页历史版本 5 个时间槽位（minAgeMs：快照至少经过这么久才算该槽位） */
const HISTORY_SLOTS: Array<{ key: HistorySlotKey; label: string; minAgeMs: number }> = [
  { key: 'latest', label: '最近一次修改', minAgeMs: 0 },
  { key: 'day', label: '前一天修改', minAgeMs: DAY_MS },
  { key: 'week', label: '前一周修改', minAgeMs: 7 * DAY_MS },
  { key: 'month', label: '前一个月修改', minAgeMs: 30 * DAY_MS },
  { key: 'year', label: '前一年修改', minAgeMs: 365 * DAY_MS },
];

export type HistorySlotKey = 'latest' | 'day' | 'week' | 'month' | 'year';

export interface ServerHistoryVersion {
  /** 该版本修改时间（旧 project.yrp 的 Last-Modified，毫秒） */
  ts: number;
  url: string;
  size: number;
}

export interface ServerHistorySlot {
  key: HistorySlotKey;
  label: string;
  version: ServerHistoryVersion | null;
}

export interface ServerHistoryInfo {
  /** 当前档案的编辑密码哈希（未设置编辑密码时为空） */
  editPasswordHash?: string;
  /** 当前档案的家谱名（用于解锁 scope 计算） */
  familyName?: string;
  slots: ServerHistorySlot[];
}

interface HistorySnapshotResult {
  ts: number;
  rels: string[];
}

export type ServerTargetKind = 'file' | 'dir';

/** 打开服务器家谱后获得的权限：view=只读浏览，edit=可编辑 */
export type ServerUnlockMode = 'view' | 'edit';

export interface LoadedServerProject {
  project: FamilyProject;
  unlock: ServerUnlockMode;
  /** 是否靠恢复代码解开的（恢复代码只用来验证身份并进入「重置只读密码和编辑密码」流程） */
  viaRecovery: boolean;
  /** 实际解开文件的那把秘密（口令或恢复代码） */
  usedSecret?: string;
}

export interface ServerProjectEntry {
  kind: ServerTargetKind;
  fileName: string;
  title: string;
  url: string;
  mtime: string;
  size: number;
}

/** 服务器上的保存目标（导入后记录，保存时使用） */
export interface ServerTarget {
  kind: ServerTargetKind;
  name: string;
}

interface MediaRef {
  relPath: string;
  originalPath: string;
}

/** 渲染用 src（blob: 或 /data/...）→ 包内原始路径，保存时据此还原媒体引用 */
const mediaRefs = new Map<string, MediaRef>();

/** data URL 去重缓存：`档案目录名|dataURL` → 已上传的 media 相对路径（避免重复保存时同一张照片被复制成多个文件） */
const uploadedDataUrls = new Map<string, string>();

function isYrpMagic(data: Uint8Array): boolean {
  if (data.length < YRP_HEADER_SIZE) return false;
  return YRP_MAGIC.every((b, i) => data[i] === b);
}

/** 从任意媒体路径中提取 media/ 之后的相对路径 */
function extractMediaRel(value: string): string {
  const posix = value.replace(/\\/g, '/');
  const idx = posix.lastIndexOf('/media/');
  const rel = idx >= 0 ? posix.slice(idx + '/media/'.length) : posix.split('/').pop() || '';
  return rel.replace(/^\/+/, '');
}

/** 相对路径逐段编码（保留 / 分隔） */
function encodeRelPath(rel: string): string {
  return rel.split('/').map(encodeURIComponent).join('/');
}

function encodeYrp(project: FamilyProject): Uint8Array {
  const json = new TextEncoder().encode(JSON.stringify(project, null, 2));
  const out = new Uint8Array(YRP_HEADER_SIZE + json.length);
  out.set(YRP_MAGIC, 0);
  new DataView(out.buffer).setUint32(8, 1, true);
  out.set(json, YRP_HEADER_SIZE);
  return out;
}

/**
 * 读取服务器上的档案字节；若为加密信封则用口令解开（明文档案原样返回）。
 * 档案名用目录名/文件名，口令按档案名保活；用新输入的口令解开后写回保活。
 *
 * 用户把恢复代码填进输入框时也能解开（走 blobB）。靠恢复代码解开的标为 viaRecovery：
 * 它只用于验证身份、进入「重置只读密码和编辑密码」的流程，**不会**把恢复代码当成口令
 * 或恢复到本机保活——恢复代码只由用户离线保管：
 * 本机记住它，既违背「不保存到本地」，也会让后续保存把恢复代码当密钥用，真实口令反而打不开。
 */
export async function fetchArchiveBytes(
  url: string,
  targetName: string,
  password?: string,
  allowMissing = false
): Promise<{ bytes: Uint8Array; sealed: boolean; viaRecovery: boolean; usedSecret?: string }> {
  const res = await fetch(url, { cache: 'no-store' });
  if (allowMissing && res.status === 404) return { bytes: new Uint8Array(0), sealed: false, viaRecovery: false };
  if (!res.ok) throw new Error(`下载失败（HTTP ${res.status}）`);
  const raw = new Uint8Array(await res.arrayBuffer());
  if (!isSealed(raw)) return { bytes: raw, sealed: false, viaRecovery: false };

  // 旧版本曾把恢复代码存在本机：现在不再保存到本地，打开档案时顺手清掉遗留
  forgetArchiveRecoveryCode(targetName);
  const vault = archivePassword(targetName);
  const candidate = password || vault;
  if (!candidate) throw new Error(ARCHIVE_DECRYPT_ERROR);
  try {
    const opened = await openSealedBytesWithMeta(raw, candidate);
    if (opened.viaRecovery) {
      // 恢复代码解开的：保活的口令多半已经失效（否则先被口令解开），清掉避免反复试错
      if (vault && candidate === vault) forgetArchivePassword(targetName);
    } else if (!password || password !== vault) {
      rememberArchivePassword(targetName, candidate);
    }
    return {
      bytes: opened.bytes,
      sealed: true,
      viaRecovery: opened.viaRecovery,
      usedSecret: opened.usedSecret,
    };
  } catch (err) {
    // 保活的口令失效（例如别的设备改了口令）：清掉，让界面重新弹框
    if (vault && (!password || password === vault)) {
      forgetArchivePassword(targetName);
      throw new Error(ARCHIVE_DECRYPT_ERROR);
    }
    throw err;
  }
}

/**
 * 按档案要求决定是否加密文本：设了解密口令的档案一律密封保存。
 * 只用「解密口令」（打开档案时进保活的那把）；外部传入的口令必须能对上
 * meta.viewPasswordHash 才采信，避免误用编辑密码把密文换成另一把钥匙。
 * 密封但拿不到口令时拒绝保存，避免把明文写回覆盖服务器上的密文档案。
 *
 * previousSealed 是服务器上当前那份密文：带着它重密封时沿用同一把 DEK 与原有
 * 的恢复代码包裹（blobB 原样带过去）。恢复代码本机不保存，后续保存全靠这条路
 * 让用户离线保管的那串继续有效。
 */
export async function sealTextForWrite(
  targetName: string,
  viewPasswordHash: string | undefined,
  bytes: Uint8Array,
  password?: string,
  previousSealed?: Uint8Array
): Promise<Uint8Array<ArrayBuffer>> {
  if (!archiveRequiresEncryption(viewPasswordHash)) return bytes as Uint8Array<ArrayBuffer>;
  let candidate = archivePassword(targetName);
  if (!candidate && password && (await sha256(password)) === viewPasswordHash) candidate = password;
  if (!candidate) {
    throw new Error('该家谱已启用解密口令，但本机没有可用口令：请重新打开家谱并输入解密口令后再保存。');
  }
  rememberArchivePassword(targetName, candidate);
  if (previousSealed && previousSealed.length && isSealed(previousSealed)) {
    try {
      return await resealSealedBytes(
        targetName,
        previousSealed as Uint8Array<ArrayBuffer>,
        bytes as Uint8Array<ArrayBuffer>,
        candidate,
        [candidate]
      );
    } catch {
      // 解不开旧文件（换过密钥等）就全新密封，功能不受影响
    }
  }
  return sealBytes(targetName, bytes as Uint8Array<ArrayBuffer>, candidate);
}

/** 服务器上当前的 project.yrp 是否已带有恢复代码通道（v2 且 blobB 非空） */
export async function archiveHasRecovery(targetName: string): Promise<boolean> {
  try {
    const res = await fetch(serverDirUrl(targetName) + 'project.yrp', { cache: 'no-store' });
    if (!res.ok) return false;
    return hasRecoveryWrap(new Uint8Array(await res.arrayBuffer()));
  } catch {
    return false;
  }
}

/**
 * 换一把恢复代码（用恢复代码打开后由用户选择「更新恢复代码」时调用）：
 * 把当前档案里「恢复代码包裹」换成新的。
 *
 * 口令包裹（blobA）原样保留——DEK 没变，原来那把口令照样能打开档案。
 * 旧恢复代码对当前档案就此失效（历史版本仍绑定在它当时的代码上）。
 * 新代码只返回给调用方当场展示一次，不保存到本机。
 *
 * 历史快照也一并换：能用旧代码解开的都换成新代码；
 * 解不开的（绑定在更早的口令上）原样保留，不去动它的钥匙。
 */
export async function rotateArchiveRecoveryCode(
  targetName: string,
  newCode: string,
  openKeys?: string[]
): Promise<number> {
  const dirUrl = serverDirUrl(targetName);
  const keys = (openKeys && openKeys.length ? openKeys : [archivePassword(targetName)]).filter((k) => !!k);
  if (!keys.length) throw new Error('缺少能解开档案的口令或恢复代码，无法更换恢复代码。');
  const urls = [dirUrl + 'project.yrp', dirUrl + 'logs.json'];
  try {
    for (const v of await listHistoryVersions(dirUrl)) urls.push(v.url);
  } catch {
    // 列不出历史版本就只换当前这两份
  }
  let rotated = 0;
  for (const url of urls) {
    try {
      const res = await fetch(url, { cache: 'no-store' });
      if (!res.ok) continue;
      const raw = new Uint8Array(await res.arrayBuffer());
      // 明文档案没有恢复代码通道，跳过
      if (!isSealed(raw)) continue;
      let out: Uint8Array<ArrayBuffer>;
      if (isDualKeySealed(raw)) {
        const plain = await openSealedBytes(raw, keys[0], keys[1]);
        out = await resealSealedBytes(
          targetName,
          raw as Uint8Array<ArrayBuffer>,
          plain as Uint8Array<ArrayBuffer>,
          '',
          keys,
          newCode,
          true,
          true
        );
      } else {
        // 旧格式（v1，只有口令一道锁）：口令打得开才顺手升级成双钥匙格式
        const plain = await openSealedBytes(raw, keys[0]);
        out = await sealBytes(targetName, plain as Uint8Array<ArrayBuffer>, keys[0], newCode);
      }
      await putBytes(url, out);
      rotated++;
    } catch {
      // 单个文件打不开（绑在别的口令上）就跳过，不影响其它文件换码
    }
  }
  return rotated;
}

/**
 * 校验一段恢复代码是不是当前档案真正认的那一把（不写本机）。
 * 恢复代码本身也能当身份证明：能解开服务器上的档案，就说明持有者确实拿到了那把钥匙。
 */
export async function verifyArchiveRecoveryCode(targetName: string, code: string): Promise<boolean> {
  const trimmed = (code || '').trim();
  if (!trimmed) return false;
  try {
    const res = await fetch(serverDirUrl(targetName) + 'project.yrp', { cache: 'no-store' });
    if (!res.ok) return false;
    const raw = new Uint8Array(await res.arrayBuffer());
    if (!isSealed(raw)) return false;
    const opened = await openSealedBytesWithMeta(raw, undefined, trimmed);
    return opened.viaRecovery;
  } catch {
    return false;
  }
}

/**
 * 换解密口令时重写服务器上的文本数据，返回各类文件的处理数量。
 *
 * 换钥只针对「持续读写」的两份：project.yrp 与 logs.json——它们必须跟新口令一致，
 * 否则新口令打不开当前档案。**已密封的历史版本一律原样保留**：历史是快照，
 * 跟着换钥没有好处，却有明确坏处——拿到解锁状态的人一改口令，旧历史就被改写成
 * 只有新口令能开，等于借改口令把历史清掉；不重密封，历史就仍然绑定在它当时的
 * 口令上，知情人随时解得开。明文的历史版本（加密启用前的老快照）补密封，别在
 * 密文档案旁边留明文口。取消口令时也不删旧密文，只是它们需要当时的口令才能打开。
 *
 * recoveryCode：首次设置只读密码时新生成的恢复代码（replaceRecovery=true，写进 blobB），
 * 或用户为证明身份输入的已有恢复代码（仅作为解开旧文件的候选钥匙）。
 * 之后修改只读密码一律沿用原恢复代码（replaceRecovery=false → blobB 原样保留，用户离线
 * 保管的那串不随口令改变）。
 */
export async function resealServerArchive(
  target: ServerTarget,
  oldPassword: string,
  newPassword: string | null,
  recoveryCode?: string,
  replaceRecovery = false
): Promise<{ resealed: number; sealedHistory: number; keptHistory: number }> {
  if (target.kind !== 'dir') return { resealed: 0, sealedHistory: 0, keptHistory: 0 };
  const dirUrl = serverDirUrl(target.name);
  const versions = await listHistoryVersions(dirUrl);
  const recovery = recoveryCode || undefined;

  let resealed = 0;
  for (const url of [dirUrl + 'project.yrp', dirUrl + 'logs.json']) {
    let res: Response;
    try {
      res = await fetch(url, { cache: 'no-store' });
    } catch {
      throw new Error('无法连接服务器数据目录，口令未修改。');
    }
    if (res.status === 404) continue;
    if (!res.ok) throw new Error(`读取 ${url.split('/').pop()} 失败（HTTP ${res.status}），口令未修改。`);
    const raw = new Uint8Array(await res.arrayBuffer());
    let plain: Uint8Array = raw;
    if (isSealed(raw)) {
      try {
        plain = await openSealedBytes(raw, oldPassword, recovery);
      } catch {
        throw new Error('原解密口令不正确，无法重新加密档案。');
      }
    }
    if (!newPassword) {
      if (!isSealed(raw)) continue;
      await putBytes(url, plain);
      resealed++;
      continue;
    }
    if (isSealed(raw)) {
      // 沿用同一把 DEK 重密封：纸上的恢复代码在改口令后依然有效
      await putBytes(
        url,
        await resealSealedBytes(
          target.name,
          raw as Uint8Array<ArrayBuffer>,
          plain as Uint8Array<ArrayBuffer>,
          newPassword,
          [oldPassword, recovery].filter((k): k is string => !!k),
          recovery,
          replaceRecovery
        )
      );
    } else {
      // 明文文件（首次启用只读密码）：当场密封，首次生成的恢复代码一并包裹进去。
      // 不能留给后续自动保存去封——那时恢复代码不落本地，sealBytes 拿不到它，blobB 会空。
      await putBytes(url, await sealBytes(target.name, plain as Uint8Array<ArrayBuffer>, newPassword, recovery));
    }
    resealed++;
  }

  let sealedHistory = 0;
  let keptHistory = 0;
  for (const v of versions) {
    try {
      const res = await fetch(v.url, { cache: 'no-store' });
      if (!res.ok) continue;
      const raw = new Uint8Array(await res.arrayBuffer());
      if (isSealed(raw)) {
        keptHistory++;
        continue;
      }
      if (!newPassword) {
        keptHistory++;
        continue;
      }
      await putBytes(
        v.url,
        await sealBytes(target.name, raw as Uint8Array<ArrayBuffer>, newPassword, recovery)
      );
      sealedHistory++;
    } catch {
      // 单个历史版本处理失败不影响口令已改这件事，下次保存的快照逻辑仍会密封
    }
  }

  if (newPassword) rememberArchivePassword(target.name, newPassword);
  else forgetArchivePassword(target.name);
  return { resealed, sealedHistory, keptHistory };
}

function rewriteMediaPaths(project: FamilyProject, resolve: (value: string) => string): void {
  const fix = (value?: string): string | undefined => {
    if (!value) return value;
    if (value.startsWith('data:') || value.startsWith('blob:') || value.startsWith('http')) return value;
    return resolve(value);
  };

  Object.values(project.persons || {}).forEach((person: Person) => {
    person.avatar = fix(person.avatar);
    person.avatarRect = fix(person.avatarRect);
    (person.photos || []).forEach((photo) => {
      photo.path = fix(photo.path) as string;
    });
    (person.audioFiles || []).forEach((audio) => {
      audio.path = fix(audio.path) as string;
    });
    (person.videoFiles || []).forEach((video) => {
      video.path = fix(video.path) as string;
      video.thumbnail = fix(video.thumbnail);
    });
  });
}

/** 异步版：保存前遍历媒体字段做还原（blob → 包内路径 / data: → 新 media 文件） */
async function rewriteMediaPathsAsync(project: FamilyProject, resolve: (value: string) => Promise<string>): Promise<void> {
  const fix = async (value?: string): Promise<string | undefined> => {
    if (!value) return value;
    return resolve(value);
  };

  for (const person of Object.values(project.persons || {}) as Person[]) {
    person.avatar = await fix(person.avatar);
    person.avatarRect = await fix(person.avatarRect);
    for (const photo of person.photos || []) {
      photo.path = (await fix(photo.path)) as string;
    }
    for (const audio of person.audioFiles || []) {
      audio.path = (await fix(audio.path)) as string;
    }
    for (const video of person.videoFiles || []) {
      video.path = (await fix(video.path)) as string;
      video.thumbnail = await fix(video.thumbnail);
    }
  }
}

/**
 * MIME → 服务器上的文件扩展名。
 * 必须是 nginx mime.types 认识、且浏览器能直接播放的常见扩展名：
 * iOS 录制/拍摄的 video/quicktime 若按子类型写成 .quicktime，服务端只能返回
 * application/octet-stream，手机浏览器就不会播放视频。
 */
export const MIME_EXT: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/pjpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/svg+xml': 'svg',
  'image/heic': 'heic',
  'image/heif': 'heif',
  'image/bmp': 'bmp',
  'video/mp4': 'mp4',
  'video/mpeg': 'mpg',
  'video/quicktime': 'mov',
  'video/x-m4v': 'm4v',
  'video/x-msvideo': 'avi',
  'video/x-matroska': 'mkv',
  'video/webm': 'webm',
  'video/3gpp': '3gp',
  'audio/mpeg': 'mp3',
  'audio/mp4': 'm4a',
  'audio/x-m4a': 'm4a',
  'audio/aac': 'aac',
  'audio/basic': 'au',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/amr': 'amr',
  'audio/ogg': 'ogg',
  'audio/quicktime': 'mov',
};

/** data URL → media 相对路径 + 字节 */
function dataUrlToMediaFile(dataUrl: string): { relPath: string; bytes: Uint8Array } {  const match = dataUrl.match(/^data:([^;,]+)[^,]*,(.*)$/s);
  const mime = match ? match[1].toLowerCase() : 'image/jpeg';
  const payload = match ? match[2] : dataUrl;
  const isB64 = /;base64/.test(dataUrl.slice(0, 100)) || dataUrl.includes(';base64,');
  let bytes: Uint8Array;
  if (isB64) {
    const binary = atob(payload);
    bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  } else {
    bytes = new TextEncoder().encode(decodeURIComponent(payload));
  }
  const kind = mime.startsWith('video/') ? 'video' : mime.startsWith('audio/') ? 'audio' : 'photo';
  const ext = MIME_EXT[mime] || 'bin';
  const id = crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).substring(2, 12);
  return { relPath: `${kind}/${id}.${ext}`, bytes };
}

function countMediaRefs(project: FamilyProject): number {
  let n = 0;
  Object.values(project.persons || {}).forEach((person: Person) => {
    if (person.avatar) n++;
    if (person.avatarRect) n++;
    n += (person.photos || []).length;
    n += (person.audioFiles || []).length;
    n += (person.videoFiles || []).length;
  });
  return n;
}

async function putBytes(url: string, bytes: Uint8Array): Promise<void> {
  const res = await fetch(url, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: bytes as unknown as BlobPart,
  });
  if (!res.ok) {
    throw new Error(`保存失败（HTTP ${res.status}），请检查服务器数据目录是否允许写入`);
  }
}

/** 文件夹档案中媒体文件在服务器上的渲染 URL */
export function serverMediaUrl(dirName: string, relPath: string): string {
  return DATA_BASE + encodeURIComponent(dirName) + '/media/' + encodeRelPath(relPath);
}

/**
 * 网页版：把新添加的媒体直接上传到服务器档案的 media 目录。
 * 返回可直接渲染的 /data/ URL；工程里引用该 URL 后，保存时无需再搬运字节，
 * 也避免把大体积 base64 留在工程状态/本地缓存中。
 */
export async function uploadServerMedia(
  target: ServerTarget,
  relPath: string,
  bytes: Uint8Array
): Promise<string> {
  const url = serverMediaUrl(target.name, relPath);
  await putBytes(url, bytes);
  mediaRefs.set(url, { relPath, originalPath: `/media/${relPath}` });
  return url;
}

/**
 * 网页版：登记服务器上已存在的媒体文件（转码换了文件名后指向新路径），返回渲染 URL。
 * 不搬运字节，只建立 URL → 工程内 /media/ 引用的映射，保存时才能正确回填。
 */
export function bindServerMedia(target: ServerTarget, relPath: string): string {
  const url = serverMediaUrl(target.name, relPath);
  mediaRefs.set(url, { relPath, originalPath: `/media/${relPath}` });
  return url;
}

/** 网页版：删除服务器上的媒体文件（尽力而为，失败仅记录日志） */
export async function deleteServerMedia(renderUrl: string): Promise<void> {
  if (!renderUrl.startsWith(DATA_BASE)) return;
  try {
    const res = await fetch(renderUrl, { method: 'DELETE' });
    if (!res.ok && res.status !== 404) {
      console.warn(`删除服务器媒体失败（HTTP ${res.status}）:`, renderUrl);
    }
  } catch (err) {
    console.warn('删除服务器媒体失败:', err);
  } finally {
    mediaRefs.delete(renderUrl);
  }
}

/** 解包 .yrj 字节流（必要时用密码解密），返回可直接渲染的工程数据 */
export async function unpackYrjBytes(bytes: Uint8Array<ArrayBuffer>, password?: string): Promise<FamilyProject> {
  if (bytes.length <= HEADER_SIZE || !MAGIC.every((b, i) => bytes[i] === b)) {
    throw new Error('不是有效的谱脉 YRJ 档案文件');
  }
  const flags = bytes[12];
  const encrypted = (flags & 1) === 1;
  let zipBytes: Uint8Array;

  if (encrypted) {
    if (!password) throw new Error('PASSWORD_REQUIRED_OR_INCORRECT');
    const salt = bytes.slice(13, 45);
    const iv = bytes.slice(45, 57);
    const cipher = bytes.slice(HEADER_SIZE);
    try {
      zipBytes = await yrjDecryptGcm(password, salt, iv, cipher);
    } catch {
      throw new Error('PASSWORD_REQUIRED_OR_INCORRECT');
    }
  } else {
    zipBytes = bytes.slice(HEADER_SIZE);
  }

  const JSZip = (await import('jszip')).default;
  const zip = await JSZip.loadAsync(zipBytes);
  const yrpFile = zip.file('project.yrp');
  if (!yrpFile) throw new Error('YRJ 档案中缺少工程数据（project.yrp）');
  const yrpBytes = await yrpFile.async('uint8array');
  if (!isYrpMagic(yrpBytes)) throw new Error('工程数据文件头无效');
  const project = JSON.parse(new TextDecoder().decode(yrpBytes.slice(YRP_HEADER_SIZE))) as FamilyProject;

  // 内嵌媒体 → blob URL（按 media/ 之后的相对路径索引，兼顾 Windows/POSIX 来源）
  const mediaUrls = new Map<string, string>();
  const mediaFiles = Object.keys(zip.files).filter((name) => name.startsWith('media/') && !zip.files[name].dir);
  for (const name of mediaFiles) {
    const data = await zip.files[name].async('uint8array');
    const ext = name.slice(name.lastIndexOf('.')).toLowerCase();
    const mime =
      ext === '.png' ? 'image/png'
      : ext === '.webp' ? 'image/webp'
      : ext === '.gif' ? 'image/gif'
      : ext === '.svg' ? 'image/svg+xml'
      : ext === '.mp4' ? 'video/mp4'
      : ext === '.mov' || ext === '.m4v' || ext === '.quicktime' ? 'video/quicktime'
      : ext === '.webm' ? 'video/webm'
      : ext === '.mp3' ? 'audio/mpeg'
      : ext === '.wav' ? 'audio/wav'
      : ext === '.m4a' ? 'audio/mp4'
      : ext === '.aac' ? 'audio/aac'
      : ext === '.ogg' ? 'audio/ogg'
      : 'image/jpeg';
    const url = URL.createObjectURL(new Blob([data as unknown as BlobPart], { type: mime }));
    mediaUrls.set(name.slice('media/'.length), url);
  }
  rewriteMediaPaths(project, (original) => {
    const rel = extractMediaRel(original);
    const url = mediaUrls.get(rel);
    if (!url) return original;
    mediaRefs.set(url, { relPath: rel, originalPath: original });
    return url;
  });

  return project;
}

/** 列出服务器数据目录中的家谱档案：
 *  - 单文件 .yrj / .json
 *  - 含 project.yrp 的子目录（桌面版 WebDAV 同步的文件夹档案）
 */
export async function fetchServerProjects(): Promise<ServerProjectEntry[]> {
  const res = await fetch(DATA_BASE, { cache: 'no-store' });
  if (!res.ok) throw new Error(`无法连接数据目录（HTTP ${res.status}）`);
  const list = (await res.json()) as Array<{ name: string; type: string; mtime?: string; size?: number }>;

  const entries: ServerProjectEntry[] = list
    .filter(
      (item) =>
        item.type === 'file' &&
        /\.(yrj|json)$/i.test(item.name) &&
        !/\.logs\.json$/i.test(item.name)
    )
    .map((item) => ({
      kind: 'file' as const,
      fileName: item.name,
      title: item.name.replace(/\.(yrj|json)$/i, ''),
      url: DATA_BASE + encodeURIComponent(item.name),
      mtime: item.mtime || '',
      size: item.size || 0,
    }));

  // 探测子目录是否为文件夹档案（含 project.yrp）
  const dirs = list.filter((item) => item.type === 'directory');
  const dirEntries = await Promise.all(
    dirs.map(async (dir): Promise<ServerProjectEntry | null> => {
      const dirUrl = DATA_BASE + encodeURIComponent(dir.name) + '/';
      try {
        const head = await fetch(dirUrl + 'project.yrp', { method: 'HEAD', cache: 'no-store' });
        if (!head.ok) return null;
        return {
          kind: 'dir',
          fileName: dir.name,
          title: dir.name,
          url: dirUrl,
          mtime: head.headers.get('Last-Modified') || dir.mtime || '',
          size: Number(head.headers.get('Content-Length')) || 0,
        };
      } catch {
        return null;
      }
    })
  );

  return [...entries, ...dirEntries.filter((e): e is ServerProjectEntry => e !== null)].sort((a, b) =>
    (b.mtime || '').localeCompare(a.mtime || '')
  );
}

/**
 * 判定打开服务器家谱后能获得的权限：
 * - 设置了只读密码：打开时必须输入密码；同时设了编辑密码时，只读密码 → 只读浏览、编辑密码 → 可编辑；
 *   **没设编辑密码时，只读密码就是唯一钥匙，输入它即可编辑**（否则永远无法编辑、也进不了设置去设编辑密码）
 * - 编辑密码优先：手上有口令时先按输入的口令判定，本机保活的只读口令不会盖过刚输入的编辑密码
 * - 未设置只读密码：直接进入家谱树；设有编辑密码时先只读浏览（编辑需输入编辑密码）
 * - 靠恢复代码解开的：重置密码前只给只读状态（由调用方随即弹出重置密码流程）
 */
async function resolveUnlockMode(
  project: FamilyProject,
  password: string | undefined,
  serverName: string,
  viaRecovery = false
): Promise<ServerUnlockMode> {
  const viewHash = project.meta.viewPasswordHash;
  const editHash = project.meta.hasPassword ? project.meta.passwordHash : undefined;
  const scope = webUnlockScope(project.meta.familyName, serverName);
  if (viaRecovery) return 'view';
  // 本地已用编辑密码解锁：直接获得编辑权限
  if (hasWebUnlock(scope)) return 'edit';
  if (password) {
    // 明确提交了口令：按这把口令判定（服务器密文可能是用本机保活的只读口令解开的，输入的则是编辑密码）
    const inputHash = await sha256(password);
    if (editHash && inputHash === editHash) return 'edit';
    if (viewHash && inputHash === viewHash) return editHash ? 'view' : 'edit';
    if (viewHash || editHash) throw new Error('PASSWORD_REQUIRED_OR_INCORRECT');
    return 'edit';
  }
  if (!viewHash) return editHash ? 'view' : 'edit';
  // 本地已记住只读密码（最长保活）：直接放行；没有编辑密码时它同时也是编辑权限
  if (hasWebViewUnlock(scope)) return editHash ? 'view' : 'edit';
  throw new Error('PASSWORD_REQUIRED_OR_INCORRECT');
}

/** 下载并解包服务器上的某个家谱档案 */
export async function loadServerProject(entry: ServerProjectEntry, password?: string): Promise<LoadedServerProject> {
  if (entry.kind === 'dir') {
    let fetched: Awaited<ReturnType<typeof fetchArchiveBytes>>;
    try {
      fetched = await fetchArchiveBytes(entry.url + 'project.yrp', entry.fileName, password);
    } catch (err) {
      // 密封档案只认只读密码（解密口令）：本机已保活只读口令时，用户输入的可能是编辑密码。
      // 改用保活口令解出内容，再由 resolveUnlockMode 按输入的口令决定权限。
      const vault = archivePassword(entry.fileName);
      if (!password || !vault || password === vault) throw err;
      fetched = await fetchArchiveBytes(entry.url + 'project.yrp', entry.fileName);
    }
    const { bytes, viaRecovery, usedSecret } = fetched;
    if (!isYrpMagic(bytes)) throw new Error('工程数据文件头无效');
    const project = JSON.parse(new TextDecoder().decode(bytes.slice(YRP_HEADER_SIZE))) as FamilyProject;
    if (!project.meta || !project.persons) throw new Error('不是有效的谱脉家谱档案');
    const unlock = await resolveUnlockMode(project, password, entry.fileName, viaRecovery);
    // 口令保活由 fetchArchiveBytes 负责：只有真的用口令解开密文才记住（恢复代码解开的绝不保活）
    // 媒体直接引用服务器 URL（不占内存），同时记录映射供保存时还原
    rewriteMediaPaths(project, (original) => {
      const rel = extractMediaRel(original);
      if (!rel) return original;
      const src = entry.url + 'media/' + encodeRelPath(rel);
      mediaRefs.set(src, { relPath: rel, originalPath: original });
      return src;
    });
    return { project, unlock, viaRecovery, usedSecret };
  }

  const res = await fetch(entry.url, { cache: 'no-store' });
  if (!res.ok) throw new Error(`下载失败（HTTP ${res.status}）`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (entry.fileName.toLowerCase().endsWith('.yrj')) {
    // 加密档案解密即拥有编辑权
    const project = await unpackYrjBytes(bytes, password);
    return { project, unlock: 'edit', viaRecovery: false };
  }
  const project = JSON.parse(new TextDecoder().decode(bytes)) as FamilyProject;
  if (!project.meta || !project.persons) throw new Error('不是有效的谱脉家谱 JSON 文件');
  const unlock = await resolveUnlockMode(project, password, entry.fileName);
  return { project, unlock, viaRecovery: false };
}

/**
 * 保存前整理工程数据：
 *  - blob:（.yrj 加载的媒体）→ 取回字节，路径还原为包内原始路径
 *  - /data/ 媒体（文件夹档案）→ 无需上传，路径还原为原绝对路径
 *  - data:（网页新上传的媒体）→ 转成 media 新文件，路径写为 /media/<相对>
 */
async function packProjectForSave(
  project: FamilyProject,
  /** 目录型档案的目录名；null 表示文件型档案（整包保存，不做 data URL 去重） */
  mediaScope: string | null
): Promise<{
  packed: FamilyProject;
  media: Map<string, Uint8Array>;
  freshMedia: Set<string>;
}> {
  const packed = JSON.parse(JSON.stringify(project)) as FamilyProject;
  const media = new Map<string, Uint8Array>();
  const freshMedia = new Set<string>();

  await rewriteMediaPathsAsync(packed, async (value) => {
    if (value.startsWith('blob:')) {
      const ref = mediaRefs.get(value);
      if (!ref) return value;
      if (!media.has(ref.relPath)) {
        const buf = new Uint8Array(await (await fetch(value)).arrayBuffer());
        media.set(ref.relPath, buf);
      }
      return ref.originalPath;
    }
    if (value.startsWith('/data/') && value.includes('/media/')) {
      const ref = mediaRefs.get(value);
      if (ref) return ref.originalPath;
      const rel = extractMediaRel(value);
      return rel ? `/media/${rel}` : value;
    }
    if (value.startsWith('data:')) {
      // 同一档案的同一 data URL 只上传一次：重复保存时复用已上传的相对路径
      const cacheKey = mediaScope ? `${mediaScope}|${value}` : null;
      if (cacheKey) {
        const cached = uploadedDataUrls.get(cacheKey);
        if (cached) return `/media/${cached}`;
      }
      const { relPath, bytes } = dataUrlToMediaFile(value);
      if (cacheKey) uploadedDataUrls.set(cacheKey, relPath);
      media.set(relPath, bytes);
      freshMedia.add(relPath);
      return `/media/${relPath}`;
    }
    return value;
  });

  return { packed, media, freshMedia };
}

/**
 * 网页版「导出 YRJ 档案」前整理工程与附件：
 *  - 工程内媒体路径统一改写为 `/media/<相对路径>`（与桌面版导出包结构一致）；
 *  - 取回工程实际引用的附件字节（服务器 /data URL、解包后的 blob:、内嵌 data:），
 *    key 为 media/ 之后的相对路径；服务器 media/ 下未被引用的残留文件不打包。
 */
export async function packProjectMediaForYrjExport(
  project: FamilyProject,
  onProgress?: (done: number, total: number) => void
): Promise<{ packed: FamilyProject; media: Map<string, Uint8Array> }> {
  const packed = JSON.parse(JSON.stringify(project)) as FamilyProject;
  const media = new Map<string, Uint8Array>();

  const fields: Array<{ get: () => string | undefined; set: (v: string | undefined) => void }> = [];
  Object.values(packed.persons || {}).forEach((person: Person) => {
    fields.push({ get: () => person.avatar, set: (v) => { person.avatar = v; } });
    fields.push({ get: () => person.avatarRect, set: (v) => { person.avatarRect = v; } });
    (person.photos || []).forEach((photo) => {
      fields.push({ get: () => photo.path, set: (v) => { photo.path = v as string; } });
    });
    (person.audioFiles || []).forEach((audio) => {
      fields.push({ get: () => audio.path, set: (v) => { audio.path = v as string; } });
    });
    (person.videoFiles || []).forEach((video) => {
      fields.push({ get: () => video.path, set: (v) => { video.path = v as string; } });
      fields.push({ get: () => video.thumbnail, set: (v) => { video.thumbnail = v; } });
    });
  });

  const fetchers = new Map<string, () => Promise<Uint8Array>>();
  const dataUrlRel = new Map<string, string>();
  for (const field of fields) {
    const value = field.get();
    if (!value) continue;
    if (value.startsWith('data:')) {
      let rel = dataUrlRel.get(value);
      if (!rel) {
        const { relPath, bytes } = dataUrlToMediaFile(value);
        rel = relPath;
        dataUrlRel.set(value, rel);
        media.set(rel, bytes);
      }
      field.set(`/media/${rel}`);
      continue;
    }
    if (value.startsWith('blob:')) {
      const ref = mediaRefs.get(value);
      if (!ref) continue;
      if (!fetchers.has(ref.relPath) && !media.has(ref.relPath)) {
        fetchers.set(ref.relPath, async () => new Uint8Array(await (await fetch(value)).arrayBuffer()));
      }
      field.set(`/media/${ref.relPath}`);
      continue;
    }
    if (value.startsWith('/data/') && value.includes('/media/')) {
      const rel = mediaRefs.get(value)?.relPath || extractMediaRel(value);
      if (!rel) continue;
      if (!fetchers.has(rel) && !media.has(rel)) {
        fetchers.set(rel, async () => {
          const res = await fetch(value, { cache: 'no-store' });
          if (!res.ok) throw new Error(`读取附件失败（HTTP ${res.status}）：${rel}`);
          return new Uint8Array(await res.arrayBuffer());
        });
      }
      field.set(`/media/${rel}`);
    }
  }

  let done = 0;
  const total = fetchers.size;
  onProgress?.(0, total);
  for (const [rel, load] of fetchers) {
    media.set(rel, await load());
    done += 1;
    onProgress?.(done, total);
  }
  return { packed, media };
}

// 与容器内 media-api 的 HISTORY_KINDS 保持一致：头像不参与转码，但要随历史版本留存
const HISTORY_MEDIA_KINDS = ['photo/', 'video/', 'audio/', 'avatar/'];

function isHistoryMediaKind(rel: string): boolean {
  return HISTORY_MEDIA_KINDS.some((kind) => rel.startsWith(kind));
}

function normalizeCollectedMediaRel(value: string | undefined): string | null {
  if (!value) return null;
  const posix = value.replace(/\\/g, '/');
  if (posix.startsWith('data:') || posix.startsWith('blob:') || posix.startsWith('http')) return null;
  if (!posix.includes('/media/')) return null;
  const rel = extractMediaRel(posix);
  return rel && isHistoryMediaKind(rel) ? rel : null;
}

/** 收集工程内实际引用的服务器附件相对路径（photo/video/audio/avatar/**） */
function collectProjectMediaRels(project: FamilyProject): string[] {
  const rels = new Set<string>();
  const add = (value?: string) => {
    const rel = normalizeCollectedMediaRel(value);
    if (rel) rels.add(rel);
  };
  Object.values(project.persons || {}).forEach((person: Person) => {
    add(person.avatar);
    add(person.avatarRect);
    (person.photos || []).forEach((photo) => add(photo.path));
    (person.audioFiles || []).forEach((audio) => add(audio.path));
    (person.videoFiles || []).forEach((video) => {
      add(video.path);
      add(video.thumbnail);
    });
  });
  return [...rels];
}

function projectFromYrpBytes(bytes: Uint8Array): FamilyProject | null {
  if (!isYrpMagic(bytes)) return null;
  try {
    const parsed = JSON.parse(new TextDecoder().decode(bytes.slice(YRP_HEADER_SIZE))) as FamilyProject;
    return parsed.meta && parsed.persons ? parsed : null;
  } catch {
    return null;
  }
}

async function postArchiveApi<T>(endpoint: string, body: unknown): Promise<T> {
  const res = await fetch(ARCHIVE_API_BASE + endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    cache: 'no-store',
  });
  let data: T & { error?: string } | null = null;
  try {
    data = (await res.json()) as T & { error?: string };
  } catch {
    data = null;
  }
  if (!res.ok || !data || data.error) {
    throw new Error(data?.error || `历史附件服务请求失败（HTTP ${res.status}）`);
  }
  return data;
}

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

async function backupHistoryMedia(
  dirName: string,
  dirUrl: string,
  ts: number,
  rels: string[]
): Promise<string[]> {
  const unique = [...new Set(rels.filter(isHistoryMediaKind))];
  const manifestUrl = dirUrl + HISTORY_DIR + `v-${ts}.media.json`;
  const encodeManifest = (files: string[]) =>
    new TextEncoder().encode(JSON.stringify({ version: 1, files }, null, 2));
  // 先声明引用、再备份附件：服务端按「清单里没出现的备份一律视为孤儿」清理历史附件，
  // 如果先备份后写清单，清单写入失败或另一台设备此时触发清理，刚备份的附件会被当成孤儿删除。
  await putBytes(manifestUrl, encodeManifest(unique));
  const missing = new Set<string>();
  for (const batch of chunk(unique, 200)) {
    const result = await postArchiveApi<{ missing?: unknown; errors?: unknown }>('history/link', { archive: dirName, rels: batch });
    if (Array.isArray(result.missing)) {
      result.missing.forEach((rel) => typeof rel === 'string' && missing.add(rel));
    }
    if (Array.isArray(result.errors) && result.errors.length) {
      // 服务端把权限/磁盘这类真错误一起回传，避免只剩「附件不存在」这种误导结论
      console.warn('历史附件备份报错:', result.errors.filter((e) => typeof e === 'string'));
    }
  }
  const available = unique.filter((rel) => !missing.has(rel));
  // 确认不存在的附件等备份结束后再从清单剔除；多声明的引用只会让清理少删，不会误删
  if (available.length !== unique.length) {
    await putBytes(manifestUrl, encodeManifest(available));
  }
  return available;
}

async function restoreHistoryMedia(dirName: string, rels: Set<string>): Promise<void> {
  const unique = [...rels].filter(isHistoryMediaKind);
  for (const batch of chunk(unique, 200)) {
    const result = await postArchiveApi<{ missing?: unknown; errors?: unknown }>('history/restore', { archive: dirName, rels: batch });
    if (Array.isArray(result.missing) && result.missing.length) {
      console.warn('历史附件恢复未全部成功:', result.missing);
    }
    if (Array.isArray(result.errors) && result.errors.length) {
      console.warn('历史附件恢复报错:', result.errors.filter((e) => typeof e === 'string'));
    }
  }
}

function historyTsFromVersionUrl(versionUrl: string): number {
  const name = decodeURIComponent(versionUrl.split('?')[0].split('/').pop() || '');
  const match = HISTORY_NAME_RE.exec(name);
  const ts = Number(match?.[1] || 0);
  return Number.isFinite(ts) ? ts : 0;
}

async function fetchHistoryMediaManifest(dirUrl: string, ts: number): Promise<Set<string> | null> {
  if (!ts) return null;
  try {
    const res = await fetch(dirUrl + HISTORY_DIR + `v-${ts}.media.json`, { cache: 'no-store' });
    if (!res.ok) return null;
    const data = (await res.json()) as { files?: unknown };
    if (!Array.isArray(data?.files)) return null;
    return new Set(data.files.filter((rel): rel is string => typeof rel === 'string' && isHistoryMediaKind(rel)));
  } catch {
    return null;
  }
}

/**
 * 保存前把服务器上当前的 project.yrp 留存为历史版本，并按时间桶清理多余快照。
 * 档案要求加密时留存副本也必须是密文：正常情况服务器上的旧文件本来就是密文，
 * 原样留存即可；只有「旧文件还是明文、而档案已启用只读密码」这个转换窗口
 * （刚设口令的那次保存、或换钥中途失败）需要先密封再写，密封不了就跳过留存，
 * 绝不在密文档案旁边留一份可直接读出的旧家谱。
 */
async function snapshotHistoryBeforeSave(
  dirName: string,
  dirUrl: string,
  newYrpBytes: Uint8Array,
  viewPasswordHash?: string,
  password?: string,
  previous?: { bytes: Uint8Array<ArrayBuffer>; lastModified: string | null }
): Promise<HistorySnapshotResult | null> {
  try {
    let oldBytes: Uint8Array<ArrayBuffer>;
    let lastModified: string | null = null;
    if (previous) {
      oldBytes = previous.bytes;
      lastModified = previous.lastModified;
    } else {
      const res = await fetch(dirUrl + 'project.yrp', { cache: 'no-store' });
      if (!res.ok) return null;
      lastModified = res.headers.get('Last-Modified');
      oldBytes = new Uint8Array(await res.arrayBuffer());
    }
    // 密文档案每次密封的 salt/iv 都不同，内容比较要在明文之间做，留存仍保存原密文
    let compareBase: Uint8Array<ArrayBuffer> = oldBytes;
    let storeBytes: Uint8Array<ArrayBuffer> = oldBytes;
    if (isSealed(oldBytes)) {
      try {
        compareBase = await openSealedBytes(oldBytes, archivePassword(dirName));
      } catch {
        compareBase = oldBytes;
      }
    } else if (archiveRequiresEncryption(viewPasswordHash)) {
      // 明文旧内容 + 档案已要求加密：密封后才允许进历史目录
      storeBytes = await sealTextForWrite(dirName, viewPasswordHash, oldBytes, password);
    }
    if (bytesEqual(compareBase, newYrpBytes)) return null;
    let ts = Date.parse(lastModified || '');
    if (!Number.isFinite(ts) || ts <= 0) ts = Date.now();
    if (ts > Date.now()) ts = Date.now();
    await putBytes(dirUrl + HISTORY_DIR + `v-${ts}.yrp`, storeBytes);

    let snapshot: HistorySnapshotResult | null = null;
    const oldProject = projectFromYrpBytes(compareBase);
    if (oldProject) {
      const rels = collectProjectMediaRels(oldProject);
      try {
        const backedRels = await backupHistoryMedia(dirName, dirUrl, ts, rels);
        snapshot = { ts, rels: backedRels };
      } catch (err) {
        console.warn('历史附件备份失败（不影响正常保存）:', err);
      }
    }

    await pruneHistoryVersions(dirUrl, dirName);
    return snapshot;
  } catch (err) {
    // 历史版本只是兜底，失败不影响正常保存
    console.warn('保存历史版本失败（不影响正常保存）:', err);
    return null;
  }
}

/** 写入 sync.json：更新时间与桌面版同步机制对齐 */
async function updateServerSyncMeta(
  dirUrl: string,
  familyName: string,
  project: FamilyProject,
  projectSize: number
): Promise<void> {
  try {
    const metaRes = await fetch(dirUrl + 'sync.json', { cache: 'no-store' });
    const prev = metaRes.ok ? await metaRes.json() : {};
    const meta = {
      revision: (Number(prev?.revision) || 0) + 1,
      updatedAt: new Date().toISOString(),
      projectUpdatedAt: project.meta.updatedAt || new Date().toISOString(),
      device: '网页版',
      mediaCount: countMediaRefs(project),
      familyName,
      projectSize,
    };
    await putBytes(dirUrl + 'sync.json', new TextEncoder().encode(JSON.stringify(meta, null, 2)));
  } catch {
    // 元信息写入失败不阻塞保存（下次桌面版推送会补上）
  }
}

/** 把当前工程保存回服务器（file 格式整包 PUT；dir 格式写 project.yrp + 新媒体 + sync.json） */
export async function saveServerProject(
  target: ServerTarget,
  project: FamilyProject,
  password?: string
): Promise<{ savedMedia: number }> {
  const { packed, media, freshMedia } = await packProjectForSave(
    project,
    target.kind === 'dir' ? target.name : null
  );

  if (target.kind === 'file') {
    const { buildYrjBytes } = await import('./yrjBrowser');
    const bytes = await buildYrjBytes(packed, password, media);
    await putBytes(DATA_BASE + encodeURIComponent(target.name), bytes);
    return { savedMedia: media.size };
  }

  const dirUrl = DATA_BASE + encodeURIComponent(target.name) + '/';

  // 新增媒体逐个上传（已存在的服务器文件不动）；失败时清空去重缓存，保证重试会重新上传
  let savedMedia = 0;
  try {
    for (const rel of freshMedia) {
      const bytes = media.get(rel);
      if (!bytes) continue;
      await putBytes(dirUrl + 'media/' + encodeRelPath(rel), bytes);
      savedMedia++;
    }
  } catch (err) {
    uploadedDataUrls.clear();
    throw err;
  }

  // 工程数据：覆盖前先把旧版本存入历史版本
  const yrpBytes = encodeYrp(packed);
  // 顺带取回服务器上当前那份密文：重密封时沿用同一把 DEK，纸上的恢复代码继续有效
  let previous: { bytes: Uint8Array<ArrayBuffer>; lastModified: string | null } | undefined;
  try {
    const res = await fetch(dirUrl + 'project.yrp', { cache: 'no-store' });
    if (res.ok) {
      previous = { bytes: new Uint8Array(await res.arrayBuffer()), lastModified: res.headers.get('Last-Modified') };
    }
  } catch {
    // 取不到就当没有旧版本，不影响保存
  }
  await snapshotHistoryBeforeSave(target.name, dirUrl, yrpBytes, packed.meta?.viewPasswordHash, password, previous);
  // 密封只用「解密口令」（打开档案时存进保活），不能用传进来的编辑密码，
  // 否则编辑后写回的密文换了一把钥匙，下次用解密口令反而打不开。
  await putBytes(
    dirUrl + 'project.yrp',
    await sealTextForWrite(target.name, packed.meta?.viewPasswordHash, yrpBytes, password, previous?.bytes)
  );

  await updateServerSyncMeta(dirUrl, packed.meta.familyName || target.name, packed, yrpBytes.length);

  return { savedMedia };
}

/** 清理为可用的档案目录名（去掉路径分隔符与非法字符） */
function sanitizeDirName(raw: string): string {
  const cleaned = raw
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[.\s]+|[.\s]+$/g, '');
  const name = cleaned.slice(0, 60).trim() || '谱脉家谱';
  return name === '.' || name === '..' ? '谱脉家谱' : name;
}

/** 读取服务器数据目录已有名称（失败时返回空列表，不阻塞创建） */
async function listServerDataNames(): Promise<string[]> {
  try {
    const res = await fetch(DATA_BASE, { cache: 'no-store' });
    if (res.ok) {
      const list = (await res.json()) as Array<{ name?: string }>;
      return list.map((item) => String(item?.name || '')).filter(Boolean);
    }
  } catch {
    // 列目录失败时不阻塞创建，直接尝试使用基础名称
  }
  return [];
}

/** 选一个未占用的目录名：重名时自动追加序号（-2、-3…） */
async function pickServerDirName(base: string): Promise<string> {
  const existingNames = await listServerDataNames();
  const existingLower = new Set(existingNames.map((n) => n.toLowerCase()));
  const isTaken = (name: string) => existingLower.has(name.toLowerCase()) || existingNames.includes(name);
  let name = base;
  for (let i = 2; isTaken(name) && i < 1000; i++) {
    name = `${base}-${i}`;
  }
  return name;
}

/**
 * 网页版新建家谱：在服务器数据目录创建新的文件夹档案
 * （<家谱名>/project.yrp + sync.json），目录重名时自动追加序号（-2、-3…）。
 */
export async function createServerProjectDir(project: FamilyProject, password?: string): Promise<ServerTarget> {
  const fallbackName = project.meta?.surname ? `${project.meta.surname}氏家谱` : '谱脉家谱';
  const name = await pickServerDirName(sanitizeDirName(project.meta?.familyName || fallbackName));
  const target: ServerTarget = { kind: 'dir', name };
  await saveServerProject(target, project, password);
  return target;
}

/**
 * 网页版导入本地 .yrj 档案：解包展开为服务器文件夹档案
 * （<目录>/project.yrp + media/** + sync.json），而不是把 .yrj 原样存成单文件。
 * 目录以导入文件名命名（重名时自动追加序号，如 周氏-2）。
 */
export async function saveYrjProjectAsServerDir(
  fileName: string,
  project: FamilyProject,
  password?: string
): Promise<ServerTarget> {
  const base = sanitizeDirName(fileName.replace(/\.yrj$/i, '').trim() || project.meta?.familyName || '');
  const name = await pickServerDirName(base);
  const target: ServerTarget = { kind: 'dir', name };

  // 档案自带的只读密码即服务器上的解密口令：先确认口令对得上，再上传任何媒体，
  // 否则宁可中断，也不要出现「明文写回 + 口令校验不过」的半导入状态。
  if (project.meta?.viewPasswordHash) {
    if (!password || (await sha256(password)) !== project.meta.viewPasswordHash) {
      throw new Error('导入的档案设有只读密码，请用该密码打开后再导入（它会作为服务器档案的解密口令）。');
    }
    rememberArchivePassword(name, password);
  }
  const dirUrl = DATA_BASE + encodeURIComponent(name) + '/';

  // 解包出的媒体（blob: / data:）上传到 <目录>/media/**，并把工程里的路径改写为服务器 URL
  const uploadedBlobs = new Map<string, string>();
  const uploadedDataUrls = new Map<string, string>();
  await rewriteMediaPathsAsync(project, async (value) => {
    if (value.startsWith('blob:')) {
      const cached = uploadedBlobs.get(value);
      if (cached) return cached;
      const ref = mediaRefs.get(value);
      if (!ref) return value;
      const bytes = new Uint8Array(await (await fetch(value)).arrayBuffer());
      const url = dirUrl + 'media/' + encodeRelPath(ref.relPath);
      await putBytes(url, bytes);
      uploadedBlobs.set(value, url);
      mediaRefs.set(url, { relPath: ref.relPath, originalPath: ref.originalPath });
      return url;
    }
    if (value.startsWith('data:')) {
      const cached = uploadedDataUrls.get(value);
      if (cached) return cached;
      const { relPath, bytes } = dataUrlToMediaFile(value);
      const url = dirUrl + 'media/' + encodeRelPath(relPath);
      await putBytes(url, bytes);
      uploadedDataUrls.set(value, url);
      mediaRefs.set(url, { relPath, originalPath: `/media/${relPath}` });
      return url;
    }
    return value;
  });
  // 全部改写完成后释放解包时创建的 blob URL
  for (const blobUrl of uploadedBlobs.keys()) {
    mediaRefs.delete(blobUrl);
    URL.revokeObjectURL(blobUrl);
  }

  await saveServerProject(target, project, password);
  return target;
}

// ==================== 文件夹档案的历史版本 ====================

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function serverDirUrl(dirName: string): string {
  return DATA_BASE + encodeURIComponent(dirName) + '/';
}

/** 把工程中的媒体路径改写为服务器文件夹档案 URL，并登记保存时的还原映射 */
function rewriteMediaPathsToServer(project: FamilyProject, dirUrl: string): void {
  rewriteMediaPaths(project, (original) => {
    const rel = extractMediaRel(original);
    if (!rel) return original;
    const src = dirUrl + 'media/' + encodeRelPath(rel);
    mediaRefs.set(src, { relPath: rel, originalPath: original });
    return src;
  });
}

/** 历史版本预览优先指向附件备份；没有备份清单的旧快照仍回退到当前媒体目录 */
function rewriteHistoryMediaPaths(
  project: FamilyProject,
  dirUrl: string,
  manifestRels: Set<string> | null
): void {
  rewriteMediaPaths(project, (original) => {
    const rel = extractMediaRel(original);
    if (!rel) return original;
    const useHistoryMedia = !!manifestRels && manifestRels.has(rel);
    const src = dirUrl + (useHistoryMedia ? 'history/media/' : 'media/') + encodeRelPath(rel);
    mediaRefs.set(src, { relPath: rel, originalPath: original });
    return src;
  });
}

async function listHistoryVersions(dirUrl: string): Promise<ServerHistoryVersion[]> {
  try {
    const res = await fetch(dirUrl + HISTORY_DIR, { cache: 'no-store' });
    if (!res.ok) return [];
    const list = (await res.json()) as Array<{ name?: string; type?: string; size?: number }>;
    return list
      .filter((item) => item.type === 'file' && !!item.name && HISTORY_NAME_RE.test(item.name))
      .map((item) => {
        const name = item.name as string;
        const ts = Number(HISTORY_NAME_RE.exec(name)?.[1] || 0);
        return { ts, url: dirUrl + HISTORY_DIR + encodeURIComponent(name), size: item.size || 0 };
      })
      .filter((v) => v.ts > 0)
      .sort((a, b) => b.ts - a.ts);
  } catch {
    return [];
  }
}

/**
 * 历史版本保留策略（versions 按 ts 倒序）：
 *  - 最新一份始终保留（对应「最近一次修改」）
 *  - 1 天内的其余快照丢弃
 *  - 1~35 天：每个自然日保留最新一份（覆盖「前一天」「前一周」「前一个月」）
 *  - 35~400 天：每个自然月保留最新一份（→「前一年」）
 *  - 400 天以上：每个自然年保留最新一份，最多 5 年
 */
function selectHistoryKeep(versions: ServerHistoryVersion[], now: number): Set<ServerHistoryVersion> {
  const sorted = [...versions].sort((a, b) => b.ts - a.ts);
  const keep = new Set<ServerHistoryVersion>();
  const dayKeys = new Set<string>();
  const monthKeys = new Set<string>();
  const yearKeys = new Set<string>();
  sorted.forEach((v, idx) => {
    if (idx === 0) {
      keep.add(v);
      return;
    }
    const age = now - v.ts;
    if (age < DAY_MS) return;
    const d = new Date(v.ts);
    if (age < 35 * DAY_MS) {
      const key = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
      if (!dayKeys.has(key)) {
        dayKeys.add(key);
        keep.add(v);
      }
    } else if (age < 400 * DAY_MS) {
      const key = `${d.getFullYear()}-${d.getMonth()}`;
      if (!monthKeys.has(key)) {
        monthKeys.add(key);
        keep.add(v);
      }
    } else if (yearKeys.size < 5) {
      const key = `${d.getFullYear()}`;
      if (!yearKeys.has(key)) {
        yearKeys.add(key);
        keep.add(v);
      }
    }
  });
  return keep;
}

async function pruneHistoryVersionsViaWebDav(dirUrl: string, keep: Set<ServerHistoryVersion>): Promise<void> {
  const keepTs = new Set([...keep].map((v) => v.ts));
  try {
    const res = await fetch(dirUrl + HISTORY_DIR, { cache: 'no-store' });
    if (!res.ok) return;
    const list = (await res.json()) as Array<{ name?: string; type?: string }>;
    for (const item of list) {
      if (item.type !== 'file' || !item.name) continue;
      const name = item.name;
      const versionMatch = HISTORY_NAME_RE.exec(name);
      const manifestMatch = HISTORY_MEDIA_NAME_RE.exec(name);
      const match = versionMatch || manifestMatch;
      if (!match) continue;
      if (keepTs.has(Number(match[1]))) continue;
      try {
        await fetch(dirUrl + HISTORY_DIR + encodeURIComponent(name), { method: 'DELETE' });
      } catch {
        // 单个删除失败忽略，下次保存时再清理
      }
    }
  } catch {
    // 列目录失败时无法清理，下次保存再试
  }
}

/** 清理被服务端跳过时提醒用户（同一原因 24 小时内只提醒一次）。
 *  跳过本身是为了避免误删，但附件会一直留着，不提示的话用户只会觉得存储占用只增不减。 */
const pruneNoticeAt = new Map<string, number>();
const PRUNE_NOTICE_INTERVAL = 24 * 60 * 60 * 1000;
/** 清理被跳过时在 window 上派发的事件，由 MainLayout 弹出提示 */
export const HISTORY_PRUNE_SKIPPED_EVENT = 'week:history-prune-skipped';

function noticePruneSkipped(reason: unknown): void {
  const text = typeof reason === 'string' && reason ? reason : '服务端未能确认历史附件的引用关系';
  console.warn('历史附件清理已跳过:', text);
  const last = pruneNoticeAt.get(text) || 0;
  if (Date.now() - last < PRUNE_NOTICE_INTERVAL) return;
  pruneNoticeAt.set(text, Date.now());
  window.dispatchEvent(new CustomEvent(HISTORY_PRUNE_SKIPPED_EVENT, { detail: { text } }));
}

async function pruneHistoryVersions(dirUrl: string, dirName: string): Promise<void> {
  const versions = await listHistoryVersions(dirUrl);
  const keep = selectHistoryKeep(versions, Date.now());
  // listHistoryVersions 列目录失败时会返回空列表，这里得到的就是空的保留集合。
  // 此时既不能调用清理接口，也不能走 WebDAV 降级——两条路径都会把全部历史版本删光。
  if (keep.size === 0) return;
  try {
    const result = await postArchiveApi<{ aborted?: boolean; reason?: string }>('history/prune', { archive: dirName, keepTs: [...keep].map((v) => v.ts) });
    if (result.aborted) noticePruneSkipped(result.reason);
  } catch {
    // 附件备份服务不可用时，至少按旧方式清理快照和清单；不再冒险删除未知引用。
    await pruneHistoryVersionsViaWebDav(dirUrl, keep);
  }
}

function pickHistorySlots(versions: ServerHistoryVersion[], now: number): ServerHistorySlot[] {
  const sorted = [...versions].sort((a, b) => b.ts - a.ts);
  const used = new Set<ServerHistoryVersion>();
  return HISTORY_SLOTS.map((slot) => {
    const version = sorted.find((v) => !used.has(v) && now - v.ts >= slot.minAgeMs) || null;
    if (version) used.add(version);
    return { key: slot.key, label: slot.label, version };
  });
}

/** 首页历史版本弹窗数据：当前档案的编辑密码哈希 + 5 个时间槽位 */
export async function fetchServerHistoryInfo(entry: ServerProjectEntry): Promise<ServerHistoryInfo> {
  const dirUrl = entry.url;
  const [versions, loaded] = await Promise.all([
    listHistoryVersions(dirUrl),
    fetchArchiveBytes(dirUrl + 'project.yrp', entry.fileName),
  ]);
  const bytes = loaded.bytes;
  if (!isYrpMagic(bytes)) throw new Error('工程数据文件头无效');
  const project = JSON.parse(new TextDecoder().decode(bytes.slice(YRP_HEADER_SIZE))) as FamilyProject;
  const editPasswordHash =
    project.meta?.hasPassword && project.meta?.passwordHash ? project.meta.passwordHash : undefined;
  return {
    editPasswordHash,
    familyName: project.meta?.familyName,
    slots: pickHistorySlots(versions, Date.now()),
  };
}

/**
 * 读取历史版本快照的明文。历史可能密封在旧一代只读密码下（改口令时刻意不重密封），
 * 所以先试本机保活口令，再试用户现填的口令（改密码之前的只读密码）；**解开成功也不写回保活**——
 * 旧口令一旦被当作当前解密口令，下一次自动保存就按它重新密封，档案会被换成另一把钥匙锁死。
 */
async function fetchHistoryBytes(url: string, dirName: string, password?: string): Promise<Uint8Array> {
  const res = await fetch(url, { cache: 'no-store' });
  if (!res.ok) throw new Error(`下载失败（HTTP ${res.status}）`);
  const raw = new Uint8Array(await res.arrayBuffer());
  if (!isSealed(raw)) return raw;
  const candidates = [...new Set([archivePassword(dirName), password].filter((c): c is string => !!c))];
  for (const candidate of candidates) {
    try {
      return await openSealedBytes(raw, candidate);
    } catch {
      // 这把不对，试下一个候选
    }
  }
  throw new Error(ARCHIVE_DECRYPT_ERROR);
}

/** 读取某个历史版本用于只读预览（优先使用已备份的附件） */
export async function loadServerHistoryVersion(
  dirName: string,
  versionUrl: string,
  password?: string
): Promise<FamilyProject> {
  const bytes = await fetchHistoryBytes(versionUrl, dirName, password);
  if (!isYrpMagic(bytes)) throw new Error('历史版本文件头无效');
  const project = JSON.parse(new TextDecoder().decode(bytes.slice(YRP_HEADER_SIZE))) as FamilyProject;
  if (!project.meta || !project.persons) throw new Error('不是有效的谱脉家谱档案');
  const dirUrl = serverDirUrl(dirName);
  const ts = historyTsFromVersionUrl(versionUrl);
  const manifest = await fetchHistoryMediaManifest(dirUrl, ts);
  rewriteHistoryMediaPaths(project, dirUrl, manifest);
  return project;
}

/**
 * 恢复到历史版本：先把当前版本存入历史（保证恢复本身也可回退），
 * 再把选中版本写回 project.yrp 并更新 sync.json。返回恢复后的工程（媒体为服务器 URL）。
 * 恢复的是当年的内容，不是当年的口令：口令字段一律沿用服务器当前档案的，
 * 否则把旧版本写回去会连同哈希一起回退，档案就换成旧钥匙锁死了。
 */
export async function restoreServerHistoryVersion(
  dirName: string,
  versionUrl: string,
  password?: string
): Promise<FamilyProject> {
  const bytes = await fetchHistoryBytes(versionUrl, dirName, password);
  if (!isYrpMagic(bytes)) throw new Error('历史版本文件头无效');
  const parsed = JSON.parse(new TextDecoder().decode(bytes.slice(YRP_HEADER_SIZE))) as FamilyProject;
  if (!parsed.meta || !parsed.persons) throw new Error('不是有效的谱脉家谱档案');

  const dirUrl = serverDirUrl(dirName);
  let currentMeta: FamilyProject['meta'] | undefined;
  let currentRels: string[] = [];
  // 服务器上当前那份密文：重密封恢复后的内容时沿用它的 DEK 与恢复代码包裹（blobB 不丢）
  let previous: { bytes: Uint8Array<ArrayBuffer>; lastModified: string | null } | undefined;
  try {
    const rawRes = await fetch(dirUrl + 'project.yrp', { cache: 'no-store' });
    if (rawRes.ok) {
      previous = {
        bytes: new Uint8Array(await rawRes.arrayBuffer()),
        lastModified: rawRes.headers.get('Last-Modified'),
      };
    }
    const cur = await fetchArchiveBytes(dirUrl + 'project.yrp', dirName, undefined, true);
    const currentProject = projectFromYrpBytes(cur.bytes);
    if (currentProject) {
      currentMeta = currentProject.meta;
      currentRels = collectProjectMediaRels(currentProject);
    }
  } catch {
    // 读不到当前档案时按快照自带的口令字段处理，不阻断恢复
  }

  const restored: FamilyProject = {
    ...parsed,
    meta: {
      ...parsed.meta,
      updatedAt: new Date().toISOString(),
      viewPasswordHash: currentMeta ? currentMeta.viewPasswordHash : parsed.meta.viewPasswordHash,
      hasPassword: currentMeta ? currentMeta.hasPassword : parsed.meta.hasPassword,
      passwordHash: currentMeta ? currentMeta.passwordHash : parsed.meta.passwordHash,
    },
  };
  const yrpBytes = encodeYrp(restored);
  const selectedTs = historyTsFromVersionUrl(versionUrl);
  const selectedManifest = await fetchHistoryMediaManifest(dirUrl, selectedTs);
  // 先留存当前版本，再覆盖 live media，避免同路径附件被历史备份覆盖掉当前内容。
  const snapshot = await snapshotHistoryBeforeSave(
    dirName,
    dirUrl,
    yrpBytes,
    restored.meta?.viewPasswordHash,
    undefined,
    previous
  );
  if (selectedManifest && selectedManifest.size > 0) {
    await restoreHistoryMedia(dirName, selectedManifest);
    if (snapshot && currentRels.length > 0) {
      try {
        await backupHistoryMedia(dirName, dirUrl, snapshot.ts, currentRels);
      } catch {
        // 恢复后补链失败不影响本次恢复；旧历史备份仍会保留选中的附件。
      }
    }
  }
  await putBytes(
    dirUrl + 'project.yrp',
    await sealTextForWrite(
      dirName,
      restored.meta?.viewPasswordHash,
      yrpBytes,
      undefined,
      previous?.bytes && isSealed(previous.bytes) ? previous.bytes : undefined
    )
  );
  await updateServerSyncMeta(dirUrl, restored.meta.familyName || dirName, restored, yrpBytes.length);
  rewriteMediaPathsToServer(restored, dirUrl);
  return restored;
}
