import type { ReleaseNoteSection } from '../utils/releaseNotes';
import './ReleaseNotesView.css';

// Week — 更新内容列表
//
// 「本次更新内容」弹窗使用：按 release-notes.json 的分类渲染标题 + 条目列表，超长时在块内滚动。

interface ReleaseNotesViewProps {
  sections: ReleaseNoteSection[];
}

/** 仅渲染分类标题 + 条目列表，供按版本号分组的弹窗复用 */
export function ReleaseNotesSections({ sections }: ReleaseNotesViewProps) {
  return (
    <>
      {sections.map((section) => (
        <div className="release-notes-section" key={section.title}>
          <div className="release-notes-title">{section.title}</div>
          <ul className="release-notes-list">
            {section.items.map((item, index) => (
              <li key={index}>{item.replace(/`/g, '')}</li>
            ))}
          </ul>
        </div>
      ))}
    </>
  );
}

export default function ReleaseNotesView({ sections }: ReleaseNotesViewProps) {
  return (
    <div className="release-notes">
      <ReleaseNotesSections sections={sections} />
    </div>
  );
}
