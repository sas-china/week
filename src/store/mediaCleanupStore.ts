// Week — 无用媒体清理的后台进度状态（清理由 mediaCleanup 模块独立执行，切换页面不中断）
import { create } from 'zustand';

export type MediaCleanupStatus = 'idle' | 'running' | 'done' | 'error';
export type MediaCleanupPhase = '' | 'scan' | 'check' | 'delete' | 'write';

export interface MediaCleanupState {
  status: MediaCleanupStatus;
  phase: MediaCleanupPhase;
  message: string;
  targetLabel: string;
  targetKey: string;
  totalFiles: number;
  referencedFiles: number;
  orphanFiles: number;
  processedFiles: number;
  deletedFiles: number;
  deletedBytes: number;
  failedFiles: number;
  orphanPaths: string[];
  startedAt: number;
  finishedAt: number;
  error: string;
  patch: (patch: Partial<MediaCleanupState>) => void;
  reset: () => void;
}

const initial: Omit<MediaCleanupState, 'patch' | 'reset'> = {
  status: 'idle',
  phase: '',
  message: '',
  targetLabel: '',
  targetKey: '',
  totalFiles: 0,
  referencedFiles: 0,
  orphanFiles: 0,
  processedFiles: 0,
  deletedFiles: 0,
  deletedBytes: 0,
  failedFiles: 0,
  orphanPaths: [],
  startedAt: 0,
  finishedAt: 0,
  error: '',
};

export const useMediaCleanupStore = create<MediaCleanupState>((set) => ({
  ...initial,
  patch: (patch) => set(patch),
  reset: () => set({ ...initial }),
}));
