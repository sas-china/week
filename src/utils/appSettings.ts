// Week — 统一家谱设置/应用偏好管理（基于浏览器本地存储）
import type { KinshipStyle } from './kinship';

export type TreeLayoutMode = 'classic' | 'aligned';

export interface AppPrefs {
  /** 家谱树节点布局模式；未设置默认视为 aligned（同辈齐平） */
  treeLayoutMode?: TreeLayoutMode;
  /** 是否锁定家谱树人员位置；开启后人员卡片不可拖动（未设置默认锁定） */
  lockPersonPositions?: boolean;
  /** 称谓叫法：formal=书面语（祖父/祖母），colloquial=俗称（爷爷/奶奶）；未设置默认书面语 */
  kinshipStyle?: KinshipStyle;
  /** 上一次启动时的软件版本号；用于判断是否刚升级，决定要不要展示本次更新内容 */
  lastRunVersion?: string;
  /** 操作日志中显示的修改人署名 */
  operatorName?: string;
  /** 未手动设置署名时，按家谱名称随机生成的 4 位数字后缀（家谱名称 → 后缀），本机固定 */
  autoOperatorTags?: Record<string, string>;
}

const PREFS_STORAGE_KEY = 'yiranji_app_prefs';
const RECENT_STORAGE_KEY = 'yiranji_recent_projects';

function readInitialPrefs(): AppPrefs {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(PREFS_STORAGE_KEY) : null;
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return {};
    return parsed as AppPrefs;
  } catch {
    return {};
  }
}

let cachedPrefs: AppPrefs = readInitialPrefs();

type Listener = () => void;
const listeners = new Set<Listener>();

function notifyChange() {
  listeners.forEach(fn => {
    try {
      fn();
    } catch {
      // 忽略回调执行异常
    }
  });
}

export function subscribeSettings(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** 初始化设置：配置直接读写本地存储，此处仅保留启动时调用入口 */
export function initAppSettings(): Promise<void> {
  return Promise.resolve();
}

/** 读取全局应用偏好设置（同步） */
export function getAppPrefs(): AppPrefs {
  return cachedPrefs;
}

/** 保存全局应用偏好设置并写入本地存储 */
export function saveAppPrefs(next: AppPrefs): AppPrefs {
  cachedPrefs = { ...next };
  try {
    localStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify(cachedPrefs));
  } catch {}
  notifyChange();
  return cachedPrefs;
}

/** 保存最近打开项目列表并写入本地存储 */
export function saveRecentProjectsList(list: any[]): void {
  try {
    localStorage.setItem(RECENT_STORAGE_KEY, JSON.stringify(list));
  } catch {}
}
