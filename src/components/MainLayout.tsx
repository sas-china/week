import { Outlet, NavLink, useNavigate, useLocation } from 'react-router-dom';
import { useState, useEffect, useRef, useCallback } from 'react';
import { useFamilyStore } from '../store/familyStore';
import { isTauri, openUrl } from '../utils/tauri';
import { sha256, grantWebUnlock, webUnlockScope, revokeWebUnlock, SKIP_AUTO_OPEN_KEY } from '../utils';
import { recordAuditLog } from '../utils/auditLog';
import { formatCleanupBytes } from '../utils/mediaCleanup';
import { useMediaCleanupStore } from '../store/mediaCleanupStore';
import { exportTreeImage, type RenderScale } from '../utils/imageExport';
import { exportTreeGraphHtml } from '../utils/htmlGraphExport';
import { exportTreeHtml } from '../utils/htmlExport';
import { exportFamilyBook, BOOK_STYLE_INFO, type BookLayoutStyle } from '../utils/bookExport';
import { waitTreeCanvasReady } from '../utils/exportUtils';
import MediaImportProgress from './MediaImportProgress';
import SaveAsDialog, { type NotifyFn, type HtmlExportStyle, type ExportCategory } from './SaveAsDialog';
import DataMigrationDialog from './DataMigrationDialog';
import './MainLayout.css';

/** 问题反馈表单地址 */
const FEEDBACK_URL = 'https://docs.qq.com/form/page/DRHJ3bmd6Q3RqaENT';

export default function MainLayout() {
  const {
    project,
    currentFilePath,
    saveCurrentProject,
    saveProjectAs,
    closeProject,
    serverTarget,
    webLocked,
    setWebLocked,
  } = useFamilyStore();
  const cleanup = useMediaCleanupStore();
  const navigate = useNavigate();
  const location = useLocation();

  const [showWebNotice, setShowWebNotice] = useState(false);

  // 只读解锁弹窗
  const [unlockOpen, setUnlockOpen] = useState(false);
  const [unlockPwd, setUnlockPwd] = useState('');
  const [unlockErr, setUnlockErr] = useState('');
  const [unlocking, setUnlocking] = useState(false);

  // 数据导出弹窗与结果通知（toast）
  const [saveAsOpen, setSaveAsOpen] = useState(false);
  const [exportCategory, setExportCategory] = useState<ExportCategory | undefined>(undefined);
  const [toast, setToast] = useState<{ text: string; type: 'success' | 'error' | 'info' } | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  // 退出登录确认弹窗
  const [logoutOpen, setLogoutOpen] = useState(false);

  // 软件设置 → 数据导出：页面内通过事件请求打开导出弹窗并预选类别
  useEffect(() => {
    const onOpenExport = (e: Event) => {
      const detail = (e as CustomEvent<{ category?: ExportCategory }>).detail;
      setExportCategory(detail?.category);
      setSaveAsOpen(true);
    };
    window.addEventListener('week:open-export', onOpenExport);
    return () => window.removeEventListener('week:open-export', onOpenExport);
  }, []);

  // 只读模式下禁止进入软件设置：直接访问地址时退回家谱树并提示解锁
  useEffect(() => {
    if (webLocked && location.pathname === '/settings') {
      setToast({ text: '只读模式下暂不能进入软件设置，请先输入密码解锁编辑。', type: 'error' });
      navigate('/tree', { replace: true });
    }
  }, [webLocked, location.pathname, navigate]);

  useEffect(() => {
    if (toast) {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
      toastTimerRef.current = window.setTimeout(() => setToast(null), 6000);
    }
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, [toast]);

  const notify: NotifyFn = (text, type) => {
    setToast({ text, type });
  };

  const familyName = project?.meta.familyName || '家谱';

  // 若当前不在家谱树页面，先切换过去并等待画布挂载完成
  const ensureTreeCanvas = useCallback(async () => {
    if (!document.querySelector('.react-flow__viewport')) {
      navigate('/tree');
    }
    await waitTreeCanvasReady();
  }, [navigate]);

  const handleExportImage = useCallback(
    async (format: 'jpg' | 'png', renderScale: RenderScale, options?: { includePlaceholders?: boolean }) => {
      await ensureTreeCanvas();
      return exportTreeImage(format, renderScale, `${familyName}-家谱图.${format}`, options);
    },
    [ensureTreeCanvas, familyName]
  );

  // HTML 导出不依赖页面 DOM（自己算布局），因此无需先切到家谱树
  const handleExportHtml = useCallback(
    async (style: HtmlExportStyle, options?: { includePlaceholders?: boolean }) => {
      if (style === 'outline') {
        return exportTreeHtml(`${familyName}-家谱大纲.html`, `${familyName} · 家谱大纲`, options);
      }
      return exportTreeGraphHtml(`${familyName}-家谱图.html`, `${familyName} · 家谱图`, options);
    },
    [familyName]
  );

  // 族谱排版导出（欧式/苏式/宝塔式/牒记式/现代式）：生成 A4 分页 PDF 书册
  const handleExportBook = useCallback(
    async (
      style: BookLayoutStyle,
      options?: { includePlaceholders?: boolean; onProgress?: (stage: string) => void }
    ) => {
      const label = BOOK_STYLE_INFO[style].label;
      return exportFamilyBook(style, `${familyName}-族谱-${label}.pdf`, options);
    },
    [familyName]
  );

  // 无活动项目时（如直接访问 /tree），在 effect 中重定向，避免渲染期调用 navigate 被 React 忽略
  useEffect(() => {
    if (!project) navigate('/');
  }, [project, navigate]);

  if (!project) {
    return null;
  }

  const handleSave = async () => {
    if (webLocked) {
      setToast({ text: '当前为只读模式，请先在页面顶部输入保护密码解锁编辑。', type: 'error' });
      return;
    }
    try {
      if (isTauri() && !currentFilePath) {
        const ok = await saveProjectAs();
        if (ok) {
          notify('档案已成功保存！', 'success');
        }
      } else {
        await saveCurrentProject();
        notify(
          isTauri()
            ? '档案已成功保存！'
            : serverTarget
              ? `已保存到服务器档案「${serverTarget.name}」！`
              : '已保存到浏览器缓存；如需同步到服务器，请用「软件设置 → 数据导出 → YRJ 档案」导出后上传。',
          'success'
        );
      }
    } catch (err) {
      console.error('保存档案失败:', err);
      notify(`保存档案失败：${(err as Error)?.message || '未知错误'}`, 'error');
    }
  };

  const closeUnlockDialog = () => {
    setUnlockOpen(false);
    setUnlockPwd('');
    setUnlockErr('');
  };

  // 输入软件中设置的「保护密码」解锁编辑（与桌面版加密密码同源：meta.passwordHash）
  const handleUnlock = async () => {
    if (!project?.meta.passwordHash) return;
    if (!unlockPwd.trim()) {
      setUnlockErr('请输入保护密码');
      return;
    }
    setUnlocking(true);
    try {
      const hash = await sha256(unlockPwd.trim());
      if (hash !== project.meta.passwordHash) {
        setUnlockErr('密码错误，请重试');
        return;
      }
      setWebLocked(false);
      // 解锁状态保活 4 小时：期间刷新页面无需重新输入密码
      grantWebUnlock(webUnlockScope(project.meta.familyName, serverTarget?.name));
      closeUnlockDialog();
      setToast({ text: '已解锁，现在可以编辑并保存档案（4 小时内刷新无需重新解锁）。', type: 'success' });
      void recordAuditLog('解锁编辑', `输入保护密码解锁家谱「${project.meta.familyName}」的编辑权限`, {
        serverTarget,
        workspacePath: currentFilePath,
        familyName: project.meta.familyName,
      });
    } finally {
      setUnlocking(false);
    }
  };

  // 退出登录：保存未提交修改、清除本档案的网页解锁状态并返回欢迎页
  const handleLogout = async () => {
    const ctx = {
      serverTarget,
      workspacePath: currentFilePath,
      familyName: project?.meta.familyName,
    };
    await recordAuditLog('退出登录', `退出家谱「${project?.meta.familyName || '家谱'}」`, ctx);
    revokeWebUnlock(webUnlockScope(project?.meta.familyName, serverTarget?.name));
    try {
      sessionStorage.setItem(SKIP_AUTO_OPEN_KEY, '1');
    } catch {
      // 存储不可用时忽略
    }
    setLogoutOpen(false);
    closeProject();
    navigate('/');
  };

  return (
    <div className="main-layout">
      {/* 侧边栏 */}
      <aside className="sidebar">
        <div className="sidebar-header">
          <img src="/week-logo.png" alt="Week" className="sidebar-logo" draggable={false} />
          <div className="sidebar-brand-text">
            <div className="sidebar-app-name">Week</div>
            <div className="sidebar-tagline">一脉相承，家谱自明</div>
            <div className="sidebar-family-name">{project.meta.familyName}</div>
          </div>
        </div>

        <nav className="sidebar-nav">
          <NavLink
            to="/tree"
            className={({ isActive }) =>
              `sidebar-nav-item nav-item-tree ${isActive ? 'active' : ''}`
            }
          >
            <span className="nav-icon">🌳</span>
            <span>家谱树</span>
          </NavLink>

          <NavLink
            to="/persons"
            className={({ isActive }) =>
              `sidebar-nav-item nav-item-persons ${isActive ? 'active' : ''}`
            }
          >
            <span className="nav-icon">👤</span>
            <span>人员列表</span>
          </NavLink>

          <button className="sidebar-nav-item nav-item-save" onClick={handleSave}>
            <span className="nav-icon">💾</span>
            <span>保存档案</span>
          </button>

          <hr className="divider" style={{ margin: '8px 12px' }} />

          {webLocked ? (
            <button
              type="button"
              className="sidebar-nav-item nav-item-settings nav-item-locked"
              title="只读模式下暂不能进入软件设置，请先解锁编辑"
              onClick={() =>
                setToast({ text: '只读模式下暂不能进入软件设置，请先输入密码解锁编辑。', type: 'error' })
              }
            >
              <span className="nav-icon">⚙️</span>
              <span>软件设置</span>
            </button>
          ) : (
            <NavLink
              to="/settings"
              className={({ isActive }) =>
                `sidebar-nav-item nav-item-settings ${isActive ? 'active' : ''}`
              }
            >
              <span className="nav-icon">⚙️</span>
              <span>软件设置</span>
            </NavLink>
          )}

          {/* 退出登录：保存当前档案并返回欢迎页（数据导出已移至软件设置内） */}
          <button className="sidebar-nav-item nav-item-home" onClick={() => setLogoutOpen(true)}>
            <span className="nav-icon">🚪</span>
            <span>退出登录</span>
          </button>
        </nav>

        {/* 侧边栏底部：网页版只保留「网页版使用说明」，反馈/仓库入口仅桌面版显示 */}
        <div className="sidebar-footer">
          {!isTauri() && (
            <span
              className="sidebar-web-notice-btn"
              onClick={() => setShowWebNotice(true)}
              style={{ cursor: 'pointer' }}
              role="button"
              title="网页版使用说明（在线编辑、保存到服务器、与桌面版互通）"
            >
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="12" r="10" />
                <line x1="12" y1="16" x2="12" y2="12" />
                <line x1="12" y1="8" x2="12.01" y2="8" />
              </svg>
            </span>
          )}
          {isTauri() && (
            <span
              className="sidebar-feedback-link"
              onClick={() => openUrl(FEEDBACK_URL)}
              style={{ cursor: 'pointer' }}
              role="link"
              title="问题反馈"
            >
              <img src="/feedback.svg" alt="问题反馈" className="sidebar-feedback-icon" />
            </span>
          )}
          {isTauri() && (
            <span
              className="sidebar-github-link"
              onClick={() => openUrl('https://github.com/hcllmsx/yiranji')}
              style={{ cursor: 'pointer' }}
              role="link"
              title="开源仓库：hcllmsx/yiranji 点击前往"
            >
              <img src="/github.svg" alt="GitHub" className="sidebar-github-icon" />
            </span>
          )}
        </div>
      </aside>

      {/* 主内容区 */}
      <main className="main-content">
        {webLocked && (
          <div className="web-lock-banner">
            <span className="web-lock-banner-icon">🔒</span>
            <div className="web-lock-banner-text">
              只读浏览模式：该家谱设置了保护密码，输入密码后才能编辑与保存
            </div>
            <button className="btn btn-primary btn-sm" onClick={() => setUnlockOpen(true)}>
              输入密码解锁编辑
            </button>
          </div>
        )}
        <Outlet />
      </main>

      {/* 媒体文件导入进度浮层 */}
      <MediaImportProgress />

      {/* 无用媒体后台清理进度浮层（切换页面后仍持续显示） */}
      {cleanup.status !== 'idle' &&
        (cleanup.status === 'running' ||
          (!!serverTarget && cleanup.targetKey === `${serverTarget.kind}:${serverTarget.name}`)) && (
        <div
          className={`cleanup-bg-pill ${cleanup.status}`}
          title={cleanup.message}
          onClick={() => {
            if (!webLocked) navigate('/settings#cleanup-section');
          }}
        >
          {cleanup.status === 'running' ? (
            <span className="cleanup-bg-spinner" aria-hidden="true" />
          ) : (
            <span className="cleanup-bg-icon">{cleanup.status === 'done' ? '✓' : '!'}</span>
          )}
          <span className="cleanup-bg-text">
            {cleanup.status === 'running'
              ? `后台清理无用媒体中${cleanup.orphanFiles > 0 ? ` ${cleanup.processedFiles}/${cleanup.orphanFiles}` : '…'}`
              : cleanup.status === 'done'
                ? `无用媒体清理完成：删除 ${cleanup.deletedFiles} 个${cleanup.deletedBytes > 0 ? `（${formatCleanupBytes(cleanup.deletedBytes)}）` : ''}`
                : `无用媒体清理失败：${cleanup.error || '请到软件设置查看'}`}
          </span>
          {cleanup.status !== 'running' && (
            <button
              type="button"
              className="cleanup-bg-close"
              aria-label="关闭"
              onClick={(e) => {
                e.stopPropagation();
                cleanup.reset();
              }}
            >
              ✕
            </button>
          )}
        </div>
      )}

      {/* 旧版档案升级提示（断过关系才会弹） */}
      <DataMigrationDialog />

      {/* 数据导出弹窗 */}
      <SaveAsDialog
        open={saveAsOpen}
        familyName={familyName}
        initialCategory={exportCategory}
        onClose={() => setSaveAsOpen(false)}
        onExportYrj={saveProjectAs}
        onExportImage={handleExportImage}
        onExportHtml={handleExportHtml}
        onExportBook={handleExportBook}
        notify={notify}
      />

      {/* 导出结果 Toast 通知 */}
      {toast && (
        <div
          className={`saveas-toast ${toast.type}`}
          onClick={() => setToast(null)}
        >
          <span className="saveas-toast-icon">
            {toast.type === 'success' ? '✓' : toast.type === 'error' ? '✕' : 'ℹ'}
          </span>
          <span className="saveas-toast-text">{toast.text}</span>
          <button className="saveas-toast-close" aria-label="关闭">✕</button>
        </div>
      )}

      {/* 只读解锁弹窗 */}
      {unlockOpen && (
        <div className="custom-dialog-overlay" onClick={closeUnlockDialog}>
          <div className="custom-dialog-box animate-scale-in" onClick={(e) => e.stopPropagation()} style={{ maxWidth: '380px' }}>
            <div className="custom-dialog-header">
              <span className="custom-dialog-icon">🔒</span>
              <span className="custom-dialog-title">解锁编辑</span>
            </div>
            <div className="custom-dialog-message" style={{ textAlign: 'left' }}>
              <p style={{ margin: '0 0 10px 0', fontSize: '13px', color: 'var(--color-text-secondary)' }}>
                请输入软件「设置」中为该家谱设置的<strong>保护密码</strong>（与加密密码相同）：
              </p>
              <input
                type="password"
                className="form-input"
                autoFocus
                value={unlockPwd}
                onChange={(e) => {
                  setUnlockPwd(e.target.value);
                  setUnlockErr('');
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleUnlock();
                }}
                placeholder="保护密码"
              />
              {unlockErr && (
                <div style={{ marginTop: '8px', fontSize: '12.5px', color: 'var(--color-danger, #ef4444)' }}>
                  {unlockErr}
                </div>
              )}
            </div>
            <div className="custom-dialog-buttons">
              <button type="button" className="btn btn-secondary btn-sm" onClick={closeUnlockDialog}>
                取消
              </button>
              <button type="button" className="btn btn-primary btn-sm" disabled={unlocking} onClick={handleUnlock}>
                {unlocking ? '验证中…' : '解锁'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 退出登录确认弹窗 */}
      {logoutOpen && (
        <div className="custom-dialog-overlay" onClick={() => setLogoutOpen(false)}>
          <div className="custom-dialog-box animate-scale-in" onClick={(e) => e.stopPropagation()} style={{ maxWidth: '380px' }}>
            <div className="custom-dialog-header">
              <span className="custom-dialog-icon">🚪</span>
              <span className="custom-dialog-title">退出登录</span>
            </div>
            <div className="custom-dialog-message" style={{ textAlign: 'left', lineHeight: 1.6, fontSize: '13.5px' }}>
              将自动保存未提交的修改并退出当前家谱，返回欢迎页
              {project?.meta.passwordHash ? '；该家谱设置了保护密码，再次进入需重新解锁' : ''}。
            </div>
            <div className="custom-dialog-buttons">
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => setLogoutOpen(false)}>
                取消
              </button>
              <button type="button" className="btn btn-primary btn-sm" onClick={handleLogout}>
                退出登录
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 网页版数据保存说明弹窗 */}
      {showWebNotice && (
        <div className="custom-dialog-overlay" onClick={() => setShowWebNotice(false)}>
          <div className="custom-dialog-box animate-scale-in" onClick={(e) => e.stopPropagation()} style={{ maxWidth: '440px' }}>
            <div className="custom-dialog-header">
              <span className="custom-dialog-icon">ℹ️</span>
              <span className="custom-dialog-title">网页版使用说明</span>
            </div>
            <div className="custom-dialog-message" style={{ textAlign: 'left', lineHeight: '1.6', fontSize: '13.5px' }}>
              <p style={{ margin: '0 0 10px 0' }}>
                1. <strong>在线编辑</strong>：网页版支持新建、编辑人员与上传照片，点击侧边栏「保存档案」会<strong>直接保存回服务器</strong>，刷新或其他设备打开即可看到。
              </p>
              <p style={{ margin: '0 0 10px 0' }}>
                2. <strong>服务器档案</strong>：当前家谱的工程数据、照片等媒体、操作日志都保存在服务器数据目录中；在「软件设置 → 高级设置」可清理无用的照片等媒体、查看操作日志。
              </p>
              <p style={{ margin: '0 0 10px 0' }}>
                3. <strong>自动加载</strong>：打开网页时系统会自动加载服务器上最新的家谱档案。
              </p>
              <p style={{ margin: 0 }}>
                4. <strong>开源仓库</strong>：
                <a
                  href="https://github.com/zhousai20/week"
                  target="_blank"
                  rel="noopener noreferrer"
                  style={{ color: 'var(--color-accent)', wordBreak: 'break-all' }}
                >
                  github.com/zhousai20/week
                </a>
                ，欢迎 Star 与反馈问题。
              </p>
            </div>
            <div className="custom-dialog-buttons">
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => setShowWebNotice(false)}
              >
                我知道了
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
