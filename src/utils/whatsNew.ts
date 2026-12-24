// Week — 本次更新内容
//
// release-notes.json 随镜像一起打包，按版本号归类保存各版本更新说明，
// 因此升级后首次启动无需联网即可展示，且跨版本升级时会按版本分组列出。
// 启动时对比本地设置里记录的上次运行版本：
// - 无记录且本机没有历史使用痕迹：视为全新安装，只记录版本、不打扰；
// - 无记录但存在最近项目：是引入版本记录机制之前的老用户，按升级处理；
// - 与上次相同：不展示；
// - 检测到升级：展示上次版本之后的各版本说明（新到旧）并记录当前版本。
// 说明文件缺失或版本不匹配（如改完 VERSION 还没重新生成）则跳过展示。

import bundledNotes from '../../release-notes.json';
import type { ReleaseNotes, ReleaseNoteSection, VersionReleaseNotes } from './releaseNotes';
import { compareVersions } from './releaseNotes';
import { getAppPrefs, saveAppPrefs } from './appPrefs';

function normalizeSections(raw: unknown): ReleaseNoteSection[] {
  if (!Array.isArray(raw)) return [];
  const sections: ReleaseNoteSection[] = [];
  for (const entry of raw) {
    const section = entry as Record<string, unknown> | null;
    if (typeof section?.title !== 'string' || !Array.isArray(section.items)) continue;
    const items = section.items.filter((item: unknown): item is string => typeof item === 'string');
    if (items.length > 0) sections.push({ title: section.title, items });
  }
  return sections;
}

/** 校验并规范化随包内置的按版本号归类说明数据 */
function getBundledReleaseNotes(): ReleaseNotes | null {
  const data = bundledNotes as Record<string, unknown>;
  if (data.version !== __APP_VERSION__) return null;

  // 兼容旧格式（顶层 version + sections）：当作只有一个版本的说明
  const rawVersions = Array.isArray(data.versions)
    ? data.versions
    : Array.isArray(data.sections)
      ? [{ version: data.version, sections: data.sections }]
      : [];

  const versions: VersionReleaseNotes[] = [];
  for (const entry of rawVersions) {
    const item = entry as Record<string, unknown> | null;
    if (typeof item?.version !== 'string') continue;
    const sections = normalizeSections(item.sections);
    if (sections.length > 0) versions.push({ version: item.version, sections });
  }
  if (!versions.length) return null;

  versions.sort((a, b) => compareVersions(b.version, a.version));
  return { version: __APP_VERSION__, versions };
}

/** 与 familyStore 的最近项目记录共用同一个键，用于识别引入版本记录机制之前的老用户 */
const RECENT_PROJECTS_KEY = 'yiranji_recent_projects';

function hasLocalHistory(): boolean {
  try {
    return !!localStorage.getItem(RECENT_PROJECTS_KEY);
  } catch {
    return false;
  }
}

/** 只保留上次版本之后的更新（新到旧）；上次版本无法解析时保留全部 */
function filterVersions(notes: ReleaseNotes, previousVersion?: string): ReleaseNotes {
  const min = previousVersion?.trim();
  const validMin = min && /^\d+(\.\d+)*$/.test(min) ? min : null;
  const versions = validMin
    ? notes.versions.filter((v) => compareVersions(v.version, validMin) > 0)
    : notes.versions;
  return {
    version: notes.version,
    versions: versions.length > 0 ? versions : notes.versions.slice(0, 1),
  };
}

/**
 * 启动时判断是否需要展示「本次更新内容」。
 * 无论是否展示，都会把当前版本写回 lastRunVersion，避免下次重复判断。
 */
export function getStartupReleaseNotes(): ReleaseNotes | null {
  const prefs = getAppPrefs();
  const currentVersion = __APP_VERSION__;
  const previousVersion = prefs.lastRunVersion;

  if (!previousVersion) {
    saveAppPrefs({ ...prefs, lastRunVersion: currentVersion });
    if (!hasLocalHistory()) return null;
    const notes = getBundledReleaseNotes();
    return notes ? filterVersions(notes) : null;
  }

  if (previousVersion === currentVersion) {
    return null;
  }

  saveAppPrefs({ ...prefs, lastRunVersion: currentVersion });
  const notes = getBundledReleaseNotes();
  return notes ? filterVersions(notes, previousVersion) : null;
}
