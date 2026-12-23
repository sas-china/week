// Week — 浏览器端 YRJ 打包
//
// 把家谱工程压成 ZIP 再套上「YIRANJI」文件头，
// 浏览器端用 JSZip + WebCrypto 生成 .yrj 容器档案。
//
// 容器结构：
//   [0..8)    MAGIC  "YIRANJI\0"
//   [8..12)   version u32 LE（当前为 2，包内工程为 project.yrp）
//   [12]      flags  bit0 = 1 表示 AES-256-GCM 加密
//   [13..45)  salt（32 字节，未加密时为全 0）
//   [45..57)  iv（12 字节，未加密时为全 0）
//   [57..)    ZIP 明文，或 ZIP 的 AES-GCM 密文（含 16 字节 tag）
//
// 加密参数：PBKDF2-HMAC-SHA256，10000 轮，派生 256 位密钥。

import type { FamilyProject } from '../types';
import { yrjEncryptGcm } from './yrjCrypto';

const MAGIC = [0x59, 0x49, 0x52, 0x41, 0x4e, 0x4a, 0x49, 0x00]; // "YIRANJI\0"
const VERSION = 2;
const HEADER_SIZE = 57;
const YRP_MAGIC = [0x59, 0x49, 0x52, 0x41, 0x4e, 0x4a, 0x50, 0x00]; // "YIRANJP\0"

function concatBytes(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

/** ArrayBuffer / Uint8Array → base64（分块，避免大文件栈溢出） */
export function bytesToBase64(bytes: Uint8Array): string {
  const chunk = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(
      null,
      Array.from(bytes.subarray(i, i + chunk)) as unknown as number[]
    );
  }
  return btoa(binary);
}

/** 构造 YRP 工程文件：16 字节 YRP 文件头 + UTF-8 JSON。 */
function encodeYrpProject(project: FamilyProject): Uint8Array {
  const json = new TextEncoder().encode(JSON.stringify(project, null, 2));
  const out = new Uint8Array(16 + json.length);
  out.set(YRP_MAGIC, 0);
  new DataView(out.buffer).setUint32(8, 1, true);
  out.set(json, 16);
  return out;
}

/**
 * 把工程数据打包成 .yrj 字节流。
 *
 * 内嵌的 base64 媒体原样保留在 YRP 的 JSON 数据里，避免网页版的照片、音频丢失。
 *
 * mediaFiles 为可选的额外媒体文件（key 是 media/ 之后的相对路径），
 * 用于把服务器档案里的媒体原样打回压缩包。
 */
export async function buildYrjBytes(
  project: FamilyProject,
  password?: string,
  mediaFiles?: Map<string, Uint8Array>
): Promise<Uint8Array> {
  const JSZip = (await import('jszip')).default;
  const zip = new JSZip();
  zip.file('project.yrp', encodeYrpProject(project));
  if (mediaFiles) {
    for (const [rel, data] of mediaFiles) {
      zip.file(`media/${rel}`, data, { binary: true });
    }
  }
  const zipBytes = new Uint8Array(
    await zip.generateAsync({
      type: 'uint8array',
      compression: 'DEFLATE',
      compressionOptions: { level: 6 },
    })
  );

  const header = new Uint8Array(HEADER_SIZE);
  header.set(MAGIC, 0);
  new DataView(header.buffer).setUint32(8, VERSION, true);

  if (!password) {
    // flags = 0，salt / iv 保持全 0
    return concatBytes(header, zipBytes);
  }

  header[12] = 1;
  const salt = crypto.getRandomValues(new Uint8Array(32));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  header.set(salt, 13);
  header.set(iv, 45);

  const cipher = await yrjEncryptGcm(password, salt, iv, zipBytes);
  return concatBytes(header, new Uint8Array(cipher));
}

/** 触发浏览器下载 */
function triggerDownload(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 2000);
}

/**
 * 浏览器环境「另存为 YRJ」：直接下载单文件档案。
 * mediaFiles 为被引用附件的字节表（key 为 media/ 之后的相对路径），
 * 由 packProjectMediaForYrjExport 整理好一并传入。
 * 触发浏览器下载并返回 'saved'。
 */
export async function exportYrjInBrowser(
  project: FamilyProject,
  fileName: string,
  password?: string,
  mediaFiles?: Map<string, Uint8Array>
): Promise<'saved' | 'cancelled'> {
  const bytes = await buildYrjBytes(project, password, mediaFiles);
  const blob = new Blob([bytes as unknown as BlobPart], { type: 'application/octet-stream' });
  triggerDownload(blob, fileName);
  return 'saved';
}
