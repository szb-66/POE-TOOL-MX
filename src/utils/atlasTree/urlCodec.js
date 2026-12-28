/**
 * PoE 3.30 异界天赋树官方 URL 双向编解码器（完全兼容国服与国际服）。
 *
 * 与官方 `poecdn.game.qq.com/dist/legacy/main.*.js` (`PoE/PassiveSkillTree/GenerateLink`,
 * `PoE/PassiveSkillTree/Version = 6`, `PoE/PassiveSkillTree/ByteEncoder`) 及
 * `skilltree.*.js` (`loadHistoryUrl`, `ByteDecoder`) 逐字节核对一致：
 *
 * 二进制大端序（Big-Endian）布局，再经标准 Base64 并做 URL-safe 替换（+ -> -, / -> _）：
 *
 * [Version 5 / 6 / 7+]
 *   Offset  Size  Type       Meaning
 *   0       4     uint32 BE  版本号（官方当前写入 6；解码支持 5 / 6 / 7+）
 *   4       1     uint8      characterClass（异界盘固定 0）
 *   5       1     uint8      ascendancyByte = ascendancyClass | (alternateAscendancyClass << 2)（异界盘固定 0）
 *   6       1     uint8      nodeCount（已点选消耗点数的节点数量，不含起点 29045）
 *   7       2*N   uint16 BE  hashes[0..N-1]（各已点节点的 skill ID）
 *   7+2N    1     uint8      expansionCount（星团扩展节点数，异界盘固定 0）
 *   ...     2*M   uint16 BE  hashesEx[0..M-1]
 *   (若仍有剩余字节)
 *   ...     1     uint8      effectCount（专精/3.30 变体大点 allocatedEffects 数量）
 *   ...     4*K   uint32 BE  每项为 (effectId << 16) | (nodeId & 0xFFFF)
 *                             低 16 位 = 变体节点 ID，高 16 位 = 已选 variantEffect.effect ID
 *
 * [Version 4（向下兼容解码）]
 *   0..3    4     uint32 BE  版本号 = 4
 *   4       1     uint8      characterClass
 *   5       1     uint8      ascendancyClass
 *   6       1     uint8      fullscreen
 *   7..end  2*N   uint16 BE  hashes[0..N-1]
 */

import { START_NODE_ID, pruneDisconnectedNodes } from "./graph.js";

export const ATLAS_URL_CURRENT_VERSION = 6;

export const ATLAS_SERVER_BASE_URLS = {
  cn: "https://poe.game.qq.com/fullscreen-atlas-skill-tree",
  intl: "https://www.pathofexile.com/fullscreen-atlas-skill-tree",
};

const KNOWN_PATH_SEGMENTS = new Set([
  "passive-skill-tree",
  "atlas-skill-tree",
  "fullscreen-passive-skill-tree",
  "fullscreen-atlas-skill-tree",
  "standard",
  "ruthless",
  "preview",
  "league",
  "ruthless-league",
  "alternate",
  "ruthless-alternate",
  "pc",
  "xbox",
  "sony",
]);

function bytesToBase64Url(bytes) {
  let base64;
  if (typeof Buffer !== "undefined") {
    base64 = Buffer.from(bytes).toString("base64");
  } else {
    let bin = "";
    for (let i = 0; i < bytes.length; i += 1) {
      bin += String.fromCharCode(bytes[i]);
    }
    base64 = btoa(bin);
  }
  return base64.replace(/\+/g, "-").replace(/\//g, "_");
}

function base64UrlToBytes(hash) {
  let normalized = decodeURIComponent(String(hash || "").trim())
    .replace(/-/g, "+")
    .replace(/_/g, "/")
    .replace(/\s+/g, "");

  if (!normalized) {
    throw new Error("空的异界天赋树编码");
  }
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(normalized)) {
    throw new Error("非法的 Base64 URL 编码字符");
  }
  const mod = normalized.length % 4;
  if (mod === 1) {
    throw new Error("Base64 编码长度不合法");
  }
  if (mod > 0) {
    normalized += "=".repeat(4 - mod);
  }

  if (typeof Buffer !== "undefined") {
    return new Uint8Array(Buffer.from(normalized, "base64"));
  }
  const bin = atob(normalized);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

class BinaryWriter {
  constructor() {
    this.bytes = [];
  }
  writeUint8(v) {
    this.bytes.push(v & 0xff);
  }
  writeUint16(v) {
    this.bytes.push((v >>> 8) & 0xff, v & 0xff);
  }
  writeUint32(v) {
    this.bytes.push(
      (v >>> 24) & 0xff,
      (v >>> 16) & 0xff,
      (v >>> 8) & 0xff,
      v & 0xff
    );
  }
  toUint8Array() {
    return new Uint8Array(this.bytes);
  }
}

class BinaryReader {
  constructor(bytes) {
    this.bytes = bytes;
    this.pos = 0;
  }
  remaining() {
    return this.bytes.length - this.pos;
  }
  hasData() {
    return this.pos < this.bytes.length;
  }
  readUint8() {
    if (this.pos + 1 > this.bytes.length) throw new Error("二进制流读取越界 (uint8)");
    return this.bytes[this.pos++];
  }
  readUint16() {
    if (this.pos + 2 > this.bytes.length) throw new Error("二进制流读取越界 (uint16)");
    const v = (this.bytes[this.pos] << 8) | this.bytes[this.pos + 1];
    this.pos += 2;
    return v >>> 0;
  }
  readUint32() {
    if (this.pos + 4 > this.bytes.length) throw new Error("二进制流读取越界 (uint32)");
    const v =
      (this.bytes[this.pos] * 0x1000000) +
      ((this.bytes[this.pos + 1] << 16) |
        (this.bytes[this.pos + 2] << 8) |
        this.bytes[this.pos + 3]);
    this.pos += 4;
    return v >>> 0;
  }
}

/**
 * 从完整官方链接（国服/国际服）或纯 hash 字符串中提取编码 hash。
 */
export function extractAtlasHashFromInput(input) {
  const raw = String(input || "").trim();
  if (!raw) return "";

  let cleaned = raw;
  // 去掉 ?query 与 #fragment
  const qIdx = cleaned.indexOf("?");
  if (qIdx >= 0) cleaned = cleaned.slice(0, qIdx);
  const hIdx = cleaned.indexOf("#");
  if (hIdx >= 0) cleaned = cleaned.slice(0, hIdx);

  if (!cleaned.includes("/")) {
    return cleaned;
  }

  const segments = cleaned.split("/").filter(Boolean);
  for (let i = segments.length - 1; i >= 0; i -= 1) {
    const seg = segments[i];
    if (KNOWN_PATH_SEGMENTS.has(seg.toLowerCase())) continue;
    if (/^\d+\.\d+(\.\d+)*$/.test(seg)) continue; // 跳过路径中的版本号如 /3.30.0/
    if (/^https?:$/i.test(seg) || seg.includes(".")) continue; // 跳过协议和域名
    return seg;
  }

  return "";
}

/**
 * 将已点节点与变体选择编码为官方完全互通的 URL 与纯 hash。
 */
export function encodeAtlasTreeUrl({
  allocatedNodeIds = [],
  variants = {},
  serverId = "cn",
  version = ATLAS_URL_CURRENT_VERSION,
  startNodeId = START_NODE_ID,
} = {}) {
  const startIdStr = String(startNodeId);
  const uniqueNodeNums = [];
  const seen = new Set();

  for (const rawId of allocatedNodeIds || []) {
    const strId = String(rawId);
    if (strId === startIdStr) continue;
    const num = Number(strId);
    if (!Number.isInteger(num) || num <= 0 || num > 0xffff) continue;
    if (!seen.has(num)) {
      seen.add(num);
      uniqueNodeNums.push(num);
    }
  }
  uniqueNodeNums.sort((a, b) => a - b);

  if (uniqueNodeNums.length > 255) {
    throw new Error(`节点数量超过单字节上限 (255): ${uniqueNodeNums.length}`);
  }

  const variantEntries = [];
  const variantIterable =
    variants instanceof Map ? variants.entries() : Object.entries(variants || {});
  for (const [rawNodeId, rawEffectId] of variantIterable) {
    const nodeNum = Number(rawNodeId);
    const effectNum = Number(rawEffectId);
    if (!seen.has(nodeNum)) continue;
    if (!Number.isInteger(effectNum) || effectNum <= 0 || effectNum > 0xffff) continue;
    variantEntries.push([nodeNum, effectNum]);
  }
  variantEntries.sort((a, b) => a[0] - b[0]);

  const writer = new BinaryWriter();
  writer.writeUint32(version);
  writer.writeUint8(0); // characterClass (Atlas = 0)
  writer.writeUint8(0); // ascendancyClass | (alternateAscendancyClass << 2) (Atlas = 0)
  writer.writeUint8(uniqueNodeNums.length);
  for (const nodeNum of uniqueNodeNums) {
    writer.writeUint16(nodeNum);
  }
  writer.writeUint8(0); // hashesEx length (Atlas = 0)
  writer.writeUint8(variantEntries.length);
  for (const [nodeNum, effectNum] of variantEntries) {
    // 官方 GenerateLink: parseInt(nodeId) + (effectId << 16)
    const packed = (((effectNum & 0xffff) << 16) | (nodeNum & 0xffff)) >>> 0;
    writer.writeUint32(packed);
  }

  const hash = bytesToBase64Url(writer.toUint8Array());
  const cnUrl = `${ATLAS_SERVER_BASE_URLS.cn}/${hash}`;
  const intlUrl = `${ATLAS_SERVER_BASE_URLS.intl}/${hash}`;
  const baseUrl =
    serverId === "intl" || serverId === "en"
      ? ATLAS_SERVER_BASE_URLS.intl
      : ATLAS_SERVER_BASE_URLS.cn;

  return {
    hash,
    url: `${baseUrl}/${hash}`,
    cnUrl,
    intlUrl,
    version,
    nodeCount: uniqueNodeNums.length,
    variantCount: variantEntries.length,
  };
}

/**
 * 解码官方国服/国际服链接或纯 hash，并可选对照 3.30 图对象做节点存在性、变体合法性与连通性校验。
 */
export function decodeAtlasTreeUrl(input, graph = null) {
  const hash = extractAtlasHashFromInput(input);
  if (!hash) {
    return {
      ok: false,
      error: "未识别到有效的异界天赋树链接或编码",
      hash: "",
      version: null,
      allocatedNodeIds: [],
      variants: {},
      rawNodeIds: [],
      ignoredNodeIds: [],
      ignoredVariants: [],
      disconnectedNodeIds: [],
      isConnected: false,
      warnings: [],
    };
  }

  let bytes;
  try {
    bytes = base64UrlToBytes(hash);
  } catch (err) {
    return {
      ok: false,
      error: `Base64 解码失败：${err.message}`,
      hash,
      version: null,
      allocatedNodeIds: [],
      variants: {},
      rawNodeIds: [],
      ignoredNodeIds: [],
      ignoredVariants: [],
      disconnectedNodeIds: [],
      isConnected: false,
      warnings: [],
    };
  }

  if (bytes.length < 7) {
    return {
      ok: false,
      error: "编码长度过短，无法解析异界天赋树头部",
      hash,
      version: null,
      allocatedNodeIds: [],
      variants: {},
      rawNodeIds: [],
      ignoredNodeIds: [],
      ignoredVariants: [],
      disconnectedNodeIds: [],
      isConnected: false,
      warnings: [],
    };
  }

  const reader = new BinaryReader(bytes);
  const warnings = [];
  let version;
  const rawNodeIds = [];
  const rawExpansionIds = [];
  const rawEffects = {};

  try {
    version = reader.readUint32();
    if (version <= 3) {
      return {
        ok: false,
        error: `不支持的过旧编码版本 (v${version})`,
        hash,
        version,
        allocatedNodeIds: [],
        variants: {},
        rawNodeIds: [],
        ignoredNodeIds: [],
        ignoredVariants: [],
        disconnectedNodeIds: [],
        isConnected: false,
        warnings: [],
      };
    }

    if (version === 4) {
      reader.readUint8(); // characterClass
      reader.readUint8(); // ascendancyClass
      reader.readUint8(); // fullscreen
      while (reader.remaining() >= 2) {
        const nid = reader.readUint16();
        if (nid > 0) rawNodeIds.push(String(nid));
      }
    } else {
      // Version 5 / 6 / 7+
      reader.readUint8(); // characterClass
      reader.readUint8(); // ascendancy | (alternateAscendancy << 2)
      const nodeCount = reader.readUint8();
      for (let i = 0; i < nodeCount; i += 1) {
        const nid = reader.readUint16();
        if (nid > 0) rawNodeIds.push(String(nid));
      }
      if (reader.hasData()) {
        const exCount = reader.readUint8();
        for (let i = 0; i < exCount; i += 1) {
          const eid = reader.readUint16();
          if (eid > 0) rawExpansionIds.push(String(eid));
        }
      }
      if (reader.hasData()) {
        const effectCount = reader.readUint8();
        for (let i = 0; i < effectCount; i += 1) {
          const packed = reader.readUint32();
          const nodeId = String(packed & 0xffff);
          const effectId = packed >>> 16;
          if (nodeId !== "0" && effectId > 0) {
            rawEffects[nodeId] = effectId;
          }
        }
      }
    }
  } catch (err) {
    return {
      ok: false,
      error: `二进制解析失败：${err.message}`,
      hash,
      version: version ?? null,
      allocatedNodeIds: [],
      variants: {},
      rawNodeIds,
      ignoredNodeIds: [],
      ignoredVariants: [],
      disconnectedNodeIds: [],
      isConnected: false,
      warnings,
    };
  }

  const startIdStr = graph?.startNodeId || START_NODE_ID;
  const dedupedRaw = [...new Set(rawNodeIds)].filter((id) => id !== startIdStr);

  if (!graph) {
    return {
      ok: true,
      error: null,
      hash,
      version,
      allocatedNodeIds: dedupedRaw,
      variants: rawEffects,
      rawNodeIds,
      ignoredNodeIds: [],
      ignoredVariants: [],
      disconnectedNodeIds: [],
      isConnected: true,
      warnings,
    };
  }

  const validNodes = [];
  const ignoredNodeIds = [];

  for (const id of dedupedRaw) {
    if (graph.allocatableSet.has(id)) {
      validNodes.push(id);
    } else {
      ignoredNodeIds.push(id);
    }
  }

  if (ignoredNodeIds.length > 0) {
    warnings.push(
      `检测到 ${ignoredNodeIds.length} 个在 3.30 异界天赋盘中不存在的节点（可能来自旧赛季链接），已自动忽略。`
    );
  }

  const validNodeSet = new Set(validNodes);
  const { kept, removed: disconnectedNodeIds } = pruneDisconnectedNodes(graph, validNodeSet);
  const isConnected = disconnectedNodeIds.length === 0;
  if (!isConnected) {
    warnings.push(
      `检测到 ${disconnectedNodeIds.length} 个未与起点连通的孤立节点，已标记为断连节点。`
    );
  }

  const variants = {};
  const ignoredVariants = [];
  for (const [nodeId, effectId] of Object.entries(rawEffects)) {
    const node = graph.getNode(nodeId);
    const hasEffect =
      node &&
      node.isVariant &&
      node.variantEffects.some((ef) => ef.effect === effectId);
    if (validNodeSet.has(nodeId) && hasEffect) {
      variants[nodeId] = effectId;
    } else {
      ignoredVariants.push({ nodeId, effectId });
    }
  }

  if (ignoredVariants.length > 0) {
    warnings.push(`已忽略 ${ignoredVariants.length} 个无效或未点选节点的变体配置。`);
  }

  return {
    ok: true,
    error: null,
    hash,
    version,
    allocatedNodeIds: validNodes,
    connectedNodeIds: [...kept],
    variants,
    rawNodeIds,
    ignoredNodeIds,
    ignoredVariants,
    disconnectedNodeIds,
    isConnected,
    warnings,
  };
}
