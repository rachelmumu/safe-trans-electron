/**
 * Safe Trans 传输协议（Node 版，与前端 src/protocol/packet.ts 严格对齐，小端字节序）
 *
 * Packet 布局：[magic:2][version:1][flags:1][total:4][index:4][plen:2][crc16:2][payload:N]
 */

const MAGIC = [0x51, 0x52];
const VERSION = 1;
const HEADER_SIZE = 16;
const FLAG_COMPRESSED = 1 << 0;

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

function base64ToPacket(b64) {
  try {
    const data = Buffer.from(b64, "base64");
    if (data.length < HEADER_SIZE) return null;
    if (data[0] !== MAGIC[0] || data[1] !== MAGIC[1] || data[2] !== VERSION) return null;
    const flags = data[3];
    const total = data.readUInt32LE(4);
    const index = data.readUInt32LE(8);
    const plen = data.readUInt16LE(12);
    const cksum = data.readUInt16LE(14);
    if (data.length < HEADER_SIZE + plen) return null;
    const payload = data.subarray(HEADER_SIZE, HEADER_SIZE + plen);
    if (crc16(payload) !== cksum) return null;
    return { flags, totalChunks: total, chunkIndex: index, payload };
  } catch {
    return null;
  }
}

function buildMetaPayload(fileName, fileSize, sha256Hex) {
  const nameBuf = Buffer.from(fileName, "utf8");
  const buf = Buffer.alloc(2 + nameBuf.length + 8 + 32);
  buf.writeUInt16LE(nameBuf.length, 0);
  nameBuf.copy(buf, 2);
  buf.writeBigUInt64LE(BigInt(fileSize), 2 + nameBuf.length);
  Buffer.from(sha256Hex, "hex").copy(buf, 2 + nameBuf.length + 8);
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
    return { fileName, fileSize, sha256: sha256.toString("hex") };
  } catch {
    return null;
  }
}

module.exports = {
  FLAG_COMPRESSED,
  packetToBase64,
  base64ToPacket,
  buildMetaPayload,
  parseMetaPayload,
  HEADER_SIZE,
};
