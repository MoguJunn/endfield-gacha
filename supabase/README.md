# 数据库 Schema 与迁移指南

新环境入口是 `baseline/000_complete_schema.sql`。当前完整基线包含 **255 项迁移**，覆盖 `archive/001_init_tables.sql` 至 `active/2026122012_statistics_pending_since.sql`，包括锁文件固定的 `open-lottery` 建表迁移。`scripts/supabase-baseline-sources.mjs` 定义顺序，并从公开基线排除 `2026101404` 至 `2026101407` 四份本地私有迁移。可运行 `npm run test:supabase-baseline` 核对实际来源和内容。

## 目录职责

- `baseline/`：由标准迁移源生成的完整 schema。
- `archive/migrations/`：已归档的标准迁移来源，参与基线重建。
- `migrations/`：活跃迁移来源与后续前向变更；其中部分已包含在基线中。
- `manual/data-backfill/`：针对具体数据的修复、回填和脱敏示例。
- `manual/rollbacks/`、`destructive/`、`high-risk/`：回滚或高风险操作，需明确目标和影响。
- `manual/legacy/`、`docs/`：旧数据对照和历史设计索引，不作为常规初始化步骤。
- `tests/`：数据库合同验证。

数据库报告、导出和生成执行 SQL 留在本地，当前数据变化后重新生成；手写修复与回滚来源保留在 Git 中。

## 新环境与升级

1. 确认目标 Supabase/PostgreSQL、所需扩展和角色。
2. 新环境执行完整 baseline，不重复叠加其已包含的历史迁移。
3. 升级已有环境时，依据实际 schema 与执行记录选择尚未应用的前向变更；不要仅看编号或 Git 文件是否存在。
4. 数据库新字段／RPC 先于依赖代码。统计及个人分析按各自 Worker 指南配置、预热，再启用读端。
5. `manual/` 只用于明确的修复场景，先备份和验证范围，不进入默认部署链。

仓库内的历史迁移描述结构演变，不意味着每个文件都应在现有数据库重跑。初始目录种子 `manual/legacy/20260117_initial_catalog_seed.sql` 只用于旧 ID 对照。

**Android 登录升级**所需的 `2026121101_android_oauth.sql` 已包含在 255 项基线中。已发布提交 `9c8eae94` 的 254 项基线缺少这份迁移，但两份基线末项相同。从该版本升级时，单独核对这份迁移的执行记录和实际表结构，确认缺失后再补齐。新建库使用 255 项基线后无需重复执行。两条路径均可用 `tests/android-oauth.sql` 在隔离库验证登录与会话行为。

### 12 月导入和统计升级

已有库先备份并验证归档可读，再按缺少的编号顺序升级。下面按用途列出变更，安装新库时直接使用完整基线。

- `2026122001` 至 `2026122004` 批量匹配明细并保存回执，增加私有文件分片和任务队列。`PT409` 表示确定性业务冲突，对应 HTTP 409。区服来源失效或上传内容改变时应重新核对。官方导入跳过内容相同的更新，保留已确认数量和官方证据。[文件服务部署](../docs/FILE_IMPORT_RELIABILITY.md#部署与回退)
- `2026122005` 至 `2026122007` 新增私有 `statistics_internal` 模式，按账号准备可重建的数据块与汇总，单独调度公共趋势。`2026122008` 提供[个人手气专用读取](../docs/PERSONAL_LUCK.md#概览与完整图鉴)。
- `2026122009` 按缓存主键更新卡池和趋势，仅删除失效键。`2026122010`、`2026122011` 依次调整角色任务租约，最终为 15 分钟。`2026122012` 用 `statistics_jobs.pending_since` 记录首次未发布变更时间。已有未发布项以迁移时刻初始化，时间型总览仍以上次计算时间判断逾期。[统计服务与检查](../docs/STATISTICS_RECOVERY.md)

## 生成与验证

```bash
npm run generate:supabase-baseline
npm run test:supabase-baseline
npm run test:supabase-baseline:smoke
node scripts/verify-supabase-baseline-smoke.mjs --audit-repair
node scripts/verify-supabase-baseline-smoke.mjs --audit-repair --upgrade
npm run test:simulator-v2:sql
```

前两条从归档与活跃迁移生成并核对覆盖内容，第三条在临时 PostgreSQL 中真实执行，需要可用的 Docker 环境。路径统一为 POSIX 格式，以兼容 Windows 和 Linux CI。

`--audit-repair` 在隔离库执行修复、文件任务和统计恢复测试，包含 `tests/file-import-jobs.sql` 与 `tests/statistics-recovery.sql`。加上 `--upgrade` 验证带旧数据的升级路径。不要在生产库中执行测试夹具。

模拟器专项 SQL 使用全新一次性 PostgreSQL 实例验证迁移、ACL/RLS、租约、版本和目录失效，默认 Docker；也可显式设置 `SIMULATOR_PG_BIN` 为本机 PostgreSQL 的绝对 bin 路径，创建独立集群后验证并停止。该脚本不会连接已有数据库，CI 已登记此项检查。

迁移保持唯一编号，整合多个分支前检查冲突、更新引用并重生成基线。不要用旧分支的完整 baseline 覆盖现行来源，也不要把回滚 SQL 放进标准链。

## 主要数据合同

### 官方导入与历史

迁移 152／153 提供 `history_anomalies`、`history_change_log`、导入任务／暂存与 `commit_official_import_records()`。服务端过滤非寻访事件后原子提交，浏览器轮询任务状态；可定位的未知对象写入异常提醒，缺少安全归属字段的记录跳过。

历史修改核对用户、游戏账号、区服、卡池、序号与编辑版本，并重算受影响保底。迁移 155 对仅 ID 的旧批量删除做跨作用域重复拒绝；迁移 157 的服务端修复 RPC 只处理与官方非寻访证据精确吻合的旧占位，不主动扫描或批量删除历史。

`2026112903_atomic_file_history_save.sql` 增加来源明确标记、`save_file_history_rows`、上传匹配表及批次回执。`2026112911_match_staged_official_file_history.sql` 在官方提交事务中为符合条件的既有文件记录补齐真实序号。 [普通文件去重与恢复](../docs/FILE_IMPORT_RELIABILITY.md)

后台按用户历史查卡池使用 `2026112901`。`2026112902` 将历史区服标签更正与显式合并放入单一事务，相同卡池和流水号指向不同内容时会拒绝合并。`2026112906` 的后台用户目录按认证用户分页，并能找到尚缺站内资料行的账号。

### AKEGF 私人档案和站内签名导出

- `2026112912_private_akegf_archives.sql` 建立 `akegf_archives` 与 `save_akegf_archive`。签名原文按网站用户隔离，每人最多 20 份、每份最多 2 MiB。相同用户再次保存同一签名可取回已有结果。服务端先验签再写入，私人档案与 `history` 独立。
- `2026112913_akegf_official_history_evidence.sql` 为 `selected_action='keep'` 的暂存行建立部分索引，提供 `get_akegf_official_history_evidence(uuid,bigint[])`。仅 `service_role` 可执行。RPC 在同一条查询中验证已提交任务、所有者、账号、区服和明细字段，返回已核对的行供签名。该迁移已在主站生产库应用。 [导出范围](../docs/AKEGF.md#导出站内流水) · [发布验收](../docs/RECENT_DELIVERY_STATUS.md#akegf-接入与导入工作台更新)

### 认证与邮件

迁移 166–168 提供管理员 RPC、OAuth transaction、Session 撤销、邮箱唯一归属、一次性能力、临时凭据到期、identity keyring 与 restrictive RLS。169／171／172 处理有完整证据和用户显式确认的旧邮箱空壳，170 保持官方导入原子提交；具体不变量见 [认证专题](../docs/AUTH_SECURITY_HARDENING.md)。

`auth_security_events`、邮箱挑战与会话管理数据属于私有层。邮件通过 `enqueue_mail_outbox_event()` 入队，预算、幂等与 suppression 在事务中核对；`mail_runtime_config` 只收紧发信范围，不能保存 SMTP 秘密或绕过环境开关，见 [邮件说明](../docs/SELF_HOSTED_MAIL.md)。

### 分析、卡池与缓存

173–180 提供个人分析 revision、快照队列、租约、活跃优先与 `pg_cron + pg_net` 派发。181–183 定义 `reconstruction / reconstruction_claim / special`，沿用粗粒度 `type=extra` 兼容。

统计迁移 `2026092201`／`2026092401` 提供任务、快照、活动与五类合池。公开 GET 只读结果，不扫描历史；`refresh_public_analytics_cache()` 排队计算，旧缓存与新版快照同事务发布。调度与预热见 [统计说明](../docs/STATISTICS_SCHEDULING.md)，个人投影见 [Worker 指南](../docs/PERSONAL_ANALYSIS_WORKER.md)。

`2026100601` 复用单池计数处理目录保存，保留原权限与超时；`2026100701` 提供 `pools.character_pool_id`，持久保存限定武器的同期角色关联。两份 `manual/data-backfill/20261007_*.sql` 是特定日期修正，不能作为新环境通用种子重复执行，操作合同见 [卡池时间管理](../docs/POOL_SCHEDULE_MANAGEMENT.md)。

`2026100901_simulator_inheritance_v2.sql` 将个人 owner/scope 状态升为 schema 3，使存量快照排队重建，并让完整卡池目录变化失效个人结果，覆盖零抽池的情报书相邻目标。旧快照、来源身份、ACL 与活动租约保留，旧 schema 作业不能发布。既有自托管环境已于 v4.6.4 发布前应用并完成重建；重复执行会再次递增 revision，不能把它作为每次发布的常规步骤。

升级已有环境时，先备份并核对默认值、具名触发器和执行记录，再应用尚缺迁移。当前个人分析目标为 **schema 7**。`2026112904_personal_six_star_classification.sql` 只为低于 7 的 owner／scope 状态增加修订并安排重建，同时更新默认值及触发器函数。账号继承合同为 2，历史编码为 1。现有生产使用服务器定时器，使用 HTTP 调度的环境需核对 Vault 中的不可变 Worker URL。 [模拟器合同](../docs/SIMULATOR_ENGINE.md#验证与部署) · [Worker 指南](../docs/PERSONAL_ANALYSIS_WORKER.md)

`site_config.public_cache_epoch` 是公共缓存版本源。用户历史、个人分析、恢复和后台数据不得进入公共缓存。管理员写入通过同源 API，不需旧管理 Edge Functions。

`2026101101_complete_pool_roster_reads.sql` 提供仅服务端可调用的单值 JSON 阵容读取，避免超过 1,000 条关系后被 REST 截断；不改变全库 API 上限或已有配置。现有环境已应用，API 升级与客户端失败合同见 [阵容完整读取](../docs/POOL_ROSTER_READS.md)，隔离 SQL 验证为 `npm run test:pool-rosters:sql`。

2026-10-14 现有环境已应用 `2026100911`／`0912`／`0913` 工作台原子保存、`2026101400` 统计整池排除、`1401` 增量版本及 `1402`／`1403` 删除恢复与保底汇总性能修复。版本仅从启用后记录，旧手动池回填持久排除；原始历史记录保留。不要重跑这些创建迁移。统计计算及个人 schema 5 Worker 已衔接，网站版本切换与全量快照进度见 [生产迁移记录](../docs/PRODUCTION_WORKBENCH_MIGRATIONS_20261014.md)。

后续 `2026103100_personal_win_rate_guarantee.sql` 将个人分析升级到 schema 6，手气补算与修订约束见 [v4.7.0](../docs/RELEASE_4.7.0.md)。`2026110700`／`0701`／`0704` 修复综合概览查询成本，`0702`／`0703` 补齐既有小游戏结构与触发器；生产应用范围及未重放项见 [11 月执行记录](../docs/PRODUCTION_MIGRATIONS_20261107.md)。`2026110705_release_471.sql` 仅同步 v4.7.1、构建信息、双语公告和公共缓存，不改用户历史。

11 月底的 `2026112905` 和 `2026112910` 分别更新共享卡池的写入与公开读取。`2026112907` 在事务内发布完整趋势缓存，`2026112908` 将定时维护与领取统计任务分开。运营排期通过 `2026112909` 按任务合并设置，保留未涉及的任务。 [卡池目录保存](../docs/POOL_CATALOG_STATISTICS_UPDATES.md) · [统计调度](../docs/STATISTICS_SCHEDULING.md)

抽奖的活动、报名、开奖和联系方式权限由迁移 160–165 提供。新活动使用独立 campaign 行与种子承诺，不能通过覆盖旧活动行切换；本期配置与人工开奖约束见 [本期活动](../docs/REGULATION_LOTTERY_202611.md)和[运营说明](../docs/SUMMER_LOTTERY_OPERATIONS.md)。

## 数据审计与修复

ID 审计和演练计划见 [数据待完善项](../docs/CLOSEOUT_LEDGER.md)。字段退役使用 `npm run audit:canonical-retirement-readiness` 核对真实 schema、运行时和工具引用，历史说明变短不代表可以删列。

`scripts/backfill-history-anomalies.mjs` 默认只读；写入需 `--apply` 和 `CONFIRM_HISTORY_ANOMALY_BACKFILL=<记录数>:<用户数>` 精确校验。目标数量变化时重新审阅，不跳过检查。实际修复保留备份、执行记录与回退措施，公开材料使用脱敏示例。
