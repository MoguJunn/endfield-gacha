# Code Map

这份文件只保留“从哪里开始读代码”的索引。系统边界、数据流、缓存和数据库分层详见 [ARCHITECTURE.md](ARCHITECTURE.md)；部署、环境变量和维护命令详见 [PROJECT_GUIDE.md](PROJECT_GUIDE.md)。

当前索引包含 `v4.7.1` 及截至 `9c8eae94` 的发布后修复。 [版本记录](RELEASE_4.7.1.md) · [项目进展](RECENT_DELIVERY_STATUS.md)

武器池时间管理入口：`shared/weaponPoolSchedule.js`（自动识别／三期截止预览）、`src/components/admin/pools/PoolEditDialog.jsx`（关联选择及一键填入）、`src/hooks/admin/usePools.js`（草稿和保存）、`supabase/migrations/2026100701_weapon_character_pool_schedule.sql`（持久关联与 RPC）。独立日历数据库时间优先规则位于 `endfield-version-calendar/lib/calendar-core.js`；说明见 [卡池时间管理](POOL_SCHEDULE_MANAGEMENT.md)。

## 前端入口

| 范围 | 文件 |
|------|------|
| React 挂载、Provider、观测 | `src/main.jsx` |
| 桌面 / 移动 / 法律页路由 | `src/AppRouter.jsx` |
| 桌面壳层 | `src/App.jsx`、`src/GachaAnalyzer.jsx` |
| 桌面页面映射 | `src/components/app/DesktopAppRoutes.jsx` |
| 移动壳层 | `src/mobile/MobileApp.jsx`、`src/mobile/layouts/MobileLayout.jsx` |
| 路由常量 | `src/constants/appRoutes.js` |

## 页面主入口

| 页面 | 桌面端 | 移动端 |
|------|--------|--------|
| 首页 | `src/components/home/DesktopHomeDemo.jsx`（默认） / `HomePage.jsx`（经典） | `src/mobile/views/MobileHomeView.jsx`（复用 `DesktopHomeDemo mobile`） |
| 全服统计 | `src/components/SummaryView.jsx` | `src/mobile/views/MobileStatsView.jsx` |
| 卡池详情 | `src/components/app/DesktopDashboardWorkspace.jsx` | `src/mobile/views/MobileDashboardView.jsx` |
| 导入与补录工作台 | `/data-workbench` | `/m/data-workbench`，共用 `src/features/data-workbench/DataWorkbenchPage.jsx` |
| 模拟器 | `src/features/simulator/GachaSimulator.jsx` | `src/mobile/views/MobileSimulatorView.jsx` |
| 设置 | `src/components/SettingsPanel.jsx` | `src/mobile/views/MobileSettingsView.jsx` |
| 工单 | `src/components/TicketPanel.jsx` | `src/mobile/views/MobileTicketView.jsx` |
| 后台 | `src/components/AdminPanel.jsx` | `src/mobile/views/MobileAdminView.jsx` |

### 新版桌面入口与主页偏好

以下新版桌面入口已作为生产默认发布，经典主页可通过按钮切换。旧 `home-demo=unified` 链接继续兼容；布局、路由和数据合同详见 [DESKTOP_HOME_DEMO.md](DESKTOP_HOME_DEMO.md)。

- 主页选择与消息接线：`src/GachaAnalyzer.jsx`、`src/components/app/DesktopAppRoutes.jsx`。
- 偏好解析与旧查询参数清理：`src/utils/homeExperience.js`；存储键：`src/utils/storageUtils.js`；测试：`src/utils/__tests__/homeExperience.test.js`。
- 桌面首页、卡池与日程适配：`src/components/home/DesktopHomeDemo.jsx`、`desktopHomeDemo.css`、`desktopHomeData.js`。
- 顶栏、独立工单 / 管理入口、身份与主题菜单：`src/components/home/HomeLandingHeader.jsx`、`homeLandingDemo.css`。
- 原生轮换与活动卡：`src/components/home/RotationScheduleCard.jsx`、`SummerLotteryBanner.jsx`；社区默认抽奖卡：`RegulationLotteryCard.jsx`、`CommunityActivitySection.jsx`。
- 独立版本倒计时及 `--vc-*` 主题接口：`src/components/home/VersionCountdownCard.jsx`、`versionCountdownCard.css`。
- 前瞻／导览切换与官方封面：`src/components/home/CommunityActivitySection.jsx`、`VersionBriefingCard.jsx`、`src/utils/versionBriefing.js`、`src/constants/versionPreview.js`；抓取与保留封面：`api/_lib/officialAnnouncementsFeed.js`、`api/_routes/root/announcements.js`。
- 四类消息 / 公告模型与统一弹窗：`src/components/home/DesktopMessageCenter.jsx`、`desktopMessageModel.js`、`DesktopHomeDialog.jsx`；组件测试：`src/components/home/__tests__/DesktopMessageCenter.test.jsx`。
- 个人概览 / 卡池分析二级菜单与持久化收起：`src/components/app/DesktopPersonalWorkspace.jsx`；共享宽度 / 外置菜单：`desktopPageLayout.css`。
- 路由入场与滚动重置：`src/components/app/DesktopPageMotion.jsx`；统计来源锁定：`src/components/SummaryView.jsx`、`src/hooks/summary/useSummaryViewState.js`、`src/components/summary/CharacterCatalogView.jsx`。

### 分池、五类合池与开发指南

- 单池／合池工作区、十图与对象选择：`src/components/summary/PoolStatisticsWorkspace.jsx`、`PoolObservationCharts.jsx`、`StatisticsPoolList.jsx`。
- 首次样本、保存记录适配与读数：`src/utils/poolObservationStats.js`、`storedPoolObservations.js`、`observationInsights.js`；五类范围白名单：`shared/statisticsScopes.js`。
- 公共与个人快照读取：`api/_routes/root/stats.js`、`api/_lib/scheduledStatistics.js`、`personalStatisticsSnapshot.js`、`src/services/scheduledStatisticsService.js`。
- 贡献者沙盒统计：`src/dev/contributorDemoStatistics.js`，从演示历史计算单池、合池与个人范围，开发模式外继续使用同源 API。
- 定时计算与失效策略：`api/_lib/statisticsWorker.js`、`shared/statisticsRefreshPolicy.js`、`scripts/run-statistics-worker.mjs`、`scripts/systemd/endfield-statistics.*`。
- `api/_lib/statisticsInputs.js` 准备分批输入并校验角色上下文，`api/_lib/statisticsScopeAggregate.js` 计算单池与合池。`api/_lib/adminSiteHealth.js` 读取 `statistics_worker_health()` 检查统计与文件队列。回归见 `api/__tests__/statisticsInputs.test.js`、`supabase/tests/statistics-recovery.sql`。[统计恢复](STATISTICS_RECOVERY.md)
- 本地只读数据准备及验证：`scripts/prepare-statistics-local-preview.mjs`、`verify-statistics-schedule-sql.mjs`、`verify-pool-statistics-live.mjs`。
- 指南与构造样例仅供 Vite DEV：`statistics-preview.html`、`src/dev/StatisticsExperiencePreview.jsx`、`statisticsPreviewData.js`；真实业务动作待接入。
- 全桌面页面宽度与动效：`src/components/app/desktopPageLayout.css`、`DesktopPageMotion.jsx`，共用首页响应式尺度。

### 模拟器引擎、继承与存档

- 纯函数命令、保底作用域与增量资源：`shared/simulator/engine.js`；记录分类／顺序／展示适配：`records.js`；完整历史编解码：`historyCodec.js`（后两者在同目录）。
- 完整目录与账号继承投影：`src/features/simulator/inheritanceProjection.js`；既有继承 API 适配：`simulatorInheritance.js`。
- IndexedDB 事务、revision 竞争与历史追加：`src/features/simulator/simulatorRepository.js`；已知 localStorage 只读迁移：`simulatorLegacyMigration.js`。
- 页面流程、只读视图与分享：`src/features/simulator/useGachaSimulatorController.js`、`simulatorSessionView.js`、`useSimulatorSharing.js`。
- 旧模拟类与概率执行适配：`src/utils/gachaSimulator.js`、`probabilityEngine.js`、`simulatorLegacyAdapter.js`；偏好与导出：`simulatorStorage.js`。
- 继承读取：`src/services/accountGachaDataService.js` 的 `loadSimulatorInheritance()` 与服务端 `api/_routes/root/account-gacha-data.js` 的 `mode=simulator-inheritance`；Worker 快照装配：`src/utils/personalAnalysisSnapshot.js`。
- 专项测试：`src/features/simulator/__tests__/`、`scripts/verify-simulator-v2-playwright.mjs`、`verify-simulator-inheritance-v2-sql.mjs`、`benchmark-simulator.mjs`（后两者在 `scripts/`）。合同见 [SIMULATOR_ENGINE.md](SIMULATOR_ENGINE.md)。

## 状态与数据

| 范围 | 文件 |
|------|------|
| auth / pool / history / app / 个人数据生命周期 / 分析快照状态 | `src/stores/*` |
| 启动初始化 | `src/hooks/app/useAppInitialization.js` |
| 当前卡池上下文 | `src/hooks/app/useCurrentPoolData.js` |
| 云同步 | `src/hooks/app/useCloudSync.js` |
| 个人分析、账号历史分页与精确变更 | `src/services/accountGachaDataService.js`、`src/hooks/app/useCloudSync.js`、`src/hooks/app/useHistoryOperations.js` |
| 官方导入控制器 / 完成策略 / 导入后异常入口 | `src/features/import/useOfficialImportController.js`、`src/features/import/importCompletionPolicy.js`、`src/features/import/ImportManager.jsx` |
| 历史异常客户端 | `src/services/historyAnomalyService.js` |
| 桌面 / 移动共用异常核对面板 | `src/components/records/HistoryAnomalyReview.jsx` |
| 公共资源客户端 | `src/services/publicResourceClient.js` |
| bootstrap / 卡池公开读取 | `src/services/bootstrapService.js`、`src/services/poolReadService.js` |
| 全服统计归一化 | `src/services/statsService.js` |
| 云写入 | `src/services/cloudWriteService.js` |
| 文件导入草稿恢复 | `src/hooks/app/useDataExportImport.js`、`src/utils/importPendingDraft.js` |
| Toast / 持久通知模型 | `src/hooks/useToast.js`、`src/components/ui/Toast.jsx`、`src/utils/notificationModel.js` |
| 贡献者内容沙盒 / 正式目录缓存 / 真实 fallback / synthetic 会话 | `src/dev/contributorDemoMode.js`、`src/dev/contributorDemoSandboxStore.js`、`src/dev/contributorRealFallbackCatalog.js`、`src/dev/contributorDemoRuntimeData.js`、`src/dev/contributorDemoSession.js` |
| 沙盒同步桥 / 横幅 / 本地管理控制台 | `src/hooks/app/useContributorDemoSandboxBridge.js`、`src/components/dev/ContributorDemoBanner.jsx`、`src/components/admin/ContributorDemoAdminPanel.jsx` |

### 文件迁入与手机交互定位

- `src/utils/dataImportFileParser.js` 解析包含 0.8.0 重构工作表的 XLSX，同目录的 `dataFormatRegistry.js`、`dataImport.js` 和 `dataExport.js` 处理格式、规范化和导出。`importFreeStatusKnown` 传入明细的 `import_free_status_known` 列。
- `src/hooks/app/useDataExportImport.js` 选择后台任务或前台批次，`src/utils/importPendingDraft.js` 管理按网站用户和标签页隔离的 IndexedDB 预览。`shared/fileImportJob.js` 定义分片与批次限制，`src/services/fileImportJobs.js` 上传并读取进度，`src/features/import/components/FileImportStatus.jsx` 展示任务状态。
- `api/_lib/fileImportJobs.js` 处理本人的分片、查询与取消。`api/_lib/fileImportWorker.js` 领取任务、重新校验并调用 `commit_file_import_batch`。两种保存路径共用 `save_file_history_rows`。构建与运行入口为 `scripts/build-file-import-worker.mjs`、`scripts/run-file-import-worker.mjs` 和 `scripts/systemd/endfield-file-import.service`。回归见 `api/__tests__/fileImportJobs.test.js` 与 `supabase/tests/file-import-jobs.sql`。
- 跨格式逐条消耗、真实序号优先与缺字段匹配：`src/utils/importHistoryMerge.js`；回归：`src/utils/__tests__/importHistoryMerge.test.js`、`src/hooks/app/__tests__/useDataExportImport.test.jsx`。
- 小助手／Wiki 适配与补录合并：`src/utils/rescueImport.js`、`src/services/rescueImportService.js`；通用补录传输：`src/services/workbenchTransferService.js`。
- 文件选择、账号确认与进度：`src/components/modals/DataImportWizardModal.jsx`、`GachaModals.jsx`；工作台确认弹窗挂载到页面根层：`src/features/data-workbench/WorkbenchFileImport.jsx`。
- 工作台目录与名单由 `DataWorkbenchPage.jsx` 和同目录的 `workbenchCatalog.js` 装配，`importConvertPrompt.js` 与 `workbenchInputAdapters.js` 分别生成模板和校验结果。 [目录与名单合同](POOL_ROSTER_READS.md#数据工作台的目录与名单)
- 个人补录由 `src/utils/personalAnalysisData.js` 投影，`src/utils/statisticsContinuity.js` 计算缺口及保底连续性。 [垫抽规则](PERSONAL_MANUAL_ANALYSIS.md#整池补录与垫抽连续性)
- 设置删除入口：`src/components/SettingsPanel.jsx`、`src/mobile/views/MobileSettingsView.jsx`、`src/hooks/app/usePersonalGameAccounts.js`；手机弹窗高度及层级：`src/index.css` 的 `.mobile-ux-modal`。
- 格式合同检查：`scripts/verify-data-format-registry.mjs`；用户操作及开发边界见 [文件导入恢复](FILE_IMPORT_RELIABILITY.md)和[第三方迁入](RESCUE_FILE_IMPORT.md)。

### 工作台编辑与 AKEGF

- 双端选择入口为 `src/features/import/ImportMethodDialog.jsx` 和 `src/hooks/app/useImportMethodSelection.js`。工作台内的 `DataWorkbenchPage.jsx` 保留待打开的导入方式，`WorkbenchAccountEditor.jsx` 在名单和账号加载后进入对应流程。 [工作台使用指南](DATA_WORKBENCH.md)
- `src/features/data-workbench/WorkbenchScreenshotImport.jsx` 与 `xhh/` 处理截图识别。`WorkbenchJsonWorkspace.jsx` 接收问卷、截图和 AI 转换结果，复用 `src/components/ui/JsonReviewEditor.jsx` 与 `RecordReviewTimeline.jsx`。普通文件确认框由 `src/components/modals/FileRecordReview.jsx` 提供只读核对。
- `src/utils/akegfFormat.js`、`akegf.js` 和 `akegfSignature.js` 负责格式、账号分组与验签。`src/components/modals/AkegfArchivePreview.jsx` 显示验签状态，`src/features/data-workbench/WorkbenchAkegfArchives.jsx` 管理已保存原档。 [AKEGF 档案](AKEGF.md)
- `api/_lib/akegfArchives.js` 负责服务端验签、原档存取与签名。`api/_routes/root/data-workbench.js` 处理私人档案，`api/_routes/root/account-gacha-data.js` 处理 `mode=akegf-export`。对应迁移为 `2026112912_private_akegf_archives.sql`、`2026112913_akegf_official_history_evidence.sql`。

## Vercel API

| 范围 | 文件 |
|------|------|
| 单一 API 入口 | `api/router.js` |
| 路由表 | `api/_routes/index.js` |
| 按需加载处理器 | `api/_lib/lazyApiRoute.js` |
| 公共缓存 helper | `api/_lib/publicCache.js` |
| 版本日历快照、数据库日期与重构期次 | `api/_lib/versionCalendarSnapshot.js`、`shared/extraPoolSubtype.js`、`api/__tests__/versionCalendarSnapshot.test.js` |
| 浏览器后台刷新锁适配与双标签验证 | `src/utils/supabaseAuthLock.js`、`src/supabaseClient.js`、`scripts/verify-supabase-auth-lock-playwright.mjs` |
| 邮件防刷 / 入队 / worker / webhook / 模板 / 运行期开关 | `api/_lib/mailAbuseGuards.js`、`api/_lib/mailOutbox.js`、`api/_lib/mailOutboxWorker.js`、`api/_lib/mailProviderAdapter.js`、`api/_lib/mailTemplateRenderer.js`、`api/_lib/mailDeliveryFeedback.js`、`api/_lib/mailInboundEvents.js`、`api/_lib/mailSmokeTest.js`、`api/_lib/mailRuntimeConfig.js` |
| 认证 CAPTCHA / 风险桶 / 脱敏审计 | `api/_lib/authSecurityGuards.js` |
| 认证邮件 / 邮箱归属 / 首次设密 / 账号恢复状态 | `api/_routes/root/auth-email-action.js`、`account-email-action.js`、`account-email-verify.js`、`account-password-setup.js`、`account-recovery-request.js`、`account-security-state.js` |
| 第三方一键登录 / 桥接 | `src/services/authOAuthService.js`、`src/services/authIdentityService.js`、`src/components/auth/AuthCallbackPage.jsx`、`src/components/settings/LoginIdentitiesSection.jsx`、`api/_routes/root/auth-oauth.js`、`api/_lib/oauthProviders.js`、`api/_lib/oauthState.js`、`src/hooks/auth/useOAuthCallbackNotice.js` |
| Identity hash keyring / 统一认证解析 | `api/_lib/identityHash.js`、`api/_lib/siteAuth.js`、`api/_lib/siteSession.js`、`api/_routes/root/auth-session.js` |
| bootstrap / stats / announcements / pool-rosters | `api/_routes/root/*.js` |
| 私有账号历史 / 精确编辑删除 / 模拟器专用继承 | `api/_routes/root/account-gacha-data.js` |
| 个人分析 Worker / 队列构建 | `api/_routes/root/personal-analysis-worker.js`、`api/_lib/personalAnalysisWorker.js` |
| 用户异常提醒 / 后台异常复核 | `api/_routes/root/history-anomalies.js`、`api/_routes/root/admin-history-anomalies.js` |
| 后台管理 | `api/_routes/root/admin.js` |
| 运营自动化 | `api/_routes/root/ops-automation.js`、`api/_lib/runOpsAutomation.js` |
| BOT / 开发者接口 | `api/_routes/dev/**/*`、`api/_routes/integrations/**/*` |

### 扫码、首页及部署补充入口

- 国服扫码界面：`src/features/import/components/OfficialQrLogin.jsx`；流程：`src/features/import/useOfficialImportController.js`；设备上下文：`src/utils/officialQrDevice.js`；HTTP 调用：`src/utils/endfieldAuthChain.js`。使用流程见 [官方导入](OFFICIAL_IMPORT.md)，完整后端源码及协议说明由维护者私有提供。
- 个人手气与高光见 [手气说明](PERSONAL_LUCK.md)，个人分析 schema 7 的构建和消费入口见 [Worker 指南](PERSONAL_ANALYSIS_WORKER.md)。
- 本期活动配置：`shared/regulationLottery.js`；活动组件／字体样式／自动延续：`src/lottery/`；可重复构建补丁：`scripts/lottery-regulation-theme.mjs`、`scripts/lottery-session-integration.mjs`、`scripts/build-lottery-subapp.mjs`。
- 主站会话延续：`src/hooks/auth/useSummerLotterySsoContinuation.js`；票据签发：`api/_routes/root/summer-lottery-sso.js`；受信任域名解析：`shared/lotterySiteUrls.js`。当前和往期素材位于 `src/assets/lottery/`。
- 本地活动预览／公开配置准备：`scripts/preview-regulation-lottery.mjs`、`scripts/prepare-regulation-lottery.mjs`；两者不操作生产报名或开奖。
- 自托管：`scripts/build-standalone.mjs`、`scripts/serve-standalone.mjs`、`scripts/standalone.Dockerfile`；验证：`api/__tests__/standaloneServer.test.js`。
- 手机首页：`src/mobile/views/MobileHomeView.jsx`、`mobileHome.css`，路由装配在 `src/mobile/layouts/MobileLayout.jsx`；旧 `MobileHomePageView.jsx` 不作为当前正式入口。

## 维护脚本

| 范围 | 文件 |
|------|------|
| 邮件防刷 / 入队验证 | `scripts/verify-mail-abuse-guards.mjs`、`scripts/verify-mail-outbox-enqueue.mjs` |
| 邮件 worker / webhook 验证 / 手动入口 | `scripts/verify-mail-outbox-worker.mjs`、`scripts/verify-mail-delivery-feedback.mjs`、`scripts/verify-mail-inbound.mjs`、`scripts/verify-mail-service-entrypoints.mjs`、`scripts/run-mail-outbox-worker.mjs` |
| 公共 API / cache 验证 | `scripts/verify-public-api-boundary.mjs`、`scripts/verify-bootstrap-cache-partial.mjs`、`scripts/verify-public-pool-analytics-cache.mjs` |
| baseline / 数据库验证 | `scripts/verify-supabase-baseline.mjs`、`scripts/verify-supabase-baseline-smoke.mjs` |
| 卡池阵容完整读取验证 | `api/_lib/poolRosterRead.js`、`scripts/verify-complete-pool-rosters.mjs`、`supabase/tests/complete-pool-roster-reads.sql` |
| 个人分析队列 SQL 合同 | `scripts/verify-personal-analysis-queue-sql.mjs` |
| 认证 Phase A/B 与 C/D 专项 | `scripts/verify-auth-hardening-phase-a.mjs`、`scripts/verify-auth-hardening-phase-cd.mjs` |
| 历史批量删除歧义保护验证 | `scripts/verify-history-batch-delete-guard.mjs` |
| 贡献者沙盒真实目录、内容持久化与零私有请求验证 | `scripts/verify-contributor-demo-playwright.mjs` |
| 生产历史异常扫描 / 受保护回填 | `scripts/backfill-history-anomalies.mjs` |
| 目录保存计数复用的数据库验证 | `scripts/verify-catalog-count-reuse.mjs` |
| 已有角色／武器头像匹配与补图 | `scripts/lib/localAvatarSync.mjs`、`scripts/lib/sklandCatalogSource.mjs` |

以下手动专项脚本继续保留，未列入默认 `npm test` 不等于废弃：

- `scripts/verify-supabase-env.mjs`、`scripts/verify-auth-pow-challenge.mjs`：使用构造输入验证环境解析与工作量证明合同，无需生产凭据。
- `scripts/verify-statistics-ready.mjs`：通过服务端 key 对已准备的数据库快照做只读就绪核验；必须明确目标环境，不放入无凭据的默认 CI。
- `scripts/verify-group-statistics-live.mjs`：指定本地 `STATISTICS_BASE_URL` 后验证五组统计和响应式十图，需要已准备的页面与快照。
- `scripts/verify-bootstrap-proxy.mjs`：历史本地集成验证，会读取本机环境并调用 API，按实际连接目标受控运行，不作为干净检出的默认测试。

生成报告和跟踪产物的范围见 [仓库结构](REPOSITORY_LAYOUT.md)。使用当前输入重新生成报告，公共测试采用脱敏夹具。

## Supabase 与资源

| 范围 | 路径 |
|------|------|
| 新环境 schema 入口 | `supabase/baseline/000_complete_schema.sql` |
| 已合并进 baseline 的迁移 | `supabase/archive/migrations/` |
| 未来新增迁移 | `supabase/migrations/` |
| 手工危险 / 回填 / 回滚脚本 | `supabase/manual/` |
| 邮件 outbox / suppression / 预算表 | `supabase/migrations/116_add_mail_outbox_and_abuse_controls.sql` |
| 账号恢复强制改密状态 | `supabase/migrations/117_add_account_recovery_state_metadata.sql` |
| 认证安全审计事件 | `supabase/migrations/119_add_auth_security_events.sql` |
| 邮件 outbox 原子入队 RPC | `supabase/migrations/120_add_mail_outbox_enqueue_rpc.sql` |
| 邮件登录事件与运行期开关 | `supabase/migrations/123_add_email_login_mail_event_type.sql`、`supabase/migrations/124_seed_mail_runtime_config.sql` |
| 历史异常、审计与导入暂存 | `supabase/migrations/152_add_history_review_and_import_staging.sql` |
| 官方导入自动原子提交 RPC | `supabase/migrations/153_commit_official_import_records_atomically.sql` |
| 历史 v4.5.2 运行时版本与缓存失效 | `supabase/migrations/154_bump_site_version_452.sql` |
| 旧批量删除歧义保护 | `supabase/migrations/155_guard_ambiguous_history_batch_delete.sql` |
| 历史 v4.5.3 运行时版本与缓存失效 | `supabase/migrations/156_bump_site_version_453.sql` |
| 官方非寻访事件旧占位精确修复 RPC | `supabase/migrations/157_repair_official_non_pull_artifact.sql` |
| 历史 v4.5.4 运行时版本与缓存失效 | `supabase/migrations/158_bump_site_version_454.sql` |
| 当前包与构建版本、发布记录 | `package.json`、`src/constants/appMeta.js`、`docs/RELEASE_4.7.1.md`、`docs/RECENT_DELIVERY_STATUS.md` |
| 认证 Phase A/B | `supabase/migrations/166_harden_admin_profile_and_oauth_transactions.sql` |
| 认证 Phase C/D | `supabase/migrations/167_harden_account_credentials_and_identity_keys.sql` |
| 认证审查与旧邮箱空壳修复 | `supabase/migrations/168_close_auth_review_findings.sql`–`172_quarantine_oauth_email_artifact_atomically.sql` |
| 个人分析 revision / 快照 / 活跃队列 | `supabase/migrations/173_add_personal_analysis_scope_revisions.sql`–`177_prioritize_active_personal_analysis_jobs.sql` |
| 个人分析 `pg_cron + pg_net` 调度与即时派发 | `supabase/migrations/178_schedule_personal_analysis_worker_with_pg_cron.sql`–`180_prioritize_immediate_personal_analysis_dispatch.sql` |
| 附加寻访、重构寻访与重构申领 | `supabase/migrations/181_add_extra_pool_subtypes.sql`–`183_split_reconstruction_claim_subtype.sql` |
| 统计队列与五类合池初始快照／当前版本 | `supabase/migrations/2026092201_schedule_statistics_snapshots.sql`、`2026092401_group_statistics_snapshots.sql`；`shared/statisticsRefreshPolicy.js`（当前 v6） |
| 目录保存复用单池计数 | `supabase/migrations/2026100601_reuse_pool_counts_for_catalog_groups.sql` |
| 限定武器同期角色关联 | `supabase/migrations/2026100701_weapon_character_pool_schedule.sql`、`supabase/tests/weapon-character-pool-schedule.sql` |
| 原 schema 3 升级／模拟器继承合同 2 | `supabase/migrations/2026100901_simulator_inheritance_v2.sql`、`scripts/verify-simulator-inheritance-v2-sql.mjs` |
| 个人分析 schema 7 与六星分类 | `shared/personalAnalysisVersion.js`、`supabase/migrations/2026112904_personal_six_star_classification.sql` |
| schema 6 阶段的保障与手气补算 | `supabase/migrations/2026103100_personal_win_rate_guarantee.sql`、`2026103101_backfill_personal_luck.sql` |
| 卡池阵容完整读取 | `supabase/migrations/2026101101_complete_pool_roster_reads.sql`、`api/_routes/root/pool-rosters.js`、`api/_routes/root/admin-pools.js` |
| 已执行的重构日期与维护截止修正 | `supabase/manual/data-backfill/20261007_fill_danqing_reconstruction_weapon_dates.sql`、`20261007_correct_reconstruction_maintenance_end.sql` |
| 静态头像 | `public/avatars/` |
| 版本日历静态图 | `public/game-calendar/` |

独立日历仓库的 `lib/calendar-core.js` 负责数据库日期优先、重构期次与序列化；`lib/version-six.js` 维护活动，`assets/events/OFFICIAL_SOURCES.md` 记录官方来源。主站 `public/game-calendar/` 不承担这些实现；手动补录工作台已通过 `/data-workbench` 和 `/m/data-workbench` 正式提供，资料合同见 [个人补录分析](PERSONAL_MANUAL_ANALYSIS.md)。

## 仍需治理的复杂点

- `src/features/simulator/useGachaSimulatorController.js` 仍承担较多 UI、资源、继承和分享状态，可进一步拆分。
- 桌面／移动 dashboard 与 settings 可共享更多控制器逻辑。
- 数据库体积优化先做索引审计、查询计划与读写基准，避免只按体积删除结构。
- 认证变更遵循 [身份与会话合同](AUTH_SECURITY_HARDENING.md)，provider 在各自配置与验证完成后启用。
- 体验改进与未发布功能见 [待完善项](CLOSEOUT_LEDGER.md)，个人分析快照合同见 [Worker 指南](PERSONAL_ANALYSIS_WORKER.md)。

## 独立导入后端兼容层

| 范围 | 文件 |
|------|------|
| 官方数据规范化、`import-full` 后台任务、内部暂存、自动原子提交和异常标记编排 | `backend/fullImportService.js` |
| 内部暂存任务访问控制与自动提交状态机 | `backend/lib/officialImportStaging.js` |
| 前后端共享保底计算 | `shared/historyPity.js` |
| 前后端共享官方记录规范化 | `shared/officialImportRecordNormalizer.js` |

完整 CN / INTL 私有部署包不属于公开仓库边界；这里仅索引测试和数据契约所需的兼容代码。
