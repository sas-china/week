<!-- 由 scripts/add-font-licenses.mjs 自动生成，请勿手工修改 -->

# 字体许可说明

本目录的字体文件随 Week 一起分发（前端构建后由 nginx 静态托管于 `/fonts/`），
各自遵循下方的授权条款。以下版权、版本与许可证信息由 `scripts/add-font-licenses.mjs`
从字体文件内置 name 表自动读取生成，如需更新请修改脚本后重新运行。

| 文件 | 字体族 | 版本 | 版权 | 授权 |
| --- | --- | --- | --- | --- |
| `LXGWWenKai-Regular.woff2` | 霞鹜文楷 | Version 1.522; March 17, 2026 | Copyright 2021-2026 LXGW (https://github.com/lxgw/LxgwWenKai) Copyright 2020 The Klee Project Authors (https://github.com/fontworks-fonts/Klee) | [SIL Open Font License 1.1 (OFL-1.1)](https://openfontlicense.org) |
| `PuHuiTi-Regular.woff2` | 阿里巴巴普惠体 3.0 55 Regular | Version 3.01 | © 2020-2023 阿里巴巴（中国）有限公司，版权所有 | [《阿里巴巴普惠体3.0版法律声明》免费普通许可](https://www.yuque.com/yiguang-wkqc2/puhuiti/nus9wiinq4aeiegy) |

## 逐项说明

### 霞鹜文楷（`LXGWWenKai-Regular.woff2`）

- **版本**：Version 1.522; March 17, 2026
- **版权**：Copyright 2021-2026 LXGW (https://github.com/lxgw/LxgwWenKai) Copyright 2020 The Klee Project Authors (https://github.com/fontworks-fonts/Klee)
- **授权**：[SIL Open Font License 1.1 (OFL-1.1)](https://openfontlicense.org)（全文见同目录 [OFL.txt](./OFL.txt)）
- **官方来源**：[https://github.com/lxgw/LxgwWenKai](https://github.com/lxgw/LxgwWenKai)
- **允许范围**：可自由使用、研究、修改、再分发，可随软件打包/嵌入；不得单独出售字体本身。
- **条件与限制**：每一份分发都需附带版权声明与本许可证（本目录 OFL.txt）；衍生版本不得使用保留字体名（若有）；字体及衍生版必须以 OFL 分发；不得用版权方名义为衍生版背书。
- **本项目使用方式**：本项目将官方 TTF 转换为 WOFF2 以减小体积；格式转换属于 OFL 允许的 Modified Version，已随字体保留原版权声明与 OFL 全文，未做子集化。

### 阿里巴巴普惠体 3.0 55 Regular（`PuHuiTi-Regular.woff2`）

- **版本**：Version 3.01
- **版权**：© 2020-2023 阿里巴巴（中国）有限公司，版权所有
- **授权**：[《阿里巴巴普惠体3.0版法律声明》免费普通许可](https://www.yuque.com/yiguang-wkqc2/puhuiti/nus9wiinq4aeiegy)
- **官方来源**：[https://alibabafonts.com/#/font](https://alibabafonts.com/#/font)
- **允许范围**：个人与企业可免费下载、安装和使用，可用于商业或非商业目的（普通许可，非开源许可证）。
- **条件与限制**：未经阿里巴巴书面许可，不得仿制、转换、翻译、反编译、反向工程、拆分、破解；不得删除、覆盖或修改法律声明；不得单独出售、出租、出借、转让、转授权；不得宣称与阿里巴巴存在合作或背书关系。随软件分发不等于获得再授权，商用合规请以官方声明为准。
- **本项目使用方式**：本项目直接使用官方 WOFF2 原件，未做格式转换、子集化或任何修改，随软件提供在线浏览使用。

## 维护方式

```sh
node scripts/add-font-licenses.mjs        # 补全或更新上述文件
node scripts/add-font-licenses.mjs --check # 仅校验，接入 CI 可用
```

浏览器访问：`/fonts/OFL.txt`、`/fonts/FONT-LICENSES.md`。
