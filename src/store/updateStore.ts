import { create } from 'zustand';
import type { ReleaseNotes } from '../utils/releaseNotes';

// Week — 「本次更新内容」弹窗全局状态
//
// 升级后首次启动弹出，内容随镜像内置，无需联网。

interface UpdateDialogState {
  /** 非空时展示「本次更新内容」弹窗 */
  whatsNewNotes: ReleaseNotes | null;
  openWhatsNew: (notes: ReleaseNotes) => void;
  closeWhatsNew: () => void;
}

export const useUpdateStore = create<UpdateDialogState>((set) => ({
  whatsNewNotes: null,
  openWhatsNew: (notes) => set({ whatsNewNotes: notes }),
  closeWhatsNew: () => set({ whatsNewNotes: null }),
}));
