# Design

## Context

当前背包自动入库（`src/assets/scripts/bag_auto_stash_template.py`、`electron/modules/ipc/bag.js`）存在四类叠加瓶颈（动机见 `proposal.md`）：
1. 每格在复制和点击之间重复按下并释放 `Ctrl`，白白增加 `2 × modifierSettleMs + 2 × releaseSettleMs = 60ms/格`；
2. 每次手动触发入库都冷启动新 Python 子进程（经 `SmartChildProxy` 本地或高权限 `host.py` 派生）；
3. `run_stash` 未复用同文件中已有的 `slot_highlight_classifier` 轻量空格模型，空格与有效格同等耗时；
4. 固定死等 `operationDelayMs`（40ms）与 `clipboardConfirmMs`（10ms），且在 `GetClipboardSequenceNumber()` 已可用时仍于复制前后各调用一次 `pyperclip.paste()`。

同时必须严守项目已有安全边界：
- 前台窗口门禁、点击前 `Ctrl` 物理按下确认（`GetAsyncKeyState(VK_CONTROL)`）、配对释放与紧急停止不可削弱；
- 模块顶层导入不得加载 `cv2`/`mss`/`numpy`/`pynput`（参见 `test/bagPerformanceAndLegacySeason.test.js`），且背包模块未启用时不得驻留后台进程；
- `mapTracker` 入库统计开启时必须继续按物品文本解析上报 `stash-item-transferred`；
- 全局 `operationDelayMs` / `fixedTiming` 契约与其他自动化模块行为保持不变。

## Goals / Non-Goals

**Goals:**
- 通过结构去重（整轮持 `Ctrl` + Win32 `SendInput` + 按需常驻预热 Worker + 开局空格预筛）将所有机型的入库启动和单格开销显著压缩；
- 构建背包入库专用 `adaptive` 自适应引擎（剪贴板序列号事件轮询 + AIMD 悬停调速 + 按显示/窗口环境持久化的本机速度画像 + PoE 服务端防踢线限流），让不同帧率/配置的机型自动收敛到各自安全极限；
- 在无黑名单、无传奇强入、无入库统计且视觉预筛成功时自动启用“极速直点 + 单次尾帧复核”路径；
- 保留 `fixed` 模式回退入口与一键重置本机画像能力。

**Non-Goals:**
- 不修改做装、洗图、混沌配方、仓库取件、君锋镇、海图放置等其他模块的时序执行逻辑；
- 不在全局设置中恢复已废弃的 `adaptiveTiming`/`adaptiveTimeoutMs`；
- 不引入新的第三方 Python 依赖包（仅使用随应用自带的 `ctypes`、`mss`、`numpy`、`pyperclip`、`pynput`）；
- 不改变普通仓库取件与君锋镇取件的点击前/点击后剪贴板确认安全契约。

## Decisions

### Decision 1: 整轮持续持有 `Ctrl` 与原生 Win32 `SendInput`
- **选择**：在 `InputController` 中新增会话级 `Ctrl` 持有能力（`hold_ctrl_session` / `release_ctrl_session`），入库开始时按下一次 `Ctrl` 并等待 `modifier_settle`，后续每格复制与点击仅校验 `is_game_foreground()` 与 `is_ctrl_pressed()`，不再逐格松放 `Ctrl`；在 Windows 上优先通过 `ctypes` 直接调用 `user32.SendInput` 发送鼠标移动/点击与按键事件（单元测试与非 Windows 环境保留可控替身/回退路径）。
- **原因**：直接消除每格 `60ms` 修饰键重复等待，且 `SendInput` 避免 `pynput` 多层 Python 封装开销；`MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE`（配合 `SetCursorPos` 或虚拟桌面归一化坐标）可更稳定地触发游戏内 hover 命中检测。
- **替代方案**：仅在单格内部复用 `Ctrl`（复制完不松、点完再松），每格仍浪费 `30ms` 且仍存在高频修饰键抖动；因此选择整轮持 `Ctrl` 并在 `finally`、失焦、异常、中断和传奇强入结束后统一配对释放。

### Decision 2: 按需常驻预热 Worker 进程（复用 `bag.auto-stash` 通道）
- **选择**：为 `bag_auto_stash_template.py` 新增 `--mode worker` 运行模式，通过现有 `SmartChildProxy` 的 `stdin: 'pipe'` 与 `stdout` NDJSON `EVENT ` 协议通信（`host.py` 已完整支持 `bag.auto-stash` 白名单与 `stdin: 'pipe'`，无需新增高权限操作 ID）：
  - 主进程新增 `electron/modules/bag/stashWorker.js` 管理常驻 Worker 生命周期；
  - 仅在 `moduleEnabled || allflameReceiverEnabled` 开启时懒启动并预热（Worker 内部在启动后加载输入与 `mss`/`numpy`/空格权重，模块顶层 `import` 仍零重依赖）；
  - 启动单轮入库时写入/发送 `{"cmd": "run-stash", "runId": "...", "config": {...}}`；紧急停止或用户停止时先发送 `{"cmd": "cancel", "runId": "..."}`，若 `150ms` 内未收到停止确认则直接强杀子进程并清理输入锁，下次触发时按需重建；
  - 当两个入库开关全部关闭或应用退出时立即销毁 Worker。
- **替代方案**：每次入库继续冷启动子进程。由于接入 `numpy` + `slot_highlight_classifier` 会增加 `200～400ms` 冷启动耗时，冷启动会显著抵消小包入库的加速收益，故采用“仅启用时常驻、关闭即销毁”的折中方案。

### Decision 3: 开局截屏空格预筛与游标避让（Cursor Parking）
- **选择**：在 `adaptive` 模式下，原生 12×5 背包扫描开始前：
  1. 先检测当前鼠标是否位于原生背包网格矩形内；若是，短暂移至背包区域外的安全停靠点（复用 `junfeng_highlight_pickup.py` 的安全停靠思路，等待约 `16～25ms` 让悬停物品浮窗消失），避免浮窗遮挡 3～8 个背包格导致误判；
  2. 调用已有 `_capture_inventory_grid` + `classify_empty_slots(..., empty_threshold=0.98, order="column-major")` 一次性识别高置信度空格；
  3. 仅跳过原生 12×5 中确认空格（且排除格仍按布局规则跳过、不计入空格统计）；额外背包列不受模型覆盖，继续走自适应扫描；
  4. 截屏或推理异常时自动降级到无预筛扫描，不中断入库。
- **替代方案**：对每一格单独做像素方差阈值判空。PoE 背包背景存在光影、蓝/红底色与边框干扰，已有 CNN 模型在多分辨率与亮度下泛化远优于手工像素阈值，且常驻预热后单次 60 格批量推理仅需 `~10～20ms`。

### Decision 4: 事件驱动剪贴板确认 + AIMD 机型自适应调速 + 本机画像
- **选择**：
  - **剪贴板事件驱动**：在 Windows 下 `GetClipboardSequenceNumber()` 可用时，复制前**不再**调用 `pyperclip.paste()`，仅记录 `before_seq`；发送 `Ctrl+C` 后以 `1.5ms` 步进轮询 `GetClipboardSequenceNumber()`，序号一变化立即调用一次 `pyperclip.paste()` 并计算本格 `copy_latency_ms`；轮询上限动态设为 `clamp(3 * ema_copy_ms + 30ms, 55ms, max(120ms, clipboardConfirmMs * 4))`。若序列号 API 不可用，则退回原有文本对比逻辑。
  - **AIMD 悬停调速控制器（`AdaptiveSpeedController`）**：
    - 维护动态 `move_delay_ms`（范围 `[6ms, max(operationDelayMs, 80ms)]`）、`success_streak` 与 `ema_copy_ms`；
    - **异常退避（乘法抬升）**：当视觉预筛判定非空的格子首试 `Ctrl+C` 超时无响应、或复制结果疑似未刷新悬停（与上一格完全相同且为不可堆叠装备/含唯一词缀指纹）、或极速直点尾帧复核检测到残余非空格时，立即执行 `move_delay_ms = min(max_delay, move_delay_ms * 1.35 + 4.0)`、重置 `success_streak = 0`，并对当前格（或直点残余格）执行受控重试；
    - **稳定探底（加法递减）**：连续 `8` 格零重试且 `copy_latency_ms <= 25ms` 时，执行 `move_delay_ms = max(min_delay, move_delay_ms - 2.0)`，逐步逼近当前帧率的 1～2 帧极限。
  - **本机速度画像持久化**：
    - 按 `environmentKey`（由物理屏幕分辨率、DPI 缩放与游戏客户端宽高构成的无隐私哈希键）将学习结果保存在 `userData/bag-speed-profiles.json`（只保存 `stableMoveDelayMs`、`emaCopyMs`、`sampleRuns`、`updatedAt`，不含账号/路径）；
    - 新一轮 `adaptive` 入库从 `clamp(stableMoveDelayMs * 1.15, min_delay, max_delay)` 起跑；无画像时从 `min(operationDelayMs, 24ms)` 起跑；
    - 背包页面提供速度模式切换（`自适应极限` / `固定时序`）、当前环境实测基线摘要与“重置测速画像”按钮。
- **替代方案**：按 CPU 核数/内存分高/中/低三档静态预设。静态硬件信息无法反映游戏锁帧、全屏/窗口化、藏身处特效卡顿等真实帧率瓶颈，AIMD 闭环 + 在线画像更能贴合每台机器的实时状态。

### Decision 5: PoE 服务端防踢线速率保护
- **选择**：在 `adaptive` 模式所有入库点击路径中强制串联 `TransferRateLimiter`：
  - 最小连续点击间隔 `MIN_CLICK_INTERVAL_MS = 28ms`；
  - 滑动窗口令牌桶：突发容量 `18` 次点击，持续补充速率 `26` 次/秒（满包 60 个 1×1 物品理论最快约 `2.1～2.3s`，既远快于当前 `10.5s`，又留足安全余量避免触发 PoE 服务端“操作过于频繁”踢线）；
  - 限流等待按 `<= 10ms` 分片睡眠并检查 `is_running` 与 `is_game_foreground()`，确保失焦或急停时即时中止。

### Decision 6: 无识别依赖极速直点路径与单次尾帧复核
- **选择**：在每轮入库启动时由主进程冻结 `statistics_collection_active = Boolean(mapTracker?.isStashCollectionActive?.())`（读取 `!stopping && settings.enabled && !settings.paused && settings.enhancements.loot`）。Python 侧判定进入直点路径的充分必要条件为：
  - `speed_mode == "adaptive"`
  - 原生 12×5 空格模型预筛成功（`mode == "model"`）
  - 无任何已启用的黑名单规则
  - `force_unique_stash == False`
  - `statistics_collection_active == False`
- **执行流程**：
  1. 对原生 12×5 预筛出的非空且未排除格，保持 `Ctrl` 按下，跳过 `Ctrl+C`，按 `AIMD move_delay` + `TransferRateLimiter` 直接执行 `Ctrl+左键`；
  2. 首轮点击结束后，将鼠标停靠至背包外安全位置，等待一次短画面稳定（`max(55ms, stash_settle_ms * 3)`），再截屏执行一次尾帧空格分类；
  3. 计算 `residual = 尾帧非空格 ∩ 首轮已点击格`：
     - 若 `residual` 为空：直点成功完成，正常更新统计与速度画像；
     - 若 `residual` 非空：触发 AIMD 乘法退避（防止下轮继续过快），并以退避后的更慢悬停等待对 `residual` 执行**至多一轮**补点；补点结束后直接收尾，不再循环重试（防止当前仓库页拒绝接收某些物品时陷入反复点击）。
  4. 若启用了额外背包且未提前结束，额外背包列继续走事件驱动复制路径。

## Risks / Trade-offs

- **[Risk] 鼠标恰好悬停在背包内导致开局/尾帧截屏被物品浮窗遮挡，把浮窗误判为非空或把下方物品误判为空** → **Mitigation**: 截屏前检查当前指针坐标，若落入背包矩形或紧邻边界则先停靠至背包外安全坐标并短暂等待浮窗消失；若无法安全停靠或模型分类异常则自动回退逐格扫描。
- **[Risk] 极速直点遇到不接受该物品的仓库页（例如把装备点向通货页），尾帧复核会将其视为残余格触发一次补点并引起 AIMD 轻微退避** → **Mitigation**: 严格限制尾帧补点最多执行 1 轮，且仅在连续大比例残留或异常时显著拉升持久画像，避免单件受限物品把本机画像永久拖慢。
- **[Risk] 常驻预热 Worker 在高权限 Host 断开或脚本异常后残留僵死状态** → **Mitigation**: `stashWorker.js` 维护 `runId` 关联与启动/停止超时看门狗；任何进程退出、管道断裂或停止超时都会立即清理会话状态与自动化互斥锁，并在下一轮触发时透明重建 Worker。
- **[Risk] 整轮持有 `Ctrl` 期间用户物理按放键盘可能造成系统 `Ctrl` 状态丢失** → **Mitigation**: 每次 `Ctrl+左键` 按下前强制调用 `GetAsyncKeyState(VK_CONTROL)` 核验，若未按下则绝不发送左键，尝试恢复一次或安全停止并报告 `transfer-unconfirmed`。
- **[Risk] 极高配机器在网络高延迟时触发服务端操作过快提示** → **Mitigation**: 通过令牌桶持续速率上限（26 次/秒）和最小点击间隔（28ms）兜底，同时保留 `fixed` 固定时序切换开关让特殊网络环境用户可一键切回固定节奏。

## Migration Plan

1. **配置平滑迁移**：`normalizeBagSettings` 为缺失 `speedMode` 的旧 `bagSettings` 自动补齐默认值 `'adaptive'`；不改动全局 `operationDelayMs` 和 `fixedTiming` 字段结构，旧版本配置与导入导出完全向后兼容。
2. **安全回退**：用户可在背包页随时将入库速度切换为 `固定时序（fixed）`，立即恢复原有逐格固定时序行为；若常驻 Worker 启动失败，主进程可自动降级到一次性子进程执行以保证功能可用。
3. **测试与校验门禁**：实现完成后执行受影响的 `node --test` 单测（含新增自适应控制器、限流器、直点尾帧复核、常驻 Worker 协议测试）、`npm run test:unit`、Python 链路回归测试与 Vite 转换检查，以及 `openspec validate --strict`。
