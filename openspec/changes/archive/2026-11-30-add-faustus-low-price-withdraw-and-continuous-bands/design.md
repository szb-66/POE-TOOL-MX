# Design

## Context

现有浮士德市集改价采用「前端 Vue + Pinia 配置与校验 → Electron `FaustusManager` 生成冻结快照并启动固定 Python 脚本 → `faustus_market_repricing.py` 扫描 12×12 网格、解析物品占位、右键读取旧价与通货并提交新价」的架构（详见 `proposal.md` 与 `specs/faustus-market-repricing/spec.md`）。

本次改造涉及数据模型 v1 → v2 升级、连续跨单位分段定价、低价自动取出执行链路及背包空间不足剪枝，需要保证前后端/Python 行为一致、旧配置无损迁移以及自动化安全红线不被破坏。

## Goals / Non-Goals

**Goals:**
- 以精确有理数/十进制算法统一实现 JS 侧（`faustusPricing.js`）与 Python 侧（`faustus_market_repricing.py`）的低价取出判定、连续分段匹配与按原价保留百分比计算。
- 通过 `version: 2` 与独立字段 `retainPercent`、`autoWithdraw`、`endCurrency` 实现旧版 v1 配置的无损幂等迁移。
- 复用已解析的物品占位尺寸 `(width, height)` 与安全关闭价格窗口能力，实现可靠的 `Ctrl + 左键` 自动取出、剪贴板移出验证及背包空间不足尺寸剪枝。
- 在页面清晰呈现低价取出配置、连续无缝分段衔接、末段可选封顶与保留比例的实时等效折数提示。

**Non-Goals:**
- 不改变浮士德仅处理当前已打开市集页的安全边界（不自动寻路、不切换页签、不自动清理背包）。
- 不新增独立背包区域校准或背包视觉识别（通过原地 `Ctrl + C` 移出验证 + 物品尺寸剪枝判定背包放不下）。
- 不支持混沌石与神圣石以外的通货自动取出或改价。

## Decisions

### Decision 1: 配置结构升级至 v2 并使用独立字段防止二次迁移
- **Choice**:
  - `FAUSTUS_CONFIG_VERSION = 2`
  - 顶层新增 `autoWithdraw: { enabled: boolean, threshold: string, currency: 'chaos' | 'divine' }`（默认 `{ enabled: false, threshold: '', currency: 'chaos' }`）。
  - 分段结构变为 `{ id, start, rangeCurrency, retainPercent, outputCurrency, end, endCurrency }`：
    - 仅最后一段允许非空 `end` 与 `endCurrency`；非末段在归一化与排序后清空 `end`。
    - 新建分段默认 `retainPercent: '90'`。
  - **幂等迁移规则**：当读取到对象不含 `retainPercent` 但含旧字段 `discountPercent` 时，使用精确小数计算 `retainPercent = 100 - discountPercent`（若旧值无效则保留空字符串或非法文本以交由校验报错），仅保留排序前/后原末段 `end` 并以该段 `rangeCurrency` 作为 `endCurrency`。因为迁移判断依赖新旧字段名区分，已迁移后的 v2 对象绝不会再次执行 `100 - x`。
- **Alternatives Considered**:
  - 原地复用 `discountPercent` 字段名仅靠 `version` 判断迁移：若某处调用构造部分对象未带 `version` 字段，容易发生二次 `100 - x` 反转 Bug，风险过高。

### Decision 2: 连续分段的排序时机与末段封顶归属
- **Choice**:
  - 在 `sortFaustusBands(bands, chaosPerDivine)` 中按换算后的混沌石起始价升序排列；非法或空起始价的分段排在末尾并保持原相对顺序，避免用户刚点“添加分段”的空白行跳到最上方。
  - 若已有最后一段设置了封顶上限（`end`），当新增一段比原最后一段更低的价格时，原最后一段仍处于末尾并自然保留封顶；当新段起始价高于原最后一段导致末段易主时，将原封顶平移到新的最后一段（若新末段自身未填封顶）或由校验明确提示“封顶上限必须大于最后一段起始价”，确保不会静默丢弃用户的极品保护上限。
  - 移除 `faustusBandReorder` 手动拖拽逻辑及相关 UI 抓手；页面在 `@change`（输入完成/切换单位）时触发持久化与自动排序，不在 `@input` 期间中途跳行影响输入体验。
- **Alternatives Considered**:
  - 保留手动拖拽并仅做递增校验：用户新增中间分段时必须额外拖拽排序，违背连续分段零心智负担的目标。

### Decision 3: 定价与取出判定统一建模（`action: 'withdraw' | 'reprice'`）
- **Choice**:
  - JS 的 `planFaustusReprice` 与 Python 的 `build_price_plan` 均扩展为返回明确的动作计划：
    - 优先检查 `autoWithdraw.enabled`：若 `old_chaos <= withdraw_threshold_chaos`，返回 `{ action: 'withdraw', reasonCode: 'withdrawn', oldPrice, oldCurrency }`。
    - 否则按连续区间匹配分段：对按起始价升序排好的分段数组，第 `i` 段下限为 `bands[i].startChaos`，上限为 `bands[i + 1].startChaos`（若 `i < n - 1`）或末段 `endChaos`（若存在且非空，否则无上限）。
    - 命中分段后计算 `new_chaos = old_chaos * retainPercent / 100`，换算到 `outputCurrency` 并向下取整。
  - 为兼容历史测试与调用方，`planFaustusReprice` 在改价路径仍保留原有返回字段（`success: true, skipped: false, reasonCode: 'repriced', newPrice, newCurrency, bandId`），在取出路径返回 `success: true, skipped: false, action: 'withdraw', reasonCode: 'withdrawn'`。

### Decision 4: 游戏内安全取出、移出验证与占位尺寸剪枝
- **Choice**:
  - 在 `GameAdapter` 新增 `withdraw_item_at(column, row, original_identity)`：
    1. 前置已通过 `safe_close_price_window(adapter)` 确认“设置物品价格”窗口已关闭。
    2. 移动鼠标到 `grid_center(column, row)`，最多尝试 3 次：
       - `require_game_foreground()`
       - 按下 `Ctrl`，短暂等待并在 Win32 下核验 `GetAsyncKeyState(VK_CONTROL)` 处于按下态（防止 `Ctrl` 未生效导致普通左键抓起物品到光标）；
       - 点击左键、释放 `Ctrl`；
       - 等待短暂结算时间（如 50ms），调用 `copy_item_at(column, row)` 原地复制：
         - 若复制结果为空，或规范化后的物品文本与 `original_identity` 不同，即确认已移出返回 `True`；
         - 否则重试。
    3. 3 次后仍为原物品则返回 `False`（判定为 `withdraw_inventory_full`）。
  - 在 `run_repricing` 中维护 `failed_withdraw_footprints = set()`（存 `(width, height)`）：
    - 命中取出前先检查是否已被剪枝：`any(fw <= width and fh <= height for fw, fh in failed_withdraw_footprints)`；若被剪枝，直接关闭价格窗口并记录 `withdraw_inventory_full`，不发送 `Ctrl + 左键`。
    - 若尝试取出失败，加入 `(width, height)`；若 `(1, 1)` 失败且配置中 `bands` 为空（纯清仓模式），发出本件日志后直接结束循环并 `emit("completed", ...)`。
  - 新增运行阶段 `withdrawing: '正在取出低价物品'`（`shared/faustusStages.js`），并在 `electron/modules/faustus/manager.js` 白名单 `REASON_CODES` 与 `FAUSTUS_REASON_LABELS` 中加入 `withdrawn`、`withdraw_inventory_full`。

### Decision 5: 界面布局与无歧义文案
- **Choice**:
  - 左侧「基础配置」卡片保持 3 步流式配置（`01 换算基准`、`02 低价自动取出（可选）`、`03 市集网格校准`），或将低价自动取出清晰放在基础配置第 02 步（标题明确标注“可选”）。放在基础配置第 02 步结构最清晰，紧挨着“神圣石兑混沌石”比例，用户一目了然。
  - 右侧「价格分段」卡片每行展示：
    - 序号 | `起始价` + `起始单位` | `≤ 旧价 <` | `自动衔接 <下一段起始价与单位>`（末段为可编辑 `封顶上限` + `封顶单位`） | `按原价 [数值] %`（附实时提示如 `打 8 折`） | `输出 [单位]` | 删除。
  - 当开启低价自动取出且阈值覆盖了某些分段的起始价时，在价格分段卡片顶部展示一条非阻断 `el-alert(type="info")`，明确提示「当前低价自动取出（≤ X 单位）优先于价格分段生效」。

## Risks / Trade-offs

- **[Risk] `Ctrl + 左键` 时 `Ctrl` 键未被游戏识别导致物品被抓到鼠标光标上** → Mitigation：先 `press(Key.ctrl)` + 等待 20ms + Win32 检查 `GetAsyncKeyState(VK_CONTROL)` 确认按下状态后再点击左键，并在 `finally` 中保证释放 `Ctrl`；若确认失败则中止取出不发左键。
- **[Risk] 背包满后遇到大量相同尺寸低价物品导致反复无效点击** → Mitigation：维护 `failed_withdraw_footprints` 集合，按 `(fw <= w and fh <= h)` 单调剪枝，同一尺寸或更大尺寸只试一次；连 `1×1` 失败且为纯清仓模式时立即结束本轮。
- **[Risk] 老用户本地存储的 `discountPercent` 被误读或重复换算** → Mitigation：升级 `version: 2` 并使用新字段名 `retainPercent`，仅在缺少 `retainPercent` 且存在 `discountPercent` 时执行 `100 - discountPercent` 迁移，并编写幂等性单元测试覆盖。
- **[Risk] 现有测试中存在对 `faustusBandReorder` 或旧 `discountPercent` / `open_band_not_last` 的断言** → Mitigation：全面审查并同步更新受影响的测试套件，同时在清理不再使用的 `faustusBandReorder.js` 前确认无其他业务引用。

## Migration Plan

1. 升级 `faustusPricing.js` / `faustusConfig.js` 配置版本至 `2`，内置 v1 → v2 自动迁移。
2. 同步更新前端 `faustusStore.js`、`FaustusView.vue`、`shared/faustusStages.js` 与主进程 `electron/modules/faustus/manager.js`。
3. 升级 `faustus_market_repricing.py` 支持 `autoWithdraw`、连续分段、`retainPercent`（同时脚本侧兼容仅传入旧 `discountPercent` 的场景以免异常）与 `Ctrl + 左键` 取出及尺寸剪枝。
4. 更新并补充 JS 与 Python 自动化单元测试，验证 Vite 构建及 `openspec validate --strict`。
