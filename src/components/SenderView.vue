<script setup lang="ts">
import { ref, computed, onBeforeUnmount } from "vue";
import { api } from "../api";
import { renderQRCode } from "../qr/generator";
import {
  formatBytes,
  estimateSeconds,
  formatDuration,
} from "../store/transfer";

const canvasRef = ref<HTMLCanvasElement | null>(null);

const fileName = ref("");
const fileSize = ref(0);
const compressedSize = ref(0);
const totalChunks = ref(0);
const manifestId = ref("");
const currentIndex = ref(0);
const playing = ref(false);
const fps = ref(10);
const preparing = ref(false);
const errorMsg = ref("");

let timer: number | null = null;
let busy = false;

const progress = computed(() =>
  totalChunks.value ? ((currentIndex.value + 1) / totalChunks.value) * 100 : 0
);
const eta = computed(() => formatDuration(estimateSeconds(totalChunks.value, fps.value)));

async function pickFile() {
  errorMsg.value = "";
  const selected = await api.selectFile();
  if (!selected) return;
  preparing.value = true;
  try {
    const m = await api.prepareSend(selected);
    fileName.value = m.file_name;
    fileSize.value = m.file_size;
    compressedSize.value = m.compressed_size;
    totalChunks.value = m.total_chunks;
    manifestId.value = m.manifest_id;
    currentIndex.value = 0;
    await renderCurrent();
  } catch (e) {
    errorMsg.value = "处理文件失败：" + String(e);
  } finally {
    preparing.value = false;
  }
}

async function renderCurrent() {
  if (!canvasRef.value || !manifestId.value) return;
  try {
    const b64 = await api.getSendChunk(manifestId.value, currentIndex.value);
    await renderQRCode(canvasRef.value, b64, 380);
  } catch (e) {
    console.error(e);
  }
}

async function tick() {
  if (busy || !playing.value || totalChunks.value === 0) return;
  busy = true;
  currentIndex.value = (currentIndex.value + 1) % totalChunks.value;
  await renderCurrent();
  busy = false;
}

function start() {
  if (playing.value || totalChunks.value === 0) return;
  playing.value = true;
  timer = window.setInterval(tick, Math.max(40, Math.round(1000 / fps.value)));
}
function pause() {
  playing.value = false;
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}
function onFpsChange() {
  if (playing.value) {
    pause();
    start();
  }
}

function reset() {
  pause();
  if (manifestId.value) {
    api.releaseSend(manifestId.value);
  }
  fileName.value = "";
  fileSize.value = 0;
  totalChunks.value = 0;
  manifestId.value = "";
  currentIndex.value = 0;
  errorMsg.value = "";
}

onBeforeUnmount(() => {
  pause();
  if (manifestId.value) api.releaseSend(manifestId.value);
});
</script>

<template>
  <div class="sender">
    <div class="layout">
      <div class="left">
        <div class="card file-card">
          <h3>① 选择文件</h3>
          <button class="btn btn-primary" :disabled="preparing" @click="pickFile">
            {{ preparing ? "处理中…" : fileName ? "重新选择" : "选择文件" }}
          </button>
          <div v-if="fileName" class="file-info">
            <div class="file-name">{{ fileName }}</div>
            <div class="file-meta">
              <span>原始大小：{{ formatBytes(fileSize) }}</span>
              <span>压缩后：{{ formatBytes(compressedSize) }}</span>
            </div>
            <div class="file-meta">
              <span>分片总数：{{ totalChunks }}</span>
              <span>预计耗时：{{ eta }}</span>
            </div>
          </div>
          <div v-else class="hint">支持任意类型文件，最大 500MB</div>
        </div>

        <div class="card ctrl-card">
          <h3>② 播放控制</h3>
          <div class="row">
            <button class="btn btn-primary" :disabled="!fileName || playing" @click="start">
              ▶ 开始播放
            </button>
            <button class="btn btn-ghost" :disabled="!playing" @click="pause">⏸ 暂停</button>
            <button class="btn btn-ghost" @click="reset">↻ 重置</button>
          </div>
          <label class="fps-row">
            播放速度：<strong>{{ fps }} fps</strong>
            <input
              type="range"
              min="2"
              max="25"
              step="1"
              v-model.number="fps"
              @change="onFpsChange"
            />
            <span class="fps-tip">越高越快，但接收端需能跟上识别</span>
          </label>
        </div>

        <div v-if="errorMsg" class="error">{{ errorMsg }}</div>
      </div>

      <div class="right">
        <div class="card qr-card">
          <h3>③ 二维码动画</h3>
          <div class="qr-wrap">
            <canvas ref="canvasRef" width="380" height="380"></canvas>
            <div v-if="!fileName" class="qr-placeholder">请先选择文件</div>
          </div>
          <div v-if="fileName" class="qr-status">
            <div class="progress-bar">
              <div class="progress-fill" :style="{ width: progress + '%' }"></div>
            </div>
            <div class="qr-meta">
              <span>当前分片：{{ currentIndex + 1 }} / {{ totalChunks }}</span>
              <span :class="{ blink: playing }">{{ playing ? "● 播放中" : "○ 已暂停" }}</span>
            </div>
            <p class="tip">
              将此二维码动画展示给接收方摄像头。二维码循环播放，接收方可随时开始扫描。
            </p>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.sender {
  max-width: 1000px;
  margin: 0 auto;
}
.layout {
  display: grid;
  grid-template-columns: 1fr 1fr;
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
.file-info {
  margin-top: 16px;
  padding: 14px;
  background: rgba(255, 255, 255, 0.03);
  border-radius: 10px;
}
.file-name {
  font-weight: 600;
  word-break: break-all;
  margin-bottom: 8px;
}
.file-meta {
  display: flex;
  justify-content: space-between;
  font-size: 13px;
  color: #a4abc0;
  margin-top: 4px;
}
.hint {
  margin-top: 14px;
  color: #6b7180;
  font-size: 13px;
}
.row {
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
}
.fps-row {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-top: 18px;
  font-size: 14px;
  color: #a4abc0;
}
.fps-row input {
  flex: 1;
  accent-color: #4f8cff;
}
.fps-tip {
  font-size: 11px;
  color: #6b7180;
}
.qr-card {
  text-align: center;
}
.qr-wrap {
  position: relative;
  display: flex;
  justify-content: center;
  align-items: center;
  min-height: 400px;
}
.qr-wrap canvas {
  border-radius: 12px;
  background: #fff;
  padding: 12px;
  image-rendering: pixelated;
}
.qr-placeholder {
  position: absolute;
  color: #4a4f60;
  font-size: 15px;
}
.qr-status {
  margin-top: 10px;
  text-align: left;
}
.progress-bar {
  height: 8px;
  background: rgba(255, 255, 255, 0.08);
  border-radius: 4px;
  overflow: hidden;
  margin: 12px 0 8px;
}
.progress-fill {
  height: 100%;
  background: linear-gradient(90deg, #4f8cff, #6f5cff);
  transition: width 0.2s;
}
.qr-meta {
  display: flex;
  justify-content: space-between;
  font-size: 13px;
  color: #a4abc0;
}
.blink {
  color: #4ade80;
  animation: blink 1s infinite;
}
@keyframes blink {
  50% { opacity: 0.4; }
}
.tip {
  margin-top: 12px;
  font-size: 12px;
  color: #6b7180;
  line-height: 1.6;
}
.error {
  margin-top: 12px;
  padding: 10px 14px;
  background: rgba(239, 68, 68, 0.12);
  border: 1px solid rgba(239, 68, 68, 0.3);
  border-radius: 8px;
  color: #fca5a5;
  font-size: 13px;
}
</style>
