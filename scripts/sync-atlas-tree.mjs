#!/usr/bin/env node
/**
 * 同步 PoE 3.30 异界天赋树双语快照与离线高清（zoom=0.5）雪碧图。
 *
 * 数据来源：
 * - 中文权威主源：https://poe.game.qq.com/fullscreen-atlas-skill-tree
 * - 英文校验源：https://www.pathofexile.com/fullscreen-atlas-skill-tree
 *   （备用英文镜像：https://raw.githubusercontent.com/grindinggear/atlastree-export/master/data.json）
 *
 * 用法：
 *   node scripts/sync-atlas-tree.mjs
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");

const CN_URL = "https://poe.game.qq.com/fullscreen-atlas-skill-tree";
const EN_PRIMARY_URL = "https://www.pathofexile.com/fullscreen-atlas-skill-tree";
const EN_FALLBACK_URL =
  "https://raw.githubusercontent.com/grindinggear/atlastree-export/master/data.json";

const DATA_OUT_PATH = path.join(ROOT_DIR, "src", "assets", "data", "atlas-tree-3.30.json");
const SPRITE_OUT_DIR = path.join(ROOT_DIR, "src", "assets", "images", "atlas-tree");

const REQUEST_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
};

const TARGET_ZOOM = "0.5";

function extractTreeDataFromHtml(html, sourceLabel) {
  const match = html.match(/var\s+passiveSkillTreeData\s*=\s*(\{[\s\S]*?\});\s*\r?\n/);
  if (!match) {
    throw new Error(`[sync-atlas-tree] 未能在 ${sourceLabel} 页面中找到 passiveSkillTreeData`);
  }
  return JSON.parse(match[1]);
}

async function fetchJsonOrHtmlTree(url, isRawJson = false) {
  const startedAt = Date.now();
  const res = await fetch(url, { headers: REQUEST_HEADERS });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} ${res.statusText} (${url})`);
  }
  const text = await res.text();
  const elapsedMs = Date.now() - startedAt;
  const data = isRawJson ? JSON.parse(text) : extractTreeDataFromHtml(text, url);
  return { data, elapsedMs, url };
}

async function fetchEnglishSource() {
  try {
    return await fetchJsonOrHtmlTree(EN_PRIMARY_URL, false);
  } catch (primaryError) {
    console.warn(
      `[sync-atlas-tree] 官方国际服页面拉取失败（${primaryError.message}），回退至 GitHub 官方导出源...`
    );
    return await fetchJsonOrHtmlTree(EN_FALLBACK_URL, true);
  }
}

function assertEqualArrays(a, b, label) {
  const sa = [...a].sort();
  const sb = [...b].sort();
  if (sa.length !== sb.length) {
    throw new Error(`[sync-atlas-tree] ${label} 数量不一致: CN=${sa.length} vs EN=${sb.length}`);
  }
  for (let i = 0; i < sa.length; i += 1) {
    if (sa[i] !== sb[i]) {
      throw new Error(`[sync-atlas-tree] ${label} 第 ${i} 项不一致: CN=${sa[i]} vs EN=${sb[i]}`);
    }
  }
}

function validateCnEnAlignment(cn, en) {
  const cnNodeIds = Object.keys(cn.nodes || {});
  const enNodeIds = Object.keys(en.nodes || {});
  assertEqualArrays(cnNodeIds, enNodeIds, "节点 ID");

  const cnGroupIds = Object.keys(cn.groups || {});
  const enGroupIds = Object.keys(en.groups || {});
  assertEqualArrays(cnGroupIds, enGroupIds, "群组 ID");

  for (const gid of cnGroupIds) {
    const cg = cn.groups[gid];
    const eg = en.groups[gid];
    if (Math.abs(cg.x - eg.x) > 0.01 || Math.abs(cg.y - eg.y) > 0.01) {
      throw new Error(
        `[sync-atlas-tree] 群组 ${gid} 坐标不一致: CN=(${cg.x},${cg.y}) vs EN=(${eg.x},${eg.y})`
      );
    }
  }

  let allocatableCount = 0;
  let masteryCount = 0;
  let keystoneCount = 0;
  let notableCount = 0;
  let variantCount = 0;
  let wormholeCount = 0;
  const edgeSet = new Set();

  for (const id of cnNodeIds) {
    const cNode = cn.nodes[id];
    const eNode = en.nodes[id];

    assertEqualArrays(cNode.out || [], eNode.out || [], `节点 ${id}.out`);
    assertEqualArrays(cNode.in || [], eNode.in || [], `节点 ${id}.in`);

    if (cNode.group !== eNode.group || cNode.orbit !== eNode.orbit || cNode.orbitIndex !== eNode.orbitIndex) {
      throw new Error(`[sync-atlas-tree] 节点 ${id} 群组或轨道信息不一致`);
    }

    if (id !== "root") {
      if (cNode.isMastery) {
        masteryCount += 1;
      } else {
        allocatableCount += 1;
      }
      if (cNode.isKeystone) keystoneCount += 1;
      if (cNode.isNotable) notableCount += 1;
      if (cNode.isMultipleChoiceVariant) {
        variantCount += 1;
        const cEffects = (cNode.variantEffects || []).map((e) => e.effect);
        const eEffects = (eNode.variantEffects || []).map((e) => e.effect);
        assertEqualArrays(cEffects, eEffects, `变体节点 ${id} variantEffects`);
      }
      if (cNode.isWormhole) wormholeCount += 1;
    }

    if (id !== "root" && !cNode.isMastery) {
      for (const to of cNode.out || []) {
        const target = cn.nodes[to];
        if (!target || to === "root" || target.isMastery) continue;
        const a = Math.min(Number(id), Number(to));
        const b = Math.max(Number(id), Number(to));
        edgeSet.add(`${a}-${b}`);
      }
    }
  }

  return {
    totalNodes: cnNodeIds.length,
    totalGroups: cnGroupIds.length,
    allocatableCount,
    masteryCount,
    keystoneCount,
    notableCount,
    variantCount,
    wormholeCount,
    undirectedEdgeCount: edgeSet.size,
    totalPoints: cn.points?.totalPoints ?? 0,
  };
}

function cleanFilenameFromUrl(url) {
  const parsed = new URL(url);
  const base = path.basename(parsed.pathname);
  if (!base || !/^[a-zA-Z0-9._-]+$/.test(base)) {
    throw new Error(`[sync-atlas-tree] 非法雪碧图文件名: ${url}`);
  }
  return base;
}

async function downloadSprites(cnSprites) {
  fs.mkdirSync(SPRITE_OUT_DIR, { recursive: true });

  const compactSprites = {};
  const uniqueDownloads = new Map(); // filename -> { url, groups: [] }

  for (const [spriteKey, zoomMap] of Object.entries(cnSprites || {})) {
    const selectedZoom = zoomMap[TARGET_ZOOM]
      ? TARGET_ZOOM
      : zoomMap["1"]
        ? "1"
        : Object.keys(zoomMap).sort((a, b) => Number(b) - Number(a))[0];

    const entry = zoomMap[selectedZoom];
    if (!entry || !entry.filename) {
      throw new Error(`[sync-atlas-tree] 雪碧图分组 ${spriteKey} 缺少有效图像条目`);
    }

    const localFile = cleanFilenameFromUrl(entry.filename);
    if (!uniqueDownloads.has(localFile)) {
      uniqueDownloads.set(localFile, { url: entry.filename, groups: [] });
    }
    uniqueDownloads.get(localFile).groups.push(spriteKey);

    compactSprites[spriteKey] = {
      file: localFile,
      zoom: Number(selectedZoom),
      w: entry.w,
      h: entry.h,
      coords: entry.coords || {},
    };
  }

  // 清理历史残留未引用文件
  for (const existing of fs.readdirSync(SPRITE_OUT_DIR)) {
    if (!uniqueDownloads.has(existing)) {
      fs.unlinkSync(path.join(SPRITE_OUT_DIR, existing));
    }
  }

  const downloadedFiles = [];
  let totalBytes = 0;

  for (const [localFile, info] of uniqueDownloads.entries()) {
    const res = await fetch(info.url, { headers: REQUEST_HEADERS });
    if (!res.ok) {
      throw new Error(`[sync-atlas-tree] 下载雪碧图失败 ${info.url}: HTTP ${res.status}`);
    }
    const buf = Buffer.from(await res.arrayBuffer());
    const outPath = path.join(SPRITE_OUT_DIR, localFile);
    fs.writeFileSync(outPath, buf);
    const sha256 = crypto.createHash("sha256").update(buf).digest("hex");
    totalBytes += buf.length;
    downloadedFiles.push({
      file: localFile,
      bytes: buf.length,
      sha256,
      groups: info.groups,
    });
  }

  return { compactSprites, downloadedFiles, totalBytes };
}

function buildCompactSnapshot(cn, en, enSourceUrl, compactSprites) {
  const startNodeId = String(cn.nodes?.root?.out?.[0] || "29045");

  const compactGroups = {};
  for (const [gid, g] of Object.entries(cn.groups || {})) {
    const item = {
      x: g.x,
      y: g.y,
      orbits: g.orbits || [],
      nodes: g.nodes || [],
    };
    if (g.background) {
      item.background = g.background;
    }
    compactGroups[gid] = item;
  }

  const compactNodes = {};
  for (const [id, cNode] of Object.entries(cn.nodes || {})) {
    const eNode = en.nodes[id] || {};
    if (id === "root") {
      compactNodes.root = {
        group: cNode.group ?? 0,
        orbit: cNode.orbit ?? 0,
        orbitIndex: cNode.orbitIndex ?? 0,
        out: cNode.out || [],
        in: cNode.in || [],
      };
      continue;
    }

    const node = {
      skill: cNode.skill,
      name: cNode.name || "",
      nameEn: eNode.name || "",
      icon: cNode.icon || "",
      stats: cNode.stats || [],
      statsEn: eNode.stats || [],
      group: cNode.group,
      orbit: cNode.orbit,
      orbitIndex: cNode.orbitIndex,
      out: cNode.out || [],
      in: cNode.in || [],
    };

    if (cNode.isNotable) node.isNotable = true;
    if (cNode.isKeystone) node.isKeystone = true;
    if (cNode.isMastery) node.isMastery = true;
    if (cNode.isWormhole) node.isWormhole = true;
    if (cNode.isMultipleChoiceVariant) node.isMultipleChoiceVariant = true;
    if (cNode.reminderText?.length) node.reminderText = cNode.reminderText;
    if (eNode.reminderText?.length) node.reminderTextEn = eNode.reminderText;
    if (cNode.flavourText?.length) node.flavourText = cNode.flavourText;
    if (cNode.connections?.length) node.connections = cNode.connections;

    if (cNode.variantEffects?.length) {
      const enEffectById = new Map(
        (eNode.variantEffects || []).map((ef) => [ef.effect, ef])
      );
      node.variantEffects = cNode.variantEffects.map((ef) => {
        const enEf = enEffectById.get(ef.effect);
        const item = {
          effect: ef.effect,
          stats: ef.stats || [],
          statsEn: enEf?.stats || [],
        };
        if (ef.reminderText?.length) item.reminderText = ef.reminderText;
        if (enEf?.reminderText?.length) item.reminderTextEn = enEf.reminderText;
        return item;
      });
    }

    compactNodes[id] = node;
  }

  return {
    schemaVersion: 1,
    gameVersion: "3.30",
    tree: cn.tree || "Atlas",
    syncedAt: new Date().toISOString(),
    sources: {
      cn: CN_URL,
      en: enSourceUrl,
    },
    startNodeId,
    points: {
      totalPoints: cn.points?.totalPoints ?? 150,
      ascendancyPoints: cn.points?.ascendancyPoints ?? 0,
    },
    bounds: {
      minX: cn.min_x,
      minY: cn.min_y,
      maxX: cn.max_x,
      maxY: cn.max_y,
    },
    constants: {
      PSSCentreInnerRadius: cn.constants?.PSSCentreInnerRadius ?? 130,
      skillsPerOrbit: cn.constants?.skillsPerOrbit || [1, 6, 16, 16, 40, 72, 72],
      orbitRadii: cn.constants?.orbitRadii || [0, 82, 162, 335, 493, 662, 846],
    },
    sprites: compactSprites,
    groups: compactGroups,
    nodes: compactNodes,
  };
}

async function main() {
  console.log("[sync-atlas-tree] 拉取国服权威中文异界天赋树...");
  const cnResult = await fetchJsonOrHtmlTree(CN_URL, false);
  console.log(`[sync-atlas-tree] 国服拉取完成 (${cnResult.elapsedMs} ms)`);

  console.log("[sync-atlas-tree] 拉取英文校验源...");
  const enResult = await fetchEnglishSource();
  console.log(`[sync-atlas-tree] 英文源拉取完成 (${enResult.elapsedMs} ms, ${enResult.url})`);

  console.log("[sync-atlas-tree] 执行中英文全量节点 / 群组 / 边 / 变体一致性校验...");
  const stats = validateCnEnAlignment(cnResult.data, enResult.data);
  console.log("[sync-atlas-tree] 校验通过:", stats);

  console.log("[sync-atlas-tree] 下载 zoom=0.5 离线高清雪碧图...");
  const { compactSprites, downloadedFiles, totalBytes } = await downloadSprites(
    cnResult.data.sprites
  );

  const snapshot = buildCompactSnapshot(
    cnResult.data,
    enResult.data,
    enResult.url,
    compactSprites
  );

  fs.mkdirSync(path.dirname(DATA_OUT_PATH), { recursive: true });
  const serialized = JSON.stringify(snapshot);
  fs.writeFileSync(DATA_OUT_PATH, serialized, "utf8");

  // 确保无外链 CDN 残留
  if (/poecdn\.game\.qq\.com|web\.poecdn\.com/i.test(serialized)) {
    throw new Error("[sync-atlas-tree] 检测到快照中包含外部 CDN 链接，中止！");
  }

  const snapshotKB = (Buffer.byteLength(serialized, "utf8") / 1024).toFixed(1);
  const spritesMB = (totalBytes / (1024 * 1024)).toFixed(2);
  console.log(`\n[sync-atlas-tree] 同步成功!`);
  console.log(`  快照文件: ${path.relative(ROOT_DIR, DATA_OUT_PATH)} (${snapshotKB} KB)`);
  console.log(`  雪碧图目录: ${path.relative(ROOT_DIR, SPRITE_OUT_DIR)} (${downloadedFiles.length} 张, 合计 ${spritesMB} MB)`);
  for (const f of downloadedFiles) {
    console.log(
      `    - ${f.file.padEnd(32)} ${(f.bytes / 1024).toFixed(1).padStart(7)} KB  sha256=${f.sha256.slice(0, 12)}`
    );
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
