# pob-quick-launch Specification

## Purpose

为流放之路一代玩家在角色导出页面提供 PoB / PoeCharm 快速启动入口，单目录同时兼容 PoeCharm 中文整合版、英文原版 PoB Portable 以及英文原版官方安装版（Setup.exe），允许关联本地已有安装、独立安装或补装组件、在便携版上安全更新并保留用户构筑与设置，同时与构筑诊断本地引擎共享目录解析真相源。

## Requirements

### Requirement: 共享目录布局解析与多形态识别
系统 SHALL 通过共享布局解析模块统一驱动启动器与构筑诊断本地引擎，兼容以下 4 种目录结构并消除两者状态分裂：
1. 标准 PoeCharm 整合目录（`<root>/PoeCharm3.exe` + `<root>/PathOfBuildingCommunity-Portable/`）；
2. 变体子目录 / 单层嵌套目录或根目录平铺整合目录（`<root>/PathOfBuilding*/` 或 `<root>/PoeCharm3.exe` 与 `Path of Building.exe` 同级）；
3. 纯英文原版 PoB Portable 根目录（无 `PoeCharm3.exe`，含 `Path of Building.exe`、`Launch.lua`、`lua51.dll`）；
4. 英文原版官方安装版（Setup.exe，支持 `%APPDATA%\Path of Building Community\`、`%LOCALAPPDATA%\Programs\Path of Building Community\`、`Program Files\Path of Building Community\` 等路径，兼容可执行程序与脚本数据分离存放及 `Documents\Path of Building\Builds` 存档目录）。

#### Scenario: 本地安装关联与版本兜底
- **WHEN** 用户关联已有 PoB / PoeCharm 目录且缺少 `.pob-launcher/versions.json`
- **THEN** 系统分别检测 PoeCharm 与 PoB 状态及安装形态（便携版 / 官方安装版），并尝试只读解析 `<pobDataDir>/manifest.xml` 获取 PoB 版本号

#### Scenario: 默认官方安装版探测与清空保护
- **WHEN** 用户从未配置过目录且未主动清空时，本机存在默认官方安装版 PoB
- **THEN** 系统可自动探测并关联该目录；一旦用户点击清空目录，仅解除关联且后续重启不得擅自自动填回，均不删除安装文件

### Requirement: 双模式安装、补装与更新保护
系统 SHALL 根据当前目录状态从固定官方来源安装、补装或更新便携版组件，并严格保护官方安装版目录不被便携版压缩包误覆盖。

#### Scenario: 空目录双选择安装
- **WHEN** 目录为空且用户执行安装
- **THEN** 默认安装中文版（PoeCharm + PoB Portable），同时提供「仅装英文 PoB」入口将 PoB Portable 安装到所选根目录

#### Scenario: 仅装 PoeCharm 时补装 PoB
- **WHEN** 所选目录已安装 PoeCharm 但缺少 PoB
- **THEN** 按钮显示为「补装 PoB」，点击仅下载补齐 PoB Portable 到 `<root>/PathOfBuildingCommunity-Portable/`，绝不覆盖已有 PoeCharm

#### Scenario: 纯英文便携版独立更新
- **WHEN** 所选目录为纯英文 PoB Portable（根目录或子目录）
- **THEN** 点击更新仅更新 PoB Portable 并严格校验路径越界，保留用户 `Builds/`、`Settings.*`、`*.ini`、`*.conf`

#### Scenario: 官方安装版覆盖保护
- **WHEN** 所选目录识别为官方安装版（Setup.exe）
- **THEN** 禁止使用便携版压缩包覆盖安装或更新并提示使用 PoB 内置更新，但启动、本地构筑诊断与本地存档完全可用

#### Scenario: 匿名 API 配额耗尽
- **WHEN** GitHub 匿名 API 配额耗尽但官方提交订阅和发布页面可访问
- **THEN** 系统仍可查询 PoeCharm 最新 main 提交及 PoB 最新稳定 Portable 版本，不要求用户配置 Token，下载来源仍为官方仓库

#### Scenario: 故障恢复和数据保留
- **WHEN** 下载、解压、替换失败或操作中断
- **THEN** 旧安装保持可用或在下次访问时恢复，BD、设置及用户新增文件保留，错误明确展示

#### Scenario: 非法归档
- **WHEN** 归档包含越界路径或链接
- **THEN** 拒绝归档，不写入目标目录以外位置

### Requirement: 互斥与中/英文双启动
系统 SHALL 禁止管理操作期间切换目录或重复操作，运行中的程序不允许更新，不强制终止进程；`start` 支持 `'auto' | 'charm' | 'pob'` 启动目标并向后兼容无参调用。

#### Scenario: 双版本均已安装
- **WHEN** 目录同时包含 PoeCharm 与 PoB
- **THEN** 界面提供「启动中文版」（`PoeCharm3.exe`，工作目录为根目录）与「启动英文原版」（`Path of Building.exe`，工作目录为 PoB 所在目录）双启动入口

#### Scenario: 仅安装英文原版 PoB
- **WHEN** 目录仅包含英文原版 PoB（便携版或官方安装版）
- **THEN** 点击「启动」直接启动 `Path of Building.exe`，且构筑诊断本地引擎与本地存档立即可用

#### Scenario: 程序运行中与启动失败
- **WHEN** 用户尝试更新运行中的目标安装，或操作系统拒绝启动
- **THEN** 更新被阻止且现有进程继续运行；启动失败返回可见中文错误

### Requirement: 阶段进度与停止
系统 SHALL 分别报告下载、校验、解压的真实阶段进度及处理量；未知总量使用动态进度。安装或更新期间对应按钮 SHALL 变为停止，其他操作及目录编辑禁用。

### Requirement: 异常结果与通信恢复
系统 SHALL 隔离状态通知错误，保存脱敏阶段诊断，区分业务失败、取消和通信失败。

### Requirement: 页面统一名称
系统 SHALL 将功能入口、模块管理名称及页面主标题统一显示为“POB”。
