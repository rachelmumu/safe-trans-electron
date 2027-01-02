// 预加载脚本：通过 contextBridge 安全暴露 IPC 接口给渲染进程
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("api", {
  // 发送方
  selectFile: () => ipcRenderer.invoke("select-file"),
  prepareSend: (path, payloadSize, mode) =>
    ipcRenderer.invoke("prepare-send", path, payloadSize, mode),
  getSendChunk: (id, index) => ipcRenderer.invoke("get-send-chunk", id, index),
  releaseSend: (id) => ipcRenderer.invoke("release-send", id),
  // 接收方
  initReceive: () => ipcRenderer.invoke("init-receive"),
  writeReceiveChunk: (id, base64) =>
    ipcRenderer.invoke("write-receive-chunk", id, base64),
  finalizeReceive: (id, savePath) =>
    ipcRenderer.invoke("finalize-receive", id, savePath),
  saveFile: (defaultName) => ipcRenderer.invoke("save-file", defaultName),
  releaseReceive: (id) => ipcRenderer.invoke("release-receive", id),
  // 通用
  getVersion: () => ipcRenderer.invoke("get-version"),
});
