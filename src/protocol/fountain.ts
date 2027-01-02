/**
 * Safe Trans · 喷泉码（LT 码）核心 —— 浏览器版
 *
 * 与 electron/fountain.js（Node 版）算法严格一致：收发两端必须用相同的
 * PRNG / 度分布 / 邻居采样，才能仅凭 seed 还原"异或了哪些原始分片"。
 * 本文件提供解码能力（供 HTML 接收器内联使用）；编码在 Node 侧完成。
 */

export interface SolvedSymbol {
  index: number;
  bytes: Uint8Array;
}

/* ===================== PRNG ===================== */

/** mulberry32：返回 [0,1) 浮点的确定性生成器 */
export function mulberry32(seed: number): () => number {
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
export function buildDegreeCdf(k: number): Float64Array {
  const c = SOLITON_C;
  const delta = SOLITON_DELTA;
  const kk = Math.max(1, k);
  const S = Math.max(1, Math.round(c * Math.log(kk / delta) * Math.sqrt(kk)));
  const K = Math.max(1, Math.min(kk, Math.floor(kk / S)));
  const mu = new Array<number>(kk);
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
  cdf[kk - 1] = 1;
  return cdf;
}

/** 按 CDF 采样一个度（1..k），消费 rng 一次 */
export function sampleDegree(cdf: Float64Array, rng: () => number): number {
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

/** 从 [0,k) 中采样 d 个互异索引（与 Node 版逐行一致） */
export function sampleNeighbors(
  rng: () => number,
  k: number,
  d: number
): number[] {
  if (d >= k) {
    const all = new Array<number>(k);
    for (let i = 0; i < k; i++) all[i] = i;
    return all;
  }
  if (d <= k / 2) {
    const chosen = new Set<number>();
    while (chosen.size < d) {
      chosen.add(Math.floor(rng() * k));
    }
    return [...chosen];
  }
  const arr = new Array<number>(k);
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
export function deriveFromSeed(
  seed: number,
  k: number,
  cdf: Float64Array
): { d: number; neighbors: number[] } {
  const rng = mulberry32(seed >>> 0);
  const d = sampleDegree(cdf, rng);
  const neighbors = sampleNeighbors(rng, k, d);
  return { d, neighbors };
}

/* ===================== 工具 ===================== */

/** target[i] ^= source[i]，按较短长度 */
export function xorInto(target: Uint8Array, source: Uint8Array): void {
  const n = Math.min(target.length, source.length);
  for (let i = 0; i < n; i++) target[i] ^= source[i];
}

/* ===================== 解码器（剥洋葱 / 置信传播） ===================== */

export class FountainDecoder {
  readonly k: number;
  readonly symbolSize: number;
  private cdf: Float64Array;
  private solved: (Uint8Array | null)[];
  solvedCount = 0;
  private active: Map<number, { neighbors: Set<number>; value: Uint8Array }>;
  private inverted: Set<number>[];
  private maxActive: number;

  constructor(k: number, symbolSize: number) {
    this.k = k;
    this.symbolSize = symbolSize;
    this.cdf = buildDegreeCdf(k);
    this.solved = new Array<Uint8Array | null>(k).fill(null);
    this.active = new Map();
    this.inverted = new Array<Set<number>>(k);
    for (let i = 0; i < k; i++) this.inverted[i] = new Set();
    this.maxActive = Math.max(64, k * 4);
  }

  get done(): boolean {
    return this.solvedCount >= this.k;
  }

  /** 获取已解出的符号（done 后可拼接还原） */
  getSolved(index: number): Uint8Array | null {
    return this.solved[index];
  }

  /** 喂入一个编码包，返回本次新解出的原始符号列表 */
  feed(seed: number, payload: Uint8Array): SolvedSymbol[] {
    if (this.done) return [];
    if (this.active.has(seed)) return [];
    const { neighbors } = deriveFromSeed(seed, this.k, this.cdf);

    const value = new Uint8Array(this.symbolSize);
    const copyLen = Math.min(payload.length, this.symbolSize);
    for (let i = 0; i < copyLen; i++) value[i] = payload[i];

    const remaining: number[] = [];
    for (const n of neighbors) {
      const s = this.solved[n];
      if (s) xorInto(value, s);
      else remaining.push(n);
    }
    if (remaining.length === 0) return [];
    if (remaining.length === 1) {
      const out: SolvedSymbol[] = [];
      this.solve(remaining[0], value, out);
      return out;
    }
    if (this.active.size >= this.maxActive) {
      const oldest = this.active.keys().next().value as number;
      this.dropActive(oldest);
    }
    const ns = new Set(remaining);
    this.active.set(seed, { neighbors: ns, value });
    for (const n of remaining) this.inverted[n].add(seed);
    return [];
  }

  private dropActive(seed: number): void {
    const pkt = this.active.get(seed);
    if (!pkt) return;
    for (const n of pkt.neighbors) this.inverted[n].delete(seed);
    this.active.delete(seed);
  }

  private solve(index: number, value: Uint8Array, out: SolvedSymbol[]): void {
    if (this.solved[index]) return;
    this.solved[index] = value;
    this.solvedCount++;
    out.push({ index, bytes: value });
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
        const m = pkt.neighbors.values().next().value as number;
        if (this.inverted[m]) this.inverted[m].delete(seed);
        this.solve(m, pkt.value, out);
      }
    }
  }
}
