# Proposal

## Why

当前背包自动入库按默认全局固定时序执行，单个 1×1 非空物品需要约 `170ms`（满包 60 格含进程冷启动耗时约 `10.5s`），且每格重复按放 `Ctrl`、未跳过已知空格、每次触发都冷启动 Python 进程并固定死等剪贴板响应。不同用户电脑的游戏帧率、系统输入吞吐和当前场景负载差异显著，单一固定延迟在高配机型上严重浪费时间，在低配或卡顿场景下又容易漏读漏点，因此需要一套结构去重、事件驱动与机型自适应相结合的自动入库加速体系。

## What Changes

- **结构性去重与常驻预热**：
  - 背包入库整轮持续持有 `Ctrl`（保留每格动作前的前台与 `Ctrl` 状态门禁，退出/失焦/异常时配对释放），消除单格内两次重复按放 `Ctrl` 带来的 `60ms` 浪费。
  - 在背包/永火接收舱检测启用期间按需维护常驻预热入库 Worker 进程（通过现有 `stdin` 管道接收单轮任务快照，关闭模块或退出应用时销毁），消除每次点击入库的 Python 解释器与分类模型冷启动耗时。
  - 复用现有轻量空格分类模型（`slot_highlight_classifier`）在入库开局对原生 12×5 背包执行一次截屏预筛，直接跳过高置信度空格；模型不可用或推理异常时无缝回退逐格扫描。
  - 在 Windows 路径上改用原生 Win32 `SendInput` 发送键鼠输入，并仅在 `GetClipboardSequenceNumber()` 变化时读取剪贴板，避免复制前后的冗余剪贴板锁定。
- **不同机型自适应极限速度（AIMD 闭环 + 本机画像 + 防踢线护栏）**：
  - 为背包入库新增速度模式配置（默认 `adaptive` 自适应极限模式，支持切回 `fixed` 严格固定时序模式），并允许一键重置已学习的本机速度画像。
  - 在 `adaptive` 模式下，以 `GetClipboardSequenceNumber()` 1～2ms 高精度轮询替代固定 `clipboardConfirmMs` 死等；对鼠标悬停稳定等待采用 AIMD（连续稳定慢探底、异常信号乘法快退避）闭环实时追踪当前帧率极限。
  - 按显示/窗口环境（分辨率、缩放比、客户端窗口尺寸）在本地持久化实测稳定基线画像，下次入库直接从安全基线起跑；并内置 PoE 服务端防踢线速率保护（最小单格点击节拍与滑动窗口令牌桶），避免极高配机型触发“操作过于频繁”断线。
- **无识别依赖时的极速直点路径（Direct-Click Fast Path）**：
  - 当处于 `adaptive` 模式、空格视觉预筛成功、无启用黑名单规则、未开启传奇强入且地图追踪入库采集未活跃时，跳过 `Ctrl+C` 剪贴板链路，按限流节拍直接对预筛非空格执行 `Ctrl+左键`。
  - 直点完成后执行一次尾帧截屏复核：若检测到残余非空格，触发 AIMD 退避并最多补扫一轮（避免对仓库页类型拒绝的物品无限重试）；任一前提不满足时自动走“复制识别 + 事件驱动自适应”路径。
- **规范边界同步更新**：
  - 修订背包自动入库、共享物品转移安全与自动化操作延迟三份规范，明确背包入库专用自适应引擎与极速直点路径的适用边界，同时保持全局 `operationDelayMs` / `fixedTiming` 协议与其他自动化模块（做装、洗图、取件、配方等）的行为不变。

## Capabilities

### New Capabilities
<!-- 本变更全部落在既有背包入库、共享转移安全与时序边界规范之内，不新增顶层独立 capability。 -->

### Modified Capabilities
- `bag-auto-stash`: 新增背包入库速度模式（`adaptive` / `fixed`）、整轮持续持有 `Ctrl`、常驻预热 Worker 生命周期、开局截屏空格预筛、剪贴板事件驱动轮询、AIMD 机型自适应与本机画像持久化、PoE 防踢线速率护栏，以及无黑名单/无统计/无传奇强入条件下的极速直点与尾帧复核路径。
- `shared-item-transfer-safety`: 扩展统一输入安全边界以允许背包入库整轮持续持有 `Ctrl`；在保持普通仓库取件、君锋镇取件及需识别入库路径的点击前剪贴板判空契约不变的前提下，为满足全部前置条件的背包入库定义受控的极速直点与单次尾帧复核例外。
- `automation-operation-delay`: 明确全局 `operationDelayMs` 与 `fixedTiming` 继续作为全局唯一固定时序协议供全部模块使用，同时允许 `bag-auto-stash` 在其模块自身自适应模式下以全局时序为基准上限和固定模式回退值运行事件驱动与 AIMD 调速，不在全局设置中恢复已废弃的 `adaptiveTiming`/`adaptiveTimeoutMs`。

## Impact

- **Python 自动化脚本**：`src/assets/scripts/bag_auto_stash_template.py`（新增常驻 worker 协议、Win32 `SendInput` 封装、长按 `Ctrl`、空格预筛、事件驱动剪贴板轮询、AIMD 控制器、令牌桶限流与直点尾帧复核）。
- **Electron 主进程**：`electron/modules/ipc/bag.js`、`electron/modules/bag/`（新增常驻 worker 生命周期与本机速度画像持久化、注入 `mapTracker` 入库采集活跃状态与空格模型路径）、`electron/modules/mapTracker/service.js`（暴露 `isStashCollectionActive()` 只读判断）。
- **前端配置与 UI**：`src/utils/bagConfig.js`、`src/stores/bag.js`、`src/utils/bagService.js`、`src/domains/bag/BagView.vue`（背包入库速度模式切换、当前本机学习基线展示与重置画像操作）。
- **测试与校验**：更新与新增 `test/bagAutoStash.test.js`、`test/bagPerformanceAndLegacySeason.test.js` 及新增自适应控制器/限流器/直点复核纯逻辑单元测试，确保前台安全门禁、黑名单、统计准确性与模块导入惰性加载约束全部通过。
