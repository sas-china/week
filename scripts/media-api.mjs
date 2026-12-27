// Week — 容器内媒体转码服务（与 nginx 同容器，只监听 127.0.0.1，由 nginx 反代 /api/media/）
// 浏览器普遍不能解码 H.265/HEVC 视频、ALAC/FLAC 音频、HEIC 照片，手机拍的基本都是这些；
// 上传后统一在这里转成 MP4(H.264+AAC) / AAC / JPEG，保证任何浏览器都能直接播放。
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { copyFile, link, lstat, mkdir, open, readFile, readdir, rename, rm, rmdir, stat, unlink, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { isIP } from 'node:net';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createGunzip } from 'node:zlib';

const DATA_ROOT = path.resolve(process.env.YRJ_DATA_ROOT || '/data');
// 地址库目录默认独立挂载到宿主机，由用户手动更新；不自动联网下载
const IPGEO_DIR = path.resolve(process.env.YRJ_IP2REGION_DIR || '/ipgeo');
const IPGEO_SEED_DIR = process.env.YRJ_IP2REGION_SEED_DIR || '/ipgeo-seed';
const IPGEO_README_SRC = process.env.YRJ_IP2REGION_README || '/ipgeo-README.md';
const IPGEO_FILES = [
  { name: 'ip2region_v4.xdb', minSize: 1_000_000, family: 4 },
  { name: 'ip2region_v6.xdb', minSize: 10_000_000, family: 6 },
];
// 只检查本地目录里 xdb 是否变化，用于手动替换后热重载；不访问网络
const IPGEO_CHECK_RAW = Number(process.env.YRJ_IP2REGION_CHECK_MS || 60_000);
const IPGEO_LOCAL_CHECK_MS = Number.isFinite(IPGEO_CHECK_RAW) ? Math.max(10_000, IPGEO_CHECK_RAW) : 60_000;
// 可选在线补查：默认完全离线；仅由管理员显式配置 URL 模板时启用，项目不内置任何第三方服务地址或数据。
// 模板必须含 {ip} 占位符，例如 https://example.com/geo?ip={ip}
const ONLINE_URL_RAW = (process.env.YRJ_IP_GEO_ONLINE_URL || '').trim();
const ONLINE_URL_TEMPLATE = /^https?:\/\//i.test(ONLINE_URL_RAW) && ONLINE_URL_RAW.includes('{ip}')
  ? ONLINE_URL_RAW
  : '';
const ONLINE_PREFER = String(process.env.YRJ_IP_GEO_ONLINE_MODE || 'fallback').toLowerCase() === 'prefer';
const ONLINE_TIMEOUT_MS = 3000;
const ONLINE_CACHE_TTL_MS = 10 * 60 * 1000;
const ONLINE_CACHE_MAX = 500;
const onlineGeoCache = new Map();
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

function readBody(req, limit = 64 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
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

const HISTORY_VERSION_RE = /^v-(\d+)\.yrp$/;
const HISTORY_MEDIA_MANIFEST_RE = /^v-(\d+)\.media\.json$/;
// 首次产生附件备份时写入 history/ 的标记，记录「从何时起的版本必须带附件清单」。
// 名字刻意不匹配上面两个正则，清理时不会被当成版本或清单删掉。
const HISTORY_BACKUP_MARKER = 'media-backup.marker';
const HISTORY_API_BODY_LIMIT = 2 * 1024 * 1024;
// 历史备份比转码接口多收 avatar：头像不做 ffmpeg 转码，但必须随历史版本留存，
// 否则头像被替换/删除后历史版本只能读到当前 live 文件，甚至导出直接 404
const HISTORY_KINDS = new Set(['photo', 'video', 'audio', 'avatar']);

function resolveHistoryArchiveName(rawName) {
  if (typeof rawName !== 'string' || !rawName) return null;
  let decoded;
  try {
    decoded = decodeURIComponent(rawName);
  } catch {
    return null;
  }
  if (!decoded || decoded.length > 255 || decoded.includes('\0') || decoded === '.' || decoded === '..') return null;
  if (/[\\/]/.test(decoded)) return null;
  return decoded;
}

function resolveHistoryMediaRel(rawRel) {
  if (typeof rawRel !== 'string' || !rawRel) return null;
  let decoded;
  try {
    decoded = decodeURIComponent(rawRel.split('?')[0]);
  } catch {
    return null;
  }
  if (!decoded || decoded.length > 512 || decoded.includes('\\') || decoded.includes('\0')) return null;
  const parts = decoded.split('/');
  if (parts.length < 2 || !HISTORY_KINDS.has(parts[0])) return null;
  if (parts.some((part) => !part || part === '.' || part === '..')) return null;
  return parts.join('/');
}

function safeDataPath(...segments) {
  const abs = path.resolve(DATA_ROOT, ...segments);
  if (abs !== DATA_ROOT && !abs.startsWith(DATA_ROOT + path.sep)) {
    throw new Error('目标路径超出数据目录');
  }
  return abs;
}

function historyRelPaths(archive, rel) {
  return {
    live: safeDataPath(archive, 'media', rel),
    backup: safeDataPath(archive, 'history', 'media', rel),
  };
}

async function linkOrCopy(src, dest) {
  try {
    await link(src, dest);
    return 'linked';
  } catch (err) {
    if (err && err.code === 'EEXIST') return 'existing';
    if (err && (err.code === 'EXDEV' || err.code === 'EPERM')) {
      await copyFile(src, dest);
      return 'copied';
    }
    throw err;
  }
}

/** 覆盖式落位：先在目标目录建临时名再 rename，避免先删后建之间失败把当前附件弄丢 */
async function replaceByLinkOrCopy(src, dest) {
  const tmp = `${dest}.tmp-${randomBytes(6).toString('hex')}`;
  try {
    try {
      await link(src, tmp);
    } catch (err) {
      if (err && (err.code === 'EXDEV' || err.code === 'EPERM')) await copyFile(src, tmp);
      else throw err;
    }
    await rename(tmp, dest);
  } catch (err) {
    await unlink(tmp).catch(() => {});
    throw err;
  }
}

function errText(err) {
  if (!err) return 'unknown';
  if (err.code) return err.code;
  return err.message ? String(err.message) : String(err);
}

async function handleHistoryLink(body) {
  const archive = resolveHistoryArchiveName(body.archive);
  if (!archive) throw new Error('只允许处理 /data/<档案名>/history/media 下的附件备份');
  if (!Array.isArray(body.rels) || body.rels.length > 5000) throw new Error('附件清单无效或过长');
  let linked = 0;
  let existing = 0;
  const missing = [];
  const errors = [];
  for (const rawRel of body.rels) {
    const rel = resolveHistoryMediaRel(rawRel);
    if (!rel) {
      missing.push(String(rawRel));
      errors.push(`${String(rawRel)}: 附件路径不被允许`);
      continue;
    }
    const { live, backup } = historyRelPaths(archive, rel);
    try {
      const liveInfo = await lstat(live);
      if (!liveInfo.isFile()) throw new Error('不是普通文件');
      const backupInfo = await lstat(backup).catch(() => null);
      if (backupInfo && backupInfo.isFile()) {
        existing += 1;
        continue;
      }
      if (backupInfo) throw new Error('备份目标已存在但不是普通文件');
      await mkdir(path.dirname(backup), { recursive: true });
      const result = await linkOrCopy(live, backup);
      if (result === 'existing') existing += 1;
      else linked += 1;
    } catch (err) {
      // 权限/磁盘这类真问题不能只当成「附件不存在」，否则历史清单会静默缺项
      missing.push(rel);
      errors.push(`${rel}: ${errText(err)}`);
      console.error('历史附件备份失败:', archive, rel, errText(err));
    }
  }
  await markHistoryBackupStarted(safeDataPath(archive, 'history'));
  return { ok: true, linked, existing, missing, errors: errors.slice(0, 20) };
}

/** 只要开始往 history/media 里放备份，就在 history/ 留下标记（已存在则不覆盖，保留最初的时间）。
 *  标记写失败不影响本次备份，只是清理时少一层「版本缺清单」的检查。 */
async function markHistoryBackupStarted(historyRoot) {
  try {
    await writeFile(
      path.join(historyRoot, HISTORY_BACKUP_MARKER),
      JSON.stringify({ version: 1, since: Date.now() }),
      { flag: 'wx' }
    );
  } catch (err) {
    if (err && err.code === 'EEXIST') return;
    console.error('历史附件备份标记写入失败:', historyRoot, errText(err));
  }
}

async function handleHistoryRestore(body) {
  const archive = resolveHistoryArchiveName(body.archive);
  if (!archive) throw new Error('只允许恢复 /data/<档案名>/history/media 下的附件备份');
  if (!Array.isArray(body.rels) || body.rels.length > 5000) throw new Error('附件清单无效或过长');
  let restored = 0;
  let existing = 0;
  const missing = [];
  const errors = [];
  for (const rawRel of body.rels) {
    const rel = resolveHistoryMediaRel(rawRel);
    if (!rel) {
      missing.push(String(rawRel));
      errors.push(`${String(rawRel)}: 附件路径不被允许`);
      continue;
    }
    const { live, backup } = historyRelPaths(archive, rel);
    try {
      const backupInfo = await lstat(backup);
      if (!backupInfo.isFile()) throw new Error('附件备份不是普通文件');
      const liveInfo = await lstat(live).catch(() => null);
      if (liveInfo && liveInfo.isDirectory()) throw new Error('当前位置是目录');
      if (liveInfo && liveInfo.isFile() && liveInfo.ino === backupInfo.ino && liveInfo.dev === backupInfo.dev) {
        existing += 1;
        continue;
      }
      await mkdir(path.dirname(live), { recursive: true });
      await replaceByLinkOrCopy(backup, live);
      restored += 1;
    } catch (err) {
      missing.push(rel);
      errors.push(`${rel}: ${errText(err)}`);
      console.error('历史附件恢复失败:', archive, rel, errText(err));
    }
  }
  return { ok: true, restored, existing, missing, errors: errors.slice(0, 20) };
}

/** 读取附件备份标记：没有标记返回 null（升级前的老档案，从未备份过附件）；
 *  标记读不出来或内容不对时抛错——无法确定哪些版本必须带清单，同样不能继续清理。 */
async function readBackupMarker(historyRoot) {
  const abs = path.join(historyRoot, HISTORY_BACKUP_MARKER);
  let parsed;
  try {
    parsed = JSON.parse(await readFile(abs, 'utf8'));
  } catch (err) {
    if (err && err.code === 'ENOENT') return null;
    throw new Error(`附件备份标记读取失败: ${errText(err)}`);
  }
  if (!Number.isFinite(parsed?.since) || parsed.since <= 0) throw new Error('附件备份标记内容无效');
  return { since: parsed.since };
}

/** 标记之后创建的保留版本必须带附件清单：没有清单，prune 无从知道它引用了哪些附件，
 *  这些附件会被当成孤儿删除。标记之前的版本是老档案，本来就没有清单和备份，不在此列。
 *  首次备份时的那个版本创建于标记之前，同样被豁免，这是刻意的取舍。 */
function assertRetainedVersionsHaveManifests(entries, keepTs, marker) {
  if (!marker) return;
  const names = new Set(entries);
  for (const name of names) {
    const match = HISTORY_VERSION_RE.exec(name);
    if (!match) continue;
    const ts = Number(match[1]);
    if (!keepTs.has(ts) || ts < marker.since) continue;
    if (!names.has(`v-${ts}.media.json`)) {
      throw new Error(`保留版本 v-${ts} 缺少附件清单`);
    }
  }
}

/** 读取历史版本的附件清单。任何读取失败都抛错，让 handleHistoryPrune 中止清理。
 *  调用方只会传入 readdir 时确实存在的清单文件，所以这里不存在「老档案没有清单」的合法情况：
 *  读不到只可能是列目录之后被并发删除，同样不能退化成「零引用」——
 *  那会让仍被历史版本使用的附件被 pruneMediaTree 误删。 */
async function readManifestRels(manifestAbs) {
  const name = path.basename(manifestAbs);
  let parsed;
  try {
    parsed = JSON.parse(await readFile(manifestAbs, 'utf8'));
  } catch (err) {
    throw new Error(`清单读取失败 ${name}: ${errText(err)}`);
  }
  if (!Array.isArray(parsed?.files)) throw new Error(`清单格式无效 ${name}: files 不是数组`);
  const rels = parsed.files.map((rel) => resolveHistoryMediaRel(rel));
  // 不再用 filter(Boolean) 静默丢掉非法条目，否则清单被部分篡改时保留集合会少算
  if (rels.some((rel) => !rel)) throw new Error(`清单含非法路径 ${name}`);
  return rels;
}

async function pruneMediaTree(root, baseRoot, retainedRels) {
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch (err) {
    if (err && err.code === 'ENOENT') return 0;
    throw err;
  }
  let deleted = 0;
  for (const entry of entries) {
    const abs = path.join(root, entry.name);
    if (entry.isDirectory()) {
      deleted += await pruneMediaTree(abs, baseRoot, retainedRels);
      continue;
    }
    if (!entry.isFile() && !entry.isSymbolicLink()) continue;
    const rel = path.relative(baseRoot, abs).split(path.sep).join('/');
    const validRel = resolveHistoryMediaRel(rel);
    if (!validRel || !retainedRels.has(validRel)) {
      try {
        await unlink(abs);
        deleted += 1;
      } catch (err) {
        // 单个文件删不掉不影响其余清理，留到下次保存
        console.error('历史附件清理失败:', rel, errText(err));
      }
    }
  }
  const remaining = await readdir(root).catch(() => ['kept']);
  if (remaining.length === 0) await rmdir(root).catch(() => {});
  return deleted;
}

async function handleHistoryPrune(body) {
  const archive = resolveHistoryArchiveName(body.archive);
  if (!archive) throw new Error('只允许清理 /data/<档案名>/history');
  if (!Array.isArray(body.keepTs) || body.keepTs.length > 1000) throw new Error('保留版本清单无效');
  const keepTs = new Set(body.keepTs.map((ts) => Number(ts)).filter((ts) => Number.isFinite(ts) && ts > 0));
  // 空的保留清单意味着删光全部历史版本。前端列目录失败时会算出空的保留集合，
  // 这里必须拒绝，不能把「不知道该保留谁」当成「谁都不用保留」。
  if (keepTs.size === 0) throw new Error('保留版本清单为空，已拒绝清理');
  const historyRoot = safeDataPath(archive, 'history');
  let entries;
  try {
    entries = await readdir(historyRoot);
  } catch (err) {
    if (err && err.code === 'ENOENT') return { ok: true, deletedVersions: 0, deletedManifests: 0, deletedMedia: 0 };
    throw err;
  }

  let deletedVersions = 0;
  let deletedManifests = 0;
  const retainedManifestPaths = [];
  for (const name of entries) {
    const versionMatch = HISTORY_VERSION_RE.exec(name);
    const manifestMatch = HISTORY_MEDIA_MANIFEST_RE.exec(name);
    const match = versionMatch || manifestMatch;
    if (!match) continue;
    const ts = Number(match[1]);
    const abs = path.join(historyRoot, name);
    if (!keepTs.has(ts)) {
      try {
        await unlink(abs);
        if (versionMatch) deletedVersions += 1;
        else deletedManifests += 1;
      } catch (err) {
        console.error('历史版本清理失败:', archive, name, errText(err));
      }
    } else if (manifestMatch) {
      retainedManifestPaths.push(abs);
    }
  }

  // 只有「该带清单的版本都带了清单」且全部清单都能完整读出，才允许清理媒体：
  // 任何一环不可信都宁可跳过本次清理，也不能把「读不出来」当成「没有引用」。
  const retainedRels = new Set();
  try {
    assertRetainedVersionsHaveManifests(entries, keepTs, await readBackupMarker(historyRoot));
    for (const manifestAbs of retainedManifestPaths) {
      for (const rel of await readManifestRels(manifestAbs)) retainedRels.add(rel);
    }
  } catch (err) {
    const reason = `历史附件清单不可信，已跳过本次附件清理: ${errText(err)}`;
    console.error(reason);
    return { ok: true, aborted: true, reason, deletedVersions, deletedManifests, deletedMedia: 0 };
  }
  const historyMediaRoot = path.join(historyRoot, 'media');
  const deletedMedia = await pruneMediaTree(historyMediaRoot, historyMediaRoot, retainedRels);
  return { ok: true, deletedVersions, deletedManifests, deletedMedia };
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

// ---- IP 归属地离线查询（ip2region 双栈 xdb，Apache-2.0）----
// 地址库目录默认 /ipgeo（可选挂载到宿主机），由用户手动更新，程序不联网下载。
// 镜像内置 gzip 种子（约 12 MB）：仅在启动时该目录缺少文件时解压补一份作为首次兜底，
// 运行期间只会检查本地文件变化并热重载，不会再补种子或覆盖用户正在替换的文件。
let ipGeoQuery = null;
let ipGeoFingerprint = '';
let ipGeoLoaded = false;

/** 轻量校验 xdb 文件头（只读前 24 字节），识别损坏或放错的库：
 *  结构版本 2/3、vector 索引、期望地址族、32 位指针与索引区段必须落在文件大小内。 */
async function hasValidXdbHeader(target, expectedFamily) {
  let fh;
  try {
    fh = await open(target, 'r');
    const buf = Buffer.alloc(24);
    const { bytesRead } = await fh.read(buf, 0, 24, 0);
    if (bytesRead < 24) return false;
    const structure = buf.readUInt16LE(0);
    const policy = buf.readUInt16LE(2);
    if ((structure !== 2 && structure !== 3) || policy !== 1) return false;
    const family = structure === 3 ? buf.readUInt16LE(16) : 4;
    if (family !== expectedFamily) return false;
    if (structure === 3 && buf.readUInt16LE(18) !== 4) return false;
    const first = buf.readUInt32LE(8);
    const last = buf.readUInt32LE(12);
    const floor = 256 + 65536 * 8;
    const stride = family === 4 ? 14 : 38;
    const size = (await fh.stat()).size;
    return first >= floor && last > first && last - first >= stride && last + stride <= size;
  } catch {
    return false;
  } finally {
    await fh?.close().catch(() => {});
  }
}

/** 列出目录内大小达标但文件头无效的 xdb（损坏或 v4/v6 放反） */
async function invalidIpGeoFiles() {
  const invalid = [];
  for (const file of IPGEO_FILES) {
    const target = path.join(IPGEO_DIR, file.name);
    try {
      const st = await stat(target);
      if (st.size >= file.minSize && !(await hasValidXdbHeader(target, file.family))) invalid.push(file.name);
    } catch {}
  }
  return invalid;
}

/** 把镜像内的 gzip 种子解压到挂载目录：流式解压，避免把 37 MB 的 v6 库整体读进内存。
 *  仅在缺失、过小或文件头无效时补一份，绝不覆盖用户手动放入的有效 xdb。 */
async function seedIpGeoFiles() {
  for (const file of IPGEO_FILES) {
    const target = path.join(IPGEO_DIR, file.name);
    try {
      const existing = await stat(target);
      if (existing.size >= file.minSize && await hasValidXdbHeader(target, file.family)) continue;
      console.warn('ip2region seed: missing or invalid xdb, restoring:', file.name);
      await rm(target, { force: true });
    } catch {}
    const seed = path.join(IPGEO_SEED_DIR, `${file.name}.gz`);
    const tmp = `${target}.seed-${randomBytes(5).toString('hex')}`;
    try {
      await pipeline(createReadStream(seed), createGunzip(), createWriteStream(tmp));
      const st = await stat(tmp);
      if (st.size < file.minSize || !(await hasValidXdbHeader(tmp, file.family))) {
        throw new Error(`种子解压后大小或文件头异常（${st.size} 字节）`);
      }
      await rename(tmp, target);
    } catch (err) {
      await rm(tmp, { force: true }).catch(() => {});
      if (err?.code !== 'ENOENT') console.warn('ip2region seed failed:', file.name, errText(err));
    }
  }
}

/** 在宿主机挂载目录放一份中文更新说明，已存在则不覆盖（用户可自行编辑） */
async function ensureIpGeoReadme() {
  const target = path.join(IPGEO_DIR, 'README.md');
  try {
    await stat(target);
    return;
  } catch {}
  try {
    await copyFile(IPGEO_README_SRC, target);
  } catch (err) {
    if (err?.code !== 'ENOENT') console.warn('ip2region README not installed:', errText(err));
  }
}

/** 只用本地文件的大小与修改时间做指纹，检测用户手动替换 xdb，不访问网络 */
async function localIpGeoFingerprint() {
  const sigs = [];
  for (const file of IPGEO_FILES) {
    try {
      const st = await stat(path.join(IPGEO_DIR, file.name));
      if (st.size >= file.minSize) sigs.push(`${file.name}:${st.size}:${st.mtimeMs}`);
    } catch {}
  }
  return sigs.join('|');
}

async function openIpGeoDatabases() {
  const databases = {};
  for (const [family, file] of [[4, IPGEO_FILES[0]], [6, IPGEO_FILES[1]]]) {
    const target = path.join(IPGEO_DIR, file.name);
    try {
      const st = await stat(target);
      if (st.size < file.minSize || !(await hasValidXdbHeader(target, file.family))) continue;
      databases[family] = { format: 'xdb', path: target };
    } catch {}
  }
  const families = Object.keys(databases);
  if (!families.length) return '';
  const { IP2Region } = await import('ip2region/node');
  const next = await IP2Region.open({ databases });
  const prev = ipGeoQuery;
  ipGeoQuery = next;
  if (prev) { try { prev.close(); } catch {} }
  return families.join('/');
}

async function refreshIpGeo(seed = false) {
  // 只有启动时补齐种子与说明文件；运行期间绝不写这个目录，避免打断用户手动替换 xdb
  if (seed) {
    await mkdir(IPGEO_DIR, { recursive: true });
    await seedIpGeoFiles();
    await ensureIpGeoReadme();
  }
  const fingerprint = await localIpGeoFingerprint();
  if (!fingerprint) {
    console.warn('ip2region: 目录内没有可用的 xdb 文件，请手动放入 ip2region_v4/v6.xdb');
    return;
  }
  if (fingerprint === ipGeoFingerprint && ipGeoQuery) return;
  const invalid = await invalidIpGeoFiles();
  if (invalid.length) {
    // 运行期用户放入损坏/放错的库时保留旧查询器，不中断服务；启动阶段则跳过坏库加载其余有效库
    console.warn('ip2region: invalid xdb header:', invalid.join(', '));
    if (ipGeoQuery) return;
  }
  const hadQuery = !!ipGeoQuery;
  try {
    const loaded = await openIpGeoDatabases();
    if (loaded) {
      ipGeoFingerprint = fingerprint;
      console.log(hadQuery ? 'ip2region reloaded:' : 'ip2region ready:', loaded);
    }
  } catch (err) {
    // 手动替换的文件损坏时保留旧查询器，下次检查再重试
    console.warn('ip2region open failed:', errText(err));
  }
}

// 启动后立即补齐种子并加载；之后每分钟只看本地文件是否变化；用户手动替换 xdb 后自动热重载
let ipGeoRefreshing = false;
async function refreshIpGeoOnce(seed = false) {
  if (ipGeoRefreshing) return;
  ipGeoRefreshing = true;
  try {
    await refreshIpGeo(seed);
  } catch (err) {
    console.warn('ip2region refresh failed:', err?.message || err);
  } finally {
    ipGeoRefreshing = false;
    ipGeoLoaded = true;
  }
}
const ipGeoReady = refreshIpGeoOnce(true);
const ipGeoTimer = setInterval(() => { void refreshIpGeoOnce(); }, IPGEO_LOCAL_CHECK_MS);
ipGeoTimer.unref?.();

/** 把 xdb 的 region 文本精简为「省 · 市」（国内）或「国家」（国外），0/空字段视为未知 */
function formatIpGeoLabel(region) {
  if (typeof region !== 'string' || !region) return '';
  const parts = region.split('|').map((s) => s.trim()).filter((s) => s && s !== '0');
  if (!parts.length) return '';
  let countryCode = '';
  if (/^[A-Z]{2}$/.test(parts[parts.length - 1])) countryCode = parts.pop();
  const country = parts[0] || '';
  const isChina = country === '中国' || countryCode === 'CN';
  if (!isChina) return country || countryCode;
  const labels = [];
  for (const part of parts.slice(1, 3)) {
    if (part && !labels.includes(part)) labels.push(part);
  }
  return labels.join(' · ') || country || (countryCode === 'CN' ? '中国' : countryCode);
}

function normalizeIpGeoInput(rawIp) {
  if (typeof rawIp !== 'string') return '';
  let s = rawIp.trim();
  if (
    s.length >= 2 &&
    ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'")))
  ) {
    s = s.slice(1, -1).trim();
  }
  if (!s) return '';
  if (s.startsWith('[')) {
    const end = s.indexOf(']');
    if (end > 0) s = s.slice(1, end);
  } else {
    const v4Port = s.match(/^(\d{1,3}(?:\.\d{1,3}){3}):\d+$/);
    if (v4Port) s = v4Port[1];
  }
  const zone = s.indexOf('%');
  if (zone >= 0) s = s.slice(0, zone);
  s = s.toLowerCase();
  if (!s || s.length > 45) return '';
  let family = isIP(s);
  if (!family) {
    const portMatch = s.match(/^(.+):(\d{1,5})$/);
    const port = portMatch ? Number(portMatch[2]) : 0;
    if (portMatch && portMatch[1].includes(':') && port >= 1 && port <= 65535 && isIP(portMatch[1]) === 6) {
      s = portMatch[1];
      family = 6;
    }
  }
  if (!family) return '';
  if (family === 6) {
    const dotted = s.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/);
    const hex = dotted ? null : s.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (dotted) {
      s = dotted[1];
    } else if (hex) {
      const hi = Number.parseInt(hex[1], 16);
      const lo = Number.parseInt(hex[2], 16);
      s = `${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`;
    }
    if (dotted || hex) {
      family = isIP(s);
      if (!family) return '';
    }
  }
  return s;
}

function lookupIpGeoLabel(rawIp) {
  if (!ipGeoQuery) return '';
  const ip = normalizeIpGeoInput(rawIp);
  if (!ip) return '';
  try {
    return formatIpGeoLabel(ipGeoQuery.lookup(ip)?.extensions?.region || '');
  } catch {
    return '';
  }
}

// 仅把合法公网 IP 发给管理员配置的在线服务，避免泄露内网地址
function isPublicIpGeo(ip) {
  if (!ip) return false;
  if (isIP(ip) === 4) {
    const [a, b] = ip.split('.').map(Number);
    if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
    if (a === 169 && b === 254) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && b === 168) return false;
    if (a === 100 && b >= 64 && b <= 127) return false;
    return true;
  }
  const s = ip.toLowerCase();
  if (s === '::' || s === '::1') return false;
  const h = Number.parseInt(s.split(':')[0] || '0', 16);
  if ((h & 0xfe00) === 0xfc00) return false; // fc00::/7 ULA
  if ((h & 0xffc0) === 0xfe80) return false; // fe80::/10 link-local
  if ((h & 0xff00) === 0xff00) return false; // ff00::/8 multicast
  if (s.startsWith('2001:db8:')) return false; // documentation
  return true;
}

function pickGeoText(obj, keys) {
  for (const key of keys) {
    const value = obj?.[key];
    if (typeof value !== 'string') continue;
    const text = value.trim();
    if (text && text !== '0' && text !== 'null' && text !== '未知') return text;
  }
  return '';
}

function normalizeGeoRegion(text, suffix) {
  if (!text) return '';
  if (/(省|市|自治区|特别行政区|县|区|自治州|盟|地区)$/.test(text)) return text;
  if (text === '香港' || text === '澳门') return `${text}特别行政区`;
  if (text === '台湾') return '台湾省';
  return `${text}${suffix}`;
}

function parseOnlineGeoLabel(payload) {
  if (!payload || typeof payload !== 'object') return '';
  const data = payload.data && typeof payload.data === 'object' ? payload.data : payload;
  const country = pickGeoText(data, ['country', 'country_name', 'countryName', 'countryCode', 'country_code']);
  const countryCode = pickGeoText(data, ['country_code', 'countryCode', 'country_code_iso3']).toUpperCase();
  const isChina = country === '中国' || country === 'China' || country === 'CN' || countryCode === 'CN';
  if (!isChina) return country || countryCode;
  const province = normalizeGeoRegion(
    pickGeoText(data, ['province', 'region', 'regionName', 'stateProv', 'state']), '省',
  );
  const city = normalizeGeoRegion(pickGeoText(data, ['city', 'city_name', 'cityName']), '市');
  const labels = [];
  for (const part of [province, city]) {
    if (!part || part === '中国') continue;
    if (labels.some((existing) => existing.includes(part) || part.includes(existing))) continue;
    labels.push(part);
  }
  return labels.join(' · ') || '中国';
}

async function lookupOnlineIpGeo(ip) {
  if (!ONLINE_URL_TEMPLATE || !isPublicIpGeo(ip)) return '';
  const now = Date.now();
  const hit = onlineGeoCache.get(ip);
  if (hit && hit.expires > now) return hit.label;
  try {
    const target = ONLINE_URL_TEMPLATE.replaceAll('{ip}', encodeURIComponent(ip));
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ONLINE_TIMEOUT_MS);
    let text;
    try {
      const r = await fetch(target, { signal: controller.signal, headers: { Accept: 'application/json' } });
      if (!r.ok) return '';
      text = await r.text();
    } finally {
      clearTimeout(timer);
    }
    const label = parseOnlineGeoLabel(JSON.parse(text.slice(0, 8192)));
    if (!label) return '';
    if (onlineGeoCache.size >= ONLINE_CACHE_MAX) {
      const oldest = onlineGeoCache.keys().next().value;
      if (oldest !== undefined) onlineGeoCache.delete(oldest);
    }
    onlineGeoCache.set(ip, { label, expires: now + ONLINE_CACHE_TTL_MS });
    return label;
  } catch {
    return '';
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', 'http://127.0.0.1');
  try {
    if (req.method === 'GET' && url.pathname === '/ip-geo') {
      // 首次启动解压内置种子/加载地址库（未挂载 /ipgeo 时每次重建都要解压）最多等 25 秒；
      // 未就绪返回 503，前端短时后重试，避免把空结果当成「查不到」缓存
      if (!ipGeoLoaded) {
        await Promise.race([ipGeoReady, new Promise((r) => setTimeout(r, 25_000))]);
      }
      const rawIp = url.searchParams.get('ip') || '';
      let label = lookupIpGeoLabel(rawIp);
      if (ONLINE_URL_TEMPLATE) {
        const ip = normalizeIpGeoInput(rawIp);
        if (ONLINE_PREFER) label = await lookupOnlineIpGeo(ip) || label;
        else if (!label) label = await lookupOnlineIpGeo(ip);
      }
      if (!ipGeoQuery && !label) {
        send(res, 503, { label: '', ready: false });
        return;
      }
      send(res, 200, { label });
      return;
    }
    if (req.method === 'GET' && url.pathname === '/health') {
      send(res, 200, { ok: true, running, queued: queue.length, ffmpeg: true });
      return;
    }
    if (req.method === 'POST' && url.pathname === '/history/link') {
      const body = await readBody(req, HISTORY_API_BODY_LIMIT);
      send(res, 200, await handleHistoryLink(body));
      return;
    }
    if (req.method === 'POST' && url.pathname === '/history/restore') {
      const body = await readBody(req, HISTORY_API_BODY_LIMIT);
      send(res, 200, await handleHistoryRestore(body));
      return;
    }
    if (req.method === 'POST' && url.pathname === '/history/prune') {
      const body = await readBody(req, HISTORY_API_BODY_LIMIT);
      send(res, 200, await handleHistoryPrune(body));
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
