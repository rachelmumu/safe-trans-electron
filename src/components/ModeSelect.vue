<script setup lang="ts">
import { setMode } from "../store/transfer";
</script>

<template>
  <div class="select">
    <h1 class="title">选择传输模式</h1>
    <p class="subtitle">通过动态二维码在设备间安全传输文件，支持最大 500MB</p>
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
      二维码传输为单向、离线、无网络的安全通道。文件越大耗时越长，
      建议在光线充足、摄像头稳定对焦的环境下进行。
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
  margin: 0 0 40px;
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
