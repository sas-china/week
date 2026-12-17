// Week — 容器内媒体转码服务（与 nginx 同容器，只监听 127.0.0.1，由 nginx 反代 /api/media/）
// 浏览器普遍不能解码 H.265/HEVC 视频、ALAC/FLAC 音频、HEIC 照片，手机拍的基本都是这些；
// 上传后统一在这里转成 MP4(H.264+AAC) / AAC / JPEG，保证任何浏览器都能直接播放。
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { rename, rm, stat } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';

const DATA_ROOT = path.resolve(process.env.YRJ_DATA_ROOT || '/data');
const PORT = Number(process.env.YRJ_MEDIA_PORT || 8788);
const MAX_INPUT = 2 * 1024 * 1024 * 1024;
const FFMPEG_TIMEOUT = 45 * 60 * 1000;
const JOB_TTL = 4 * 3600 * 1000;
const KIND_DIR = { photo: 'image', video: 'video', audio: 'audio' };
// 浏览器通用可播的编码，命中就原样保留，不做无谓的有损二次压缩
const WEB_SAFE = {
  image: new Set(['mjpeg', 'png', 'webp', 'gif', 'bmp']),
  video: new Set(['h264', 'vp8', 'vp9', 'av1']),
  audio: new Set(['aac', 'mp3', 'opus', 'vorbis']),
};
// 这些容器名浏览器也认，转码后沿用原名，工程数据里的路径就不用改
const KEEP_EXT = {
  image: new Set(['.jpg', '.jpeg', '.png', '.webp']),
  audio: new Set(['.m4a', '.mp4', '.aac', '.mp3']),
};
const TARGET_EXT = { image: '.jpg', video: '.mp4', audio: '.m4a' };
const MAX_VIDEO_WIDTH = 1920;
const MAX_IMAGE_WIDTH = 2048;
// 手机直出的 H.264 常常 10Mbps 以上，超过这条线的重编一遍，既省空间又更容易串流播放
const MAX_VIDEO_BITRATE = 6 * 1000 * 1000;

const jobs = new Map();
let running = 0;

function send(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > 1024 * 64) {
        reject(new Error('请求体过大'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch {
        reject(new Error('请求体不是合法 JSON'));
      }
    });
    req.on('error', reject);
  });
}

/** 只接受 /data/<档案>/media/<photo|video|audio>/<文件> 这一层，杜绝目录穿越 */
function resolveMedia(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl) return null;
  let decoded;
  try {
    decoded = decodeURIComponent(rawUrl.split('?')[0]);
  } catch {
    return null;
  }
  if (decoded.includes('\0')) return null;
  const rel = decoded.replace(/^\/+data\/+/, '');
  const parts = rel.split('/');
  if (parts.length !== 4 || parts[1] !== 'media' || !(parts[2] in KIND_DIR)) return null;
  if (parts.some((p) => !p || p === '.' || p === '..')) return null;
  const abs = path.resolve(DATA_ROOT, rel);
  if (!abs.startsWith(DATA_ROOT + path.sep)) return null;
  const dirName = parts[0];
  const kind = parts[2];
  return { abs, dirName, kind, type: KIND_DIR[kind], relPath: `${kind}/${parts[3]}` };
}

function run(cmd, args, timeoutMs) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args);
    let out = '';
    let err = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`${cmd} 执行超时`));
    }, timeoutMs || FFMPEG_TIMEOUT);
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { if (err.length < 4000) err += d; });
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(out);
      else reject(new Error(`${cmd} 退出码 ${code}：${err.slice(-600)}`));
    });
  });
}

async function probeStreams(abs) {
  const out = await run('ffprobe', [
    '-v', 'error', '-show_entries', 'stream=codec_type,codec_name,width,bit_rate',
    '-of', 'json', abs,
  ], 120000);
  const parsed = JSON.parse(out || '{}');
  return Array.isArray(parsed.streams) ? parsed.streams : [];
}

/** 判断是否需要处理：编码不安全就重编；视频统一归一成 .mp4，编码已兼容且体积不大的只换封装 */
function planConversion(type, ext, streams) {
  const audioCodec = (streams.find((s) => s.codec_type === 'audio') || {}).codec_name || '';
  if (type === 'image') {
    const st = streams.find((s) => s.codec_type === 'video');
    const codec = st ? st.codec_name : '';
    const needCodec = !WEB_SAFE.image.has(codec);
    const needExt = !KEEP_EXT.image.has(ext);
    if (!needCodec && !needExt) return { skip: true, codec };
    return { codec, outExt: needExt ? TARGET_EXT.image : ext, needExt };
  }
  if (type === 'audio') {
    if (!audioCodec) throw new Error('没有音轨，无法转码');
    const needExt = !KEEP_EXT.audio.has(ext);
    const safe = WEB_SAFE.audio.has(audioCodec);
    if (safe && !needExt) return { skip: true, codec: audioCodec };
    return { codec: audioCodec, outExt: TARGET_EXT.audio, needExt, remux: safe };
  }
  const st = streams.find((s) => s.codec_type === 'video');
  const codec = st ? st.codec_name : '';
  if (!codec) throw new Error('没有视频轨，无法转码');
  // 视频一律归一成 .mp4：mov/mkv/avi 这些封装浏览器认不全，改名后工程数据里的引用由前端更新
  const wide = Number(st.width) > MAX_VIDEO_WIDTH;
  const heavy = (Number(st.bit_rate) || 0) > MAX_VIDEO_BITRATE;
  const codecsSafe = WEB_SAFE.video.has(codec) && (!audioCodec || WEB_SAFE.audio.has(audioCodec));
  if (codecsSafe && ext === '.mp4' && !wide && !heavy) return { skip: true, codec };
  // 编码本身没问题、只是封装或体积需要收拾时，先只换封装；超过码率/分辨率门槛才重编
  return {
    codec,
    outExt: TARGET_EXT.video,
    needExt: ext !== '.mp4',
    remux: codec === 'h264' && (!audioCodec || WEB_SAFE.audio.has(audioCodec)) && !wide && !heavy,
    audioCodec,
  };
}

function ffmpegArgs(type, abs, outPath, plan) {
  if (type === 'image') {
    return ['-y', '-i', abs, '-frames:v', '1', '-vf', `scale='min(${MAX_IMAGE_WIDTH},iw)':-2`,
      '-q:v', '3', '-pix_fmt', 'yuvj420p', outPath];
  }
  if (type === 'audio') {
    return plan.remux
      ? ['-y', '-i', abs, '-vn', '-c', 'copy', outPath]
      : ['-y', '-i', abs, '-vn', '-c:a', 'aac', '-b:a', '160k', outPath];
  }
  if (plan.remux) {
    return ['-y', '-i', abs, '-c', 'copy', '-movflags', '+faststart', outPath];
  }
  const args = ['-y', '-i', abs,
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p',
    '-vf', `scale='min(${MAX_VIDEO_WIDTH},iw)':-2`,
    '-movflags', '+faststart'];
  // AAC 之外的音轨一律重编，否则浏览器可能只解得出画面没有声音
  if (WEB_SAFE.audio.has(plan.audioCodec)) args.push('-c:a', 'copy');
  else args.push('-c:a', 'aac', '-b:a', '128k');
  args.push(outPath);
  return args;
}

async function handleJob(job) {
  job.status = 'running';
  let tmp = '';
  let decoded = '';
  try {
    const info = await stat(job.abs);
    if (info.size > MAX_INPUT) throw new Error(`文件过大（${Math.round(info.size / 1048576)} MB），未转码`);
    const streams = await probeStreams(job.abs);
    const ext = path.extname(job.abs).toLowerCase();
    const plan = planConversion(job.type, ext, streams);
    if (plan.skip) {
      job.status = 'done';
      job.skipped = true;
      job.codec = plan.codec;
      return;
    }
    // iPhone 的 HEIC 走 libheif 先解成无损 PNG，再统一交给 ffmpeg 缩放压缩
    let src = job.abs;
    if (job.type === 'image' && /\.(heic|heif)$/.test(ext)) {
      decoded = path.join(path.dirname(job.abs), `.heif-${randomBytes(5).toString('hex')}.png`);
      await run('heif-dec', [job.abs, decoded], 120000);
      src = decoded;
    }
    // 临时文件用最终扩展名，ffmpeg 靠后缀选封装器；原地替换时容器格式与原文件名保持一致
    job.outExt = plan.outExt;
    tmp = path.join(path.dirname(job.abs), `.conv-${randomBytes(5).toString('hex')}${plan.outExt}`);
    await run('ffmpeg', ffmpegArgs(job.type, src, tmp, plan), FFMPEG_TIMEOUT);
    // 输出封装名与原名不一致才算改名，调用方需要更新引用
    const changed = plan.outExt.toLowerCase() !== ext;
    const finalAbs = changed ? path.join(path.dirname(job.abs), path.basename(job.abs, path.extname(job.abs)) + plan.outExt) : job.abs;
    await rename(tmp, finalAbs);
    if (changed) await rm(job.abs, { force: true });
    job.status = 'done';
    job.codec = plan.codec;
    job.changed = changed;
    job.relPath = `${job.kind}/${path.basename(finalAbs)}`;
  } catch (err) {
    job.status = 'error';
    job.message = err && err.message ? err.message : String(err);
    await rm(tmp, { force: true }).catch(() => {});
  } finally {
    if (decoded) await rm(decoded, { force: true }).catch(() => {});
  }
}

const queue = [];
function pump() {
  if (running >= 1 || !queue.length) return;
  const job = queue.shift();
  running += 1;
  handleJob(job).finally(() => {
    running -= 1;
    pump();
  });
}

function sweepJobs() {
  const now = Date.now();
  for (const [id, job] of jobs) {
    if (job.status === 'done' || job.status === 'error') {
      if (now - job.createdAt > JOB_TTL) jobs.delete(id);
    }
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', 'http://127.0.0.1');
  try {
    if (req.method === 'GET' && url.pathname === '/health') {
      send(res, 200, { ok: true, running, queued: queue.length, ffmpeg: true });
      return;
    }
    if (req.method === 'POST' && url.pathname === '/convert') {
      const body = await readBody(req);
      const target = resolveMedia(body.media);
      if (!target) {
        send(res, 400, { error: '只允许转换 /data/<档案>/media/<photo|video|audio>/ 下的文件' });
        return;
      }
      const id = randomBytes(8).toString('hex');
      const job = {
        id,
        createdAt: Date.now(),
        status: 'queued',
        abs: target.abs,
        type: target.type,
        kind: target.kind,
        dirName: target.dirName,
        outExt: '',
      };
      jobs.set(id, job);
      queue.push(job);
      sweepJobs();
      pump();
      send(res, 200, { jobId: id });
      return;
    }
    const m = url.pathname.match(/^\/convert\/([0-9a-f]{16})$/);
    if (req.method === 'GET' && m) {
      const job = jobs.get(m[1]);
      if (!job) {
        send(res, 404, { error: '任务不存在或已过期' });
        return;
      }
      if (job.status === 'error') {
        send(res, 200, { status: 'error', message: job.message });
        return;
      }
      if (job.status === 'done') {
        const changed = !!job.changed;
        const rel = changed ? job.relPath : `${job.kind}/${path.basename(job.abs)}`;
        send(res, 200, { status: 'done', skipped: !!job.skipped, changed, dir: job.dirName, rel, codec: job.codec });
        return;
      }
      send(res, 200, { status: job.status });
      return;
    }
    send(res, 404, { error: 'not found' });
  } catch (err) {
    send(res, 500, { error: err && err.message ? err.message : String(err) });
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`media convert api listening on 127.0.0.1:${PORT}, data root ${DATA_ROOT}`);
});
