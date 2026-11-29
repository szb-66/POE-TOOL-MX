# Tasks

## 1. 背包速度模式、画像存储与前置资格协议

- [x] 1.1 在 `src/utils/bagConfig.js`、`src/stores/bag.js` 和 `src/utils/bagService.js` 中新增 `speedMode`（默认 `'adaptive'`，可选 `'fixed'`）的规范化、持久化迁移与运行时配置同步，并补充纯逻辑单元测试验证旧配置补齐、模式切换与非法值回退通过 `node --test test/bagAutoStash.test.js`
- [x] 1.2 新增 `electron/modules/bag/speedProfileStore.js` 实现按显示与窗口环境键（无账号/路径隐私字段）持久化、EMA 合并与重置本机自适应速度画像，并编写单元测试验证读写、环境隔离、坏文件恢复与重置行为通过 `node --test`
- [x] 1.3 在 `electron/modules/mapTracker/service.js` 暴露只读方法 `isStashCollectionActive()` 并在 `electron/modules/ipc/bag.js` 冻结每轮入库快照时注入 `speed_mode`、`adaptive_profile`、`empty_slot_model` 与 `statistics_collection_active`，补充单测验证黑名单/传奇强入/入库统计三种约束下的资格判定通过 `node --test`

## 2. Python 输入层去重、事件驱动剪贴板与防踢线自适应引擎

- [x] 2.1 在 `src/assets/scripts/bag_auto_stash_template.py` 实现整轮持续持有 `Ctrl` 会话管理与 Windows 原生 `SendInput` 键鼠输入封装（保留每格前台与 `GetAsyncKeyState(VK_CONTROL)` 校验、传奇强入 `Ctrl+Shift` 兼容及异常配对释放），并通过 Python 单元模拟测试验证零重复 `Ctrl` 按放、失焦立即释放与 `Ctrl` 失效禁止左键
- [x] 2.2 在 `src/assets/scripts/bag_auto_stash_template.py` 实现 `GetClipboardSequenceNumber()` 事件驱动轮询（序列号未变不调用 `pyperclip.paste()`）、`AdaptiveSpeedController`（AIMD 乘法退避 + 连续稳定加法探底 + 画像汇总输出）与 `TransferRateLimiter`（最小点击间隔与令牌桶防踢线护栏），并补充单元行为测试验证快机提前返回、慢机自动退避、限流峰值上限与中断实时响应
- [x] 2.3 在 `src/assets/scripts/bag_auto_stash_template.py` 的 `run_stash` 接入开局游标安全停靠 + `slot_highlight_classifier` 原生 12×5 空格预筛与模型异常无缝回退，同时保持模块顶层 import 零 `cv2`/`mss`/`numpy`/`pynput` 加载，并通过 `node --test test/bagPerformanceAndLegacySeason.test.js` 验证

## 3. 无识别依赖极速直点路径与尾帧复核

- [x] 3.1 在 `src/assets/scripts/bag_auto_stash_template.py` 实现极速直点执行路径（严格校验全部 5 项前置条件）及首轮结束后的游标停靠、尾帧截屏复核、AIMD 退避与至多一轮受限补点，并兼容额外背包列继续走事件驱动复制路径
- [x] 3.2 补充极速直点与尾帧复核纯逻辑/模拟测试，验证条件满足时跳过 `Ctrl+C`、存在黑名单/传奇强入/活跃统计时禁止直点、残余格至多补点一次且不因受限仓库页死循环点击，通过 `node --test`

## 4. 按需常驻预热入库 Worker 与主进程编排

- [x] 4.1 为 `src/assets/scripts/bag_auto_stash_template.py` 新增 `--mode worker` NDJSON 管道循环（启动后预加载输入与空格分类权重，按 `runId` 执行 `run-stash`/`cancel`/`shutdown`），并在 `electron/modules/bag/stashWorker.js` 实现常驻 Worker 的按需拉起、超时看门狗、紧急停止强杀回退与意外退出自动恢复
- [x] 4.2 在 `electron/modules/ipc/bag.js`、`electron/preload.cjs`、`src/api/electron.js` 集成常驻 Worker 生命周期（模块启用时预热、双开关全关或应用退出时销毁）、本机速度画像读写/重置 IPC 及自动入库完成后的画像更新，并补充主进程协议与生命周期单元测试验证模块关闭无残留进程与失败降级通过 `node --test`

## 5. 前端背包页面速度模式与画像控制

- [x] 5.1 在 `src/domains/bag/BagView.vue` 的“入库”页签新增背包入库速度模式切换（自适应极限 / 固定时序）、当前环境实测基线摘要展示及“重置测速画像”操作，使用现有 Element Plus / 领域样式约定并验证 `npx vite` / 开发构建转换无报错
- [x] 5.2 确认全局设置页（`src/domains/settings/SettingsView.vue`）与 `src/utils/operationDelay.js` 不新增已废弃的全局自适应字段，且相关既有 `operationDelay` 单元测试全部通过

## 6. 跨链路集成验证

- [x] 6.1 运行 `npm run test:unit` 及受影响的 Python 自动化链路测试，确认全部背包入库、仓库取件、君锋镇、地图追踪入库统计和全局时序回归测试通过
- [x] 6.2 运行 `openspec validate accelerate-bag-auto-stash-adaptive --strict` 与仓库静态检查，确认规范、设计与实现行为完全一致

## Workflow follow-up

- 在实现并完成人工实机验收（高帧率/低帧率场景与黑名单/统计/直点场景验证）后，归档该 OpenSpec 变更并核验主规范合并结果。
