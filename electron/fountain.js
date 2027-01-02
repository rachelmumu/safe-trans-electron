/**
 * Safe Trans · 喷泉码（LT 码）核心 —— Node 版
 *
 * 与 src/protocol/fountain.ts（浏览器版）算法严格一致，收发两端必须用
 * 相同的 PRNG / 度分布 / 邻居采样，才能仅凭 seed 还原"异或了哪些原始分片"。
 *
 * 设计要点：
 *  - PRNG：mulberry32，32 位种子即可，确定性可复现。
 *  - 度分布：Robust Soliton（Byers-Luby），预计算 CDF，采样 O(log k)。
 *  - 邻居采样：给定 (seed, k) 重放 rng → 度 d → d 个互异索引，收发一致。
 *  - 解码：在线"剥洋葱"（置信传播），每收到一个编码包就尝试化简，
 *    解出的原始分片增量产出，调用方即时落盘，内存占用 ≈ 压缩后大小。
 */

/* ===================== PRNG ===================== */

/** mulberry32：返回 [0,1) 浮点的确定性生成器 */
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* ===================== 度分布（Robust Soliton） ===================== */

const SOLITON_C = 0.05;
const SOLITON_DELTA = 0.5;

/** 构建度分布 CDF（长度 k，cdf[i] 对应度 i+1 的累计概率） */
function buildDegreeCdf(k) {
  const c = SOLITON_C;
  const delta = SOLITON_DELTA;
  const kk = Math.max(1, k);
  const S = Math.max(1, Math.round(c * Math.log(kk / delta) * Math.sqrt(kk)));
  const K = Math.max(1, Math.min(kk, Math.floor(kk / S)));
  const mu = new Array(kk);
  for (let d = 1; d <= kk; d++) {
    const rho = d === 1 ? 1 / kk : 1 / (d * (d - 1));
    let tau = 0;
    if (d < K) tau = S / (kk * d);
    else if (d === K) tau = (S / kk) * Math.log(S / delta);
    mu[d - 1] = rho + tau;
  }
  let Z = 0;
  for (let i = 0; i < kk; i++) Z += mu[i];
  const cdf = new Float64Array(kk);
  let acc = 0;
  for (let i = 0; i < kk; i++) {
    acc += mu[i] / Z;
    cdf[i] = acc;
  }
  cdf[kk - 1] = 1; // 兜底浮点误差
  return cdf;
}

/** 按 CDF 采样一个度（1..k），消费 rng 一次 */
function sampleDegree(cdf, rng) {
  const r = rng();
  let lo = 0;
  let hi = cdf.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (cdf[mid] < r) lo = mid + 1;
    else hi = mid;
  }
  return lo + 1;
}

/* ===================== 邻居采样 ===================== */

/**
 * 从 [0,k) 中采样 d 个互异索引。
 * 小 d 用拒绝采样，大 d 用部分 Fisher-Yates，保证给定 rng 序列结果确定。
 */
function sampleNeighbors(rng, k, d) {
  if (d >= k) {
    const all = new Array(k);
    for (let i = 0; i < k; i++) all[i] = i;
    return all;
  }
  if (d <= k / 2) {
    const chosen = new Set();
    while (chosen.size < d) {
      chosen.add(Math.floor(rng() * k));
    }
    return [...chosen];
  }
  const arr = new Array(k);
  for (let i = 0; i < k; i++) arr[i] = i;
  for (let i = 0; i < d; i++) {
    const j = i + Math.floor(rng() * (k - i));
    const t = arr[i];
    arr[i] = arr[j];
    arr[j] = t;
  }
  return arr.slice(0, d);
}

/** 给定 seed 重放：返回 [degree, neighbors]（收发两端调用一致） */
function deriveFromSeed(seed, k, cdf) {
  const rng = mulberry32(seed >>> 0);
  const d = sampleDegree(cdf, rng);
  const neighbors = sampleNeighbors(rng, k, d);
  return { d, neighbors };
}

/* ===================== 工具 ===================== */

/** target[i] ^= source[i]，按较短长度 */
function xorInto(target, source) {
  const n = Math.min(target.length, source.length);
  for (let i = 0; i < n; i++) target[i] ^= source[i];
}

/* ===================== 编码器（发送方，Node） ===================== */

class FountainEncoder {
  /**
   * @param {Buffer} source 原始数据（已压缩），将被切成 k 个等长符号
   * @param {number} k 符号数
   * @param {number} symbolSize 每个符号的字节数（最后一个不足时补零）
   */
  constructor(source, k, symbolSize) {
    this.source = source;
    this.k = k;
    this.symbolSize = symbolSize;
    this.cdf = buildDegreeCdf(k);
  }

  /** 生成一个编码符号的 payload（长度恒为 symbolSize，已补零） */
  encode(seed) {
    const { neighbors } = deriveFromSeed(seed, this.k, this.cdf);
    const out = Buffer.alloc(this.symbolSize, 0);
    for (const i of neighbors) {
      const start = i * this.symbolSize;
      const end = Math.min(start + this.symbolSize, this.source.length);
      for (let p = start, q = 0; p < end; p++, q++) {
        out[q] = out[q] ^ this.source[p];
      }
    }
    return out;
  }
}

/* ===================== 解码器（接收方，剥洋葱 / 置信传播） ===================== */

class FountainDecoder {
  constructor(k, symbolSize) {
    this.k = k;
    this.symbolSize = symbolSize;
    this.cdf = buildDegreeCdf(k);
    this.solved = new Array(k).fill(null); // Uint8Array | null
    this.solvedCount = 0;
    this.active = new Map(); // seed -> { neighbors:Set, value:Uint8Array }
    this.inverted = new Array(k); // 每个符号关联的 active seed 集合
    for (let i = 0; i < k; i++) this.inverted[i] = new Set();
    this.maxActive = Math.max(64, k * 4); // 内存上限，超出丢最旧
  }

  get done() {
    return this.solvedCount >= this.k;
  }

  /**
   * 喂入一个编码包，返回本次新解出的原始符号列表。
   * @returns {{index:number, bytes:Uint8Array}[]}
   */
  feed(seed, payload) {
    if (this.done) return [];
    if (this.active.has(seed)) return []; // 重复包
    const { neighbors } = deriveFromSeed(seed, this.k, this.cdf);

    const value = new Uint8Array(this.symbolSize);
    const copyLen = Math.min(payload.length, this.symbolSize);
    for (let i = 0; i < copyLen; i++) value[i] = payload[i];

    // 用已解出的符号化简
    const remaining = [];
    for (const n of neighbors) {
      const s = this.solved[n];
      if (s) xorInto(value, s);
      else remaining.push(n);
    }
    if (remaining.length === 0) return []; // 冗余包
    if (remaining.length === 1) {
      const out = [];
      this._solve(remaining[0], value, out);
      return out;
    }
    // 存入 active 等待更多包
    if (this.active.size >= this.maxActive) {
      const oldest = this.active.keys().next().value;
      this._dropActive(oldest);
    }
    const ns = new Set(remaining);
    this.active.set(seed, { neighbors: ns, value });
    for (const n of remaining) this.inverted[n].add(seed);
    return [];
  }

  _dropActive(seed) {
    const pkt = this.active.get(seed);
    if (!pkt) return;
    for (const n of pkt.neighbors) this.inverted[n].delete(seed);
    this.active.delete(seed);
  }

  _solve(index, value, out) {
    if (this.solved[index]) return;
    this.solved[index] = value;
    this.solvedCount++;
    out.push({ index, bytes: value });
    // 传播到所有包含该符号的 active 包
    const seeds = [...this.inverted[index]];
    this.inverted[index].clear();
    for (const seed of seeds) {
      const pkt = this.active.get(seed);
      if (!pkt) continue;
      xorInto(pkt.value, value);
      pkt.neighbors.delete(index);
      if (pkt.neighbors.size === 0) {
        this.active.delete(seed);
      } else if (pkt.neighbors.size === 1) {
        this.active.delete(seed);
        const m = pkt.neighbors.values().next().value;
        if (this.inverted[m]) this.inverted[m].delete(seed);
        this._solve(m, pkt.value, out);
      }
    }
  }
}

module.exports = {
  mulberry32,
  buildDegreeCdf,
  sampleDegree,
  sampleNeighbors,
  deriveFromSeed,
  xorInto,
  FountainEncoder,
  FountainDecoder,
};
