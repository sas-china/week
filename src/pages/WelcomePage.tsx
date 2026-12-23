import { useState, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { useFamilyStore } from '../store/familyStore';
import { recordAuditLog } from '../utils/auditLog';
import { fetchServerProjects, loadServerProject, createServerProjectDir, unpackYrjBytes, saveYrjProjectAsServerDir, fetchServerHistoryInfo, loadServerHistoryVersion, type ServerProjectEntry, type ServerUnlockMode, type ServerHistorySlot } from '../utils/serverViewer';
import { normalizeRecoveryCode } from '../utils/archiveCrypto';
import { sha256, grantWebUnlock, grantWebViewUnlock, webUnlockScope, SKIP_AUTO_OPEN_KEY } from '../utils';
import RecoveryResetModal from '../components/RecoveryResetModal';
import RecoveryAfterUseModal from '../components/RecoveryAfterUseModal';
import type { FamilyProject } from '../types';
import './WelcomePage.css';

/** 连续输错这么多次密码后，解锁弹窗才提供「用恢复代码重置密码」 */
const RECOVERY_UNLOCK_AFTER = 3;

/**
 * 网页版只读锁：
 * - 输入编辑密码打开 → 可编辑，记录解锁状态供刷新后保活；
 * - 只设置只读密码（没有编辑密码）时，只读密码就是唯一钥匙：打开即可编辑（同时本地记住只读密码）；
 * - 同时设置了只读密码与编辑密码时，只读密码只授予只读浏览；
 * - 靠恢复代码解开的（viaRecovery）先按只读处理，随后进入「重置密码」流程再放行。
 */
function applyWebReadOnly(project: FamilyProject, unlock: ServerUnlockMode, viaRecovery = false) {
  const store = useFamilyStore.getState();
  const scope = webUnlockScope(project.meta?.familyName, store.serverTarget?.name);
  const hasEditPassword = !!project.meta?.hasPassword && !!project.meta?.passwordHash;
  const hasViewPassword = !!project.meta?.viewPasswordHash;
  if (!viaRecovery) {
    if (unlock === 'edit' && hasEditPassword) {
      // 打开即取得编辑权限，记录解锁状态供刷新后保活
      grantWebUnlock(scope);
    }
    if (hasViewPassword && (unlock === 'view' || (unlock === 'edit' && !hasEditPassword))) {
      // 只读密码本地最长保活，之后打开无需重复输入
      grantWebViewUnlock(scope);
    }
  }
  const locked = unlock === 'view';
  useFamilyStore.setState({ webLocked: locked });
}

export default function WelcomePage() {
  const navigate = useNavigate();
  const {
    createProject,
    importProjectFromJSON,
    setServerTarget,
  } = useFamilyStore();

  const [showCreateModal, setShowCreateModal] = useState(false);
  const [surname, setSurname] = useState('');
  const [familyName, setFamilyName] = useState('');
  const [password, setPassword] = useState('');

  // 密码确认对话框（创建时）
  const [showPwdConfirmDialog, setShowPwdConfirmDialog] = useState(false);
  const [pendingCreatePwd, setPendingCreatePwd] = useState('');

  // 网页只读查看器：服务器家谱列表
  const [serverProjects, setServerProjects] = useState<ServerProjectEntry[]>([]);
  const [serverLoading, setServerLoading] = useState(false);
  const [serverError, setServerError] = useState('');
  const [viewerLoadingName, setViewerLoadingName] = useState('');
  const [pendingServerEntry, setPendingServerEntry] = useState<ServerProjectEntry | null>(null);
  const [serverUnlockPassword, setServerUnlockPassword] = useState('');
  // 解锁方式：密码，或连续输错多次后改用恢复代码重置密码
  const [unlockMode, setUnlockMode] = useState<'password' | 'recovery'>('password');
  const [serverUnlockAttempts, setServerUnlockAttempts] = useState(0);
  const [serverUnlockError, setServerUnlockError] = useState('');
  // 用恢复代码打开后：先重置只读密码/编辑密码，再问保留原代码继续用还是换发新代码
  const [recoveryReset, setRecoveryReset] = useState<{
    code: string;
    title: string;
    name: string;
    hasViewPassword: boolean;
    hasEditPassword: boolean;
  } | null>(null);
  const [recoveryAfterUse, setRecoveryAfterUse] = useState<{ code: string; title: string; name: string } | null>(null);

  // 网页查看器：历史版本弹窗（最近一次修改 / 前一天 / 前一周 / 前一个月 / 前一年）
  const [historyEntry, setHistoryEntry] = useState<ServerProjectEntry | null>(null);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState('');
  const [historySlots, setHistorySlots] = useState<ServerHistorySlot[]>([]);
  const [historyEditHash, setHistoryEditHash] = useState<string | undefined>(undefined);
  const [historyFamilyName, setHistoryFamilyName] = useState<string>('');
  const [historySelected, setHistorySelected] = useState<ServerHistorySlot | null>(null);
  const [historyPwd, setHistoryPwd] = useState('');
  const [historyPwdErr, setHistoryPwdErr] = useState('');
  // 改过只读密码后，旧历史版本仍密封在旧口令下：需要单独输入该版本的解密口令
  const [historyKeyNeeded, setHistoryKeyNeeded] = useState(false);
  const [historyKey, setHistoryKey] = useState('');
  const [historyBusy, setHistoryBusy] = useState(false);

  // 首页导入 GEDCOM（.ged）
  const gedInputRef = useRef<HTMLInputElement>(null);
  const [importingGed, setImportingGed] = useState(false);

  // 首页导入 YRJ 档案（.yrj，支持加密档案）
  const yrjInputRef = useRef<HTMLInputElement>(null);
  const [importingYrj, setImportingYrj] = useState(false);
  const [pendingYrjImport, setPendingYrjImport] = useState<{ bytes: Uint8Array<ArrayBuffer>; fileName: string } | null>(null);
  const [yrjUnlockPassword, setYrjUnlockPassword] = useState('');
  const [yrjUnlockError, setYrjUnlockError] = useState('');

  // 自定义对话框相关
  const [dialog, setDialog] = useState<{
    show: boolean;
    type: 'alert';
    title: string;
    message: string;
    onConfirm?: () => void;
  }>({
    show: false,
    type: 'alert',
    title: '',
    message: '',
  });

  const showCustomAlert = (message: string, title = '提示', onConfirm?: () => void) => {
    setDialog({
      show: true,
      type: 'alert',
      title,
      message,
      onConfirm: () => {
        setDialog(prev => ({ ...prev, show: false }));
        onConfirm?.();
      }
    });
  };

  // 网页查看器：拉取服务器数据目录中的家谱清单
  const refreshServerProjects = async () => {
    setServerLoading(true);
    setServerError('');
    try {
      const list = await fetchServerProjects();
      setServerProjects(list);
      tryAutoOpenLatest(list);
    } catch (e: any) {
      setServerError(e?.message || String(e));
    } finally {
      setServerLoading(false);
    }
  };

  useEffect(() => {
    refreshServerProjects();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 网页查看器：首次进入时自动加载最新的家谱档案
  const autoOpenedRef = useRef(false);
  const tryAutoOpenLatest = async (list: ServerProjectEntry[]) => {
    if (autoOpenedRef.current || list.length === 0) return;
    // 退出登录回到首页时跳过自动加载，停留在欢迎页由用户重新选择家谱
    try {
      if (sessionStorage.getItem(SKIP_AUTO_OPEN_KEY)) {
        sessionStorage.removeItem(SKIP_AUTO_OPEN_KEY);
        autoOpenedRef.current = true;
        return;
      }
    } catch {
      // 存储不可用时忽略
    }
    autoOpenedRef.current = true;
    const latest = list[0];
    setViewerLoadingName(latest.title);
    try {
      const { project: serverProject, unlock } = await loadServerProject(latest);
      await importProjectFromJSON(serverProject);
      // 记录服务器保存目标：之后修改会自动保存回服务器
      setServerTarget({ kind: latest.kind, name: latest.fileName });
      applyWebReadOnly(serverProject, unlock);
      void recordAuditLog(
        '打开家谱',
        `自动打开服务器${latest.kind === 'dir' ? '文件夹档案' : '档案'}「${latest.fileName}」`,
        {
          serverTarget: { kind: latest.kind, name: latest.fileName },
          familyName: serverProject.meta.familyName,
          requireEncryption: !!serverProject.meta.viewPasswordHash,
        }
      );
      navigate('/tree');
    } catch (e: any) {
      if (e?.message === 'PASSWORD_REQUIRED_OR_INCORRECT') {
        // 加密档案：停留在首页并弹出密码框
        setPendingServerEntry(latest);
        setUnlockMode('password');
        setServerUnlockAttempts(0);
      }
      // 其它错误静默处理，停在列表页供用户手动点击
    } finally {
      setViewerLoadingName('');
    }
  };

  // 网页查看器：打开服务器上的家谱
  const openServerEntry = async (
    entry: ServerProjectEntry,
    pwd?: string,
    mode: 'password' | 'recovery' = 'password'
  ) => {
    setViewerLoadingName(entry.title);
    try {
      const { project: serverProject, unlock, viaRecovery } = await loadServerProject(entry, pwd);
      await importProjectFromJSON(serverProject);
      // 记录服务器保存目标与解密密码（加密档案保存时沿用同一密码）
      setServerTarget({ kind: entry.kind, name: entry.fileName });
      if (unlock === 'edit' && pwd) useFamilyStore.setState({ projectPassword: pwd });
      applyWebReadOnly(serverProject, unlock, viaRecovery);
      setPendingServerEntry(null);
      setServerUnlockPassword('');
      setServerUnlockError('');
      setServerUnlockAttempts(0);
      setUnlockMode('password');
      void recordAuditLog(
        '打开家谱',
        `从服务器档案列表打开${entry.kind === 'dir' ? '文件夹档案' : '档案'}「${entry.fileName}」${
          viaRecovery ? '，用恢复代码打开' : pwd ? '，已输入访问密码' : ''
        }`,
        {
          serverTarget: { kind: entry.kind, name: entry.fileName },
          familyName: serverProject.meta.familyName,
          requireEncryption: !!serverProject.meta.viewPasswordHash,
        }
      );
      // 用恢复代码打开：先重置只读密码与编辑密码，再问保留这把代码继续用还是换发新的一把。
      // 只要这次是用户亲手输入口令打开的（pwd 非空）且走的是恢复代码通道，输入的就是恢复代码
      const typedRecovery = viaRecovery && !!pwd;
      if (typedRecovery) {
        setRecoveryReset({
          code: normalizeRecoveryCode(pwd!),
          title: entry.title,
          name: entry.fileName,
          hasViewPassword: !!serverProject.meta.viewPasswordHash,
          hasEditPassword: !!serverProject.meta.hasPassword && !!serverProject.meta.passwordHash,
        });
        return;
      }
      navigate('/tree');
    } catch (e: any) {
      if (e?.message === 'PASSWORD_REQUIRED_OR_INCORRECT') {
        setPendingServerEntry(entry);
        setServerUnlockPassword('');
        if (mode === 'recovery' && pwd) {
          // 恢复代码不对：停留在恢复模式，不往「输错密码」里计数
          setServerUnlockError('恢复代码不正确，请重新输入');
          return;
        }
        if (!pwd) {
          // 点开一个加密档案却还没输入：从密码模式、零次错误开始
          setUnlockMode('password');
          setServerUnlockAttempts(0);
          setServerUnlockError('');
          return;
        }
        const attempts = serverUnlockAttempts + 1;
        setServerUnlockAttempts(attempts);
        if (attempts >= RECOVERY_UNLOCK_AFTER) {
          // 连续输错多次：切到恢复代码模式
          setUnlockMode('recovery');
          setServerUnlockError('密码已多次输错。如果忘记了密码，请输入当初保存的恢复代码来重置只读密码和编辑密码。');
        } else {
          setUnlockMode('password');
          setServerUnlockError(`密码错误，请重新输入（已错 ${attempts} 次）`);
        }
      } else {
        showCustomAlert(`打开家谱失败：${e?.message || e}`);
      }
    } finally {
      setViewerLoadingName('');
    }
  };

  // 网页查看器：历史版本弹窗
  const resetHistoryModal = () => {
    setHistoryEntry(null);
    setHistorySlots([]);
    setHistoryError('');
    setHistoryEditHash(undefined);
    setHistoryFamilyName('');
    setHistorySelected(null);
    setHistoryPwd('');
    setHistoryPwdErr('');
    setHistoryKeyNeeded(false);
    setHistoryKey('');
  };

  const openHistoryModal = async (entry: ServerProjectEntry) => {
    setHistoryEntry(entry);
    setHistorySlots([]);
    setHistoryError('');
    setHistorySelected(null);
    setHistoryPwd('');
    setHistoryPwdErr('');
    setHistoryEditHash(undefined);
    setHistoryFamilyName('');
    setHistoryKeyNeeded(false);
    setHistoryKey('');
    setHistoryLoading(true);
    try {
      const info = await fetchServerHistoryInfo(entry);
      setHistorySlots(info.slots);
      setHistoryEditHash(info.editPasswordHash);
      setHistoryFamilyName(info.familyName || '');
    } catch (e: any) {
      setHistoryError(e?.message || String(e));
    } finally {
      setHistoryLoading(false);
    }
  };

  // 点击某个历史版本槽位的「预览」：档案有编辑密码时先展开密码输入框
  const handleHistorySlotClick = (slot: ServerHistorySlot) => {
    if (!historyEntry || !slot.version || historyBusy) return;
    if (historyEditHash) {
      setHistorySelected(slot);
      setHistoryPwd('');
      setHistoryPwdErr('');
      setHistoryKeyNeeded(false);
      setHistoryKey('');
      return;
    }
    void enterHistoryPreview(slot);
  };

  // 校验编辑密码后加载历史版本，以只读方式打开家谱树进行预览
  const enterHistoryPreview = async (slot: ServerHistorySlot, pwd?: string, key?: string) => {
    if (!historyEntry || !slot.version || historyBusy) return;
    setHistoryBusy(true);
    setHistoryPwdErr('');
    try {
      if (historyEditHash) {
        const input = (pwd || '').trim();
        if (!input) {
          setHistoryPwdErr('请输入编辑密码');
          return;
        }
        const hash = await sha256(input);
        if (hash !== historyEditHash) {
          setHistoryPwdErr('密码错误，请输入该家谱的编辑密码');
          setHistoryPwd('');
          return;
        }
      }
      const dirName = historyEntry.fileName;
      const project = await loadServerHistoryVersion(dirName, slot.version.url, key);
      // 已通过编辑密码校验：记录解锁状态（与直接打开档案一致）
      if (historyEditHash) {
        grantWebUnlock(webUnlockScope(historyFamilyName || project.meta.familyName, dirName));
      }
      useFamilyStore.getState().startHistoryPreview(project, {
        dirName,
        familyName: project.meta.familyName,
        slotLabel: slot.label,
        ts: slot.version.ts,
        versionUrl: slot.version.url,
        keyPassword: key || undefined,
      });
      const versionTime = new Date(slot.version.ts).toLocaleString();
      resetHistoryModal();
      void recordAuditLog(
        '预览历史版本',
        `只读预览家谱「${project.meta.familyName}」的历史版本「${slot.label}」（${versionTime}）`,
        {
          serverTarget: { kind: 'dir', name: dirName },
          familyName: project.meta.familyName,
          requireEncryption: !!project.meta.viewPasswordHash,
        }
      );
      navigate('/tree');
    } catch (e: any) {
      if (e?.message === 'PASSWORD_REQUIRED_OR_INCORRECT') {
        // 本机保活的口令解不开：这份快照密封在改密码之前的旧口令下，留着不重密封，
        // 所以要请用户输入当时的只读密码（保住历史不被改口令的人清掉）
        setHistorySelected(slot);
        setHistoryKeyNeeded(true);
        setHistoryKey('');
        setHistoryPwdErr('该版本密封在旧的解密口令下，请输入改密码之前的只读密码。');
      } else {
        setHistoryPwdErr(`加载历史版本失败：${e?.message || e}`);
      }
    } finally {
      setHistoryBusy(false);
    }
  };

  // 首页导入 GEDCOM（.ged）：解析为标准家谱工程，在服务器创建文件夹档案并打开
  const handleGedFileSelected = async (file: File | null | undefined) => {
    if (!file || importingGed) return;
    if (!/\.ged$/i.test(file.name)) {
      showCustomAlert('请选择 .ged 后缀的 GEDCOM 标准家谱文件');
      return;
    }
    setImportingGed(true);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const { importGedcomBytes } = await import('../utils/gedcom');
      const baseName = file.name.replace(/\.ged$/i, '').trim();
      const { project } = importGedcomBytes(bytes, baseName ? { familyName: baseName } : {});
      const target = await createServerProjectDir(project);
      await importProjectFromJSON(project);
      setServerTarget(target);
      applyWebReadOnly(project, 'edit');
      void recordAuditLog(
        '导入 GEDCOM',
        `导入 GEDCOM 文件「${file.name}」为新家谱「${project.meta.familyName}」${target ? `，保存至服务器目录 ${target.name}` : ''}`,
        {
          serverTarget: target,
          familyName: project.meta.familyName,
          requireEncryption: !!project.meta.viewPasswordHash,
        }
      );
      navigate('/tree');
    } catch (e: any) {
      showCustomAlert(`导入 GEDCOM 失败：${e?.message || e}`);
    } finally {
      setImportingGed(false);
      if (gedInputRef.current) gedInputRef.current.value = '';
    }
  };

  // 首页导入 YRJ 档案：解包（加密档案需先输入密码），展开为服务器文件夹档案并打开
  const finishYrjImport = async (fileName: string, project: FamilyProject, pwd?: string) => {
    const target = await saveYrjProjectAsServerDir(fileName, project, pwd);
    await importProjectFromJSON(project);
    setServerTarget(target);
    // 1.0.1 起 YRJ 用只读密码加密以通过服务器目录的 viewPasswordHash 校验，
    // 所以导入时的口令不一定是编辑密码。按哈希判定真实权限，与重新打开服务器档案时
    // resolveUnlockMode 的结果保持一致：双密码档案只输只读密码时不能获得编辑权。
    const editHash = project.meta?.hasPassword ? project.meta.passwordHash : undefined;
    const isEditPwd = !!pwd && !!editHash && (await sha256(pwd)) === editHash;
    if (isEditPwd) useFamilyStore.setState({ projectPassword: pwd });
    applyWebReadOnly(project, isEditPwd || !editHash ? 'edit' : 'view');
    setPendingYrjImport(null);
    setYrjUnlockPassword('');
    setYrjUnlockError('');
    void recordAuditLog(
      '导入 YRJ 档案',
      `导入 YRJ 档案「${fileName}」为家谱「${project.meta.familyName}」${target ? `，展开保存至服务器目录 ${target.name}` : ''}${pwd ? '（已输入密码解密）' : ''}`,
      {
        serverTarget: target,
        familyName: project.meta.familyName,
        requireEncryption: !!project.meta.viewPasswordHash,
      }
    );
    navigate('/tree');
  };

  const handleYrjFileSelected = async (file: File | null | undefined) => {
    if (!file || importingYrj) return;
    if (!/\.yrj$/i.test(file.name)) {
      showCustomAlert('请选择 .yrj 后缀的 谱脉 家谱档案文件');
      return;
    }
    setImportingYrj(true);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      try {
        const project = await unpackYrjBytes(bytes);
        await finishYrjImport(file.name, project);
      } catch (e: any) {
        if (e?.message === 'PASSWORD_REQUIRED_OR_INCORRECT') {
          setYrjUnlockPassword('');
          setYrjUnlockError('');
          setPendingYrjImport({ bytes, fileName: file.name });
        } else {
          throw e;
        }
      }
    } catch (e: any) {
      showCustomAlert(`导入 YRJ 档案失败：${e?.message || e}`);
    } finally {
      setImportingYrj(false);
      if (yrjInputRef.current) yrjInputRef.current.value = '';
    }
  };

  const confirmYrjUnlock = async () => {
    if (!pendingYrjImport || importingYrj) return;
    const pwd = yrjUnlockPassword.trim();
    if (!pwd) return;
    setImportingYrj(true);
    setYrjUnlockError('');
    try {
      const project = await unpackYrjBytes(pendingYrjImport.bytes, pwd);
      await finishYrjImport(pendingYrjImport.fileName, project, pwd);
    } catch (e: any) {
      if (e?.message === 'PASSWORD_REQUIRED_OR_INCORRECT') {
        setYrjUnlockError('密码错误，请重新输入');
        setYrjUnlockPassword('');
      } else {
        setPendingYrjImport(null);
        showCustomAlert(`导入 YRJ 档案失败：${e?.message || e}`);
      }
    } finally {
      setImportingYrj(false);
    }
  };

  // 当姓氏变化时，智能自动回填默认的家谱名
  useEffect(() => {
    if (surname.trim()) {
      setFamilyName(`${surname.trim()}氏-谱脉`);
    } else {
      setFamilyName('');
    }
  }, [surname]);

  const handleCreate = async () => {
    if (!surname.trim()) return;
    const finalFamilyName = familyName.trim() || `${surname.trim()}氏-谱脉`;

    // 如果用户设置了密码，先校验格式再弹窗确认
    if (password.trim()) {
      const pwd = password.trim();
      if (pwd.length < 4) {
        showCustomAlert('设置的加密密码不能少于 4 位！');
        return;
      }
      setPendingCreatePwd(pwd);
      setShowPwdConfirmDialog(true);
      return;
    }

    await doCreate(surname.trim(), finalFamilyName);
  };

  const doCreate = async (surnameVal: string, finalFamilyName: string, pwd?: string) => {
    if (pwd && pwd.length < 4) {
      showCustomAlert("设置的加密密码不能少于 4 位！");
      return;
    }

    try {
      const projectId = await createProject(surnameVal, pwd || undefined, finalFamilyName);
      if (projectId) {
        setShowCreateModal(false);
        navigate('/tree');
      }
    } catch (e: any) {
      showCustomAlert(`创建家谱失败：${e?.message || e}`);
    }
  };

  return (
    <div className="welcome-page">
      {/* 装饰文字 */}
      <div className="welcome-decoration">Week</div>

      <div className="welcome-content">
        <div className="welcome-logo">
          <img src="/week-logo.png" alt="谱脉" className="welcome-logo-img" draggable={false} />
          <div className="welcome-app-name">谱脉</div>
          <div className="welcome-tagline">一脉相承，家谱自明</div>
        </div>

        <div className="welcome-actions">
          <button
            className="welcome-btn-create"
            onClick={() => setShowCreateModal(true)}
            style={{ width: '220px', display: 'inline-flex', justifyContent: 'center' }}
          >
            <span>＋</span>
            <span>新建家谱</span>
          </button>

              <button
                className="welcome-btn-open"
                type="button"
                onClick={() => gedInputRef.current?.click()}
                disabled={importingGed}
                style={{ width: '220px', display: 'inline-flex', justifyContent: 'center' }}
                title="导入 GEDCOM 标准家谱文件（.ged），自动在服务器创建家谱"
              >
                <span>📥</span>
                <span>{importingGed ? '正在导入…' : '导入数据 (.ged)'}</span>
              </button>
              <input
                ref={gedInputRef}
                type="file"
                accept=".ged"
                style={{ display: 'none' }}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  handleGedFileSelected(file);
                }}
              />
              <button
                className="welcome-btn-open"
                type="button"
                onClick={() => yrjInputRef.current?.click()}
                disabled={importingYrj}
                style={{ width: '220px', display: 'inline-flex', justifyContent: 'center' }}
                title="导入 谱脉 YRJ 档案文件（.yrj），解包展开为服务器文件夹档案后打开"
              >
                <span>📜</span>
                <span>{importingYrj ? '正在导入…' : '导入 YRJ 档案'}</span>
              </button>
              <input
                ref={yrjInputRef}
                type="file"
                accept=".yrj"
                style={{ display: 'none' }}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  handleYrjFileSelected(file);
                }}
              />

            <>
              <div className="viewer-panel">
                <div className="viewer-panel-header">
                  <span>服务器家谱档案</span>
                  <button
                    type="button"
                    className="viewer-refresh"
                    onClick={refreshServerProjects}
                    disabled={serverLoading}
                    title="刷新列表"
                  >
                    {serverLoading ? '刷新中…' : '⟳ 刷新'}
                  </button>
                </div>
                {serverError ? (
                  <div className="viewer-hint viewer-hint-error">
                    无法获取家谱列表：{serverError}
                    <div style={{ marginTop: '8px', fontSize: '12px' }}>
                      请确认服务器数据目录可访问。
                    </div>
                  </div>
                ) : serverLoading ? (
                  <div className="viewer-hint">正在获取家谱列表…</div>
                ) : serverProjects.length === 0 ? (
                  <div className="viewer-hint">
                    服务器上还没有家谱档案。
                    <div style={{ marginTop: '8px', fontSize: '12px' }}>
                      点击上方「新建家谱」「导入数据 (.ged)」或「导入 YRJ 档案」即可在服务器创建家谱。
                    </div>
                  </div>
                ) : (
                  <div className="viewer-list">
                    {serverProjects.map((entry) => (
                      <div key={entry.fileName} className="viewer-item-row">
                        <button
                          type="button"
                          className="viewer-item"
                          disabled={Boolean(viewerLoadingName)}
                          onClick={() => openServerEntry(entry)}
                        >
                          <span className="viewer-item-icon">📜</span>
                          <span className="viewer-item-info">
                            <span className="viewer-item-name">{entry.title}</span>
                            <span className="viewer-item-meta">
                              {viewerLoadingName === entry.title
                                ? '正在加载…'
                                : entry.mtime
                                  ? new Date(entry.mtime).toLocaleString()
                                  : ''}
                              {entry.size > 0 ? ` · ${(entry.size / 1024 / 1024).toFixed(1)} MB` : ''}
                            </span>
                          </span>
                        </button>
                        {entry.kind === 'dir' && (
                          <button
                            type="button"
                            className="viewer-item-history"
                            disabled={Boolean(viewerLoadingName)}
                            title="查看历史版本（输入编辑密码后只读预览，可恢复到所选版本）"
                            onClick={() => openHistoryModal(entry)}
                          >
                            🕘 历史
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
              <div
                style={{
                  marginTop: '12px',
                  fontSize: '13px',
                  color: 'var(--color-text-tertiary)',
                  textAlign: 'center',
                  lineHeight: '1.5',
                }}
              >
                网页版支持在线编辑，修改会自动保存回服务器，刷新即可看到
              </div>
            </>
        </div>

      </div>


      {/* 新建家谱模态框 */}
      {showCreateModal && (
        <div className="modal-overlay">
          <div className="modal animate-scale-in" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h3>新建家谱</h3>
            </div>
            <div className="modal-body">
              {/* 姓氏与家谱名称并排同行 */}
              <div style={{ display: 'flex', gap: '16px', marginBottom: '16px' }}>
                <div className="form-group" style={{ flex: '0 0 100px', marginBottom: 0 }}>
                  <label className="form-label">姓氏</label>
                  <input
                    type="text"
                    className="form-input"
                    placeholder="如：莫"
                    value={surname}
                    onChange={(e) => setSurname(e.target.value)}
                    autoFocus
                    maxLength={4}
                  />
                </div>

                <div className="form-group" style={{ flex: 1, marginBottom: 0 }}>
                  <label className="form-label">家谱名称</label>
                  <input
                    type="text"
                    className="form-input"
                    placeholder="请输入家谱名称，如：莫氏-谱脉"
                    value={familyName}
                    onChange={(e) => setFamilyName(e.target.value)}
                  />
                </div>
              </div>


              <div className="form-group">
                <label className="form-label">访问密码（可选）</label>
                <input
                  type="text"
                  className="form-input"
                  placeholder="留空则不设密码，输入字符即启用保护"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
              </div>
            </div>
            <div className="modal-footer">
              <button className="btn btn-secondary" onClick={() => setShowCreateModal(false)}>
                取消
              </button>
              <button
                className="btn btn-primary"
                onClick={handleCreate}
                disabled={!surname.trim()}
              >
                创建
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 解锁密码模态框 */}
      {/* 网页查看器：加密档案解锁 */}
      {pendingServerEntry && (
        <div className="modal-overlay">
          <div className="modal animate-scale-in" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h3>密码解锁</h3>
            </div>
            <div className="modal-body">
              <div className="form-group">
                <label className="form-label">
                  {unlockMode === 'recovery'
                    ? `家谱「${pendingServerEntry.title}」：请输入恢复代码`
                    : `家谱「${pendingServerEntry.title}」已设置访问密码，请输入密码：`}
                </label>
                <input
                  type={unlockMode === 'recovery' ? 'text' : 'password'}
                  className="form-input"
                  placeholder={unlockMode === 'recovery' ? 'XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XX' : '访问密码'}
                  value={serverUnlockPassword}
                  onChange={(e) => setServerUnlockPassword(e.target.value)}
                  autoFocus
                  spellCheck={false}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && serverUnlockPassword.trim()) {
                      openServerEntry(pendingServerEntry, serverUnlockPassword.trim(), unlockMode);
                    }
                  }}
                />
                <div className="form-hint" style={{ marginTop: '8px' }}>
                  {unlockMode === 'recovery' ? (
                    <>
                      恢复代码用于重置这个家谱的只读密码和编辑密码。
                      <br />
                      验证通过后会让你设置新密码，并询问保留这把恢复代码继续使用，还是更新为一把新的。
                    </>
                  ) : (
                    <>设置编辑密码后：只读密码仅可浏览家谱，编辑密码可进入编辑模式；未设置编辑密码时，输入只读密码即可编辑。</>
                  )}
                </div>
                <div className="form-hint" style={{ marginTop: '8px' }}>
                  {unlockMode === 'recovery' ? (
                    <button
                      type="button"
                      className="btn btn-sm btn-ghost"
                      onClick={() => {
                        setUnlockMode('password');
                        setServerUnlockPassword('');
                        setServerUnlockError('');
                      }}
                    >
                      改用密码解锁
                    </button>
                  ) : (
                    serverUnlockAttempts >= RECOVERY_UNLOCK_AFTER && (
                      <button
                        type="button"
                        className="btn btn-sm btn-ghost"
                        onClick={() => {
                          setUnlockMode('recovery');
                          setServerUnlockPassword('');
                          setServerUnlockError('');
                        }}
                      >
                        忘记密码？用恢复代码重置
                      </button>
                    )
                  )}
                </div>
                {serverUnlockError && (
                  <div className="form-hint" style={{ color: 'red', marginTop: '8px' }}>
                    {serverUnlockError}
                  </div>
                )}
              </div>
            </div>
            <div className="modal-footer">
              <button
                className="btn btn-secondary"
                onClick={() => {
                  setPendingServerEntry(null);
                  setServerUnlockPassword('');
                  setServerUnlockError('');
                  setServerUnlockAttempts(0);
                  setUnlockMode('password');
                }}
              >
                取消
              </button>
              <button
                className="btn btn-primary"
                disabled={!serverUnlockPassword.trim() || Boolean(viewerLoadingName)}
                onClick={() => openServerEntry(pendingServerEntry, serverUnlockPassword.trim(), unlockMode)}
              >
                {unlockMode === 'recovery' ? '验证恢复代码' : '确定解锁'}
              </button>
            </div>
          </div>
        </div>
      )}
      {/* 恢复代码验证通过：先重置只读密码与编辑密码 */}
      {recoveryReset && (
        <RecoveryResetModal
          code={recoveryReset.code}
          title={recoveryReset.title}
          hasViewPassword={recoveryReset.hasViewPassword}
          hasEditPassword={recoveryReset.hasEditPassword}
          requireNewViewPassword={recoveryReset.hasViewPassword}
          onCancel={() => {
            setRecoveryReset(null);
            useFamilyStore.getState().closeProject();
          }}
          onDone={() => {
            const info = recoveryReset;
            setRecoveryReset(null);
            setRecoveryAfterUse({ code: info.code, title: info.title, name: info.name });
          }}
        />
      )}
      {/* 密码重置完成后：保留这把恢复代码继续使用，还是更新成新的一把 */}
      {recoveryAfterUse && (
        <RecoveryAfterUseModal
          code={recoveryAfterUse.code}
          title={recoveryAfterUse.title}
          dirName={recoveryAfterUse.name}
          onFinished={() => {
            setRecoveryAfterUse(null);
            navigate('/tree');
          }}
        />
      )}
      {/* 首页历史版本：5 个时间槽位 + 编辑密码校验后只读预览 */}
      {historyEntry && (
        <div className="modal-overlay" onClick={() => { if (!historyBusy) resetHistoryModal(); }}>
          <div className="modal animate-scale-in" onClick={(e) => e.stopPropagation()} style={{ maxWidth: '460px' }}>
            <div className="modal-header">
              <h3>历史版本 · {historyEntry.title}</h3>
            </div>
            <div className="modal-body">
              {historyLoading ? (
                <div className="viewer-hint">正在读取历史版本…</div>
              ) : historyError ? (
                <div className="viewer-hint viewer-hint-error">读取历史版本失败：{historyError}</div>
              ) : (
                <>
                  <div style={{ fontSize: 12.5, color: 'var(--color-text-tertiary)', lineHeight: 1.6, marginBottom: 10 }}>
                    每次保存修改前会自动留存历史版本。选择版本并输入编辑密码后，将以只读方式预览，确认后再决定是否恢复。
                  </div>
                  <div className="history-slot-list">
                    {historySlots.map((slot) => (
                      <div key={slot.key} className="history-slot-row">
                        <div className="history-slot-info">
                          <span className="history-slot-label">{slot.label}</span>
                          <span className="history-slot-time">
                            {slot.version ? new Date(slot.version.ts).toLocaleString() : '暂无该时间段的版本'}
                          </span>
                        </div>
                        {slot.version && (
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            disabled={historyBusy}
                            onClick={() => handleHistorySlotClick(slot)}
                          >
                            预览
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                  {historySelected && historySelected.version && (historyEditHash || historyKeyNeeded) && (
                    <div className="history-pwd-box">
                      {historyEditHash && (
                        <>
                          <label className="form-label">
                            预览「{historySelected.label}」（{new Date(historySelected.version.ts).toLocaleString()}）需要输入该家谱的编辑密码：
                          </label>
                          <input
                            type="password"
                            className="form-input"
                            placeholder="编辑密码"
                            autoFocus={!historyKeyNeeded}
                            value={historyPwd}
                            onChange={(e) => {
                              setHistoryPwd(e.target.value);
                              setHistoryPwdErr('');
                            }}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' && historyPwd.trim() && (!historyKeyNeeded || historyKey.trim())) {
                                void enterHistoryPreview(historySelected, historyPwd.trim(), historyKey.trim() || undefined);
                              }
                            }}
                          />
                        </>
                      )}
                      {historyKeyNeeded && (
                        <>
                          <label className="form-label" style={{ marginTop: historyEditHash ? 10 : 0 }}>
                            该版本密封在旧的解密口令下，请输入改密码之前的只读密码：
                          </label>
                          <input
                            type="password"
                            className="form-input"
                            placeholder="解密口令"
                            autoFocus={!historyEditHash}
                            value={historyKey}
                            onChange={(e) => {
                              setHistoryKey(e.target.value);
                              setHistoryPwdErr('');
                            }}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' && historyKey.trim() && (!historyEditHash || historyPwd.trim())) {
                                void enterHistoryPreview(historySelected, historyPwd.trim(), historyKey.trim());
                              }
                            }}
                          />
                        </>
                      )}
                      {historyPwdErr && (
                        <div className="form-hint" style={{ color: 'red', marginTop: '6px' }}>
                          {historyPwdErr}
                        </div>
                      )}
                      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '10px' }}>
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          disabled={historyBusy}
                          onClick={() => {
                            setHistorySelected(null);
                            setHistoryPwd('');
                            setHistoryPwdErr('');
                            setHistoryKeyNeeded(false);
                            setHistoryKey('');
                          }}
                        >
                          取消
                        </button>
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          disabled={
                            historyBusy ||
                            (!!historyEditHash && !historyPwd.trim()) ||
                            (historyKeyNeeded && !historyKey.trim())
                          }
                          onClick={() => void enterHistoryPreview(historySelected, historyPwd.trim(), historyKey.trim() || undefined)}
                        >
                          {historyBusy ? '验证中…' : '确定并只读预览'}
                        </button>
                      </div>
                    </div>
                  )}
                  {!historySelected && historyPwdErr && (
                    <div className="form-hint" style={{ color: 'red', marginTop: '8px' }}>
                      {historyPwdErr}
                    </div>
                  )}
                </>
              )}
            </div>
            <div className="modal-footer">
              <button type="button" className="btn btn-secondary" disabled={historyBusy} onClick={resetHistoryModal}>
                关闭
              </button>
            </div>
          </div>
        </div>
      )}
      {/* 首页导入 YRJ 档案：加密档案解锁 */}
      {pendingYrjImport && (
        <div className="modal-overlay">
          <div className="modal animate-scale-in" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h3>密码解锁</h3>
            </div>
            <div className="modal-body">
              <div className="form-group">
                <label className="form-label">YRJ 档案「{pendingYrjImport.fileName}」已加密，请输入密码：</label>
                <input
                  type="password"
                  className="form-input"
                  placeholder="档案密码"
                  value={yrjUnlockPassword}
                  onChange={(e) => setYrjUnlockPassword(e.target.value)}
                  autoFocus
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && yrjUnlockPassword.trim()) {
                      confirmYrjUnlock();
                    }
                  }}
                />
                {yrjUnlockError && (
                  <div className="form-hint" style={{ color: 'red', marginTop: '8px' }}>
                    {yrjUnlockError}
                  </div>
                )}
              </div>
            </div>
            <div className="modal-footer">
              <button
                className="btn btn-secondary"
                onClick={() => {
                  setPendingYrjImport(null);
                  setYrjUnlockPassword('');
                  setYrjUnlockError('');
                }}
              >
                取消
              </button>
              <button
                className="btn btn-primary"
                disabled={!yrjUnlockPassword.trim() || importingYrj}
                onClick={confirmYrjUnlock}
              >
                {importingYrj ? '正在导入…' : '确定解锁'}
              </button>
            </div>
          </div>
        </div>
      )}
      {/* 密码确认对话框（创建家谱时） */}
      {showPwdConfirmDialog && (
        <div className="modal-overlay" onClick={() => setShowPwdConfirmDialog(false)}>
          <div className="modal animate-scale-in" style={{ maxWidth: '420px' }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h3>密码确认</h3>
            </div>
            <div className="modal-body" style={{ fontSize: '14px', lineHeight: '1.8', color: 'var(--color-text-secondary)' }}>
              <p style={{ marginBottom: '12px' }}>请牢记密码，否则无法恢复！</p>
              <div style={{
                background: 'var(--color-bg-secondary, #f5f5f5)',
                border: '1px solid var(--color-border, #ddd)',
                borderRadius: '6px',
                padding: '10px 14px',
                fontFamily: 'monospace',
                fontSize: '18px',
                fontWeight: 600,
                textAlign: 'center',
                wordBreak: 'break-all',
                color: 'var(--color-text-primary)',
              }}>
                {pendingCreatePwd}
              </div>
            </div>
            <div className="modal-footer" style={{ gap: '12px' }}>
              <button className="btn btn-secondary" onClick={() => setShowPwdConfirmDialog(false)}>
                返回修改
              </button>
              <button className="btn btn-primary" onClick={() => {
                setShowPwdConfirmDialog(false);
                doCreate(surname.trim(), familyName.trim() || `${surname.trim()}氏-谱脉`, pendingCreatePwd);
              }}>
                确认创建
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 自定义对话框 (Alert / Confirm) */}
      {dialog.show && (
        <div className="modal-overlay">
          <div className="modal animate-scale-in" style={{ maxWidth: '400px' }}>
            <div className="modal-header">
              <h3>{dialog.title}</h3>
            </div>
            <div className="modal-body" style={{ fontSize: '14px', lineHeight: '1.6', color: 'var(--color-text-secondary)', wordBreak: 'break-all', whiteSpace: 'pre-wrap' }}>
              {dialog.message}
            </div>
            <div className="modal-footer" style={{ gap: '12px' }}>
              <button className="btn btn-primary" onClick={dialog.onConfirm}>
                确定
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
