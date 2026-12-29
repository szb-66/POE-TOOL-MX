# 双服开季工具

每服各一份 JSON。以 scripts/season/example.json 为格式示例，替换为本次官方 ID 和补丁。必填字段为数字 schemaVersion 1、server（cn 或 international）、字符串 leagueId 和 patch（如 3.31.0）。推荐完整三段版本，部分上游工具要求三段。两服 ID 可以不同，禁止用国服名称猜国际服 ID。

```powershell
$m = (Resolve-Path .\scripts\season\example.json).Path
npm run season -- --manifest $m --phase plan
# 先将 $m 指向实际清单。省略阶段会依次执行 plan、fetch、build、verify，输出报告后停止。
npm run season -- --manifest $m
# 后台联动时所有阶段都使用同一个 --backend-dir，后台仅连接本地演练库
npm run season -- --manifest $m --backend-dir $backend --phase plan
```

单独执行时用 --phase plan|fetch|build|verify|promote|rollback。plan 只列出范围、依赖、脚本与复核项。fetch 核对开服和来源，复制已固定的快照。已有脚本内置的联网抓取随 build 执行。build 在 .cache/season 下的独立目录调用仓库内生成器，按依赖顺序生成。verify 重验产物并记录双服现状、数量差、摘要、前版和候选。失败退出码非零，检查输出路径下 report.json 的 errors 和 modules，每阶段也有独立报告。缺源模块显示 blocked，补齐后用原清单重跑，无需删除成功模块。修改审核记录以外的字段后重新验证。清单、回退记录和 .cache/season 需要一起保留。

## 开服和来源

默认从本服 /api/leagues?type=main&realm=pc 读取官方 ID、开始与结束时间，从 RePoE 版本页检测版本并记录哈希。RePoE 是公共数据版本佐证，无法证明国服客户端构建，错峰期间版本不一致时需要本服独立采样。可选 opensAt 使用带时区 ISO 时间，不能早于官方开服。国服后台导入 cnPrices 时还需 opensAt，并在 cnPrices 内指定绝对 path、sha256、server、leagueId、patch。后台缺价可能保留旧的活动指针，新客户端按本服身份拒绝旧价。

offline 为 true 时必须提供 discovery 和各选中模块的 sources。discovery 为固定的采样文件引用，采样 JSON 包含 server、url（本服官方赛季 URL）、leagues（官方数组）、version、observedAt（24 小时内）、fingerprint（版本证据的 64 位小写 SHA-256）。本地采样由操作人复核来源，工具验证引用摘要、服、版本和时间，不验证远端签名。例子见 test/seasonWorkflow.test.js。禁止将演练样本用作开服证据。

文件或目录引用格式如下，路径相对清单目录或使用绝对路径。普通文件取原始字节的 SHA-256，目录对按名称排序的 [名称, 子摘要] 数组进行 JSON 序列化再求 SHA-256，不接受软链接。可用下面命令计算目录摘要。

```json
{"path":"snapshots/skills.json","sha256":"替换为64位小写摘要"}
```

```powershell
node --input-type=module -e "import {digest} from './scripts/season/state.js'; console.log(digest(process.argv[1]))" $directory
```

## 模块与人工复核

modules 默认为本服模块全集。sources 中以模块名指定预生成快照引用，优先于联网生成。只选一个子集时，切换会以该集合替换本服整份覆盖目录，未选模块恢复内置数据。请逐项检查 excluded 的兼容性，增补时保留原 modules 并加入新模块。

| 模块 | 产物和检查 |
| --- | --- |
| trade | 交易目录，核对本服官方 stats、items、static 与来源摘要，拒绝 live |
| crafting | 含 dataset.json、images 的目录。核对底材、词缀、工艺、语言、赛季与校验和 |
| footprints | 国服依赖 crafting，国际服依赖 trade，仅复用已知物品实际尺寸 |
| skills、uniques | 分服技能，暗金为中文图片目录及 images，两服分别保存，英文身份仍来自国际服交易目录 |
| maps、atlas、sanctum | 地图可行性、天赋图与圣所。固定树版本、精灵图、地图建议及圣所审核表需人工适配。新版本未适配时阻断对应模块 |
| pob | pobCommit 固定 40 位提交。国服依赖 trade、skills、crafting，国际服另需绝对 luaRoot。生成后执行 --check，预生成快照核对提交与结构 |
| market | 仅国际服，需 gameVersion、executableSha256 和 executable 文件引用，执行只读兼容检查。联网生成时 raw.market 引用包含 localization-build 和 native-market 的缓存目录。正式汉化导出由独立流程完成 |
| crossMap | 可选 cross.cnRaw 和 cross.enHtml 分别引用中文补丁原料目录及英文 Eldritch_implicit.html。双服做装同版后生成，另一服变化须重验 |

可选 localization 引用已签名国际服汉化目录，审计双语版本与本次交易目录，输出 localization.json。可选 rules 对象给出 previousSeq 与更大的 ruleSeq，运行现有规则打包、黄金样本和临时密钥验签，删除临时包。工具不发布规则，不签正式密钥。规则仍是共享通道，须独立复核两服、客户端兼容范围和回退更高序号。官网按服生成页脚状态，双语功能文案、安装包版本与历史日志仍需人工复核。

## 本地启用和回退

核对 report.json 的 release、reviews，并在原清单增加 review 对象。release 填本次摘要，reviewer 填审核人，mechanics、maps、localization、rules、website、samples 分别填实际检查结论和证据。未审核时不要执行 promote。

```powershell
npm run season -- --manifest $m --phase promote
npm run build
# 用当次清单按最新到最早的顺序回退，再构建
npm run season -- --manifest $m --phase rollback
```

promote 和 rollback 只替换本服 electron/season 下的目录及 website/season-服名.js。客户端需要重新构建并重启。使用 --backend-dir 时工具透传绝对清单路径。重复 promote 会再次调用后台确认或恢复活动版本。报告 release 取自操作结束后的本服活动目录，backendChanged 表示本次是否切换了后台活动指针。

同一价源只改客户端数据时，后台返回 unchanged，回退该修订只恢复客户端和官网。真正切过后台指针的修订在重复执行后仍保留回退权。旧版联动记录若缺失切换证据，工具会阻止自动回退，需先核对后台历史。后台命令失败会恢复本地原件。后台已确认变更而本地事务记录写入失败时，工具仅补偿本次实际切换。两个进程不共享事务，断电或后台提交后通信中断时应先对照双方报告与活动指针，不要直接清理锁或备份。工具不部署网站、不推送、不写游戏安装目录。
