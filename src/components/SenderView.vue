<script setup lang="ts">
import { ref, computed, onMounted, onBeforeUnmount, nextTick } from "vue";
import { api } from "../api";
import { renderQRCode } from "../qr/generator";
import { QRScanner } from "../qr/decoder";
import { base64ToBytes, decodePacket } from "../protocol/packet";
import {
  SignalAssembler,
  createSignalFrames,
  createSignalSessionId,
} from "../feedback/signaling";
import {
  state,
  formatBytes,
  estimateSeconds,
  formatDuration,
} from "../store/transfer";

const MAX_FEEDBACK_CHUNKS = 100000;

const canvasRef = ref<HTMLCanvasElement | null>(null);
const fsCanvasRef = ref<HTMLCanvasElement | null>(null);
const pairingCanvasRef = ref<HTMLCanvasElement | null>(null);
const pairingVideoRef = ref<HTMLVideoElement | null>(null);

const filePath = ref("");
const fileName = ref("");
const fileSize = ref(0);
const compressedSize = ref(0);
const totalChunks = ref(0);
const manifestId = ref("");
const currentIndex = ref(0);
const playing = ref(false);
const fps = ref(10);
const payloadSize = ref(1500);
const preparing = ref(false);
const fullscreen = ref(false);
const errorMsg = ref("");
const sendMode = ref<"normal" | "fountain" | "feedback">("normal");
const pairingVisible = ref(false);
const feedbackConnecting = ref(false);
const feedbackConnected = ref(false);
const feedbackAcked = ref(0);
const feedbackStatus = ref("");
const feedbackOfferFrameIndex = ref(0);
const feedbackOfferFrameCount = ref(0);
const elapsedSeconds = ref(0);
const emittedPayloadBytes = ref(0);

// 手机接收器地址（二维码扫码打开，需 HTTPS；可编辑并存 localStorage）
const receiverCanvasRef = ref<HTMLCanvasElement | null>(null);
const RECEIVER_URL_KEY = "safe-trans-receiver-url";
const DEFAULT_RECEIVER_URL = "https://rachelmumu.github.io/safe-trans-electron/";
const receiverUrl = ref(
  localStorage.getItem(RECEIVER_URL_KEY) || DEFAULT_RECEIVER_URL
);

let timer: number | null = null;
let elapsedTimer: number | null = null;
let elapsedBeforeStartMs = 0;
let activeStartedAt: number | null = null;
let busy = false;
let feedbackOfferTimer: number | null = null;
let feedbackPeer: RTCPeerConnection | null = null;
let feedbackChannel: RTCDataChannel | null = null;
let feedbackSessionId = "";
let feedbackOfferFrames: string[] = [];
let feedbackAnswerAssembler: SignalAssembler | null = null;
let feedbackAnswerAccepted = false;
const feedbackScanner = new QRScanner();
const acknowledgedChunks = new Set<number>();

const isFountain = computed(() => sendMode.value === "fountain");
const isFeedback = computed(() => sendMode.value === "feedback");
const progress = computed(() => {
  if (!totalChunks.value) return 0;
  if (isFountain.value) {
    // 喷泉码发送方无法确知接收进度；以发送量相对 k 的软上限展示，纯装饰
    const soft = totalChunks.value * 1.5;
    return Math.min(100, ((currentIndex.value + 1) / soft) * 100);
  }
  if (isFeedback.value) {
    return (feedbackAcked.value / totalChunks.value) * 100;
  }
  return ((currentIndex.value + 1) / totalChunks.value) * 100;
});
const eta = computed(() => {
  if (isFountain.value) return "无限循环，接收集齐即停";
  if (isFeedback.value) {
    return feedbackConnected.value
      ? `接收端已确认 ${feedbackAcked.value} / ${totalChunks.value}`
      : "连接接收端后显示确认进度";
  }
  return formatDuration(estimateSeconds(totalChunks.value, fps.value));
});
const averageSpeed = computed(() => {
  if (elapsedSeconds.value <= 0) return 0;
  const measuredBytes = isFeedback.value
    ? (fileSize.value * feedbackAcked.value) / Math.max(totalChunks.value, 1)
    : emittedPayloadBytes.value;
  return measuredBytes / elapsedSeconds.value;
});
const remainingTime = computed(() => {
  if (isFountain.value) return "无法预估（喷泉码）";
  if (!isFeedback.value) {
    const remainingChunks = Math.max(
      0,
      totalChunks.value - currentIndex.value - 1
    );
    return formatDuration(Math.ceil(remainingChunks / Math.max(fps.value, 1)));
  }
  if (!feedbackConnected.value) return "等待连接";
  if (feedbackAcked.value >= totalChunks.value) return "0 秒";
  if (averageSpeed.value <= 0) return "计算中…";
  const remainingBytes =
    fileSize.value * (1 - feedbackAcked.value / Math.max(totalChunks.value, 1));
  return formatDuration(Math.ceil(remainingBytes / averageSpeed.value));
});

function updateElapsedTime(): void {
  const activeMs =
    elapsedBeforeStartMs +
    (activeStartedAt === null ? 0 : performance.now() - activeStartedAt);
  elapsedSeconds.value = Math.floor(activeMs / 1000);
}

function startElapsedTimer(): void {
  if (activeStartedAt !== null) return;
  activeStartedAt = performance.now();
  updateElapsedTime();
  elapsedTimer = window.setInterval(updateElapsedTime, 1000);
}

function stopElapsedTimer(): void {
  if (activeStartedAt !== null) {
    elapsedBeforeStartMs += performance.now() - activeStartedAt;
    activeStartedAt = null;
  }
  if (elapsedTimer !== null) {
    window.clearInterval(elapsedTimer);
    elapsedTimer = null;
  }
  updateElapsedTime();
}

function resetTransferMetrics(): void {
  stopElapsedTimer();
  elapsedBeforeStartMs = 0;
  elapsedSeconds.value = 0;
  emittedPayloadBytes.value = 0;
}

async function renderCurrent(): Promise<number | null> {
  if (!manifestId.value) return null;
  try {
    const b64 = await api.getSendChunk(manifestId.value, currentIndex.value);
    const packet = decodePacket(base64ToBytes(b64));
    if (fullscreen.value && fsCanvasRef.value) {
      const px = Math.min(window.innerWidth, window.innerHeight) - 80;
      await renderQRCode(fsCanvasRef.value, b64, Math.max(420, px));
    } else if (canvasRef.value) {
      await renderQRCode(canvasRef.value, b64, 380);
    }
    return packet?.payload.length ?? null;
  } catch (e) {
    console.error(e);
    errorMsg.value = "渲染分片 #" + currentIndex.value + " 失败：" + String(e);
    return null;
  }
}

async function doPrepare(path: string) {
  cancelFeedback();
  resetTransferMetrics();
  if (manifestId.value) {
    api.releaseSend(manifestId.value);
    manifestId.value = "";
  }
  pause();
  preparing.value = true;
  try {
    const m = await api.prepareSend(path, payloadSize.value, state.transferMode);
    filePath.value = path;
    fileName.value = m.file_name;
    fileSize.value = m.file_size;
    compressedSize.value = m.compressed_size;
    totalChunks.value = m.total_chunks;
    manifestId.value = m.manifest_id;
    sendMode.value = m.mode || state.transferMode;
    currentIndex.value = 0;
    await renderCurrent();
  } catch (e) {
    errorMsg.value = "处理文件失败：" + String(e);
  } finally {
    preparing.value = false;
  }
}

async function pickFile() {
  errorMsg.value = "";
  const selected = await api.selectFile();
  if (!selected) return;
  await doPrepare(selected);
}

async function onPayloadSizeChange() {
  if (!filePath.value) return;
  errorMsg.value = "";
  await doPrepare(filePath.value);
}

async function tick() {
  if (busy || !playing.value || totalChunks.value === 0) return;
  busy = true;
  if (isFountain.value) {
    // 喷泉码：播放序号单调递增、不循环（每个 seed 生成唯一编码包）
    currentIndex.value = currentIndex.value + 1;
  } else if (isFeedback.value) {
    let found = false;
    for (let i = 0; i < totalChunks.value; i++) {
      currentIndex.value = (currentIndex.value + 1) % totalChunks.value;
      if (!acknowledgedChunks.has(currentIndex.value)) {
        found = true;
        break;
      }
    }
    if (!found) {
      pause();
      busy = false;
      return;
    }
  } else {
    currentIndex.value = (currentIndex.value + 1) % totalChunks.value;
  }
  const payloadBytes = await renderCurrent();
  if (payloadBytes !== null) emittedPayloadBytes.value += payloadBytes;
  busy = false;
}

function start() {
  if (playing.value || totalChunks.value === 0) return;
  if (isFeedback.value && !feedbackConnected.value) {
    void connectFeedback();
    return;
  }
  startPlayback();
}

function startPlayback() {
  if (playing.value || totalChunks.value === 0) return;
  if (isFeedback.value && feedbackAcked.value >= totalChunks.value) return;
  playing.value = true;
  startElapsedTimer();
  timer = window.setInterval(tick, Math.max(40, Math.round(1000 / fps.value)));
}

function waitForIceGathering(peer: RTCPeerConnection): Promise<void> {
  if (peer.iceGatheringState === "complete") return Promise.resolve();
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      peer.removeEventListener("icegatheringstatechange", onStateChange);
      window.clearTimeout(timeout);
    };
    const onStateChange = () => {
      if (peer.signalingState === "closed") {
        cleanup();
        reject(new Error("反馈连接已取消"));
        return;
      }
      if (peer.iceGatheringState !== "complete") return;
      cleanup();
      resolve();
    };
    const timeout = window.setTimeout(() => {
      cleanup();
      reject(new Error("等待局域网直连信息超时"));
    }, 15000);
    peer.addEventListener("icegatheringstatechange", onStateChange);
  });
}

async function renderFeedbackOffer(): Promise<void> {
  if (!pairingCanvasRef.value || feedbackOfferFrames.length === 0) return;
  await renderQRCode(
    pairingCanvasRef.value,
    feedbackOfferFrames[feedbackOfferFrameIndex.value],
    440
  );
}

async function handleFeedbackAnswer(text: string): Promise<void> {
  if (!feedbackConnecting.value || feedbackAnswerAccepted || !feedbackAnswerAssembler) {
    return;
  }
  try {
    const answer = feedbackAnswerAssembler.add(text);
    if (!answer) {
      const total = feedbackAnswerAssembler.totalCount;
      if (total !== null) {
        feedbackStatus.value =
          `已识别手机应答二维码 ${feedbackAnswerAssembler.receivedCount} / ${total}，请保持对准`;
      }
      return;
    }
    const peer = feedbackPeer;
    if (!peer) throw new Error("反馈连接已关闭");
    feedbackAnswerAccepted = true;
    feedbackStatus.value = "已收到手机应答，正在建立局域网直连…";
    await peer.setRemoteDescription(answer);
  } catch (e) {
    feedbackStatus.value = "连接二维码无效：" + String(e);
  }
}

function handleFeedbackMessage(event: MessageEvent): void {
  if (typeof event.data !== "string") {
    feedbackStatus.value = "反馈消息格式错误";
    return;
  }
  try {
    const message = JSON.parse(event.data);
    if (message.sessionId !== feedbackSessionId) {
      throw new Error("反馈消息与当前会话不匹配");
    }
    let updated = false;
    if (message.type === "ack") {
      if (!Array.isArray(message.indices) || message.indices.length > 128) {
        throw new Error("反馈分片列表格式错误");
      }
      for (const index of message.indices) {
        if (!Number.isSafeInteger(index) || index < 0 || index >= totalChunks.value) {
          throw new Error("反馈分片编号超出范围");
        }
        if (!acknowledgedChunks.has(index)) {
          acknowledgedChunks.add(index);
          updated = true;
        }
      }
    } else if (message.type === "snapshot") {
      const totalBytes = Math.ceil(totalChunks.value / 8);
      if (
        message.total !== totalChunks.value ||
        !Number.isSafeInteger(message.offset) ||
        message.offset < 0 ||
        message.offset % 4096 !== 0 ||
        typeof message.bitmap !== "string" ||
        message.bitmap.length > 5500
      ) {
        throw new Error("接收状态位图格式错误");
      }
      const base64 = message.bitmap.replace(/-/g, "+").replace(/_/g, "/");
      const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
      const binary = atob(padded);
      if (
        binary.length === 0 ||
        binary.length > 4096 ||
        message.offset + binary.length > totalBytes
      ) {
        throw new Error("接收状态位图超出范围");
      }
      for (let byteIndex = 0; byteIndex < binary.length; byteIndex++) {
        const bits = binary.charCodeAt(byteIndex);
        for (let bit = 0; bit < 8; bit++) {
          const index = (message.offset + byteIndex) * 8 + bit;
          if (index >= totalChunks.value || (bits & (1 << bit)) === 0) continue;
          if (!acknowledgedChunks.has(index)) {
            acknowledgedChunks.add(index);
            updated = true;
          }
        }
      }
    } else {
      throw new Error("未知反馈消息类型");
    }
    if (updated) feedbackAcked.value = acknowledgedChunks.size;
    if (feedbackAcked.value >= totalChunks.value) {
      pause();
      feedbackStatus.value = "接收端已确认全部分片";
    }
  } catch (e) {
    feedbackStatus.value = "反馈数据无效：" + String(e);
  }
}

function stopFeedbackPairing(): void {
  if (feedbackOfferTimer !== null) {
    clearInterval(feedbackOfferTimer);
    feedbackOfferTimer = null;
  }
  feedbackScanner.stop();
}

function cancelFeedback(): void {
  stopFeedbackPairing();
  feedbackChannel?.close();
  feedbackPeer?.close();
  feedbackChannel = null;
  feedbackPeer = null;
  feedbackSessionId = "";
  feedbackOfferFrames = [];
  feedbackOfferFrameIndex.value = 0;
  feedbackOfferFrameCount.value = 0;
  feedbackAnswerAssembler = null;
  feedbackAnswerAccepted = false;
  feedbackConnecting.value = false;
  feedbackConnected.value = false;
  feedbackAcked.value = 0;
  feedbackStatus.value = "";
  pairingVisible.value = false;
  acknowledgedChunks.clear();
}

async function connectFeedback(): Promise<void> {
  if (feedbackConnecting.value || feedbackConnected.value || !fileName.value) return;
  if (totalChunks.value > MAX_FEEDBACK_CHUNKS) {
    feedbackStatus.value = "反馈模式最多支持 100,000 个分片，请增大每片数据量";
    pairingVisible.value = true;
    return;
  }
  if (typeof RTCPeerConnection === "undefined") {
    feedbackStatus.value = "当前 Electron 运行环境不支持 WebRTC";
    pairingVisible.value = true;
    return;
  }
  cancelFeedback();
  errorMsg.value = "";
  feedbackConnecting.value = true;
  pairingVisible.value = true;
  feedbackStatus.value = "正在准备局域网直连二维码…";
  feedbackSessionId = createSignalSessionId();
  feedbackAnswerAssembler = new SignalAssembler(feedbackSessionId, "answer");

  let peer: RTCPeerConnection;
  try {
    peer = new RTCPeerConnection({ iceServers: [] });
  } catch (e) {
    feedbackConnecting.value = false;
    feedbackStatus.value = "无法创建 WebRTC 连接：" + String(e);
    return;
  }
  feedbackPeer = peer;
  const channel = peer.createDataChannel("safe-trans-feedback", { ordered: true });
  feedbackChannel = channel;
  channel.onopen = () => {
    if (feedbackChannel !== channel) return;
    feedbackConnecting.value = false;
    feedbackConnected.value = true;
    feedbackStatus.value = "已建立直连；二维码仍承载文件内容";
    try {
      channel.send(JSON.stringify({
        type: "begin",
        sessionId: feedbackSessionId,
        transferId: manifestId.value,
        total: totalChunks.value,
      }));
    } catch (e) {
      feedbackStatus.value = "发送传输初始化信息失败：" + String(e);
      return;
    }
    stopFeedbackPairing();
    pairingVisible.value = false;
    currentIndex.value = 0;
    void renderCurrent().then(() => {
      if (!errorMsg.value) startPlayback();
    });
  };
  channel.onmessage = handleFeedbackMessage;
  channel.onclose = () => {
    if (feedbackChannel !== channel) return;
    feedbackConnected.value = false;
    if (playing.value) pause();
    feedbackStatus.value = "反馈连接已断开，已暂停发送";
  };
  peer.onconnectionstatechange = () => {
    if (feedbackPeer === peer && peer.connectionState === "failed") {
      stopFeedbackPairing();
      feedbackConnecting.value = false;
      feedbackStatus.value = "局域网直连中断，请重新建立反馈连接";
      if (playing.value) pause();
    }
  };

  try {
    const offer = await peer.createOffer();
    await peer.setLocalDescription(offer);
    await waitForIceGathering(peer);
    if (feedbackPeer !== peer || !peer.localDescription) return;
    feedbackOfferFrames = createSignalFrames(
      feedbackSessionId,
      "offer",
      peer.localDescription
    );
    feedbackOfferFrameIndex.value = 0;
    feedbackOfferFrameCount.value = feedbackOfferFrames.length;
    await nextTick();
    await renderFeedbackOffer();
    feedbackOfferTimer = window.setInterval(() => {
      feedbackOfferFrameIndex.value =
        (feedbackOfferFrameIndex.value + 1) % feedbackOfferFrames.length;
      void renderFeedbackOffer();
    }, 1200);
    feedbackStatus.value =
      "请先在手机接收器开启摄像头，再扫描此连接二维码；连接后会自动开始传文件";
    if (!pairingVideoRef.value) throw new Error("反馈连接摄像头尚未就绪");
    feedbackStatus.value = "正在请求电脑摄像头权限…";
    await feedbackScanner.start(pairingVideoRef.value, (text) => {
      void handleFeedbackAnswer(text);
    });
    if (feedbackConnecting.value) {
      feedbackStatus.value =
        "电脑摄像头已启动，请对准手机应答二维码，并保持画面稳定";
    }
  } catch (e) {
    if (feedbackPeer === peer) {
      stopFeedbackPairing();
      peer.close();
      feedbackPeer = null;
      feedbackChannel = null;
      feedbackConnecting.value = false;
      feedbackStatus.value = "建立反馈连接失败：" + String(e);
    }
  }
}
function pause() {
  playing.value = false;
  stopElapsedTimer();
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}
function togglePlay() {
  playing.value ? pause() : start();
}
function onFpsChange() {
  if (playing.value) {
    pause();
    start();
  }
}

function enterFullscreen() {
  if (!fileName.value) return;
  fullscreen.value = true;
  nextTick(() => renderCurrent());
}
function exitFullscreen() {
  fullscreen.value = false;
  nextTick(() => renderCurrent());
}
function toggleFullscreen() {
  fullscreen.value ? exitFullscreen() : enterFullscreen();
}

function onKeydown(e: KeyboardEvent) {
  if (!fullscreen.value) return;
  if (e.key === "Escape") {
    e.preventDefault();
    exitFullscreen();
  } else if (e.code === "Space") {
    e.preventDefault();
    togglePlay();
  }
}

function reset() {
  pause();
  resetTransferMetrics();
  cancelFeedback();
  if (manifestId.value) {
    api.releaseSend(manifestId.value);
  }
  filePath.value = "";
  fileName.value = "";
  fileSize.value = 0;
  totalChunks.value = 0;
  manifestId.value = "";
  currentIndex.value = 0;
  errorMsg.value = "";
}

function renderReceiverQR() {
  if (!receiverCanvasRef.value || !receiverUrl.value) return;
  renderQRCode(receiverCanvasRef.value, receiverUrl.value, 220);
}
function onReceiverUrlChange() {
  try {
    localStorage.setItem(RECEIVER_URL_KEY, receiverUrl.value);
  } catch {
    /* localStorage 不可用时静默 */
  }
  nextTick(() => renderReceiverQR());
}

onMounted(() => {
  window.addEventListener("keydown", onKeydown);
  nextTick(() => renderReceiverQR());
});

onBeforeUnmount(() => {
  window.removeEventListener("keydown", onKeydown);
  pause();
  cancelFeedback();
  if (manifestId.value) api.releaseSend(manifestId.value);
});
</script>

<template>
  <div class="sender">
    <div class="layout">
      <div class="left">
        <div class="card receiver-card">
          <h3>📱 手机接收</h3>
          <div class="receiver-body">
            <canvas
              ref="receiverCanvasRef"
              width="220"
              height="220"
              class="receiver-qr"
            ></canvas>
            <div class="receiver-info">
              <p class="receiver-tip">
                手机扫码直接打开接收页面，再对准上方文件二维码即可接收文件。
                <template v-if="isFeedback">
                  反馈模式需要先配对，双方必须连接同一局域网。
                </template>
              </p>
              <input
                class="receiver-input"
                type="text"
                v-model="receiverUrl"
                @change="onReceiverUrlChange"
                @blur="onReceiverUrlChange"
                placeholder="接收器 HTTPS 地址"
              />
              <p class="receiver-note">
                需先在 GitHub 开启 Pages（Settings → Pages → 分支 /docs）。地址可在此修改并自动保存。
              </p>
            </div>
          </div>
        </div>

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

          <label class="fps-row">
            每片数据量：<strong>{{ payloadSize }} 字节</strong>
            <input
              type="range"
              min="300"
              max="1700"
              step="100"
              v-model.number="payloadSize"
              @change="onPayloadSizeChange"
            />
            <span class="fps-tip">越小越好扫，但分片越多；改变后自动重新生成分片</span>
          </label>
        </div>

        <div class="card ctrl-card">
          <h3>② 播放控制</h3>
          <div class="row">
            <button
              class="btn btn-primary"
              :disabled="!fileName || playing || feedbackConnecting || feedbackAcked >= totalChunks && isFeedback"
              @click="start"
            >
              {{
                isFeedback
                  ? feedbackConnected ? "▶ 继续发送" : feedbackConnecting ? "正在配对…" : "🔗 配对并发送"
                  : "▶ 开始播放"
              }}
            </button>
            <button class="btn btn-ghost" :disabled="!playing" @click="pause">⏸ 暂停</button>
            <button class="btn btn-ghost" :disabled="!fileName" @click="toggleFullscreen">
              ⛶ 全屏
            </button>
            <button class="btn btn-ghost" @click="reset">↻ 重置</button>
          </div>
          <p v-if="isFeedback && feedbackStatus" class="feedback-status">
            {{ feedbackStatus }}
          </p>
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
            <div class="transfer-metrics">
              <span><strong>总大小</strong>{{ formatBytes(fileSize) }}</span>
              <span>
                <strong>{{ isFeedback ? "接收均速" : "二维码输出均速" }}</strong>
                {{ formatBytes(averageSpeed) }}/秒
              </span>
              <span><strong>已执行</strong>{{ formatDuration(elapsedSeconds) }}</span>
              <span>
                <strong>{{ !isFeedback && !isFountain ? "本轮剩余" : "预计剩余" }}</strong>
                {{ remainingTime }}
              </span>
            </div>
            <div class="qr-meta">
              <span v-if="isFountain">
                编码包 #{{ currentIndex + 1 }}（已发 {{ currentIndex + 1 }} 个，接收集齐 {{ totalChunks }} 符号即完成）
              </span>
              <span v-else-if="isFeedback">
                已确认 {{ feedbackAcked }} / {{ totalChunks }}；当前二维码 #{{ currentIndex + 1 }}
              </span>
              <span v-else>当前分片：{{ currentIndex + 1 }} / {{ totalChunks }}</span>
              <span :class="{ blink: playing }">{{ playing ? "● 播放中" : "○ 已暂停" }}</span>
            </div>
            <p class="tip">
              将此二维码动画展示给接收方摄像头。
              <template v-if="isFountain">喷泉码模式下编码包无限循环且自带冗余，丢几帧也能还原，接收方集齐即自动完成。</template>
              <template v-else-if="isFeedback">文件内容仍通过二维码传输；直连通道只回传已收分片编号，发送方会跳过已确认分片。</template>
              <template v-else>二维码循环播放，接收方可随时开始扫描。</template>
              点太细扫不到时可调小「每片数据量」或点「全屏」放大。
            </p>
          </div>
        </div>
      </div>
    </div>

    <div v-if="pairingVisible" class="feedback-overlay">
      <div class="feedback-dialog">
        <h2>建立局域网反馈连接</h2>
        <p>请在手机接收器开启摄像头并扫描连接二维码。手机显示应答二维码后，让电脑摄像头对准它。</p>
        <div class="feedback-pairing-content">
          <div class="feedback-offer">
            <canvas ref="pairingCanvasRef" width="440" height="440"></canvas>
            <span>连接二维码 {{ feedbackOfferFrameCount > 1 ? `${feedbackOfferFrameIndex + 1} / ${feedbackOfferFrameCount}` : "" }}</span>
          </div>
          <div class="feedback-answer">
            <video ref="pairingVideoRef" autoplay playsinline muted></video>
            <span>电脑摄像头正在等待手机应答二维码</span>
          </div>
        </div>
        <p class="feedback-status">{{ feedbackStatus }}</p>
        <div class="row">
          <button
            v-if="!feedbackConnecting"
            class="btn btn-primary"
            @click="connectFeedback"
          >
            重试配对
          </button>
          <button class="btn btn-ghost" @click="cancelFeedback">取消</button>
        </div>
      </div>
    </div>

    <!-- 全屏播放遮罩 -->
    <div v-if="fullscreen" class="fs-overlay" @click.self="exitFullscreen">
      <div class="fs-stage">
        <canvas ref="fsCanvasRef"></canvas>
        <div class="fs-info">
          <span v-if="isFountain">编码包 #{{ currentIndex + 1 }}</span>
          <span v-else>分片 {{ currentIndex + 1 }} / {{ totalChunks }}</span>
          <span :class="{ blink: playing }">{{ playing ? "● 播放中" : "○ 已暂停" }}</span>
        </div>
      </div>
      <div class="fs-controls">
        <button class="btn btn-ghost" @click="togglePlay">
          {{ playing ? "⏸ 暂停 (空格)" : "▶ 播放 (空格)" }}
        </button>
        <label class="fs-fps">
          {{ fps }} fps
          <input
            type="range"
            min="2"
            max="25"
            step="1"
            v-model.number="fps"
            @change="onFpsChange"
          />
        </label>
        <button class="btn btn-ghost" @click="exitFullscreen">✕ 退出全屏 (ESC)</button>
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
.receiver-card .receiver-body {
  display: flex;
  gap: 16px;
  align-items: flex-start;
}
.receiver-qr {
  border-radius: 10px;
  background: #fff;
  padding: 10px;
  image-rendering: pixelated;
  flex-shrink: 0;
}
.receiver-info {
  flex: 1;
  min-width: 0;
}
.receiver-tip {
  margin: 0 0 10px;
  font-size: 13px;
  color: #cfd4e6;
  line-height: 1.5;
}
.receiver-input {
  width: 100%;
  padding: 8px 10px;
  background: rgba(0, 0, 0, 0.25);
  border: 1px solid rgba(255, 255, 255, 0.12);
  border-radius: 8px;
  color: #e6e8f0;
  font-size: 12px;
  font-family: inherit;
  box-sizing: border-box;
}
.receiver-input:focus {
  outline: none;
  border-color: #4f8cff;
}
.receiver-note {
  margin: 8px 0 0;
  font-size: 11px;
  color: #6b7180;
  line-height: 1.5;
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
.transfer-metrics {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px 16px;
  margin: 10px 0;
  color: #a4abc0;
  font-size: 12px;
}
.transfer-metrics span {
  display: flex;
  justify-content: space-between;
  gap: 8px;
}
.transfer-metrics strong {
  color: #6b7180;
  font-weight: 400;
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
.feedback-status {
  margin: 10px 0 0;
  color: #a4abc0;
  font-size: 12px;
  line-height: 1.5;
}
.feedback-overlay {
  position: fixed;
  inset: 0;
  z-index: 9998;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background: rgba(0, 0, 0, 0.94);
}
.feedback-dialog {
  width: min(900px, 100%);
  text-align: center;
  color: #e6e8f0;
}
.feedback-dialog h2 {
  margin: 0 0 10px;
}
.feedback-dialog p {
  color: #a4abc0;
  line-height: 1.6;
}
.feedback-pairing-content {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 28px;
  margin: 18px 0;
}
.feedback-offer,
.feedback-answer {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  color: #a4abc0;
  font-size: 13px;
}
.feedback-offer canvas {
  width: min(42vw, 440px);
  height: min(42vw, 440px);
  padding: 10px;
  border-radius: 10px;
  background: #fff;
  image-rendering: pixelated;
}
.feedback-answer video {
  width: min(42vw, 440px);
  aspect-ratio: 4 / 3;
  border-radius: 10px;
  background: #000;
  object-fit: cover;
}
.feedback-dialog .row {
  justify-content: center;
}
@media (max-width: 700px) {
  .feedback-pairing-content {
    flex-direction: column;
    gap: 16px;
  }
  .feedback-offer canvas,
  .feedback-answer video {
    width: min(70vw, 300px);
    height: auto;
  }
}

/* 全屏播放 */
.fs-overlay {
  position: fixed;
  inset: 0;
  z-index: 9999;
  background: rgba(0, 0, 0, 0.97);
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
}
.fs-stage {
  position: relative;
}
.fs-stage canvas {
  display: block;
  border-radius: 14px;
  background: #fff;
  padding: 14px;
  image-rendering: pixelated;
}
.fs-info {
  display: flex;
  justify-content: space-between;
  margin-top: 14px;
  color: #a4abc0;
  font-size: 15px;
}
.fs-controls {
  position: fixed;
  bottom: 24px;
  left: 50%;
  transform: translateX(-50%);
  display: flex;
  gap: 14px;
  align-items: center;
  background: rgba(255, 255, 255, 0.06);
  padding: 10px 18px;
  border-radius: 10px;
}
.fs-fps {
  display: flex;
  align-items: center;
  gap: 8px;
  color: #a4abc0;
  font-size: 13px;
}
.fs-fps input {
  width: 120px;
  accent-color: #4f8cff;
}
</style>
