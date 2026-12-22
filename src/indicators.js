// Technical indicators on plain number arrays (matches pandas ewm(adjust=False)).
export function ewm(xs, alpha) {
  const out = new Array(xs.length);
  let prev;
  for (let i = 0; i < xs.length; i++) {
    const x = xs[i];
    prev = i === 0 || prev === undefined || Number.isNaN(prev) ? x : alpha * x + (1 - alpha) * prev;
    out[i] = prev;
  }
  return out;
}
export const ema = (xs, n) => ewm(xs, 2 / (n + 1));

export function rsi(close, n = 14) {
  const up = [0], dn = [0];
  for (let i = 1; i < close.length; i++) {
    const d = close[i] - close[i - 1];
    up.push(Math.max(d, 0)); dn.push(Math.max(-d, 0));
  }
  // pandas: diff()[0] is NaN, so ewm starts at index 1
  const u = ewm(up.slice(1), 1 / n), d = ewm(dn.slice(1), 1 / n);
  return [100, ...u.map((v, i) => (d[i] === 0 ? 100 : 100 - 100 / (1 + v / d[i])))];
}

export function macd(close, fast = 12, slow = 26, signal = 9) {
  const f = ema(close, fast), s = ema(close, slow);
  const line = f.map((v, i) => v - s[i]);
  const sig = ema(line, signal);
  return { line, sig, hist: line.map((v, i) => v - sig[i]) };
}

export function atr(bars, n = 14) {
  const tr = bars.map((b, i) => {
    if (i === 0) return b.high - b.low;
    const pc = bars[i - 1].close;
    return Math.max(b.high - b.low, Math.abs(b.high - pc), Math.abs(b.low - pc));
  });
  return ewm(tr, 1 / n);
}

export const last = (a, k = 1) => a[a.length - k];
export const median = (a) => {
  const s = [...a].sort((x, y) => x - y), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
export const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
export const r2 = (x) => Math.round(x * 100) / 100;
export const r1 = (x) => Math.round(x * 10) / 10;
