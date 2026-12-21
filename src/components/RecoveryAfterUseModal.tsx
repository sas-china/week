import { useState } from 'react';
import { useFamilyStore } from '../store/familyStore';
import RecoveryPrintPortal from './RecoveryPrintPortal';

interface RecoveryAfterUseModalProps {
  /** 刚用过（已验证通过）的恢复代码，本机不保存 */
  code: string;
  /** 家谱显示名 */
  title: string;
  /** 档案目录名 */
  dirName: string;
  /** 保留原代码或保存新代码之后调用 */
  onFinished: () => void;
}

/**
 * 恢复代码用完后：问用户保留这把继续使用，还是换发一把新的。
 * 换发的新代码只显示这一次（抄写/打印），不保存到本机。
 */
export default function RecoveryAfterUseModal({
  code,
  title,
  dirName,
  onFinished,
}: RecoveryAfterUseModalProps) {
  const [freshCode, setFreshCode] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);

  const handleRotate = async () => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const next = await useFamilyStore.getState().rotateRecoveryCode(code);
      if (next) {
        setCopied(false);
        setFreshCode(next);
      } else {
        onFinished();
      }
    } catch (e: any) {
      setError(`更新恢复代码失败：${e?.message || e}`);
    } finally {
      setBusy(false);
    }
  };

  if (!freshCode) {
    return (
      <div className="modal-overlay">
        <div className="modal animate-scale-in" onClick={(e) => e.stopPropagation()}>
          <div className="modal-header">
            <h3>密码已重置</h3>
          </div>
          <div className="modal-body">
            <div className="form-hint" style={{ lineHeight: 1.8 }}>
              家谱「{title}」的密码已用恢复代码重新设置。这把恢复代码接下来怎么处理？
            </div>
            <ul style={{ margin: '10px 0 0', paddingLeft: '20px', fontSize: '13px', lineHeight: 1.8, color: 'var(--color-text-secondary)' }}>
              <li><strong>保留继续使用</strong>：恢复代码保持有效，以后忘记密码还能用它重置。</li>
              <li><strong>更新恢复代码</strong>：换发一把新的，旧的立刻失效；新代码只显示这一次，请当场抄写或打印。</li>
            </ul>
            {error && (
              <div className="form-hint" style={{ color: 'red', marginTop: '8px' }}>
                {error}
              </div>
            )}
          </div>
          <div className="modal-footer">
            <button className="btn btn-secondary" disabled={busy} onClick={onFinished}>
              保留，继续使用
            </button>
            <button className="btn btn-primary" disabled={busy} onClick={() => void handleRotate()}>
              {busy ? '正在更新…' : '更新恢复代码'}
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <>
      <div className="modal-overlay">
        <div className="modal animate-scale-in" onClick={(e) => e.stopPropagation()}>
          <div className="modal-header">
            <h3>请保存新的恢复代码</h3>
          </div>
          <div className="modal-body">
            <div className="form-hint" style={{ marginBottom: '4px' }}>
              恢复代码已经更新，旧的恢复代码立刻失效。新代码只在这一次显示，不会保存在本机，
              请立即抄写或打印一份离线保存，不要和家谱数据放在一起。
            </div>
            <div className="recovery-code-value">{freshCode}</div>
            <p className="recovery-print-note">
              家谱：{title}
              <br />
              档案目录：{dirName}
              <br />
              请离线保存，不要与家谱数据放在一起。
            </p>
            {copied && (
              <div className="form-hint" style={{ color: 'var(--color-success, #16a34a)' }}>
                已复制到剪贴板
              </div>
            )}
          </div>
          <div className="modal-footer">
            <button
              className="btn btn-bordered"
              onClick={() => {
                navigator.clipboard
                  ?.writeText(freshCode)
                  .then(() => setCopied(true))
                  .catch(() => setCopied(false));
              }}
            >
              复制
            </button>
            <button className="btn btn-secondary" onClick={() => window.print()}>
              打印
            </button>
            <button className="btn btn-primary" onClick={onFinished}>
              我已保存，进入家谱
            </button>
          </div>
        </div>
      </div>
      <RecoveryPrintPortal code={freshCode} familyName={title} archiveName={dirName} />
    </>
  );
}
