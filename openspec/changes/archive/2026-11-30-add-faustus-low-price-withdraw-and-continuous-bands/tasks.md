# Tasks

## 1. 定价与配置模型升级（v2、自动取出与连续分段）

- [x] 1.1 更新 `src/utils/faustusPricing.js` 与 `src/utils/faustusConfig.js`：升级 `FAUSTUS_CONFIG_VERSION` 至 `2`，新增 `autoWithdraw` 配置归一化/校验/快照输出，改为连续无缝分段模型（按起始价自动升序排序、中间段自动衔接、末段可选独立单位封顶）、`retainPercent` 按原价保留比例计算及 v1→v2 无损幂等迁移，并补充 `withdrawn` / `withdraw_inventory_full` 原因码文案；运行 `node --test test/stashAndTrade.2.suite.test.js` 验证定价、校验、迁移与快照测试全部通过。
- [x] 1.2 清理已废弃的 `src/utils/faustusBandReorder.js` 及 `test/stashAndTrade.1.suite.test.js` 中对手动拖拽排序工具的旧测试（并在相关测试文件中补充自动升序排序验证）；运行 `node --test test/stashAndTrade.1.suite.test.js` 验证通过。

## 2. 前端状态管理与浮士德页面交互

- [x] 2.1 更新 `shared/faustusStages.js` 与 `src/domains/faustus/faustusStore.js`：增加 `withdrawing` 运行阶段标签，移除手动拖拽事务方法，支持低价自动取出配置更新、新建默认 `retainPercent: '90'` 分段及提交后自动按起始价升序重排。
- [x] 2.2 更新 `src/domains/faustus/FaustusView.vue`：在基础配置新增可选的「低价自动取出」步骤（开关、阈值输入、混沌石/神圣石单位选择及清晰 `旧价 ≤ 阈值` 说明）；在价格分段卡片改为连续无缝展示（移除拖拽抓手、中间段只读显示自动衔接上限、末段保留可选独立单位封顶、输入改为 `按原价 | 数值 | %` 并实时显示等效折数与示例，阈值覆盖分段时展示非阻断提示）；运行 Vite 构建（`npm run build`）验证组件模板与样式无语法或编译错误。

## 3. Electron 主进程与 Python 自动化取出脚本

- [x] 3.1 更新 `electron/modules/faustus/manager.js`：在事件原因码白名单 `REASON_CODES` 中加入 `withdrawn` 与 `withdraw_inventory_full`，并在 `test/stashAndTrade.2.suite.test.js` 验证事件脱敏与白名单透传通过。
- [x] 3.2 更新 `src/assets/scripts/faustus_market_repricing.py`：同步支持 v2 配置（`autoWithdraw`、连续跨单位分段、末段独立单位封顶、`retainPercent` 并向下兼容旧 `discountPercent`）；实现低价优先判定（`old_chaos <= threshold_chaos`）、安全关闭价格窗口后 `Ctrl + 左键` 取出与原地 `Ctrl + C` 移出验证、背包空间不足时按物品占位尺寸 `(width, height)` 剪枝及纯清仓模式 `1×1` 满包提前结束；在 `test/faustus_automation_py_test.py` 补充全路径单元测试并运行 Python 测试与 `node --test test/stashAndTradeSlow.suite.test.js` 验证通过。

## 4. 综合验收与规范校验

- [x] 4.1 运行 `openspec validate "add-faustus-low-price-withdraw-and-continuous-bands" --strict` 与 `npm run test:unit`，确认所有单元测试和 OpenSpec 严格校验全部通过，无回归问题。

## Workflow follow-up

- 实施验收通过后，可执行 `openspec-archive-change` 将变更归档并同步至主规范 `openspec/specs/faustus-market-repricing/spec.md`。
