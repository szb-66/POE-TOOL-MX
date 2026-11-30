# Proposal

## Why

在浮士德市集批量改价的日常使用中存在三类核心痛点：
1. 低价滞销物品反复降价仍占用市集格子，缺少按价格阈值自动下架并取出到背包的清仓能力。
2. 价格分段每段仅支持单一区间单位且需手动维护结束价，在混沌石分段与神圣石分段之间衔接时必须手算换算；一旦神圣石兑混沌石比例变化（尤其是国际服自动同步行情后），相邻分段会立即出现价格空洞或重叠报错。
3. 现有“降价 20%”的输入与文案容易让用户在“打两折”与“减去原价 20%（打八折）”之间产生困惑。

## What Changes

- **新增低价自动取出到背包能力**：
  - 在浮士德页面提供独立的「低价自动取出」开关、阈值数值（正数）与单位（混沌石 / 神圣石），统一按当前「神圣石兑混沌石」比例换算为混沌石进行比较。
  - 按读取到的物品**当前旧价**执行 `旧价 ≤ 阈值` 判定；仅对白名单通货（混沌石 / 神圣石）生效，不支持通货仍安全跳过。
  - 取出优先级高于价格分段（允许阈值覆盖部分分段区间以便临时清仓，页面提供非阻断提示），且开启自动取出时允许价格分段为空以支持纯清仓模式。
  - 命中取出条件后先按 `Esc` 安全关闭“设置物品价格”窗口，再移动至物品格按下并确认 `Ctrl` 后左键取出，随后清空剪贴板原地 `Ctrl + C` 验证移出。
  - 当背包空间不足无法取出时，记录失败并继续跑完本页（保证剩余高价物品照常改价、避免中断重跑导致前半页被二次降价）；结合已解析物品占位尺寸 `(width, height)` 剪枝后续大件尝试，若连 `1×1` 都放不下则本轮停止继续尝试取出，且纯清仓（无分段）模式下直接结束本轮运行。
- **连续无缝衔接的价格分段与自动排序（**BREAKING** 配置结构升级至 v2）**：
  - 价格分段改为连续无缝区间模型：中间各段不再手填结束价，上限自动无缝衔接到下一段起始价并只读展示（支持跨单位自动衔接，不受 D:C 比例变动影响）。
  - 仅最后一段保留可选的最高封顶上限（留空表示无上限；填写时支持独立选择混沌石 / 神圣石，达到或超过封顶上限的高价物品跳过不改价）。
  - 移除手动拖拽排序；编辑完成后自动按换算后的起始价从低到高排序，并校验起始价唯一（不允许重复起始价）及末段封顶合法。
- **无歧义的保留原价比例（打折输入）与旧配置无损迁移**：
  - 分段比例输入从“降价百分比”改为“按原价百分比 / 保留比例”（`0 < 数值 < 100`，例如 `80%` 表示保留原价 80%，即打 8 折），并在界面实时展示等效折数与示例；新建分段默认 `90%`。
  - 配置版本升级至 `version: 2` 并使用独立字段 `retainPercent` 与末段 `endCurrency`；读取 `version: 1` 旧配置时自动精确换算 `retainPercent = 100 - discountPercent`，忽略中间段旧结束价并继承原末段结束价与单位，自动取出默认关闭。

## Capabilities

### New Capabilities

（无新增独立 capability，全部属于 `faustus-market-repricing` 的能力演进。）

### Modified Capabilities

- `faustus-market-repricing`: 新增低价自动取出到背包（含独立阈值配置、纯清仓模式、取出验证与背包满按尺寸剪枝策略），并将价格分段升级为连续无缝跨单位衔接、自动升序排序、末段可选封顶及按原价保留百分比语义（含旧版配置迁移）。

## Impact

- 前端定价、配置与页面：`src/utils/faustusPricing.js`、`src/utils/faustusConfig.js`、`src/domains/faustus/faustusStore.js`、`src/domains/faustus/FaustusView.vue`、`shared/faustusStages.js`（不再使用 `src/utils/faustusBandReorder.js`）。
- Electron 主进程：`electron/modules/faustus/manager.js`（扩展白名单原因码与阶段文案）。
- Python 自动化脚本：`src/assets/scripts/faustus_market_repricing.py`（配置解析兼容 v2、低价判定与 `Ctrl+左键` 取出确认、背包满按尺寸剪枝与纯清仓提前结束）。
- 测试套件：`test/stashAndTrade.2.suite.test.js`、`test/stashAndTrade.1.suite.test.js`、`test/stashAndTradeSlow.suite.test.js`、`test/faustus_automation_py_test.py`。
