# 文档导航

第一次使用请从[项目首页](../README.md)开始；准备参与开发时阅读[贡献指南](../CONTRIBUTING.md)。这里按阅读目的整理专题。

当前版本为 **v4.7.1 / Build 2026.11.07**，扫码导入、读取完整性与发布顺序见 [发布记录](RELEASE_4.7.1.md)。

已发布功能核对至主站提交 `9c8eae94`。[后台文件导入与统计恢复](RECENT_DELIVERY_STATUS.md#后台文件导入与统计恢复)记录 12 月的上线和验收范围。尚未发布的功能见 [12 月开发进展](RECENT_DELIVERY_STATUS.md#12-月开发进展)。

## 使用与项目进展

- [项目进展](RECENT_DELIVERY_STATUS.md)记录可用功能、已知限制与发布验收。[网站周年纪念日](RECENT_DELIVERY_STATUS.md#官方导入与网站周年纪念日)按首次接入官方导入的提交日期计算，为每年 1 月 28 日。
- 小黑盒已有新抽卡，但个人分析仍停在上一池时，先看[新卡池记录排查](OFFICIAL_IMPORT.md#新卡池没有出现在个人分析里)。
- [官方导入与扫码](OFFICIAL_IMPORT.md)：站内登录、扫码／Token、账号区服、任务进度与失败恢复。
- 有小黑盒截图、问卷或 AI 转换结果时，可按同一份指南完成录入、核对、保存和读取失败重试。 [截图导入与手动补录](DATA_WORKBENCH.md)
- 已保存的内容需要撤回时，可在工作台先预览最近修改的影响范围。 [修改记录与撤回](ACCOUNT_DATA_REVISIONS.md)
- 收到 AKEGF 文件或需要把本站记录带到其他工具时，可查阅版本、验签、私人原档和签名导出的使用范围。 [AKEGF 档案](AKEGF.md)
- 第三方历史文件支持 Endfield Gacha 0.8.0 工作簿、endgacha.kwer.top、小助手高星 Excel 和离愁轩 Wiki。 [第三方迁入](RESCUE_FILE_IMPORT.md)
- [文件导入、去重与失败恢复](FILE_IMPORT_RELIABILITY.md)说明何时能关闭页面、怎样续传和核对结果。自建站请先看[后台导入部署与回退](FILE_IMPORT_RELIABILITY.md#部署与回退)。
- [统计指标](STATS_OBSERVATION_CONTRACT.md)：单池／合池、首次样本、账号覆盖与未知数据的解释。
- [个人手气与高光](PERSONAL_LUCK.md)：评价分档、最近三个版本、奖励跳号与后台快照更新。
- [卡池与日历时间](POOL_SCHEDULE_MANAGEMENT.md)：武器池关联、重构期次、官方日期与缓存传播。
- [桌面界面](DESKTOP_HOME_DEMO.md)：新版／经典主页、导航、消息与响应式布局。
- [移动首页](MOBILE_HOME_PLAN.md)：已发布的共享首页入口、验证范围及后续工作。
- [首次指南设计](ONBOARDING_GUIDE_PLAN.md)：尚待连接真实业务的交互方案与验收要求。
- [账号分析范围](ACCOUNT_ALL_CLOSEOUT.md)：同账号总览、跨账号限制与原始记录导出。
- [模拟器使用与存档](SIMULATOR_ENGINE.md#使用与问题恢复)：明确账号后继承、本地保存、页面竞争与故障提示。

## 开发与架构

- [开发与部署指南](PROJECT_GUIDE.md)：环境、命令及部署顺序。
- [独立自托管部署](STANDALONE_DEPLOYMENT.md)、[站点维护模式](SITE_MAINTENANCE.md)：网页／API 入口切换与维护提示。
- [代码地图](CODEMAP.md)、[架构](ARCHITECTURE.md)：定位模块，理解数据流与权限边界。
- [仓库结构](REPOSITORY_LAYOUT.md)、[Git 工作流](GIT_WORKFLOW.md)：文件职责、生成物及贡献流程。
- [认证与会话](AUTH_SECURITY_HARDENING.md)：身份归属、邮箱验证、凭据撤销与 provider 集成。
- [浏览器认证锁](SUPABASE_AUTH_LOCK_FIX.md)：后台刷新与 SDK 升级验证。
- [个人分析 Worker](PERSONAL_ANALYSIS_WORKER.md)、[统计快照调度](STATISTICS_SCHEDULING.md)：异步计算、部署与诊断。
- [全服统计的分批更新与恢复](STATISTICS_RECOVERY.md)说明如何部署统计服务、区分待刷新和逾期、核对单池与合池数量，以及排查导入和统计队列。
- 统计维护入口汇集观测口径、调度和首次指南的设计与实现。 [统计与指南维护索引](STATS_BRANCH_SCOPE.md)
- [个人补录分析](PERSONAL_MANUAL_ANALYSIS.md)、[手动资料与全服隔离](MANUAL_DATA_STATISTICS_EXCLUSION.md)：已知量、垫抽连续性及统计资格。
- [模拟器引擎](SIMULATOR_ENGINE.md)：统一水位、完整继承历史、增量资源、事务存档与版本迁移。
- [卡池阵容读取](POOL_ROSTER_READS.md)：超过 1,000 条关系的完整读取、后台失败反馈与工作台接口合同。
- [卡池保存与统计更新](POOL_CATALOG_STATISTICS_UPDATES.md)：展示字段、ID 归并、定向失效与迁移部署顺序。
- [数据与体验待完善项](CLOSEOUT_LEDGER.md)：可贡献的工作和现行数据审计工具。

## API 与官方数据

- 公开分析 API 提供只读目录和匿名汇总数据。 [API 文档入口](developer-api-v1.md) · [简体中文](developer-api-v1.zh-CN.md) · [English](developer-api-v1.en-US.md)
- [绑定与官方 BOT API](integration-api.md)：私有查询范围及平台身份验证。
- [重构导入](official-rerun-import.md)、[赠送记录处理](OFFICIAL_TRUST_TOKEN_FIX.md)：官方数据规范化与统计约束。

公开开发者 API、BOT API 和官方记录获取后端使用不同凭据与权限。开发者 Key 不赋予官方导入或任意用户历史读取权限；新客户端的受控接入由维护者另行提供私有接口说明。

## 数据库与运营部署

- [数据库指南](../supabase/README.md)：baseline、前向迁移、手动修复与回滚。
- [邮件架构](SELF_HOSTED_MAIL.md)、[Stalwart 部署](STALWART_DEPLOYMENT_GUIDE.md)：发信开关、队列、防刷和邮件服务器配置。
- [本期抽奖](REGULATION_LOTTERY_202611.md)、[抽奖运营](SUMMER_LOTTERY_OPERATIONS.md)：配置、实际开放记录、归档、SSO、人工开奖与联系方式保护。
- [11 月数据库执行记录](PRODUCTION_MIGRATIONS_20261107.md)：概览性能与迁移补漏；[4.7.1 发布记录](RELEASE_4.7.1.md)另记版本和公告发布。
- [发布检查](RELEASE_CHECKLIST.md)：按修改范围选择验证与部署检查。

## 发布记录

- [v4.7.1](RELEASE_4.7.1.md)：国服扫码导入、导入窗口统一、目录与暂存完整读取，以及网络异常处理。
- [v4.7.0](RELEASE_4.7.0.md)：手机新版首页、手气评价与合并 UP 均抽、分享时间线、导入修复及版本缓存。
- [v4.6.4](RELEASE_4.6.4.md)：模拟器完整重写、仓库／文档整理、本地统计与沙盒修复，包含迁移、调度、生产部署及公告验收。
- [v4.6.3](RELEASE_4.6.3.md)：官方版本导览、管理与后续日程维护。
- [v4.6.2](RELEASE_4.6.2.md)：统计快照、五类合池、十图与桌面宽度。
- [v4.6.0](RELEASE_4.6.0.md)：默认新版桌面与经典主页切换。

发布记录保存对应版本的变化与验证；配置与运行要求以现行专题为准。截图位于 `docs/screenshots/`，游戏图片、字体及许可证按各资源目录维护。

工作台早期实施与验收过程存于[本地实施记录](DATA_WORKBENCH_IMPLEMENTATION.md)、[主站整合记录](DATA_WORKBENCH_MAIN_INTEGRATION.md)和[统计与导出消费验证](DATA_WORKBENCH_CONSUMERS_VERIFICATION.md)。11 月 6 日的工单调查及当时的验证范围见[工单处理记录](TICKET_TRIAGE_20261106.md)。
