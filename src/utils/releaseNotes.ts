// Week — 随包内置的版本更新说明类型

export interface ReleaseNoteSection {
  title: string;
  items: string[];
}

export interface ReleaseNotes {
  version: string;
  sections: ReleaseNoteSection[];
}
