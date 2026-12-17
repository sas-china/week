// Week — 视频编码探测：识别 H.265/HEVC 视频，给出可播放性提示
// 手机相机（尤其安卓默认设置）常录成 HEVC，Chrome/微信等浏览器无法解码，
// 表现为视频框一片黑，容易被误判成"上传失败"或"页面坏了"。

const HEVC_TAGS = ['hvc1', 'hev1', 'hvcC'];
const AVC_TAGS = ['avc1', 'avcC'];
const PROBE_BYTES = 1024 * 1024;

function hasTag(buf: Uint8Array, tag: string): boolean {
  if (tag.length !== 4) return false;
  const a = tag.charCodeAt(0);
  const b = tag.charCodeAt(1);
  const c = tag.charCodeAt(2);
  const d = tag.charCodeAt(3);
  for (let i = 0; i + 3 < buf.length; i++) {
    if (buf[i] === a && buf[i + 1] === b && buf[i + 2] === c && buf[i + 3] === d) return true;
  }
  return false;
}

function containsAny(buf: Uint8Array, tags: string[]): boolean {
  return tags.some((t) => hasTag(buf, t));
}

/** 在已读到的头/尾字节里判断编码；moov 位置不固定，所以两头都看 */
export function detectCodecFromBytes(head: Uint8Array | null, tail: Uint8Array | null): 'hevc' | 'avc' | 'unknown' {
  const parts = [head, tail].filter(Boolean) as Uint8Array[];
  if (!parts.length) return 'unknown';
  // 先判 AVC：部分文件同时带 hvcC 备选轨，能播的优先按可播处理
  if (parts.some((p) => containsAny(p, AVC_TAGS))) return 'avc';
  if (parts.some((p) => containsAny(p, HEVC_TAGS))) return 'hevc';
  return 'unknown';
}

async function readSlice(blob: Blob, start: number, end: number): Promise<Uint8Array | null> {
  try {
    return new Uint8Array(await blob.slice(start, end).arrayBuffer());
  } catch {
    return null;
  }
}

/** File/Blob 版探测（上传时即可提醒，无需等播放失败） */
export async function probeFileCodec(file: Blob): Promise<'hevc' | 'avc' | 'unknown'> {
  const size = file.size;
  if (!size) return 'unknown';
  const head = await readSlice(file, 0, Math.min(PROBE_BYTES, size));
  if (detectCodecFromBytes(head, null) !== 'unknown') return detectCodecFromBytes(head, null);
  const tail = await readSlice(file, Math.max(0, size - PROBE_BYTES), size);
  return detectCodecFromBytes(head, tail);
}

async function fetchRange(url: string, range: string): Promise<Uint8Array | null> {
  try {
    const res = await fetch(url, { headers: { Range: range }, cache: 'no-store' });
    if (!res.ok && res.status !== 206) return null;
    return new Uint8Array(await res.arrayBuffer());
  } catch {
    return null;
  }
}

/** 服务器地址版探测：只拉头尾各 1MB，不下整个视频 */
export async function probeVideoCodec(src: string): Promise<'hevc' | 'avc' | 'unknown'> {
  if (!/^https?:\/\//i.test(src)) return 'unknown';
  const head = await fetchRange(src, `bytes=0-${PROBE_BYTES - 1}`);
  const byHead = detectCodecFromBytes(head, null);
  if (byHead !== 'unknown') return byHead;
  const tail = await fetchRange(src, `bytes=-${PROBE_BYTES}`);
  return detectCodecFromBytes(head, tail);
}
