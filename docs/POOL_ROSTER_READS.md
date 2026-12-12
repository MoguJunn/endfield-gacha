# 卡池阵容完整读取

卡池配置由 `pools`、`characters` 和 `pool_characters` 提供，与账号有没有抽卡记录无关。2026-10-11 核对时，40 个卡池共有 1,227 条关系；旧整批 REST 查询只返回前 1,000 条，使部分卡池显示为空或缺少成员，数据库内配置仍完整。

## 数据库与服务端

`2026101101_complete_pool_roster_reads.sql` 新增 `read_pool_roster_catalog(p_pool_ids text[])`。返回单个 JSON 对象 `{ rowCount, rows }`，所有关系和实体字段在同一语句快照中聚合，按 `pool_id, character_id` 排序。单个 JSON 值不受 PostgREST 对结果行数的 1,000 行限制。

- `NULL` 读取全部关系，仅供超级管理员 API 已鉴权后的调用。
- ID 数组限定读取范围，重复 ID 不复制行，空数组返回 `{ rowCount: 0, rows: [] }`。
- 使用调用者原有表权限，`anon`／`authenticated` 无执行权限，只有 `service_role` 可调用；浏览器继续通过同源 API 获取数据。
- 不修改卡池内容、阵容关系、历史、API 全局行数上限、统计 revision 或个人分析队列。

`api/_lib/poolRosterRead.js` 检查返回条数、重复键和请求范围。后台全池列表与单池编辑均使用该完整读取；公开 `/api/pool-rosters?poolIds=…` 保持 `data.poolRosters` 及既有实体字段不变。零记录池仍返回已配置名单，真正无配置的池才返回空数组。

公开读取失败且没有已验证完整缓存时返回 HTTP 503、`success=false`、`code=pool_rosters_unavailable` 和 `Cache-Control: no-store`，不返回伪造空名单。已有完整缓存时沿用旧快照并标记 `partial / stale`。客户端应检查 HTTP 状态和这两个标记，不能将不可用数据作为最新目录。

## 后台表现与升级

后台区分名单加载、读取失败及真正空配置。失败时显示“重新读取名单”；列表名单不可用时禁用编辑／推送预览，单池读取失败也不会打开空草稿，避免覆盖已有阵容。

2026-10-11 部署时的完整基线包含 195 项。现有自托管环境当时已备份并应用该迁移，数据库、PostgREST 与本地新 API 均核验 1,227 条，冬猎 22 条、点绘申领 38 条。`f8fef959` 部署并刷新公共缓存后，两个正式域名均核验 40 个卡池、1,227 条关系、`partial=false`。新环境使用当前仓库的完整基线。 [数据库指南](../supabase/README.md)

## 数据工作台的目录与名单

工作台先通过 `loadAllPoolsForCatalog` 读取完整可见的公共目录，再合并账号独有的卡池。公共目录提供同 ID 卡池的元数据，因此旧池即使没有出现在当前账号的卡池列表中，仍可进入补录模板。工作台过滤虚拟合池及保留类型 ID，未开放卡池可显示，但转换模板仅列出已开放的卡池。

`workbenchCatalog.js` 调用 `shared/fetchCompletePoolRosters.js`，每批最多 30 个卡池，最多同时读取 4 批。批量请求只传一个逗号分隔的参数，例如 `GET /api/pool-rosters?poolIds=beginner,standard`。单池调用仍支持 `?poolId=beginner`。生产路由对同名参数只保留一个值，重复传 `poolId` 会漏掉前面的卡池，即使响应是 HTTP 200 且 `partial=false`。

客户端逐池核对 `poolRosters`、`rosterCounts`、所属池 ID 和实体 ID，缺池、数量不符、重复实体以及 `partial` 或 `stale` 都会使该次读取失败。成功结果按目录版本、卡池集合和更新时间复用。点击「重新读取卡池名单」会重新请求。编辑器等到名单完整、账号上下文就绪再打开原先选中的截图或手动入口。 [工作台使用指南](DATA_WORKBENCH.md)

`af69a0bc` 上线验收时，两批共返回 46 个池、1,311 条名单关系，其中新手池 19 条。`7db33656` 的生产验收还覆盖了先点击导入、后读到已有游戏账号的顺序。上述数量是该次目录快照，以后应使用当时返回的逐池计数验收。 [入口修复 CI](https://github.com/MoguJunn/endfield-gacha/actions/runs/46577008104)

2026-11-28 随 `a6e0a2ca` 发布。两处正式域名均核对到 46 个卡池和当时符合模板条件的 44 个已开放池。「临渊望北」`special_1_4_1` 有 22 条名单关系，使用真实目录和名单构造的六星补录通过转换校验。回归位于 `src/features/data-workbench/__tests__/workbenchRosterRead.test.js`。

## 公开卡池目录的六星名单（2026-10-17）

`GET /api/stats?type=pool_catalog` 另外装配六星名单，不能从上述完整阵容接口已修复推定所有查询都完整。原目录查询仍会被 REST 的 1000 行上限截断，表现为数据库保存正确、公开目录缺少六星或 UP。

`c50885a3` 已将 `fetchPoolSixStarRosterMap` 改用 `api/_lib/readPoolRosterRows.js`：每页 500 条，按 `pool_id, character_id` 稳定排序，核对 exact count、每页长度、重复键与请求范围，最多 50000 条。数量变化或截断不能被标成完整名单。该修复不新增数据库迁移，部署后已确认生产目录返回完整六星和正确 UP；回归位于 `api/__tests__/rootStatsPoolCatalog.test.js`。

同日按官方公告修正三池六星配置，每池七种且仅一个 UP：

- 篆玉申领：**玉中身（UP）**、昔日精品、楔子、J.E.T.、骑士精神、破碎君王、显赫声名。
- 细枝申领（前瞻）：**落草（UP）**、同类相食、楔子、骑士精神、热熔切割器、破碎君王、J.E.T.。
- 月映申领（前瞻）：**唤月（UP）**、热熔切割器、白夜新星、骁勇、遗忘、同类相食、典范。

此次目录修正保留原有低星名单、卡池日期与 ID，没有修改抽卡历史；名单是本次已核对配置，之后调整应以当期官方公告为准。发布记录见 [项目进展](RECENT_DELIVERY_STATUS.md)。

## VERSION 8 武器名单

本期公告发布后，恣游申领、飘行申领和赤獠申领的六星占位已换成确认名单，篆玉申领与月映申领的六星部分也同步修正。2026-11-28 从公开名单与实体目录交叉核对，五池各有 7 件六星武器，UP 依次为甜美交易、使命必达、狼之绯、玉中身和唤月。篆玉申领与月映申领各保留原有 31 条低星关系。 [本期日程与期次](POOL_SCHEDULE_MANAGEMENT.md#version-8-日程与开池归并)

## 验证

`npm run test:pool-rosters:sql` 默认创建全新本地 PostgreSQL 容器，检查 1,227 条完整返回、源数据相等、范围／空集、实体字段、权限与重复应用。也可显式设置 `POOL_ROSTER_PG_BIN` 为本机 PostgreSQL 的绝对 bin 路径，创建并停止独立集群；不读取应用凭据，不连接已有数据库。

API 回归位于 `api/__tests__/poolRosterRead.test.js`、`poolRosters.test.js` 与 `adminPools.test.js`，UI／控制器回归覆盖失败提示、重试和空编辑保护。迁移来源及生成验证见 [数据库指南](../supabase/README.md)。
