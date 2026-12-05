# 流放助手 · 项目协作与发布规范

## 1. 分析规则类修复自动推送云端热更

本项目的物品解析、词缀匹配、国际服汉化还原与查价目录补丁均通过 `electron/modules/analysisRules/engineEntry.js` 打包为独立分析规则包，支持客户端零重启热更新。

### 适用范围
凡修改了以下会被打入云端分析规则包的模块，均属于**规则类修复**：
- `electron/modules/analysisRules/engineEntry.js`、`electron/modules/analysisRules/catalogPatches.json`
- `electron/modules/item/`（物品解析、词缀匹配、展示格式化等）
- `electron/modules/localization/`（汉化词典解析、结构状态/标签映射、底材/传奇名/辅助宝石/前缀解析等）
- `electron/modules/priceCheck/query/`、`catalogCore.js`、`autoSelect.js`、`gameText.js`、`displayText.js`、`mercenary.js`
- `shared/` 中被分析引擎依赖的纯规则逻辑（如 `itemTextLanguage.js`、`itemModifierText.js`、`mapItemClasses.js`、`itemNamePrefixes.js`、`itemNameDecoration.js`、`currencyIdentityRules.js` 等，含通货/精华身份判定、装饰符清洗规则与下发给 Python 的声明式纯数据规则快照）

> 仅修改前端页面、Electron 窗口/IPC 壳层、沙箱宿主（`sandbox.js` / `manager.js`）等未打包进规则包的代码时，无需推送云端规则。

### 标准流程
规则类修复完成后，必须将新规则推送到云端热更通道，避免客户端继续运行旧版云端规则：
1. **回归验证**：补充对应测试用例，确保相关业务测试以及 `test/analysisRulesSandbox.test.js`、`test/analysisRulesManager.test.js` 全部通过。
2. **预检打包（DryRun）**：先执行预检命令，确认打包、黄金样本自检、离线签名、`releaseId` 与递增 `ruleSeq` 无误（同一 UTC 小时内连续发布时显式传入 `-RuleSeq <上一版 ruleSeq + 1>` 确保严格递增）：
   ```powershell
   powershell -NoProfile -ExecutionPolicy Bypass -File scripts/rules/publish.ps1 -Notes "<本次修复的简明中文说明>" -DryRun
   ```
3. **直接推送发布到云端（免二次确认）**：回归测试与 DryRun 预检均通过后，**无需再次向用户确认，直接执行正式推送**（本条为分析规则热更的明确预授权；`git push`、正式安装包发版等其他对外操作仍遵循先确认原则）：
   ```powershell
   powershell -NoProfile -ExecutionPolicy Bypass -File scripts/rules/publish.ps1 -Notes "<本次修复的简明中文说明>"
   ```
   （脚本将自动通过 `scp` 上传已签名规则包至 `aliyun-kmio`，并调用远端维护脚本 `import --publish` 生效；切勿使用临时测试密钥 `--dry-run-key` 发布到生产环境。）
4. **结果汇报**：在回复中注明已发布的 `Release ID`、`Rule Seq`、`Game Version` 与更新说明，提醒用户可在客户端点击「检查规则更新」立即生效。
