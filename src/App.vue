<script setup lang="ts">
import { state, setMode } from "./store/transfer";
import ModeSelect from "./components/ModeSelect.vue";
import SenderView from "./components/SenderView.vue";
import ReceiverView from "./components/ReceiverView.vue";

function back() {
  setMode("select");
}
</script>

<template>
  <div class="app">
    <header class="topbar">
      <div class="brand">
        <span class="brand-dot"></span>
        <span class="brand-name">Safe Trans</span>
        <span class="brand-sub">二维码安全文件传输</span>
      </div>
      <button
        v-if="state.mode !== 'select'"
        class="btn btn-ghost back-btn"
        @click="back"
      >
        ← 返回主页
      </button>
    </header>
    <main class="content">
      <ModeSelect v-if="state.mode === 'select'" />
      <SenderView v-else-if="state.mode === 'send'" />
      <ReceiverView v-else-if="state.mode === 'receive'" />
    </main>
  </div>
</template>

<style scoped>
.app {
  display: flex;
  flex-direction: column;
  height: 100%;
  background: radial-gradient(1200px 600px at 50% -10%, #1a1f3a 0%, #0f1115 60%);
}
.topbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 16px 28px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.06);
}
.brand {
  display: flex;
  align-items: center;
  gap: 10px;
}
.brand-dot {
  width: 12px;
  height: 12px;
  border-radius: 50%;
  background: linear-gradient(135deg, #4f8cff, #6f5cff);
  box-shadow: 0 0 12px #4f8cff88;
}
.brand-name {
  font-size: 18px;
  font-weight: 700;
  letter-spacing: 0.5px;
}
.brand-sub {
  font-size: 12px;
  color: #8a90a3;
  margin-left: 6px;
}
.back-btn {
  padding: 8px 18px;
  font-size: 14px;
}
.content {
  flex: 1;
  overflow: auto;
  padding: 28px;
}
</style>
