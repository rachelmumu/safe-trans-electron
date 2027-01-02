// 前端 API 封装：通过 preload 暴露的 window.api 与 Electron 主进程通信
export type TransferMode = "normal" | "fountain" | "feedback";

export interface SendManifest {
  manifest_id: string;
  file_name: string;
  file_size: number;
  compressed_size: number;
  total_chunks: number;
  sha256: string;
  compressed: boolean;
  mode?: TransferMode;
  meta_b64?: string;
}

export interface ReceiveResult {
  total: number;
  count: number;
  done: boolean;
  fileName?: string;
  fileSize?: number;
}

export interface SafeTransAPI {
  selectFile: () => Promise<string | null>;
  prepareSend: (
    path: string,
    payloadSize: number,
    mode?: TransferMode
  ) => Promise<SendManifest>;
  getSendChunk: (id: string, index: number) => Promise<string>;
  releaseSend: (id: string) => Promise<void>;
  initReceive: () => Promise<string>;
  writeReceiveChunk: (id: string, base64: string) => Promise<ReceiveResult>;
  finalizeReceive: (id: string, savePath: string) => Promise<string>;
  saveFile: (defaultName: string) => Promise<string | null>;
  releaseReceive: (id: string) => Promise<void>;
  getVersion: () => Promise<string>;
}

declare global {
  interface Window {
    api: SafeTransAPI;
  }
}

export const api: SafeTransAPI = (window as any).api;
