#!/usr/bin/env node
/**
 * 补全并校验随项目分发的字体许可证文件（零第三方依赖，仅用 Node 内置模块）。
 *
 * 用法：
 *   node scripts/add-font-licenses.mjs              # 补全/更新许可证文件（幂等）
 *   node scripts/add-font-licenses.mjs --check      # 只校验，不写文件；不一致时退出码 1
 *   node scripts/add-font-licenses.mjs --force      # 覆盖已存在但非本脚本生成的文件
 *   node scripts/add-font-licenses.mjs --root <dir> # 指定项目根目录（默认自动定位）
 *
 * 它会读取 public/fonts 下各 WOFF2 字体真实的 name 表（版权、版本、许可证声明），
 * 生成：
 *   - public/fonts/OFL.txt          霞鹜文楷的 SIL OFL 1.1 全文与版权声明
 *   - public/fonts/FONT-LICENSES.md 两款字体的授权清单与合规说明
 *   - README.md                     致谢段的字体许可链接 + 开源许可段的字体许可小节
 *
 * 这些文件位于 public/ 下，构建时会原样进入 dist/fonts/，由 nginx 静态托管，
 * 因此浏览器也可直接访问 /fonts/OFL.txt 与 /fonts/FONT-LICENSES.md。
 */

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { brotliDecompressSync, inflateSync } from 'node:zlib';

const GENERATED_MARKER = '<!-- 由 scripts/add-font-licenses.mjs 自动生成，请勿手工修改 -->';
const README_FONT_THANKS_OLD = '- **字体** — [霞鹜文楷](https://github.com/lxgw/LxgwWenKai) · [阿里巴巴普惠体](https://fonts.alibabagroup.com/)';
const README_FONT_THANKS_NEW = '- **字体** — [霞鹜文楷](https://github.com/lxgw/LxgwWenKai) · [阿里巴巴普惠体](https://fonts.alibabagroup.com/)（详见 [字体许可说明](./public/fonts/FONT-LICENSES.md)）';
const README_FONT_SECTION = `### 字体许可

随项目分发的字体遵循各自许可，详见 [public/fonts/FONT-LICENSES.md](./public/fonts/FONT-LICENSES.md)：

- **霞鹜文楷（LXGW WenKai）** — [SIL OFL 1.1](./public/fonts/OFL.txt)
- **阿里巴巴普惠体 3.0** — 阿里巴巴（中国）有限公司《阿里巴巴普惠体3.0版法律声明》免费普通许可（[声明原文](https://www.yuque.com/yiguang-wkqc2/puhuiti/nus9wiinq4aeiegy)），禁止未经书面许可的转换、拆分与转授权

`;

// WOFF2 已知标签索引（https://www.w3.org/TR/WOFF2/#table_dir_format）
const WOFF2_KNOWN_TAGS = [
  'cmap', 'head', 'hhea', 'hmtx', 'maxp', 'name', 'OS/2', 'post', 'cvt ', 'fpgm',
  'glyf', 'loca', 'prep', 'CFF ', 'VORG', 'EBDT', 'EBLC', 'gasp', 'hdmx', 'kern',
  'LTSH', 'PCLT', 'VDMX', 'vhea', 'vmtx', 'BASE', 'GDEF', 'GPOS', 'GSUB', 'EBSC',
  'JSTF', 'MATH', 'CBDT', 'CBLC', 'COLR', 'CPAL', 'SVG ', 'sbix', 'acnt', 'avar',
  'bdat', 'bloc', 'bsln', 'cvar', 'fdsc', 'feat', 'fmtx', 'fvar', 'gvar', 'hsty',
  'just', 'lcar', 'mort', 'morx', 'opbd', 'prop', 'trak', 'Zapf', 'Silf', 'Glat',
  'Gloc', 'Feat', 'Sill',
];

// SIL OFL 1.1 官方英文原文（https://openfontlicense.org/documents/OFL.txt）
const OFL_TEXT = `This Font Software is licensed under the SIL Open Font License, Version 1.1.
This license is copied below, and is also available with a FAQ at:
https://openfontlicense.org


-----------------------------------------------------------
SIL OPEN FONT LICENSE Version 1.1 - 26 February 2007
-----------------------------------------------------------

PREAMBLE
The goals of the Open Font License (OFL) are to stimulate worldwide
development of collaborative font projects, to support the font creation
efforts of academic and linguistic communities, and to provide a free and
open framework in which fonts may be shared and improved in partnership
with others.

The OFL allows the licensed fonts to be used, studied, modified and
redistributed freely as long as they are not sold by themselves. The
fonts, including any derivative works, can be bundled, embedded,
redistributed and/or sold with any software provided that any reserved
names are not used by derivative works. The fonts and derivatives,
however, cannot be released under any other type of license. The
requirement for fonts to remain under this license does not apply
to any document created using the fonts or their derivatives.

DEFINITIONS
"Font Software" refers to the set of files released by the Copyright
Holder(s) under this license and clearly marked as such. This may
include source files, build scripts and documentation.

"Reserved Font Name" refers to any names specified as such after the
copyright statement(s).

"Original Version" refers to the collection of Font Software components as
distributed by the Copyright Holder(s).

"Modified Version" refers to any derivative made by adding to, deleting,
or substituting -- in part or in whole -- any of the components of the
Original Version, by changing formats or by porting the Font Software to a
new environment.

"Author" refers to any designer, engineer, programmer, technical
writer or other person who contributed to the Font Software.

PERMISSION & CONDITIONS
Permission is hereby granted, free of charge, to any person obtaining
a copy of the Font Software, to use, study, copy, merge, embed, modify,
redistribute, and sell modified and unmodified copies of the Font
Software, subject to the following conditions:

1) Neither the Font Software nor any of its individual components,
in Original or Modified Versions, may be sold by itself.

2) Original or Modified Versions of the Font Software may be bundled,
redistributed and/or sold with any software, provided that each copy
contains the above copyright notice and this license. These can be
included either as stand-alone text files, human-readable headers or
in the appropriate machine-readable metadata fields within text or
binary files as long as those fields can be easily viewed by the user.

3) No Modified Version of the Font Software may use the Reserved Font
Name(s) unless explicit written permission is granted by the corresponding
Copyright Holder. This restriction only applies to the primary font name as
presented to the users.

4) The name(s) of the Copyright Holder(s) or the Author(s) of the Font
Software shall not be used to promote, endorse or advertise any
Modified Version, except to acknowledge the contribution(s) of the
Copyright Holder(s) and the Author(s) or with their explicit written
permission.

5) The Font Software, modified or unmodified, in part or in whole,
must be distributed entirely under this license, and must not be
distributed under any other license. The requirement for fonts to
remain under this license does not apply to any document created
using the Font Software.

TERMINATION
This license becomes null and void if any of the above conditions are
not met.

DISCLAIMER
THE FONT SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO ANY WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT
OF COPYRIGHT, PATENT, TRADEMARK, OR OTHER RIGHT. IN NO EVENT SHALL THE
COPYRIGHT HOLDER BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY,
INCLUDING ANY GENERAL, SPECIAL, INDIRECT, INCIDENTAL, OR CONSEQUENTIAL
DAMAGES, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING
FROM, OUT OF THE USE OR INABILITY TO USE THE FONT SOFTWARE OR FROM
OTHER DEALINGS IN THE FONT SOFTWARE.
`;

const FONT_RULES = [
  {
    file: 'LXGWWenKai-Regular.woff2',
    licenseName: 'SIL Open Font License 1.1 (OFL-1.1)',
    licenseUrl: 'https://openfontlicense.org',
    homepage: 'https://github.com/lxgw/LxgwWenKai',
    expect: { id13: /SIL Open Font License/i, id0: /LXGW/i },
    usage: '本项目将官方 TTF 转换为 WOFF2 以减小体积；格式转换属于 OFL 允许的 Modified Version，已随字体保留原版权声明与 OFL 全文，未做子集化。',
    permissions: '可自由使用、研究、修改、再分发，可随软件打包/嵌入；不得单独出售字体本身。',
    conditions: '每一份分发都需附带版权声明与本许可证（本目录 OFL.txt）；衍生版本不得使用保留字体名（若有）；字体及衍生版必须以 OFL 分发；不得用版权方名义为衍生版背书。',
  },
  {
    file: 'PuHuiTi-Regular.woff2',
    licenseName: '《阿里巴巴普惠体3.0版法律声明》免费普通许可',
    licenseUrl: 'https://www.yuque.com/yiguang-wkqc2/puhuiti/nus9wiinq4aeiegy',
    homepage: 'https://alibabafonts.com/#/font',
    expect: { id0: /Alibaba|阿里巴巴/i, id1: /PuHuiTi|普惠体/i },
    usage: '本项目直接使用官方 WOFF2 原件，未做格式转换、子集化或任何修改，随软件提供在线浏览使用。',
    permissions: '个人与企业可免费下载、安装和使用，可用于商业或非商业目的（普通许可，非开源许可证）。',
    conditions: '未经阿里巴巴书面许可，不得仿制、转换、翻译、反编译、反向工程、拆分、破解；不得删除、覆盖或修改法律声明；不得单独出售、出租、出借、转让、转授权；不得宣称与阿里巴巴存在合作或背书关系。随软件分发不等于获得再授权，商用合规请以官方声明为准。',
  },
];

function readUIntBase128(buf, offset) {
  let value = 0;
  for (let i = 0; i < 5; i++) {
    if (offset >= buf.length) throw new Error('UIntBase128 数据不足');
    const code = buf[offset++];
    value = (value << 7) | (code & 0x7f);
    if ((code & 0x80) === 0) return [value, offset];
  }
  throw new Error('UIntBase128 超过 5 字节');
}

function decodeUtf16Be(buf) {
  const copy = Buffer.from(buf);
  copy.swap16();
  return copy.toString('utf16le');
}

function parseNameTable(nameBuf) {
  if (nameBuf.length < 6) throw new Error('name 表过短');
  const count = nameBuf.readUInt16BE(2);
  const stringOffset = nameBuf.readUInt16BE(4);
  const best = new Map();
  const score = (pid, eid, lid) => {
    if (pid === 3 && lid === 2052) return 100; // Windows 简体中文
    if (pid === 3 && eid === 1 && lid === 1033) return 90; // Windows Unicode BMP 英文
    if (pid === 0) return 60;
    if (pid === 1 && lid === 0) return 40; // Mac Roman
    return 10;
  };
  for (let i = 0; i < count; i++) {
    const o = 6 + 12 * i;
    if (o + 12 > nameBuf.length) break;
    const pid = nameBuf.readUInt16BE(o);
    const eid = nameBuf.readUInt16BE(o + 2);
    const lid = nameBuf.readUInt16BE(o + 4);
    const nameId = nameBuf.readUInt16BE(o + 6);
    const length = nameBuf.readUInt16BE(o + 8);
    const relOffset = nameBuf.readUInt16BE(o + 10);
    const start = stringOffset + relOffset;
    if (start + length > nameBuf.length) continue;
    const raw = nameBuf.subarray(start, start + length);
    const unicode = pid === 3 || (pid === 0 && [3, 4, 6].includes(eid));
    const text = (unicode && length % 2 === 0 ? decodeUtf16Be(raw) : raw.toString('latin1'))
      .replaceAll(String.fromCharCode(0), '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!text) continue;
    const s = score(pid, eid, lid);
    if (!best.has(nameId) || s > best.get(nameId).score) best.set(nameId, { text, score: s });
  }
  return Object.fromEntries([...best].map(([id, v]) => [id, v.text]));
}

/** 读取 WOFF2 / WOFF1 / TTF / OTF 的 name 表，返回 { id: 文本 } */
export function readFontNames(filePath) {
  const buf = readFileSync(filePath);
  const sig = buf.toString('ascii', 0, 4);
  const tables = new Map();

  if (sig === 'wOF2') {
    if (buf.length < 48) throw new Error('WOFF2 头部不完整');
    const numTables = buf.readUInt16BE(12);
    const totalCompressed = buf.readUInt32BE(20);
    let o = 48;
    let dataOffset = 0;
    for (let i = 0; i < numTables; i++) {
      const flags = buf[o++];
      let tag;
      if ((flags & 0x3f) === 0x3f) {
        tag = buf.toString('ascii', o, o + 4);
        o += 4;
      } else {
        tag = WOFF2_KNOWN_TAGS[flags & 0x3f];
      }
      let storedLength;
      [storedLength, o] = readUIntBase128(buf, o);
      const transformVersion = flags >> 6;
      const transformed = (tag === 'glyf' || tag === 'loca')
        ? transformVersion !== 3
        : transformVersion !== 0;
      if (transformed) [storedLength, o] = readUIntBase128(buf, o);
      tables.set(tag, { offset: dataOffset, length: storedLength });
      dataOffset += storedLength;
    }
    const decompressed = brotliDecompressSync(buf.subarray(o, o + totalCompressed));
    const name = tables.get('name');
    if (!name) throw new Error('字体缺少 name 表');
    return parseNameTable(decompressed.subarray(name.offset, name.offset + name.length));
  }

  if (sig === 'wOFF') {
    if (buf.length < 44) throw new Error('WOFF1 头部不完整');
    const numTables = buf.readUInt16BE(12);
    for (let i = 0; i < numTables; i++) {
      const o = 44 + 20 * i;
      const tag = buf.toString('ascii', o, o + 4);
      const offset = buf.readUInt32BE(o + 4);
      const compLength = buf.readUInt32BE(o + 8);
      const origLength = buf.readUInt32BE(o + 12);
      tables.set(tag, { offset, length: origLength, compLength });
    }
    const t = tables.get('name');
    if (!t) throw new Error('字体缺少 name 表');
    const raw = buf.subarray(t.offset, t.offset + t.compLength);
    return parseNameTable(t.compLength < t.length ? inflateSync(raw) : raw);
  }

  if (buf[0] === 0 && buf[1] === 1 && buf[2] === 0 && buf[3] === 0 || sig === 'OTTO' || sig === 'true') {
    const numTables = buf.readUInt16BE(4);
    for (let i = 0; i < numTables; i++) {
      const o = 12 + 16 * i;
      tables.set(buf.toString('ascii', o, o + 4), {
        offset: buf.readUInt32BE(o + 8),
        length: buf.readUInt32BE(o + 12),
      });
    }
    const t = tables.get('name');
    if (!t) throw new Error('字体缺少 name 表');
    return parseNameTable(buf.subarray(t.offset, t.offset + t.length));
  }

  throw new Error(`不支持的字体格式：${JSON.stringify(sig)}`);
}

function checkFonts(fontsDir) {
  return FONT_RULES.map((rule) => {
    const file = path.join(fontsDir, rule.file);
    if (!existsSync(file)) throw new Error(`缺少字体文件：${relPath(process.cwd(), file)}`);
    const names = readFontNames(file);
    for (const [key, pattern] of Object.entries(rule.expect)) {
      const nameId = key.replace('id', '');
      if (!pattern.test(names[nameId] || '')) {
        throw new Error(`${rule.file} 的 nameID ${nameId} 与预期不符：${names[nameId] || '(空)'}`);
      }
    }
    return { ...rule, names, size: readFileSync(file).length };
  });
}

function buildOflTxt(lxgw) {
  const copyright = lxgw.names[0] || 'Copyright (c) LXGW';
  return `${copyright}\n\n${OFL_TEXT}`;
}

function buildFontLicensesMd(fonts) {
  const rows = fonts.map((f) => `| ${[
    `\`${f.file}\``,
    f.names[1] || '-',
    f.names[5] || f.names[3] || '-',
    (f.names[0] || '-').replace(/\|/g, '\\|'),
    `[${f.licenseName}](${f.licenseUrl})`,
  ].join(' | ')} |`);

  const details = fonts.map((f) => `### ${f.names[1] || f.file}（\`${f.file}\`）

- **版本**：${f.names[5] || f.names[3] || '见字体元数据'}
- **版权**：${f.names[0] || '见字体元数据'}
- **授权**：[${f.licenseName}](${f.licenseUrl})${f.file.endsWith('LXGWWenKai-Regular.woff2') ? '（全文见同目录 [OFL.txt](./OFL.txt)）' : ''}
- **官方来源**：[${f.homepage}](${f.homepage})
- **允许范围**：${f.permissions}
- **条件与限制**：${f.conditions}
- **本项目使用方式**：${f.usage}
`).join('\n');

  return `${GENERATED_MARKER}

# 字体许可说明

本目录的字体文件随 Week 一起分发（前端构建后由 nginx 静态托管于 \`/fonts/\`），
各自遵循下方的授权条款。以下版权、版本与许可证信息由 \`scripts/add-font-licenses.mjs\`
从字体文件内置 name 表自动读取生成，如需更新请修改脚本后重新运行。

| 文件 | 字体族 | 版本 | 版权 | 授权 |
| --- | --- | --- | --- | --- |
${rows.join('\n')}

## 逐项说明

${details}
## 维护方式

\`\`\`sh
node scripts/add-font-licenses.mjs        # 补全或更新上述文件
node scripts/add-font-licenses.mjs --check # 仅校验，接入 CI 可用
\`\`\`

浏览器访问：\`/fonts/OFL.txt\`、\`/fonts/FONT-LICENSES.md\`。
`;
}

function buildReadme(original) {
  let out = original.replaceAll('\r\n', '\n');
  if (!out.includes(README_FONT_THANKS_NEW)) {
    if (!out.includes(README_FONT_THANKS_OLD)) {
      throw new Error('README.md 致谢段的字体条目未找到，已中止以免误改');
    }
    out = out.replace(README_FONT_THANKS_OLD, README_FONT_THANKS_NEW);
  }
  if (!out.includes('### 字体许可')) {
    if (!out.includes('## 开源许可')) throw new Error('README.md 未找到「## 开源许可」段落');
    out = out.replace('## 开源许可', `${README_FONT_SECTION}## 开源许可`);
  }
  return out;
}

function parseArgs(argv) {
  const opts = { check: false, force: false, root: fileURLToPath(new URL('..', import.meta.url)) };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--check') opts.check = true;
    else if (argv[i] === '--force') opts.force = true;
    else if (argv[i] === '--root' && argv[i + 1]) opts.root = path.resolve(argv[++i]);
    else throw new Error(`未知参数：${argv[i]}`);
  }
  return opts;
}

function relPath(root, file) {
  return path.relative(root, file).split(path.sep).join('/');
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const fontsDir = path.join(opts.root, 'public', 'fonts');
  const readmePath = path.join(opts.root, 'README.md');
  const fonts = checkFonts(fontsDir);

  const oflPath = path.join(fontsDir, 'OFL.txt');
  const licensesMdPath = path.join(fontsDir, 'FONT-LICENSES.md');
  const expected = new Map([
    [oflPath, buildOflTxt(fonts[0])],
    [licensesMdPath, buildFontLicensesMd(fonts)],
  ]);
  const readme = readFileSync(readmePath, 'utf8');
  expected.set(readmePath, buildReadme(readme));

  let failed = false;
  for (const [file, want] of expected) {
    const rel = relPath(opts.root, file);
    if (!existsSync(file)) {
      if (opts.check) {
        console.error(`[缺失] ${rel}`);
        failed = true;
      } else {
        writeFileSync(file, want, 'utf8');
        console.log(`[已补全] ${rel}`);
      }
      continue;
    }
    const current = readFileSync(file, 'utf8');
    if (current === want) {
      console.log(`[已一致] ${rel}`);
      continue;
    }
    const isOfl = file === oflPath;
    const recognized = isOfl
      ? current.includes('SIL OPEN FONT LICENSE Version 1.1 - 26 February 2007')
      : file === readmePath
        ? current.includes(README_FONT_THANKS_NEW) || current.includes(README_FONT_THANKS_OLD)
        : current.includes(GENERATED_MARKER);
    if (opts.check) {
      console.error(`[不一致] ${rel}${recognized ? '' : '（非本脚本生成的文件）'}`);
      failed = true;
    } else if (!recognized && !opts.force) {
      console.warn(`[已跳过] ${rel}：文件已存在且不是本脚本生成的，如需覆盖请加 --force`);
      failed = true;
    } else {
      writeFileSync(file, want, 'utf8');
      console.log(`[已更新] ${rel}`);
    }
  }

  if (opts.check && failed) {
    console.error('校验未通过：请运行 node scripts/add-font-licenses.mjs 补全。');
    process.exitCode = 1;
  } else if (failed) {
    process.exitCode = 1;
  } else {
    console.log(`字体元数据核对通过（${fonts.map((f) => `${f.names[1] || f.file} ${f.names[5] || ''}`).join('；')}）`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (err) {
    console.error(`[错误] ${err?.message || err}`);
    process.exitCode = 1;
  }
}
