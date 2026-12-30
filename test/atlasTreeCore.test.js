import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  ATLAS_URL_CURRENT_VERSION,
  BUDGET_PRESETS,
  MAIN_STRATEGIES,
  SECONDARY_MODULES,
  START_NODE_ID,
  analyzeAtlasRisks,
  buildAtlasGraph,
  cleanRichText,
  decodeAtlasTreeUrl,
  encodeAtlasTreeUrl,
  ensureConnectedAdd,
  extractRichTextTerms,
  findShortestPath,
  getAllVariantNodes,
  getNodeDisplayText,
  getNodeSelectedVariantShortLabel,
  getOrbitAngle,
  getVariantEffectSummary,
  isConnectedToStart,
  pruneDisconnectedNodes,
  searchAtlasNodes,
  solveAtlasPlan,
  solveWeightedAtlasPlan,
  summarizeAtlasStats,
  toggleAtlasNode,
} from "../src/utils/atlasTree/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");
const SNAPSHOT_PATH = path.join(ROOT_DIR, "src", "assets", "data", "atlas-tree-3.30.json");
const SPRITE_DIR = path.join(ROOT_DIR, "src", "assets", "images", "atlas-tree");
const NOTICES_PATH = path.join(ROOT_DIR, "THIRD_PARTY_NOTICES.md");

const snapshotRawText = fs.readFileSync(SNAPSHOT_PATH, "utf8");
const snapshot = JSON.parse(snapshotRawText);
const graph = buildAtlasGraph(snapshot);

test("3.30 离线快照完整性、精确坐标、机制聚类与本地雪碧图校验", () => {
  // 1119 节点（含 root）、969 可点选、149 mastery、18 基石、215 大点、33 变体、2 对跳跃点、150 总点
  assert.equal(Object.keys(snapshot.nodes).length, 1119);
  assert.equal(graph.startNodeId, START_NODE_ID);
  assert.equal(graph.totalPoints, 150);
  assert.equal(graph.allocatableIds.length, 969);
  assert.equal(graph.masteryIds.length, 149);
  assert.equal(graph.keystoneIds.length, 18);
  assert.equal(graph.notableIds.length, 215);
  assert.equal(graph.variantIds.length, 33);
  assert.equal(graph.wormholeIds.length, 4);
  assert.equal(graph.wormholePairs.length, 2);
  assert.equal(graph.edges.length, 1052); // 不含 root->29045 的无向边（含则为 1053）
  assert.equal(graph.categories.size, 38);

  // 全部 969 个可点选节点坐标无 NaN 且 100% 归属到 38 个官方机制类目
  for (const id of graph.allocatableIds) {
    const node = graph.getNode(id);
    assert.ok(node, `节点 ${id} 存在`);
    assert.ok(Number.isFinite(node.x) && Number.isFinite(node.y), `节点 ${id} 坐标合法`);
    assert.ok(graph.categories.has(node.categoryId), `节点 ${id} 已归属至有效机制类目`);
  }

  // 边类型应同时覆盖 straight / arc / wormhole
  const edgeKinds = new Set(graph.edges.map((e) => e.kind));
  assert.ok(edgeKinds.has("straight"));
  assert.ok(edgeKinds.has("arc"));
  assert.ok(edgeKinds.has("wormhole"));

  // 校验 GGG 16/40 轨道非均匀角度表（45° 对角位）
  assert.ok(Math.abs(getOrbitAngle(2, 16) - (45 * Math.PI) / 180) < 1e-12);
  assert.ok(Math.abs(getOrbitAngle(5, 40) - (45 * Math.PI) / 180) < 1e-12);
  assert.ok(Math.abs(getOrbitAngle(15, 40) - (135 * Math.PI) / 180) < 1e-12);

  // 零外链 CDN 残留
  assert.equal(/poecdn\.game\.qq\.com|web\.poecdn\.com/i.test(snapshotRawText), false);

  // 校验全部引用的本地雪碧图文件存在且体积非空
  const uniqueSpriteFiles = new Set(Object.values(snapshot.sprites).map((s) => s.file));
  assert.equal(uniqueSpriteFiles.size, 9);
  let totalSpriteBytes = 0;
  for (const file of uniqueSpriteFiles) {
    const fullPath = path.join(SPRITE_DIR, file);
    assert.ok(fs.existsSync(fullPath), `缺少雪碧图文件: ${file}`);
    const stat = fs.statSync(fullPath);
    assert.ok(stat.size > 1024, `雪碧图文件过小: ${file}`);
    totalSpriteBytes += stat.size;
  }
  assert.ok(totalSpriteBytes > 1_000_000 && totalSpriteBytes < 3_000_000);

  // THIRD_PARTY_NOTICES.md 包含异界天赋树权利声明
  const notices = fs.readFileSync(NOTICES_PATH, "utf8");
  assert.match(notices, /Grinding Gear Games/);
  assert.match(notices, /atlas-tree-3\.30\.json/);
});

test("富文本清洗、双语展示文本与搜索功能校验", () => {
  assert.equal(cleanRichText("地图中找到的[Thread|丝线]数量提高 4%"), "地图中找到的丝线数量提高 4%");
  assert.equal(
    cleanRichText("地图中有 +25% [SurpassChance|溢出几率]包含一个保险箱"),
    "地图中有 +25% 溢出几率包含一个保险箱"
  );
  assert.equal(cleanRichText("contain a [Mirage]"), "contain a Mirage");

  const terms = extractRichTextTerms("地图中的[Thread|丝线]有 +35% [SurpassChance|溢出几率]");
  assert.deepEqual(terms, [
    { term: "Thread", label: "丝线" },
    { term: "SurpassChance", label: "溢出几率" },
  ]);

  const variantNode = graph.getNode("7788"); // 卡古兰情谊
  const displayZh = getNodeDisplayText(variantNode, "zh", 131);
  assert.equal(displayZh.name, "卡古兰情谊");
  assert.match(displayZh.selectedEffect.stats[0], /图金/);

  const displayEn = getNodeDisplayText(variantNode, "en", 131);
  assert.equal(displayEn.name, "Kalguuran Companionship");
  assert.match(displayEn.selectedEffect.stats[0], /Tujen/);

  // 中英文搜索都能命中核心节点与变体子项
  const zhSearch = searchAtlasNodes(graph, "毁灭游戏", "zh");
  assert.ok(zhSearch.some((r) => r.id === "34384"));
  const enSearch = searchAtlasNodes(graph, "Destructive Play", "en");
  assert.ok(enSearch.some((r) => r.id === "34384"));
  const variantSearch = searchAtlasNodes(graph, "图金", "zh");
  assert.ok(variantSearch.some((r) => r.id === "7788"));

  // 全部 33 个变体大点暴露完整子项
  const allVariants = getAllVariantNodes(graph, "zh");
  assert.equal(allVariants.length, 33);
  for (const v of allVariants) {
    assert.ok(v.options.length >= 2, `变体 ${v.nodeId} 应至少有 2 个可选子项`);
  }

  // 多选变体摘要与画布短标签：树木栽培(12826) -> 原始根须(13897) & 卡古兰情谊(7788) -> 图金(131)
  const harvestNode = graph.getNode("12826");
  const harvestSummaryZh = getVariantEffectSummary(harvestNode, 13897, "zh");
  assert.equal(harvestSummaryZh.label, "原始根须");
  assert.equal(harvestSummaryZh.shortLabel, "原始根须");
  assert.equal(getNodeSelectedVariantShortLabel(harvestNode, { "12826": 13897 }, "zh"), "原始根须");
  assert.equal(getNodeSelectedVariantShortLabel(harvestNode, { "12826": 13897 }, "en"), "Primal Roots");
  assert.equal(getNodeSelectedVariantShortLabel(variantNode, { "7788": 131 }, "zh"), "图金");
});

test("官方 URL 双向编解码（空树 / 普通树 / 3.30 变体 / 国服国际服容错 / 旧版节点忽略）", () => {
  // 1. 空树 round-trip（包含 29045 时编码应自动排除，生成标准 v6 空树头）
  const emptyEnc = encodeAtlasTreeUrl({ allocatedNodeIds: [START_NODE_ID], variants: {} });
  assert.equal(emptyEnc.nodeCount, 0);
  assert.equal(emptyEnc.variantCount, 0);
  assert.equal(emptyEnc.version, ATLAS_URL_CURRENT_VERSION);
  assert.equal(emptyEnc.hash, "AAAABgAAAAAA"); // 00 00 00 06 00 00 00 00 00

  const emptyDec = decodeAtlasTreeUrl(emptyEnc.cnUrl, graph);
  assert.equal(emptyDec.ok, true);
  assert.equal(emptyDec.version, 6);
  assert.deepEqual(emptyDec.allocatedNodeIds, []);
  assert.deepEqual(emptyDec.variants, {});
  assert.equal(emptyDec.isConnected, true);

  // 2. 多节点普通树 round-trip
  const normalPath = ensureConnectedAdd(graph, new Set(), "60117"); // 双重诱惑
  const normalEnc = encodeAtlasTreeUrl({
    allocatedNodeIds: [...normalPath.allocated],
    serverId: "intl",
  });
  assert.match(normalEnc.url, /^https:\/\/www\.pathofexile\.com\/fullscreen-atlas-skill-tree\//);
  const normalDec = decodeAtlasTreeUrl(normalEnc.url, graph);
  assert.equal(normalDec.ok, true);
  assert.equal(normalDec.isConnected, true);
  assert.deepEqual(
    [...normalDec.allocatedNodeIds].sort((a, b) => Number(a) - Number(b)),
    [...normalPath.allocated].sort((a, b) => Number(a) - Number(b))
  );

  // 3. 包含多个 3.30 变体大点 allocatedEffects 的树 round-trip（验证国服、国际服、带 query、纯 hash）
  let acc = new Set();
  for (const vid of ["44063", "61698", "7788"]) {
    acc = ensureConnectedAdd(graph, acc, vid).allocated;
  }
  const variantInput = {
    "44063": 20208, // 占卜宝库 -> 奥术师/工匠
    "61698": 60065, // 融合世界 -> 保险箱 +50%
    "7788": 131,    // 卡古兰情谊 -> 图金 +150%
  };
  const varEnc = encodeAtlasTreeUrl({
    allocatedNodeIds: [...acc],
    variants: variantInput,
    serverId: "cn",
  });
  assert.equal(varEnc.variantCount, 3);

  for (const candidateInput of [
    varEnc.cnUrl,
    varEnc.intlUrl,
    `${varEnc.cnUrl}?accountName=Test&characterName=Exile`,
    `https://www.pathofexile.com/atlas-skill-tree/3.30.0/${varEnc.hash}`,
    varEnc.hash,
  ]) {
    const dec = decodeAtlasTreeUrl(candidateInput, graph);
    assert.equal(dec.ok, true);
    assert.equal(dec.isConnected, true);
    assert.equal(dec.allocatedNodeIds.length, acc.size);
    assert.deepEqual(dec.variants, variantInput);
    assert.deepEqual(dec.ignoredNodeIds, []);
  }

  // 4. Version 5 与 Version 7 头部解码兼容
  const v5Enc = encodeAtlasTreeUrl({ allocatedNodeIds: [...acc], variants: variantInput, version: 5 });
  const v5Dec = decodeAtlasTreeUrl(v5Enc.hash, graph);
  assert.equal(v5Dec.ok, true);
  assert.equal(v5Dec.version, 5);
  assert.deepEqual(v5Dec.variants, variantInput);

  const v7Enc = encodeAtlasTreeUrl({ allocatedNodeIds: [...acc], variants: variantInput, version: 7 });
  const v7Dec = decodeAtlasTreeUrl(v7Enc.hash, graph);
  assert.equal(v7Dec.ok, true);
  assert.equal(v7Dec.version, 7);
  assert.deepEqual(v7Dec.variants, variantInput);

  // 5. 无效/旧赛季节点 ID 优雅忽略 + 断连检测 + 无效变体忽略
  const legacyEnc = encodeAtlasTreeUrl({
    allocatedNodeIds: ["55117", "65501", "65502", "34384"], // 65501/65502 不存在；34384 未连到起点
    variants: { "55117": 9999 }, // 非变体节点配了变体 effect
  });
  const legacyDec = decodeAtlasTreeUrl(legacyEnc.hash, graph);
  assert.equal(legacyDec.ok, true);
  assert.deepEqual(legacyDec.ignoredNodeIds, ["65501", "65502"]);
  assert.equal(legacyDec.isConnected, false);
  assert.ok(legacyDec.disconnectedNodeIds.includes("34384"));
  assert.equal(legacyDec.ignoredVariants.length, 1);
  assert.ok(legacyDec.warnings.length >= 2);
});

test("全量 23 套主玩法策略在 65 / 95 / 125 / 150 四档预算下的连通性、预算、Keystone 安全与性能 (<50ms)", () => {
  assert.equal(MAIN_STRATEGIES.length, 23);
  assert.equal(BUDGET_PRESETS.length, 4);
  const budgets = BUDGET_PRESETS.map((p) => p.points);
  assert.deepEqual(budgets, [65, 95, 125, 150]);

  const secondaryById = new Map(SECONDARY_MODULES.map((m) => [m.id, m]));

  for (const strategy of MAIN_STRATEGIES) {
    assert.ok(strategy.mapSetup && typeof strategy.mapSetup === "object", `主策略 ${strategy.id} 必须声明 mapSetup`);
    assert.ok(Array.isArray(strategy.mapSetup.threads), `主策略 ${strategy.id} 的 mapSetup.threads 必须为数组`);
    assert.ok(Array.isArray(strategy.mapSetup.extras), `主策略 ${strategy.id} 的 mapSetup.extras 必须为数组`);
    assert.ok(typeof strategy.mapSetup.influence === "string" && strategy.mapSetup.influence.length > 0);
    assert.ok(typeof strategy.mapSetup.mapHint === "string" && strategy.mapSetup.mapHint.length > 0);

    const allowedKeystones = new Set([
      ...strategy.coreNodeIds,
      ...(strategy.recommendedNodeIds || []),
      ...(strategy.optionalNodeIds || []),
    ]);
    for (const modId of strategy.defaultSecondaryIds || []) {
      const mod = secondaryById.get(modId);
      if (!mod) continue;
      for (const nid of [...mod.coreNodeIds, ...(mod.recommendedNodeIds || []), ...(mod.optionalNodeIds || [])]) {
        allowedKeystones.add(nid);
      }
    }

    for (const budget of budgets) {
      const plan = solveAtlasPlan(graph, {
        budget,
        mainStrategyId: strategy.id,
        secondaryModuleIds: strategy.defaultSecondaryIds,
      });

      assert.ok(
        plan.usedPoints > 0 && plan.usedPoints <= budget,
        `${strategy.id} @ ${budget}: 点数 ${plan.usedPoints} 应在 (0, ${budget}]`
      );
      assert.equal(
        isConnectedToStart(graph, plan.allocatedNodeIds),
        true,
        `${strategy.id} @ ${budget}: 所有已点节点必须 100% 连通起点 29045`
      );
      const maxSolveMs = process.env.CI ? 300 : 50;
      assert.ok(
        plan.solveMs < maxSolveMs,
        `${strategy.id} @ ${budget}: 单次求解耗时 ${plan.solveMs}ms 应小于 ${maxSolveMs}ms`
      );
      assert.ok(
        !plan.allocatedNodeIds.includes(START_NODE_ID),
        "输出节点列表不应包含不耗点的起点 29045"
      );

      // 不得包含未选 Keystone，且所有已点亮的变体大点都必须自动分配有效子项
      for (const id of plan.allocatedNodeIds) {
        const node = graph.getNode(id);
        if (node.isKeystone) {
          assert.ok(
            allowedKeystones.has(id),
            `${strategy.id} @ ${budget}: 不应无意点亮未选基石 ${id} (${node.name})`
          );
        }
        if (node.isVariant) {
          const eff = plan.variants[id];
          assert.ok(
            node.variantEffects.some((ef) => ef.effect === eff),
            `${strategy.id} @ ${budget}: 变体 ${id} 缺少合法 effect`
          );
        }
      }
    }
  }

  // 全部副模块（含沙海幻境、惊悸迷雾、翠绿荒林、超越、近卫、试炼迷宫、异界回忆等）单独求解也必须 100% 连通且不超预算
  for (const mod of SECONDARY_MODULES) {
    const plan = solveAtlasPlan(graph, {
      budget: 95,
      secondaryModuleIds: [mod.id],
    });
    assert.ok(plan.usedPoints > 0 && plan.usedPoints <= 95, `副模块 ${mod.id} 求解失败`);
    assert.equal(isConnectedToStart(graph, plan.allocatedNodeIds), true);
    assert.ok(plan.solveMs < (process.env.CI ? 300 : 50));
  }

  // 3.30 全量 38 个官方机制类目 100% 无遗漏映射到主玩法或副模块，且所有引用节点真实有效
  const coveredCategories = new Set();
  for (const s of MAIN_STRATEGIES) {
    if (s.categoryId) coveredCategories.add(s.categoryId);
    for (const id of [...s.coreNodeIds, ...(s.recommendedNodeIds || []), ...(s.optionalNodeIds || [])]) {
      const n = graph.getNode(id);
      assert.ok(n && n.isAllocatable, `主策略 ${s.id} 引用无效节点 ${id}`);
    }
  }
  for (const m of SECONDARY_MODULES) {
    for (const cid of m.categoryIds || []) coveredCategories.add(cid);
    for (const id of [...m.coreNodeIds, ...(m.recommendedNodeIds || []), ...(m.optionalNodeIds || [])]) {
      const n = graph.getNode(id);
      assert.ok(n && n.isAllocatable, `副模块 ${m.id} 引用无效节点 ${id}`);
    }
  }
  const missingCategories = [...graph.categories.keys()].filter((cid) => !coveredCategories.has(cid));
  assert.deepEqual(missingCategories, [], `存在未映射的 3.30 官方机制类目: ${missingCategories.join(", ")}`);

  // 沙海幻境 / 惊悸迷雾 / 翠绿荒林 / 超越 / 近卫 勾选时自动配置外来实体(712)对应偏向变体
  const specialExpected712 = [
    ["mirage", 8618, ["20929", "14203"]],
    ["delirium", 17864, ["42605", "15324"]],
    ["viridian_wildwood", 61631, ["3814", "15434"]],
    ["beyond", 40579, ["43055", "11966"]],
    ["sentinels", 50999, ["40045", "40046"]],
  ];
  for (const [modId, expectedEff, coreIds] of specialExpected712) {
    const plan = solveAtlasPlan(graph, {
      budget: 125,
      mainStrategyId: "map_progression",
      secondaryModuleIds: [modId],
    });
    for (const cid of coreIds) {
      assert.ok(plan.allocatedNodeIds.includes(cid), `勾选 ${modId} 应包含核心节点 ${cid}`);
    }
    if (plan.allocatedNodeIds.includes("712")) {
      assert.equal(plan.variants["712"], expectedEff, `勾选 ${modId} 时外来实体(712)应偏向 ${expectedEff}`);
    }
  }
});

test("右键排除节点在求解器全链路严格绕开（含核心大点与关键过路节点）", () => {
  const baseline = solveAtlasPlan(graph, {
    budget: 125,
    mainStrategyId: "strongboxes",
    secondaryModuleIds: ["explicit_mod_effect", "eater_of_worlds"],
  });
  assert.ok(baseline.allocatedNodeIds.includes("60117")); // 双重诱惑

  // 排除主玩法核心大点 60117（双重诱惑）与一个必经过路节点
  const travelNode = baseline.allocatedNodeIds.find((id) => {
    const n = graph.getNode(id);
    return n && !n.isMajor && !n.isStart;
  });
  assert.ok(travelNode);
  const excluded = ["60117", travelNode];

  const rerouted = solveAtlasPlan(graph, {
    budget: 125,
    mainStrategyId: "strongboxes",
    secondaryModuleIds: ["explicit_mod_effect", "eater_of_worlds"],
    excludedNodeIds: excluded,
  });

  assert.equal(rerouted.allocatedNodeIds.includes("60117"), false, "重算绝不能包含已排除的核心大点");
  assert.equal(rerouted.allocatedNodeIds.includes(travelNode), false, "重算绝不能踩过已排除的过路节点");
  assert.equal(isConnectedToStart(graph, rerouted.allocatedNodeIds), true, "避开排除节点后盘面必须 100% 连通起点");
  assert.ok(rerouted.usedPoints > 0 && rerouted.usedPoints <= 125);

  // 即使将某个孤立簇入口封死导致部分目标不可达，也不得强行踩过排除节点且仍保持连通
  const lockedEntry = graph.getNeighbors("39180")[0];
  const blockedPlan = solveAtlasPlan(graph, {
    budget: 95,
    secondaryModuleIds: ["labyrinth", "map_sustain"],
    excludedNodeIds: [lockedEntry],
  });
  assert.equal(blockedPlan.allocatedNodeIds.includes(lockedEntry), false);
  assert.equal(isConnectedToStart(graph, blockedPlan.allocatedNodeIds), true);
});

test("跳跃点（Wormhole）快捷通道省点验证与互斥规则校验", () => {
  // 1. 跳跃点省点测试：锁定左下与右上各紧邻隐秘跳跃点 (2017 <-> 54197) 的节点
  const nearSw = graph.getNeighbors("2017").find((id) => id !== "54197");
  const nearNe = graph.getNeighbors("54197").find((id) => id !== "2017");
  assert.ok(nearSw && nearNe);

  const withWormhole = solveAtlasPlan(graph, {
    budget: 150,
    lockedNodeIds: [nearSw, nearNe],
  });
  const withoutWormhole = solveAtlasPlan(graph, {
    budget: 150,
    lockedNodeIds: [nearSw, nearNe],
    excludedNodeIds: ["2017", "54197", "13842", "17000"],
  });

  assert.equal(isConnectedToStart(graph, withWormhole.allocatedNodeIds), true);
  assert.equal(isConnectedToStart(graph, withoutWormhole.allocatedNodeIds), true);
  assert.ok(
    withWormhole.usedWormholePairs.length >= 1,
    "跨对角锁定目标时应自动启用跳跃点通道"
  );
  assert.ok(
    withWormhole.usedPoints < withoutWormhole.usedPoints,
    `启用跳跃点 (${withWormhole.usedPoints}点) 应严格比禁用跳跃点 (${withoutWormhole.usedPoints}点) 更省点`
  );

  // 2. 红王与蓝王互斥：同时选择焚界者与灭界者时自动移除后选势力并记录冲突说明
  const eldritchConflict = solveAtlasPlan(graph, {
    budget: 125,
    mainStrategyId: "strongboxes",
    secondaryModuleIds: ["searing_exarch", "eater_of_worlds"],
  });
  assert.ok(eldritchConflict.conflictNotes.some((n) => n.includes("焚界者") && n.includes("灭界者")));
  assert.ok(eldritchConflict.activeModules.some((m) => m.id === "searing_exarch"));
  assert.ok(
    eldritchConflict.trimmedModules.some(
      (m) => m.id === "eater_of_worlds" && m.reason === "mutual_exclusion"
    )
  );
  assert.equal(eldritchConflict.allocatedNodeIds.includes("41053"), false);

  // 3. 坚决凝望与丝线掉落互斥
  const threadConflict = solveAtlasPlan(graph, {
    budget: 125,
    mainStrategyId: "map_progression",
    secondaryModuleIds: ["gold_unwavering", "threads_drop"],
  });
  assert.ok(threadConflict.conflictNotes.some((n) => n.includes("坚决凝望")));
  assert.ok(
    threadConflict.trimmedModules.some(
      (m) => m.id === "threads_drop" && m.reason === "mutual_exclusion"
    )
  );
});

test("手动点亮（最短路自动补齐）与取消（自动裁剪悬空分支）边界测试", () => {
  // 1. 起点 29045 不可取消
  const noopStart = toggleAtlasNode(graph, new Set(["55117"]), START_NODE_ID);
  assert.equal(noopStart.changed, false);
  assert.equal(noopStart.action, "noop");
  assert.deepEqual(noopStart.allocated, ["55117"]);

  // 2. 点击远端节点（毁灭游戏 34384），自动补齐最短路且 100% 连通
  const addResult = toggleAtlasNode(graph, new Set(), "34384");
  assert.equal(addResult.changed, true);
  assert.equal(addResult.action, "add");
  assert.ok(addResult.allocatedSet.has("34384"));
  assert.equal(isConnectedToStart(graph, addResult.allocated), true);

  // 3. 取消路径最靠近起点的第 1 个入口节点，整个悬空分支应一并清理
  const entryNode = addResult.added[0];
  assert.ok(graph.getNeighbors(START_NODE_ID).includes(entryNode));

  const removeResult = toggleAtlasNode(graph, addResult.allocatedSet, entryNode);
  assert.equal(removeResult.changed, true);
  assert.equal(removeResult.action, "remove");
  assert.equal(removeResult.allocated.length, 0);
  assert.equal(removeResult.removed.length, addResult.allocated.length);
  assert.ok(removeResult.removed.includes("34384"));

  // 4. 直接测试 pruneDisconnectedNodes 与 findShortestPath
  const pathToEssence = findShortestPath(graph, new Set(), "9419");
  assert.ok(pathToEssence && pathToEssence[pathToEssence.length - 1] === "9419");
  const pruned = pruneDisconnectedNodes(graph, new Set(["55117", "34384"]));
  assert.deepEqual([...pruned.kept], ["55117"]);
  assert.deepEqual(pruned.removed, ["34384"]);
});

test("核心属性汇总器与 BD 风险扫描器命中 / 未命中测试", () => {
  // 1. 属性汇总器：保险箱 + 词缀效果 + 变体大点（61698 选保险箱 +50%）
  const sbPlan = solveAtlasPlan(graph, {
    budget: 125,
    mainStrategyId: "strongboxes",
    secondaryModuleIds: ["explicit_mod_effect", "map_sustain"],
  });
  const stats = summarizeAtlasStats(sbPlan.allocatedNodeIds, sbPlan.variants, graph, "zh");
  const byKey = new Map(stats.map((s) => [s.key, s]));
  assert.ok((byKey.get("strongbox_chance")?.value || 0) >= 60, "应汇总保险箱溢出出现几率");
  assert.ok((byKey.get("map_tier_upgrade")?.value || 0) >= 15, "应汇总地图升阶几率");
  assert.ok(
    (byKey.get("explicit_mod_effect")?.value || 0) > 0 ||
      (byKey.get("explicit_mod_effect_per_mod")?.value || 0) > 0,
    "应汇总外延词缀效果"
  );

  // 2. 风险扫描器命中测试：高外延词缀 + 极限考古 + 毁灭游戏 + 扭转命运 + 坚决凝望
  const riskyNodes = ["34393", "25273", "28477", "13802", "34384", "34389", "65225"];
  const riskyWarnings = analyzeAtlasRisks(
    riskyNodes,
    { "28477": 49076 },
    graph,
    "zh"
  );
  const riskIds = new Set(riskyWarnings.map((w) => w.id));
  assert.ok(riskIds.has("high_explicit_mod_effect"));
  assert.ok(riskIds.has("extreme_archaeology"));
  assert.ok(riskIds.has("destructive_play"));
  assert.ok(riskIds.has("twist_of_fate"));
  assert.ok(riskIds.has("unwavering_vision"));

  // 3. 风险扫描器未命中测试：空树和温和的纯掉图小树应返回空数组
  assert.deepEqual(analyzeAtlasRisks([], {}, graph, "zh"), []);
  const safeNodes = ensureConnectedAdd(graph, new Set(), "24609").allocated;
  assert.deepEqual(analyzeAtlasRisks([...safeNodes], {}, graph, "zh"), []);
});

test("静态一致性断言：全部主策略与副模块 defaultVariants 节点均须收录于其目标节点列表且 effect 有效", () => {
  for (const strategy of MAIN_STRATEGIES) {
    const allDeclared = new Set([
      ...strategy.coreNodeIds,
      ...(strategy.recommendedNodeIds || []),
      ...(strategy.optionalNodeIds || []),
    ]);
    for (const [nodeId, effectId] of Object.entries(strategy.defaultVariants || {})) {
      assert.ok(
        allDeclared.has(nodeId),
        `主策略 ${strategy.id} 的 defaultVariants 包含 ${nodeId}，但漏加入 core/recommended/optionalNodeIds`
      );
      const node = graph.getNode(nodeId);
      assert.ok(node && node.isVariant, `主策略 ${strategy.id} 的 defaultVariants 节点 ${nodeId} 必须是变体大点`);
      assert.ok(
        node.variantEffects.some((ef) => ef.effect === Number(effectId)),
        `主策略 ${strategy.id} 的变体 ${nodeId} 默认 effect ${effectId} 无效`
      );
    }
  }

  for (const mod of SECONDARY_MODULES) {
    const allDeclared = new Set([
      ...mod.coreNodeIds,
      ...(mod.recommendedNodeIds || []),
      ...(mod.optionalNodeIds || []),
    ]);
    for (const [nodeId, effectId] of Object.entries(mod.defaultVariants || {})) {
      assert.ok(
        allDeclared.has(nodeId),
        `副模块 ${mod.id} 的 defaultVariants 包含 ${nodeId}，但漏加入 core/optionalNodeIds`
      );
      const node = graph.getNode(nodeId);
      assert.ok(node && node.isVariant, `副模块 ${mod.id} 的 defaultVariants 节点 ${nodeId} 必须是变体大点`);
      assert.ok(
        node.variantEffects.some((ef) => ef.effect === Number(effectId)),
        `副模块 ${mod.id} 的变体 ${nodeId} 默认 effect ${effectId} 无效`
      );
    }
  }
});

test("阶段 3 策略正收益小点补满 & 排除大点/小点解耦回归（庄园 57163 / 精华工厂 150 点 / 紧张预算 / 外延词缀白名单）", () => {
  // 1. 庄园 150 点排除 57163（古灵庄园之心）：57163 严格未点，而 g_154 下方 5 个庄园小点全部点亮且全盘连通
  const g154SmallIds = ["9449", "16510", "59622", "16132", "53027"];
  const harvestExcluded = solveAtlasPlan(graph, {
    budget: 150,
    mainStrategyId: "sacred_flora",
    secondaryModuleIds: ["explicit_mod_effect", "eater_of_worlds"],
    excludedNodeIds: ["57163"],
  });
  assert.equal(harvestExcluded.allocatedNodeIds.includes("57163"), false, "被排除的 57163 绝不能点亮");
  for (const sid of g154SmallIds) {
    assert.ok(
      harvestExcluded.allocatedNodeIds.includes(sid),
      `排除大点 57163 后不得连坐同圈庄园小点 ${sid}`
    );
  }
  assert.equal(isConnectedToStart(graph, harvestExcluded.allocatedNodeIds), true);
  assert.ok(harvestExcluded.usedPoints <= 150 && harvestExcluded.solveMs < (process.env.CI ? 300 : 50));

  // 进一步验证：右键排除单个小点 16510，仅排除该小点，不影响同圈其余 4 个庄园小点
  const harvestExcludeSingleSmall = solveAtlasPlan(graph, {
    budget: 150,
    mainStrategyId: "sacred_flora",
    secondaryModuleIds: ["explicit_mod_effect", "eater_of_worlds"],
    excludedNodeIds: ["57163", "16510"],
  });
  assert.equal(harvestExcludeSingleSmall.allocatedNodeIds.includes("57163"), false);
  assert.equal(harvestExcludeSingleSmall.allocatedNodeIds.includes("16510"), false);
  for (const sid of ["9449", "59622", "16132", "53027"]) {
    assert.ok(
      harvestExcludeSingleSmall.allocatedNodeIds.includes(sid),
      `排除单个小点 16510 后其余同圈小点 ${sid} 仍应正常点亮`
    );
  }
  assert.equal(isConnectedToStart(graph, harvestExcludeSingleSmall.allocatedNodeIds), true);

  // 2. 精华工厂 150 点：点满 g_92 右侧 2 小点、g_138 下方 2 小点、g_59 下半弧 3 小点及补齐变体大点 42092 / 56429
  const essenceTargets = [
    "58711",
    "3280",
    "52648",
    "34811",
    "42092",
    "56429",
    "55173",
    "25778",
    "51458",
  ];
  for (const secondaryModuleIds of [
    ["map_sustain", "explicit_mod_effect"],
    ["map_sustain", "shrines_utility"],
  ]) {
    const essPlan = solveAtlasPlan(graph, {
      budget: 150,
      mainStrategyId: "essence",
      secondaryModuleIds,
    });
    assert.equal(isConnectedToStart(graph, essPlan.allocatedNodeIds), true);
    assert.ok(essPlan.usedPoints <= 150 && essPlan.solveMs < (process.env.CI ? 300 : 50));
    for (const id of essenceTargets) {
      assert.ok(
        essPlan.allocatedNodeIds.includes(id),
        `精华工厂 (${secondaryModuleIds.join("+")}) @ 150 应点亮节点 ${id}`
      );
    }
    assert.equal(essPlan.variants["42092"], 2272, "42092 恶劣情绪应分配默认变体 2272 (忌妒)");
    assert.equal(essPlan.variants["56429"], 52262, "56429 失格情感应分配默认变体 52262 (贪婪)");
  }

  // 3. 65 / 95 紧张预算下，阶段 3 补小点绝不挤占主/副玩法核心大点
  for (const strategyId of ["essence", "sacred_flora", "strongboxes", "destructive_boss", "map_progression"]) {
    const strategy = MAIN_STRATEGIES.find((s) => s.id === strategyId);
    const plan65 = solveAtlasPlan(graph, {
      budget: 65,
      mainStrategyId: strategy.id,
      secondaryModuleIds: strategy.defaultSecondaryIds,
    });
    assert.equal(isConnectedToStart(graph, plan65.allocatedNodeIds), true);
    assert.ok(plan65.usedPoints <= 65);
    for (const coreId of strategy.coreNodeIds) {
      assert.ok(
        plan65.allocatedNodeIds.includes(coreId),
        `${strategy.id} @ 65 不得因阶段 3 小点挤占主玩法核心大点 ${coreId}`
      );
    }

    const plan95 = solveAtlasPlan(graph, {
      budget: 95,
      mainStrategyId: strategy.id,
      secondaryModuleIds: strategy.defaultSecondaryIds,
    });
    assert.equal(isConnectedToStart(graph, plan95.allocatedNodeIds), true);
    assert.ok(plan95.usedPoints <= 95);
    for (const coreId of [...strategy.coreNodeIds, ...(strategy.recommendedNodeIds || [])]) {
      assert.ok(
        plan95.allocatedNodeIds.includes(coreId),
        `${strategy.id} @ 95 不得因阶段 3 小点挤占主玩法核心/推荐大点 ${coreId}`
      );
    }
    const secMod = SECONDARY_MODULES.find((m) => m.id === strategy.defaultSecondaryIds[0]);
    for (const secCoreId of secMod.coreNodeIds) {
      assert.ok(
        plan95.allocatedNodeIds.includes(secCoreId),
        `${strategy.id} @ 95 不得因阶段 3 小点挤占首副玩法核心大点 ${secCoreId}`
      );
    }
  }

  // 4. 外延词缀 +2% 无 mastery 中环小点白名单隔离：未勾选 explicit_mod_effect 绝不误点，勾选且预算充裕正常补点
  const explicitModSmallIds = ["2929", "3939", "29605", "31171", "50686", "50896", "57123", "58023"];
  for (const [mainStrategyId, secondaryModuleIds] of [
    ["essence", ["map_sustain", "shrines_utility"]],
    ["blight", ["map_sustain", "shrines_utility"]],
    ["settlers", ["map_sustain", "shrines_utility"]],
  ]) {
    const planNoExplicit = solveAtlasPlan(graph, {
      budget: 150,
      mainStrategyId,
      secondaryModuleIds,
    });
    const accidental = explicitModSmallIds.filter((id) => planNoExplicit.allocatedNodeIds.includes(id));
    assert.deepEqual(
      accidental,
      [],
      `${mainStrategyId} 未勾选 explicit_mod_effect 时绝不误点外延词缀 +2% 小点: ${accidental.join(",")}`
    );
  }

  const planWithExplicit = solveAtlasPlan(graph, {
    budget: 150,
    mainStrategyId: "essence",
    secondaryModuleIds: ["map_sustain", "explicit_mod_effect"],
  });
  const matchedExplicit = explicitModSmallIds.filter((id) => planWithExplicit.allocatedNodeIds.includes(id));
  assert.ok(
    matchedExplicit.length >= 4,
    `勾选 explicit_mod_effect 且 150 点预算充裕时应正常补点中环外延词缀 +2% 小点，实际仅命中 ${matchedExplicit.length}`
  );

  // 5. 红王 9 个无 mastery 小点与贤主 6 个无 mastery 小点精准按需纳入
  const exarchNoMasteryIds = [
    ...graph.clusters.get("g_3").smallIds,
    ...graph.clusters.get("g_12").smallIds,
  ];
  const exarchPlan = solveAtlasPlan(graph, {
    budget: 150,
    mainStrategyId: "legion",
    secondaryModuleIds: ["searing_exarch"],
  });
  for (const id of exarchNoMasteryIds) {
    assert.ok(exarchPlan.allocatedNodeIds.includes(id), `勾选红王时应补满无 mastery 红王小点 ${id}`);
  }

  const mavenSmallIds = graph.clusters.get("g_308").smallIds;
  const bossPlan = solveAtlasPlan(graph, {
    budget: 150,
    mainStrategyId: "destructive_boss",
    secondaryModuleIds: ["map_sustain"],
  });
  for (const id of mavenSmallIds) {
    assert.ok(bossPlan.allocatedNodeIds.includes(id), `毁灭游戏主策略应补满贤主小点 ${id}`);
  }
  const mapProgPlan = solveAtlasPlan(graph, {
    budget: 150,
    mainStrategyId: "map_progression",
    secondaryModuleIds: ["shrines_utility"],
  });
  for (const id of mavenSmallIds) {
    assert.equal(mapProgPlan.allocatedNodeIds.includes(id), false, `开荒保图未选贤主时不应误点贤主小点 ${id}`);
  }
});

test("3.30 新增 3 套终局策略与倍增词缀(30266)层级上调校验", () => {
  // 1. 新增 3 套策略核心大点与默认变体在 125/150 成型盘精准生效
  for (const sid of ["rare_stacking", "nightmare_boss_rush", "stacked_deck"]) {
    const strategy = MAIN_STRATEGIES.find((s) => s.id === sid);
    assert.ok(strategy, `缺少新增主策略 ${sid}`);
    const plan125 = solveAtlasPlan(graph, {
      budget: 125,
      mainStrategyId: sid,
      secondaryModuleIds: strategy.defaultSecondaryIds,
    });
    assert.equal(isConnectedToStart(graph, plan125.allocatedNodeIds), true);
    assert.ok(plan125.usedPoints <= 125 && plan125.solveMs < (process.env.CI ? 300 : 50));
    for (const cid of strategy.coreNodeIds) {
      assert.ok(plan125.allocatedNodeIds.includes(cid), `${sid} @ 125 应包含核心大点 ${cid}`);
    }
    assert.ok(plan125.allocatedNodeIds.includes("30266"), `${sid} @ 125 应包含倍增词缀(30266)`);
  }

  // 噩梦速刷默认走蓝王不走贤主见证
  const nmStrategy = MAIN_STRATEGIES.find((s) => s.id === "nightmare_boss_rush");
  const nmPlan = solveAtlasPlan(graph, {
    budget: 125,
    mainStrategyId: "nightmare_boss_rush",
    secondaryModuleIds: nmStrategy.defaultSecondaryIds,
  });
  assert.equal(nmPlan.allocatedNodeIds.includes("34384"), false, "噩梦速刷默认不应点出毁灭游戏(34384)");
  assert.ok(nmPlan.allocatedNodeIds.includes("41053"), "噩梦速刷默认应包含蓝王节点");

  // 2. 30266 倍增词缀在 explicit_mod_effect 上调后：125/150 点自然点出，65 点不挤占主玩法核心大点
  for (const sid of ["strongboxes", "sacred_flora"]) {
    const strategy = MAIN_STRATEGIES.find((s) => s.id === sid);
    const plan125 = solveAtlasPlan(graph, {
      budget: 125,
      mainStrategyId: sid,
      secondaryModuleIds: strategy.defaultSecondaryIds,
    });
    assert.ok(plan125.allocatedNodeIds.includes("30266"), `${sid} @ 125 应自然点出 30266 倍增词缀`);

    const plan65 = solveAtlasPlan(graph, {
      budget: 65,
      mainStrategyId: sid,
      secondaryModuleIds: strategy.defaultSecondaryIds,
    });
    for (const cid of strategy.coreNodeIds) {
      assert.ok(plan65.allocatedNodeIds.includes(cid), `${sid} @ 65 不得因 30266 挤占主玩法核心大点 ${cid}`);
    }
  }
});

test("solveWeightedAtlasPlan 序列感知最小洗点（Dial 16桶 + 0核损 + 连通性 + 互斥隔离 + 毫秒级）", () => {
  const waveAObjs = [
    { strategyId: "breach", weight: 100 },
    { strategyId: "abyss", weight: 92 },
    { strategyId: "blight", weight: 84 },
    { secondaryModuleId: "eater_of_worlds", weight: 68 },
    { secondaryModuleId: "explicit_mod_effect", weight: 58 },
    { secondaryModuleId: "monster_pack_boost", weight: 64 },
  ];
  const waveBObjs = [
    { strategyId: "rare_stacking", weight: 100 },
    { secondaryModuleId: "monster_pack_boost", weight: 75 },
    { secondaryModuleId: "explicit_mod_effect", weight: 65 },
    { secondaryModuleId: "eater_of_worlds", weight: 60 },
  ];

  // 不传序列参数时严格保持默认行为（两次求解结果 100% 确定一致）
  const baseA = solveWeightedAtlasPlan(graph, { budget: 138, multiThread: true, objectives: waveAObjs });
  const baseA2 = solveWeightedAtlasPlan(graph, { budget: 138, multiThread: true, objectives: waveAObjs, respecMode: "none" });
  assert.deepEqual(baseA.allocatedNodeIds, baseA2.allocatedNodeIds);
  const baseB = solveWeightedAtlasPlan(graph, { budget: 138, multiThread: true, objectives: waveBObjs });

  const calcRespec = (prev, curr) => {
    const s = new Set(curr);
    return prev.filter((id) => !s.has(id)).length;
  };
  const baseRespec = calcRespec(baseA.allocatedNodeIds, baseB.allocatedNodeIds);

  // 开启序列感知（A 前瞻 B，B 复用 A，respecMode: 'conserve'）
  const seqA = solveWeightedAtlasPlan(graph, {
    budget: 138,
    multiThread: true,
    objectives: waveAObjs,
    lookaheadNodeIds: baseB.allocatedNodeIds,
    respecMode: "conserve",
  });
  const seqB = solveWeightedAtlasPlan(graph, {
    budget: 138,
    multiThread: true,
    objectives: waveBObjs,
    preferKeepNodeIds: seqA.allocatedNodeIds,
    respecMode: "conserve",
  });

  const seqRespec = calcRespec(seqA.allocatedNodeIds, seqB.allocatedNodeIds);
  assert.ok(seqRespec < baseRespec, `序列感知应减少洗点数: seq=${seqRespec} vs base=${baseRespec}`);

  for (const [label, sol, base] of [["seqA", seqA, baseA], ["seqB", seqB, baseB]]) {
    assert.ok(sol.usedPoints > 0 && sol.usedPoints <= 138, `${label} 超预算`);
    assert.equal(isConnectedToStart(graph, sol.allocatedNodeIds), true, `${label} 必须连通起点`);
    assert.equal(sol.allocatedNodeIds.includes("65225"), false, `${label} 多丝线绝不能点 65225`);
    // 共享 Windows CI runner 并发满载存在调度抖动，CI 环境下放宽至 300ms
    const maxSeqSolveMs = process.env.CI ? 300 : 80;
    assert.ok(sol.solveMs < maxSeqSolveMs, `${label} 求解耗时应为毫秒级: ${sol.solveMs}ms`);
    const baseCoreMap = new Map(base.activeModules.map((m) => [m.id, m.coreKept]));
    for (const m of sol.activeModules) {
      assert.ok(
        m.coreKept >= (baseCoreMap.get(m.id) || 0),
        `${label} 模块 ${m.id} 核心大点零缩水: ${m.coreKept} < ${baseCoreMap.get(m.id)}`
      );
    }
  }

  // 排除大点 57163 在序列感知模式下仍严格绕开且不连坐庄园小点
  const seqExcl = solveWeightedAtlasPlan(graph, {
    budget: 150,
    objectives: [
      { strategyId: "sacred_flora", weight: 100 },
      { secondaryModuleId: "eater_of_worlds", weight: 60 },
    ],
    excludedNodeIds: ["57163"],
    preferKeepNodeIds: baseA.allocatedNodeIds,
    respecMode: "conserve",
  });
  assert.equal(seqExcl.allocatedNodeIds.includes("57163"), false);
  assert.equal(isConnectedToStart(graph, seqExcl.allocatedNodeIds), true);
});
