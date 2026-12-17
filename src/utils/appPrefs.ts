// Week — 应用级偏好设置（基于 settings.json 统一管理）
import type {
  AppPrefs,
  TreeLayoutMode,
} from './appSettings';
import {
  getAppPrefs,
  saveAppPrefs,
} from './appSettings';
import { isTauri } from './tauri';

export type { AppPrefs, TreeLayoutMode };
export { getAppPrefs, saveAppPrefs };

/** 家谱树节点布局变更事件（通知 TreePage 重建图） */
export const TREE_LAYOUT_MODE_EVENT = 'yiranji-tree-layout-mode-changed';
/** 家谱树人员位置锁定变更事件（通知 TreePage 切换拖拽开关） */
export const TREE_POSITION_LOCK_EVENT = 'yiranji-tree-position-lock-changed';

/** 读取默认保存目录（未设置返回空字符串） */
export function getDefaultSaveDir(): string {
  return getAppPrefs().defaultSaveDir || '';
}

/** 设置默认保存目录；传空字符串表示清除（恢复为每次询问） */
export function setDefaultSaveDir(dir: string) {
  const prefs = { ...getAppPrefs() };
  if (dir) {
    prefs.defaultSaveDir = dir;
  } else {
    delete prefs.defaultSaveDir;
  }
  saveAppPrefs(prefs);
}

/** 取路径的最后一级目录名，用于界面提示 */
export function getFolderName(path: string): string {
  if (!path) return '';
  const normalized = path.replace(/[\\/]+$/, '');
  const idx = Math.max(normalized.lastIndexOf('/'), normalized.lastIndexOf('\\'));
  return idx === -1 ? normalized : normalized.slice(idx + 1);
}

/** 读取家谱树节点布局方式（未设置默认返回 aligned，即同辈齐平） */
export function getTreeLayoutMode(): TreeLayoutMode {
  return getAppPrefs().treeLayoutMode === 'classic' ? 'classic' : 'aligned';
}

/** 设置家谱树节点布局方式，并广播变更事件（TreePage 监听后重建图） */
export function setTreeLayoutMode(mode: TreeLayoutMode) {
  const prefs = { ...getAppPrefs() };
  prefs.treeLayoutMode = mode;
  saveAppPrefs(prefs);
  try {
    window.dispatchEvent(new CustomEvent(TREE_LAYOUT_MODE_EVENT, { detail: mode }));
  } catch {
    // 环境不支持 CustomEvent 时忽略
  }
}

/** 读取是否锁定家谱树人员位置（未设置默认锁定） */
export function getLockPersonPositions(): boolean {
  return getAppPrefs().lockPersonPositions !== false;
}

/** 设置是否锁定家谱树人员位置，并广播变更事件（TreePage 监听后切换拖拽开关） */
export function setLockPersonPositions(locked: boolean) {
  const prefs = { ...getAppPrefs(), lockPersonPositions: locked };
  saveAppPrefs(prefs);
  try {
    window.dispatchEvent(new CustomEvent(TREE_POSITION_LOCK_EVENT, { detail: locked }));
  } catch {
    // 环境不支持 CustomEvent 时忽略
  }
}

/** 判断首页是否应该显示「示例家谱」按钮：首次未点击过，或安装了新版本时显示 */
export function shouldShowSampleEntry(currentAppVersion: string): boolean {
  const prefs = getAppPrefs();
  return prefs.sampleDismissedVersion !== currentAppVersion;
}

/** 标记当前版本的示例家谱已被点击过，之后在本版本下不再在首页显示 */
export function dismissSampleEntry(currentAppVersion: string) {
  const prefs = { ...getAppPrefs() };
  prefs.sampleDismissedVersion = currentAppVersion;
  saveAppPrefs(prefs);
}

/** 在设置页重置：允许在首页再次显示示例家谱按钮 */
export function resetSampleEntry() {
  const prefs = { ...getAppPrefs() };
  delete prefs.sampleDismissedVersion;
  saveAppPrefs(prefs);
}

/** 随机生成本机固定署名后缀（4 位大写字母数字） */
function randomOperatorTag(): string {
  const bytes = new Uint8Array(3);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  return Array.from(bytes, (b) => b.toString(36).padStart(2, '0')).join('').slice(0, 4).toUpperCase();
}

/**
 * 读取操作日志的修改人署名。
 * 未手动设置时随机生成一个「网页用户-XXXX / 桌面用户-XXXX」并写回本地，之后固定沿用，
 * 这样同一台设备的多条日志能区分出是同一个人操作，也不会全部堆在「网页用户」名下。
 */
export function getOperatorName(): string {
  const prefs = getAppPrefs();
  const saved = (prefs.operatorName || '').trim();
  if (saved) return saved;
  const auto = (prefs.autoOperatorName || '').trim();
  if (auto) return auto;
  const generated = `${isTauri() ? '桌面用户' : '网页用户'}-${randomOperatorTag()}`;
  saveAppPrefs({ ...prefs, autoOperatorName: generated });
  return generated;
}

/** 设置操作日志的修改人署名；传空字符串恢复为本机随机固定署名 */
export function setOperatorName(name: string): string {
  const trimmed = name.trim().slice(0, 30);
  const prefs = { ...getAppPrefs() };
  if (trimmed) {
    prefs.operatorName = trimmed;
  } else {
    delete prefs.operatorName;
  }
  saveAppPrefs(prefs);
  return getOperatorName();
}

/** 设置是否在首页显示示例家谱按钮 */
export function setSampleEntryEnabled(enabled: boolean, currentAppVersion: string) {
  const prefs = { ...getAppPrefs() };
  if (enabled) {
    delete prefs.sampleDismissedVersion;
  } else {
    prefs.sampleDismissedVersion = currentAppVersion;
  }
  saveAppPrefs(prefs);
}
