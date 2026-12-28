/**
 * PoE 3.30 异界天赋树图构建、精确世界坐标、富文本清洗、机制聚类与路径查询引擎。
 * 纯 JS 无浏览器 DOM 强耦合，可在 Node 单测与浏览器渲染环境直接运行。
 */

export const START_NODE_ID = "29045";

const DEG_TO_RAD = Math.PI / 180;

/**
 * GGG 官方 skilltree.js getOrbitAngle 的 16 槽与 40 槽非均匀角度表（单位：度）。
 * 16 槽在 45°/135°/225°/315° 处插入对角节点；40 槽在每 30° 区间内按 0/+10/+20 分布，并在 45°/135°/225°/315° 处插入 +15°。
 */
const ORBIT_16_ANGLES_DEG = [
  0, 30, 45, 60, 90, 120, 135, 150, 180, 210, 225, 240, 270, 300, 315, 330,
];

const ORBIT_40_ANGLES_DEG = [
  0, 10, 20, 30, 40, 45, 50, 60, 70, 80,
  90, 100, 110, 120, 130, 135, 140, 150, 160, 170,
  180, 190, 200, 210, 220, 225, 230, 240, 250, 260,
  270, 280, 290, 300, 310, 315, 320, 330, 340, 350,
];

/**
 * 按 GGG 官方公式计算轨道槽位角度（弧度，0 指向正上方之前尚未减 PI/2）。
 */
export function getOrbitAngle(orbitIndex, skillsPerOrbit) {
  if (skillsPerOrbit === 40) {
    const deg = ORBIT_40_ANGLES_DEG[orbitIndex];
    if (deg !== undefined) return deg * DEG_TO_RAD;
  } else if (skillsPerOrbit === 16) {
    const deg = ORBIT_16_ANGLES_DEG[orbitIndex];
    if (deg !== undefined) return deg * DEG_TO_RAD;
  }
  if (!skillsPerOrbit) return 0;
  return (2 * Math.PI * orbitIndex) / skillsPerOrbit;
}

/**
 * 计算节点精确世界坐标与极角（与官方 PassiveSkillTree.getNodePositionInfo 完全一致）。
 */
export function getNodeWorldPosition(node, groups, constants) {
  const group = groups[String(node.group)];
  if (!group) {
    return { x: 0, y: 0, angle: 0 };
  }
  const orbitRadii = constants?.orbitRadii || [0, 82, 162, 335, 493, 662, 846];
  const skillsPerOrbit = constants?.skillsPerOrbit || [1, 6, 16, 16, 40, 72, 72];
  const orbit = node.orbit ?? 0;
  const orbitIndex = node.orbitIndex ?? 0;
  const radius = orbitRadii[orbit] ?? 0;
  const count = skillsPerOrbit[orbit] ?? 1;
  const angle = getOrbitAngle(orbitIndex, count) - Math.PI / 2;
  const x = group.x + radius * Math.cos(angle);
  const y = group.y + radius * Math.sin(angle);
  return { x, y, angle };
}

/**
 * 清洗 PoE 3.30 富文本标签：
 * - `[Thread|丝线]` -> `丝线`
 * - `[Mirage]` -> `Mirage`
 */
export function cleanRichText(text) {
  if (typeof text !== "string" || !text) return "";
  return text.replace(/\[([^\]|]+)\|([^\]]+)\]/g, "$2").replace(/\[([^\]]+)\]/g, "$1");
}

/**
 * 提取富文本中的术语标注（可用于悬浮提示或术语表）。
 */
export function extractRichTextTerms(text) {
  if (typeof text !== "string" || !text) return [];
  const terms = [];
  const seen = new Set();
  const re = /\[([^\]|]+)(?:\|([^\]]+))?\]/g;
  let match;
  while ((match = re.exec(text)) !== null) {
    const term = match[1].trim();
    const label = (match[2] || match[1]).trim();
    const key = `${term}|${label}`;
    if (!seen.has(key)) {
      seen.add(key);
      terms.push({ term, label });
    }
  }
  return terms;
}

/**
 * 获取节点双语展示文本（自动清洗富文本并支持拼装已选变体子项词缀）。
 */
export function getNodeDisplayText(node, lang = "zh", selectedEffectId = null) {
  if (!node) {
    return { name: "", stats: [], reminderText: [], flavourText: [], terms: [], selectedEffect: null };
  }
  const isEn = lang === "en";
  const name = isEn ? node.nameEn || node.name || "" : node.name || node.nameEn || "";
  const rawStats = isEn
    ? node.statsEn?.length
      ? node.statsEn
      : node.stats || []
    : node.stats || [];
  const rawReminder = isEn
    ? node.reminderTextEn?.length
      ? node.reminderTextEn
      : node.reminderText || []
    : node.reminderText || [];

  const stats = rawStats.map(cleanRichText);
  const reminderText = rawReminder.map(cleanRichText);
  const terms = [];
  const seenTerm = new Set();
  const collectTerms = (lines) => {
    for (const line of lines || []) {
      for (const item of extractRichTextTerms(line)) {
        const k = `${item.term}|${item.label}`;
        if (!seenTerm.has(k)) {
          seenTerm.add(k);
          terms.push(item);
        }
      }
    }
  };
  collectTerms(rawStats);
  collectTerms(rawReminder);

  let selectedEffect = null;
  if (node.isVariant && node.variantEffects?.length && selectedEffectId != null) {
    const effNum = Number(selectedEffectId);
    const found = node.variantEffects.find((ef) => ef.effect === effNum);
    if (found) {
      const rawEffStats = isEn
        ? found.statsEn?.length
          ? found.statsEn
          : found.stats || []
        : found.stats || [];
      collectTerms(rawEffStats);
      selectedEffect = {
        effect: found.effect,
        stats: rawEffStats.map(cleanRichText),
      };
    }
  }

  return {
    name,
    stats,
    reminderText,
    flavourText: node.flavourText || [],
    terms,
    selectedEffect,
  };
}

function normalizeInlineStat(text) {
  return cleanRichText(String(text || ""))
    .replace(/\s*\n\s*/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim();
}

function compactVariantCanvasLabel(line, lang = "zh") {
  const clean = normalizeInlineStat(line);
  if (!clean) return "";
  const isEn = lang === "en";
  const maxLen = isEn ? 22 : 11;
  if (clean.length <= maxLen) return clean;

  if (!isEn) {
    const expeditionMatch = clean.match(/由(.+?)领导/);
    if (expeditionMatch) return expeditionMatch[1];
    const legionMatch = clean.match(/有一支(.+?)军队/);
    if (legionMatch) return legionMatch[1];
    const simplified = clean
      .replace(/^在你地图内/, "")
      .replace(/^在地图内的/, "")
      .replace(/^你地图中先祖秘藏/, "")
      .replace(/^你地图中找到的/, "")
      .replace(/^你地图中/, "")
      .replace(/^地图中找到的/, "")
      .replace(/^地图中的/, "")
      .replace(/^地图内的/, "")
      .replace(/^地图内有/, "")
      .replace(/^地图上有/, "")
      .replace(/^地图上的/, "")
      .replace(/^地图中有\s*/, "")
      .replace(/^地图中包含/, "")
      .replace(/的几率提高\s*/, "+")
      .replace(/的几率\s*/, "")
      .trim();
    if (simplified.length <= maxLen) return simplified;
    return `${simplified.slice(0, maxLen - 1)}…`;
  }

  const simplifiedEn = clean
    .replace(/^Your Maps have\s+/i, "")
    .replace(/^Expeditions in your Maps have\s+\d+%\s+increased chance to be led by\s+/i, "")
    .replace(/^Legion Encounters in your Maps have\s+\d+%\s+increased chance to include a\s+/i, "")
    .trim();
  if (simplifiedEn.length <= maxLen) return simplifiedEn;
  return `${simplifiedEn.slice(0, maxLen - 1)}…`;
}

/**
 * 解析多选变体大点当前所选变体的结构化展示文本（供迷你参考窗 Tooltip 与画布缩放短标签共用）。
 */
export function getVariantEffectSummary(node, selectedEffectId, lang = "zh") {
  if (!node || !node.isVariant || !node.variantEffects?.length || selectedEffectId == null) {
    return null;
  }
  const effNum = Number(selectedEffectId);
  if (!Number.isFinite(effNum)) return null;
  const found = node.variantEffects.find((ef) => ef.effect === effNum);
  if (!found) return null;
  const isEn = lang === "en";
  const rawLines = isEn
    ? (found.cleanStatsEn?.length ? found.cleanStatsEn : found.statsEn?.length ? found.statsEn : found.cleanStats || found.stats || [])
    : (found.cleanStats?.length ? found.cleanStats : found.stats || []);
  const stats = rawLines.map(normalizeInlineStat).filter(Boolean);
  const label = stats[0] || "";
  return {
    effect: found.effect,
    label,
    shortLabel: compactVariantCanvasLabel(label, lang),
    detailLines: stats.slice(1),
    stats,
  };
}

/**
 * 读取节点在给定 variants 映射下的紧凑画布短标签文本（未选或非变体返回空串）。
 */
export function getNodeSelectedVariantShortLabel(node, variants, lang = "zh") {
  if (!node || !node.isVariant || !variants || typeof variants !== "object") return "";
  const raw = variants[node.id] ?? variants[String(node.id)] ?? variants[Number(node.id)];
  if (raw == null) return "";
  const summary = getVariantEffectSummary(node, raw, lang);
  return summary?.shortLabel || "";
}

/**
 * 根据官方 Mastery 图标文件名生成稳定、可读的机制类目 ID。
 */
const MASTERY_ICON_TO_CATEGORY_ID = {
  AtlasPassiveMasteryMap: "maps",
  AtlasPassiveMasteryThread: "threads",
  AtlasPassiveMasteryAnarchy: "rogue_exiles",
  AtlasPassiveMasteryHarvest: "sacred_flora",
  AtlasPassiveMasteryDomination: "shrines",
  AtlasPassiveMasteryStrongbox: "strongboxes",
  AtlasPassiveMasteryMercenaries: "mercenaries",
  AtlasPassiveMasterySettlers: "settlers",
  AtlasPassiveMasteryTorment: "torment",
  AtlasPassiveMasteryEssence: "essence",
  AtlasPassiveMasteryBlight: "blight",
  AtlasPassiveMasteryAbyss: "abyss",
  AtlasPassiveMasteryBestiary: "bestiary",
  AtlasPassiveMasteryExpedition: "expedition",
  AtlasPassiveMasteryLegion: "legion",
  AtlasPassiveMasteryJun: "betrayal",
  AtlasPassiveMasteryAlva: "incursion",
  AtlasPassiveMasteryBreach: "breach",
  AtlasPassiveMasteryUltimatum: "ultimatum",
  AtlasPassiveMasteryRitual: "ritual",
  AtlasPassiveMasteryDivination: "divination",
  AtlasPassiveMasteryUniqueMonsters: "unique_monsters",
  AtlasPassiveMasteryDelirium: "delirium",
  AtlasPassiveMasteryRareMonsters: "rare_monsters",
  AtlasPassiveMasteryTangle: "eater_of_worlds",
  AtlasPassiveMasteryMemories: "atlas_memories",
  AtlasPassiveMasteryGold: "gold",
  AtlasPassiveMasteryMirage: "mirage",
  AtlasPassiveMasteryAzmeriForest: "viridian_wildwood",
  AtlasPassiveMasteryBeyond: "beyond",
  AtlasPassiveMasteryMagicMonsters: "magic_monsters",
  AtlasPassiveMasterySentinek: "sentinels",
  AtlasPassiveMasteryCleansingFire: "searing_exarch",
  AtlasPassiveMasteryAnomalies: "atlas_anomalies",
  AtlasPassiveMasteryLabyrinth: "labyrinth",
  AtlasPassiveMasteryElderShaper: "shaper_elder",
  AtlasPassiveMasteryConqueror: "conquerors",
  AtlasPassiveMasterySynthesis: "synthesis",
};

function deriveCategoryIdFromIcon(icon, fallbackName) {
  const base = String(icon || "")
    .split("/")
    .pop()
    .replace(/\.[^.]+$/, "");
  if (MASTERY_ICON_TO_CATEGORY_ID[base]) {
    return MASTERY_ICON_TO_CATEGORY_ID[base];
  }
  return (
    base
      .replace(/^AtlasPassiveMastery/i, "")
      .replace(/([a-z])([A-Z])/g, "$1_$2")
      .toLowerCase() || String(fallbackName || "unknown").toLowerCase()
  );
}

/**
 * 无同组 mastery 徽标的节点的语义规则归类（按精准优先级匹配到 38 类之一）。
 */
const SEMANTIC_CATEGORY_RULES = [
  { categoryId: "searing_exarch", re: /焚界者|Searing Exarch/i },
  { categoryId: "eater_of_worlds", re: /灭界者|Eater of Worlds/i },
  { categoryId: "threads", re: /丝线|Thread/i },
  { categoryId: "essence", re: /精华|被囚禁|禁锢怪物|Essence|Imprisoned Monster/i },
  { categoryId: "sacred_flora", re: /神圣植物|神圣动物|Sacred Flora|Lifeforce/i },
  { categoryId: "torment", re: /罪魂|Tormented Spirit/i },
  { categoryId: "blight", re: /菌潮|Blight/i },
  { categoryId: "expedition", re: /先祖秘藏|残骸|Expedition|Remnant/i },
  { categoryId: "breach", re: /裂隙|Breach/i },
  { categoryId: "bestiary", re: /野兽|魔物|猎魔|Bestiary|Red Beast/i },
  { categoryId: "betrayal", re: /不朽辛迪加|隐匿|Betrayal|Syndicate|Veiled/i },
  { categoryId: "divination", re: /命运卡|Divination/i },
  { categoryId: "viridian_wildwood", re: /荒林鬼灵|维里迪安荒林|Wildwood/i },
  { categoryId: "rare_monsters", re: /地图稀有怪物|Rare Monsters/i },
  { categoryId: "magic_monsters", re: /地图魔法怪物|Magic Monsters/i },
  { categoryId: "atlas_anomalies", re: /异界图鉴异象|Atlas Anomal/i },
  { categoryId: "maps", re: /地图掉落|地图词缀|地图怪物群|物品稀有度|贤主|扭转命运|毁灭游戏|创造源泉|毁灭之舞|电路超载|Map|Maven/i },
];

function classifyNodeBySemantics(node, validCategoryIds) {
  const text = `${node.name || ""} ${node.nameEn || ""} ${(node.cleanStats || []).join(" ")} ${(node.cleanStatsEn || []).join(" ")}`;
  for (const rule of SEMANTIC_CATEGORY_RULES) {
    if (validCategoryIds.has(rule.categoryId) && rule.re.test(text)) {
      return rule.categoryId;
    }
  }
  return null;
}

/**
 * 归一化圆弧起止角（顺时针较短弧，直接用于 Canvas 2D ctx.arc(..., false)）。
 */
function normalizeShortArcAngles(angleA, angleB) {
  const twoPi = Math.PI * 2;
  const a = ((angleA % twoPi) + twoPi) % twoPi;
  const b = ((angleB % twoPi) + twoPi) % twoPi;
  const min = Math.min(a, b);
  const max = Math.max(a, b);
  if (max - min > Math.PI) {
    return [max, min + twoPi];
  }
  return [min, max];
}

/**
 * 从精简双语快照构建完整的异界天赋树图与查询索引。
 */
export function buildAtlasGraph(snapshot) {
  if (!snapshot || !snapshot.nodes || !snapshot.groups) {
    throw new Error("[atlasTree/graph] 无效的天赋树快照数据");
  }

  const startNodeId = String(snapshot.startNodeId || START_NODE_ID);
  const constants = snapshot.constants || {
    PSSCentreInnerRadius: 130,
    skillsPerOrbit: [1, 6, 16, 16, 40, 72, 72],
    orbitRadii: [0, 82, 162, 335, 493, 662, 846],
  };

  const nodes = new Map();
  const allocatableIds = [];
  const allocatableSet = new Set();
  const masteryIds = [];
  const keystoneIds = [];
  const notableIds = [];
  const variantIds = [];
  const wormholeIds = [];

  const categories = new Map(); // categoryId -> info
  const groupToMasteryCategory = new Map(); // groupId -> { categoryId, masteryNodeId }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  // 第一遍：构建全部节点、世界坐标与 38 个官方 Mastery 机制类目
  for (const [id, raw] of Object.entries(snapshot.nodes)) {
    if (id === "root") continue;
    const pos = getNodeWorldPosition(raw, snapshot.groups, constants);

    if (pos.x < minX) minX = pos.x;
    if (pos.y < minY) minY = pos.y;
    if (pos.x > maxX) maxX = pos.x;
    if (pos.y > maxY) maxY = pos.y;

    const isMastery = Boolean(raw.isMastery);
    const isStart = id === startNodeId;
    const isKeystone = Boolean(raw.isKeystone);
    const isNotable = Boolean(raw.isNotable);
    const isWormhole = Boolean(raw.isWormhole);
    const isVariant = Boolean(raw.isMultipleChoiceVariant);
    const isAllocatable = !isMastery;

    let kind = "normal";
    if (isStart) kind = "start";
    else if (isMastery) kind = "mastery";
    else if (isKeystone) kind = "keystone";
    else if (isWormhole) kind = "wormhole";
    else if (isNotable) kind = "notable";

    const cleanStats = (raw.stats || []).map(cleanRichText);
    const cleanStatsEn = (raw.statsEn || []).map(cleanRichText);

    const node = {
      id,
      skill: Number(raw.skill ?? id),
      name: raw.name || "",
      nameEn: raw.nameEn || "",
      icon: raw.icon || "",
      stats: raw.stats || [],
      statsEn: raw.statsEn || [],
      cleanStats,
      cleanStatsEn,
      reminderText: raw.reminderText || [],
      reminderTextEn: raw.reminderTextEn || [],
      flavourText: raw.flavourText || [],
      group: raw.group,
      orbit: raw.orbit ?? 0,
      orbitIndex: raw.orbitIndex ?? 0,
      x: pos.x,
      y: pos.y,
      angle: pos.angle,
      kind,
      isStart,
      isAllocatable,
      isMastery,
      isKeystone,
      isNotable,
      isWormhole,
      isVariant,
      connections: raw.connections || [],
      variantEffects: (raw.variantEffects || []).map((ef) => ({
        effect: ef.effect,
        stats: ef.stats || [],
        statsEn: ef.statsEn || [],
        cleanStats: (ef.stats || []).map(cleanRichText),
        cleanStatsEn: (ef.statsEn || []).map(cleanRichText),
        reminderText: ef.reminderText || [],
        reminderTextEn: ef.reminderTextEn || [],
      })),
      out: raw.out || [],
      in: raw.in || [],
      neighbors: [],
      categoryId: null,
      categoryName: "",
      categoryNameEn: "",
      clusterId: `g_${raw.group}`,
    };

    nodes.set(id, node);

    if (isMastery) {
      masteryIds.push(id);
      const categoryId = deriveCategoryIdFromIcon(raw.icon, raw.nameEn || raw.name);
      if (!categories.has(categoryId)) {
        categories.set(categoryId, {
          id: categoryId,
          name: raw.name || categoryId,
          nameEn: raw.nameEn || categoryId,
          icon: raw.icon || "",
          masteryIds: [],
          groupIds: [],
          nodeIds: [],
          notableIds: [],
          keystoneIds: [],
          variantIds: [],
        });
      }
      const cat = categories.get(categoryId);
      cat.masteryIds.push(id);
      if (!cat.groupIds.includes(raw.group)) cat.groupIds.push(raw.group);
      groupToMasteryCategory.set(raw.group, { categoryId, masteryNodeId: id });
      node.categoryId = categoryId;
      node.categoryName = cat.name;
      node.categoryNameEn = cat.nameEn;
    } else {
      allocatableIds.push(id);
      allocatableSet.add(id);
      if (isKeystone) keystoneIds.push(id);
      if (isNotable) notableIds.push(id);
      if (isVariant) variantIds.push(id);
      if (isWormhole) wormholeIds.push(id);
    }
  }

  // 第二遍：构建无向邻接表与渲染边列表（含直线、圆弧、显式偏移圆弧、跳跃点虚线）
  const adjacencySets = new Map();
  for (const id of allocatableIds) {
    adjacencySets.set(id, new Set());
  }

  const edgeByKey = new Map();
  const wormholePairs = [];

  for (const id of allocatableIds) {
    const nodeA = nodes.get(id);
    for (const targetId of nodeA.out) {
      if (!allocatableSet.has(targetId)) continue;
      adjacencySets.get(id).add(targetId);
      adjacencySets.get(targetId).add(id);

      const a = Number(id) < Number(targetId) ? id : targetId;
      const b = Number(id) < Number(targetId) ? targetId : id;
      const edgeKey = `${a}-${b}`;
      if (edgeByKey.has(edgeKey)) continue;

      const nodeFrom = nodes.get(a);
      const nodeTo = nodes.get(b);
      let edgeKind = "straight";
      let arc = null;

      if (nodeFrom.isWormhole && nodeTo.isWormhole) {
        edgeKind = "wormhole";
        wormholePairs.push([a, b]);
      } else {
        // 核对 GGG 官方 drawPathBetweenNodes 的显式 connections 优先规则
        const connAB = nodeFrom.connections.find((c) => String(c.to) === b);
        const connBA = nodeTo.connections.find((c) => String(c.to) === a);
        const explicitConn = connAB || connBA;

        if (explicitConn && explicitConn.orbit !== undefined) {
          if (explicitConn.orbit === 0) {
            edgeKind = "straight";
          } else {
            const cx = explicitConn.orbitX;
            const cy = explicitConn.orbitY;
            const radiusOrbit = explicitConn.orbit + 1;
            const radius = constants.orbitRadii[radiusOrbit] ?? 0;
            const angA = Math.atan2(nodeFrom.y - cy, nodeFrom.x - cx);
            const angB = Math.atan2(nodeTo.y - cy, nodeTo.x - cx);
            const [startAngle, endAngle] = normalizeShortArcAngles(angA, angB);
            edgeKind = "arc";
            arc = { cx, cy, radius, startAngle, endAngle, orbit: radiusOrbit };
          }
        } else if (
          nodeFrom.group === nodeTo.group &&
          nodeFrom.orbit === nodeTo.orbit &&
          nodeFrom.orbit > 0
        ) {
          const group = snapshot.groups[String(nodeFrom.group)];
          const radius = constants.orbitRadii[nodeFrom.orbit] ?? 0;
          const [startAngle, endAngle] = normalizeShortArcAngles(nodeFrom.angle, nodeTo.angle);
          edgeKind = "arc";
          arc = {
            cx: group.x,
            cy: group.y,
            radius,
            startAngle,
            endAngle,
            orbit: nodeFrom.orbit,
          };
        }
      }

      edgeByKey.set(edgeKey, {
        id: edgeKey,
        from: a,
        to: b,
        kind: edgeKind,
        arc,
      });
    }
  }

  const adjacency = new Map();
  for (const [id, set] of adjacencySets.entries()) {
    const sorted = [...set].sort((x, y) => Number(x) - Number(y));
    adjacency.set(id, sorted);
    nodes.get(id).neighbors = sorted;
  }

  const edges = [...edgeByKey.values()];

  // 第三遍：为 969 个可点选节点归属到 38 个官方机制类目
  const validCategoryIds = new Set(categories.keys());
  const unresolvedIds = [];

  for (const id of allocatableIds) {
    const node = nodes.get(id);
    if (id === startNodeId) {
      const cat = categories.get("maps") || [...categories.values()][0];
      node.categoryId = cat.id;
      node.categoryName = cat.name;
      node.categoryNameEn = cat.nameEn;
      continue;
    }

    const directMastery = groupToMasteryCategory.get(node.group);
    if (directMastery) {
      const cat = categories.get(directMastery.categoryId);
      node.categoryId = cat.id;
      node.categoryName = cat.name;
      node.categoryNameEn = cat.nameEn;
      continue;
    }

    const semanticCatId = classifyNodeBySemantics(node, validCategoryIds);
    if (semanticCatId) {
      const cat = categories.get(semanticCatId);
      node.categoryId = cat.id;
      node.categoryName = cat.name;
      node.categoryNameEn = cat.nameEn;
      continue;
    }

    unresolvedIds.push(id);
  }

  // 对剩余未直接归类的节点（如多机制混合变体、跳跃点等），通过图 BFS 最近已归类群组节点 + 欧氏距离决胜归类
  for (const id of unresolvedIds) {
    const node = nodes.get(id);
    const visited = new Set([id]);
    let frontier = [id];
    let matchedCatId = null;

    while (frontier.length > 0 && !matchedCatId) {
      const nextFrontier = [];
      let bestDistSq = Infinity;

      for (const curId of frontier) {
        for (const nbId of adjacency.get(curId) || []) {
          if (visited.has(nbId)) continue;
          visited.add(nbId);
          const nb = nodes.get(nbId);
          if (nb && nb.categoryId && nbId !== startNodeId) {
            const dx = nb.x - node.x;
            const dy = nb.y - node.y;
            const dSq = dx * dx + dy * dy;
            if (dSq < bestDistSq) {
              bestDistSq = dSq;
              matchedCatId = nb.categoryId;
            }
          }
          nextFrontier.push(nbId);
        }
      }
      frontier = nextFrontier;
    }

    const cat = categories.get(matchedCatId || "maps") || [...categories.values()][0];
    node.categoryId = cat.id;
    node.categoryName = cat.name;
    node.categoryNameEn = cat.nameEn;
  }

  // 回填类目与星团索引
  const clusters = new Map();
  for (const id of allocatableIds) {
    const node = nodes.get(id);
    const cat = categories.get(node.categoryId);
    if (cat) {
      cat.nodeIds.push(id);
      if (node.isNotable) cat.notableIds.push(id);
      if (node.isKeystone) cat.keystoneIds.push(id);
      if (node.isVariant) cat.variantIds.push(id);
    }

    const clusterId = node.clusterId;
    if (!clusters.has(clusterId)) {
      const group = snapshot.groups[String(node.group)];
      const directMastery = groupToMasteryCategory.get(node.group);
      clusters.set(clusterId, {
        id: clusterId,
        groupId: node.group,
        x: group?.x ?? node.x,
        y: group?.y ?? node.y,
        categoryId: directMastery?.categoryId || node.categoryId,
        masteryNodeId: directMastery?.masteryNodeId || null,
        nodeIds: [],
        notableIds: [],
        keystoneIds: [],
        variantIds: [],
        wormholeIds: [],
        smallIds: [],
      });
    }
    const cluster = clusters.get(clusterId);
    cluster.nodeIds.push(id);
    if (node.isNotable) cluster.notableIds.push(id);
    else if (node.isKeystone) cluster.keystoneIds.push(id);
    else if (node.isWormhole) cluster.wormholeIds.push(id);
    else if (!node.isStart) cluster.smallIds.push(id);
    if (node.isVariant) cluster.variantIds.push(id);
  }

  // 标记过路小点（度数 >= 2 且不在含大点/基石的专属机制星团中的纯地图/丝线/基础小点）
  for (const id of allocatableIds) {
    const node = nodes.get(id);
    const cluster = clusters.get(node.clusterId);
    node.isMajor = node.isNotable || node.isKeystone || node.isVariant;
    node.isTravelCandidate =
      !node.isMajor &&
      !node.isStart &&
      (node.isWormhole || !cluster?.masteryNodeId || node.neighbors.length >= 2);
  }

  const bounds = {
    minX: Math.min(minX, snapshot.bounds?.minX ?? minX),
    minY: Math.min(minY, snapshot.bounds?.minY ?? minY),
    maxX: Math.max(maxX, snapshot.bounds?.maxX ?? maxX),
    maxY: Math.max(maxY, snapshot.bounds?.maxY ?? maxY),
  };

  const graph = {
    snapshot,
    gameVersion: snapshot.gameVersion || "3.30",
    startNodeId,
    totalPoints: snapshot.points?.totalPoints ?? 150,
    bounds,
    constants,
    sprites: snapshot.sprites || {},
    groups: snapshot.groups,
    nodes,
    allocatableIds,
    allocatableSet,
    masteryIds,
    keystoneIds,
    notableIds,
    variantIds,
    wormholeIds,
    wormholePairs,
    adjacency,
    edges,
    categories,
    clusters,
    getNode(id) {
      return nodes.get(String(id)) || null;
    },
    getNeighbors(id) {
      return adjacency.get(String(id)) || [];
    },
  };

  return graph;
}

/**
 * 双语搜索异界天赋节点（支持中文名、英文名、词缀、变体子项词缀与机制类目名）。
 */
export function searchAtlasNodes(graph, query, lang = "zh") {
  const q = String(query || "")
    .trim()
    .toLowerCase();
  if (!q) return [];

  const tokens = q.split(/\s+/).filter(Boolean);
  const results = [];

  for (const id of graph.allocatableIds) {
    if (id === graph.startNodeId) continue;
    const node = graph.nodes.get(id);
    const namePrimary = (lang === "en" ? node.nameEn : node.name).toLowerCase();
    const nameSecondary = (lang === "en" ? node.name : node.nameEn).toLowerCase();
    const catText = `${node.categoryName} ${node.categoryNameEn}`.toLowerCase();
    const statsText = `${node.cleanStats.join(" ")} ${node.cleanStatsEn.join(" ")}`.toLowerCase();
    const variantText = node.variantEffects
      .map((ef) => `${ef.cleanStats.join(" ")} ${ef.cleanStatsEn.join(" ")}`)
      .join(" ")
      .toLowerCase();

    const fullText = `${namePrimary} ${nameSecondary} ${catText} ${statsText} ${variantText}`;
    if (!tokens.every((tk) => fullText.includes(tk))) continue;

    let score = 0;
    if (namePrimary === q || nameSecondary === q) score += 100;
    else if (namePrimary.includes(q) || nameSecondary.includes(q)) score += 60;
    if (catText.includes(q)) score += 25;
    if (statsText.includes(q)) score += 20;
    if (variantText.includes(q)) score += 15;
    if (node.isKeystone) score += 12;
    else if (node.isNotable) score += 8;

    results.push({ id, node, score });
  }

  results.sort((a, b) => b.score - a.score || Number(a.id) - Number(b.id));
  return results;
}

/**
 * 多源 BFS：计算从 `sourceSet` 到目标 `targetId` 的最短路径（不含 sourceSet 中已点节点）。
 * 自动将 `graph.startNodeId` 视为已激活根锚点。
 */
export function findShortestPath(graph, fromSet, targetId, excludedSet = null) {
  const target = String(targetId);
  if (!graph.allocatableSet.has(target)) return null;
  if (target === graph.startNodeId) return [];

  const roots = new Set([graph.startNodeId]);
  if (fromSet) {
    for (const id of fromSet) {
      const s = String(id);
      if (graph.allocatableSet.has(s)) roots.add(s);
    }
  }
  if (roots.has(target)) return [];

  const excluded = excludedSet ? new Set([...excludedSet].map(String)) : null;
  if (excluded && excluded.has(target)) return null;

  const parent = new Map();
  const visited = new Set(roots);
  const queue = [...roots];
  let head = 0;

  while (head < queue.length) {
    const cur = queue[head++];
    const neighbors = graph.adjacency.get(cur) || [];
    for (let i = 0; i < neighbors.length; i += 1) {
      const nxt = neighbors[i];
      if (visited.has(nxt)) continue;
      if (excluded && excluded.has(nxt)) continue;
      visited.add(nxt);
      parent.set(nxt, cur);
      if (nxt === target) {
        const path = [];
        let p = target;
        while (p && !roots.has(p)) {
          path.push(p);
          p = parent.get(p);
        }
        path.reverse();
        return path;
      }
      queue.push(nxt);
    }
  }

  return null;
}

/**
 * 单源或多源 BFS 计算全图最短距离表与前驱表（用于 Steiner Tree 求解器加速）。
 */
export function bfsDistanceMap(graph, sourceIds, excludedSet = null) {
  const dist = new Map();
  const prev = new Map();
  const queue = [];

  for (const rawId of sourceIds) {
    const id = String(rawId);
    if (!graph.allocatableSet.has(id)) continue;
    if (excludedSet && excludedSet.has(id) && id !== graph.startNodeId) continue;
    if (!dist.has(id)) {
      dist.set(id, 0);
      queue.push(id);
    }
  }

  let head = 0;
  while (head < queue.length) {
    const cur = queue[head++];
    const nextDist = dist.get(cur) + 1;
    const neighbors = graph.adjacency.get(cur) || [];
    for (let i = 0; i < neighbors.length; i += 1) {
      const nxt = neighbors[i];
      if (dist.has(nxt)) continue;
      if (excludedSet && excludedSet.has(nxt)) continue;
      dist.set(nxt, nextDist);
      prev.set(nxt, cur);
      queue.push(nxt);
    }
  }

  return { dist, prev };
}

/**
 * 裁剪所有与起点 `29045` 断连的悬空节点（返回的新集合不含起点 `29045`）。
 */
export function pruneDisconnectedNodes(graph, allocatedSet) {
  const active = new Set();
  for (const id of allocatedSet || []) {
    const s = String(id);
    if (s !== graph.startNodeId && graph.allocatableSet.has(s)) {
      active.add(s);
    }
  }

  const reachable = new Set([graph.startNodeId]);
  const queue = [graph.startNodeId];
  let head = 0;

  while (head < queue.length) {
    const cur = queue[head++];
    const neighbors = graph.adjacency.get(cur) || [];
    for (let i = 0; i < neighbors.length; i += 1) {
      const nxt = neighbors[i];
      if (!active.has(nxt) || reachable.has(nxt)) continue;
      reachable.add(nxt);
      queue.push(nxt);
    }
  }

  const kept = new Set();
  const removed = [];
  for (const id of active) {
    if (reachable.has(id)) kept.add(id);
    else removed.push(id);
  }
  removed.sort((a, b) => Number(a) - Number(b));

  return { kept, removed };
}

/**
 * 检查已点集合是否全部从起点 `29045` 连通。
 */
export function isConnectedToStart(graph, allocatedSet) {
  const { removed } = pruneDisconnectedNodes(graph, allocatedSet);
  return removed.length === 0;
}

/**
 * 添加目标节点并自动补齐到当前已点树（含起点 `29045`）的最短路径。
 */
export function ensureConnectedAdd(graph, allocatedSet, targetId, excludedSet = null) {
  const target = String(targetId);
  const current = new Set();
  for (const id of allocatedSet || []) {
    const s = String(id);
    if (s !== graph.startNodeId && graph.allocatableSet.has(s)) {
      current.add(s);
    }
  }

  if (target === graph.startNodeId) {
    return { allocated: current, added: [], reachable: true };
  }
  if (!graph.allocatableSet.has(target)) {
    return { allocated: current, added: [], reachable: false };
  }
  if (current.has(target)) {
    return { allocated: current, added: [], reachable: true };
  }

  const path = findShortestPath(graph, current, target, excludedSet);
  if (!path) {
    return { allocated: current, added: [], reachable: false };
  }

  const next = new Set(current);
  for (const id of path) {
    if (id !== graph.startNodeId) next.add(id);
  }
  return { allocated: next, added: path, reachable: true };
}
