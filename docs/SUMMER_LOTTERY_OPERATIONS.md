# 抽奖主站运营边界

主站只承担身份、私有数据网关、开奖控制面、兑奖联系方式解密和到期清理。独立活动站不持有主站 Cookie、数据库 service role、联系方式 keyring 或开奖私有种子。

## 同域部署

生产环境只使用现有主站 Vercel 项目和域名。根应用仍部署在 `/`，构建脚本把锁定到精确 Git 提交的 `open-lottery` 依赖构建到 `/lottery`；统一的 `api/router.js` 同时承载活动快照、报名、SSO 回调和退出接口。无需新增 DNS 记录或第二个 Vercel 项目。

关键配置：

- `VITE_SUMMER_LOTTERY_URL=/lottery`
- `LOTTERY_SITE_URL=https://ef-gacha.mogujun.icu/lottery`
- `MAIN_SITE_URL=https://ef-gacha.mogujun.icu`
- `LOTTERY_BODY_FONT_STYLESHEET_URL=/lottery/local-activity/fonts/site-fonts.css`

`LOTTERY_SITE_URL` 是包含路径的活动基础 URL。`shared/lotterySiteUrls.js` 在同域部署下识别当前受信任主机，使 `ef-gacha.mogujun.icu` 与 `ef.nepst.cn` 各自在当前 Origin 内完成 SSO 与写请求校验；不接受跨域写请求或任意转发主机头。活动会话 Cookie 保持独立名称、host-only 和 `Path=/`，以便同源 `/api` 路由使用，但不会替代或复用主站会话 Cookie。两个域名的登录状态并不共享。

主站仓库中的 `src/assets/lottery/` 保存本次活动奖品图；构建时会与主站已有 HarmonyOS Sans、Novecento 字体一起复制到活动产物。公开模板仓库不包含这些活动专属素材。

## 当前活动与往期归档

`arknights-regulation-202611` 已于北京时间 2026-11-21 12:24:14 人工开奖，使用报名截止时发布的 drand Quicknet 第 `34142212` 轮。`prize_plan` 显式设为 `{"first":1,"second":0}`，遗漏 `second` 会使用旧函数默认名额。奖品、公开证明和联系方式保留截止见 [本期活动说明](REGULATION_LOTTERY_202611.md)。

往期 `arknights-p3r-collab-2026` 和 `community-lottery` 的数据库行、报名、中奖记录和审计不得删除或覆盖。公开快照位于 `src/assets/lottery/archives/<活动 ID>.json`，由 `/lottery/archive/<活动 ID>` 只读展示。归档只包含公开参与 ID、获奖结果和随机性证明，不得加入联系方式、内部用户 ID 或后台审计明细。P3R 最终名单有人工递补，自动复算的排序项存在已知差异，不能将归档标记为全部核验通过。

主站 `/api/auth/session` 的公开响应只包含认证状态、用户及会话期限，不包含内部 Session ID。首页继续登录 hook 和活动页自动延续据此判断，服务端仍校验实际 Cookie。票据限时且一次性使用，不能用 URL 传递主站 access token 或 Cookie；错误回调不自动循环跳转。

## 数据库版本

共享 Supabase 数据库必须按顺序应用独立活动站仓库的迁移 160–165：

- 160–161：活动、一次性 SSO、报名、事务化开奖和密文联系方式；
- 162：联系方式保留期、单条读取 / 删除、到期清理和访问审计；
- 163：多实例共享限流；
- 164：短期管理员 prepare / draw wrapper 和操作审计；
- 165：按活动授权的 `contact_read` / `contact_purge` capability 和授权变更审计。

先部署兼容新 RPC 的主站代码，再应用会撤销旧函数权限的迁移 164–165，最后部署活动站。回滚主站代码前不得重新开放旧 prepare / draw 或无 capability 的联系方式 RPC。

## 配置归属

只放在主站服务端：

- `LOTTERY_DRAW_SEED`
- `LOTTERY_CONTACT_ENCRYPTION_ACTIVE_KEY_ID`
- `LOTTERY_CONTACT_ENCRYPTION_KEYS_JSON`
- `SUPABASE_SECRET_KEY` / service role
- `CRON_SECRET`

主站与活动站服务端共同持有但不得进入浏览器：

- `LOTTERY_BACKEND_SECRET`

所有值必须与主站会话、OAuth、邮件和 CAPTCHA 密钥分离。`LOTTERY_DRAW_SEED` 和联系方式 keyring 不得发送到活动站。

## 准备与开奖

`/api/admin-summer-lottery-operations` 只接受当前主站超级管理员身份。写操作要求允许的 Origin、活动级精确确认词和数据库共享限流；数据库在同一事务中重新确认 actor 仍为 `super_admin`，并追加不含 seed 的操作审计。

活动站 `/api/admin/prepare`、`/api/admin/draw` 必须保持 404；普通数据网关收到 `prepare` / `draw` 必须返回 `action_not_allowed`。

本期已完成准备和开奖。以下确认词保留作历史操作记录：

- 固定承诺：`PREPARE arknights-regulation-202611`（本期已完成，不重复操作）
- 真实开奖：`DRAW arknights-regulation-202611`（本期已完成）

后台默认跟随服务端 `LOTTERY_CAMPAIGN_ID`，也允许显式输入活动 ID 切换查看。执行准备、开奖、兑奖授权、联系方式读取或删除前，必须核对面板“已加载”字段，不能仅依赖浏览器记忆或上一期默认值。

## 兑奖最小权限

联系方式权限不从 `profiles.role` 自动继承。全局 `super_admin` 也必须显式获得目标活动 capability 才能读取或删除联系方式：

- `contact_read`：查看中奖目标并单条解密读取；
- `contact_purge`：执行指定中奖记录的隐私删除。

超级管理员在完整后台的“抽奖兑奖联系”面板按用户 UUID 授予或撤销。兑奖人员只使用：

- 桌面端：`/lottery-contacts`
- 移动端：`/m/lottery-contacts`

专用工作台不提供用户管理、站点配置、权限管理或开奖按钮。API 先校验主站身份与 capability，数据库 RPC 再按真实 entry 所属活动校验一次；撤权与正在执行的读取 / 删除通过行锁串行化。

「通知中奖」会单条显示联系方式，并以 `winner_notification`（通知中奖）为目的记录一次读取审计。兑奖人员在对应渠道手动发送通知。

## 联系方式生命周期

浏览器只会短暂收到当前单条明文。页面切到后台或显示满 60 秒后立即隐藏，不提供批量导出。单条读取、手工删除、到期清理以及 capability 授予 / 撤销均写入追加式审计。

每日 `/api/summer-lottery-contact-retention` 任务使用 `CRON_SECRET` 清除到期在线密文。在线删除不会追溯删除 WAL、备份、只读副本或人工导出；必须为这些副本配置独立过期周期，并为清理任务失败设置告警。

## 本地验收

在独立活动站仓库执行：

```powershell
npm run local:e2e
npm run db:test
npm run local:e2e:check
npm run local:e2e:draw
npm run local:e2e:contact
npm run local:e2e:verify
npm run local:e2e:stop
```

`local:e2e:contact` 使用普通 `profiles.role=user` 账号完成单条读取和删除，并断言测试超级管理员没有隐式联系方式权限。
