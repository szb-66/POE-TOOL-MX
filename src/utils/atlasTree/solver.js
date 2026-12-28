/**
 * PoE 3.30 异界天赋盘毫秒级近似 Steiner Tree + 预算优雅裁剪求解引擎，
 * 以及画布交互点亮/取消节点助手。
 *
 * 性能优化：
 * - 在 graph 上惰性缓存紧凑整数索引图（Int32Array 邻接表 + Uint8Array 标记），
 *   消除高频 BFS 中的字符串哈希与 Map/Set 分配开销，单次求解耗时典型 1~6 ms；
 * - 增量装入阶段直接复用当前连通树增量扩展，目标定型后统一执行 1-opt 过路换路与
 *   跳跃点快捷通道优化，若 1-opt 释放出新预算则尝试回填未装入的高优先级目标；
 * - 严格禁止无意中穿过未选中的基石（避免引入意外负面效果）。
 */

import {
  ensureConnectedAdd,
  pruneDisconnectedNodes,
} from "./graph.js";
import {
  MUTUAL_EXCLUSION_RULES,
  SECONDARY_BY_ID,
  STRATEGY_BY_ID,
  analyzeAtlasRisks,
  resolveVariantSelections,
  summarizeAtlasStats,
} from "./semantics.js";

const INDEX_CACHE = new WeakMap();

/**
 * 评估作为过路点时的附加收益分（用于等距离最短路打破平局：优先走词缀效果/地图/怪物群/丝线小点）。
 */
function computeTravelBonus(node) {
  if (!node) return 0;
  if (node.isWormhole) return 3;
  if (node.isNotable) return 4;
  if (node.isKeystone) return -100;
  const text = node.cleanStats.join(" ");
  if (/外延词缀.*效果/.test(text)) return 5;
  if (/地图数量提高|提高 1 阶/.test(text)) return 4;
  if (/怪物群规模/.test(text)) return 3;
  if (/丝线数量提高/.test(text)) return 2;
  return 1;
}

/**
 * 为 graph 惰性构建并缓存整数下标紧凑图结构（仅首次构建约 0.3 ms）。
 */
function getFastGraph(graph) {
  let fast = INDEX_CACHE.get(graph);
  if (fast) return fast;

  const ids = graph.allocatableIds;
  const n = ids.length;
  const idToIdx = new Map();
  for (let i = 0; i < n; i += 1) {
    idToIdx.set(ids[i], i);
  }

  const startIdx = idToIdx.get(graph.startNodeId);
  const adjOffsets = new Int32Array(n + 1);
  let totalEdges = 0;
  for (let i = 0; i < n; i += 1) {
    totalEdges += (graph.adjacency.get(ids[i]) || []).length;
  }
  const adjFlat = new Int32Array(totalEdges);
  const isKeystone = new Uint8Array(n);
  const travelBonus = new Int16Array(n);

  let cursor = 0;
  for (let i = 0; i < n; i += 1) {
    adjOffsets[i] = cursor;
    const node = graph.nodes.get(ids[i]);
    isKeystone[i] = node.isKeystone ? 1 : 0;
    travelBonus[i] = computeTravelBonus(node);
    const neighbors = graph.adjacency.get(ids[i]) || [];
    for (let j = 0; j < neighbors.length; j += 1) {
      adjFlat[cursor++] = idToIdx.get(neighbors[j]);
    }
  }
  adjOffsets[n] = cursor;

  // 预分配复用工作缓冲区（单线程同步求解安全复用，零 GC 抖动）
  const dist = new Int32Array(n);
  const score = new Int32Array(n);
  const parent = new Int32Array(n);
  const queue = new Int32Array(n);
  const deg = new Int32Array(n);
  const visitStamp = new Int32Array(n);

  fast = {
    n,
    ids,
    idToIdx,
    startIdx,
    adjOffsets,
    adjFlat,
    isKeystone,
    travelBonus,
    dist,
    score,
    parent,
    queue,
    deg,
    visitStamp,
    stamp: 0,
  };
  INDEX_CACHE.set(graph, fast);
  return fast;
}

/**
 * 极速多源 BFS：从 `treeMask` 中所有节点出发，找到 `remainingMask` 中最近的节点及其路径。
 */
function fastFindNearestTarget(fast, treeMask, remainingMask, excludedMask, terminalMask) {
  const { n, adjOffsets, adjFlat, isKeystone, travelBonus, dist, score, parent, queue } = fast;

  dist.fill(-1);
  let head = 0;
  let tail = 0;

  for (let i = 0; i < n; i += 1) {
    if (treeMask[i]) {
      dist[i] = 0;
      score[i] = 0;
      parent[i] = -1;
      queue[tail++] = i;
    }
  }

  let bestTarget = -1;
  let bestDist = 0x7fffffff;
  let bestScore = -0x7fffffff;

  while (head < tail) {
    const cur = queue[head++];
    const curDist = dist[cur];
    if (curDist >= bestDist) break;

    const curScore = score[cur];
    const startE = adjOffsets[cur];
    const endE = adjOffsets[cur + 1];

    for (let e = startE; e < endE; e += 1) {
      const nxt = adjFlat[e];
      if (excludedMask[nxt]) continue;
      if (isKeystone[nxt] && !terminalMask[nxt] && !treeMask[nxt]) continue;

      const nextDist = curDist + 1;
      const nextScore = curScore + travelBonus[nxt];
      const prevDist = dist[nxt];

      if (prevDist === -1) {
        dist[nxt] = nextDist;
        score[nxt] = nextScore;
        parent[nxt] = cur;
        if (remainingMask[nxt]) {
          if (nextDist < bestDist || (nextDist === bestDist && nextScore > bestScore)) {
            bestDist = nextDist;
            bestTarget = nxt;
            bestScore = nextScore;
          }
        }
        queue[tail++] = nxt;
      } else if (prevDist === nextDist && nextScore > score[nxt]) {
        score[nxt] = nextScore;
        parent[nxt] = cur;
        if (remainingMask[nxt] && nextDist === bestDist && nextScore > bestScore) {
          bestTarget = nxt;
          bestScore = nextScore;
        }
      }
    }
  }

  if (bestTarget === -1) return null;

  const path = [];
  let p = bestTarget;
  while (p !== -1 && !treeMask[p]) {
    path.push(p);
    p = parent[p];
  }
  path.reverse();
  return { targetIdx: bestTarget, path };
}

/**
 * 剪去所有既非起点也非终端的度数为 1 叶子节点（O(V+E) 队列拓扑剪枝）。
 */
function fastPruneNonTerminalLeaves(fast, treeMask, terminalMask) {
  const { n, startIdx, adjOffsets, adjFlat, deg, queue } = fast;
  let tail = 0;

  for (let i = 0; i < n; i += 1) {
    if (!treeMask[i]) {
      deg[i] = 0;
      continue;
    }
    let d = 0;
    for (let e = adjOffsets[i]; e < adjOffsets[i + 1]; e += 1) {
      if (treeMask[adjFlat[e]]) d += 1;
    }
    deg[i] = d;
    if (d <= 1 && i !== startIdx && !terminalMask[i]) {
      queue[tail++] = i;
    }
  }

  let head = 0;
  while (head < tail) {
    const u = queue[head++];
    if (!treeMask[u] || u === startIdx || terminalMask[u]) continue;
    treeMask[u] = 0;
    for (let e = adjOffsets[u]; e < adjOffsets[u + 1]; e += 1) {
      const v = adjFlat[e];
      if (!treeMask[v]) continue;
      deg[v] -= 1;
      if (deg[v] <= 1 && v !== startIdx && !terminalMask[v]) {
        queue[tail++] = v;
      }
    }
  }
}

/**
 * 移除非连通分量（仅保留从起点可达部分）。
 */
function fastKeepConnectedToStart(fast, treeMask) {
  const { n, startIdx, adjOffsets, adjFlat, queue, visitStamp } = fast;
  fast.stamp += 1;
  const stamp = fast.stamp;

  let head = 0;
  let tail = 0;
  if (treeMask[startIdx]) {
    visitStamp[startIdx] = stamp;
    queue[tail++] = startIdx;
  }

  while (head < tail) {
    const cur = queue[head++];
    for (let e = adjOffsets[cur]; e < adjOffsets[cur + 1]; e += 1) {
      const nxt = adjFlat[e];
      if (treeMask[nxt] && visitStamp[nxt] !== stamp) {
        visitStamp[nxt] = stamp;
        queue[tail++] = nxt;
      }
    }
  }

  for (let i = 0; i < n; i += 1) {
    if (treeMask[i] && visitStamp[i] !== stamp) {
      treeMask[i] = 0;
    }
  }
}

function countMask(mask) {
  let c = 0;
  for (let i = 0; i < mask.length; i += 1) c += mask[i];
  return c;
}

/**
 * 在已有连通树基础上快速执行贪心 Prim 补齐剩余终端。
 */
function fastGreedySteiner(fast, terminalIndices, excludedMask, seedMask = null) {
  const { n, startIdx } = fast;
  const treeMask = seedMask ? new Uint8Array(seedMask) : new Uint8Array(n);
  treeMask[startIdx] = 1;

  const terminalMask = new Uint8Array(n);
  const remainingMask = new Uint8Array(n);
  let remainingCount = 0;

  for (let i = 0; i < terminalIndices.length; i += 1) {
    const idx = terminalIndices[i];
    if (idx === startIdx || excludedMask[idx]) continue;
    terminalMask[idx] = 1;
    if (!treeMask[idx]) {
      remainingMask[idx] = 1;
      remainingCount += 1;
    }
  }

  while (remainingCount > 0) {
    const hit = fastFindNearestTarget(fast, treeMask, remainingMask, excludedMask, terminalMask);
    if (!hit) break;
    for (let i = 0; i < hit.path.length; i += 1) {
      const pIdx = hit.path[i];
      treeMask[pIdx] = 1;
      if (remainingMask[pIdx]) {
        remainingMask[pIdx] = 0;
        remainingCount -= 1;
      }
    }
  }

  fastPruneNonTerminalLeaves(fast, treeMask, terminalMask);
  return { treeMask, size: countMask(treeMask) };
}

/**
 * 极速 1-opt 换路优化：
 * 1. 尝试以距离起点最远的 2 个跨象限终端作为初始锚点重跑 Prim（主动触发跳跃点快捷通道）；
 * 2. 对每个终端做一轮单点拆解重连 1-opt 检查，择优保留总点数更小的连通树。
 */
function fastOptimizeSteinerTree(fast, baseTreeMask, terminalIndices, excludedMask) {
  const { n, startIdx, adjOffsets, adjFlat, isKeystone, dist, parent, queue } = fast;
  const terminalMask = new Uint8Array(n);
  for (let i = 0; i < terminalIndices.length; i += 1) {
    const idx = terminalIndices[i];
    if (idx !== startIdx && !excludedMask[idx]) terminalMask[idx] = 1;
  }

  let bestMask = new Uint8Array(baseTreeMask);
  let bestSize = countMask(bestMask);

  if (terminalIndices.length < 2) {
    return { treeMask: bestMask, size: bestSize };
  }

  // Pass A: 单源 BFS 从起点找最远的 2 个目标，以它们为先锚点尝试另一条拓扑（极易触发跳跃点省点）
  dist.fill(-1);
  parent.fill(-1);
  dist[startIdx] = 0;
  queue[0] = startIdx;
  let head = 0;
  let tail = 1;
  while (head < tail) {
    const cur = queue[head++];
    const nd = dist[cur] + 1;
    for (let e = adjOffsets[cur]; e < adjOffsets[cur + 1]; e += 1) {
      const nxt = adjFlat[e];
      if (dist[nxt] !== -1 || excludedMask[nxt]) continue;
      if (isKeystone[nxt] && !terminalMask[nxt]) continue;
      dist[nxt] = nd;
      parent[nxt] = cur;
      queue[tail++] = nxt;
    }
  }

  const farAnchors = terminalIndices
    .filter((idx) => dist[idx] > 0)
    .sort((a, b) => dist[b] - dist[a])
    .slice(0, 2);

  // 注意：fast.parent 为共享复用缓冲区，调用 fastGreedySteiner 前必须先提取锚点路径快照
  const anchorPaths = farAnchors.map((anchor) => {
    const path = [];
    let p = anchor;
    while (p !== -1) {
      path.push(p);
      p = parent[p];
    }
    return path;
  });

  for (const anchorPath of anchorPaths) {
    const seed = new Uint8Array(n);
    for (let i = 0; i < anchorPath.length; i += 1) {
      seed[anchorPath[i]] = 1;
    }
    const alt = fastGreedySteiner(fast, terminalIndices, excludedMask, seed);
    if (alt.size < bestSize) {
      bestMask = alt.treeMask;
      bestSize = alt.size;
    }
  }

  // Pass B: 单轮 1-opt 局部重接优化（拆下每个终端及其独占通道后重新最短路接入）
  const tempMask = new Uint8Array(n);
  const reducedTermMask = new Uint8Array(n);
  const missingMask = new Uint8Array(n);

  for (let pass = 0; pass < 2; pass += 1) {
    let improved = false;
    for (let i = 0; i < terminalIndices.length; i += 1) {
      const termIdx = terminalIndices[i];
      if (!bestMask[termIdx]) continue;

      tempMask.set(bestMask);
      tempMask[termIdx] = 0;
      fastKeepConnectedToStart(fast, tempMask);

      reducedTermMask.set(terminalMask);
      reducedTermMask[termIdx] = 0;
      fastPruneNonTerminalLeaves(fast, tempMask, reducedTermMask);

      missingMask.fill(0);
      let missingCount = 0;
      for (let j = 0; j < terminalIndices.length; j += 1) {
        const t = terminalIndices[j];
        if (terminalMask[t] && !tempMask[t]) {
          missingMask[t] = 1;
          missingCount += 1;
        }
      }

      while (missingCount > 0) {
        const hit = fastFindNearestTarget(fast, tempMask, missingMask, excludedMask, terminalMask);
        if (!hit) break;
        for (let k = 0; k < hit.path.length; k += 1) {
          const pIdx = hit.path[k];
          tempMask[pIdx] = 1;
          if (missingMask[pIdx]) {
            missingMask[pIdx] = 0;
            missingCount -= 1;
          }
        }
      }

      if (missingCount === 0) {
        fastPruneNonTerminalLeaves(fast, tempMask, terminalMask);
        const candSize = countMask(tempMask);
        if (candSize < bestSize) {
          bestMask.set(tempMask);
          bestSize = candSize;
          improved = true;
        }
      }
    }
    if (!improved) break;
  }

  return { treeMask: bestMask, size: bestSize };
}

/**
 * 解析并消解主玩法与副模块之间的互斥冲突。
 */
function resolveModuleConflicts(mainStrategyId, rawSecondaryIds) {
  const conflictNotes = [];
  const activeSecondary = [];
  const seen = new Set();

  for (const id of rawSecondaryIds || []) {
    if (!SECONDARY_BY_ID.has(id) || seen.has(id)) continue;
    seen.add(id);
    activeSecondary.push(id);
  }

  const orderedIds = mainStrategyId ? [mainStrategyId, ...activeSecondary] : [...activeSecondary];
  const removedIds = new Set();

  for (const rule of MUTUAL_EXCLUSION_RULES) {
    const leftPresent = orderedIds.filter((id) => !removedIds.has(id) && rule.left.includes(id));
    const rightPresent = orderedIds.filter((id) => !removedIds.has(id) && rule.right.includes(id));
    if (leftPresent.length > 0 && rightPresent.length > 0) {
      const leftFirstIdx = orderedIds.indexOf(leftPresent[0]);
      const rightFirstIdx = orderedIds.indexOf(rightPresent[0]);
      const toRemove = leftFirstIdx < rightFirstIdx ? rightPresent : leftPresent;
      for (const id of toRemove) {
        if (id !== mainStrategyId) {
          removedIds.add(id);
        }
      }
      conflictNotes.push(rule.reason);
    }
  }

  return {
    resolvedSecondaryIds: activeSecondary.filter((id) => !removedIds.has(id)),
    removedSecondaryIds: activeSecondary.filter((id) => removedIds.has(id)),
    conflictNotes,
  };
}

/**
 * 核心策略配盘求解器。
 */
export function solveAtlasPlan(graph, options = {}) {
  const t0 = typeof performance !== "undefined" ? performance.now() : Date.now();
  const fast = getFastGraph(graph);
  const { n, ids, idToIdx, startIdx } = fast;

  const maxTotal = graph.totalPoints || 150;
  const rawBudget = options.budget == null ? 125 : Number(options.budget);
  const budget = Math.max(
    0,
    Math.min(maxTotal, Math.floor(Number.isFinite(rawBudget) ? rawBudget : 125))
  );

  const mainStrategyId =
    options.mainStrategyId && STRATEGY_BY_ID.has(options.mainStrategyId)
      ? options.mainStrategyId
      : null;
  const mainStrategy = mainStrategyId ? STRATEGY_BY_ID.get(mainStrategyId) : null;

  const { resolvedSecondaryIds, removedSecondaryIds, conflictNotes } = resolveModuleConflicts(
    mainStrategyId,
    options.secondaryModuleIds || []
  );

  const startId = graph.startNodeId;
  const excludedMask = new Uint8Array(n);
  for (const rawId of options.excludedNodeIds || []) {
    const idx = idToIdx.get(String(rawId));
    if (idx !== undefined && idx !== startIdx) {
      excludedMask[idx] = 1;
    }
  }

  const lockedNodeIds = [];
  for (const rawId of options.lockedNodeIds || []) {
    const id = String(rawId);
    const idx = idToIdx.get(id);
    if (idx === undefined || idx === startIdx) continue;
    if (excludedMask[idx]) {
      conflictNotes.push(`节点 ${graph.getNode(id)?.name || id} 同时在锁定与排除列表中，已按排除处理。`);
      continue;
    }
    if (!lockedNodeIds.includes(id)) lockedNodeIds.push(id);
  }

  const toValidIndices = (nodeIds) => {
    const res = [];
    for (const rawId of nodeIds || []) {
      const idx = idToIdx.get(String(rawId));
      if (idx !== undefined && idx !== startIdx && !excludedMask[idx]) {
        res.push(idx);
      }
    }
    return res;
  };

  // 构建 6 级优先级目标组
  const tiers = [];
  if (lockedNodeIds.length > 0) {
    tiers.push({
      tier: 0,
      sourceId: "__locked__",
      sourceName: "手动锁定节点",
      indices: toValidIndices(lockedNodeIds),
    });
  }
  if (mainStrategy) {
    tiers.push({
      tier: 1,
      sourceId: mainStrategy.id,
      sourceName: mainStrategy.name,
      indices: toValidIndices(mainStrategy.coreNodeIds),
    });
    if (mainStrategy.recommendedNodeIds?.length) {
      tiers.push({
        tier: 2,
        sourceId: mainStrategy.id,
        sourceName: mainStrategy.name,
        indices: toValidIndices(mainStrategy.recommendedNodeIds),
      });
    }
  }
  for (const modId of resolvedSecondaryIds) {
    const mod = SECONDARY_BY_ID.get(modId);
    if (!mod) continue;
    tiers.push({
      tier: 3,
      sourceId: mod.id,
      sourceName: mod.name,
      indices: toValidIndices(mod.coreNodeIds),
    });
  }
  if (mainStrategy?.optionalNodeIds?.length) {
    tiers.push({
      tier: 4,
      sourceId: mainStrategy.id,
      sourceName: mainStrategy.name,
      indices: toValidIndices(mainStrategy.optionalNodeIds),
    });
  }
  for (const modId of resolvedSecondaryIds) {
    const mod = SECONDARY_BY_ID.get(modId);
    if (!mod || !mod.optionalNodeIds?.length) continue;
    tiers.push({
      tier: 5,
      sourceId: mod.id,
      sourceName: mod.name,
      indices: toValidIndices(mod.optionalNodeIds),
    });
  }

  // 阶段 1：极速增量装入各优先级目标（不超预算）
  const chosenSet = new Set();
  const chosenList = [];
  const droppedHighPriority = []; // 若 1-opt 释放出新点数，可尝试回填

  let currentMask = new Uint8Array(n);
  currentMask[startIdx] = 1;
  let currentSize = 1;

  const terminalMask = new Uint8Array(n);

  for (const group of tiers) {
    const fresh = group.indices.filter((idx) => !chosenSet.has(idx));
    if (fresh.length === 0) continue;

    // 先做一次整层增量扩展试探
    const candTerminals = [...chosenList, ...fresh];
    const cand = fastGreedySteiner(fast, candTerminals, excludedMask, currentMask);
    const candPoints = cand.size - 1;

    if (candPoints <= budget) {
      const unreachableInGroup = [];
      for (const idx of fresh) {
        if (cand.treeMask[idx]) {
          chosenSet.add(idx);
          chosenList.push(idx);
          terminalMask[idx] = 1;
        } else {
          unreachableInGroup.push(idx);
        }
      }
      currentMask = cand.treeMask;
      currentSize = cand.size;
      if (unreachableInGroup.length > 0 && (group.tier === 0 || group.tier === 1)) {
        conflictNotes.push(
          `已严格避开排除节点，${group.sourceName} 中有 ${unreachableInGroup.length} 个被阻断的目标节点已自动跳过。`
        );
      }
      continue;
    }

    // 整层超预算时，先对当前已装入树做一次 1-opt 紧缩，再逐点按距离贪心装入
    if (chosenList.length >= 2) {
      const tightened = fastOptimizeSteinerTree(fast, currentMask, chosenList, excludedMask);
      currentMask = tightened.treeMask;
      currentSize = tightened.size;
    }

    const poolMask = new Uint8Array(n);
    const allTermMask = new Uint8Array(terminalMask);
    let poolCount = 0;
    for (const idx of fresh) {
      poolMask[idx] = 1;
      allTermMask[idx] = 1;
      poolCount += 1;
    }

    let keptInGroup = 0;
    const droppedInGroup = [];

    while (poolCount > 0) {
      const hit = fastFindNearestTarget(fast, currentMask, poolMask, excludedMask, allTermMask);
      if (!hit) {
        for (const idx of fresh) {
          if (poolMask[idx]) droppedInGroup.push(idx);
        }
        break;
      }

      poolMask[hit.targetIdx] = 0;
      poolCount -= 1;

      const addedCost = hit.path.length;
      if (currentSize - 1 + addedCost <= budget) {
        for (let i = 0; i < hit.path.length; i += 1) {
          const pIdx = hit.path[i];
          if (!currentMask[pIdx]) {
            currentMask[pIdx] = 1;
            currentSize += 1;
          }
        }
        chosenSet.add(hit.targetIdx);
        chosenList.push(hit.targetIdx);
        terminalMask[hit.targetIdx] = 1;
        keptInGroup += 1;
      } else {
        droppedInGroup.push(hit.targetIdx);
        droppedHighPriority.push({ tier: group.tier, idx: hit.targetIdx });
      }
    }

    if (group.tier === 0 && droppedInGroup.length > 0) {
      conflictNotes.push(
        `预算 ${budget} 点不足以同时点亮全部锁定节点（完整连通约需 ${candPoints} 点），已优先保留 ${keptInGroup}/${fresh.length} 个锁定节点。`
      );
    } else if (group.tier === 1 && droppedInGroup.length > 0) {
      conflictNotes.push(
        `预算 ${budget} 点较紧张，主玩法「${group.sourceName}」已优先保留 ${keptInGroup}/${fresh.length} 个灵魂大点（完整核心约需 ${candPoints} 点）。`
      );
    }
  }

  // 阶段 2：最终 1-opt 过路换路与跳跃点优化
  if (chosenList.length >= 2) {
    const optimized = fastOptimizeSteinerTree(fast, currentMask, chosenList, excludedMask);
    currentMask = optimized.treeMask;
    currentSize = optimized.size;

    // 若 1-opt 省出了点数且此前有被裁掉的目标，按原优先级尝试回填
    if (droppedHighPriority.length > 0 && currentSize - 1 < budget) {
      const backfillPool = new Uint8Array(n);
      const extTermMask = new Uint8Array(terminalMask);
      for (const item of droppedHighPriority) {
        if (!chosenSet.has(item.idx)) {
          backfillPool[item.idx] = 1;
          extTermMask[item.idx] = 1;
        }
      }
      for (const item of droppedHighPriority) {
        if (chosenSet.has(item.idx) || excludedMask[item.idx]) continue;
        const singleMask = new Uint8Array(n);
        singleMask[item.idx] = 1;
        const hit = fastFindNearestTarget(fast, currentMask, singleMask, excludedMask, extTermMask);
        if (hit && currentSize - 1 + hit.path.length <= budget) {
          for (let i = 0; i < hit.path.length; i += 1) {
            if (!currentMask[hit.path[i]]) {
              currentMask[hit.path[i]] = 1;
              currentSize += 1;
            }
          }
          chosenSet.add(item.idx);
          chosenList.push(item.idx);
          terminalMask[item.idx] = 1;
        }
      }
    }
  }

  const allocatedNodeIds = [];
  for (let i = 0; i < n; i += 1) {
    if (currentMask[i] && i !== startIdx) {
      allocatedNodeIds.push(ids[i]);
    }
  }
  allocatedNodeIds.sort((a, b) => Number(a) - Number(b));

  const allocatedSet = new Set(allocatedNodeIds);
  const usedPoints = allocatedNodeIds.length;

  // 解析 33 变体大点默认子项（用户显式指定 > 当前服实时行情最优 > 策略静态默认）
  const variants = resolveVariantSelections(graph, allocatedNodeIds, {
    mainStrategyId,
    secondaryModuleIds: resolvedSecondaryIds,
    preferredVariants: options.preferredVariants || {},
    marketRecommendedVariants: options.marketRecommendedVariants || {},
  });

  // 识别被目标大点激活的星团群组（同星团的前置小点属于功能核心点，而非纯过路通道点）
  const activeClusterGroups = new Set();
  for (const idx of chosenList) {
    const node = graph.nodes.get(ids[idx]);
    if (node) activeClusterGroups.add(node.group);
  }

  let majorPoints = 0;
  let corePoints = 0;
  let travelPoints = 0;
  for (const id of allocatedNodeIds) {
    const node = graph.nodes.get(id);
    const isMajor = node.isNotable || node.isKeystone || node.isVariant;
    if (isMajor) majorPoints += 1;
    if (
      isMajor ||
      chosenSet.has(idToIdx.get(id)) ||
      (!node.isWormhole && activeClusterGroups.has(node.group) && graph.clusters.get(node.clusterId)?.masteryNodeId)
    ) {
      corePoints += 1;
    } else {
      travelPoints += 1;
    }
  }
  const travelRatio = usedPoints > 0 ? Number((travelPoints / usedPoints).toFixed(4)) : 0;

  // 统计 activeModules 与 trimmedModules
  const activeModules = [];
  const trimmedModules = [];

  if (mainStrategy) {
    const mainCoreKept = mainStrategy.coreNodeIds.filter((id) => allocatedSet.has(id)).length;
    const mainAll = [
      ...mainStrategy.coreNodeIds,
      ...(mainStrategy.recommendedNodeIds || []),
      ...(mainStrategy.optionalNodeIds || []),
    ];
    const mainKeptTotal = mainAll.filter((id) => allocatedSet.has(id)).length;
    activeModules.push({
      id: mainStrategy.id,
      name: mainStrategy.name,
      role: "main",
      keptCount: mainKeptTotal,
      totalCount: mainAll.length,
      coreKept: mainCoreKept,
      coreTotal: mainStrategy.coreNodeIds.length,
    });
    if (mainKeptTotal < mainAll.length) {
      trimmedModules.push({
        id: mainStrategy.id,
        name: mainStrategy.name,
        role: "main",
        reason: "budget_trim",
        keptCount: mainKeptTotal,
        totalCount: mainAll.length,
      });
    }
  }

  for (const modId of resolvedSecondaryIds) {
    const mod = SECONDARY_BY_ID.get(modId);
    if (!mod) continue;
    const allIds = [...mod.coreNodeIds, ...(mod.optionalNodeIds || [])];
    const keptCount = allIds.filter((id) => allocatedSet.has(id)).length;
    const coreKept = mod.coreNodeIds.filter((id) => allocatedSet.has(id)).length;
    if (keptCount > 0) {
      activeModules.push({
        id: mod.id,
        name: mod.name,
        role: "secondary",
        keptCount,
        totalCount: allIds.length,
        coreKept,
        coreTotal: mod.coreNodeIds.length,
      });
    }
    if (keptCount < allIds.length) {
      trimmedModules.push({
        id: mod.id,
        name: mod.name,
        role: "secondary",
        reason: keptCount === 0 ? "budget_excluded" : "budget_partial",
        keptCount,
        totalCount: allIds.length,
      });
    }
  }

  for (const modId of removedSecondaryIds) {
    const mod = SECONDARY_BY_ID.get(modId);
    if (!mod) continue;
    trimmedModules.push({
      id: mod.id,
      name: mod.name,
      role: "secondary",
      reason: "mutual_exclusion",
      keptCount: 0,
      totalCount: mod.coreNodeIds.length + (mod.optionalNodeIds?.length || 0),
    });
  }

  const lang = options.lang || "zh";
  const statsSummary = summarizeAtlasStats(allocatedNodeIds, variants, graph, lang);
  const riskWarnings = analyzeAtlasRisks(allocatedNodeIds, variants, graph, lang);

  const usedWormholePairs = graph.wormholePairs.filter(
    ([a, b]) => allocatedSet.has(a) && allocatedSet.has(b)
  );

  const solveMs = Number(
    ((typeof performance !== "undefined" ? performance.now() : Date.now()) - t0).toFixed(2)
  );

  return {
    allocatedNodeIds,
    variants,
    usedPoints,
    budget,
    remainingPoints: Math.max(0, budget - usedPoints),
    majorPoints,
    corePoints,
    travelPoints,
    travelRatio,
    usedWormholePairs,
    activeModules,
    trimmedModules,
    conflictNotes,
    statsSummary,
    riskWarnings,
    solveMs,
  };
}

/**
 * 画布交互辅助：点击节点切换状态。
 * - 点击起点 `29045`：不可取消，原样返回；
 * - 点击未点亮节点：自动补齐到现有已点树（含起点 `29045`）的最短路径；
 * - 点击已点亮节点：移除该节点并自动裁剪所有因此与起点 `29045` 断连的悬空分支。
 */
export function toggleAtlasNode(graph, currentAllocatedSet, nodeId, options = {}) {
  const target = String(nodeId);
  const startId = graph.startNodeId;

  const normalized = new Set();
  for (const id of currentAllocatedSet || []) {
    const s = String(id);
    if (s !== startId && graph.allocatableSet.has(s)) {
      normalized.add(s);
    }
  }

  if (target === startId || !graph.allocatableSet.has(target)) {
    return {
      allocated: [...normalized].sort((a, b) => Number(a) - Number(b)),
      allocatedSet: normalized,
      changed: false,
      action: "noop",
      added: [],
      removed: [],
    };
  }

  if (normalized.has(target)) {
    const withoutTarget = new Set(normalized);
    withoutTarget.delete(target);
    const { kept, removed: pruned } = pruneDisconnectedNodes(graph, withoutTarget);
    const removed = [target, ...pruned].sort((a, b) => Number(a) - Number(b));
    return {
      allocated: [...kept].sort((a, b) => Number(a) - Number(b)),
      allocatedSet: kept,
      changed: true,
      action: "remove",
      added: [],
      removed,
    };
  }

  const excludedSet = options.excludedNodeIds ? new Set(options.excludedNodeIds.map(String)) : null;
  const { allocated, added, reachable } = ensureConnectedAdd(graph, normalized, target, excludedSet);
  if (!reachable) {
    return {
      allocated: [...normalized].sort((a, b) => Number(a) - Number(b)),
      allocatedSet: normalized,
      changed: false,
      action: "unreachable",
      added: [],
      removed: [],
    };
  }

  const maxPoints = options.maxPoints ?? graph.totalPoints ?? 150;
  if (options.enforceBudget && allocated.size > maxPoints) {
    return {
      allocated: [...normalized].sort((a, b) => Number(a) - Number(b)),
      allocatedSet: normalized,
      changed: false,
      action: "budget_exceeded",
      added: [],
      removed: [],
      requiredPoints: allocated.size,
      maxPoints,
    };
  }

  return {
    allocated: [...allocated].sort((a, b) => Number(a) - Number(b)),
    allocatedSet: allocated,
    changed: added.length > 0,
    action: "add",
    added,
    removed: [],
    exceedsMaxPoints: allocated.size > maxPoints,
  };
}
