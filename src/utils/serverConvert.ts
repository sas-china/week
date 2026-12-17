// Week — 调用服务器容器内的媒体转码接口（nginx 反代 /api/media/ → ffmpeg 服务）
// 手机默认拍出来的常是 H.265/HEVC 视频、ALAC 音频、HEIC 照片，这些在多数浏览器里放不出来；
// 上传完成后交给服务端统一转成 MP4(H.264+AAC) / M4A / JPEG，任何浏览器都能直接播。
import type { ServerTarget } from './serverViewer';
import { bindServerMedia, deleteServerMedia, serverMediaUrl } from './serverViewer';

const API = '/api/media';
const POLL_MS = 1500;
// NAS 上转一段几分钟的 1080p 视频可能要几分钟，超时给足
const MAX_WAIT_MS = 30 * 60 * 1000;

export interface ConvertOutcome {
  /** 转码后的渲染 URL（可能与传入相同：原地替换时文件名不变） */
  renderUrl: string;
  /** 编码本来就是浏览器兼容的，未做任何处理 */
  skipped: boolean;
  /** 文件名/扩展名变了（如 mkv → mp4、heic → jpg），调用方需要更新引用 */
  changed: boolean;
  codec: string;
}

interface ConvertReply {
  status?: string;
  skipped?: boolean;
  changed?: boolean;
  dir?: string;
  rel?: string;
  codec?: string;
  message?: string;
  jobId?: string;
  error?: string;
}

async function postJson(url: string, body: unknown): Promise<ConvertReply> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    cache: 'no-store',
  });
  const data = (await res.json().catch(() => ({}))) as ConvertReply;
  if (!res.ok) throw new Error(data.error || `转码请求失败（HTTP ${res.status}）`);
  return data;
}

async function getJson(url: string): Promise<ConvertReply> {
  const res = await fetch(url, { cache: 'no-store' });
  const data = (await res.json().catch(() => ({}))) as ConvertReply;
  if (res.status === 404) throw new Error(data.error || '转码任务已丢失');
  if (!res.ok) throw new Error(data.error || `查询转码进度失败（HTTP ${res.status}）`);
  return data;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * 请求转码一个已上传到服务器的媒体文件，等待完成后返回最终引用。
 * 服务端会先探测编码，本来就兼容的直接跳过，不做无谓的二次压缩。
 */
export async function convertServerMedia(target: ServerTarget, renderUrl: string): Promise<ConvertOutcome> {
  const started = await postJson(`${API}/convert`, { media: renderUrl });
  if (!started.jobId) throw new Error('服务器未返回转码任务');

  const deadline = Date.now() + MAX_WAIT_MS;
  let reply: ConvertReply = started;
  while (reply.status !== 'done') {
    if (reply.status === 'error') throw new Error(reply.message || '转码失败');
    if (Date.now() > deadline) throw new Error('转码等待超时');
    await sleep(POLL_MS);
    reply = await getJson(`${API}/convert/${started.jobId}`);
  }

  const skipped = !!reply.skipped;
  const changed = !skipped && !!reply.changed;
  const codec = reply.codec || '';
  if (skipped || !changed || !reply.rel) {
    return { renderUrl, skipped, changed: false, codec };
  }
  // 换了文件名：登记新引用并删掉服务器上的原始文件，避免留孤儿
  const newUrl = serverMediaUrl(target.name, reply.rel);
  bindServerMedia(target, reply.rel);
  await deleteServerMedia(renderUrl).catch(() => undefined);
  return { renderUrl: newUrl, skipped: false, changed: true, codec };
}
