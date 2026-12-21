import { useState } from 'react';
import { useFamilyStore } from '../store/familyStore';

interface RecoveryResetModalProps {
  /** 已验证通过的恢复代码（只用于解开旧密文、重密封，不保存到本机） */
  code: string;
  /** 家谱显示名 */
  title: string;
  hasViewPassword: boolean;
  hasEditPassword: boolean;
  /** 本机没有可用的只读口令（忘记只读密码后进来的）：必须设置新的只读密码才能继续加密保存 */
  requireNewViewPassword?: boolean;
  onCancel: () => void;
  onDone: () => void;
}

/**
 * 恢复代码验证通过后：一次性重置只读密码与编辑密码。
 * 只读密码 = 服务器密文的解密口令（改了会同步换钥）；编辑密码用于解锁编辑。
 */
export default function RecoveryResetModal({
  code,
  title,
  hasViewPassword,
  hasEditPassword,
  requireNewViewPassword = false,
  onCancel,
  onDone,
}: RecoveryResetModalProps) {
  const [newViewPassword, setNewViewPassword] = useState('');
  const [confirmViewPassword, setConfirmViewPassword] = useState('');
  const [newEditPassword, setNewEditPassword] = useState('');
  const [confirmEditPassword, setConfirmEditPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const handleSubmit = async () => {
    if (busy) return;
    setError('');
    const view = newViewPassword;
    const edit = newEditPassword;
    if (requireNewViewPassword && !view) {
      setError('请输入新的只读密码');
      return;
    }
    if (!view && !edit) {
      setError('请填写要重置的密码（至少填写一项）');
      return;
    }
    if (view) {
      if (view.length < 4) {
        setError('只读密码长度不能少于 4 位');
        return;
      }
      if (view !== confirmViewPassword) {
        setError('两次输入的只读密码不一致');
        return;
      }
    }
    if (edit) {
      if (edit.length < 4) {
        setError('编辑密码长度不能少于 4 位');
        return;
      }
      if (edit !== confirmEditPassword) {
        setError('两次输入的编辑密码不一致');
        return;
      }
    }
    setBusy(true);
    try {
      await useFamilyStore.getState().resetPasswordsByRecovery({
        recoveryCode: code,
        newViewPassword: view || null,
        newEditPassword: edit || null,
      });
      onDone();
    } catch (e: any) {
      setError(e?.message || '重置密码失败，请重试');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-overlay">
      <div className="modal animate-scale-in" onClick={(e) => e.stopPropagation()} style={{ maxWidth: '480px' }}>
        <div className="modal-header">
          <h3>重置家谱密码</h3>
        </div>
        <div className="modal-body">
          <div className="form-hint" style={{ marginBottom: '12px', lineHeight: 1.7 }}>
            恢复代码验证通过：家谱「{title}」的只读密码和编辑密码可以在这里重新设置。
          </div>
          <div className="form-group">
            <label className="form-label">
              新只读密码{requireNewViewPassword ? '' : '（留空表示不修改）'}
            </label>
            <input
              type="password"
              className="form-input"
              autoFocus
              autoComplete="new-password"
              spellCheck={false}
              placeholder="请输入新的只读密码（至少 4 位）"
              value={newViewPassword}
              onChange={(e) => setNewViewPassword(e.target.value)}
            />
            <input
              type="password"
              className="form-input"
              style={{ marginTop: '8px' }}
              autoComplete="new-password"
              spellCheck={false}
              placeholder="请再次输入新只读密码"
              value={confirmViewPassword}
              onChange={(e) => setConfirmViewPassword(e.target.value)}
            />
            <div className="form-hint" style={{ marginTop: '6px' }}>
              {requireNewViewPassword
                ? '只读密码同时是服务器上文字数据的解密口令，忘记原密码时必须设置新密码才能继续加密保存。'
                : hasViewPassword
                  ? '只读密码同时是服务器上文字数据的解密口令；留空表示保持原只读密码不变。'
                  : '只读密码用于加密服务器上的文字数据；留空表示不设置只读密码。'}
            </div>
          </div>
          <div className="form-group" style={{ marginTop: '14px' }}>
            <label className="form-label">新编辑密码（留空表示不修改）</label>
            <input
              type="password"
              className="form-input"
              autoComplete="new-password"
              spellCheck={false}
              placeholder="请输入新的编辑密码（至少 4 位）"
              value={newEditPassword}
              onChange={(e) => setNewEditPassword(e.target.value)}
            />
            <input
              type="password"
              className="form-input"
              style={{ marginTop: '8px' }}
              autoComplete="new-password"
              spellCheck={false}
              placeholder="请再次输入新编辑密码"
              value={confirmEditPassword}
              onChange={(e) => setConfirmEditPassword(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void handleSubmit();
              }}
            />
            <div className="form-hint" style={{ marginTop: '6px' }}>
              {hasEditPassword
                ? '编辑密码用于解锁编辑；留空表示保持原编辑密码不变。'
                : '设置编辑密码后，网页端打开家谱为只读浏览，输入编辑密码才能编辑与保存。'}
            </div>
          </div>
          {error && (
            <div className="form-hint" style={{ color: 'red', marginTop: '8px' }}>
              {error}
            </div>
          )}
        </div>
        <div className="modal-footer">
          <button className="btn btn-secondary" disabled={busy} onClick={onCancel}>
            取消
          </button>
          <button className="btn btn-primary" disabled={busy} onClick={() => void handleSubmit()}>
            {busy ? '正在重置…' : '重置并进入家谱'}
          </button>
        </div>
      </div>
    </div>
  );
}
