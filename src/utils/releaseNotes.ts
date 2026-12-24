// Week — 随包内置的版本更新说明类型

export interface ReleaseNoteSection {
  title: string;
  items: string[];
}

/** 单个版本的更新说明 */
export interface VersionReleaseNotes {
  version: string;
  sections: ReleaseNoteSection[];
}

export interface ReleaseNotes {
  /** 当前（最新）版本号 */
  version: string;
  /** 按版本号归类、新到旧排列的各版本更新说明 */
  versions: VersionReleaseNotes[];
}

/** 比较语义化版本号（如 1.1.10 > 1.1.2），返回 -1 / 0 / 1 */
export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map((x) => Number.parseInt(x, 10) || 0);
  const pb = b.split('.').map((x) => Number.parseInt(x, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const x = pa[i] || 0;
    const y = pb[i] || 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}
