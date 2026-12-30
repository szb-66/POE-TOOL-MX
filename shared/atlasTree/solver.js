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
  const isSmallNode = new Uint8Array(n);
  const clusterHasMastery = new Uint8Array(n);
  const nodeClusterId = new Array(n);
  const nodeCategoryId = new Array(n);
  const travelBonus = new Int16Array(n);
  const clusterSmallIndices = new Map();
  const explicitModEffectSmallList = [];
  const mavenSmallList = [];
  const searingExarchNoMasterySmallList = [];

  let cursor = 0;
  for (let i = 0; i < n; i += 1) {
    adjOffsets[i] = cursor;
    const node = graph.nodes.get(ids[i]);
    const cluster = graph.clusters.get(node.clusterId);
    const hasMastery = Boolean(cluster?.masteryNodeId);
    const isSmall =
      !node.isStart &&
      !node.isNotable &&
      !node.isKeystone &&
      !node.isVariant &&
      !node.isWormhole;

    isKeystone[i] = node.isKeystone ? 1 : 0;
    isSmallNode[i] = isSmall ? 1 : 0;
    clusterHasMastery[i] = hasMastery ? 1 : 0;
    nodeClusterId[i] = node.clusterId;
    nodeCategoryId[i] = node.categoryId;
    travelBonus[i] = computeTravelBonus(node);

    if (isSmall) {
      if (!clusterSmallIndices.has(node.clusterId)) {
        clusterSmallIndices.set(node.clusterId, []);
      }
      clusterSmallIndices.get(node.clusterId).push(i);

      if (!hasMastery) {
        if (node.categoryId === "maps") {
          const statText = node.cleanStats.join(" ");
          if (/你地图上外延词缀的效果提高/.test(statText)) {
            explicitModEffectSmallList.push(i);
          } else if (/贤主/.test(statText)) {
            mavenSmallList.push(i);
          }
        } else if (node.categoryId === "searing_exarch") {
          searingExarchNoMasterySmallList.push(i);
        }
      }
    }

    const neighbors = graph.adjacency.get(ids[i]) || [];
    for (let j = 0; j < neighbors.length; j += 1) {
      adjFlat[cursor++] = idToIdx.get(neighbors[j]);
    }
  }
  adjOffsets[n] = cursor;

  // 预分配复用工作缓冲区（单线程同步求解安全复用，零 GC 抖动）
  const dist = new Int32Array(n);
  const hops = new Int32Array(n);
  const score = new Int32Array(n);
  const parent = new Int32Array(n);
  const queue = new Int32Array(n);
  const deg = new Int32Array(n);
  const visitStamp = new Int32Array(n);
  const dijkStamp = new Int32Array(n);
  const buckets = Array.from({ length: 16 }, () => new Int32Array(n * 2));
  const bucketLens = new Int32Array(16);

  fast = {
    n,
    ids,
    idToIdx,
    startIdx,
    adjOffsets,
    adjFlat,
    isKeystone,
    isSmallNode,
    clusterHasMastery,
    nodeClusterId,
    nodeCategoryId,
    clusterSmallIndices,
    explicitModEffectSmallIndices: Int32Array.from(explicitModEffectSmallList),
    mavenSmallIndices: Int32Array.from(mavenSmallList),
    searingExarchNoMasterySmallIndices: Int32Array.from(searingExarchNoMasterySmallList),
    travelBonus,
    dist,
    hops,
    score,
    parent,
    queue,
    deg,
    visitStamp,
    dijkStamp,
    buckets,
    bucketLens,
    stamp: 0,
    dStamp: 0,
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
 * 序列感知加权多源最短路（Dial 16 桶 O(1) 队列 + dijkStamp 去重，边权范围 1..10）。
 * 当未传入 `nodeCostArr` 时直接回落到无权 BFS `fastFindNearestTarget`，零额外开销。
 */
function fastFindNearestWeighted(
  fast,
  treeMask,
  remainingMask,
  excludedMask,
  terminalMask,
  nodeCostArr = null
) {
  if (!nodeCostArr) {
    return fastFindNearestTarget(fast, treeMask, remainingMask, excludedMask, terminalMask);
  }

  const {
    n,
    adjOffsets,
    adjFlat,
    isKeystone,
    travelBonus,
    dist,
    hops,
    score,
    parent,
    dijkStamp,
    buckets,
    bucketLens,
  } = fast;

  fast.dStamp += 1;
  if (fast.dStamp >= 0x7fffffff) {
    dijkStamp.fill(0);
    fast.dStamp = 1;
  }
  const st = fast.dStamp;
  bucketLens.fill(0);

  let totalInBuckets = 0;
  for (let i = 0; i < n; i += 1) {
    if (treeMask[i]) {
      dijkStamp[i] = st;
      dist[i] = 0;
      hops[i] = 0;
      score[i] = 0;
      parent[i] = -1;
      buckets[0][bucketLens[0]++] = i;
      totalInBuckets += 1;
    }
  }

  let bestTarget = -1;
  let bestDist = 0x3fffffff;
  let bestHops = 0x3fffffff;
  let bestScore = -0x3fffffff;
  let curDist = 0;

  while (totalInBuckets > 0 && curDist <= bestDist) {
    const bIdx = curDist & 15;
    if (bucketLens[bIdx] === 0) {
      curDist += 1;
      continue;
    }
    const bucket = buckets[bIdx];
    let p = 0;
    while (p < bucketLens[bIdx]) {
      const cur = bucket[p++];
      totalInBuckets -= 1;
      if (dist[cur] !== curDist) continue;
      if (curDist >= bestDist && remainingMask[cur]) continue;

      const curHops = hops[cur];
      const curScore = score[cur];
      const startE = adjOffsets[cur];
      const endE = adjOffsets[cur + 1];

      for (let e = startE; e < endE; e += 1) {
        const nxt = adjFlat[e];
        if (excludedMask[nxt] || treeMask[nxt]) continue;
        if (isKeystone[nxt] && !terminalMask[nxt]) continue;

        const nd = curDist + nodeCostArr[nxt];
        if (nd > bestDist) continue;
        const nh = curHops + 1;
        const ns = curScore + travelBonus[nxt];

        const seen = dijkStamp[nxt] === st;
        if (
          !seen ||
          nd < dist[nxt] ||
          (nd === dist[nxt] && (nh < hops[nxt] || (nh === hops[nxt] && ns > score[nxt])))
        ) {
          dijkStamp[nxt] = st;
          dist[nxt] = nd;
          hops[nxt] = nh;
          score[nxt] = ns;
          parent[nxt] = cur;

          if (remainingMask[nxt]) {
            if (
              nd < bestDist ||
              (nd === bestDist && (nh < bestHops || (nh === bestHops && ns > bestScore)))
            ) {
              bestDist = nd;
              bestHops = nh;
              bestScore = ns;
              bestTarget = nxt;
            }
          } else {
            const nb = nd & 15;
            const nbLen = bucketLens[nb];
            if (nbLen < buckets[nb].length) {
              buckets[nb][nbLen] = nxt;
              bucketLens[nb] = nbLen + 1;
              totalInBuckets += 1;
            }
          }
        }
      }
    }
    bucketLens[bIdx] = 0;
    curDist += 1;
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

function evalWeightedTreeCost(treeMask, startIdx, nodeCostArr) {
  let c = 0;
  for (let i = 0; i < treeMask.length; i += 1) {
    if (treeMask[i] && i !== startIdx) {
      c += nodeCostArr ? nodeCostArr[i] : 10;
    }
  }
  return c;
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
function fastGreedySteiner(fast, terminalIndices, excludedMask, seedMask = null, nodeCostArr = null) {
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
    const hit = fastFindNearestWeighted(fast, treeMask, remainingMask, excludedMask, terminalMask, nodeCostArr);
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
  return {
    treeMask,
    size: countMask(treeMask),
    cost: nodeCostArr ? evalWeightedTreeCost(treeMask, startIdx, nodeCostArr) : 0,
  };
}

/**
 * 极速 1-opt 换路优化：
 * 1. 尝试以距离起点最远的 2 个跨象限终端作为初始锚点重跑 Prim（主动触发跳跃点快捷通道）；
 * 2. 对每个终端做一轮单点拆解重连 1-opt 检查，择优保留总点数更小（或预算内加权洗点成本更低）的连通树。
 */
function fastOptimizeSteinerTree(
  fast,
  baseTreeMask,
  terminalIndices,
  excludedMask,
  nodeCostArr = null,
  budget = Infinity
) {
  const { n, startIdx, adjOffsets, adjFlat, isKeystone, dist, parent, queue } = fast;
  const terminalMask = new Uint8Array(n);
  for (let i = 0; i < terminalIndices.length; i += 1) {
    const idx = terminalIndices[i];
    if (idx !== startIdx && !excludedMask[idx]) terminalMask[idx] = 1;
  }

  let bestMask = new Uint8Array(baseTreeMask);
  let bestSize = countMask(bestMask);
  let bestCost = nodeCostArr ? evalWeightedTreeCost(bestMask, startIdx, nodeCostArr) : 0;

  if (terminalIndices.length < 2) {
    return { treeMask: bestMask, size: bestSize };
  }

  const isBetterCandidate = (candSize, candCost) => {
    if (!nodeCostArr) return candSize < bestSize;
    const bestFits = bestSize - 1 <= budget;
    const candFits = candSize - 1 <= budget;
    if (candFits && !bestFits) return true;
    if (!candFits && bestFits) return false;
    if (!candFits && !bestFits) return candSize < bestSize;
    if (candCost !== bestCost) return candCost < bestCost;
    return candSize < bestSize;
  };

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
    const alt = fastGreedySteiner(fast, terminalIndices, excludedMask, seed, nodeCostArr);
    if (isBetterCandidate(alt.size, alt.cost)) {
      bestMask = alt.treeMask;
      bestSize = alt.size;
      bestCost = alt.cost;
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
        const hit = fastFindNearestWeighted(fast, tempMask, missingMask, excludedMask, terminalMask, nodeCostArr);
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
        const candCost = nodeCostArr ? evalWeightedTreeCost(tempMask, startIdx, nodeCostArr) : 0;
        if (isBetterCandidate(candSize, candCost)) {
          bestMask.set(tempMask);
          bestSize = candSize;
          bestCost = candCost;
          improved = true;
        }
      }
    }
    if (!improved) break;
  }

  return { treeMask: bestMask, size: bestSize };
}

const MIN_SMALL_CLUSTER_EFFICIENCY = 0.5;

/**
 * 构建阶段 3 策略专属正收益小点两级白名单候选池：
 * - Pool A：主玩法专属机制星团小点（排除某大点绝不连坐其星团小点；maps 类主玩法仅限已选大点星团 + 贤主 6 小点）；
 * - Pool B：按顺序为每个已选副模块收集对应专属星团小点（8 个外延词缀 +2% 中环点仅勾选 explicit_mod_effect 时纳入）。
 */
function buildStrategySmallNodePools(
  graph,
  fast,
  { mainStrategy, resolvedSecondaryIds, chosenSet, excludedMask }
) {
  const {
    n,
    idToIdx,
    isSmallNode,
    clusterHasMastery,
    nodeCategoryId,
    clusterSmallIndices,
    explicitModEffectSmallIndices,
    mavenSmallIndices,
    searingExarchNoMasterySmallIndices,
  } = fast;

  const claimedMask = new Uint8Array(n);
  const pools = [];

  const pushSmall = (bucket, idx) => {
    if (idx === undefined || idx < 0 || idx >= n) return;
    if (!isSmallNode[idx] || excludedMask[idx] || claimedMask[idx]) return;
    claimedMask[idx] = 1;
    bucket.push(idx);
  };

  const pushClusterSmalls = (bucket, clusterId, requireMastery = true) => {
    const cluster = graph.clusters.get(clusterId);
    if (!cluster) return;
    if (requireMastery && !cluster.masteryNodeId) return;
    const smalls = clusterSmallIndices.get(clusterId);
    if (!smalls) return;
    for (let i = 0; i < smalls.length; i += 1) {
      pushSmall(bucket, smalls[i]);
    }
  };

  // Pool A：主玩法专属小点
  if (mainStrategy) {
    const poolA = [];
    if (mainStrategy.categoryId === "maps" || mainStrategy.smallPoolMode === "selected_clusters") {
      // maps 与多机制复合策略：只收录当前已选目标大点所在星团的小点，不乱吸 78 个主干过路点
      const mainTargetIds = [
        ...mainStrategy.coreNodeIds,
        ...(mainStrategy.recommendedNodeIds || []),
        ...(mainStrategy.optionalNodeIds || []),
      ];
      const visitedClusters = new Set();
      for (const rawId of mainTargetIds) {
        const idx = idToIdx.get(String(rawId));
        if (idx === undefined || !chosenSet.has(idx)) continue;
        const node = graph.nodes.get(String(rawId));
        if (!node || visitedClusters.has(node.clusterId)) continue;
        visitedClusters.add(node.clusterId);
        pushClusterSmalls(poolA, node.clusterId, true);
      }
      if (mainStrategy.id === "destructive_boss") {
        for (let i = 0; i < mavenSmallIndices.length; i += 1) {
          pushSmall(poolA, mavenSmallIndices[i]);
        }
      }
    } else {
      const targetCat = mainStrategy.categoryId;
      for (let i = 0; i < n; i += 1) {
        if (!isSmallNode[i] || excludedMask[i] || nodeCategoryId[i] !== targetCat) continue;
        if (clusterHasMastery[i] || targetCat === "searing_exarch") {
          pushSmall(poolA, i);
        }
      }
    }
    if (poolA.length > 0) {
      pools.push({ role: "main", sourceId: mainStrategy.id, indices: poolA });
    }
  }

  // Pool B：按 resolvedSecondaryIds 顺序收集各已选副模块专属小点
  for (const modId of resolvedSecondaryIds || []) {
    const mod = SECONDARY_BY_ID.get(modId);
    if (!mod) continue;
    const poolB = [];
    const modTargetIds = [
      ...mod.coreNodeIds,
      ...(mod.recommendedNodeIds || []),
      ...(mod.optionalNodeIds || []),
    ];
    const visitedClusters = new Set();

    for (const rawId of modTargetIds) {
      const node = graph.nodes.get(String(rawId));
      if (!node || visitedClusters.has(node.clusterId)) continue;
      visitedClusters.add(node.clusterId);
      pushClusterSmalls(poolB, node.clusterId, true);
    }

    if (mod.id === "maven_witness") {
      for (let i = 0; i < mavenSmallIndices.length; i += 1) {
        pushSmall(poolB, mavenSmallIndices[i]);
      }
    } else if (mod.id === "searing_exarch") {
      for (let i = 0; i < searingExarchNoMasterySmallIndices.length; i += 1) {
        pushSmall(poolB, searingExarchNoMasterySmallIndices[i]);
      }
    } else if (mod.id === "explicit_mod_effect") {
      for (let i = 0; i < explicitModEffectSmallIndices.length; i += 1) {
        pushSmall(poolB, explicitModEffectSmallIndices[i]);
      }
    }

    if (poolB.length > 0) {
      pools.push({ role: "secondary", sourceId: mod.id, indices: poolB });
    }
  }

  return pools;
}

/**
 * 阶段 3 单池补点：
 * 1) 一步直连贪心（addedCost === 1，零过路损耗），持续吸收与当前树直接相邻的所有候选小点；
 * 2) 未连通同机制星团整簇接入（按连通子分量计算 benefitCount / totalAddedCost >= 0.5，
 *    整簇超预算时支持至少 2 点且性价比 >= 0.5 的连通子集吸收）。
 */
function fillStrategySmallNodePool(
  fast,
  currentMask,
  currentSize,
  budget,
  poolIndices,
  excludedMask,
  chosenSet,
  chosenList,
  terminalMask,
  seqOpts = null
) {
  if (currentSize - 1 >= budget || !poolIndices.length) return currentSize;

  const { n, ids, adjOffsets, adjFlat, nodeClusterId, travelBonus } = fast;
  const preferKeepMask = seqOpts?.preferKeepMask || null;
  const lookaheadMask = seqOpts?.lookaheadMask || null;
  const nodeCostArr = seqOpts?.nodeCostArr || null;
  const candidateMask = new Uint8Array(n);
  let remainingCandidates = 0;

  for (let i = 0; i < poolIndices.length; i += 1) {
    const idx = poolIndices[i];
    if (!currentMask[idx] && !excludedMask[idx]) {
      candidateMask[idx] = 1;
      remainingCandidates += 1;
    }
  }
  if (remainingCandidates === 0) return currentSize;

  const allocateNode = (idx, markTerminal) => {
    if (!currentMask[idx]) {
      currentMask[idx] = 1;
      currentSize += 1;
    }
    if (candidateMask[idx]) {
      candidateMask[idx] = 0;
      remainingCandidates -= 1;
    }
    if (markTerminal) {
      if (!chosenSet.has(idx)) {
        chosenSet.add(idx);
        chosenList.push(idx);
      }
      terminalMask[idx] = 1;
    }
  };

  // 子步骤 1：一步直连贪心（addedCost === 1）
  const absorbDirectAdjacent = () => {
    while (currentSize - 1 < budget && remainingCandidates > 0) {
      const frontier = [];
      for (let i = 0; i < poolIndices.length; i += 1) {
        const idx = poolIndices[i];
        if (!candidateMask[idx] || currentMask[idx]) continue;
        let adjacentToTree = false;
        for (let e = adjOffsets[idx]; e < adjOffsets[idx + 1]; e += 1) {
          if (currentMask[adjFlat[e]]) {
            adjacentToTree = true;
            break;
          }
        }
        if (adjacentToTree) {
          frontier.push(idx);
        }
      }
      if (frontier.length === 0) break;

      frontier.sort((a, b) => {
        if (preferKeepMask || lookaheadMask) {
          const sa = (preferKeepMask?.[a] ? 2 : 0) + (lookaheadMask?.[a] ? 1 : 0);
          const sb = (preferKeepMask?.[b] ? 2 : 0) + (lookaheadMask?.[b] ? 1 : 0);
          if (sb !== sa) return sb - sa;
        }
        return travelBonus[b] - travelBonus[a] || Number(ids[a]) - Number(ids[b]);
      });

      for (let i = 0; i < frontier.length; i += 1) {
        if (currentSize - 1 >= budget) break;
        const idx = frontier[i];
        if (!candidateMask[idx] || currentMask[idx]) continue;
        allocateNode(idx, true);
      }
    }
  };

  // 将剩余候选小点按星团内连通分量分组（确保被排除节点隔断的不可达小点不强行合并）
  const buildRemainingSubClusters = () => {
    const byCluster = new Map();
    for (let i = 0; i < poolIndices.length; i += 1) {
      const idx = poolIndices[i];
      if (!candidateMask[idx] || currentMask[idx]) continue;
      const cid = nodeClusterId[idx];
      if (!byCluster.has(cid)) byCluster.set(cid, []);
      byCluster.get(cid).push(idx);
    }

    const subClusters = [];
    for (const [clusterId, members] of byCluster.entries()) {
      const memberSet = new Set(members);
      const visited = new Set();
      for (const seed of members) {
        if (visited.has(seed)) continue;
        const comp = [];
        const q = [seed];
        visited.add(seed);
        let head = 0;
        while (head < q.length) {
          const cur = q[head++];
          comp.push(cur);
          for (let e = adjOffsets[cur]; e < adjOffsets[cur + 1]; e += 1) {
            const nxt = adjFlat[e];
            if (memberSet.has(nxt) && !visited.has(nxt)) {
              visited.add(nxt);
              q.push(nxt);
            }
          }
        }
        comp.sort((a, b) => Number(ids[a]) - Number(ids[b]));
        subClusters.push({
          clusterId,
          members: comp,
          memberSet: new Set(comp),
          minId: Number(ids[comp[0]]),
        });
      }
    }
    return subClusters;
  };

  // 先吃满所有一步直连的候选小点
  absorbDirectAdjacent();

  // 子步骤 2：按星团性价比从高到低整簇（或高收益子集）接入未连通星团
  const targetMask = new Uint8Array(n);
  while (currentSize - 1 < budget && remainingCandidates > 0) {
    const remainingBudget = budget - (currentSize - 1);
    const subClusters = buildRemainingSubClusters();
    if (subClusters.length === 0) break;

    let bestFull = null;
    let bestPartial = null;

    const isBetterOption = (cand, best) => {
      if (!best) return true;
      if (Math.abs(cand.efficiency - best.efficiency) > 1e-9) {
        return cand.efficiency > best.efficiency;
      }
      if (cand.benefitCount !== best.benefitCount) {
        return cand.benefitCount > best.benefitCount;
      }
      if (cand.totalAddedCost !== best.totalAddedCost) {
        return cand.totalAddedCost < best.totalAddedCost;
      }
      return cand.minId < best.minId;
    };

    for (const sc of subClusters) {
      targetMask.fill(0);
      for (let i = 0; i < sc.members.length; i += 1) {
        targetMask[sc.members[i]] = 1;
      }

      const hit = fastFindNearestWeighted(
        fast,
        currentMask,
        targetMask,
        excludedMask,
        terminalMask,
        nodeCostArr
      );
      if (!hit) continue;

      let travelCost = 0;
      let extraPathBenefits = 0;
      for (let i = 0; i < hit.path.length; i += 1) {
        const pIdx = hit.path[i];
        if (!sc.memberSet.has(pIdx)) {
          travelCost += 1;
          if (candidateMask[pIdx]) extraPathBenefits += 1;
        }
      }

      const fullCost = travelCost + sc.members.length;
      const fullBenefit = sc.members.length + extraPathBenefits;
      const fullEfficiency = fullCost > 0 ? fullBenefit / fullCost : 0;

      if (
        fullCost <= remainingBudget &&
        fullEfficiency + 1e-9 >= MIN_SMALL_CLUSTER_EFFICIENCY
      ) {
        const option = {
          sc,
          hit,
          fitMembers: sc.members.length,
          benefitCount: fullBenefit,
          totalAddedCost: fullCost,
          efficiency: fullEfficiency,
          minId: sc.minId,
        };
        if (isBetterOption(option, bestFull)) {
          bestFull = option;
        }
      } else if (fullCost > remainingBudget && remainingBudget > travelCost) {
        const fitMembers = Math.min(sc.members.length, remainingBudget - travelCost);
        if (fitMembers >= 2) {
          const subCost = travelCost + fitMembers;
          const subBenefit = fitMembers + extraPathBenefits;
          const subEfficiency = subCost > 0 ? subBenefit / subCost : 0;
          if (subEfficiency + 1e-9 >= MIN_SMALL_CLUSTER_EFFICIENCY) {
            const option = {
              sc,
              hit,
              fitMembers,
              benefitCount: subBenefit,
              totalAddedCost: subCost,
              efficiency: subEfficiency,
              minId: sc.minId,
            };
            if (isBetterOption(option, bestPartial)) {
              bestPartial = option;
            }
          }
        }
      }
    }

    const chosen = bestFull || bestPartial;
    if (!chosen) break;

    // 1. 先点亮通往入口的最短合法路径
    let addedInCluster = 0;
    for (let i = 0; i < chosen.hit.path.length; i += 1) {
      if (currentSize - 1 >= budget) break;
      const pIdx = chosen.hit.path[i];
      const isCand = Boolean(candidateMask[pIdx]);
      const isMember = chosen.sc.memberSet.has(pIdx);
      allocateNode(pIdx, isCand || isMember);
      if (isMember) addedInCluster += 1;
    }

    // 2. 从入口节点在星团连通分量内部 BFS 逐步点亮可达小点（保证严格连通与预算不超）
    const bfsQueue = [chosen.hit.targetIdx];
    const bfsVisited = new Set([chosen.hit.targetIdx]);
    let head = 0;
    while (
      head < bfsQueue.length &&
      addedInCluster < chosen.fitMembers &&
      currentSize - 1 < budget
    ) {
      const cur = bfsQueue[head++];
      const nextNeighbors = [];
      for (let e = adjOffsets[cur]; e < adjOffsets[cur + 1]; e += 1) {
        const nxt = adjFlat[e];
        if (chosen.sc.memberSet.has(nxt) && !bfsVisited.has(nxt)) {
          nextNeighbors.push(nxt);
        }
      }
      nextNeighbors.sort(
        (a, b) =>
          travelBonus[b] - travelBonus[a] || Number(ids[a]) - Number(ids[b])
      );
      for (let i = 0; i < nextNeighbors.length; i += 1) {
        const nxt = nextNeighbors[i];
        bfsVisited.add(nxt);
        bfsQueue.push(nxt);
        if (!currentMask[nxt] && addedInCluster < chosen.fitMembers && currentSize - 1 < budget) {
          allocateNode(nxt, true);
          addedInCluster += 1;
        }
      }
    }

    // 3. 新路径/新星团接入后，再顺手吸收周边新解锁的一步直连候选小点
    absorbDirectAdjacent();
  }

  return currentSize;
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
  for (const modId of resolvedSecondaryIds) {
    const mod = SECONDARY_BY_ID.get(modId);
    if (!mod || !mod.recommendedNodeIds?.length) continue;
    tiers.push({
      tier: 3.5,
      sourceId: mod.id,
      sourceName: mod.name,
      indices: toValidIndices(mod.recommendedNodeIds),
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

  // 阶段 3：大点装入与 1-opt 紧缩完成后，若仍有剩余预算则按 Pool A（主玩法）-> Pool B（副玩法）补满专属正收益小点
  if (currentSize - 1 < budget) {
    const smallNodePools = buildStrategySmallNodePools(graph, fast, {
      mainStrategy,
      resolvedSecondaryIds,
      chosenSet,
      excludedMask,
    });
    for (const pool of smallNodePools) {
      if (currentSize - 1 >= budget) break;
      currentSize = fillStrategySmallNodePool(
        fast,
        currentMask,
        currentSize,
        budget,
        pool.indices,
        excludedMask,
        chosenSet,
        chosenList,
        terminalMask
      );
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
    const allIds = [
      ...mod.coreNodeIds,
      ...(mod.recommendedNodeIds || []),
      ...(mod.optionalNodeIds || []),
    ];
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
      totalCount:
        mod.coreNodeIds.length +
        (mod.recommendedNodeIds?.length || 0) +
        (mod.optionalNodeIds?.length || 0),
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
const UNWAVERING_VISION_NODE_ID = "65225";

const THREAD_MECHANIC_CATEGORIES = new Set([
  "legion",
  "abyss",
  "breach",
  "expedition",
  "ritual",
  "blight",
  "bestiary",
  "betrayal",
  "incursion",
  "ultimatum",
]);

const WEIGHTED_INFLUENCE_GROUPS = [
  {
    key: "exarch",
    label: "焚界者（红王）",
    moduleIds: new Set(["searing_exarch"]),
    categoryIds: new Set(["searing_exarch"]),
    nodeIds: ["48336", "37197", "54499", "55003"],
  },
  {
    key: "eater",
    label: "灭界者（蓝王）",
    moduleIds: new Set(["eater_of_worlds"]),
    categoryIds: new Set(["eater_of_worlds"]),
    nodeIds: ["33008", "8182", "28157", "41053"],
  },
  {
    key: "maven",
    label: "贤主见证（毁灭游戏）",
    moduleIds: new Set(["maven_witness", "destructive_boss"]),
    categoryIds: new Set(),
    nodeIds: ["34384", "18900"],
  },
];

function normalizeWeightedObjective(raw, orderIndex) {
  if (!raw || typeof raw !== "object") return null;
  const strategy = raw.strategyId ? STRATEGY_BY_ID.get(raw.strategyId) : null;
  const secondary = raw.secondaryModuleId ? SECONDARY_BY_ID.get(raw.secondaryModuleId) : null;
  const base = strategy || secondary || null;

  const id = String(raw.id || base?.id || `objective_${orderIndex + 1}`);
  const name = String(raw.name || base?.name || id);
  const categoryId = raw.categoryId || base?.categoryId || base?.categoryIds?.[0] || null;
  const categoryIds = Array.isArray(raw.categoryIds)
    ? raw.categoryIds
    : (base?.categoryIds || (categoryId ? [categoryId] : []));
  const weight = Number.isFinite(Number(raw.weight)) ? Number(raw.weight) : 1;

  const dedupeIds = (list) => {
    const out = [];
    const seen = new Set();
    for (const item of list || []) {
      const s = String(item);
      if (!s || seen.has(s)) continue;
      seen.add(s);
      out.push(s);
    }
    return out;
  };

  const coreNodeIds = dedupeIds(
    raw.coreNodeIds !== undefined ? raw.coreNodeIds : (base?.coreNodeIds || [])
  );
  const recommendedNodeIds = dedupeIds(
    raw.recommendedNodeIds !== undefined ? raw.recommendedNodeIds : (base?.recommendedNodeIds || [])
  );
  const optionalNodeIds = dedupeIds(
    raw.optionalNodeIds !== undefined ? raw.optionalNodeIds : (base?.optionalNodeIds || [])
  );
  const defaultVariants = {
    ...(base?.defaultVariants || {}),
    ...(raw.defaultVariants || {}),
  };

  return {
    id,
    name,
    categoryId,
    categoryIds,
    smallPoolMode: raw.smallPoolMode || base?.smallPoolMode || null,
    weight,
    orderIndex,
    coreNodeIds,
    recommendedNodeIds,
    optionalNodeIds,
    defaultVariants,
  };
}

function detectObjectiveInfluenceKey(obj) {
  const allNodes = new Set([
    ...obj.coreNodeIds,
    ...obj.recommendedNodeIds,
    ...obj.optionalNodeIds,
  ]);
  for (const group of WEIGHTED_INFLUENCE_GROUPS) {
    if (group.moduleIds.has(obj.id)) return group.key;
    if (obj.categoryId && group.categoryIds.has(obj.categoryId)) return group.key;
    if (group.nodeIds.some((nid) => allNodes.has(nid))) return group.key;
  }
  return null;
}

function buildWeightedSmallNodePools(graph, fast, { activeObjectives, chosenSet, excludedMask }) {
  const {
    n,
    idToIdx,
    isSmallNode,
    clusterHasMastery,
    nodeCategoryId,
    clusterSmallIndices,
    explicitModEffectSmallIndices,
    mavenSmallIndices,
    searingExarchNoMasterySmallIndices,
  } = fast;

  const claimedMask = new Uint8Array(n);
  const pools = [];

  const pushSmall = (bucket, idx) => {
    if (idx === undefined || idx < 0 || idx >= n) return;
    if (!isSmallNode[idx] || excludedMask[idx] || claimedMask[idx]) return;
    claimedMask[idx] = 1;
    bucket.push(idx);
  };

  const pushClusterSmalls = (bucket, clusterId, requireMastery = true) => {
    const cluster = graph.clusters.get(clusterId);
    if (!cluster) return;
    if (requireMastery && !cluster.masteryNodeId) return;
    const smalls = clusterSmallIndices.get(clusterId);
    if (!smalls) return;
    for (let i = 0; i < smalls.length; i += 1) {
      pushSmall(bucket, smalls[i]);
    }
  };

  for (const obj of activeObjectives) {
    const bucket = [];
    const targetIds = [
      ...obj.coreNodeIds,
      ...obj.recommendedNodeIds,
      ...obj.optionalNodeIds,
    ];
    const useSelectedClusters =
      !obj.categoryId ||
      obj.categoryId === "maps" ||
      obj.smallPoolMode === "selected_clusters";

    if (useSelectedClusters) {
      const visitedClusters = new Set();
      for (const rawId of targetIds) {
        const idx = idToIdx.get(String(rawId));
        if (idx === undefined) continue;
        // 排除某大点绝不连坐其下方小点：即使大点本身被排除，只要属于目标星团仍可纳入其星团小点；
        // 但若因预算裁剪未选入且未被排除，maps 主干策略仍以已选入或非 maps 机制目标星团为准。
        if (obj.categoryId === "maps" && !chosenSet.has(idx) && !excludedMask[idx]) continue;
        const node = graph.nodes.get(String(rawId));
        if (!node || visitedClusters.has(node.clusterId)) continue;
        visitedClusters.add(node.clusterId);
        pushClusterSmalls(bucket, node.clusterId, true);
      }
      if (obj.id === "destructive_boss" || obj.id === "maven_witness") {
        for (let i = 0; i < mavenSmallIndices.length; i += 1) {
          pushSmall(bucket, mavenSmallIndices[i]);
        }
      } else if (obj.id === "explicit_mod_effect") {
        for (let i = 0; i < explicitModEffectSmallIndices.length; i += 1) {
          pushSmall(bucket, explicitModEffectSmallIndices[i]);
        }
      }
    } else {
      const targetCats = new Set([obj.categoryId, ...(obj.categoryIds || [])].filter(Boolean));
      for (let i = 0; i < n; i += 1) {
        if (!isSmallNode[i] || excludedMask[i] || !targetCats.has(nodeCategoryId[i])) continue;
        if (clusterHasMastery[i] || nodeCategoryId[i] === "searing_exarch") {
          pushSmall(bucket, i);
        }
      }
      // 同步纳入显式跨类目目标所在星团小点
      const visitedClusters = new Set();
      for (const rawId of targetIds) {
        const node = graph.nodes.get(String(rawId));
        if (!node || visitedClusters.has(node.clusterId)) continue;
        visitedClusters.add(node.clusterId);
        pushClusterSmalls(bucket, node.clusterId, true);
      }
      if (obj.id === "searing_exarch" || targetCats.has("searing_exarch")) {
        for (let i = 0; i < searingExarchNoMasterySmallIndices.length; i += 1) {
          pushSmall(bucket, searingExarchNoMasterySmallIndices[i]);
        }
      }
    }

    if (bucket.length > 0) {
      pools.push({ role: "weighted", sourceId: obj.id, weight: obj.weight, indices: bucket });
    }
  }

  return pools;
}

/**
 * 多目标加权联合异界天赋盘求解器（供赛季成就多玩法合刷波次等联合配盘场景使用）：
 * - 支持传入多个加权目标 `objectives`（各自包含 core/recommended/optional/defaultVariants/categoryId/weight）；
 * - 严格遵守红王 / 蓝王 / 贤主三选一互斥（按最高权重裁决并封禁败方势力节点）；
 * - 多丝线场景（multiThread 或 >=2 种丝线机制目标）自动排除 65225（坚决凝望）；
 * - 变体节点冲突按最高权重目标裁决（仍尊重用户显式 preferredVariants 与实时行情 marketRecommendedVariants）；
 * - 阶段 3 小点池按权重顺序把相关机制正收益小点填满，排除节点严格绕开且排除大点不连坐下方小点；
 * - 严格保证 100% 连通起点 29045、总点数 <= budget、毫秒级求解。
 */
export function solveWeightedAtlasPlan(graph, options = {}) {
  const t0 = typeof performance !== "undefined" ? performance.now() : Date.now();
  const fast = getFastGraph(graph);
  const { n, ids, idToIdx, startIdx } = fast;

  const maxTotal = graph.totalPoints || 150;
  const rawBudget = options.budget == null ? 150 : Number(options.budget);
  const budget = Math.max(
    0,
    Math.min(maxTotal, Math.floor(Number.isFinite(rawBudget) ? rawBudget : 150))
  );

  const conflictNotes = [];
  const normalizedObjectives = [];
  const rawList = Array.isArray(options.objectives) ? options.objectives : [];
  for (let i = 0; i < rawList.length; i += 1) {
    const obj = normalizeWeightedObjective(rawList[i], i);
    if (obj) normalizedObjectives.push(obj);
  }

  // 按权重降序、输入顺序升序排序
  normalizedObjectives.sort((a, b) => {
    if (Math.abs(b.weight - a.weight) > 1e-9) return b.weight - a.weight;
    return a.orderIndex - b.orderIndex;
  });

  // 1. 势力三选一互斥裁决（红王 / 蓝王 / 贤主）+ 丝线与坚决凝望互斥裁决
  let winningInfluenceKey = null;
  const activeObjectives = [];
  const droppedObjectives = [];
  const forcedExcludedIds = new Set((options.excludedNodeIds || []).map(String));

  const distinctThreadCats = new Set();
  for (const obj of normalizedObjectives) {
    if (obj.categoryId && THREAD_MECHANIC_CATEGORIES.has(obj.categoryId)) {
      distinctThreadCats.add(obj.categoryId);
    }
  }
  const explicitThreadIds = Array.isArray(options.threadIds)
    ? new Set(options.threadIds.filter(Boolean).map(String))
    : new Set();
  const isMultiThread =
    Boolean(options.multiThread) ||
    Number(options.threadTypeCount) >= 2 ||
    explicitThreadIds.size >= 2 ||
    distinctThreadCats.size >= 2;

  if (isMultiThread) {
    forcedExcludedIds.add(UNWAVERING_VISION_NODE_ID);
  }

  let hasThreadsDrop = false;
  let hasGoldUnwavering = false;

  for (const obj of normalizedObjectives) {
    const infKey = detectObjectiveInfluenceKey(obj);
    if (infKey) {
      if (!winningInfluenceKey) {
        winningInfluenceKey = infKey;
      } else if (infKey !== winningInfluenceKey) {
        const winGroup = WEIGHTED_INFLUENCE_GROUPS.find((g) => g.key === winningInfluenceKey);
        const loseGroup = WEIGHTED_INFLUENCE_GROUPS.find((g) => g.key === infKey);
        droppedObjectives.push({ ...obj, reason: "mutual_exclusion" });
        conflictNotes.push(
          `${winGroup?.label || winningInfluenceKey}与${loseGroup?.label || infKey}三选一互斥，已按更高权重保留「${winGroup?.label || winningInfluenceKey}」并移除「${obj.name}」。`
        );
        continue;
      }
    }

    if (obj.id === "gold_unwavering" && (isMultiThread || hasThreadsDrop)) {
      droppedObjectives.push({ ...obj, reason: "mutual_exclusion" });
      conflictNotes.push("多丝线合刷/丝线掉落策略与坚决凝望（65225）冲突，已自动排除 65225 并移除坚决凝望模块。");
      continue;
    }
    if (obj.id === "threads_drop" && hasGoldUnwavering) {
      droppedObjectives.push({ ...obj, reason: "mutual_exclusion" });
      conflictNotes.push("坚决凝望会将 75% 丝线转为金币，与丝线掉落模块互斥，已按更高权重保留坚决凝望。");
      continue;
    }

    if (isMultiThread) {
      const mentionsUnwavering =
        obj.coreNodeIds.includes(UNWAVERING_VISION_NODE_ID) ||
        obj.recommendedNodeIds.includes(UNWAVERING_VISION_NODE_ID) ||
        obj.optionalNodeIds.includes(UNWAVERING_VISION_NODE_ID);
      if (mentionsUnwavering) {
        conflictNotes.push("多丝线合刷波次已自动排除坚决凝望（65225），确保可同时施加多种丝线。");
      }
    }

    if (obj.id === "threads_drop") hasThreadsDrop = true;
    if (obj.id === "gold_unwavering") hasGoldUnwavering = true;
    activeObjectives.push(obj);
  }

  // 将败方势力节点加入硬排除掩码，彻底杜绝意外点亮互斥势力节点
  if (winningInfluenceKey) {
    for (const group of WEIGHTED_INFLUENCE_GROUPS) {
      if (group.key === winningInfluenceKey) continue;
      for (const nid of group.nodeIds) {
        forcedExcludedIds.add(nid);
      }
    }
  }

  const excludedMask = new Uint8Array(n);
  for (const rawId of forcedExcludedIds) {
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
      conflictNotes.push(`节点 ${graph.getNode(id)?.name || id} 处于排除或互斥封禁列表中，已跳过锁定。`);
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

  // 构建分层优先级队列：locked -> 各目标 core（按权重降序）-> 各目标 recommended（按权重降序）-> 各目标 optional（按权重降序）
  const tiers = [];
  if (lockedNodeIds.length > 0) {
    tiers.push({
      tier: 0,
      sourceId: "__locked__",
      sourceName: "手动锁定节点",
      indices: toValidIndices(lockedNodeIds),
    });
  }
  for (const obj of activeObjectives) {
    const indices = toValidIndices(obj.coreNodeIds);
    if (indices.length > 0) {
      tiers.push({ tier: 1, sourceId: obj.id, sourceName: obj.name, indices });
    }
  }
  for (const obj of activeObjectives) {
    const indices = toValidIndices(obj.recommendedNodeIds);
    if (indices.length > 0) {
      tiers.push({ tier: 2, sourceId: obj.id, sourceName: obj.name, indices });
    }
  }
  for (const obj of activeObjectives) {
    const indices = toValidIndices(obj.optionalNodeIds);
    if (indices.length > 0) {
      tiers.push({ tier: 3, sourceId: obj.id, sourceName: obj.name, indices });
    }
  }

  // 序列感知洗点最小化偏置（向后兼容：未传 preferKeepNodeIds / lookaheadNodeIds 时完全退化为原无权 BFS）
  const respecMode = options.respecMode === "conserve" ? "conserve" : "none";
  const preferKeepMask = new Uint8Array(n);
  let preferKeepCount = 0;
  for (const rawId of options.preferKeepNodeIds || []) {
    const idx = idToIdx.get(String(rawId));
    if (idx !== undefined && idx !== startIdx && !excludedMask[idx]) {
      if (!preferKeepMask[idx]) {
        preferKeepMask[idx] = 1;
        preferKeepCount += 1;
      }
    }
  }
  const lookaheadMask = new Uint8Array(n);
  let lookaheadCount = 0;
  for (const rawId of options.lookaheadNodeIds || []) {
    const idx = idToIdx.get(String(rawId));
    if (idx !== undefined && idx !== startIdx && !excludedMask[idx]) {
      if (!lookaheadMask[idx]) {
        lookaheadMask[idx] = 1;
        lookaheadCount += 1;
      }
    }
  }
  const hasSeqBias = preferKeepCount > 0 || lookaheadCount > 0;
  const nodeCostArr = hasSeqBias ? new Int16Array(n) : null;
  if (nodeCostArr) {
    // 步长整数权重（配合 Dial 16 桶 O(1) Dijkstra）：陌生 10 / 仅下波 8 / 仅上波 4 / 双命中 3
    for (let i = 0; i < n; i += 1) {
      if (preferKeepMask[i] && lookaheadMask[i]) nodeCostArr[i] = 3;
      else if (preferKeepMask[i]) nodeCostArr[i] = 4;
      else if (lookaheadMask[i]) nodeCostArr[i] = 8;
      else nodeCostArr[i] = 10;
    }
  }

  // 阶段 1：增量装入各优先级目标（严格 <= budget，核心大点超预算时自动回退无权最短路确保零缩水）
  const chosenSet = new Set();
  const chosenList = [];
  const droppedHighPriority = [];

  let currentMask = new Uint8Array(n);
  currentMask[startIdx] = 1;
  let currentSize = 1;
  const terminalMask = new Uint8Array(n);

  for (const group of tiers) {
    const fresh = group.indices.filter((idx) => !chosenSet.has(idx));
    if (fresh.length === 0) continue;

    const candTerminals = [...chosenList, ...fresh];
    let cand = fastGreedySteiner(fast, candTerminals, excludedMask, currentMask, nodeCostArr);
    let candPoints = cand.size - 1;

    if (candPoints > budget && nodeCostArr) {
      const pureCand = fastGreedySteiner(fast, candTerminals, excludedMask, currentMask, null);
      if (pureCand.size < cand.size) {
        cand = pureCand;
        candPoints = cand.size - 1;
      }
      if (candPoints > budget && (group.tier === 0 || group.tier === 1)) {
        const scratchPure = fastGreedySteiner(fast, candTerminals, excludedMask, null, null);
        if (scratchPure.size - 1 <= budget) {
          cand = scratchPure;
          candPoints = cand.size - 1;
        }
      }
    }

    if (candPoints <= budget) {
      for (const idx of fresh) {
        if (cand.treeMask[idx]) {
          chosenSet.add(idx);
          chosenList.push(idx);
          terminalMask[idx] = 1;
        }
      }
      currentMask = cand.treeMask;
      currentSize = cand.size;
      continue;
    }

    if (chosenList.length >= 2) {
      const tightened = fastOptimizeSteinerTree(
        fast,
        currentMask,
        chosenList,
        excludedMask,
        group.tier <= 1 ? null : nodeCostArr,
        budget
      );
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
      let hit = fastFindNearestWeighted(fast, currentMask, poolMask, excludedMask, allTermMask, nodeCostArr);
      if (hit && currentSize - 1 + hit.path.length > budget && nodeCostArr) {
        const pureHit = fastFindNearestTarget(fast, currentMask, poolMask, excludedMask, allTermMask);
        if (pureHit && pureHit.path.length < hit.path.length) {
          hit = pureHit;
        }
      }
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

    if (group.tier === 1 && droppedInGroup.length > 0) {
      conflictNotes.push(
        `预算 ${budget} 点较紧张，目标「${group.sourceName}」已优先保留 ${keptInGroup}/${fresh.length} 个核心大点。`
      );
    }
  }

  // 阶段 2：最终 1-opt 过路换路与跳跃点优化 + 回填
  if (chosenList.length >= 2) {
    const optimized = fastOptimizeSteinerTree(fast, currentMask, chosenList, excludedMask, nodeCostArr, budget);
    currentMask = optimized.treeMask;
    currentSize = optimized.size;

    if (droppedHighPriority.length > 0 && currentSize - 1 < budget) {
      const extTermMask = new Uint8Array(terminalMask);
      for (const item of droppedHighPriority) {
        if (!chosenSet.has(item.idx)) extTermMask[item.idx] = 1;
      }
      for (const item of droppedHighPriority) {
        if (chosenSet.has(item.idx) || excludedMask[item.idx]) continue;
        const singleMask = new Uint8Array(n);
        singleMask[item.idx] = 1;
        let hit = fastFindNearestWeighted(fast, currentMask, singleMask, excludedMask, extTermMask, nodeCostArr);
        if ((!hit || currentSize - 1 + hit.path.length > budget) && nodeCostArr) {
          hit = fastFindNearestTarget(fast, currentMask, singleMask, excludedMask, extTermMask);
        }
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

  // 阶段 3：按权重顺序把相关机制正收益小点点满（序列感知模式下优先公共/复用小点；conserve 模式不额外为一次性小点跨路开新星团）
  if (currentSize - 1 < budget) {
    const weightedPools = buildWeightedSmallNodePools(graph, fast, {
      activeObjectives,
      chosenSet,
      excludedMask,
    });
    const seqSmallOpts = hasSeqBias ? { preferKeepMask, lookaheadMask, nodeCostArr } : null;

    let poolsToFill = weightedPools;
    if (hasSeqBias) {
      const sharedIndices = [];
      const restPools = [];
      for (const pool of weightedPools) {
        const shared = [];
        const nonShared = [];
        for (let i = 0; i < pool.indices.length; i += 1) {
          const idx = pool.indices[i];
          if (preferKeepMask[idx] || lookaheadMask[idx]) shared.push(idx);
          else nonShared.push(idx);
        }
        if (shared.length > 0) sharedIndices.push(...shared);
        if (nonShared.length > 0 && respecMode !== "conserve") {
          restPools.push({ ...pool, indices: nonShared });
        }
      }
      poolsToFill = [];
      if (sharedIndices.length > 0) {
        poolsToFill.push({ role: "weighted_shared", sourceId: "__shared_smalls__", indices: sharedIndices });
      }
      poolsToFill.push(...restPools);
    }

    for (const pool of poolsToFill) {
      if (currentSize - 1 >= budget) break;
      currentSize = fillStrategySmallNodePool(
        fast,
        currentMask,
        currentSize,
        budget,
        pool.indices,
        excludedMask,
        chosenSet,
        chosenList,
        terminalMask,
        seqSmallOpts
      );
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

  // 变体裁决：按最高权重目标优先（从低权重往高权重覆写）
  const weightedDefaults = {};
  for (let i = activeObjectives.length - 1; i >= 0; i -= 1) {
    const dv = activeObjectives[i].defaultVariants;
    if (dv && typeof dv === "object") {
      Object.assign(weightedDefaults, dv);
    }
  }
  const preferredVariants = options.preferredVariants || {};
  const marketRecommendedVariants = options.marketRecommendedVariants || {};
  const variants = {};
  for (const id of allocatedNodeIds) {
    const node = graph.getNode(id);
    if (!node || !node.isVariant || !node.variantEffects?.length) continue;
    const validEffects = new Set(node.variantEffects.map((ef) => ef.effect));
    const userPref = preferredVariants[id] != null ? Number(preferredVariants[id]) : null;
    const marketPref = marketRecommendedVariants[id] != null ? Number(marketRecommendedVariants[id]) : null;
    const weightedPref = weightedDefaults[id] != null ? Number(weightedDefaults[id]) : null;
    if (userPref && validEffects.has(userPref)) {
      variants[id] = userPref;
    } else if (marketPref && validEffects.has(marketPref)) {
      variants[id] = marketPref;
    } else if (weightedPref && validEffects.has(weightedPref)) {
      variants[id] = weightedPref;
    } else {
      variants[id] = node.variantEffects[0].effect;
    }
  }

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

  const activeModules = [];
  const trimmedModules = [];
  for (const obj of activeObjectives) {
    const allIds = [...new Set([...obj.coreNodeIds, ...obj.recommendedNodeIds, ...obj.optionalNodeIds])];
    const keptCount = allIds.filter((id) => allocatedSet.has(id)).length;
    const coreKept = obj.coreNodeIds.filter((id) => allocatedSet.has(id)).length;
    if (keptCount > 0) {
      activeModules.push({
        id: obj.id,
        name: obj.name,
        role: "weighted",
        weight: obj.weight,
        keptCount,
        totalCount: allIds.length,
        coreKept,
        coreTotal: obj.coreNodeIds.length,
      });
    }
    if (keptCount < allIds.length) {
      trimmedModules.push({
        id: obj.id,
        name: obj.name,
        role: "weighted",
        weight: obj.weight,
        reason: keptCount === 0 ? "budget_excluded" : "budget_partial",
        keptCount,
        totalCount: allIds.length,
      });
    }
  }
  for (const obj of droppedObjectives) {
    const totalCount = new Set([...obj.coreNodeIds, ...obj.recommendedNodeIds, ...obj.optionalNodeIds]).size;
    trimmedModules.push({
      id: obj.id,
      name: obj.name,
      role: "weighted",
      weight: obj.weight,
      reason: obj.reason || "mutual_exclusion",
      keptCount: 0,
      totalCount,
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
    activeObjectives: activeObjectives.map((o) => o.id),
    droppedObjectives: droppedObjectives.map((o) => ({ id: o.id, reason: o.reason })),
    conflictNotes,
    statsSummary,
    riskWarnings,
    solveMs,
  };
}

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
