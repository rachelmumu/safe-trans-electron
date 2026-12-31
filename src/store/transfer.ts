import { reactive } from "vue";

export type Mode = "select" | "send" | "receive";

interface TransferState {
  mode: Mode;
}

export const state = reactive<TransferState>({
  mode: "select",
});

export function setMode(mode: Mode) {
  state.mode = mode;
}

export function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return "0 B";
  const k = 1024;
  const sizes = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(k)), sizes.length - 1);
  return (bytes / Math.pow(k, i)).toFixed(2) + " " + sizes[i];
}

/** 根据总分片数和帧率估算传输时间（秒） */
export function estimateSeconds(totalChunks: number, fps: number): number {
  if (fps <= 0) return 0;
  return Math.ceil(totalChunks / fps);
}

export function formatDuration(seconds: number): string {
  if (seconds < 60) return `${seconds} 秒`;
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  if (m < 60) return `${m} 分 ${s} 秒`;
  const h = Math.floor(m / 60);
  return `${h} 小时 ${m % 60} 分`;
}
