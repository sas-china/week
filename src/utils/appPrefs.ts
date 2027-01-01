// Week — 应用级偏好设置
import type {
  AppPrefs,
  TreeLayoutMode,
} from './appSettings';
import {
  getAppPrefs,
  saveAppPrefs,
} from './appSettings';
import type { KinshipStyle } from './kinship';

export type { AppPrefs, TreeLayoutMode, KinshipStyle };
export { getAppPrefs, saveAppPrefs };

/** 家谱树节点布局变更事件（通知 TreePage 重建图） */
export const TREE_LAYOUT_MODE_EVENT = 'yiranji-tree-layout-mode-changed';
/** 家谱树人员位置锁定变更事件（通知 TreePage 切换拖拽开关） */
export const TREE_POSITION_LOCK_EVENT = 'yiranji-tree-position-lock-changed';
/** 称谓叫法（书面语/俗称）变更事件 */
export const KINSHIP_STYLE_EVENT = 'yiranji-kinship-style-changed';

/** 读取称谓叫法（未设置默认 formal 书面语） */
export function getKinshipStyle(): KinshipStyle {
  return getAppPrefs().kinshipStyle === 'colloquial' ? 'colloquial' : 'formal';
}

/** 设置称谓叫法并广播变更事件 */
export function setKinshipStyle(style: KinshipStyle) {
  const prefs = { ...getAppPrefs(), kinshipStyle: style };
  saveAppPrefs(prefs);
  try {
    window.dispatchEvent(new CustomEvent(KINSHIP_STYLE_EVENT, { detail: style }));
  } catch {
    // 环境不支持 CustomEvent 时忽略
  }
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

/** 随机 4 位数字，用于「某某家谱宗亲-1234」这种自动署名后缀 */
function randomOperatorTag(): string {
  let seed = 0;
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    seed = crypto.getRandomValues(new Uint32Array(1))[0];
  } else {
    seed = Math.floor(Math.random() * 0xffffffff);
  }
  return String(1000 + (seed % 9000));
}

/**
 * 读取操作日志的修改人署名。
 * 未手动设置时按「家谱名称宗亲-4位数字」生成，后缀每台设备每个家谱随机一次并写回本地，
 * 之后固定沿用，这样同一人的多条日志能归到一起，也不会都堆在同一个默认名字下。
 */
export function getOperatorName(familyName?: string): string {
  const prefs = getAppPrefs();
  const saved = (prefs.operatorName || '').trim();
  if (saved) return saved;
  const fam = (familyName || '').trim();
  const key = fam || '__default__';
  const tag = (prefs.autoOperatorTags || {})[key];
  if (tag) return fam ? `${fam}宗亲-${tag}` : `网页用户-${tag}`;
  const generated = randomOperatorTag();
  saveAppPrefs({ ...prefs, autoOperatorTags: { ...(prefs.autoOperatorTags || {}), [key]: generated } });
  return fam ? `${fam}宗亲-${generated}` : `网页用户-${generated}`;
}

/** 是否已手动指定署名；未指定时界面跟随当前家谱显示自动生成的署名 */
export function hasManualOperatorName(): boolean {
  return !!(getAppPrefs().operatorName || '').trim();
}

/** 设置操作日志的修改人署名；传空字符串恢复为按家谱名称自动生成的固定署名 */
export function setOperatorName(name: string, familyName?: string): string {
  const trimmed = name.trim().slice(0, 30);
  const prefs = { ...getAppPrefs() };
  if (trimmed) {
    prefs.operatorName = trimmed;
  } else {
    delete prefs.operatorName;
  }
  saveAppPrefs(prefs);
  return getOperatorName(familyName);
}
