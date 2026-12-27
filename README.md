# 谱脉

## 界面预览

![首页](./docs/readme-home.png)

![家谱树](./docs/readme-family-tree.png)

谱脉（Week）网页版是一款家谱管理应用，基于 React 构建、通过 Docker 部署。支持人员档案管理、家族树可视化、农历转换、历史版本与附件备份等功能。家谱数据集中保存在服务器的数据目录中，可配置密码保护与访问控制。

## 关于本项目

本项目（谱脉）基于开源项目 [Yiranji（以苒纪）](https://github.com/hcllmsx/yiranji) 二次开发，感谢原作者的无私奉献与开源精神。

在原作者工作的基础上，本项目主要做了以下修改：

- 适配网页版 Docker 部署（数据目录挂载、服务器端读写与历史附件备份）
- 增加多架构（amd64 / arm64）镜像构建，发布至 GHCR

本项目与原项目同样遵循 [GPL-3.0](./LICENSE) 协议开源。如果这个项目对您有帮助，也欢迎给[原项目](https://github.com/hcllmsx/yiranji)点一个 Star。

## 下载与安装

- 网页版（Docker 构建与安装）：见 [docs/docker-deploy.md](./docs/docker-deploy.md)

## 使用方法

- **新建或导入家谱**：在首页新建家谱，或导入 `.yrj` 档案、GEDCOM（`.ged`）数据，也可以直接打开服务器数据目录中已有的档案。
- **录入与查看**：在人员页录入家族成员档案（头像、生卒日期、出生地、农历等），在家族树页查看并调整世系与亲属关系；编辑内容会自动保存回服务器数据目录。
- **密码与权限**：可设置只读密码与编辑密码；设置只读密码后，档案文字数据会以该密码加密存储，并生成一次性恢复代码用于忘记密码时重置。
- **历史版本**：每次保存前会自动留存历史版本，并备份被引用的照片、视频、音频与头像；可在历史版本中预览、只读导出 `.yrj` 或恢复。

## 功能特性

- **人员档案** — 支持头像、生卒日期、出生地、生肖、农历等信息管理
- **家族树** — 可视化展示家族关系，支持经典树状与同辈齐平双布局、缩放、拖拽与节点交互
- **农历支持** — 自动计算农历日期与生肖
- **行政区划联动** — 内置全国省/市/县/乡镇四级数据
- **历史版本与附件备份** — 保存前自动留存历史版本并以硬链接备份引用附件，支持预览、只读导出与恢复
- **密码保护** — 支持只读密码、编辑密码与一次性恢复代码，开启只读密码后文字数据加密存储
- **Docker 网页部署** — 数据目录挂载持久化，提供 amd64 / arm64 多架构镜像
- **YRJ 导入导出** — 导出时只打包实际引用的附件，支持口令加密

## 致谢

- **行政区划数据** — 来自 [xiangyuecn/AreaCity-JsSpider-StatsGov](https://github.com/xiangyuecn/AreaCity-JsSpider-StatsGov)，包含省/市/县/乡镇四级数据
- **农历转换** — [lunar-javascript](https://github.com/6tail/lunar-javascript)
- **字体** — [霞鹜文楷](https://github.com/lxgw/LxgwWenKai) · [阿里巴巴普惠体](https://fonts.alibabagroup.com/)（详见 [字体许可说明](./public/fonts/FONT-LICENSES.md)）
- **图片压缩** — 导出图片（JPG/PNG）的编解码基于 Google [Squoosh](https://github.com/GoogleChromeLabs/squoosh) 项目的 WASM 编解码器（经 [jSquash](https://github.com/jamsinclair/jSquash) 封装），底层使用 [MozJPEG](https://github.com/mozilla/mozjpeg) 与 [Oxipng](https://github.com/oxipng/oxipng)

### 字体许可

随项目分发的字体遵循各自许可，详见 [public/fonts/FONT-LICENSES.md](./public/fonts/FONT-LICENSES.md)：

- **霞鹜文楷（LXGW WenKai）** — [SIL OFL 1.1](./public/fonts/OFL.txt)
- **阿里巴巴普惠体 3.0** — 阿里巴巴（中国）有限公司《阿里巴巴普惠体3.0版法律声明》免费普通许可（[声明原文](https://www.yuque.com/yiguang-wkqc2/puhuiti/nus9wiinq4aeiegy)），禁止未经书面许可的转换、拆分与转授权

## 开源许可

本项目基于 [GPL-3.0](./LICENSE) 协议开源
