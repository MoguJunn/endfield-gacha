# AKEGF 档案导入与导出

AKEGF 是用于交换《终末地》寻访记录的 JSON 格式。本站在上游简体中文合作项目名录中登记了 v1.1 和 v1.2。需要交换抽卡明细时可选 AKEGF，需要备份工作台的卡池汇总、补录来源和精度时请选择站内 JSON。 [AKEGF 规范首页](https://www.akedata.wiki/?plugin=akegf&id=home) · [合作项目](https://www.akedata.wiki/?plugin=akegf&id=partners)

| 手头的资料 | 在本站可以做什么 |
| --- | --- |
| AKEGF v1.1 文件 | 在当前会话查看时间线和 JSON，重新导出 v1.1。关闭预览前请自行保留文件。 |
| AKEGF v1.2 文件 | 验签后查看、下载 v1.2 原档或另存为 v1.1。登录后还可将通过正式公钥验签的文件保存到私人档案。 |
| 本站已保存的抽卡明细 | 在桌面「导出配置」按账号、卡池及日期导出 v1.1。登录后可将有官方导入凭据的明细导出为本站签名的 v1.2。 |

## 打开文件与保存原档

1. 在卡池页或工作台打开「选择导入方式」，选「导入文件」，在 AKEGF 入口选择原始 JSON。文件选择器的单文件上限为 10 MiB。
2. 在时间线检查地区、区服、游戏 UID 和卡池，切到「JSON」可查看档案内容。v1.2 会显示签名状态和导出方。目录暂时不可用时可稍后重新打开原文件。公钥未登记、已撤销或签名与内容不符时，页面会显示相应原因。
3. 需要保留原签名时选「下载 v1.2 原档案」。需要跨设备取回时，登录后选「保存到私人档案」。每个网站账号最多保存 **20 份**，每份最多 **2 MiB**。超过 2 MiB 且在文件选择器上限内的档案仍可验签、查看和下载。官方示例公钥只用于测试预览与下载。
4. 进入工作台的「AKEGF 私人档案」，可「验签并查看」、下载原档、删除，或选择「本站签名下载」。重新签名使用原档案的 `endfield` 内容和本站的导出方信息，原档可以继续取回。 [桌面工作台](https://ef-gacha.mogujun.icu/data-workbench) · [手机工作台](https://ef-gacha.mogujun.icu/m/data-workbench)

私人档案独立存储。保存一份验签文件后，个人抽卡历史、分析图表和全服统计都不会增加其中的记录。

## 导出站内流水

登录后在桌面卡池分析页点「导出卡池文件」。在「导出配置」中选好游戏账号、卡池和起止日期，点击「导出 AKEGF v1.2（本站签名）」。日期按浏览器本地日历计算，包含所选结束日。下载文件名为 `endfield-akegf-v1.2-YYYY-MM-DD.json`。 [桌面卡池分析](https://ef-gacha.mogujun.icu/dashboard)

服务器逐条核对同一用户、游戏账号和区服下**已提交的官方导入任务**及其保留的记录。卡池、流水号、时间、物品和获得属性须与当前明细一致。已编辑、标记排除或缺少匹配凭据的明细会跳过。有跳过记录时，页面提示条数。若整个范围均无匹配记录，可用 v1.1 导出该范围内符合格式的明细。签名文件超过 2 MiB 时，缩小账号、卡池或日期范围后分批导出。

核对下载结果时，可从「导入文件」重新打开刚下载的 v1.2，确认显示「签名已验证」及导出方 `endfield-gacha-analyzer`，再核对账号分组和流水数量。 [本站公钥的官方目录条目](https://verify.akedata.wiki/v1/providers/endfield-gacha-analyzer/keys/jQeibHkESaIoUJPAdPaeaG1Ts7NJ5GAkgqJUvtBSRR4.json)

## 验签与自建部署

- v1.2 在 `info` 中携带 `export_provider` 和 `rsa_signature`。验签载荷由 `AKEGF-RSA-PSS-v1\n` 前缀和移除签名字段后的 RFC 8785 规范化 JSON 组成，使用 PS256、32 字节盐和 RSA 公钥的 SPKI DER SHA-256 指纹 `kid`。浏览器实时读取 AKEGF 公钥目录，服务端在保存、重签源档和交付新签名时分别验签。 [本站公钥登记](https://github.com/NagiYume/AKEDatabase/pull/17)
- 账号按 `(region, server_id, uid)` 分组，带分类流水号的事件在组内以 `(record_type, seq_id)` 标识。长 ID 使用字符串，时间为毫秒，未提供的可选标记与显式 `false` 分别处理。导入器也会拒绝签名 JSON 中的重复字段和孤立 Unicode 代理码元。
- 自建站要签发可验签文件，需在 AKEGF 登记自己的公钥，并在服务端配置 `AKEGF_EXPORT_PROVIDER` 和对应的 `AKEGF_PRIVATE_KEY_PEM`。默认直接读取 `verify.akedata.wiki`。只有服务端需要公钥中继时才设置 `AKEGF_KEY_RELAY_ORIGIN`，值为纯 HTTPS 源地址。中继只接收公钥路径。私人存档与站内原生导出分别依赖 `2026112912` 和 `2026112913`。 [数据库指南](../supabase/README.md)
