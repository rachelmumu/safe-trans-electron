import { base64ToBytes, bytesToBase64 } from "../protocol/packet";

export type SignalKind = "offer" | "answer";

export interface SignalFrame {
  sessionId: string;
  kind: SignalKind;
  index: number;
  count: number;
  payload: string;
}

const SIGNAL_PREFIX = "STFB1";
const SIGNAL_PART_LENGTH = 350;

export function createSignalSessionId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function createSignalFrames(
  sessionId: string,
  kind: SignalKind,
  description: RTCSessionDescriptionInit
): string[] {
  if (typeof description.sdp !== "string" || description.sdp.length === 0) {
    throw new Error("WebRTC 连接描述为空");
  }
  const json = JSON.stringify({ type: description.type, sdp: description.sdp });
  const encoded = bytesToBase64(new TextEncoder().encode(json))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
  const count = Math.ceil(encoded.length / SIGNAL_PART_LENGTH);
  if (count < 1 || count > 64) {
    throw new Error("WebRTC 信令数据过大，无法通过二维码配对");
  }
  const frames: string[] = [];
  for (let i = 0; i < count; i++) {
    const payload = encoded.slice(i * SIGNAL_PART_LENGTH, (i + 1) * SIGNAL_PART_LENGTH);
    frames.push(`${SIGNAL_PREFIX}|${sessionId}|${kind}|${i + 1}|${count}|${payload}`);
  }
  return frames;
}

export function parseSignalFrame(text: string): SignalFrame | null {
  if (!text.startsWith(`${SIGNAL_PREFIX}|`)) return null;
  const parts = text.split("|");
  if (parts.length !== 6) throw new Error("无效的反馈连接二维码");
  const [, sessionId, kind, rawIndex, rawCount, payload] = parts;
  const index = Number(rawIndex);
  const count = Number(rawCount);
  if (
    !/^[0-9a-f]{24}$/i.test(sessionId) ||
    (kind !== "offer" && kind !== "answer") ||
    !Number.isInteger(index) ||
    !Number.isInteger(count) ||
    index < 1 ||
    count < 1 ||
    index > count ||
    count > 64 ||
    !/^[A-Za-z0-9_-]+$/.test(payload)
  ) {
    throw new Error("反馈连接二维码格式错误");
  }
  return { sessionId, kind, index, count, payload };
}

export class SignalAssembler {
  private count: number | null = null;
  private readonly parts = new Map<number, string>();

  get receivedCount(): number {
    return this.parts.size;
  }

  get totalCount(): number | null {
    return this.count;
  }

  constructor(
    private readonly sessionId: string,
    private readonly kind: SignalKind
  ) {}

  add(text: string): RTCSessionDescriptionInit | null {
    const frame = parseSignalFrame(text);
    if (!frame || frame.sessionId !== this.sessionId || frame.kind !== this.kind) {
      return null;
    }
    if (this.count !== null && this.count !== frame.count) {
      throw new Error("反馈连接二维码分片数量不一致");
    }
    const previous = this.parts.get(frame.index);
    if (previous !== undefined && previous !== frame.payload) {
      throw new Error("反馈连接二维码分片内容不一致");
    }
    this.count = frame.count;
    this.parts.set(frame.index, frame.payload);
    if (this.parts.size !== frame.count) return null;

    let encoded = "";
    for (let i = 1; i <= frame.count; i++) {
      const part = this.parts.get(i);
      if (part === undefined) return null;
      encoded += part;
    }
    const base64 = encoded.replace(/-/g, "+").replace(/_/g, "/");
    const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
    const json = new TextDecoder().decode(base64ToBytes(padded));
    const description = JSON.parse(json) as RTCSessionDescriptionInit;
    if (
      description.type !== this.kind ||
      typeof description.sdp !== "string" ||
      description.sdp.length === 0
    ) {
      throw new Error("反馈连接描述无效");
    }
    return description;
  }
}
