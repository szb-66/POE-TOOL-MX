# Spec Delta

## MODIFIED Requirements

### Requirement: 完整自动化时序协议
系统 MUST 将 `operationDelayMs` 和 `fixedTiming` 作为不可拆分的全局自动化时序传递给每条受支持的游戏输入链路，并在 Python 边界使用对应的 `operation_delay_ms` 和 `fixed_timing`；全局协议 MUST NOT 包含已废弃的全局自适应字段（`adaptiveTiming`、`adaptiveTimeoutMs`、`timing_mode`、`adaptive_timeout_ms`）。除背包自动入库在其自身 `adaptive` 速度模式下运行的模块级事件驱动与机型自适应调速外，其余受支持自动化链路及背包入库 `fixed` 模式 MUST 严格按全局固定时序完整等待。

#### Scenario: 物理输入时序
- **WHEN** 自动化按下修饰键、普通按键或鼠标按钮，或者释放输入状态
- **THEN** 系统始终分别使用 `modifierSettleMs`、`keyHoldMs`、`buttonHoldMs` 和 `releaseSettleMs`（或背包入库 `adaptive` 模式下受其约束的物理输入时序）
- **AND** 结果等待不得忽略物理输入安全边界

#### Scenario: 固定结果等待
- **WHEN** 除背包入库 `adaptive` 模式外的受支持自动化或背包入库 `fixed` 模式等待剪贴板、画面、仓库页签或存仓结果
- **THEN** 系统分别完整等待 `clipboardConfirmMs`、`patchVerifyMs`、`stashTabSettleMs` 或 `stashSettleMs`
- **AND** 即使结果提前出现，也不在对应固定等待结束前继续下一项动作

#### Scenario: 背包入库模块级自适应例外
- **WHEN** 背包自动入库处于自身 `adaptive` 速度模式
- **THEN** 系统允许该模块以全局 `operationDelayMs` 与 `fixedTiming` 为参考上界和回退基准，执行剪贴板序列号事件驱动确认与 AIMD 悬停调速，且不修改全局设置中的 `operationDelayMs` 或引入全局自适应字段

#### Scenario: 自适应结果等待
- **WHEN** 旧设置或旧运行时载荷请求已废弃的全局自适应结果等待字段
- **THEN** 系统忽略全局自适应模式与统一上限，其余受支持模块继续使用对应的固定结果等待且不通过全局轮询跳过固定等待

#### Scenario: 没有可靠结果信号
- **WHEN** 某个动作不存在可可靠观测的完成信号
- **THEN** 系统使用该动作对应的固定结果等待字段
- **AND** 系统不得用裸数字等待替代用户配置

#### Scenario: 跨进程时序载荷
- **WHEN** 设置、导入配置或运行时消费者构造全局自动化时序
- **THEN** 载荷包含 `operationDelayMs` 和完整 `fixedTiming`
- **AND** 全局时序载荷不包含 `adaptiveTiming`、`adaptiveTimeoutMs`、`timing_mode` 或 `adaptive_timeout_ms`
