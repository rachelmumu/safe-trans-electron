<script setup lang="ts">
import { ref, computed, onBeforeUnmount } from "vue";
import { api } from "../api";
import { QRScanner } from "../qr/decoder";
import {
  decodePacket,
  base64ToBytes,
  parseMetaPayload,
} from "../protocol/packet";
import { formatBytes, formatDuration } from "../store/transfer";

const videoRef = ref<HTMLVideoElement | null>(null);

const receiveId = ref("");
const scanning = ref(false);
const totalChunks = ref(0);
const receivedCount = ref(0);
const fileName = ref("");
const fileSize = ref(0);
const done = ref(false);
const saving = ref(false);
const savedPath = ref("");
const errorMsg = ref("");
const lastChunk = ref(0);
const scanCount = ref(0);
const failCount = ref(0);
const lastSeen = ref(-1);
const lastLen = ref(0);
const elapsedSeconds = ref(0);

const scanner = new QRScanner();
const received = new Set<number>();
// 喷泉码：每个 v2 包的 seed 唯一，按文本内容去重（避免同一帧重复处理）
const seenTexts = new Set<string>();
let writing = false;
let transferStartedAt: number | null = null;
let elapsedTimer: number | null = null;

const progress = computed(() =>
  totalChunks.value ? (receivedCount.value / totalChunks.value) * 100 : 0
);
const averageSpeed = computed(() => {
  if (!fileSize.value || elapsedSeconds.value <= 0) return 0;
  return (fileSize.value * Math.min(progress.value / 100, 1)) / elapsedSeconds.value;
});
const remainingTime = computed(() => {
  if (done.value) return "0 秒";
  if (!fileSize.value || averageSpeed.value <= 0) return "计算中…";
  const remainingBytes = fileSize.value * (1 - Math.min(progress.value / 100, 1));
  return formatDuration(Math.ceil(remainingBytes / averageSpeed.value));
});

function updateElapsedTime(): void {
  if (transferStartedAt !== null) {
    elapsedSeconds.value = Math.floor(
      (performance.now() - transferStartedAt) / 1000
    );
  }
}

function startTransferClock(): void {
  if (transferStartedAt !== null) return;
  transferStartedAt = performance.now();
  updateElapsedTime();
  elapsedTimer = window.setInterval(updateElapsedTime, 1000);
}

function stopTransferClock(): void {
  updateElapsedTime();
  if (elapsedTimer !== null) {
    window.clearInterval(elapsedTimer);
    elapsedTimer = null;
  }
}

function resetTransferClock(): void {
  stopTransferClock();
  transferStartedAt = null;
  elapsedSeconds.value = 0;
}

async function startScan() {
  errorMsg.value = "";
  resetTransferClock();
  done.value = false;
  savedPath.value = "";
  received.clear();
  seenTexts.clear();
  receivedCount.value = 0;
  totalChunks.value = 0;
  fileName.value = "";
  fileSize.value = 0;
  scanCount.value = 0;
  failCount.value = 0;
  lastSeen.value = -1;
  lastLen.value = 0;
  if (!receiveId.value) {
    receiveId.value = await api.initReceive();
  }
  if (!videoRef.value) return;
  try {
    await scanner.start(videoRef.value, onResult);
    scanning.value = true;
  } catch (e) {
    errorMsg.value = "无法打开摄像头：" + String(e);
  }
}

function pause() {
  scanner.stop();
  scanning.value = false;
}

async function onResult(text: string) {
  scanCount.value++;
  lastLen.value = text.length;
  let pkt;
  try {
    pkt = decodePacket(base64ToBytes(text));
  } catch {
    failCount.value++;
    return;
  }
  if (!pkt) {
    failCount.value++;
    return;
  }
  lastSeen.value = pkt.chunkIndex;
  if (done.value || writing) return;
  // 去重：喷泉码按文本内容（每个 v2 包 seed 唯一），普通模式按 chunkIndex
  if (pkt.fountain) {
    if (seenTexts.has(text)) return;
  } else if (received.has(pkt.chunkIndex)) {
    return;
  }
  writing = true;
  try {
    const r = await api.writeReceiveChunk(receiveId.value, text);
    const { total, count, done: isDone, fileName: rfn, fileSize: rfs } = r;
    if (pkt.fountain) seenTexts.add(text);
    else received.add(pkt.chunkIndex);
    lastChunk.value = pkt.fountain ? pkt.seed ?? -1 : pkt.chunkIndex;
    totalChunks.value = total;
    receivedCount.value = count;
    if (rfn) fileName.value = rfn;
    if (typeof rfs === "number") fileSize.value = rfs;
    startTransferClock();
    // 普通模式 chunk 0 兜底：主进程未返回文件名时本地解析即时显示
    if (!pkt.fountain && !rfn && pkt.chunkIndex === 0) {
      const meta = parseMetaPayload(pkt.payload);
      if (meta) {
        fileName.value = meta.fileName;
        fileSize.value = meta.fileSize;
      }
    }
    if (isDone) {
      done.value = true;
      stopTransferClock();
      pause();
      await finishSave();
    }
  } catch (e) {
    console.error("write chunk failed", e);
  } finally {
    writing = false;
  }
}

async function finishSave() {
  saving.value = true;
  try {
    const target = await api.saveFile(fileName.value || "received.bin");
    if (!target) {
      errorMsg.value = "已取消保存。可点击「保存文件」重新选择位置。";
      return;
    }
    const saved = await api.finalizeReceive(receiveId.value, target);
    savedPath.value = saved;
  } catch (e) {
    errorMsg.value = "保存失败：" + String(e);
  } finally {
    saving.value = false;
  }
}

function reset() {
  pause();
  resetTransferClock();
  if (receiveId.value) {
    api.releaseReceive(receiveId.value);
  }
  receiveId.value = "";
  done.value = false;
  received.clear();
  seenTexts.clear();
  receivedCount.value = 0;
  totalChunks.value = 0;
  fileName.value = "";
  fileSize.value = 0;
  savedPath.value = "";
  errorMsg.value = "";
  scanCount.value = 0;
  failCount.value = 0;
  lastSeen.value = -1;
  lastLen.value = 0;
}

onBeforeUnmount(() => {
  pause();
  resetTransferClock();
  if (receiveId.value) api.releaseReceive(receiveId.value);
});
</script>

<template>
  <div class="receiver">
    <div class="layout">
      <div class="left">
        <div class="card cam-card">
          <h3>① 摄像头预览</h3>
          <div class="video-wrap">
            <video ref="videoRef" autoplay playsinline muted></video>
            <div v-if="!scanning" class="video-placeholder">
              点击右侧「开始扫描」打开摄像头
            </div>
            <div v-if="scanning" class="scan-frame"></div>
          </div>
        </div>
      </div>

      <div class="right">
        <div class="card ctrl-card">
          <h3>② 接收控制</h3>
          <div class="row">
            <button
              class="btn btn-primary"
              :disabled="scanning"
              @click="startScan"
            >
              {{ done ? "重新扫描" : "▶ 开始扫描" }}
            </button>
            <button class="btn btn-ghost" :disabled="!scanning" @click="pause">
              ⏹ 停止
            </button>
            <button class="btn btn-ghost" @click="reset">↻ 重置</button>
          </div>
          <p class="desc">
            将摄像头对准发送方屏幕上的二维码动画，保持稳定对焦即可自动接收。
          </p>
        </div>

        <div class="card status-card">
          <h3>③ 接收进度</h3>
          <div v-if="totalChunks === 0" class="empty">等待接收第一个二维码…</div>
          <template v-else>
            <div v-if="fileName" class="file-line">
              <span class="lbl">文件名</span>
              <span class="val">{{ fileName }}（{{ formatBytes(fileSize) }}）</span>
            </div>
            <div class="file-line">
              <span class="lbl">进度</span>
              <span class="val">{{ receivedCount }} / {{ totalChunks }} 分片</span>
            </div>
            <div class="progress-bar">
              <div class="progress-fill" :style="{ width: progress + '%' }"></div>
            </div>
            <div class="transfer-metrics">
              <div><span>总大小</span><strong>{{ fileSize ? formatBytes(fileSize) : "等待元数据" }}</strong></div>
              <div><span>平均速度</span><strong>{{ averageSpeed > 0 ? `${formatBytes(averageSpeed)}/秒` : "计算中…" }}</strong></div>
              <div><span>已执行</span><strong>{{ formatDuration(elapsedSeconds) }}</strong></div>
              <div><span>预计剩余</span><strong>{{ remainingTime }}</strong></div>
            </div>
            <div class="file-line">
              <span class="lbl">百分比</span>
              <span class="val">{{ progress.toFixed(1) }}%</span>
            </div>
            <div class="file-line">
              <span class="lbl">最近</span>
              <span class="val">#{{ lastChunk }}</span>
            </div>
            <div class="file-line">
              <span class="lbl">扫描诊断</span>
              <span class="val" :class="{ fail: failCount > 0 }">扫描{{ scanCount }} · 解析失败{{ failCount }} · 最近#{{ lastSeen }}({{ lastLen }}字)</span>
            </div>
          </template>

          <div v-if="done && !savedPath" class="done-box">
            ✅ 所有分片已接收！
            <button
              class="btn btn-primary save-btn"
              :disabled="saving"
              @click="finishSave"
            >
              {{ saving ? "保存中…" : "💾 保存文件" }}
            </button>
          </div>
          <div v-if="savedPath" class="success">
            🎉 文件已保存到：<br />
            <code>{{ savedPath }}</code>
          </div>
        </div>

        <div v-if="errorMsg" class="error">{{ errorMsg }}</div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.receiver {
  max-width: 1000px;
  margin: 0 auto;
}
.layout {
  display: grid;
  grid-template-columns: 1.2fr 1fr;
  gap: 24px;
}
.card {
  padding: 22px;
}
.card h3 {
  margin: 0 0 16px;
  font-size: 16px;
  color: #cfd4e6;
}
.video-wrap {
  position: relative;
  width: 100%;
  aspect-ratio: 4 / 3;
  background: #000;
  border-radius: 12px;
  overflow: hidden;
}
.video-wrap video {
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.video-placeholder {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  color: #4a4f60;
  font-size: 14px;
}
.scan-frame {
  position: absolute;
  inset: 12%;
  border: 2px solid rgba(79, 140, 255, 0.8);
  border-radius: 12px;
  box-shadow: 0 0 0 9999px rgba(0, 0, 0, 0.35);
  animation: pulse 1.6s ease-in-out infinite;
}
@keyframes pulse {
  0%, 100% { opacity: 0.5; }
  50% { opacity: 1; }
}
.row {
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
}
.desc {
  margin-top: 14px;
  font-size: 13px;
  color: #8a90a3;
  line-height: 1.6;
}
.empty {
  color: #6b7180;
  font-size: 13px;
  padding: 20px 0;
  text-align: center;
}
.file-line {
  display: flex;
  justify-content: space-between;
  font-size: 13px;
  padding: 6px 0;
  border-bottom: 1px solid rgba(255, 255, 255, 0.04);
}
.file-line .lbl {
  color: #8a90a3;
}
.file-line .val {
  color: #e6e8ec;
  word-break: break-all;
  text-align: right;
}
.file-line .val.fail {
  color: #fca5a5;
}
.progress-bar {
  height: 10px;
  background: rgba(255, 255, 255, 0.08);
  border-radius: 5px;
  overflow: hidden;
  margin: 12px 0;
}
.progress-fill {
  height: 100%;
  background: linear-gradient(90deg, #4ade80, #4f8cff);
  transition: width 0.3s;
}
.transfer-metrics {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px 16px;
  margin: 8px 0;
  font-size: 12px;
}
.transfer-metrics div {
  display: flex;
  justify-content: space-between;
  gap: 8px;
}
.transfer-metrics span {
  color: #8a90a3;
}
.transfer-metrics strong {
  color: #e6e8ec;
  font-weight: 500;
  text-align: right;
}
.done-box {
  margin-top: 16px;
  padding: 14px;
  background: rgba(74, 222, 128, 0.1);
  border: 1px solid rgba(74, 222, 128, 0.3);
  border-radius: 10px;
  text-align: center;
  color: #86efac;
  font-weight: 600;
}
.save-btn {
  display: block;
  margin: 12px auto 0;
}
.success {
  margin-top: 16px;
  padding: 14px;
  background: rgba(74, 222, 128, 0.1);
  border: 1px solid rgba(74, 222, 128, 0.3);
  border-radius: 10px;
  color: #bbf7d0;
  font-size: 13px;
  line-height: 1.7;
  word-break: break-all;
}
.success code {
  background: rgba(0, 0, 0, 0.3);
  padding: 2px 6px;
  border-radius: 4px;
  font-size: 12px;
}
.error {
  margin-top: 12px;
  padding: 10px 14px;
  background: rgba(239, 68, 68, 0.12);
  border: 1px solid rgba(239, 68, 68, 0.3);
  border-radius: 8px;
  color: #fca5a5;
  font-size: 13px;
  word-break: break-all;
}
</style>
