// Safe Trans Electron 主进程
const { app, BrowserWindow, ipcMain, dialog } = require("electron");
const path = require("path");
const fs = require("fs");
const os = require("os");
const crypto = require("crypto");
const zlib = require("zlib");
const { pipeline } = require("stream/promises");
const protocol = require("./protocol");
const fountain = require("./fountain");

const DEFAULT_PAYLOAD_SIZE = 1500;
const MIN_PAYLOAD = 300;
// QR V40 + ECC M 二进制容量约 2331 字节；packet 经 base64 膨胀 4/3，
// 故 (HEADER16 + payload) * 4 / 3 <= 2331 => payload <= ~1732
const MAX_PAYLOAD = 1700;
// 喷泉码：每隔多少帧插入一次元数据包（v1），让接收方能随时（重新）初始化
const FOUNTAIN_META_INTERVAL = 24;
const isDev = process.env.NODE_ENV === "development";

let mainWindow = null;

/* ===================== 窗口 ===================== */

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1000,
    height: 720,
    minWidth: 720,
    minHeight: 560,
    title: "Safe Trans",
    backgroundColor: "#0f1115",
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  if (isDev) {
    mainWindow.loadURL("http://localhost:1420");
  } else {
    mainWindow.loadFile(path.join(__dirname, "../dist/index.html"));
  }
}

app.whenReady().then(() => {
  createWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

/* ===================== 工具 ===================== */

function sessionDir(id) {
  const dir = path.join(os.tmpdir(), "safe-trans-electron", id);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function newId() {
  return crypto.randomBytes(8).toString("hex");
}

function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    const stream = fs.createReadStream(filePath, { highWaterMark: 1024 * 1024 });
    let size = 0;
    stream.on("data", (d) => {
      hash.update(d);
      size += d.length;
    });
    stream.on("end", () => resolve({ hash: hash.digest("hex"), size }));
    stream.on("error", reject);
  });
}

/* ===================== 发送方 ===================== */

ipcMain.handle("select-file", async () => {
  const r = await dialog.showOpenDialog(mainWindow, {
    title: "选择要发送的文件",
    properties: ["openFile"],
  });
  if (r.canceled || r.filePaths.length === 0) return null;
  return r.filePaths[0];
});

const sendSessions = new Map();

/** 喷泉码发送：压缩后在线编码，不预生成所有分片（无限流） */
async function prepareSendFountain(filePath, chunkSize) {
  const { hash, size } = await sha256File(filePath);
  const id = newId();
  const dir = sessionDir(id);
  const fileName = path.basename(filePath);
  const dataBin = path.join(dir, "data.bin");

  await pipeline(
    fs.createReadStream(filePath, { highWaterMark: 1024 * 1024 }),
    zlib.createGzip(),
    fs.createWriteStream(dataBin)
  );
  const source = fs.readFileSync(dataBin); // 喷泉码在线编码的输入（压缩数据）
  const compressedSize = source.length;
  const k = Math.max(1, Math.ceil(compressedSize / chunkSize));

  const flags = protocol.FLAG_COMPRESSED | protocol.FLAG_FOUNTAIN;
  const metaPayload = protocol.buildMetaPayload(fileName, size, hash, compressedSize);
  const metaB64 = protocol.packetToBase64(flags, k, 0, metaPayload);
  const encoder = new fountain.FountainEncoder(source, k, chunkSize);
  sendSessions.set(id, { mode: "fountain", encoder, k, chunkSize, metaB64, flags });

  return {
    manifest_id: id,
    file_name: fileName,
    file_size: size,
    compressed_size: compressedSize,
    total_chunks: k,
    sha256: hash,
    compressed: true,
    mode: "fountain",
    meta_b64: metaB64,
  };
}

ipcMain.handle("prepare-send", async (_e, filePath, payloadSize, mode) => {
  const chunkSize = Math.min(
    MAX_PAYLOAD,
    Math.max(MIN_PAYLOAD, Number(payloadSize) || DEFAULT_PAYLOAD_SIZE)
  );
  if (mode === "fountain") return prepareSendFountain(filePath, chunkSize);
  const { hash, size } = await sha256File(filePath);
  const id = newId();
  const dir = sessionDir(id);
  const fileName = path.basename(filePath);
  const dataBin = path.join(dir, "data.bin");

  // 流式 gzip 压缩到 data.bin
  await pipeline(
    fs.createReadStream(filePath, { highWaterMark: 1024 * 1024 }),
    zlib.createGzip(),
    fs.createWriteStream(dataBin)
  );
  const compressedSize = fs.statSync(dataBin).size;

  const flags = protocol.FLAG_COMPRESSED;
  const metaPayload = protocol.buildMetaPayload(fileName, size, hash);

  const chunksBin = path.join(dir, "chunks.bin");
  const chunksIdx = path.join(dir, "chunks.idx");
  const outFd = fs.openSync(chunksBin, "w");
  const idxFd = fs.openSync(chunksIdx, "w");

  const dataChunks = Math.ceil(compressedSize / chunkSize);
  const totalChunks = dataChunks + 1;

  let offset = 0;
  function writePacket(index, payload) {
    const b64 = Buffer.from(
      protocol.packetToBase64(flags, totalChunks, index, payload),
      "utf8"
    );
    fs.writeSync(outFd, b64, 0, b64.length, offset);
    const entry = Buffer.alloc(12);
    entry.writeBigUInt64LE(BigInt(offset), 0);
    entry.writeUInt32LE(b64.length, 8);
    fs.writeSync(idxFd, entry, 0, 12, index * 12);
    offset += b64.length;
  }

  // chunk 0 = 元数据
  writePacket(0, metaPayload);

  // 数据块 chunk 1..N
  const reader = fs.createReadStream(dataBin, { highWaterMark: chunkSize });
  let chunkIndex = 1;
  let carry = Buffer.alloc(0);
  for await (const chunk of reader) {
    carry = Buffer.concat([carry, chunk]);
    while (carry.length >= chunkSize) {
      writePacket(chunkIndex, carry.subarray(0, chunkSize));
      carry = carry.subarray(chunkSize);
      chunkIndex++;
    }
  }
  if (carry.length > 0) {
    writePacket(chunkIndex, carry);
    chunkIndex++;
  }
  fs.closeSync(outFd);
  fs.closeSync(idxFd);

  return {
    manifest_id: id,
    file_name: fileName,
    file_size: size,
    compressed_size: compressedSize,
    total_chunks: totalChunks,
    sha256: hash,
    compressed: true,
  };
});

ipcMain.handle("get-send-chunk", (_e, id, index) => {
  const sess = sendSessions.get(id);
  if (sess && sess.mode === "fountain") {
    // 喷泉码：index 即单调递增的播放序号 seq；每隔 META_INTERVAL 帧插入一次元数据包
    const seq = Math.max(0, Math.floor(Number(index) || 0));
    if (seq % FOUNTAIN_META_INTERVAL === 0) return sess.metaB64;
    const payload = sess.encoder.encode(seq);
    return protocol.packetToBase64V2(sess.flags, sess.k, seq, payload);
  }
  // 普通模式：从预生成文件按索引读取
  const dir = sessionDir(id);
  const idxFd = fs.openSync(path.join(dir, "chunks.idx"), "r");
  const entry = Buffer.alloc(12);
  fs.readSync(idxFd, entry, 0, 12, index * 12);
  fs.closeSync(idxFd);
  const offset = Number(entry.readBigUInt64LE(0));
  const length = entry.readUInt32LE(8);
  const binFd = fs.openSync(path.join(dir, "chunks.bin"), "r");
  const buf = Buffer.alloc(length);
  fs.readSync(binFd, buf, 0, length, offset);
  fs.closeSync(binFd);
  return buf.toString("utf8");
});

ipcMain.handle("release-send", (_e, id) => {
  sendSessions.delete(id);
  fs.rm(sessionDir(id), { recursive: true, force: true }, () => {});
});

/* ===================== 接收方 ===================== */

// 内存中的接收会话元数据（避免每片都读文件）
const receiveMeta = new Map();

function loadMeta(dir) {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, "meta.json"), "utf8"));
  } catch {
    return null;
  }
}

function saveMeta(dir, meta) {
  try {
    const plain = {
      fileName: meta.fileName,
      fileSize: meta.fileSize,
      sha256: meta.sha256,
      totalChunks: meta.totalChunks,
      compressed: meta.compressed,
      mode: meta.mode || "normal",
      compressedSize: meta.compressedSize,
      received: meta.received ? [...meta.received] : [],
    };
    fs.writeFileSync(path.join(dir, "meta.json"), JSON.stringify(plain));
  } catch {
    /* ignore */
  }
}

ipcMain.handle("init-receive", () => {
  const id = newId();
  const dir = sessionDir(id);
  fs.mkdirSync(path.join(dir, "chunks"), { recursive: true });
  const meta = {
    fileName: "",
    fileSize: 0,
    sha256: "",
    totalChunks: 0,
    compressed: true,
    mode: "normal",
    compressedSize: undefined,
    received: new Set(),
    fountainDecoder: null,
  };
  receiveMeta.set(id, meta);
  saveMeta(dir, meta);
  return id;
});

ipcMain.handle("write-receive-chunk", (_e, id, base64) => {
  const pkt = protocol.decodeAny(base64);
  if (!pkt) throw new Error("invalid packet");
  const dir = sessionDir(id);

  let meta = receiveMeta.get(id);
  if (!meta) {
    meta = {
      fileName: "", fileSize: 0, sha256: "", totalChunks: 0,
      compressed: true, mode: "normal", compressedSize: undefined,
      received: new Set(), fountainDecoder: null,
    };
    receiveMeta.set(id, meta);
  }

  // v2 喷泉码编码包：喂给解码器（在内存中增量剥洋葱解码）
  if (pkt.version === 2) {
    meta.mode = "fountain";
    if (!meta.fountainDecoder) {
      const k = pkt.totalChunks;
      const symbolSize = pkt.payload.length;
      meta.fountainDecoder = new fountain.FountainDecoder(k, symbolSize);
      meta.totalChunks = k;
    }
    meta.fountainDecoder.feed(pkt.seed, pkt.payload);
    return {
      total: meta.totalChunks,
      count: meta.fountainDecoder.solvedCount,
      done: meta.fountainDecoder.done,
      fileName: meta.fileName,
      fileSize: meta.fileSize,
    };
  }

  meta.compressed = (pkt.flags & protocol.FLAG_COMPRESSED) !== 0;
  const isFountainMeta = (pkt.flags & protocol.FLAG_FOUNTAIN) !== 0;

  // 喷泉码的元数据包（v1 + FLAG_FOUNTAIN）：记录文件信息，解码可能已由 v2 先行启动
  if (isFountainMeta) {
    meta.mode = "fountain";
    meta.totalChunks = pkt.totalChunks;
    const m = protocol.parseMetaPayload(pkt.payload);
    if (m) {
      meta.fileName = m.fileName;
      meta.fileSize = m.fileSize;
      meta.sha256 = m.sha256;
      meta.compressedSize = m.compressedSize;
    }
    saveMeta(dir, meta);
    return {
      total: meta.totalChunks,
      count: meta.fountainDecoder ? meta.fountainDecoder.solvedCount : 0,
      done: meta.fountainDecoder ? meta.fountainDecoder.done : false,
      fileName: meta.fileName,
      fileSize: meta.fileSize,
    };
  }

  // 普通模式（v1，非喷泉）—— 原有逻辑
  const chunksDir = path.join(dir, "chunks");
  fs.mkdirSync(chunksDir, { recursive: true });
  meta.totalChunks = pkt.totalChunks;
  if (pkt.chunkIndex === 0) {
    const m = protocol.parseMetaPayload(pkt.payload);
    if (m) {
      meta.fileName = m.fileName;
      meta.fileSize = m.fileSize;
      meta.sha256 = m.sha256;
    }
  }
  meta.received.add(pkt.chunkIndex);
  fs.writeFileSync(path.join(chunksDir, `${pkt.chunkIndex}.bin`), pkt.payload);
  saveMeta(dir, meta);

  const count = meta.received.size;
  const done = pkt.totalChunks > 0 && count >= pkt.totalChunks;
  return { total: pkt.totalChunks, count, done, fileName: meta.fileName, fileSize: meta.fileSize };
});

ipcMain.handle("finalize-receive", async (_e, id, savePath) => {
  const dir = sessionDir(id);
  const meta = receiveMeta.get(id);
  if (!meta || meta.totalChunks === 0) throw new Error("no chunks received");

  // 喷泉码：从内存中的解码器拼装解出的源符号 → 截断尾部补零 → 解压 → 校验 → 写盘
  if (meta.mode === "fountain") {
    const dec = meta.fountainDecoder;
    if (!dec || !dec.done) throw new Error("fountain decode not complete");
    if (!meta.sha256) throw new Error("meta not received");
    const parts = [];
    for (let i = 0; i < meta.totalChunks; i++) {
      const s = dec.solved[i];
      if (!s) throw new Error(`missing symbol ${i}`);
      parts.push(Buffer.from(s));
    }
    let assembled = Buffer.concat(parts);
    if (
      typeof meta.compressedSize === "number" &&
      assembled.length > meta.compressedSize
    ) {
      assembled = assembled.subarray(0, meta.compressedSize);
    }
    const decoded = meta.compressed
      ? zlib.gunzipSync(assembled)
      : assembled;
    const hash = crypto.createHash("sha256").update(decoded).digest("hex");
    if (hash !== meta.sha256) {
      throw new Error(`sha256 mismatch: expected ${meta.sha256} got ${hash}`);
    }
    let target = savePath;
    try {
      if (fs.statSync(savePath).isDirectory()) {
        target = path.join(savePath, meta.fileName || "received.bin");
      }
    } catch {
      /* savePath 是文件路径，保持原样 */
    }
    fs.writeFileSync(target, decoded);
    return target;
  }

  const chunksDir = path.join(dir, "chunks");
  for (let i = 0; i < meta.totalChunks; i++) {
    if (!fs.existsSync(path.join(chunksDir, `${i}.bin`))) {
      throw new Error(`missing chunk ${i}`);
    }
  }

  // 拼接数据块（index 0 是 meta，从 1 开始是数据）
  const assembled = path.join(dir, "assembled.bin");
  const out = fs.createWriteStream(assembled);
  for (let i = 1; i < meta.totalChunks; i++) {
    out.write(fs.readFileSync(path.join(chunksDir, `${i}.bin`)));
  }
  await new Promise((resolve, reject) => {
    out.end((err) => (err ? reject(err) : resolve()));
  });

  // 解压（若压缩）
  const finalPath = meta.compressed
    ? path.join(dir, "decoded.bin")
    : assembled;
  if (meta.compressed) {
    await pipeline(
      fs.createReadStream(assembled),
      zlib.createGunzip(),
      fs.createWriteStream(finalPath)
    );
  }

  // 校验 sha256
  const { hash } = await sha256File(finalPath);
  if (hash !== meta.sha256) {
    throw new Error(`sha256 mismatch: expected ${meta.sha256} got ${hash}`);
  }

  // 保存到目标
  let target = savePath;
  try {
    if (fs.statSync(savePath).isDirectory()) {
      target = path.join(savePath, meta.fileName || "received.bin");
    }
  } catch {
    /* savePath 是文件路径，保持原样 */
  }
  fs.copyFileSync(finalPath, target);
  return target;
});

ipcMain.handle("save-file", async (_e, defaultName) => {
  const r = await dialog.showSaveDialog(mainWindow, {
    title: "保存接收到的文件",
    defaultPath: defaultName || "received.bin",
  });
  if (r.canceled || !r.filePath) return null;
  return r.filePath;
});

ipcMain.handle("release-receive", (_e, id) => {
  receiveMeta.delete(id);
  fs.rm(sessionDir(id), { recursive: true, force: true }, () => {});
});

ipcMain.handle("get-version", () => app.getVersion());
