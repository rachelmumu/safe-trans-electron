/**
 * Safe Trans 传输协议（Node 版，与前端 src/protocol/packet.ts 严格对齐，小端字节序）
 *
 * v1 普通包：[magic:2][version:1=1][flags:1][total:4][index:4][plen:2][crc16:2][payload:N]
 *   - index==0 的 payload 为文件元数据
 *   - flags bit0=compressed, bit2=fountain（标记此 meta 属于喷泉码流）
 *
 * v2 喷泉码包：[magic:2][version:1=2][flags:1][total:4][seed:8][plen:2][crc16:2][payload:N]
 *   - total = 原始符号数 k；seed 决定异或了哪些符号（收发端用同一 PRNG 重放）
 *   - payload = 若干原始符号逐字节异或的结果（长度恒为 symbolSize，末尾补零）
 */

const MAGIC = [0x51, 0x52];
const VERSION = 1;
const VERSION_FOUNTAIN = 2;
const HEADER_SIZE = 16;
const HEADER_SIZE_V2 = 20;
const FLAG_COMPRESSED = 1 << 0;
const FLAG_FOUNTAIN = 1 << 2;

function crc16(data) {
  let crc = 0xffff;
  for (let i = 0; i < data.length; i++) {
    crc ^= data[i] << 8;
    for (let b = 0; b < 8; b++) {
      crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc;
}

function encodePacket(flags, total, index, payload) {
  const buf = Buffer.alloc(HEADER_SIZE + payload.length);
  buf[0] = MAGIC[0];
  buf[1] = MAGIC[1];
  buf[2] = VERSION;
  buf[3] = flags;
  buf.writeUInt32LE(total, 4);
  buf.writeUInt32LE(index, 8);
  buf.writeUInt16LE(payload.length, 12);
  buf.writeUInt16LE(crc16(payload), 14);
  payload.copy(buf, HEADER_SIZE);
  return buf;
}

function packetToBase64(flags, total, index, payload) {
  return encodePacket(flags, total, index, payload).toString("base64");
}

/* ---------- v2 喷泉码包 ---------- */

function encodeFountainPacket(flags, total, seed, payload) {
  const buf = Buffer.alloc(HEADER_SIZE_V2 + payload.length);
  buf[0] = MAGIC[0];
  buf[1] = MAGIC[1];
  buf[2] = VERSION_FOUNTAIN;
  buf[3] = flags;
  buf.writeUInt32LE(total, 4);
  buf.writeBigUInt64LE(BigInt(seed), 8);
  buf.writeUInt16LE(payload.length, 16);
  buf.writeUInt16LE(crc16(payload), 18);
  payload.copy(buf, HEADER_SIZE_V2);
  return buf;
}

function packetToBase64V2(flags, total, seed, payload) {
  return encodeFountainPacket(flags, total, seed, payload).toString("base64");
}

/** 自动识别 v1 / v2 并解析；返回带 version 字段的对象，失败返回 null */
function decodeAny(b64) {
  try {
    const data = Buffer.from(b64, "base64");
    if (data.length < 4) return null;
    if (data[0] !== MAGIC[0] || data[1] !== MAGIC[1]) return null;
    const version = data[2];
    if (version === VERSION) {
      if (data.length < HEADER_SIZE) return null;
      const flags = data[3];
      const total = data.readUInt32LE(4);
      const index = data.readUInt32LE(8);
      const plen = data.readUInt16LE(12);
      const cksum = data.readUInt16LE(14);
      if (data.length < HEADER_SIZE + plen) return null;
      const payload = data.subarray(HEADER_SIZE, HEADER_SIZE + plen);
      if (crc16(payload) !== cksum) return null;
      return { version, flags, totalChunks: total, chunkIndex: index, payload };
    }
    if (version === VERSION_FOUNTAIN) {
      if (data.length < HEADER_SIZE_V2) return null;
      const flags = data[3];
      const total = data.readUInt32LE(4);
      const seed = Number(data.readBigUInt64LE(8));
      const plen = data.readUInt16LE(16);
      const cksum = data.readUInt16LE(18);
      if (data.length < HEADER_SIZE_V2 + plen) return null;
      const payload = data.subarray(HEADER_SIZE_V2, HEADER_SIZE_V2 + plen);
      if (crc16(payload) !== cksum) return null;
      return { version, flags, totalChunks: total, seed, payload };
    }
    return null;
  } catch {
    return null;
  }
}

/** 仅解析 v1 普通包（兼容旧调用） */
function base64ToPacket(b64) {
  const p = decodeAny(b64);
  if (!p || p.version !== VERSION) return null;
  return { flags: p.flags, totalChunks: p.totalChunks, chunkIndex: p.chunkIndex, payload: p.payload };
}

function buildMetaPayload(fileName, fileSize, sha256Hex, compressedSize) {
  const nameBuf = Buffer.from(fileName, "utf8");
  const hasCompressed = typeof compressedSize === "number" && compressedSize >= 0;
  const buf = Buffer.alloc(2 + nameBuf.length + 8 + 32 + (hasCompressed ? 8 : 0));
  buf.writeUInt16LE(nameBuf.length, 0);
  nameBuf.copy(buf, 2);
  buf.writeBigUInt64LE(BigInt(fileSize), 2 + nameBuf.length);
  Buffer.from(sha256Hex, "hex").copy(buf, 2 + nameBuf.length + 8);
  if (hasCompressed) {
    buf.writeBigUInt64LE(BigInt(compressedSize), 2 + nameBuf.length + 8 + 32);
  }
  return buf;
}

function parseMetaPayload(payload) {
  try {
    if (payload.length < 2) return null;
    const nameLen = payload.readUInt16LE(0);
    if (payload.length < 2 + nameLen + 8 + 32) return null;
    const fileName = payload.toString("utf8", 2, 2 + nameLen);
    const fileSize = Number(payload.readBigUInt64LE(2 + nameLen));
    const sha256 = payload.subarray(2 + nameLen + 8, 2 + nameLen + 8 + 32);
    const baseEnd = 2 + nameLen + 8 + 32;
    let compressedSize;
    if (payload.length >= baseEnd + 8) {
      compressedSize = Number(payload.readBigUInt64LE(baseEnd));
    }
    return { fileName, fileSize, sha256: sha256.toString("hex"), compressedSize };
  } catch {
    return null;
  }
}

module.exports = {
  FLAG_COMPRESSED,
  FLAG_FOUNTAIN,
  packetToBase64,
  packetToBase64V2,
  base64ToPacket,
  decodeAny,
  buildMetaPayload,
  parseMetaPayload,
  HEADER_SIZE,
  HEADER_SIZE_V2,
};
