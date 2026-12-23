# Endfield Gacha Analyzer

《明日方舟：终末地》抽卡记录分析工具，支持记录导入、个人分析、全服统计、抽卡模拟与备份导出，适配桌面和手机浏览器。

[![Version](https://img.shields.io/github/package-json/v/MoguJunn/endfield-gacha?filename=package.json)](https://github.com/MoguJunn/endfield-gacha/releases)
[![License](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![React](https://img.shields.io/badge/React-19-61DAFB.svg)
![Vite](https://img.shields.io/badge/Vite-7-646CFF.svg)
![Supabase](https://img.shields.io/badge/Supabase-3ECF8E.svg)

**在线使用：[ef-gacha.mogujun.icu](https://ef-gacha.mogujun.icu/)** · [备用网址](https://ef.nepst.cn/) · [问题反馈](https://github.com/MoguJunn/endfield-gacha/issues) · [贡献指南](CONTRIBUTING.md)

![首页预览](docs/screenshots/homepage.png)

截图展示页面布局，游戏版本与活动日期以网站和官方公告为准。

**新卡池的记录还没显示？** 登录后在卡池页点「导入与补录」→「同步官方记录」。本站会在设备间同步已保存的数据，游戏里的新抽卡需要主动导入。 [同步步骤与缺记录排查](docs/OFFICIAL_IMPORT.md#新卡池没有出现在个人分析里)

## 可以做什么

- **同步或迁入记录**。国服支持扫码或 Token，国际服使用 Token。已有文件可从「导入文件」核对并保存，支持 Endfield Gacha 0.8.0 工作簿、小助手高星 Excel、离愁轩 Wiki 和 endgacha.kwer.top 等格式。 [官方导入](docs/OFFICIAL_IMPORT.md) · [第三方迁入](docs/RESCUE_FILE_IMPORT.md)
- **查看文件导入进度**。登录后确认普通文件，等到「文件已接收」再关闭页面。之后用同一网站账号打开数据工作台，可查看进度和结果。看到「将自动重试」时无需再次上传。 [中断后如何继续](docs/FILE_IMPORT_RELIABILITY.md#使用与恢复)
- **截图与手动补录**。桌面和手机卡池页的「导入与补录」都可直接选择「小黑盒截图导入」。原图在浏览器识别，逐条核对后加入草稿。手动补录支持问卷、表单、JSON 和 AI 转换，保存前可按卡池时间线核对。 [工作台使用指南](docs/DATA_WORKBENCH.md)
- **交换 AKEGF 档案**。支持 v1.1 会话预览与导出、v1.2 验签与私人原档保存。桌面端还可将能核对官方来源的站内流水签名导出为 v1.2。 [AKEGF 使用指南](docs/AKEGF.md) · [上游合作项目名录](https://www.akedata.wiki/?plugin=akegf&id=partners)
- **查看个人分析**：了解抽数、出货、保底、资源与时间线，使用图鉴和分享卡回顾结果。
- **查看全服统计**：提供单池和五类合池观测，区分样本数、参与账号数和对象首次获得情况。指标含义见 [统计说明](docs/STATS_OBSERVATION_CONTRACT.md)。
- **继续模拟寻访**：继承所选账号的完整历史和保底进度，查看、统计与导出真实及模拟结果；资源增量计算，本地存档按用户、账号和区服隔离。手机端仍引导使用电脑端模拟器。
- **规划与浏览日程**：使用抽卡模拟器，查看当前寻访、版本倒计时和官方版本导览；[独立日历](https://ef-cal.mogujun.icu/) 展示活动与卡池时间。

网站于 **2026 年 1 月 28 日**首次接入官方抽卡记录导入，取每年的 **1 月 28 日**为[网站周年纪念日](docs/RECENT_DELIVERY_STATUS.md#官方导入与网站周年纪念日)。

当前版本标识为 **v4.7.1**（`Build 2026.11.07`）。[版本记录](docs/RELEASE_4.7.1.md) · [最近更新](docs/RECENT_DELIVERY_STATUS.md#后台文件导入与统计恢复) · [工作台与 AKEGF](docs/RECENT_DELIVERY_STATUS.md#akegf-接入与导入工作台更新) · [11 月活动结果](docs/REGULATION_LOTTERY_202611.md#开奖结果)

## 本地开发

需要 Node.js `>=22.17.0 <27`、npm `>=10`；仓库记录的包管理器版本是 `npm@11.2.0`。

```bash
git clone https://github.com/MoguJunn/endfield-gacha.git
cd endfield-gacha
npm ci
cp .env.contributor.example .env.local
npm run dev
```

默认模板启用本地内容沙盒，无需数据库密钥。卡池和角色目录从公共只读接口读取，离线时使用缓存或内置最小目录。

登录页可填入公开演示身份：`demo-admin@local.invalid` / `frontend-demo`。公告、卡池、角色等修改仅保存到当前浏览器，可以刷新保留或一键重置。真实登录、邮件、官方导入和生产写入在沙盒中关闭；该身份不能访问真实用户数据。

需要调试完整服务端功能时，请使用自己的隔离环境，参考 [开发与部署指南](docs/PROJECT_GUIDE.md)。

## 常用命令

```bash
npm test                 # 公共数据与基础功能验证
npm run test:unit        # 单元测试
npm run lint             # 代码检查
npm run build            # 主站和抽奖子应用构建
npm run perf:report      # 构建资源预算
```

## 进一步阅读

- [文档导航](docs/README.md)：按使用、贡献、架构和部署查找说明。
- [代码地图](docs/CODEMAP.md)与[架构](docs/ARCHITECTURE.md)：定位前端、API、缓存与后台计算入口。
- [仓库结构](docs/REPOSITORY_LAYOUT.md)：了解目录职责、配置和生成文件。
- [数据库指南](supabase/README.md)：新环境基线、前向迁移与手动 SQL 的使用范围。
- [第三方迁入](docs/RESCUE_FILE_IMPORT.md)与[文件导入恢复](docs/FILE_IMPORT_RELIABILITY.md)：格式、账号归属、跨格式去重和保存失败后的处理。
- [模拟器合同](docs/SIMULATOR_ENGINE.md)：保底作用域、完整继承历史、资源和事务存档。
- [安全报告](SECURITY.md)：报告漏洞及保护私有数据。

本仓库包含主站、API、数据库 schema、官方 BOT 与验证脚本。官方记录获取使用独立后端，`backend/` 只保留共享合同与测试所需代码，完整服务配置不在公开仓库中。

## 许可证

[MIT License](LICENSE)。本项目为粉丝自制工具，与游戏官方无关；游戏内容版权归 Gryphline / HyperGryph 所有。
