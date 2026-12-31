/**
 * Safe Trans 传输协议（与 Rust 后端 src-tauri/src/packet.rs 严格对齐）
 *
 * 单个二维码承载一个 Packet，编码为 base64 字符串。
 *
 * Packet 二进制布局（小端）：
 *   偏移  长度  字段
 *   0     2     magic       = 0x51 0x52 ("QR")
 *   2     1     version     = 1
 *   3     1     flags       bit0=compressed  bit1=has_fec
 *   4     4     total_chunks (u32)
 *   8     4     chunk_index  (u32)
 *   12    2     payload_len  (u16)
 *   14    2     checksum     (u16, CRC16/CCITT-FALSE over payload)
 *   16    N     payload
 *
 * 当 chunk_index == 0 时，payload 为文件元数据：
 *   0     2     filename_len (u16)
 *   2     M     filename (utf-8)
 *   2+M   8     file_size (u64)
 *   10+M  32    sha256
 * 其余 chunk 的 payload 为文件二进制数据块。
 */

export const MAGIC = [0x51, 0x52];
export const PROTOCOL_VERSION = 1;
export const HEADER_SIZE = 16;
export const FLAG_COMPRESSED = 1 << 0;
export const FLAG_HAS_FEC = 1 << 1;

export interface ParsedPacket {
  version: number;
  flags: number;
  totalChunks: number;
  chunkIndex: number;
  payload: Uint8Array;
  compressed: boolean;
  hasFec: boolean;
}

export interface FileMeta {
  fileName: string;
  fileSize: number;
  sha256: Uint8Array;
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

/** 解析二进制包；失败返回 null（magic/校验和错误） */
export function decodePacket(data: Uint8Array): ParsedPacket | null {
  if (data.length < HEADER_SIZE) return null;
  if (data[0] !== MAGIC[0] || data[1] !== MAGIC[1]) return null;
  const version = data[2];
  if (version !== PROTOCOL_VERSION) return null;
  const flags = data[3];
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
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
  };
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
    return { fileName, fileSize, sha256 };
  } catch {
    return null;
  }
}

/** 构造 chunk 0 的元数据 payload */
export function buildMetaPayload(meta: FileMeta): Uint8Array {
  const nameBytes = new TextEncoder().encode(meta.fileName);
  const buf = new Uint8Array(2 + nameBytes.length + 8 + 32);
  const dv = new DataView(buf.buffer);
  dv.setUint16(0, nameBytes.length, true);
  buf.set(nameBytes, 2);
  dv.setBigUint64(2 + nameBytes.length, BigInt(meta.fileSize), true);
  buf.set(meta.sha256, 2 + nameBytes.length + 8);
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
