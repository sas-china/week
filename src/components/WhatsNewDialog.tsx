import { useEffect, useRef } from 'react';
import { useUpdateStore } from '../store/updateStore';
import { ReleaseNotesSections } from './ReleaseNotesView';
import './UpdateDialog.css';

// Week — 本次更新内容弹窗
//
// 升级后首次启动按版本号分组展示更新说明，内容随镜像内置，离线可用。
// 弹窗出现后 3 秒内若没有聚焦或交互操作（点击 / 按键 / 滚动 / 触摸），自动关闭，
// 避免用户只是切到别的窗口时被打断；一旦用户操作过就不再自动关闭。

const AUTO_CLOSE_MS = 3000;
const ENGAGE_EVENTS = ['focusin', 'pointerdown', 'keydown', 'wheel', 'touchstart'] as const;

export default function WhatsNewDialog() {
  const { whatsNewNotes, closeWhatsNew } = useUpdateStore();
  const dialogRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!whatsNewNotes) return;
    let engaged = false;
    const el = dialogRef.current;
    const engage = () => {
      if (engaged) return;
      engaged = true;
      window.clearTimeout(timer);
    };
    const timer = window.setTimeout(() => {
      if (!engaged) closeWhatsNew();
    }, AUTO_CLOSE_MS);
    for (const evt of ENGAGE_EVENTS) el?.addEventListener(evt, engage, { passive: true });
    return () => {
      window.clearTimeout(timer);
      for (const evt of ENGAGE_EVENTS) el?.removeEventListener(evt, engage);
    };
  }, [whatsNewNotes, closeWhatsNew]);

  if (!whatsNewNotes) return null;

  const { versions } = whatsNewNotes;
  const versionRange =
    versions.length > 1 ? `v${versions[versions.length - 1].version} → v${whatsNewNotes.version}` : `v${whatsNewNotes.version}`;

  return (
    <div className="update-overlay" onClick={closeWhatsNew}>
      <div className="update-dialog whats-new-dialog" ref={dialogRef} tabIndex={-1} onClick={(e) => e.stopPropagation()}>
        <div className="update-title">本次更新内容</div>
        <div className="update-version-row">
          <span className="update-version-new">{versionRange}</span>
        </div>
        <div className="release-notes">
          {versions.map((v) => (
            <div className="whats-new-version" key={v.version}>
              <div className="whats-new-version-title">v{v.version}</div>
              <ReleaseNotesSections sections={v.sections} />
            </div>
          ))}
        </div>
        <div className="update-buttons">
          <button type="button" className="btn btn-primary btn-sm" onClick={closeWhatsNew}>
            知道了
          </button>
        </div>
      </div>
    </div>
  );
}
