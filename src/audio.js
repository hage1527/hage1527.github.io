// 程序化音效：Web Audio API，零外部资源、零 API、离线可用。
// 优化：噪声 buffer 预生成并复用；每个音效 60ms 节流，避免连发时爆音与 CPU 抖动。
let ctx = null;
let noiseBuffer = null;

function ac() {
  if (!ctx) ctx = new (window.AudioContext || window.webkitAudioContext)();
  if (ctx.state === 'suspended') ctx.resume();
  return ctx;
}

// 单个振荡器音符
function tone(freq, dur, type = 'square', vol = 0.12, slideTo = null, delay = 0) {
  const c = ac();
  const t0 = c.currentTime + delay;
  const osc = c.createOscillator();
  const gain = c.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t0);
  if (slideTo) osc.frequency.exponentialRampToValueAtTime(Math.max(1, slideTo), t0 + dur);
  gain.gain.setValueAtTime(0.0001, t0);
  gain.gain.exponentialRampToValueAtTime(vol, t0 + 0.008);
  gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  osc.connect(gain).connect(c.destination);
  osc.start(t0);
  osc.stop(t0 + dur + 0.02);
}

// 预生成 1 秒白噪声 buffer，重复使用（不再每次重新填随机数）
function getNoiseBuffer(c) {
  if (noiseBuffer && noiseBuffer.sampleRate === c.sampleRate) return noiseBuffer;
  const len = Math.floor(c.sampleRate * 1.0);
  noiseBuffer = c.createBuffer(1, len, c.sampleRate);
  const d = noiseBuffer.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
  return noiseBuffer;
}

// 噪声（用于爆炸/受击）
function noise(dur = 0.2, vol = 0.15, filterFreq = 1200, delay = 0) {
  const c = ac();
  const t0 = c.currentTime + delay;
  const src = c.createBufferSource();
  src.buffer = getNoiseBuffer(c);
  const flt = c.createBiquadFilter();
  flt.type = 'lowpass';
  flt.frequency.setValueAtTime(filterFreq, t0);
  flt.frequency.exponentialRampToValueAtTime(Math.max(80, filterFreq * 0.2), t0 + dur);
  const gain = c.createGain();
  gain.gain.setValueAtTime(vol, t0);
  gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  src.connect(flt).connect(gain).connect(c.destination);
  src.start(t0, Math.random() * 0.4, dur + 0.02);
  src.stop(t0 + dur + 0.03);
}

const raw = {
  shoot()   { tone(680, 0.09, 'square', 0.07, 340); },
  shoot2()  { tone(420, 0.12, 'sawtooth', 0.06, 180); },
  hit()     { tone(180, 0.08, 'square', 0.09, 90); },
  hurt()    { tone(220, 0.28, 'sawtooth', 0.16, 70); noise(0.18, 0.10, 900); },
  pickup()  { tone(880, 0.07, 'sine', 0.09); tone(1320, 0.09, 'sine', 0.07, null, 0.05); },
  xp()      { tone(1040, 0.06, 'sine', 0.05, 1560); },
  levelup() { [523, 659, 784, 1047].forEach((f, i) => tone(f, 0.28, 'triangle', 0.12, null, i * 0.09)); },
  explode() { noise(0.4, 0.22, 1400); tone(110, 0.35, 'sawtooth', 0.12, 40); },
  select()  { tone(740, 0.08, 'triangle', 0.10, 988); },
  wave()    { [392, 523, 659].forEach((f, i) => tone(f, 0.35, 'triangle', 0.13, null, i * 0.13)); },
  gameover(){ [523, 440, 349, 262].forEach((f, i) => tone(f, 0.5, 'sawtooth', 0.14, null, i * 0.18)); },
  heal()    { tone(660, 0.15, 'sine', 0.10, 990); tone(990, 0.2, 'sine', 0.08, null, 0.1); },
  dash()    { noise(0.15, 0.08, 2400); tone(300, 0.12, 'sine', 0.06, 700); },
  // 融合奥义 / 血月降临：低音号角 + 上行和弦 + 长噪声爆
  ult()     { tone(98, 0.5, 'sawtooth', 0.13, 55); tone(196, 0.42, 'triangle', 0.10, null, 0.04); [392, 523, 659, 988].forEach((f, i) => tone(f, 0.3, 'square', 0.06, null, 0.09 + i * 0.055)); noise(0.5, 0.15, 2200); },
};

// 60ms 节流封装：同名音效 60ms 内只响一次
const lastAt = Object.create(null);
export const SFX = {};
for (const name in raw) {
  SFX[name] = () => {
    const now = performance.now();
    if (now - (lastAt[name] ?? -1e9) < 60) return;
    lastAt[name] = now;
    raw[name]();
  };
}

// 简易背景节拍（可开关）
let bgmTimer = null;
export function startBGM() {
  if (bgmTimer) return;
  const notes = [131, 131, 165, 196, 131, 165, 196, 220];
  let i = 0;
  bgmTimer = setInterval(() => {
    if (!ctx || ctx.state !== 'running') return;
    tone(notes[i % notes.length], 0.22, 'triangle', 0.035);
    if (i % 2 === 0) noise(0.05, 0.02, 600);
    i++;
  }, 320);
}
export function stopBGM() { if (bgmTimer) { clearInterval(bgmTimer); bgmTimer = null; } }
