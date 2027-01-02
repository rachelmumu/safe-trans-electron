/**
 * Safe Trans 传输协议
 *
 * 单个二维码承载一个 Packet，编码为 base64 字符串。
 *
 * v1 普通包（小端）：
 *   偏移  长度  字段
 *   0     2     magic       = 0x51 0x52 ("QR")
 *   2     1     version     = 1
 *   3     1     flags       bit0=compressed  bit1=has_fec  bit2=fountain
 *   4     4     total_chunks (u32)
 *   8     4     chunk_index  (u32)
 *   12    2     payload_len  (u16)
 *   14    2     checksum     (u16, CRC16/CCITT-FALSE over payload)
 *   16    N     payload
 *
 * v2 喷泉码包（小端）：
 *   0     2     magic
 *   2     1     version     = 2
 *   3     1     flags
 *   4     4     total        (u32)  原始符号数 k
 *   8     8     seed         (u64)  决定异或了哪些符号
 *   16    2     payload_len  (u16)
 *   18    2     checksum     (u16)
 *   20    N     payload
 *
 * 当 v1 chunk_index == 0 时，payload 为文件元数据：
 *   0     2     filename_len (u16)
 *   2     M     filename (utf-8)
 *   2+M   8     file_size (u64)
 *   10+M  32    sha256
 *   42+M  8     compressed_size (u64, 可选，喷泉码模式携带)
 */

export const MAGIC = [0x51, 0x52];
export const PROTOCOL_VERSION = 1;
export const PROTOCOL_VERSION_FOUNTAIN = 2;
export const HEADER_SIZE = 16;
export const HEADER_SIZE_V2 = 20;
export const FLAG_COMPRESSED = 1 << 0;
export const FLAG_HAS_FEC = 1 << 1;
export const FLAG_FOUNTAIN = 1 << 2;

export interface ParsedPacket {
  version: number;
  flags: number;
  totalChunks: number;
  /** v1: 分片索引；v2: 无意义，固定 -1 */
  chunkIndex: number;
  payload: Uint8Array;
  compressed: boolean;
  hasFec: boolean;
  /** 是否喷泉码流（v1 meta 带 FLAG_FOUNTAIN，或 v2 包） */
  fountain: boolean;
  /** v2 喷泉码包的种子 */
  seed?: number;
}

export interface FileMeta {
  fileName: string;
  fileSize: number;
  sha256: Uint8Array;
  /** 压缩后大小（喷泉码模式用于截断末尾补零） */
  compressedSize?: number;
}

/** CRC16/CCITT-FALSE: poly=0x1021 init=0xFFFF refin=false refout=false xorout=0 */
export function crc16(data: Uint8Array): number {
  let crc = 0xffff;
  for (let i = 0; i < data.length; i++) {
    crc ^= data[i] << 8;
    for (let b = 0; b < 8; b++) {
      if (crc & 0x8000) {
        crc = ((crc << 1) ^ 0x1021) & 0xffff;
      } else {
        crc = (crc << 1) & 0xffff;
      }
    }
  }
  return crc;
}

export function encodePacket(
  totalChunks: number,
  chunkIndex: number,
  payload: Uint8Array,
  flags = 0
): Uint8Array {
  const buf = new Uint8Array(HEADER_SIZE + payload.length);
  const dv = new DataView(buf.buffer);
  buf[0] = MAGIC[0];
  buf[1] = MAGIC[1];
  buf[2] = PROTOCOL_VERSION;
  buf[3] = flags & 0xff;
  dv.setUint32(4, totalChunks, true);
  dv.setUint32(8, chunkIndex, true);
  dv.setUint16(12, payload.length, true);
  dv.setUint16(14, crc16(payload), true);
  buf.set(payload, HEADER_SIZE);
  return buf;
}

/** 解析二进制包（自动识别 v1 普通包 / v2 喷泉码包）；失败返回 null */
export function decodePacket(data: Uint8Array): ParsedPacket | null {
  if (data.length < 4) return null;
  if (data[0] !== MAGIC[0] || data[1] !== MAGIC[1]) return null;
  const version = data[2];
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  if (version === PROTOCOL_VERSION) {
    if (data.length < HEADER_SIZE) return null;
    const flags = data[3];
    const totalChunks = dv.getUint32(4, true);
    const chunkIndex = dv.getUint32(8, true);
    const payloadLen = dv.getUint16(12, true);
    const checksum = dv.getUint16(14, true);
    if (data.length < HEADER_SIZE + payloadLen) return null;
    const payload = data.subarray(HEADER_SIZE, HEADER_SIZE + payloadLen);
    if (crc16(payload) !== checksum) return null;
    return {
      version,
      flags,
      totalChunks,
      chunkIndex,
      payload,
      compressed: (flags & FLAG_COMPRESSED) !== 0,
      hasFec: (flags & FLAG_HAS_FEC) !== 0,
      fountain: (flags & FLAG_FOUNTAIN) !== 0,
    };
  }
  if (version === PROTOCOL_VERSION_FOUNTAIN) {
    if (data.length < HEADER_SIZE_V2) return null;
    const flags = data[3];
    const totalChunks = dv.getUint32(4, true);
    const seed = Number(dv.getBigUint64(8, true));
    const payloadLen = dv.getUint16(16, true);
    const checksum = dv.getUint16(18, true);
    if (data.length < HEADER_SIZE_V2 + payloadLen) return null;
    const payload = data.subarray(HEADER_SIZE_V2, HEADER_SIZE_V2 + payloadLen);
    if (crc16(payload) !== checksum) return null;
    return {
      version,
      flags,
      totalChunks,
      chunkIndex: -1,
      payload,
      compressed: (flags & FLAG_COMPRESSED) !== 0,
      hasFec: false,
      fountain: true,
      seed,
    };
  }
  return null;
}

/** 构造 v2 喷泉码包（浏览器端） */
export function encodeFountainPacket(
  totalChunks: number,
  seed: number,
  payload: Uint8Array,
  flags = 0
): Uint8Array {
  const buf = new Uint8Array(HEADER_SIZE_V2 + payload.length);
  const dv = new DataView(buf.buffer);
  buf[0] = MAGIC[0];
  buf[1] = MAGIC[1];
  buf[2] = PROTOCOL_VERSION_FOUNTAIN;
  buf[3] = flags & 0xff;
  dv.setUint32(4, totalChunks, true);
  dv.setBigUint64(8, BigInt(seed), true);
  dv.setUint16(16, payload.length, true);
  dv.setUint16(18, crc16(payload), true);
  buf.set(payload, HEADER_SIZE_V2);
  return buf;
}

/** 解析 chunk 0 的元数据 payload */
export function parseMetaPayload(payload: Uint8Array): FileMeta | null {
  try {
    const dv = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
    if (payload.length < 2) return null;
    const nameLen = dv.getUint16(0, true);
    if (payload.length < 2 + nameLen + 8 + 32) return null;
    const fileName = new TextDecoder().decode(
      payload.subarray(2, 2 + nameLen)
    );
    const fileSize = Number(dv.getBigUint64(2 + nameLen, true));
    const sha256 = payload.subarray(2 + nameLen + 8, 2 + nameLen + 8 + 32);
    const baseEnd = 2 + nameLen + 8 + 32;
    let compressedSize: number | undefined;
    if (payload.length >= baseEnd + 8) {
      compressedSize = Number(dv.getBigUint64(baseEnd, true));
    }
    return { fileName, fileSize, sha256, compressedSize };
  } catch {
    return null;
  }
}

/** 构造 chunk 0 的元数据 payload */
export function buildMetaPayload(meta: FileMeta): Uint8Array {
  const nameBytes = new TextEncoder().encode(meta.fileName);
  const hasCompressed = typeof meta.compressedSize === "number";
  const buf = new Uint8Array(2 + nameBytes.length + 8 + 32 + (hasCompressed ? 8 : 0));
  const dv = new DataView(buf.buffer);
  dv.setUint16(0, nameBytes.length, true);
  buf.set(nameBytes, 2);
  dv.setBigUint64(2 + nameBytes.length, BigInt(meta.fileSize), true);
  buf.set(meta.sha256, 2 + nameBytes.length + 8);
  if (hasCompressed) {
    dv.setBigUint64(2 + nameBytes.length + 8 + 32, BigInt(meta.compressedSize as number), true);
  }
  return buf;
}

/* ---------- base64（兼容任意二进制） ---------- */

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}
