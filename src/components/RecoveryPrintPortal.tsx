import { createPortal } from 'react-dom';

/**
 * 恢复代码的打印专用区：通过 portal 直接挂到 body 下，屏幕上不显示；
 * 打印时其它内容全部 display:none，整张纸只印这一块（恰好一页）。
 * 用 display:none 而不是 visibility:hidden——后者仍占布局高度，会印出多页空白。
 */
export default function RecoveryPrintPortal({
  code,
  familyName,
  archiveName,
}: {
  code: string;
  familyName?: string;
  archiveName?: string;
}) {
  return createPortal(
    <div className="recovery-print-portal">
      <div className="recovery-code-value">{code}</div>
      <p className="recovery-print-note">
        {familyName ? `家谱：${familyName}` : ''}
        {archiveName ? `${familyName ? '　' : ''}档案目录：${archiveName}` : ''}
        {(familyName || archiveName) && <br />}
        请离线保存，不要与家谱数据放在一起。
      </p>
    </div>,
    document.body
  );
}
