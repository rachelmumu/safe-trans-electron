<script setup lang="ts">
import { state, setMode, setTransferMode, type TransferMode } from "../store/transfer";

const modes: { key: TransferMode; name: string; desc: string; icon: string }[] = [
  {
    key: "normal",
    name: "普通模式",
    desc: "逐个播放文件分片，接收方集齐即完成。最稳，适合近距离稳定扫描。",
    icon: "📄",
  },
  {
    key: "fountain",
    name: "喷泉码",
    desc: "编码包无限循环播放，自带抗丢包冗余，适合大文件或扫描不稳的场景。",
    icon: "⛲",
  },
  {
    key: "feedback",
    name: "反向反馈",
    desc: "文件仍通过二维码传输；手机经局域网直连回传已收分片，发送方跳过已确认内容。",
    icon: "🔁",
  },
];
</script>

<template>
  <div class="select">
    <h1 class="title">选择传输模式</h1>
    <p class="subtitle">通过动态二维码在设备间安全传输文件，支持最大 500MB</p>

    <div class="mode-picker">
      <div class="picker-label">第一步：选择传输模式（收发两端请保持一致）</div>
      <div class="picker-cards">
        <div
          v-for="m in modes"
          :key="m.key"
          class="picker-card"
          :class="{ active: state.transferMode === m.key }"
          @click="setTransferMode(m.key)"
        >
          <div class="picker-icon">{{ m.icon }}</div>
          <div class="picker-name">{{ m.name }}</div>
          <div class="picker-desc">{{ m.desc }}</div>
        </div>
      </div>
    </div>

    <div class="cards">
      <div class="card mode-card" @click="setMode('send')">
        <div class="icon send">📤</div>
        <h2>我是发送方</h2>
        <p>选择本地文件，生成二维码动画，由接收方扫码接收</p>
        <span class="enter">开始发送 →</span>
      </div>
      <div class="card mode-card" @click="setMode('receive')">
        <div class="icon receive">📥</div>
        <h2>我是接收方</h2>
        <p>打开摄像头，对准发送方的二维码动画，自动接收并还原文件</p>
        <span class="enter">开始接收 →</span>
      </div>
    </div>
    <div class="tips">
      <strong>提示：</strong>
      <template v-if="state.transferMode === 'feedback'">
        反馈模式需要手机接收器和同一局域网；文件内容仍只通过二维码传输。
      </template>
      <template v-else>
        文件通过二维码单向、离线传输。文件越大耗时越长，建议在光线充足、摄像头稳定对焦的环境下进行。
      </template>
    </div>
  </div>
</template>

<style scoped>
.select {
  max-width: 900px;
  margin: 0 auto;
  padding-top: 30px;
}
.title {
  font-size: 30px;
  font-weight: 700;
  margin: 0 0 6px;
  text-align: center;
}
.subtitle {
  text-align: center;
  color: #8a90a3;
  margin: 0 0 24px;
}
.mode-picker {
  margin-bottom: 36px;
}
.picker-label {
  text-align: center;
  color: #a4abc0;
  font-size: 14px;
  margin-bottom: 14px;
}
.picker-cards {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 16px;
}
.picker-card {
  padding: 20px 18px;
  border: 1px solid rgba(255, 255, 255, 0.1);
  border-radius: 12px;
  background: rgba(255, 255, 255, 0.03);
  cursor: pointer;
  transition: transform 0.2s, border-color 0.2s, background 0.2s;
}
.picker-card:hover {
  transform: translateY(-3px);
  border-color: rgba(79, 140, 255, 0.4);
}
.picker-card.active {
  border-color: #4f8cff;
  background: rgba(79, 140, 255, 0.12);
  box-shadow: 0 0 0 1px rgba(79, 140, 255, 0.4), 0 8px 24px rgba(79, 140, 255, 0.15);
}
.picker-icon {
  font-size: 30px;
  margin-bottom: 10px;
}
.picker-name {
  font-weight: 700;
  font-size: 16px;
  margin-bottom: 6px;
  color: #e6e8f0;
}
.picker-card.active .picker-name {
  color: #8db8ff;
}
.picker-desc {
  font-size: 12px;
  color: #8a90a3;
  line-height: 1.6;
}
.cards {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 24px;
}
.mode-card {
  padding: 36px 30px;
  cursor: pointer;
  transition: transform 0.2s, border-color 0.2s, background 0.2s;
}
.mode-card:hover {
  transform: translateY(-4px);
  border-color: rgba(79, 140, 255, 0.5);
  background: rgba(79, 140, 255, 0.06);
}
.icon {
  font-size: 44px;
  margin-bottom: 14px;
}
.mode-card h2 {
  margin: 0 0 8px;
  font-size: 22px;
}
.mode-card p {
  color: #a4abc0;
  font-size: 14px;
  line-height: 1.6;
  margin: 0 0 20px;
}
.enter {
  color: #4f8cff;
  font-weight: 600;
  font-size: 14px;
}
.tips {
  margin-top: 36px;
  padding: 16px 20px;
  background: rgba(255, 193, 7, 0.08);
  border: 1px solid rgba(255, 193, 7, 0.2);
  border-radius: 10px;
  color: #e6c46a;
  font-size: 13px;
  line-height: 1.7;
}
.tips strong {
  color: #ffd479;
}
</style>
