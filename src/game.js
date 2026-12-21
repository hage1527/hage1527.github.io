// 奶龙肉鸽 — 主游戏逻辑
// 引擎：PixiJS 8 ｜ 特效：pixelfx ｜ 音效：Web Audio
import {
  Application, Container, Graphics, Text, Rectangle,
  Assets, AnimatedSprite, Texture
} from 'pixi.js';
import { makeNailong, makeEnemy, makeProjectile, makeHpBar, projColor, ENEMY_TYPES, BOSS_TYPES, MINI_BOSSES, GRAND_BOSSES, makeStructure, makeGiftBox, makeMonsterChest, makeObstacle, makeEnemyShot, makeLandmark, setEntityRnd } from './entities.js?v=20261219';
import { SFX, startBGM, stopBGM } from './audio.js?v=20261219';
import { CHARACTERS, getCharacter } from './characters.js?v=20261219';
import { POEMS, makeQuiz, normalizeLine } from './poems.js?v=20261219';

// ---------- 全局配置 ----------
const WORLD_W = 2000, WORLD_H = 1500;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const dist2 = (ax, ay, bx, by) => { const dx = ax - bx, dy = ay - by; return dx * dx + dy * dy; };

// 升级经验曲线（放慢前期）：初始 42，每级 round(need × 1.2 + 18) → 42, 68, 100, 138, 184, 239 …
// 目标节奏：第 1 波约升 1 级、第 2–4 波每波 1 级、中后期每波约 1 级，10 波约 Lv.10–12。
const XP_NEXT_BASE = 42;
const xpNextFor = (need) => Math.round(need * 1.2 + 18);

// 减少动态效果：关闭震屏、闪红与 CSS 动画
const motionQuery = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
let reduceMotion = !!(motionQuery && motionQuery.matches);
if (motionQuery && motionQuery.addEventListener) {
  motionQuery.addEventListener('change', (e) => { reduceMotion = e.matches; });
}

// ---------- 种子化分系统随机（SEED-01） ----------
// 同一 seed 完整复现一局；各系统独立随机流，改任一系统的调用次数不会扰动其他系统序列。
// 流：visual / map / spawn / loot / wave / crit / shop / quiz / ground
function mulberry32(a) {
  return function () {
    a |= 0; a = a + 0x6D2B79F5 | 0;
    let t = Math.imul(a ^ a >>> 15, 1 | a);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}
function hashSeed(s) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
  return h >>> 0;
}
const RNG_STREAMS = ['visual', 'map', 'spawn', 'loot', 'wave', 'crit', 'shop', 'quiz', 'ground'];
let runSeed = 0;
const rng = {};
function resetRng(seed) {
  runSeed = seed >>> 0;
  for (const name of RNG_STREAMS) rng[name] = mulberry32((runSeed ^ hashSeed(name)) >>> 0);
}
// 从 URL ?seed= 读取（数字或字符串均可）；未提供则用当前时间，保证正常游玩仍每局不同
function seedFromUrl() {
  try {
    const s = new URLSearchParams(location.search).get('seed');
    if (s != null && s !== '') return /^\d+$/.test(s) ? (Number(s) >>> 0) : hashSeed(s);
  } catch (e) { /* ignore */ }
  return null;
}
const urlSeed = seedFromUrl();
resetRng(urlSeed != null ? urlSeed : (Date.now() >>> 0));
const rnd = (stream = 'visual') => rng[stream]();
setEntityRnd(() => rnd('visual'));
const rand = (a, b, stream = 'visual') => a + rnd(stream) * (b - a);
function shuffle(arr, stream = 'visual') { // Fisher-Yates
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rnd(stream) * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

// 玩家属性（可被升级修改）
const P = {
  x: 0, y: 0, vx: 0, vy: 0,
  hp: 100, maxHp: 100, speed: 210,
  damage: 1, fireRate: 1, pickup: 1, armor: 0, regen: 0,
  level: 1, xp: 0, xpNext: XP_NEXT_BASE,
  invuln: 0, facing: 1, hitSquash: 0, god: false, freezeT: 0, burnT: 0, burnAcc: 0,
  weapons: {}, // key -> { level, cd, paid? }
  mods: { extraShots: 0, bounce: 0, pierceBonus: 0, reflect: 0, lifesteal: 0, maxHpBonus: 0, shield: 0 }, // 商店特殊技能：多重 / 弹射 / 贯通 / 反弹 / 吸血 / 生命上限 / 圣盾
  coinTemper: 0, // 金币淬炼层数：每层 +1% 全伤害（20💎/层，无上限，商店内购买）
};

// 武器定义：6 大类别 × 5 把 = 30 把。
// 设计目标：单目标标称 DPS = dmg × count / cd 全部收敛在约 28–55。
// behavior: aim 瞄准 / fan 扇形 / ring 环形弹幕（固定弹数，升级不加弹）/ orbit 环绕 / meteor 落点爆炸 / melee 近战扇形 / nova 光环震伤
// 穿透规则（IMPL-FIX-04）：默认穿透 1（命中 1 个敌人或建筑即消失）；
// 仅以下 4 把特殊武器可穿透，desc 均标注「穿透 N」：dart 3 / bone 5 / star 4 / orb 2。
// ---------- 武器级别（稀有度）：普通 / 稀有 / 史诗 / 传说 ----------
// 边框色 + 星级 = 级别（1★灰 普通 / 2★蓝 稀有 / 3★紫 史诗 / 4★金 传说）；顶部细条与等级角标仍表示类别色
const TIERS = {
  1: { name: '普通', color: '#9fb3c8' },
  2: { name: '稀有', color: '#57b8ff' },
  3: { name: '史诗', color: '#c084ff' },
  4: { name: '传说', color: '#ffb02e' },
};
const weaponTier = (def) => (def && def.tier) || 1;
const tierStars = (tier) => '★'.repeat(Math.max(1, Math.min(4, tier || 1)));
const LEGEND_MIN_WAVE = 6;   // 第 6 波结束后的商店才开始出现传说武器（前期尽量少出传说）
const REPLACE_MIN_WAVE = 4;  // 第 4 波起：武器栏满时可用更强武器（史诗/传说）替换掉级别更低的武器

// 武器定义：6 大类别 × 6 把常规（37 把，含 6 把扩展与 2 把角色专属）+ 每系 4 把传说（24 把）= 61 把；
// 另有 12 把「传说融合」武器（由两把配对传说满级自动合成，不进入商店随机池），合计 73 把。
// 设计目标：单目标标称 DPS = dmg × count / cd；普通 28–45 / 稀有 30–53 / 史诗 48–56 / 传说 80–200（融合神兵更高）。
// behavior: aim 瞄准 / fan 扇形 / ring 环形弹幕 / orbit 环绕 / meteor 落点爆炸 / melee 近战扇形 / nova 光环震伤
//           / storm 天降连击 / boomerang 回旋折返 / beam 直线光束 / ricochet 边界弹跳 / mine 延时符文 / vortex 吸附漩涡 / slash 月牙剑气 / turret 浮游炮台
// 穿透规则：默认穿透 1；dart 3 / bone 5 / star 4 / orb 2，以及传说与融合武器各自的 pierce。
// tier: 1 普通 / 2 稀有 / 3 史诗 / 4 传说（LEGEND_MIN_WAVE 起解锁；融合武器为 tier 4 + fusion）
const WEAPONS = {
  // —— 飞射系 missile（伤害加成）—— 30.6 / 38.1 / 36.9 / 50 / 45.5 / 传说 120
  bun:      { name: '包子飞镖', desc: '向最近敌人投掷包子', icon: '🥟', baseCd: 0.85, dmg: 26, cat: 'missile', shape: 'bun', behavior: 'aim', tier: 1 },
  needle:   { name: '钢针连射', desc: '高速连发细针', icon: '📍', baseCd: 0.42, dmg: 8, cat: 'missile', shape: 'needle', behavior: 'aim', count: 2, tier: 1 },
  dart:     { name: '回旋飞镖', desc: '三枚回旋镖穿透敌群（穿透 3）', icon: '🪃', baseCd: 1.3, dmg: 16, cat: 'missile', shape: 'dart', behavior: 'fan', count: 3, pierce: 3, tier: 2 },
  wind:     { name: '御风刃', desc: '扇形风刃切开前路', icon: '🌪️', baseCd: 1.1, dmg: 11, cat: 'missile', shape: 'wind', behavior: 'fan', count: 5, tier: 3 },
  spike:    { name: '黄金尖刺', desc: '向四周发射尖刺', icon: '⚡', baseCd: 2.2, dmg: 20, cat: 'missile', shape: 'spike', behavior: 'ring', count: 5, tier: 2 },
  // —— 泡泡系 bubble（攻速+拾取）—— 40 / 44.4(环绕) / 48 / 53.3(环绕) / 45 / 传说 153
  bubble:   { name: '吐泡泡', desc: '向四周喷射泡泡弹', icon: '💧', baseCd: 1.5, dmg: 10, cat: 'bubble', shape: 'bubble', behavior: 'ring', count: 6, tier: 1 },
  orbit:    { name: '护航泡泡', desc: '环绕奶龙旋转护体', icon: '🫧', baseCd: 0, dmg: 12, cat: 'bubble', shape: 'bubble', behavior: 'orbit', count: 2, tier: 2 },
  wave:     { name: '潮汐波纹', desc: '扩散的水波冲击四周', icon: '🌊', baseCd: 1.5, dmg: 12, cat: 'bubble', shape: 'wave', behavior: 'ring', count: 6, speed: 210, tier: 2 },
  moon:     { name: '月华水镜', desc: '环绕的水月法球', icon: '🌙', baseCd: 0, dmg: 14, cat: 'bubble', shape: 'moon', behavior: 'orbit', count: 2, tier: 3 },
  coin:     { name: '金币飞旋', desc: '抛出三枚旋转金币', icon: '🪙', baseCd: 1.0, dmg: 15, cat: 'bubble', shape: 'coin', behavior: 'aim', count: 3, tier: 1 },
  // —— 元素系 element（灼烧/暴击）—— 30 / 28 / 45 / 31.3 / 50 / 传说 82(AoE)
  fire:     { name: '烈焰吐息', desc: '喷射火球，附带灼烧', icon: '🔥', baseCd: 0.9, dmg: 27, cat: 'element', shape: 'fire', behavior: 'aim', burn: true, tier: 1 },
  ice:      { name: '寒冰棱晶', desc: '冰晶减速敌人', icon: '❄️', baseCd: 1.0, dmg: 14, cat: 'element', shape: 'ice', behavior: 'aim', count: 2, slow: true, tier: 1 },
  bolt:     { name: '雷霆闪电', desc: '闪电链跳跃攻击', icon: '🌩️', baseCd: 1.2, dmg: 18, cat: 'element', shape: 'bolt', behavior: 'aim', count: 3, chain: true, tier: 2 },
  meteor:   { name: '流星火雨', desc: '天降陨石范围爆炸', icon: '☄️', baseCd: 2.3, dmg: 72, cat: 'element', shape: 'fire', behavior: 'meteor', impact: 'meteor', tier: 2 },
  leaf:     { name: '荆棘叶刃', desc: '旋转飞叶割裂敌人', icon: '🍃', baseCd: 1.4, dmg: 14, cat: 'element', shape: 'leaf', behavior: 'ring', count: 5, tier: 3 },
  // —— 近战系 melee（护甲/生命）—— 36 / 30.9 / 50 / 31.1 / 32 / 传说 178
  claw:     { name: '龙爪撕裂', desc: '近身爪击，高频伤害', icon: '🐾', baseCd: 0.5, dmg: 18, cat: 'melee', shape: 'claw', behavior: 'melee', tier: 1 },
  bone:     { name: '骨矛投掷', desc: '投掷骨矛穿透一列敌人（穿透 5）', icon: '🦴', baseCd: 1.1, dmg: 34, cat: 'melee', shape: 'bone', behavior: 'aim', pierce: 5, tier: 1 },
  feather:  { name: '羽刃风暴', desc: '释放一圈锋利羽毛', icon: '🪶', baseCd: 1.5, dmg: 15, cat: 'melee', shape: 'feather', behavior: 'ring', count: 5, tier: 3 },
  star:     { name: '流星锤', desc: '重锤砸击并击退（穿透 4）', icon: '⭐', baseCd: 1.8, dmg: 56, cat: 'melee', shape: 'hammer', behavior: 'aim', pierce: 4, tier: 2 },
  orb:      { name: '魔能法球', desc: '缓慢强力的法球（穿透 2）', icon: '🔮', baseCd: 1.5, dmg: 24, cat: 'melee', shape: 'orb', behavior: 'aim', count: 2, pierce: 2, speed: 240, tier: 2 },
  // —— 召唤系 summon（拾取/经验）—— 30 / 44.4(环绕) / 28.6 / 28.3 / 40.3 / 传说 140
  heart:    { name: '爱心飞吻', desc: '自动追踪敌人的爱心', icon: '💗', baseCd: 0.7, dmg: 21, cat: 'summon', shape: 'heart', behavior: 'aim', homing: 3.2, tier: 1 },
  power:    { name: '星愿精灵', desc: '环绕的守护星，碰撞伤害', icon: '✨', baseCd: 0, dmg: 10, cat: 'summon', shape: 'star', behavior: 'orbit', count: 2, tier: 1 },
  halo:     { name: '圣光光环', desc: '周期性治疗并震伤周身', icon: '😇', baseCd: 2.8, dmg: 80, cat: 'summon', shape: 'star', behavior: 'nova', heal: 12, tier: 3 },
  bat:      { name: '暗影蝙蝠', desc: '召唤追踪敌人的暗影', icon: '🦇', baseCd: 1.2, dmg: 17, cat: 'summon', shape: 'bat', behavior: 'aim', count: 2, homing: 2.6, tier: 2 },
  drone:    { name: '机械蜂群', desc: '密集的机械针刺', icon: '🐝', baseCd: 0.62, dmg: 5, cat: 'summon', shape: 'droneNeedle', behavior: 'ring', count: 5, tier: 2 },
  // —— 奥妙系 unique（全能）—— 52.5 / 33.8 / 42.9 / 45 / 32 / 传说 200
  rainbow:  { name: '彩虹泡泡', desc: '七彩弹幕席卷全场', icon: '🌈', baseCd: 1.6, dmg: 14, cat: 'unique', shape: 'bubble', behavior: 'ring', count: 6, speed: 230, rainbow: true, tier: 2 },
  thunder:  { name: '雷神之锤', desc: '召唤强力落雷', icon: '⚡', baseCd: 2.6, dmg: 88, cat: 'unique', shape: 'bolt', behavior: 'meteor', impact: 'lightning', tier: 1 },
  blossom:  { name: '樱花飞舞', desc: '花瓣旋转扩散', icon: '🌸', baseCd: 1.4, dmg: 10, cat: 'unique', shape: 'petal', behavior: 'ring', count: 6, tier: 1 },
  galaxy:   { name: '银河漩涡', desc: '追踪的星系法球', icon: '🌌', baseCd: 1.0, dmg: 15, cat: 'unique', shape: 'orb', behavior: 'aim', count: 3, homing: 1.8, galaxy: true, tier: 2 },
  // 初始武器「奶霸之冠」：专属环形爆发星刃（8 枚星刃、穿透 2、DPS≈53），不再和圣光光环一样是 nova 治疗
  crown:    { name: '奶霸之冠', desc: '向四周爆发八枚星刃（穿透 2）', icon: '👑', baseCd: 3.0, dmg: 20, cat: 'unique', shape: 'star', behavior: 'ring', count: 8, pierce: 2, speed: 250, range: 380, tier: 3 },
  // 初始武器「涅槃圣羽」：奶凰专属，放射 10 枚圣光羽刃（穿透 2、带灼烧），与奶霸王冠区分
  phoenixWing: { name: '涅槃圣羽', desc: '放射十枚圣光羽刃（穿透 2 · 灼烧）', icon: '🕊️', baseCd: 2.6, dmg: 18, cat: 'unique', shape: 'feather', behavior: 'ring', count: 10, pierce: 2, burn: true, speed: 265, range: 400, tier: 3 },
  // —— 传说武器（tier 4，第 6 波结束后的商店解锁；武器栏满时可替换掉级别更低的武器）——
  // 传说专属：金色光环弹体 + 命中爆闪 + 闪电链；每持有一把全武器伤害 +18%、暴击 +5%（最多 3 把）
  // 满级觉醒：awaken 字段描述 Lv.6 的专属强化（见 updateWeapons / updateProjectiles）
  dragoncannon: { name: '龙息重炮', desc: '【传说】三连追踪龙焰重弹贯穿敌群（穿透 4）· 金环龙焰 + 闪电链 · 满级觉醒：龙焰击落敌方弹幕，命中引发爆炸', awakenDesc: '龙焰击落敌方弹幕，命中引发爆炸（半径 60，50% 伤害）', icon: '🐲', baseCd: 1.5, dmg: 60, cat: 'missile', shape: 'dragonfire', behavior: 'aim', count: 3, pierce: 4, homing: 2.2, speed: 400, range: 620, tier: 4, awaken: { antiShot: true, boomOnHit: 60 } },
  tsunami:  { name: '灭世海啸', desc: '【传说】十道巨浪席卷四周并减速（穿透 3）· 金环海啸 + 闪电链 · 满级觉醒：巨浪 14 道、减速持续翻倍', awakenDesc: '巨浪 10 → 14 道，减速持续时间翻倍（4 秒）', icon: '🌊', baseCd: 1.7, dmg: 26, cat: 'bubble', shape: 'wave', behavior: 'ring', count: 10, pierce: 3, slow: true, speed: 230, range: 400, tier: 4, awaken: { extraCount: 4, slowDur: 4 } },
  volcano:  { name: '熔岩天罚', desc: '【传说】天降熔岩巨坑范围爆炸并灼烧 · 金环天罚 + 闪电链 · 满级觉醒：周身熔岩圈持续灼烧', awakenDesc: '周身形成熔岩圈（半径 118），每 0.4 秒造成 35% 伤害并点燃', icon: '🌋', baseCd: 2.2, dmg: 180, cat: 'element', shape: 'fire', behavior: 'meteor', impact: 'lava', burn: true, range: 580, tier: 4, awaken: { lavaRing: true } },
  axe:      { name: '龙神裂天斧', desc: '【传说】六道巨斧风刃横扫前方（穿透 4）· 金环裂天 + 闪电链 · 满级觉醒：8 道巨斧且尺寸 +30%', awakenDesc: '风刃 6 → 8 道，尺寸 +30%', icon: '🪓', baseCd: 1.35, dmg: 40, cat: 'melee', shape: 'axe', behavior: 'fan', count: 6, pierce: 4, speed: 360, range: 520, tier: 4, awaken: { extraCount: 2, sizeMul: 1.3 } },
  kirin:    { name: '星界麒麟', desc: '【传说】四只追踪麒麟圣火撕咬敌人（穿透 2）· 金环圣火 + 闪电链 · 满级觉醒：撕咬附加 3.5 秒圣火灼烧', awakenDesc: '撕咬附加 3.5 秒圣火灼烧（每 0.4 秒跳 50% 弹体伤害）', icon: '🦄', baseCd: 1.2, dmg: 42, cat: 'summon', shape: 'kirin', behavior: 'aim', count: 4, pierce: 2, homing: 3.0, speed: 300, range: 600, tier: 4, awaken: { holyBurn: true } },
  genesis:  { name: '创世星环', desc: '【传说】十二枚创世星弹爆发席卷四周（穿透 2）· 金环星弹 + 闪电链 · 满级觉醒：每 12 秒创世新星清屏', awakenDesc: '每 12 秒创世新星清屏：清除全屏敌方弹幕 + 全场敌人受 60% 伤害', icon: '💫', baseCd: 1.8, dmg: 30, cat: 'unique', shape: 'star', behavior: 'ring', count: 12, pierce: 2, speed: 300, range: 420, tier: 4, awaken: { genesisNova: true } },
  // —— 传说扩充（每系 4 把，共 24 把；攻击方式覆盖回旋/光束/弹跳/符文/漩涡/月斩/炮台等）——
  sunwheel:     { name: '烈阳轮刃', desc: '【传说】四枚烈阳轮刃飞出后折返，去返两段切割（穿透 3）· 金环轮刃 + 闪电链 · 满级觉醒：轮刃 6 枚且附带灼烧', awakenDesc: '轮刃 4 → 6 枚，命中附带灼烧', icon: '🔆', baseCd: 1.25, dmg: 42, cat: 'missile', shape: 'sunwheel', behavior: 'boomerang', count: 4, pierce: 3, speed: 380, range: 520, tier: 4, awaken: { extraCount: 2, burnAll: true } },
  cometlance:   { name: '彗星贯枪', desc: '【传说】射出贯穿直线彗星光枪，命中路径上全部敌人 · 金环光束 + 闪电链 · 满级觉醒：光束加宽 60% 并引发星爆', awakenDesc: '光束宽度 +60%，命中引发半径 70 星爆（50% 伤害）', icon: '🗡️', baseCd: 1.5, dmg: 150, cat: 'missile', shape: 'javelin', behavior: 'beam', beamWidth: 34, speed: 0, range: 620, tier: 4, awaken: { widthMul: 1.6, boomOnHit: 70 } },
  bouncestar:   { name: '流星星矢', desc: '【传说】三枚流星星矢在边界与障碍间弹跳（穿透 3）· 金环星矢 + 闪电链 · 满级觉醒：弹跳 +4、弹数 +1、穿透 +1', awakenDesc: '弹跳次数 +4（共 8 次）、弹数 +1、穿透 +1', icon: '🌠', baseCd: 1.2, dmg: 40, cat: 'missile', shape: 'arrow', behavior: 'ricochet', count: 3, pierce: 3, wallBounce: 4, speed: 360, range: 520, tier: 4, awaken: { wallBounceAdd: 4, extraCount: 1, pierceAdd: 1 } },
  maelstrom:    { name: '深海漩涡', desc: '【传说】召来深海漩涡吸附并持续撕裂范围内敌人 · 金环漩涡 + 闪电链 · 满级觉醒：半径 +40%、持续 +1.5 秒，消散时海爆', awakenDesc: '漩涡半径 +40%、持续 +1.5 秒，消散时引发半径 150 海爆（80% 伤害）', icon: '🕳️', baseCd: 2.0, dmg: 170, cat: 'bubble', shape: 'bubble', behavior: 'vortex', vortexR: 105, vortexDur: 3.2, vortexTick: 0.25, vortexPull: 140, range: 480, tier: 4, awaken: { vortexRadiusMul: 1.4, vortexDurAdd: 1.5, vortexBoom: true } },
  tidebell:     { name: '潮汐圣铃', desc: '【传说】摇响圣铃释放潮汐冲击波，震伤并击退四周敌人 · 金环潮汐 + 闪电链 · 满级觉醒：范围 +25% 并附加减速', awakenDesc: '潮汐范围 +25%，命中附加 2.5 秒减速', icon: '🔔', baseCd: 2.0, dmg: 160, cat: 'bubble', shape: 'star', behavior: 'nova', radius: 190, kb: 230, range: 190, tier: 4, awaken: { radiusMul: 1.25, slow: true, slowDur: 2.5 } },
  bubblehunt:   { name: '寻梦泡影', desc: '【传说】四颗寻梦泡影自动追踪敌人并穿透（穿透 2）· 金环泡影 + 闪电链 · 满级觉醒：命中泡影爆裂', awakenDesc: '命中引发泡影爆裂（半径 55，50% 伤害）', icon: '🫧', baseCd: 1.1, dmg: 34, cat: 'bubble', shape: 'bubble', behavior: 'aim', count: 4, pierce: 2, homing: 2.6, speed: 300, range: 580, tier: 4, awaken: { boomOnHit: 55 } },
  blizzard:     { name: '永冬暴雪', desc: '【传说】召来暴风雪，多道冰锥从天而降并减速 · 金环风雪 + 闪电链 · 满级觉醒：冰锥 +3 道且减速翻倍', awakenDesc: '冰锥落点 +3 道，减速持续时间翻倍（4 秒）', icon: '🌨️', baseCd: 1.35, dmg: 32, cat: 'element', shape: 'ice', behavior: 'storm', impact: 'ice', count: 8, slow: true, speed: 240, range: 380, tier: 4, awaken: { extraCount: 3, slowDur: 4 } },
  thunderchain: { name: '天罚雷链', desc: '【传说】四道连锁天雷在敌群间跳跃传导（穿透 2 · 连锁）· 金环雷链 + 闪电链 · 满级觉醒：天雷 6 道并附带灼烧', awakenDesc: '天雷 4 → 6 道，命中附带灼烧', icon: '🌩️', baseCd: 1.2, dmg: 44, cat: 'element', shape: 'bolt', behavior: 'aim', count: 4, pierce: 2, chain: true, speed: 460, range: 560, tier: 4, awaken: { extraCount: 2, burnAll: true } },
  runefire:     { name: '炎爆符文', desc: '【传说】布下四枚炎爆符文，敌人靠近或 1.2 秒后引爆（范围灼烧）· 金环符文 + 闪电链 · 满级觉醒：符文 6 枚、爆炸范围 +30%', awakenDesc: '符文 4 → 6 枚，爆炸范围 +30%', icon: '🧨', baseCd: 1.8, dmg: 70, cat: 'element', shape: 'rune', behavior: 'mine', count: 4, fuse: 1.2, blastR: 90, burn: true, range: 480, tier: 4, awaken: { extraCount: 2, mineRadiusMul: 1.3 } },
  whirlblade:   { name: '旋风巨刃', desc: '【传说】四把旋风巨刃环绕周身切割并击退敌人 · 金环巨刃 + 闪电链 · 满级觉醒：巨刃 6 把且轨道扩大', awakenDesc: '巨刃 4 → 6 把，轨道半径 +20%', icon: '🌀', baseCd: 0, dmg: 18, count: 4, cat: 'melee', shape: 'axe', behavior: 'orbit', orbitBase: 4, kb: 170, range: 96, tier: 4, awaken: { orbitAdd: 2, orbitRadiusMul: 1.2 } },
  dragonfang:   { name: '龙牙月斩', desc: '【传说】斩出巨型龙牙月牙剑气，贯穿前方敌群（穿透 6）· 金环剑气 + 闪电链 · 满级觉醒：双月斩且尺寸 +30%', awakenDesc: '剑气 1 → 2 道，尺寸 +30%', icon: '🦷', baseCd: 1.8, dmg: 190, cat: 'melee', shape: 'crescent', behavior: 'slash', count: 1, pierce: 6, speed: 420, range: 520, grow: 0.8, tier: 4, awaken: { extraCount: 1, sizeMul: 1.3, growAdd: 0.2 } },
  titanstomp:   { name: '泰坦震击', desc: '【传说】泰坦之力震地，冲击波重创并击退四周敌人 · 金环震波 + 闪电链 · 满级觉醒：范围 +25% 且冷却 -25%', awakenDesc: '震地范围 +25%，冷却缩短 25%', icon: '💥', baseCd: 2.4, dmg: 200, cat: 'melee', shape: 'star', behavior: 'nova', radius: 170, kb: 290, range: 170, tier: 4, awaken: { radiusMul: 1.25, cdMul: 0.75 } },
  sentinel:     { name: '守望机灵', desc: '【传说】召唤环绕的守望机灵自动索敌射击 · 金环炮火 + 闪电链 · 满级觉醒：机灵 2 只且射速 +30%', awakenDesc: '机灵 1 → 2 只，射速 +30%', icon: '🤖', baseCd: 0.9, dmg: 80, cat: 'summon', shape: 'droneNeedle', behavior: 'turret', turretCount: 1, turretShape: 'droneNeedle', range: 460, tier: 4, awaken: { turretAdd: 1, turretRateMul: 1.3 } },
  spiritgate:   { name: '灵界之门', desc: '【传说】开启灵界之门吸引并灼烧范围内敌人 · 金环灵界 + 闪电链 · 满级觉醒：同时存在 2 道灵界之门且半径 +25%', awakenDesc: '同时存在 2 道灵界之门，半径 +25%', icon: '💠', baseCd: 2.0, dmg: 170, cat: 'summon', shape: 'orb', behavior: 'vortex', vortexR: 110, vortexDur: 3.0, vortexTick: 0.25, vortexPull: 120, burn: true, range: 480, tier: 4, awaken: { vortexMaxAdd: 1, vortexRadiusMul: 1.25 } },
  crowswarm:    { name: '渡鸦夜行', desc: '【传说】唤来渡鸦群俯冲啄击敌群 · 金环渡鸦 + 闪电链 · 满级觉醒：渡鸦 +4 只且落点范围 +25%', awakenDesc: '渡鸦 +4 只，落点范围 +25%', icon: '🐦', baseCd: 1.4, dmg: 36, cat: 'summon', shape: 'raven', behavior: 'storm', impact: 'raven', count: 7, speed: 240, range: 380, tier: 4, awaken: { extraCount: 4, radiusMul: 1.25 } },
  chronobeam:   { name: '时空裁决', desc: '【传说】射出贯穿时空的裁决光束并减速敌人 · 金环光束 + 闪电链 · 满级觉醒：光束加宽 60% 且减速延长至 4 秒', awakenDesc: '光束宽度 +60%，减速延长至 4 秒', icon: '⏳', baseCd: 1.6, dmg: 160, cat: 'unique', shape: 'bolt', behavior: 'beam', beamWidth: 40, slow: true, speed: 0, range: 620, tier: 4, awaken: { widthMul: 1.6, slowDur: 4 } },
  starburst:    { name: '星爆超新星', desc: '【传说】引爆超新星震伤周围敌人 · 金环星爆 + 闪电链 · 满级觉醒：范围 +25% 并清除范围内敌方弹幕', awakenDesc: '超新星范围 +25%，并清除范围内敌方弹幕', icon: '🌟', baseCd: 2.1, dmg: 190, cat: 'unique', shape: 'star', behavior: 'nova', radius: 200, range: 200, tier: 4, awaken: { radiusMul: 1.25, clearShots: true } },
  oracle:       { name: '命运轮盘', desc: '【传说】三枚命运金轮来回切割，去返各造成伤害（穿透 4）· 金环金轮 + 闪电链 · 满级觉醒：金轮 5 枚且返程伤害翻倍', awakenDesc: '金轮 3 → 5 枚，返程伤害翻倍', icon: '🎡', baseCd: 1.2, dmg: 60, cat: 'unique', shape: 'sunwheel', behavior: 'boomerang', count: 3, pierce: 4, speed: 350, range: 500, tier: 4, awaken: { extraCount: 2, returnDouble: true } },
  // —— 扩展武器（新增 6 把，每系 1 把：沿用原有行为/射程/定价规则，形状与弹道各有区分）——
  javelin:      { name: '雷霆标枪', desc: '高速双矛贯穿一列敌人（穿透 3）', icon: '🔱', baseCd: 0.9, dmg: 20, cat: 'missile', shape: 'javelin', behavior: 'aim', count: 2, pierce: 3, speed: 480, tier: 2 },
  coral:        { name: '珊瑚弹幕', desc: '扇形喷射泡沫弹幕', icon: '🪸', baseCd: 1.2, dmg: 13, cat: 'bubble', shape: 'bubble', behavior: 'fan', count: 4, speed: 280, tier: 2 },
  thunderstorm: { name: '雷云风暴', desc: '召来雷云，多道落雷从天劈下', icon: '⛈️', baseCd: 2.2, dmg: 15, cat: 'element', shape: 'bolt', behavior: 'storm', count: 7, tier: 3 },
  scythe:       { name: '收割镰刀', desc: '多把镰刀横扫近身敌人并击退', icon: '🌾', baseCd: 0.9, dmg: 32, cat: 'melee', shape: 'scythe', behavior: 'melee', tier: 2 },
  fairy:        { name: '花仙使者', desc: '两只追踪光灵连续出击', icon: '🧚', baseCd: 0.85, dmg: 17, cat: 'summon', shape: 'fairy', behavior: 'aim', count: 2, homing: 2.8, tier: 2 },
  starfall:     { name: '星陨天降', desc: '召唤星陨从天轰击敌群', icon: '🌠', baseCd: 2.0, dmg: 70, cat: 'unique', shape: 'star', behavior: 'meteor', impact: 'star', tier: 2 },
};

// ================= 传说融合武器（24 把传说两两配对 → 12 把融合神兵） =================
// 当配对的两把传说武器都升到 Lv.6（满级觉醒）时自动融合：两把被消耗、空出 1 个武器槽，
// 变为 1 把 Lv.6 的融合神兵（已是觉醒形态，附带周期「融合奥义」）。融合武器不进入商店 / 升级卡池。
const FUSION_DEFS = [
  // key, a/b = 配对的两把传说武器；ultimate = 每 cd 秒自动释放的融合奥义
  { key: 'fus_magma', a: 'dragoncannon', b: 'volcano', name: '熔龙灭世炮', icon: '🐉', cat: 'element', shape: 'dragonfire', behavior: 'aim', baseCd: 0.95, dmg: 95, count: 4, pierce: 5, homing: 2.4, speed: 430, range: 620, burn: true, boomOnHit: 70, antiShot: true,
    desc: '四连追踪龙焰重炮贯穿敌群，击落弹幕并引发熔爆；奥义·熔岩天降', awakenDesc: '融合奥义 · 熔岩天降：每 6.5 秒 8 颗熔岩陨石（260% 伤害 + 灼烧 + 击退）', ultimate: { type: 'meteorRain', cd: 6.5, n: 8, mul: 2.6, r: 130, kind: 'lava' } },
  { key: 'fus_iceage', a: 'tsunami', b: 'blizzard', name: '冰海天灾', icon: '🧊', cat: 'bubble', shape: 'wave', behavior: 'ring', baseCd: 1.3, dmg: 42, count: 14, pierce: 3, slow: true, slowDur: 4, speed: 245, range: 420,
    desc: '十四道冰海巨浪席卷四周并冻结减速；奥义·极地暴雪', awakenDesc: '融合奥义 · 极地暴雪：每 6.5 秒 10 道冰锥天降（240% 伤害 + 减速）', ultimate: { type: 'skyRain', cd: 6.5, n: 10, mul: 2.4, r: 118, kind: 'ice', slow: true } },
  { key: 'fus_dragonlord', a: 'axe', b: 'dragonfang', name: '龙皇断空斩', icon: '⚔️', cat: 'melee', shape: 'axe', behavior: 'fan', baseCd: 0.9, dmg: 60, count: 7, pierce: 6, speed: 420, range: 560, grow: 0.25,
    desc: '七道巨型裂天斧刃横扫前方并不断变大（穿透 6）；奥义·灭世刃轮', awakenDesc: '融合奥义 · 灭世刃轮：每 6 秒向四周甩出 18 道穿透巨刃（160% 伤害）', ultimate: { type: 'bladeStorm', cd: 6, n: 18, mul: 1.6, shape: 'axe', pierce: 6, speed: 440 } },
  { key: 'fus_spirit', a: 'kirin', b: 'crowswarm', name: '万灵夜行', icon: '🦅', cat: 'summon', shape: 'kirin', behavior: 'aim', baseCd: 0.8, dmg: 70, count: 5, pierce: 3, homing: 3.0, speed: 330, range: 620, burn: true,
    desc: '五只追踪麒麟圣火撕咬敌群；奥义·百鸦夜袭', awakenDesc: '融合奥义 · 百鸦夜袭：每 6.5 秒 10 只渡鸦俯冲（240% 伤害 + 灼烧）', ultimate: { type: 'skyRain', cd: 6.5, n: 10, mul: 2.4, r: 112, kind: 'raven', burn: true } },
  { key: 'fus_cosmos', a: 'genesis', b: 'starburst', name: '宇宙创生', icon: '🌌', cat: 'unique', shape: 'star', behavior: 'ring', baseCd: 1.4, dmg: 46, count: 16, pierce: 2, speed: 310, range: 440,
    desc: '十六枚创世星弹席卷全场；奥义·超新星清屏', awakenDesc: '融合奥义 · 超新星清屏：每 7 秒清除全屏弹幕 + 两段 400% 全场伤害（半径 300，0.4 秒后第二段 + 击退）', ultimate: { type: 'superNova', cd: 7, mul: 4.0, r: 300, clearShots: true } },
  { key: 'fus_sunfire', a: 'sunwheel', b: 'runefire', name: '烈日炎轮', icon: '🔆', cat: 'missile', shape: 'sunwheel', behavior: 'boomerang', baseCd: 1.0, dmg: 70, count: 6, pierce: 4, speed: 400, range: 560, burn: true,
    desc: '六枚烈日轮刃飞出折返并点燃敌人（穿透 4）；奥义·连环炎爆', awakenDesc: '融合奥义 · 连环炎爆：每 6 秒在四周布下 12 枚炎爆符文（260% 伤害 + 灼烧）', ultimate: { type: 'mineField', cd: 6, n: 12, mul: 2.6, r: 110, burn: true } },
  { key: 'fus_abyss', a: 'maelstrom', b: 'tidebell', name: '深渊海啸', icon: '🐚', cat: 'bubble', shape: 'wave', behavior: 'vortex', baseCd: 1.8, dmg: 230, vortexR: 150, vortexDur: 4.2, vortexTick: 0.25, vortexPull: 165, slow: true, range: 480,
    desc: '掀起巨型深渊漩涡吞噬并减速范围内敌人；奥义·海神震怒', awakenDesc: '融合奥义 · 海神震怒：每 7 秒引爆半径 280 深海冲击（360% 伤害 + 减速 + 击退，0.4 秒后余波 70%）', ultimate: { type: 'superNova', cd: 7, mul: 3.6, r: 280, slow: true } },
  { key: 'fus_thunderbubble', a: 'bubblehunt', b: 'thunderchain', name: '雷鸣泡影', icon: '🧿', cat: 'bubble', shape: 'bubble', behavior: 'aim', baseCd: 0.75, dmg: 62, count: 6, pierce: 3, homing: 2.8, speed: 360, range: 580, chain: true, boomOnHit: 55,
    desc: '六颗连锁追踪泡影在敌群间弹跳并爆裂；奥义·万雷天降', awakenDesc: '融合奥义 · 万雷天降：每 6.5 秒 10 道连锁天雷劈落（250% 伤害 + 连锁）', ultimate: { type: 'skyRain', cd: 6.5, n: 10, mul: 2.5, r: 115, kind: 'lightning' } },
  { key: 'fus_bladespirit', a: 'whirlblade', b: 'sentinel', name: '刃灵风暴', icon: '🌪️', cat: 'melee', shape: 'axe', behavior: 'orbit', orbitBase: 6, baseCd: 0, dmg: 34, count: 6, kb: 170, range: 112,
    desc: '六把巨刃环绕周身绞杀敌人；奥义·刃轮风暴', awakenDesc: '融合奥义 · 刃轮风暴：每 5.5 秒向四周甩出 18 枚穿透金轮（150% 伤害）', ultimate: { type: 'bladeStorm', cd: 5.5, n: 18, mul: 1.5, shape: 'sunwheel', pierce: 5, speed: 430 } },
  { key: 'fus_titanrealm', a: 'titanstomp', b: 'spiritgate', name: '泰坦神域', icon: '🏔️', cat: 'melee', shape: 'star', behavior: 'nova', baseCd: 1.6, dmg: 320, radius: 220, kb: 300, burn: true, clearShots: true, range: 220,
    desc: '泰坦震地冲击波横扫四周，清除弹幕并点燃敌人；奥义·双灵界之门', awakenDesc: '融合奥义 · 三重灵界之门：每 6.5 秒开启 3 道巨型灵界漩涡（190% 持续伤害 + 强力吸附）', ultimate: { type: 'vortexGate', cd: 6.5, n: 3, mul: 1.9, r: 165, dur: 4.0, pull: 230 } },
  { key: 'fus_timespace', a: 'chronobeam', b: 'bouncestar', name: '时空星轨', icon: '🪐', cat: 'unique', shape: 'bolt', behavior: 'beam', baseCd: 1.1, dmg: 230, beamWidth: 56, slow: true, slowDur: 4, range: 620,
    desc: '巨型时空光束贯穿全场并大幅减速敌人；奥义·星轨回旋', awakenDesc: '融合奥义 · 星轨回旋：每 5.5 秒向四周甩出 12 枚回旋星矢（160% 伤害，往返各命中一次）', ultimate: { type: 'boomerangRing', cd: 5.5, n: 12, mul: 1.6, pierce: 5, shape: 'arrow', range: 520, speed: 440 } },
  { key: 'fus_oracle', a: 'cometlance', b: 'oracle', name: '命运贯星', icon: '🎰', cat: 'missile', shape: 'sunwheel', behavior: 'boomerang', baseCd: 0.95, dmg: 78, count: 5, pierce: 6, speed: 380, range: 580,
    desc: '五枚命运金轮来回切割全场（穿透 6）；奥义·十字贯星', awakenDesc: '融合奥义 · 十字贯星：每 6 秒射出 6 道穿透光束（300% 伤害 + 击退）', ultimate: { type: 'beamCross', cd: 6, n: 6, mul: 3.0, width: 58 } },
];
const FUSION_BY_PAIR = {}; // 'a+b' -> 融合武器 def
for (const f of FUSION_DEFS) {
  const pa = WEAPONS[f.a], pb = WEAPONS[f.b];
  const ultName = (f.awakenDesc || '').split('：')[0].replace(/^融合奥义\s*·\s*/, '') || '融合奥义';
  const fDesc = (f.pierce || 1) > 1 && !f.desc.includes('穿透') ? `${f.desc}（穿透 ${f.pierce}）` : f.desc;
  const full = { ...f, tier: 4, fusion: true, fusionKeys: [f.a, f.b], ultName, desc: `【传说融合】${pa.name} + ${pb.name}：${fDesc}`, awakenDesc: f.awakenDesc };
  WEAPONS[f.key] = full;
  FUSION_BY_PAIR[f.a + '+' + f.b] = full;
  FUSION_BY_PAIR[f.b + '+' + f.a] = full;
}
// 全部传说武器 key（24 把非融合 + 12 把融合 = 36 把 tier 4）
const LEGEND_KEYS = Object.keys(WEAPONS).filter(k => weaponTier(WEAPONS[k]) === 4 && !WEAPONS[k].fusion);

// 武器射程（IMPL-FIX-05 追加 / IMPL-FIX-07 放宽）：任何武器不再全屏打击，超出射程 / 飞行距离即消失或无法锁定
// 瞄准/扇形/环形/陨石按攻击距离；近战/光环/环绕本身就是近身范围（由各自半径公式控制）
// IMPL-FIX-07：中后期怪群更密，射程整体上调约 15–20%（aim 520→600 / fan 420→500 / ring 300→360 / meteor 480→560），上限仍 ≤620 不全屏
const RANGE_BY_BEHAVIOR = { aim: 600, fan: 500, ring: 360, storm: 360, meteor: 560, melee: 96, nova: 170, orbit: 96, boomerang: 540, beam: 620, ricochet: 520, mine: 460, vortex: 480, turret: 460, slash: 520 };
const weaponRange = (def) => def.range || RANGE_BY_BEHAVIOR[def.behavior] || 480;

// 标称 DPS 估算（用于商店定价）：dmg × count / cd；环绕按 0.45s 命中节奏
function weaponDps(def) {
  const count = def.count || 1;
  const cd = def.baseCd || (def.behavior === 'orbit' ? 0.45 : 1);
  return def.dmg * count / cd;
}
// ---------- 商店定价（随波次 + 主角等级上涨；曲线温和放缓，传说武器需持续投入才能升满） ----------
// 波次系数 = 1 + 0.14*(wave-1)；等级系数 = 1 + 0.10*(level-1)（Lv.15 约 2.40×，配合第 10 波波次系数 2.26 ≈ 5.4×）
// 新武器价 = round((20 + DPS*系数) * 波次系数 * 等级系数)：普通/稀有/史诗系数 0.55，传说武器 0.28
// 同名合成副本价 = 新武器价(wave, 当前等级 L) * (1 + 合成系数*(L-1))：普通 0.24（Lv5→6 为 1.96×），传说 0.10（Lv5→6 为 1.50×）
// 强化补给价 = round(basePrice * 波次系数 * 等级系数)；刷新费 = round((5 + 2*wave) * 等级系数 * 1.5^已刷次数)
const LEVEL_PRICE_K = 0.10;
const WAVE_PRICE_K = 0.14;
const MERGE_PRICE_K = 0.24;
const LEGEND_PRICE_K = 0.28;
const LEGEND_MERGE_K = 0.10;
const wavePriceMul = (waveNum = wave) => 1 + Math.max(0, waveNum - 1) * WAVE_PRICE_K;
const levelPriceMul = (level = P.level) => 1 + Math.max(0, level - 1) * LEVEL_PRICE_K;
function weaponPrice(key, waveNum = wave, level = 1, playerLevel = P.level) {
  const def = WEAPONS[key];
  if (!def) return 0;
  const wp = (waveNum == null ? wave : waveNum);
  const legend = weaponTier(def) === 4;
  const base = 20 + weaponDps(def) * (legend ? LEGEND_PRICE_K : 0.55);
  const mergeK = legend ? LEGEND_MERGE_K : MERGE_PRICE_K;
  return Math.round(base * wavePriceMul(wp) * levelPriceMul(playerLevel) * (1 + mergeK * Math.max(0, level - 1)));
}
const shopRefreshBaseCost = (waveNum = wave) => Math.round((5 + 2 * waveNum) * levelPriceMul(P.level));

// 武器类别与羁绊：同类 2/3/4/5 件分别触发四档加成（4 件取 3 件与 5 件之间约 60%）
const CATEGORIES = {
  missile: {
    name: '飞射系', icon: '🎯', color: '#ffd93d',
    bonus: { damage: 0.22 }, bonus3: { damage: 0.4 }, bonus4: { damage: 0.55 }, bonus5: { damage: 0.65 },
    desc: '全武器伤害提升',
  },
  bubble: {
    name: '泡泡系', icon: '🫧', color: '#6fd6ff',
    bonus: { fireRate: 0.2, pickup: 0.3 }, bonus3: { fireRate: 0.38, pickup: 0.55 }, bonus4: { fireRate: 0.51, pickup: 0.76 }, bonus5: { fireRate: 0.6, pickup: 0.9 },
    desc: '攻速与拾取提升',
  },
  element: {
    name: '元素系', icon: '🔥', color: '#ff7a5c',
    bonus: { damage: 0.18, crit: 0.1 }, bonus3: { damage: 0.32, crit: 0.2 }, bonus4: { damage: 0.43, crit: 0.29 }, bonus5: { damage: 0.5, crit: 0.35 },
    desc: '伤害与暴击提升',
  },
  melee: {
    name: '近战系', icon: '⚔️', color: '#ff9f68',
    bonus: { armor: 4, maxHp: 30 }, bonus3: { armor: 8, maxHp: 70 }, bonus4: { armor: 12, maxHp: 106 }, bonus5: { armor: 14, maxHp: 130 },
    desc: '护甲与生命提升',
  },
  summon: {
    name: '召唤系', icon: '🐾', color: '#b79bff',
    bonus: { pickup: 0.35, maxHp: 20 }, bonus3: { pickup: 0.6, maxHp: 45 }, bonus4: { pickup: 0.84, maxHp: 68 }, bonus5: { pickup: 1.0, maxHp: 85 },
    desc: '拾取与最大生命提升',
  },
  unique: {
    name: '奥妙系', icon: '🌈', color: '#7ee0ff',
    bonus: { damage: 0.12, fireRate: 0.12, pickup: 0.2 }, bonus3: { damage: 0.22, fireRate: 0.22, pickup: 0.4 }, bonus4: { damage: 0.32, fireRate: 0.32, pickup: 0.58 }, bonus5: { damage: 0.38, fireRate: 0.38, pickup: 0.7 },
    desc: '全属性均衡提升',
  },
};
const MAX_WEAPONS = 6;
const BONUS_KEYS = ['damage', 'fireRate', 'pickup', 'crit', 'armor', 'maxHp'];
const emptyBonus = () => ({ damage: 0, fireRate: 0, pickup: 0, crit: 0, armor: 0, maxHp: 0 });
// 羁绊加成文案：{damage:0.18, crit:0.1} → 「伤害+18% 暴击+10%」（护甲 / 生命为固定值，不带百分号）
const BONUS_LABEL = { damage: '伤害', fireRate: '攻速', pickup: '拾取', crit: '暴击', armor: '护甲', maxHp: '生命' };
const BONUS_FLAT = { armor: true, maxHp: true };
function bonusText(b) {
  if (!b) return '';
  const out = [];
  for (const k of BONUS_KEYS) {
    const v = b[k] || 0;
    if (!v) continue;
    out.push(BONUS_FLAT[k] ? `${BONUS_LABEL[k]}+${Math.round(v)}` : `${BONUS_LABEL[k]}+${Math.round(v * 100)}%`);
  }
  return out.join(' ');
}
// 取某类别在指定档位（2/3/4/5 件）时的羁绊加成，与 computeSynergies 的取档规则保持一致
function catBonusForTier(catKey, tier) {
  const c = CATEGORIES[catKey];
  if (!c) return null;
  const src = tier >= 5 ? (c.bonus5 || c.bonus4 || c.bonus3 || c.bonus)
            : tier === 4 ? (c.bonus4 || c.bonus3 || c.bonus)
            : tier === 3 ? (c.bonus3 || c.bonus) : c.bonus;
  return src || null;
}
// 当前已拥有的某类别武器数量（实时统计，避免读到过期缓存）
function catOwnedCount(catKey) {
  let n = 0;
  for (const k in P.weapons) if (WEAPONS[k] && WEAPONS[k].cat === catKey) n++;
  return n;
}
// 计算当前激活的羁绊加成：同类 2/3/4/5 件四档
function computeSynergies() {
  const counts = {};
  for (const k in P.weapons) {
    const cat = WEAPONS[k]?.cat;
    if (cat) counts[cat] = (counts[cat] || 0) + 1;
  }
  const bonus = emptyBonus();
  const active = [];
  for (const cat in CATEGORIES) {
    const n = counts[cat] || 0;
    if (n >= 2) {
      const c = CATEGORIES[cat];
      const tier = n >= 5 ? 5 : n >= 4 ? 4 : n >= 3 ? 3 : 2;
      const src = tier === 5 ? (c.bonus5 || c.bonus4 || c.bonus3 || c.bonus)
                : tier === 4 ? (c.bonus4 || c.bonus3 || c.bonus)
                : tier === 3 ? (c.bonus3 || c.bonus) : c.bonus;
      for (const k of BONUS_KEYS) bonus[k] += (src[k] || 0);
      active.push({ ...c, count: n, tier, activeBonus: src });
    }
  }
  return { bonus, active, counts };
}
// 当前生效的属性（基础 × 羁绊加成 × 狂暴 buff × 前期伤害补正）
// 礼物「⚡ 狂暴」：拾取后 8 秒内伤害 ×1.25（再拾取刷新持续时间）
const RAGE_DURATION = 8, RAGE_MUL = 1.25;
let rageT = 0;
// 前期伤害 / 攻速补正（IMPL-FIX-06）：解决开局几发子弹打不死小怪、手感憋屈的问题。
// 第 1 波：全武器伤害 ×1.80、攻速 ×1.25；之后逐波线性衰减，第 6 波起伤害 / 攻速均 ×1.00（中后期节奏不变）：
//   波次   1      2      3      4      5      6+
//   伤害  1.80   1.64   1.48   1.32   1.16   1.00
//   攻速  1.25   1.20   1.15   1.10   1.05   1.00
const EARLY_DMG_MAX = 0.8, EARLY_RATE_MAX = 0.25, EARLY_WAVES = 5;
const earlyDecay = (w = wave) => Math.max(0, 1 - Math.max(0, w - 1) / EARLY_WAVES);
const earlyDmgMul = (w = wave) => 1 + EARLY_DMG_MAX * earlyDecay(w);
const earlyRateMul = (w = wave) => 1 + EARLY_RATE_MAX * earlyDecay(w);
// 中后期伤害补正（IMPL-FIX-07）：怪群数量与血量在中后期指数成长，单靠武器等级 / 补给跟不上 → 第 7 波起每波全武器伤害 +12%
//   波次   1–6   7     8     9     10    12    15    20
//   伤害  1.00  1.12  1.24  1.36  1.48  1.72  2.08  2.68（线性，无上限）
// 与前期补正一样乘进 dmgMul()，武器、角色技能、灼烧、狂暴、建筑爆炸全部受益；范围类半径另见 updateWeapons
const LATE_DMG_STEP = 0.12, LATE_DMG_FROM = 6;
const lateDmgMul = (w = wave) => 1 + LATE_DMG_STEP * Math.max(0, w - LATE_DMG_FROM);
// 传说武器：每持有一把，全武器伤害 +18%、暴击率 +5%（最多计 3 把），
// 且所有传说弹体附带金色光环与一次闪电链——与普通武器拉开质的差距。
const legendaryCount = () => Object.keys(P.weapons || {}).filter(k => weaponTier(WEAPONS[k]) === 4).length;
const legendaryStacks = () => Math.min(3, legendaryCount());
// 传说武器满级觉醒：Lv.6 时激活专属特效（见 updateWeapons / updateProjectiles / updateShield）
const isAwakened = (key) => { const w = P.weapons && P.weapons[key]; return !!w && w.level >= 6 && weaponTier(WEAPONS[key]) === 4; };
// 金币淬炼（后期金币出口）：商店内每花 20💎 → +1% 全伤害，无上限
const COIN_TEMPER_COST = 2000;
const COIN_TEMPER_STEP = 0.01;
const coinTemperMul = () => 1 + (P.coinTemper || 0) * COIN_TEMPER_STEP;
const dmgMul = () => P.damage * (1 + (synergyCache.bonus.damage || 0)) * (1 + legendaryStacks() * 0.18) * coinTemperMul() * (rageT > 0 ? RAGE_MUL : 1) * earlyDmgMul() * lateDmgMul();
const rateMul = () => P.fireRate * (1 + (synergyCache.bonus.fireRate || 0)) * earlyRateMul() * featurePlayerRateMul();
// 暴击率封顶 60%（合理上限）：避免冠军 25% + 元素羁绊 35% + 传说 15% + 致命一击叠加到接近必暴，
// 导致伤害期望失控；致命一击每次 +6%、最多 3 次（见 CRIT_PICK_CAP）。
const CRIT_CAP = 0.5;
const critChance = () => Math.min(CRIT_CAP, perkState.crit + (synergyCache.bonus.crit || 0) + legendaryStacks() * 0.05);
const armorTotal = () => P.armor + (synergyCache.bonus.armor || 0);
const maxHpTotal = () => Math.round((P.maxHp + (synergyCache.bonus.maxHp || 0)) * (1 + (P.mods?.maxHpBonus || 0) * 0.08));
// 回血规则（IMPL-FIX-05）：彻底取消持续自动回血；只有升级卡、角色/武器技能、道具（爱心/礼物/药膏）才能回血
const regenTotal = () => 0;
// 商店武器卡上的「同类型收益」提示：
//   新武器卡 → 买下后该类别会变成几件、对应哪一档羁绊收益（例如「同类2→3件 · 伤害+32% 暴击+20%」）
//   合成卡   → 件数不变，显示该类别当前档位的收益
//   满阶     → 显示 5 件满阶收益
function shopSynergyPreview(catKey, isMerge) {
  const c = CATEGORIES[catKey];
  if (!c) return null;
  const n = catOwnedCount(catKey);
  let head, shortHead, tier;
  if (isMerge) {
    tier = n >= 5 ? 5 : n >= 4 ? 4 : n >= 3 ? 3 : n >= 2 ? 2 : 0;
    head = `同类${n}件`;
    shortHead = tier >= 2 ? `${n}件` : '2件起';
  } else {
    const target = Math.min(5, n + 1);
    tier = target;
    head = n === 0 ? '同类2件起' : n >= 5 ? '同类5件满阶' : `同类${n}→${target}件`;
    shortHead = n === 0 ? '2件起' : n >= 5 ? '满阶' : `${n}→${target}件`;
  }
  const bonus = tier >= 2 ? (catBonusForTier(catKey, tier) || c.bonus) : c.bonus;
  const bt = bonusText(bonus);
  const firstKey = BONUS_KEYS.find(k => (bonus[k] || 0) > 0);
  const primary = firstKey
    ? (BONUS_FLAT[firstKey] ? `${BONUS_LABEL[firstKey]}+${Math.round(bonus[firstKey])}` : `${BONUS_LABEL[firstKey]}+${Math.round(bonus[firstKey] * 100)}%`)
    : '';
  // 合成卡不会增加件数 → 未满 2 件时提示「2 件起」门槛；新武器卡显示买下后会到的档位
  const full = isMerge ? (tier >= 2 ? `${head} · ${bt}` : `${head} · 2件起 ${bt}`) : `${head} · ${bt}`;
  const short = `${shortHead}${primary}`; // 窄屏精简行：不加空格，390 宽卡片一行放得下
  const title = `${c.name}：${c.desc}｜${full}`;
  return { full, short, title, color: c.color, count: n, tier };
}
// 当前某类别已激活的羁绊文案（用于 HUD 槽位提示）：例「3 件 伤害+32% 暴击+20%」
function activeCatBonusText(catKey) {
  const c = CATEGORIES[catKey];
  if (!c) return '';
  const n = catOwnedCount(catKey);
  const tier = n >= 5 ? 5 : n >= 4 ? 4 : n >= 3 ? 3 : n >= 2 ? 2 : 0;
  if (!tier) return `2 件起 ${bonusText(c.bonus)}`;
  return `${n} 件 ${bonusText(catBonusForTier(catKey, tier))}`;
}
let synergyCache = { bonus: emptyBonus(), active: [], counts: {} };
function refreshSynergy() {
  synergyCache = computeSynergies();
  renderSynergyHUD();
}

// 游戏状态
let app, world, bgLayer, groundLayer, landmarkLayer, fxLayer, obstacleLayer, structLayer, entityLayer, uiLayer;
let playerSprite, camX = 0, camY = 0, shake = 0;
let enemies = [], projectiles = [], orbs = [], effects = [], dmgTexts = [], pickups = [], structures = [], obstacles = [], landmarks = [], shockwaves = [];
let keys = {};
let state = 'menu'; // menu | select | playing | levelup | shop | paused | dying | revive | gameover

// ---------- 诗句复活系统 ----------
// 死亡后进入「诗句挑战」：随机给出一句古诗的上句或下句，4 选 1 选出能对上的另一半即可复活。
export const REVIVE_MAX = 2;            // 每局复活次数
const REVIVE_TIME_LIMIT = 25;           // 答题倒计时（秒）
const REVIVE_MAX_WRONG = 2;             // 最多答错次数，超过则挑战失败
const REVIVE_HP_RATIO = 0.7;            // 复活后恢复的生命比例
const REVIVE_INVULN = 3;                // 复活后的无敌时间（秒）
const REVIVE_CLEAR_R = 260;             // 复活时清场的半径
let revivesLeft = REVIVE_MAX;
let reviveQuiz = null;                  // 当前题目 { poem, given, ask, answer, answerIndex, options }
let reviveWrong = 0;                    // 本题已答错次数
let reviveTime = 0;                     // 剩余时间（秒）
let reviveRerollLeft = 1;               // 「换一首」剩余次数
let reviveLastTitle = '';               // 上一题标题（避免连续重复）
let reviveResolved = false;             // 已判定（等待揭晓动画）

let wave = 1, waveTimer = 0, waveDuration = 26, spawnAcc = 0, kills = 0, elapsed = 0;
let coins = 0; // 商店货币：由拾取掉落物累积
let structureGenSeq = 0; // 建筑唯一 id（贯穿判定用）

// ---------- 敌人成长参数（IMPL-FIX-04 + 15 波「血月狂怒」） ----------
// 基础倍率（w1 = wave - 1，对所有波次生效）：
//   血量基础 hpMulBase(w)  = (1 + 0.24*w1) * 1.17^w1        → wave5≈3.67× / wave10≈12.98× / wave15≈39.3× / wave20≈109.8×
//   攻击基础 dmgMulBase(w) = 1 + 0.20*w1 + 0.010*w1²        → wave10≈3.61× / wave15≈5.76×
//   速度倍率 speedMul(w)   = min(2.0, 1 + 0.035*w1)         → wave10 1.315× / wave15 1.49×，上限 2.0×（第 30 波起）
// 血月狂怒（第 15 波起，怪物进入狂怒形态，实力大幅跃升；14 波及以前完全不变）：
//   surgeHpMul(w)  = w<15 ? 1 : 1.35 * 1.12^(w-15)         → w15 ×1.35 / w20 ×2.38 / w25 ×4.19
//   surgeDmgMul(w) = w<15 ? 1 : 1.30 + 0.08*(w-15)         → w15 ×1.30 / w20 ×1.70 / w25 ×2.10
//   实际 hpMul(w) = hpMulBase(w) * surgeHpMul(w)  → w15≈53.0× / w20≈261×（上限 NORMAL_HP_CAP 1200 / BOSS_HP_CAP 300 / MINI_HP_CAP 200）
//   实际 dmgMul(w) = dmgMulBase(w) * surgeDmgMul(w) → w15≈7.49× / w20≈14.3×
// 精英概率 eliteChance(w) = w<4 ? 0 : min(eliteCap(w), 0.10 + 0.02w)；eliteCap: w<15 → 0.30；w≥15 → min(0.45, 0.30+0.02*(w-14))（w15 0.32 / w20 0.42 / w22+ 0.45）
//   精英加成：hp×2.2 / dmg×1.5 / speed×1.15 / xp×3 / 半径×1.25
// 刷怪率 rate(w) = min(rateCap(w), 0.8 + 0.33w + 0.010w²)；rateCap: w<15 → 7.2；w≥15 → min(9.6, 7.2 + 0.35*(w-14))（w15 7.55 / w20 9.30 / w22+ 9.60）
//   存活上限 aliveCap(w) = w<15 ? 150 : min(200, 150 + 5*(w-14))（w15 155 / w20 180 / w24+ 200）
//   成组概率 batchChance(w) = w<8 ? 0 : min(w≥15 ? 0.45 : 0.30, 0.10 + 0.02*(w-8))
// 单次受击软上限（占玩家最大生命）：普通/精英 0.55、Boss 0.72；w≥15 起每波 +0.02（普通≤0.85 / Boss≤1.05）
//   即 w15 普通 0.57 / Boss 0.74 → w20 0.67 / 0.84 → w25 0.77 / 0.94：狂怒期伤害上限同步放开，攻击提升能真实打到身上
//   Boss：hp = 780 * hpMul(w)；dmg = 26 * (1 + max(0, w-5)*0.25) * surgeDmgMul(w)；冲刺/召唤/二阶段保留，Boss 波 36s
const SURGE_WAVE = 15;                       // 血月狂怒起始波次
const SURGE_HP = { first: 1.35, step: 1.12 };  // 血量：w15 ×1.35，之后每波 ×1.12
const SURGE_DMG = { first: 1.30, step: 0.08 }; // 攻击：w15 ×1.30，之后每波 +0.08
const ENEMY_HP_K = { lin: 0.24, exp: 1.17 };
const ENEMY_DMG_K = { lin: 0.20, quad: 0.010 };
const ENEMY_SPEED_K = { lin: 0.035, cap: 2.0 };
const ELITE = { minWave: 4, hp: 2.2, dmg: 1.5, speed: 1.15, xp: 3, r: 1.25, chanceBase: 0.10, chanceStep: 0.02, chanceCap: 0.30 };
const MAX_ALIVE_ENEMIES = 150;
const SPAWN_RATE_CAP = 7.2;
const DMG_SOFT_CAP = { normal: 0.55, boss: 0.72, normalMax: 0.85, bossMax: 1.05, step: 0.02 };
// 无限模式血量封顶：三个封顶值均大幅上调，保证有限 20 波及 25 波前不被截断，超后期也不会严重膨胀。
const BOSS_HP_CAP = 300;    // 死神/大 Boss 倍率上限
const MINI_HP_CAP = 200;    // 小 Boss（熔岩甲虫/霜骨巫妖/暗影蜂后）
const NORMAL_HP_CAP = 1200; // 普通怪/精英
const surgeHpMul = (w) => w < SURGE_WAVE ? 1 : SURGE_HP.first * Math.pow(SURGE_HP.step, w - SURGE_WAVE);
const surgeDmgMul = (w) => w < SURGE_WAVE ? 1 : SURGE_DMG.first + SURGE_DMG.step * (w - SURGE_WAVE);
const enemyHpMulBase = (w) => { const w1 = Math.max(0, w - 1); return (1 + ENEMY_HP_K.lin * w1) * Math.pow(ENEMY_HP_K.exp, w1); };
const enemyDmgMulBase = (w) => { const w1 = Math.max(0, w - 1); return 1 + ENEMY_DMG_K.lin * w1 + ENEMY_DMG_K.quad * w1 * w1; };
const enemyHpMul = (w) => enemyHpMulBase(w) * surgeHpMul(w);
const enemyDmgMul = (w) => enemyDmgMulBase(w) * surgeDmgMul(w);
const enemySpeedMul = (w) => Math.min(ENEMY_SPEED_K.cap, 1 + ENEMY_SPEED_K.lin * Math.max(0, w - 1));
const eliteCapFor = (w) => w < SURGE_WAVE ? ELITE.chanceCap : Math.min(0.45, ELITE.chanceCap + 0.02 * (w - SURGE_WAVE + 1));
const eliteChanceFor = (w) => w < ELITE.minWave ? 0 : Math.min(eliteCapFor(w), ELITE.chanceBase + ELITE.chanceStep * w);
const spawnRateCapFor = (w) => w < SURGE_WAVE ? SPAWN_RATE_CAP : Math.min(9.6, SPAWN_RATE_CAP + 0.35 * (w - SURGE_WAVE + 1));
const enemySpawnRate = (w) => Math.min(spawnRateCapFor(w), 0.8 + 0.33 * w + 0.010 * w * w);
const batchCapFor = (w) => w < SURGE_WAVE ? 0.30 : 0.45;
const enemyBatchChance = (w) => w < 8 ? 0 : Math.min(batchCapFor(w), 0.10 + 0.02 * (w - 8));
const aliveCapFor = (w) => w < SURGE_WAVE ? MAX_ALIVE_ENEMIES : Math.min(200, MAX_ALIVE_ENEMIES + 5 * (w - SURGE_WAVE + 1));
const dmgSoftCapFor = (w, boss = false) => {
  const base = boss ? DMG_SOFT_CAP.boss : DMG_SOFT_CAP.normal;
  if (w < SURGE_WAVE) return base;
  return Math.min(boss ? DMG_SOFT_CAP.bossMax : DMG_SOFT_CAP.normalMax, base + DMG_SOFT_CAP.step * (w - SURGE_WAVE + 1));
};
const isSurgeWave = (w = wave) => w >= SURGE_WAVE;

// ---------- 波次变异（每 5 波掷 1 个词缀，持续到下一次掷骰；第 1–4 波为新手期无词缀） ----------
//   狂潮：刷怪速度 ×1.5、金币收益 ×1.3 ｜ 猎手：精英出现率 +15% ｜ 宝箱雨：每波开始额外掉落 1 个怪物宝箱
const WAVE_MOD_PERIOD = 5;
const WAVE_MODS = {
  horde:  { id: 'horde',  name: '狂潮',   icon: '🌊', color: '#ff8a5c', desc: '刷怪速度 ×1.5 · 金币掉落 ×1.3', rateMul: 1.5, coinMul: 1.3 },
  hunter: { id: 'hunter', name: '猎手',   icon: '🏹', color: '#f0b6ff', desc: '精英出现率 +15%', eliteAdd: 0.15 },
  chest:  { id: 'chest',  name: '宝箱雨', icon: '🎁', color: '#ffd93d', desc: '每波开始额外掉落 1 个怪物宝箱', chestExtra: 1 },
};
const WAVE_MOD_IDS = Object.keys(WAVE_MODS);
let waveMod = null; // 当前生效的波次变异（null = 无）
const waveModRateMul = () => (waveMod && waveMod.rateMul) || 1;
const waveModCoinMul = () => (waveMod && waveMod.coinMul) || 1;
const waveModEliteAdd = () => (waveMod && waveMod.eliteAdd) || 0;
// 每 5 波（第 5/10/15… 波，即 Boss 波）掷一个新词缀，持续到下一个 5 波；不会连续掷到同一个
function rollWaveMod() {
  if (wave % WAVE_MOD_PERIOD !== 0) return waveMod;
  const pool = WAVE_MOD_IDS.filter(id => !waveMod || waveMod.id !== id);
  waveMod = WAVE_MODS[pool[Math.floor(rnd('wave') * pool.length)]];
  return waveMod;
}

// ---------- 地图主题（IMPL-FIX-05：每波切换风格，地面配色 + 装饰 + 障碍物都不同） ----------
// 每波按 themeOffset + (wave-1) 在 THEME_KEYS 里轮换，保证相邻两波风格必定不同；开局随机起点。
const THEMES = {
  grass: {
    name: '翡翠草原', emoji: '🌿',
    bg: 0x2a4232, checkerA: 0x28402f, checkerB: 0x2b4534, border: 0x14251a,
    speck: [0x3a6043, 0.35], blade: 0x3f6b4a, path: [0x35452f, 0.20],
    flowers: [0xd9c26b, 0xd9a3a3, 0xb9c7e8, 0xe8e3d0], rocks: [0x5c685c, 0x8a948a],
    water: { fill: 0x4aa8d8, deep: 0x2f7fb8, glow: 0xbfe9ff, bank: 0xd9c98f, kind: 'water' },
    obstacles: ['tree', 'pine', 'boulder'],
  },
  desert: {
    name: '黄金沙海', emoji: '🏜️',
    bg: 0x7a6238, checkerA: 0x755c34, checkerB: 0x80673c, border: 0x3d2f17,
    speck: [0xc9a86a, 0.32], blade: 0xb08c55, path: [0x866c3d, 0.16],
    flowers: [0xe8c98a, 0xd98a5c, 0xf2e3b8], rocks: [0x9c8358, 0xc4ab7c],
    water: { fill: 0x3fb5c9, deep: 0x2a8fa6, glow: 0xd8f6ff, bank: 0xe0cb96, kind: 'water' },
    obstacles: ['cactus', 'ruin', 'boulder'],
  },
  snow: {
    name: '霜风雪原', emoji: '❄️',
    bg: 0x4a5f72, checkerA: 0x44586a, checkerB: 0x50667a, border: 0x1f2c3a,
    speck: [0xdfefff, 0.45], blade: 0xbfd8ea, path: [0x52677b, 0.16],
    flowers: [0xffffff, 0xcfe8ff, 0xa8c8e8], rocks: [0x7b8c9c, 0xc0d2e0],
    water: { fill: 0x9bd8f0, deep: 0x6aaed6, glow: 0xf2fbff, bank: 0xdfeaf5, kind: 'ice' },
    obstacles: ['pine', 'iceSpire', 'boulder'],
  },
  volcano: {
    name: '熔岩炼狱', emoji: '🌋',
    bg: 0x2e2224, checkerA: 0x2a1f21, checkerB: 0x332629, border: 0x130c0d,
    speck: [0x4a3230, 0.55], blade: 0x6a3a2a, path: [0xff5722, 0.10],
    flowers: [0xff7a3d, 0xffb03a, 0xd94b2b], rocks: [0x4a4045, 0x6e5f62],
    water: { fill: 0xff7a2a, deep: 0xc23a12, glow: 0xffe066, bank: 0x4a3030, kind: 'lava' },
    obstacles: ['obsidian', 'ruin', 'crystal'],
  },
  mushroom: {
    name: '荧光菌林', emoji: '🍄',
    bg: 0x27333f, checkerA: 0x232e3a, checkerB: 0x2b3946, border: 0x101820,
    speck: [0x5fd6c8, 0.35], blade: 0x3f8f88, path: [0x31445a, 0.18],
    flowers: [0x7ef2d8, 0xc48bff, 0xffe066], rocks: [0x4b5f6e, 0x7d96a8],
    water: { fill: 0x43d6c4, deep: 0x1e9a90, glow: 0xc8fff4, bank: 0x3a4a52, kind: 'water' },
    obstacles: ['mushroom', 'tree', 'crystal'],
  },
};
const THEME_KEYS = Object.keys(THEMES);
let currentTheme = 'grass';
let themeOffset = 0;

// ---------- 后期「特色地图」（第 10 波起，非 Boss 波有概率刷新；按当波主题决定特色天气/地形） ----------
//   grass    狂风过境：玩家与怪物移速 +15%
//   desert   沙暴蔽日：能见度骤降（#fog-vignette 沙尘暗角遮罩压缩视野）
//   snow     冰封大地：冰封怪物，怪物移速 +25%
//   volcano  熔岩喷发：每 4.5 秒在玩家周围喷发 4 处岩浆（范围伤害 + 灼烧）
//   mushroom 孢子毒雾：毒孢子弥漫，玩家攻速 -15%
const FEATURE_MAP_FROM = 10;
const FEATURE_MAP_CHANCE = 0.40;
const FEATURE_MAPS = {
  grass:    { id: 'gale',      name: '狂风过境', emoji: '🌬️', color: '#7ee0ff', desc: '狂风呼啸：玩家与怪物移速 +15%', playerSpeedMul: 1.15, enemySpeedMul: 1.15 },
  desert:   { id: 'sandstorm', name: '沙暴蔽日', emoji: '🌪️', color: '#ffb347', desc: '能见度骤降：视野被沙尘暗角压缩', fog: true },
  snow:     { id: 'frozen',    name: '冰封大地', emoji: '🧊', color: '#8be8ff', desc: '冰封怪物：怪物移速 +25%', enemySpeedMul: 1.25 },
  volcano:  { id: 'eruption',  name: '熔岩喷发', emoji: '🌋', color: '#ff7a3d', desc: '每 4.5 秒在玩家周围喷发 4 处岩浆（范围伤害 + 灼烧）', lavaInterval: 4.5, lavaCount: 4 },
  mushroom: { id: 'spores',    name: '孢子毒雾', emoji: '🍄', color: '#c48bff', desc: '毒孢子弥漫：玩家攻速 -15%', playerRateMul: 0.85 },
};
let featureMap = null;         // 当前波激活的特色地图：{ ...FEATURE_MAPS[theme], theme }
let featureMapChance = FEATURE_MAP_CHANCE;
let featureT = 0;              // 熔岩喷发倒计时
let featureLavaBursts = 0;     // 本局岩浆喷发次数（调试/测试用）
const featureEnemySpeedMul = () => (featureMap && featureMap.enemySpeedMul) || 1;
const featurePlayerSpeedMul = () => (featureMap && featureMap.playerSpeedMul) || 1;
const featurePlayerRateMul = () => (featureMap && featureMap.playerRateMul) || 1;
function applyFeatureMapFx() {
  const fog = document.getElementById('fog-vignette');
  if (fog) fog.classList.toggle('show', !!(featureMap && featureMap.fog));
  // 立即同步 HUD 特色芯片（频繁切换 / 截图时无需等待下一帧 updateHUD）
  const chip = document.getElementById('feature-chip');
  if (chip) {
    const on = !!featureMap;
    chip.style.display = on ? '' : 'none';
    if (on) {
      chip.textContent = `${featureMap.emoji} ${featureMap.name}`;
      chip.style.color = featureMap.color;
      chip.style.borderColor = featureMap.color;
      chip.style.boxShadow = `0 0 10px ${featureMap.color}66`;
      chip.title = `特色地图 · ${THEMES[featureMap.theme]?.name || ''}：${featureMap.desc}`;
    }
  }
}
function clearFeatureMap() {
  featureMap = null; featureT = 0;
  applyFeatureMapFx();
}
// 每波开始（nextWave）掷骰：后期 + 非 Boss 波 + 概率命中 → 按当前主题激活特色地图
function rollFeatureMap() {
  featureMap = null; featureT = 0;
  if (wave >= FEATURE_MAP_FROM && wave % 5 !== 0 && rnd('wave') < featureMapChance) {
    const def = FEATURE_MAPS[currentTheme];
    if (def) { featureMap = { ...def, theme: currentTheme }; featureT = def.lavaInterval || 0; }
  }
  applyFeatureMapFx();
  return featureMap;
}
// 调试/测试用：按主题 key（desert/snow/...）或特色 id（sandstorm/frozen/...）强制开启；null/'none' 关闭
function setFeatureMap(key, t0) {
  if (!key || key === 'none') { clearFeatureMap(); return null; }
  const theme = FEATURE_MAPS[key] ? key : Object.keys(FEATURE_MAPS).find(k => FEATURE_MAPS[k].id === key);
  if (!theme) { clearFeatureMap(); return null; }
  if (theme !== currentTheme) applyTheme(theme);
  featureMap = { ...FEATURE_MAPS[theme], theme };
  featureT = t0 != null ? +t0 : (featureMap.lavaInterval || 0);
  applyFeatureMapFx();
  return featureMap;
}
// 熔岩喷发 hazard：每 lavaInterval 秒在玩家周围（70–300px）落 4 处岩浆
function updateFeatureMap(dt) {
  if (!featureMap || state !== 'playing') return;
  if (featureMap.lavaInterval) {
    featureT -= dt;
    if (featureT <= 0) {
      featureT = featureMap.lavaInterval;
      featureLavaBursts++;
      const cnt = featureMap.lavaCount || 4;
      const dmgBase = Math.max(8, maxHpTotal() * 0.06);
      for (let i = 0; i < cnt; i++) {
        const a = rand(0, Math.PI * 2), d = rand(70, 300);
        const lx = clamp(P.x + Math.cos(a) * d, 40, WORLD_W - 40), ly = clamp(P.y + Math.sin(a) * d, 40, WORLD_H - 40);
        spawnShockwave(lx, ly, 64, 0xff7a3d, 0.5);
        playFx('boom', lx, ly, { scale: 0.9, tint: 0xff7a3d });
        if (P.invuln <= 0 && !P.god && dist2(lx, ly, P.x, P.y) < 64 * 64) {
          hurtPlayer(dmgBase + wave * 1.2);
          P.burnT = Math.max(P.burnT || 0, 1.2);
        }
      }
      if (!reduceMotion) shake = Math.max(shake, 4);
    }
  }
}
function featureMapInfo() {
  return {
    from: FEATURE_MAP_FROM, chance: featureMapChance, bossSkip: true,
    active: featureMap ? {
      id: featureMap.id, name: featureMap.name, emoji: featureMap.emoji, theme: featureMap.theme, desc: featureMap.desc,
      fog: !!featureMap.fog, lavaInterval: featureMap.lavaInterval || 0,
      enemySpeedMul: featureMap.enemySpeedMul || 1, playerSpeedMul: featureMap.playerSpeedMul || 1, playerRateMul: featureMap.playerRateMul || 1,
    } : null,
    chip: (() => { const el = document.getElementById('feature-chip'); return el && getComputedStyle(el).display !== 'none' ? el.textContent : ''; })(),
    fogShow: (() => { const el = document.getElementById('fog-vignette'); return !!el && el.classList.contains('show'); })(),
    enemySpeedMul: featureEnemySpeedMul(), playerSpeedMul: featurePlayerSpeedMul(), playerRateMul: featurePlayerRateMul(),
    lavaBursts: featureLavaBursts,
    all: Object.keys(FEATURE_MAPS).map(k => ({ theme: k, id: FEATURE_MAPS[k].id, name: FEATURE_MAPS[k].name, desc: FEATURE_MAPS[k].desc, emoji: FEATURE_MAPS[k].emoji })),
  };
}

// ---------- 不可毁坏障碍物（IMPL-FIX-05：阻挡玩家/敌人移动；不可破坏） ----------
const OBSTACLE_TYPES = {
  tree:      { name: '大树',     r: 20 },
  pine:      { name: '松树',     r: 19 },
  boulder:   { name: '岩石',     r: 24 },
  cactus:    { name: '仙人掌',   r: 16 },
  ruin:      { name: '遗迹石柱', r: 17 },
  iceSpire:  { name: '冰晶柱',   r: 20 },
  obsidian:  { name: '黑曜石',   r: 24 },
  crystal:   { name: '晶簇',     r: 20 },
  mushroom:  { name: '大蘑菇',   r: 22 },
};
const OBSTACLE_MIN = 7, OBSTACLE_MAX = 11, OBSTACLE_PLAYER_GAP = 210, OBSTACLE_GAP = 76;

// ---------- 敌方弹药 ----------
let enemyShots = [];
const SHOT_R = { darkOrb: 11, rock: 11, fireball: 12, ice: 11 };

// ---------- 商店特殊技能（多重射击 / 弹射 / 贯通 / 反甲 / 吸血 / 不灭龙躯 / 圣盾） ----------
// 上限收敛（合理上限，避免叠满后数值失控）：多重 +3 / 弹射 4 次 / 贯通 +2 / 反甲 3 层 / 吸血 3 层 / 生命上限 3 层 / 圣盾 3 层
const MOD_CAP = { extraShots: 2, bounce: 2, pierceBonus: 1, reflect: 2, lifesteal: 2, maxHpBonus: 2, shield: 2 };
// 每层实际数值（商店文案 / 属性面板 / 战斗结算共用同一份常量）：反甲 20%、吸血 1%、生命上限 +8%
const MOD_PER = { reflect: 0.20, lifesteal: 0.01, maxHpBonus: 0.08 };

// ---------- 可破坏建筑与礼物（IMPL-FIX-04；2026-12-19 改为概率掉落 + 新增大宅/风车） ----------
// 每波开始在地图随机生成 10–14 个建筑（避开玩家 180px、彼此间距 ≥60px、不阻挡移动，只可被攻击破坏）。
// 被击毁时按 dropChance 掷骰：命中才掉落 drops 区间内数量的礼物盒（不是必然掉落）。
const STRUCT_TYPES = {
  crate:   { name: '木箱',   hp: 30,  r: 18, barY: -36, drops: [1, 1], dropChance: 0.60, weight: 32 },
  barrel:  { name: '木桶',   hp: 50,  r: 18, barY: -46, drops: [1, 2], dropChance: 0.70, weight: 26, boomR: 90, boomDmg: 25 },
  house:   { name: '小木屋', hp: 110, r: 28, barY: -54, drops: [2, 3], dropChance: 0.90, weight: 18 },
  totem:   { name: '图腾柱', hp: 70,  r: 16, barY: -50, drops: [1, 2], dropChance: 0.65, weight: 24 },
  // 大型可破坏建筑：每波 1–2 个（占用建筑名额、替换普通建筑类型）；血厚、掉率高、掉更多、摧毁时大爆炸
  manor:   { name: '大宅',   hp: 300, r: 50, barY: -94, drops: [2, 4], dropChance: 0.95, weight: 0, big: true },
  windmill:{ name: '风车',   hp: 180, r: 34, barY: -98, drops: [1, 3], dropChance: 0.85, weight: 0, big: true },
};
const STRUCT_MIN = 10, STRUCT_MAX = 14, STRUCT_PLAYER_GAP = 180, STRUCT_GAP = 60;
// 保底普通建筑类型（每波各 1 个）与大建筑池
const STRUCT_BASE_TYPES = ['crate', 'barrel', 'house', 'totem'];
// 每波大型可破坏建筑数量（从普通建筑池里替换出来）
const STRUCT_BIG_MIN = 1, STRUCT_BIG_MAX = 2;
const STRUCT_BIG_TYPES = ['manor', 'windmill'];

// ---------- 大型地标（每波随机刷：湖泊 1–2 个 + 喷泉 0–1 个；不可破坏地形，阻挡玩家与敌人） ----------
// 不进入 obstacles（保持普通障碍物 7–11 个不变），由 landmarks 独立管理并参与 resolveSolids。
const LANDMARK_TYPES = {
  lake:     { name: '湖泊', rMin: 112, rMax: 142, solid: true },
  fountain: { name: '喷泉', rMin: 32,  rMax: 36,  solid: true },
};
const LAKE_MIN = 1, LAKE_MAX = 2, FOUNTAIN_CHANCE = 0.75;
const LANDMARK_PLAYER_GAP = 230, LANDMARK_OBSTACLE_GAP = 46, LANDMARK_GAP = 60;
let landmarkSeq = 0;
const GIFT_MAGNET_R = 80, GIFT_PICKUP_R = 34, GIFT_LIFE = 30;
// 礼物奖励权重：金币 40% / 回血 20% / 经验 25% / 狂暴 15%
const GIFT_TABLE = [
  { kind: 'coin', weight: 40, icon: '💰', name: '金币' },
  { kind: 'heal', weight: 20, icon: '💚', name: '回血' },
  { kind: 'xp',   weight: 25, icon: '✨', name: '经验' },
  { kind: 'rage', weight: 15, icon: '⚡', name: '狂暴' },
];
let giftStats = { spawned: 0, picked: 0, coin: 0, heal: 0, xp: 0, rage: 0, coinTotal: 0, xpTotal: 0 };

// ---------- 怪物宝箱（击杀小 Boss 掉落 → 打开后武器升级抽奖动画） ----------
const CHEST_PICKUP_R = 46, CHEST_MAGNET_R = 96, CHEST_LIFE = 60;
const CHEST_GRACE = 8; // 小 Boss 死亡后最多等玩家 8 秒开宝箱，再结束本波进商店
let chestGrace = 0;
let chestOpen = false;      // 抽奖面板是否打开（打开时 state = 'chest'，战斗冻结）
let chestResult = null;     // 本次抽奖结果 { key, name, icon, before, after, rolled, gained, capped, jackpot }
let chestRollTimer = null;  // 滚动动画定时器

// ---------- 小怪极小概率掉落的特殊技能 ----------
const POWER_DROP_CHANCE = 0.008;        // 普通小怪 0.8%
const POWER_DROP_CHANCE_ELITE = 0.025;  // 精英小怪 2.5%（Boss / 小 Boss 不掉落）
const POWER_PICKUP_R = 30, POWER_MAGNET_R = 60, POWER_LIFE = 14;
const POWER_TABLE = [
  { kind: 'magnet', weight: 40, icon: '🌟', name: '吸星大法', desc: '5 秒内吸取全场经验球' },
  { kind: 'clear',  weight: 30, icon: '💥', name: '清屏一击', desc: '清除全场小怪与敌方弹幕' },
  { kind: 'shield', weight: 30, icon: '🛡️', name: '龙神庇护', desc: '5 秒无敌' },
];
let magnetT = 0; // 全场经验吸取剩余时间
let powerStats = { dropped: 0, magnet: 0, clear: 0, shield: 0 };
function rollPowerKind() {
  const total = POWER_TABLE.reduce((s, t) => s + t.weight, 0);
  let r = rnd('loot') * total;
  for (const t of POWER_TABLE) { if ((r -= t.weight) < 0) return t.kind; }
  return 'magnet';
}
function spawnPower(kind, x, y) {
  const pk = POWER_TABLE.some(t => t.kind === kind) ? kind : rollPowerKind();
  const tint = pk === 'magnet' ? 0x7ee0ff : pk === 'clear' ? 0xff7a5c : 0xffe066;
  const fx = playFx('star', x, y, { scale: 0.85, tint, tracked: false, loop: true });
  if (!fx) return null;
  powerStats.dropped++;
  pickups.push({ kind: 'power', powerKind: pk, x, y, sp: fx.sp, fx, t: 0, phase: rand(0, Math.PI * 2), picked: false });
  return pk;
}
function applyPowerUp(p) {
  const pk = p.powerKind;
  powerStats[pk] = (powerStats[pk] || 0) + 1;
  if (pk === 'magnet') {
    magnetT = 5; // 5 秒内吸取全场经验球（updateOrbs 里全局磁吸）
    showBanner('🌟 吸星大法！5 秒吸取全场经验');
    spawnDmgText('🌟 吸取全场经验 5s', P.x, P.y - 54, 0x7ee0ff, false, { noJitter: true, vy: -30 });
    playFx('star', P.x, P.y - 10, { scale: 1.2, tint: 0x7ee0ff });
    SFX.pickup();
  } else if (pk === 'clear') {
    // 清屏：清除全场普通敌人与敌方弹幕；Boss / 小 Boss 受到 15% 最大生命伤害
    for (const s of enemyShots) playFx('poof', s.x, s.y, { scale: 0.45, tint: 0xfff3b0 });
    clearEnemyShots();
    for (const e of enemies.slice()) {
      if (e.dead) continue;
      if (e.bossLike) damageEnemy(e, e.maxHp * 0.15, e.x, e.y);
      else damageEnemy(e, 1e9, e.x, e.y);
    }
    playFx('boom', P.x, P.y, { scale: 2.6, tint: 0xfff3b0 });
    playFx('star', P.x, P.y, { scale: 2.2, tint: 0xffd54a });
    if (!reduceMotion && !perfMode) shake = Math.max(shake, 14);
    showBanner('💥 清屏一击！');
    spawnDmgText('💥 清屏！', P.x, P.y - 54, 0xffd54a, false, { noJitter: true, vy: -30 });
    SFX.explode();
  } else if (pk === 'shield') {
    P.invuln = Math.max(P.invuln || 0, 5);
    showBanner('🛡️ 龙神庇护！5 秒无敌');
    spawnDmgText('🛡️ 无敌 5s', P.x, P.y - 54, 0xffe066, false, { noJitter: true, vy: -30 });
    playFx('star', P.x, P.y - 10, { scale: 1.2, tint: 0xffe066 });
    SFX.select(); SFX.pickup();
  }
  updateHUD();
}
function rollGiftKind() {
  const total = GIFT_TABLE.reduce((s, g) => s + g.weight, 0);
  let r = rnd('loot') * total;
  for (const g of GIFT_TABLE) { if ((r -= g.weight) < 0) return g.kind; }
  return 'coin';
}
function rollStructureType() {
  const total = STRUCT_BASE_TYPES.reduce((s, k) => s + STRUCT_TYPES[k].weight, 0);
  let r = rnd('map') * total;
  for (const k of STRUCT_BASE_TYPES) { if ((r -= STRUCT_TYPES[k].weight) < 0) return k; }
  return 'crate';
}
const randInt = (a, b, stream = 'visual') => a + Math.floor(rnd(stream) * (b - a + 1));
let fxTextures = {}; // 特效纹理集合
let charTextures = {}; // 9 只奶龙的纹理缓存
let orbitAngle = 0;
let bossAlive = false;
let pendingLevelUps = 0; // 一次拾取连升多级时排队
let currentChoices = [];
let hudTimer = 0;
let orbitTrackSeq = 0;

// ---------- 局数模式：有限 20 波（死神终战）/ 无限（每 20 波死神再现） ----------
export const LIMITED_WAVES = 20;
let gameMode = 'limited';       // 当前开局模式：limited | endless
let pendingMode = 'limited';    // 菜单/选角界面待开始的模式
let runComplete = false;        // 有限模式通关标记：阻止结算前再进商店

// 当前选中的角色与玩家自定义名字
let selectedChar = CHARACTERS[0];
let heroName = CHARACTERS[0].name;
// perk 相关运行时状态
let perkState = { sunrise: 0, sleepCd: 0, sleepActive: 0, crit: 0, critPicks: 0, phoenixUsed: false, dashT: 0, dashVx: 0, dashVy: 0, dashHit: null };

// 触屏摇杆
let touchActive = false;
const touchVec = { x: 0, y: 0 };

// 本地存档
const LS_BEST = 'nailong_bestWave';
const LS_CHAR = 'nailong_lastChar';
const LS_MODE = 'nailong_mode';
const LS_UNLOCK = 'nailong_unlocked'; // 解锁存档：{"boss":true,"phoenix":true,"frog":true,...}
const LS_SIDE_PROGRESS = 'nailong_sideProgress'; // 旁亲解锁进度：{"kills":n,"wave":n,"clears":n}（仅普通奶龙累计）
const LS_FUSION = 'nailong_fusionUnlocked'; // 融合图鉴存档：{"fus_magma":true,...}（融合成功过的组合永久解锁）
let bestWave = 1;
let fusionUnlocked = {};
// 剧情解锁：任一奶龙通关有限模式 → 解锁奶霸；奶霸通关 → 解锁奶凰（并播放团圆动画）
// 旁亲解锁：由「普通奶龙（不含奶霸/奶凰）」达成条件后解锁，进度见 sideProgress
let unlocked = { boss: false, phoenix: false, frog: false, frogkid: false, egg: false, mouse: false };
// 旁亲解锁进度按「具体角色」分别记录，避免一局游戏同时解锁多名旁亲
let sideProgress = { kills: {}, wave: {}, clears: {} };
const UNLOCK_HINT = {
  boss: '🔒 尚未解锁 —— 使用任一普通奶龙通关「有限 20 波」模式后解锁（掌门人奶霸将踏入深渊营救主母）',
  phoenix: '🔒 尚未解锁 —— 使用奶霸通关「有限 20 波」模式后解锁（救回迷失在怪物深渊的主母奶凰）',
  frog: '🔒 尚未解锁 —— 使用<b>干饭奶龙</b>单局击杀 60 名敌人后解锁（奶氏旁亲·大佬奶蛙）',
  frogkid: '🔒 尚未解锁 —— 使用<b>飞吻奶龙</b>单局打到第 6 波后解锁（奶氏旁亲·滑板小奶蛙）',
  egg: '🔒 尚未解锁 —— 使用<b>谢礼奶龙</b>单局击杀 120 名敌人后解锁（奶氏旁亲·魔法奶蛋）',
  mouse: '🔒 尚未解锁 —— 使用<b>郊游奶龙</b>通关「有限 20 波」模式后解锁（奶氏旁亲·外卖骑手奶团）',
};
// 旁亲解锁条件：每名旁亲绑定一只具体奶龙（hero），必须用不同角色分别达成，不会一局全解锁
// kind：kills（单局击杀）/ wave（单局波次）/ clears（通关次数）
const SIDE_UNLOCKS = [
  { id: 'frog',    hero: 'eat',     kind: 'kills',  need: 60 },
  { id: 'frogkid', hero: 'mua',     kind: 'wave',   need: 6 },
  { id: 'egg',     hero: 'thanks',  kind: 'kills',  need: 120 },
  { id: 'mouse',   hero: 'picnic',  kind: 'clears', need: 1 },
];
const isNormalChar = (c) => !!(c && !c.boss && !c.unlock); // 普通奶龙：非 Boss 且无解锁标记
const isCharLocked = (c) => !!(c && c.unlock && !unlocked[c.unlock]);

// ---------- DOM 引用 ----------
const $ = (s) => document.querySelector(s);
const dom = {};

// ---------- 初始化 ----------
async function boot() {
  app = new Application();
  // 画布跟随 90% 居中舞台（#stage）：窗口 resize 时 Pixi 的 ResizePlugin 自动重算
  await app.init({
    resizeTo: document.getElementById('stage') || window,
    background: 0x2a4232,
    antialias: true,
    resolution: Math.min(window.devicePixelRatio || 1, 2),
    autoDensity: true,
  });
  $('#game-root').appendChild(app.canvas);
  app.ticker.add(update);

  buildLayers();
  loadSave();
  await Promise.all([loadFX(), loadCharacters()]);
  initCharSelect();
  bindUI();
  bindModePicker();
  bindKeys();
  initJoystick();
  updateBestRecord();
  $('#loading').style.display = 'none';

  // 仅本机调试用途：localhost + ?debug=1 时暴露内部接口，正常游戏不受影响。
  if (isLocalHost() && new URLSearchParams(location.search).has('debug')) {
    window.__nailong = {
      spawnEnemy, spawnBoss, startGame, pauseGame, resumeGame,
      // 种子化调试钩子：读取当前种子 / 各流游标，或指定种子重开一局（复现用）
      rngInfo: () => ({ seed: runSeed, urlSeed: urlSeed == null ? null : urlSeed, streams: RNG_STREAMS.slice() }),
      setSeed: (s) => { const v = (typeof s === 'string' && !/^\d+$/.test(s)) ? hashSeed(s) : (Number(s) >>> 0); startGameWithSeed(v); return v; },
      peekRng: (stream = 'visual', n = 4) => { const out = []; for (let i = 0; i < n; i++) out.push(+rng[stream]().toFixed(6)); return out; },
      openShop, closeShop, buyShopItem, refreshShop, temperCoin, nextWave, sellWeapon, chooseCard, forceWaveEnd: () => { waveTimer = waveDuration; },
      setGod: (on) => { P.god = !!on; },
      // 击退调试钩子：对最近的活敌人施加一次击退（KB-01 验证用）
      applyKnockbackTest: (kbx, kby, dur = 0.3) => {
        const e = enemies.find(x => !x.dead);
        if (!e) return null;
        e.hp = 1e9; e.maxHp = 1e9; // 测试目标不被武器打死，专测击退位移
        e.kbx = kbx; e.kby = kby; e.kb = dur;
        return { x: e.x, y: e.y };
      },
      selectAndStart: (id, name, mode) => {
        const c = getCharacter(id);
        pendingChar = c;
        if (mode === 'limited' || mode === 'endless') pendingMode = mode;
        const inp = $('#hero-name-input');
        inp.value = name || c.name;
        if (name) inp.dataset.edited = '1';
        // 调试钩子绕过解锁限制直接开局（正常选角流程受 isCharLocked 约束）
        selectedChar = c;
        gameMode = pendingMode;
        heroName = (inp.value || '').trim().slice(0, 10) || c.name;
        startGame();
      },
      setMode: (m) => { if (m === 'limited' || m === 'endless') { pendingMode = m; saveMode(); syncModePicker(); return pendingMode; } return pendingMode; },
      // 波次变异调试钩子：直接指定 / 按当前波次掷骰
      setWaveMod: (id) => { waveMod = WAVE_MODS[id] || null; updateHUD(); return waveMod ? waveMod.id : null; },
      rollWaveMod: () => { const m = rollWaveMod(); updateHUD(); return m ? m.id : null; },
      // 升级卡池快照（测试用：当前未满层、可进入三选一的卡）
      upgradePoolInfo: () => UPGRADE_POOL.map(u => ({ title: u.title, desc: u.desc || '', key: u.key || '', avail: u.avail ? !!u.avail() : true })),
      bossTypeForWave: (w) => bossTypeForWave(w),
      bossVisual: () => {
        const b = enemies.find(e => !e.dead && BOSS_TYPES.has(e.type));
        if (!b) return null;
        const ctx = b.sprite.gfx.context;
        return { type: b.type, name: ENEMY_TYPES[b.type]?.name || b.type, instructions: ctx.instructions.length, w: Math.round(ctx.bounds.width), h: Math.round(ctx.bounds.height) };
      },
      spawnWaveBoss: (type) => { const b = spawnWaveBoss(type || bossTypeForWave(wave) || 'boss'); return b ? { type: b.type, name: ENEMY_TYPES[b.type].name, hp: b.hp } : null; },
      // 测试/截图用：清掉当前 Boss（不计入击杀、不结束波次），再在玩家右侧近距离生成指定 Boss
      clearBosses: () => {
        let n = 0;
        for (const e of enemies) if (!e.dead && BOSS_TYPES.has(e.type)) {
          e.dead = true; n++;
          if (e.sprite.parent) e.sprite.parent.removeChild(e.sprite);
          if (!e.sprite.destroyed) e.sprite.destroy({ children: true });
        }
        bossAlive = false;
        return n;
      },
      spawnBossNear: (type) => {
        const b = spawnWaveBoss(type || bossTypeForWave(wave) || 'boss');
        b.x = clamp(P.x + 150, 60, WORLD_W - 60); b.y = clamp(P.y, 60, WORLD_H - 60);
        b.sprite.position.set(b.x, b.y);
        return { type: b.type, name: ENEMY_TYPES[b.type].name };
      },
      victory: () => { runComplete = true; handleLimitedVictory(); reunionPending = false; showVictoryPanel(); },
      // 剧情解锁 / 团圆动画调试钩子
      unlock: (id) => unlockChar(id),
      unlocked: () => ({ ...unlocked }),
      resetUnlock: () => { unlocked = { boss: false, phoenix: false, frog: false, frogkid: false, egg: false, mouse: false }; sideProgress = { kills: {}, wave: {}, clears: {} }; saveUnlock(); saveSideProgress(); refreshCharGrid(); return { ...unlocked }; },
      sideProgress: () => JSON.parse(JSON.stringify(sideProgress)),
      checkSideUnlocks: (run) => checkSideUnlocks(run),
      playReunion: () => { showReunion(); return true; },
      closeReunion: () => { closeReunion(); return true; },
      addWeapon: (k) => {
        if (WEAPONS[k] && Object.keys(P.weapons).length < MAX_WEAPONS) {
          P.weapons[k] = { level: 1, cd: 0, paid: weaponPrice(k) };
          refreshSynergy(); updateWeaponList(); return true;
        }
        return false;
      },
      addCoins: (n) => { coins += n; updateHUD(); },
      grantXp: (n) => { gainXP(n); },
      spawnEnemyAt: (type, ox, oy, elite) => makeEnemyEntity(type,
        clamp(P.x + (ox || 0), 30, WORLD_W - 30), clamp(P.y + (oy || 0), 30, WORLD_H - 30), !!elite),
      // 后期特色地图（天气/地形）调试钩子
      featureMapInfo: () => featureMapInfo(),
      setFeatureMap: (key, t0) => { const fm = setFeatureMap(key, t0); return fm ? { id: fm.id, name: fm.name, theme: fm.theme } : null; },
      setFeatureChance: (v) => { featureMapChance = Math.max(0, Math.min(1, +v || 0)); return featureMapChance; },
      // 血月狂怒 / Boss 二阶段调试：把当前存活敌人（可按类型筛选）血量设为 maxHp×ratio
      setEnemyHpRatio: (ratio, type) => { let n = 0; for (const e of enemies) if (!e.dead && (!type || e.type === type)) { e.hp = e.maxHp * ratio; e.hpBar.update(ratio); n++; } return n; },
      surgeInfo: () => ({
        surgeWave: SURGE_WAVE, active: isSurgeWave(wave), hpMul: +surgeHpMul(wave).toFixed(3), dmgMul: +surgeDmgMul(wave).toFixed(3),
        softCapNormal: +dmgSoftCapFor(wave, false).toFixed(3), softCapBoss: +dmgSoftCapFor(wave, true).toFixed(3),
        enemies: enemies.filter(e => !e.dead).length,
        surged: enemies.filter(e => !e.dead && e.surge).length,
        phase2: enemies.filter(e => !e.dead && e.phase2).map(e => e.type),
        skills: enemies.filter(e => !e.dead).slice(0, 30).map(e => ({ type: e.type, surge: !!e.surge, follow: e.followKind || '', skillCd: +(e.skillCd || 0).toFixed(2), atkCd: +(e.atkCd || 0).toFixed(2), phase: e.skillPhase || 0, phase2: !!e.phase2, leapT: +(e.leapT || 0).toFixed(2), frogLeapT: +(e.frogLeapT || 0).toFixed(2), rageAura: !!e.rageAura, x: Math.round(e.x), y: Math.round(e.y) })),
        banner: ($('#banner') || {}).textContent || '', surgeChip: (() => { const el = $('#surge-chip'); return el && getComputedStyle(el).display !== 'none' ? el.textContent : ''; })(),
        ultBanner: (() => { const el = $('#ult-banner'); return el && el.classList.contains('show') ? el.textContent : ''; })(),
      }),
      // 测试用：按类型处决一只敌人（走正常 killEnemy 流程 → 可验证狂怒爆裂），返回是否找到目标
      killFirstByType: (type) => { const e = enemies.find(x => !x.dead && x.type === type); if (!e) return false; e.hp = 0; killEnemy(e); return true; },
      // 测试用：强制当前 Boss 立刻释放指定阶段技能（skillPhase 先设为 phase，下一发即 phase+1 对应的招式）
      setBossSkill: (phase = 0, cd = 0.05) => { let n = 0; for (const e of enemies) if (!e.dead && e.bossLike) { e.skillPhase = phase; e.skillCd = cd; n++; } return n; },
      // 融合图鉴（暂停界面武器融合图）调试钩子
      fusionGraph: () => {
        const g = fusionGraphModel();
        return {
          unlocked: Object.keys(fusionUnlocked),
          ls: (() => { try { return localStorage.getItem(LS_FUSION); } catch (e) { return null; } })(),
          model: { unlocked: g.unlocked.map(x => x.key), pending: g.pending.map(x => [x.a, x.b]), singles: g.singles.map(x => x.a) },
          dom: [...document.querySelectorAll('#fusion-graph .fg-item')].map(el => ({ kind: el.dataset.kind || '', key: el.dataset.key || '', a: el.dataset.a || '', b: el.dataset.b || '', text: el.textContent })),
          countText: (document.querySelector('#fusion-count') || {}).textContent || '',
          text: (document.querySelector('#fusion-graph') || {}).textContent || '',
        };
      },
      resetFusionUnlock: () => { fusionUnlocked = {}; try { localStorage.removeItem(LS_FUSION); } catch (e) { /* ignore */ } return {}; },
      // 融合神兵演出调试：本次奥义横幅/闪屏状态 + 场上融合弹体（带三重光环）/融合符文/融合回旋数量
      ultFx: () => {
        const b = $('#ult-banner'), fl = $('#fusion-flash');
        return {
          banner: b ? b.textContent : '', bannerShow: !!b && b.classList.contains('show'),
          flashShow: !!fl && fl.classList.contains('show'),
          fusionProj: projectiles.filter(p => p.fusion).length,
          fusionAura: projectiles.filter(p => p.fusion && p.aura && !p.aura.destroyed).length,
          fusionMine: projectiles.filter(p => p.fusion && p.mine).length,
          fusionBoom: projectiles.filter(p => p.fusion && p.boomerang).length,
          vortexUlt: vortices.filter(v => String(v.key || '').startsWith('ult_')).length,
          fusionSlots: document.querySelectorAll('#weapon-list .wslot.fusion-slot').length,
        };
      },
      applyBurn: () => { for (const e of enemies) if (!e.dead) { e.burn = 3; e.burnTick = 0.35 * 20; } },
      killAll: () => { for (const e of enemies) if (!e.dead) { e.noBurst = true; damageEnemy(e, 1e9, e.x, e.y); } },
      // 只击杀玩家附近半径内的敌人（测试用：不产生巨额伤害飘字；避免 killAll 把远处敌人的掉落球散落到磁吸范围外）
      killNear: (r = 150) => { const r2 = r * r; for (const e of enemies) if (!e.dead && dist2(e.x, e.y, P.x, P.y) <= r2) { e.hp = 0; e.noBurst = true; killEnemy(e); } },
      spawnHeart: (ox, oy) => spawnPickup('heart', P.x + (ox || 0), P.y + (oy || 0)),
      hurtPlayer: (d) => hurtPlayer(d),
      // —— 诗句复活系统（测试用）——
      killPlayer: () => { P.hp = 0; gameOver(); return state; },
      answerRevive: (i) => answerRevive(i),
      rerollRevive: () => rerollRevive(),
      giveUpRevive: () => giveUpRevive(),
      setReviveTime: (v) => { reviveTime = v; },
      reviveState: () => ({
        state, revivesLeft, wrong: reviveWrong, time: +reviveTime.toFixed(2), reroll: reviveRerollLeft,
        quiz: reviveQuiz ? {
          poem: reviveQuiz.poem.t, author: reviveQuiz.poem.a, dynasty: reviveQuiz.poem.d,
          given: reviveQuiz.given, ask: reviveQuiz.ask, answer: reviveQuiz.answer,
          answerIndex: reviveQuiz.answerIndex, options: reviveQuiz.options.slice(),
        } : null,
      }),
      poems: () => POEMS.map(p => ({ t: p.t, a: p.a, d: p.d, u: p.u, l: p.l })),
      poemQuiz: () => { const q = makeQuiz(); return q ? { poem: q.poem.t, given: q.given, ask: q.ask, answer: q.answer, answerIndex: q.answerIndex, options: q.options.slice() } : null; },
      setHp: (v) => { P.hp = v; updateHUD(); },
      setWave: (n) => { wave = n; waveDuration = wave % 5 === 0 ? 36 : 26; },
      setLevel: (n) => { P.level = Math.max(1, Math.floor(n) || 1); updateHUD(); },
      // —— IMPL-FIX-04 调试钩子 ——
      // 某波敌人数值与刷怪参数（不依赖当前波次；伤害软上限按当前玩家最大生命计算）
      waveStats: (w = wave) => buildWaveStats(w),
      weaponPrice: (k, w = wave, lv = 1) => weaponPrice(k, w, lv),
      mergePrice: (k, lv) => weaponPrice(k, wave, lv),
      // 传说觉醒调试：把武器直接升至 Lv.6（isAwakened 生效，并弹出满级觉醒说明）/ 预充能创世新星 / 圣盾立即触发
      // noFuse=true 时只升到 Lv.6 不触发自动融合（用于单独测试某把传说觉醒）
      awaken: (k, noFuse) => {
        const w = P.weapons[k];
        if (w) {
          const prev = w.level;
          w.level = 6;
          if (noFuse) { if (prev < 6 && weaponTier(WEAPONS[k]) === 4) showAwakenNotice(k); }
          else afterWeaponLevelUp(k, prev);
        }
        return isAwakened(k);
      },
      // —— 传说融合调试钩子 ——
      legendKeys: () => LEGEND_KEYS.slice(),
      fusionDefs: () => FUSION_DEFS.map(f => ({ key: f.key, a: f.a, b: f.b, name: f.name, ult: f.ultimate?.type || '', cd: f.ultimate?.cd || 0 })),
      fusionCheck: () => fusionCheck(),
      fusions: () => Object.keys(P.weapons).filter(k => WEAPONS[k]?.fusion),
      weaponInfoEx: (k) => {
        const d = WEAPONS[k], w = P.weapons[k];
        return d ? { key: k, name: d.name, tier: weaponTier(d), behavior: d.behavior, fusion: !!d.fusion, fusionKeys: d.fusionKeys || null, ult: d.ultimate?.type || '', ultName: d.ultName || '', level: w ? w.level : 0, awakened: isAwakened(k), desc: d.desc, awakenDesc: d.awakenDesc || '' } : null;
      },
      fireUltimate: (k) => {
        const w = P.weapons[k], def = WEAPONS[k];
        if (!w || !def?.ultimate) return false;
        const levelMul = 1 + (w.level - 1) * 0.42;
        fireFusionUltimate(k, w, def, def.dmg * dmgMul() * levelMul * (def.fusion ? 1.25 : 1));
        return true;
      },
      turretCount: () => Object.keys(turrets).reduce((n, k) => n + turrets[k].length, 0),
      vortexCount: () => vortices.length,
      vortexInfo: () => vortices.map(v => ({ key: v.key, x: Math.round(v.x), y: Math.round(v.y), r: Math.round(v.r), life: +v.life.toFixed(2), tickT: +v.tickT.toFixed(2), perTick: +v.perTick.toFixed(1), inside: enemies.filter(e => !e.dead && dist2(v.x, v.y, e.x, e.y) <= v.r * v.r).length })),
      projectileInfo: () => projectiles.slice(0, 30).map(p => ({ kind: p.kind, returning: !!p.returning, wallBounce: p.wallBounce || 0, mine: !!p.mine, growK: +(p.growK || 1).toFixed(2), doubled: !!p.doubled, travel: +(p.travel || 0).toFixed(1) })),
      awakenToast: () => { const el = $('#awaken-toast'); return { key: lastAwakenKey, show: !!el && el.classList.contains('show'), text: el ? el.textContent : '' }; },
      removeWeapon: (k) => removeWeapon(k),
      setMod: (stat, v) => {
        if (stat === 'speed') { P.speed = Math.max(0, Math.min(320, +v || 0)); return P.speed; }
        if (stat === 'armor') { P.armor = Math.max(0, Math.min(20, +v || 0)); return P.armor; }
        if (stat in P.mods) P.mods[stat] = Math.max(0, Math.min(MOD_CAP[stat] || 9, v));
        return P.mods[stat];
      },
      primeNova: (k = 'genesis') => { const w = P.weapons[k]; if (w) w._novaT = 99; },
      primeShield: () => { P._shieldT = 0; },
      // 性能模式 / 弹体上限调试钩子
      setPerfMode: (on) => {
        if (!on) { perfDisabled = false; perfLowT = 0; perfHighT = 0; perfNoGainT = 0; } // 手动关闭 = 干净状态，可重新自动触发
        applyPerfMode(!!on); // 手动开启不受 perfDisabled 拦截
        return perfMode;
      },
      simPerf: (deltaMs, frames = 1) => { for (let i = 0; i < frames; i++) trackPerf(deltaMs); return { perfMode, perfDisabled, fps: +perfFps.toFixed(1) }; },
      spawnTestProj: (kind = 'bun', ox = 200, oy = 0, ang = 0, homing = 0, range = 99999) => {
        const pr = spawnProj(kind, P.x + ox, P.y + oy, ang, 120, 1, 1, { homing }, range);
        return { n: projectiles.length, homing: !!pr.homing, travel: +(pr.travel || 0).toFixed(1) };
      },
      clearProjectiles: () => {
        for (const p of projectiles) {
          if (p.sp && !p.sp.destroyed) { if (p.sp.parent) p.sp.parent.removeChild(p.sp); p.sp.destroy(); }
          if (p.aura && !p.aura.destroyed) { if (p.aura.parent) p.aura.parent.removeChild(p.aura); p.aura.destroy(); }
        }
        projectiles = [];
        return 0;
      },
      spawnDmgTextAt: (v, ox = 0, oy = -40) => !!spawnDmgText(v, P.x + ox, P.y + oy, 0xfff3b0),
      playFxAt: (key) => !!playFx(key, P.x, P.y),
      // —— 折扣券 / 怪物宝箱 / 特殊技能掉落 调试钩子 ——
      // 随机折扣券：掷中即自动生效并弹出提示（无需点击购买）；rollCoupon(type) 可强制触发指定类型
      rollCoupon: (type) => {
        const r = type ? grantCoupon(type) : rollCoupon();
        if (state === 'shop') renderShop();
        return r ? { ...r } : null;
      },
      setCouponChance: (v) => { couponChance = Math.max(0, Math.min(1, +v || 0)); return couponChance; },
      resetCoupons: () => { coupons = { skill: false, refresh: false }; shopCoupon = null; if (state === 'shop') { shopRefreshCost = refreshCostFor(shopRefreshCount); renderShop(); } return { ...coupons }; },
      sampleCoupons: (n = 4000, chance = COUPON_CHANCE) => { let hit = 0; for (let i = 0; i < n; i++) if (rollCouponRaw(chance)) hit++; return hit; },
      spawnChestAt: (ox = 20, oy = 0) => { spawnChest(P.x + ox, P.y + oy); return pickups.filter(p => p.kind === 'chest').length; },
      collectChests: () => {
        let n = 0;
        for (const p of pickups.slice()) {
          if (p.kind !== 'chest' || p.picked) continue;
          collectChest(p); destroyGiftSprite(p); pickups.splice(pickups.indexOf(p), 1); n++;
        }
        return n;
      },
      openChestNow: (roll = 0) => { if (state === 'playing') openChest(roll || 0); return chestResult ? { ...chestResult } : null; },
      finishChestRoll: () => finishChestRoll(),
      closeChest: () => closeChest(),
      spawnPowerAt: (kind, ox = 20, oy = 0) => spawnPower(kind, P.x + ox, P.y + oy),
      spawnOrbAt: (ox = 200, oy = 0, val = 3) => { spawnOrb(P.x + ox, P.y + oy, val); return orbs.length; },
      samplePowerDrops: (n = 6000) => { let hit = 0; const sr = mulberry32(0x5EED); for (let i = 0; i < n; i++) if (sr() < POWER_DROP_CHANCE) hit++; return hit; },
      spawnShotAt: (kind = 'orb', ox = 200, oy = 0, ang = Math.PI) => { spawnEnemyShot(kind, P.x + ox, P.y + oy, ang, 120, 10, 9, 420); return enemyShots.length; },
      weaponInfo: (k) => ({ key: k, name: WEAPONS[k]?.name || '', desc: WEAPONS[k]?.desc || '', pierce: WEAPONS[k]?.pierce || 1, behavior: WEAPONS[k]?.behavior || '', tier: weaponTier(WEAPONS[k]), legendary: weaponTier(WEAPONS[k]) === 4, cat: WEAPONS[k]?.cat || '', fusion: !!WEAPONS[k]?.fusion, fusionKeys: WEAPONS[k]?.fusionKeys || null, ult: WEAPONS[k]?.ultimate?.type || '' }),
      spawnGiftAt: (kind, ox = 0, oy = 0) => {
        const k = GIFT_TABLE.some(g => g.kind === kind) ? kind : rollGiftKind();
        spawnGift(k, P.x + ox, P.y + oy);
        return k;
      },
      spawnStructureAt: (type, ox = 0, oy = 0) => {
        const t = STRUCT_TYPES[type] ? type : 'crate';
        const sx = clamp(P.x + ox, 70, WORLD_W - 70), sy = clamp(P.y + oy, 70, WORLD_H - 70);
        const s = createStructure(t, sx, sy);
        return { id: s.id, type: s.type, x: s.x, y: s.y, hp: s.hp, maxHp: s.maxHp };
      },
      hitStructure: (idx, dmg = 10) => {
        const alive = structures.filter(s => !s.dead);
        const s = alive[idx];
        if (!s) return false;
        damageStructure(s, dmg, s.x, s.y - 10);
        return !s.dead;
      },
      breakAllStructures: (dropGifts = true) => {
        let n = 0;
        for (const s of structures.slice()) if (!s.dead) { destroyStructure(s, !!dropGifts); n++; }
        return n;
      },
      clearStructures: () => clearStructures(),
      // —— IMPL-FIX-05 调试钩子 ——
      setTheme: (key) => { applyTheme(key); spawnObstacles(); spawnLandmarks(); return currentTheme; },
      spawnLandmarkAt: (type, ox = 0, oy = 0, r) => {
        const t = LANDMARK_TYPES[type] ? type : 'lake';
        const x = clamp(P.x + ox, 40, WORLD_W - 40), y = clamp(P.y + oy, 70, WORLD_H - 40);
        const lm = createLandmark(t, x, y, r);
        return { id: lm.id, type: lm.type, x: lm.x, y: lm.y, r: lm.r, solid: lm.solid };
      },
      clearLandmarks: () => clearLandmarks(),
      landmarkTypes: () => Object.keys(LANDMARK_TYPES),
      // 建筑掉落配置与掉落概率抽样（不生成实体，供测试统计）
      dropConfig: () => Object.keys(STRUCT_TYPES).reduce((m, k) => {
        m[k] = { hp: STRUCT_TYPES[k].hp, r: STRUCT_TYPES[k].r, drops: STRUCT_TYPES[k].drops.slice(), dropChance: STRUCT_TYPES[k].dropChance };
        return m;
      }, {}),
      simulateDrops: (type, trials = 2000) => {
        const t = STRUCT_TYPES[type];
        if (!t) return null;
        const hist = {};
        let hit = 0, total = 0, min = Infinity, max = 0;
        for (let i = 0; i < trials; i++) {
          const n = rollStructureDrop(type);
          hist[n] = (hist[n] || 0) + 1;
          if (n > 0) { hit++; total += n; min = Math.min(min, n); max = Math.max(max, n); }
        }
        return { trials, hit, miss: trials - hit, rate: hit / trials, avg: total / trials, min: hit ? min : 0, max, hist };
      },
      spawnObstacleAt: (type, ox = 0, oy = 0) => {
        const t = OBSTACLE_TYPES[type] ? type : 'boulder';
        const x = clamp(P.x + ox, 70, WORLD_W - 70), y = clamp(P.y + oy, 70, WORLD_H - 70);
        const el = makeObstacle(t); el.position.set(x, y); obstacleLayer.addChild(el);
        const o = { id: ++obstacleSeq, type: t, x, y, r: OBSTACLE_TYPES[t].r, el };
        obstacles.push(o); return { id: o.id, type: o.type, x: o.x, y: o.y, r: o.r };
      },
      clearObstacles: () => { clearObstacles(); clearLandmarks(); },
      addMod: (stat, n = 1) => { if (stat in P.mods) P.mods[stat] = Math.min(MOD_CAP[stat], Math.max(0, P.mods[stat] + n)); updateHUD(); return P.mods[stat]; },
      spawnEliteAt: (type, ox = 0, oy = 0, hpMul = 1) => {
        const e = makeEnemyEntity(ENEMY_TYPES[type] ? type : 'slime',
          clamp(P.x + ox, 30, WORLD_W - 30), clamp(P.y + oy, 30, WORLD_H - 30), true);
        if (hpMul && hpMul !== 1) { e.maxHp *= hpMul; e.hp = e.maxHp; }
        return { id: e.id, type: e.type, x: e.x, y: e.y, r: e.r };
      },
      spawnShots: (n = 1) => enemyShots.length,
        obstacleTypes: () => Object.keys(OBSTACLE_TYPES),
        themes: () => THEME_KEYS.map(k => ({ key: k, name: THEMES[k].name, obstacles: THEMES[k].obstacles })),
        weaponRange: (k) => Math.round(weaponRange(WEAPONS[k] || { behavior: 'aim' })),
        rangeTable: () => Object.keys(WEAPONS).reduce((m, k) => { m[k] = Math.round(weaponRange(WEAPONS[k])); return m; }, {}),
      setWeaponLevel: (k, lv) => { if (P.weapons[k]) { P.weapons[k].level = lv; updateWeaponList(); } },
      // —— IMPL-FIX-06 调试钩子（地图尺寸 / 武器级别 / 替换）——
      worldSize: () => ({ w: WORLD_W, h: WORLD_H }),
      rollShop: () => { rollShopItems(); renderShop(); return shopItems.map(i => ({ kind: i.kind, key: i.key, id: i.id, tier: i.tier, merge: !!i.merge, replaceKey: i.replaceKey || null, price: i.price, sold: !!i.sold, desc: i.desc })); },
      replaceTarget: (k) => findReplaceTarget(k),
      tierTable: () => Object.keys(TIERS).map(t => ({ tier: +t, name: TIERS[t].name, count: Object.keys(WEAPONS).filter(k => weaponTier(WEAPONS[k]) === +t).length })),
      earlyMul: (w = wave) => +earlyDmgMul(w).toFixed(3),
      earlyMulTable: () => [1, 2, 3, 4, 5, 6, 7, 8].map(w => [w, +earlyDmgMul(w).toFixed(3), +earlyRateMul(w).toFixed(3)]),
      lateMul: (w = wave) => +lateDmgMul(w).toFixed(3),
      lateMulTable: () => [1, 2, 3, 4, 5, 6, 7, 8, 10, 12, 15, 20].map(w => [w, +lateDmgMul(w).toFixed(3)]),
      weaponTable: () => Object.keys(WEAPONS).map(k => ({
        k, cat: WEAPONS[k].cat, behavior: WEAPONS[k].behavior, tier: weaponTier(WEAPONS[k]),
        count: WEAPONS[k].count || 1, dmg: WEAPONS[k].dmg, cd: WEAPONS[k].baseCd,
        dps: +weaponDps(WEAPONS[k]).toFixed(1), price: weaponPrice(k, 1),
        bonus4: CATEGORIES[WEAPONS[k].cat].bonus4,
        fusion: !!WEAPONS[k].fusion, fusionKeys: WEAPONS[k].fusionKeys || null, ult: WEAPONS[k].ultimate?.type || '',
        awakened: !!WEAPONS[k].awaken, range: Math.round(weaponRange(WEAPONS[k])),
      })),
      // 羁绊类别表（测试用）：含各档加成文案
      categories: () => Object.keys(CATEGORIES).map(k => {
        const c = CATEGORIES[k];
        return {
          key: k, name: c.name, icon: c.icon, color: c.color, desc: c.desc,
          tiers: [2, 3, 4, 5].map(t => ({ tier: t, text: bonusText(catBonusForTier(k, t)) })),
        };
      }),
      synergyPreview: (catKey, isMerge = false) => shopSynergyPreview(catKey, isMerge),
      getChoices: () => currentChoices.map(c => c.title),
      getState: () => ({
        wave, waveDuration, waveTimer, kills, level: P.level, xp: P.xp, xpNext: P.xpNext, elapsed,
        waveMod: waveMod ? { id: waveMod.id, name: waveMod.name, desc: waveMod.desc } : null,
        waveModEff: { rateMul: waveModRateMul(), coinMul: waveModCoinMul(), eliteAdd: waveModEliteAdd() },
        featureMap: featureMap ? { id: featureMap.id, name: featureMap.name, emoji: featureMap.emoji, theme: featureMap.theme, desc: featureMap.desc } : null,
        gameMode, pendingMode, runComplete, limitWaves: LIMITED_WAVES,
        enemies: enemies.filter(e => !e.dead).length,
        enemyTypes: enemies.filter(e => !e.dead).reduce((m, e) => { m[e.type] = (m[e.type] || 0) + 1; return m; }, {}),
        projectiles: projectiles.length, effects: effects.length, dmgTexts: dmgTexts.length,
        projSample: projectiles.slice(0, 12).map(p => ({ kind: p.kind, pierce: p.pierce, bounce: p.bounce, basePierce: p.basePierce, dmg: +p.dmg.toFixed(2), legendary: !!p.legendary, chain: !!p.chain })),
        orbs: orbs.length, pickups: pickups.length, coins, shopRefreshCost,
        orbList: orbs.slice(0, 24).map(o => ({ x: Math.round(o.x), y: Math.round(o.y), val: o.val })),
        orbDists: orbs.slice(0, 64).map(o => Math.round(Math.sqrt(dist2(o.x, o.y, P.x, P.y)))),
        state, hero: selectedChar.id, heroName, perk: selectedChar.perk,
        hp: P.hp, maxHp: maxHpTotal(), armor: armorTotal(), regen: regenTotal(), speed: Math.round(P.speed), pickup: +P.pickup.toFixed(2), fireRate: +P.fireRate.toFixed(3),
        damage: P.damage, dmgMul: dmgMul(), rateMul: +rateMul().toFixed(3), crit: critChance(), legendaryStacks: legendaryStacks(),
        dmgParts: {
          base: +P.damage.toFixed(4), synergy: +(synergyCache.bonus.damage || 0).toFixed(4),
          legendary: +(1 + legendaryStacks() * 0.18).toFixed(4),
          early: +earlyDmgMul().toFixed(4), late: +lateDmgMul().toFixed(4),
          rage: +(rageT > 0 ? RAGE_MUL : 1).toFixed(4),
          temper: +coinTemperMul().toFixed(4),
        },
        coinTemper: P.coinTemper || 0, coinTemperMul: +coinTemperMul().toFixed(4), coinTemperCost: COIN_TEMPER_COST,
        pendingLevelUps, choices: currentChoices.map(c => c.title),
        weapons: Object.keys(P.weapons), weaponCount: Object.keys(P.weapons).length,
        fusions: Object.keys(P.weapons).filter(k => WEAPONS[k]?.fusion),
        turrets: Object.keys(turrets).reduce((n, k) => n + turrets[k].length, 0),
        vortices: vortices.length,
        weaponBehaviors: Object.keys(P.weapons).reduce((m, k) => { if (WEAPONS[k]) m[k] = WEAPONS[k].behavior; return m; }, {}),
        weaponLevels: Object.entries(P.weapons).reduce((m, [k, w]) => { m[k] = w.level; return m; }, {}),
        weaponPaid: Object.entries(P.weapons).reduce((m, [k, w]) => { m[k] = w.paid || 0; return m; }, {}),
        shopItems: shopItems.map(i => ({ id: i.id, key: i.key, kind: i.kind, name: i.name, price: i.price, sold: i.sold, bought: i.bought, maxBuy: i.maxBuy, cap: i.cap ?? null, unavailable: i.unavailable || '', level: i.level ?? null, merge: !!i.merge, tier: i.tier || 0, cat: i.cat || '', replaceKey: i.replaceKey || null, replaceRefund: i.replaceRefund || 0, desc: i.desc })),
        modCaps: { ...MOD_CAP }, critCap: CRIT_CAP,
        // —— IMPL-FIX-04：建筑 / 礼物 / 狂暴 ——
        structures: structures.filter(s => !s.dead).length,
        // —— IMPL-FIX-05：地图主题 / 障碍物 / 敌方弹幕 / 特殊技能 ——
        theme: currentTheme,
        themeName: THEMES[currentTheme]?.name || '',
        obstacles: obstacles.length,
        obstacleList: obstacles.map(o => ({ id: o.id, type: o.type, x: Math.round(o.x), y: Math.round(o.y), r: o.r })),
        landmarks: landmarks.length,
        landmarkList: landmarks.map(lm => ({ id: lm.id, type: lm.type, x: Math.round(lm.x), y: Math.round(lm.y), r: Math.round(lm.r), solid: lm.solid })),
        enemyShots: enemyShots.length,
        enemyShotList: enemyShots.slice(0, 24).map(s => ({ kind: s.kind, x: Math.round(s.x), y: Math.round(s.y), dmg: +s.dmg.toFixed(1), travel: Math.round(s.travel || 0), range: s.range || 420 })),
        mods: { ...P.mods },
        shake: +shake.toFixed(2),
        perfMode, perfDisabled, fps: +perfFps.toFixed(1), maxProjectiles: MAX_PROJECTILES,
        seed: runSeed,
        sideProgress: JSON.parse(JSON.stringify(sideProgress)),
        coupons: { ...coupons }, shopCoupon: shopCoupon ? { type: shopCoupon.type, name: shopCoupon.name, short: shopCoupon.short, desc: shopCoupon.desc, auto: true } : null,
        chestOpen, chestResult: chestResult ? { ...chestResult } : null,
        chests: pickups.filter(p => p.kind === 'chest').length,
        powerPickups: pickups.filter(p => p.kind === 'power').map(p => ({ kind: p.powerKind, x: Math.round(p.x), y: Math.round(p.y) })),
        powerStats: { ...powerStats }, magnetT: +magnetT.toFixed(2),
        powerDropChance: POWER_DROP_CHANCE, powerDropChanceElite: POWER_DROP_CHANCE_ELITE,
        homingProjectiles: projectiles.filter(p => p.homing).length,
        projTravelMax: +projectiles.reduce((m, p) => Math.max(m, p.travel || 0), 0).toFixed(1),
        unlocked: { ...unlocked },
        lsUnlock: (() => { try { return localStorage.getItem(LS_UNLOCK); } catch (e) { return null; } })(),
        worldPos: { x: +world.position.x.toFixed(2), y: +world.position.y.toFixed(2) },
        worldSize: { w: WORLD_W, h: WORLD_H },
        regenHealCheck: { hp: +P.hp.toFixed(3) },
        shockwaves: shockwaves.length,
        structureList: structures.filter(s => !s.dead).map(s => ({ id: s.id, type: s.type, hp: +s.hp.toFixed(1), maxHp: s.maxHp, x: Math.round(s.x), y: Math.round(s.y), r: s.r, barVisible: s.hpBar.visible })),
        gifts: pickups.filter(p => p.kind === 'gift').length,
        giftPicks: pickups.filter(p => p.kind === 'gift').map(p => ({ kind: p.giftKind, x: Math.round(p.x), y: Math.round(p.y), t: +p.t.toFixed(2) })),
        giftStats: { ...giftStats },
        rageT: +rageT.toFixed(2),
        rageActive: rageT > 0,
        // —— IMPL-FIX-04：穿透配置 ——
        pierceTable: Object.keys(WEAPONS).reduce((m, k) => { m[k] = WEAPONS[k].pierce || 1; return m; }, {}),
        enemyList: enemies.filter(e => !e.dead).slice(0, 8).map(e => ({ type: e.type, hp: +e.hp.toFixed(2), maxHp: +e.maxHp.toFixed(2), speed: +e.speed.toFixed(1), burn: e.burn, burnTick: e.burnTick, slow: e.slow, barVisible: e.hpBar.visible, x: e.x, y: e.y, surge: !!e.surge, phase2: !!e.phase2, bossLike: !!e.bossLike, followKind: e.followKind || '' })),
        hitSquash: P.hitSquash,
        playerAlpha: playerSprite ? playerSprite.alpha : 1,
        playerPos: { x: P.x, y: P.y },
        invuln: P.invuln, god: P.god, sleepActive: perkState.sleepActive,
        freezeT: +(P.freezeT || 0).toFixed(2), burnT: +(P.burnT || 0).toFixed(2),
        phoenixUsed: perkState.phoenixUsed,
        keysDown: Object.keys(keys).filter(k => keys[k]),
        hurtClass: document.querySelector('#hurt-vignette')?.classList.contains('show') || false,
        hpShake: dom.hpWrap ? dom.hpWrap.classList.contains('shake') : false,
        hpLow: dom.hpWrap ? dom.hpWrap.classList.contains('low') : false,
        touch: { active: touchActive, x: touchVec.x, y: touchVec.y },
        bestWave,
        revivesLeft, reviveActive: state === 'revive', reviveWrong,
        lsChar: (() => { try { return localStorage.getItem(LS_CHAR); } catch (e) { return null; } })(),
        lsBest: (() => { try { return localStorage.getItem(LS_BEST); } catch (e) { return null; } })(),
        synergy: { active: synergyCache.active.map(a => a.name + ' x' + a.count + ' T' + a.tier), bonus: { ...synergyCache.bonus } },
        eliteScales: enemies.filter(e => e.elite && !e.dead).map(e => e.sprite.scale.x),
        boss: (() => {
          const b = enemies.find(e => !e.dead && BOSS_TYPES.has(e.type));
          return b ? { type: b.type, name: ENEMY_TYPES[b.type]?.name || b.type, x: b.x, y: b.y, hp: b.hp, maxHp: b.maxHp, scaleX: b.sprite.scale.x, scaleY: b.sprite.scale.y, baseScale: b.baseScale, burn: b.burn, burnAcc: b.burnAcc, slow: b.slow, burnTick: b.burnTick, dashT: b.dashT, dashCd: b.dashCd, skillPhase: b.skillPhase || 0, skillTimer: +(b.skillTimer || 0).toFixed(2) } : null;
        })(),
        hud: { hp: dom.hpText ? dom.hpText.textContent : '', coin: dom.coinText ? dom.coinText.textContent : '' },
      }),
    };
  }
}
function isLocalHost() {
  const h = location.hostname;
  return h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '[::1]';
}

function buildLayers() {
  world = new Container();
  bgLayer = new Container();
  groundLayer = new Container();
  landmarkLayer = new Container();
  fxLayer = new Container();
  obstacleLayer = new Container();
  structLayer = new Container();
  entityLayer = new Container();
  uiLayer = new Container();
  world.addChild(groundLayer, landmarkLayer, fxLayer, obstacleLayer, structLayer, entityLayer, uiLayer);
  app.stage.addChild(bgLayer, world);
  applyTheme('grass');
}

// 切换地图主题：重绘地面 + 重设舞台外底色（每波一换，风格差异见 THEMES）
function applyTheme(key) {
  currentTheme = THEMES[key] ? key : 'grass';
  drawGround();
  if (bgLayer) {
    bgLayer.removeChildren();
    const bg = new Graphics().rect(-600, -600, WORLD_W + 1200, WORLD_H + 1200).fill(THEMES[currentTheme].bg);
    bgLayer.addChild(bg);
  }
}
// 地面：主题底色 + 96px 低对比棋盘 + 固定种子装饰（草/沙纹/雪点/熔岩缝/荧光孢子 + 土路 + 花 + 石）
function drawGround() {
  const th = THEMES[currentTheme] || THEMES.grass;
  groundLayer.removeChildren();
  const g = new Graphics();
  const rng = mulberry32(20261217);
  g.rect(0, 0, WORLD_W, WORLD_H).fill(th.bg);
  for (let x = 0; x < WORLD_W; x += 96) {
    for (let y = 0; y < WORLD_H; y += 96) {
      const odd = (((x / 96) + (y / 96)) | 0) % 2;
      g.rect(x, y, 96, 96).fill(odd ? th.checkerA : th.checkerB);
    }
  }
  // 蜿蜒土路 / 熔岩带
  for (let i = 0; i < 520; i++) {
    const x = rng() * WORLD_W;
    const y = WORLD_H / 2 + Math.sin(x / 260 + themeOffset * 1.3) * 110 + (rng() - 0.5) * 70;
    g.circle(x, y, 5 + rng() * 8).fill({ color: th.path[0], alpha: th.path[1] });
  }
  // 细碎斑点（草点 / 沙粒 / 雪粒 / 火星 / 孢子）
  for (let i = 0; i < 700; i++) {
    const x = rng() * WORLD_W, y = rng() * WORLD_H;
    g.circle(x, y, 1 + rng() * 1.8).fill({ color: th.speck[0], alpha: th.speck[1] });
  }
  // 主题专属线状装饰
  const decor = currentTheme;
  if (decor === 'grass' || decor === 'snow' || decor === 'mushroom') {
    // 草丛 / 雪中枯草 / 菌丝
    for (let i = 0; i < 150; i++) {
      const x = rng() * WORLD_W, y = rng() * WORLD_H;
      for (let k = 0; k < 3; k++) {
        const a = -Math.PI / 2 + (k - 1) * 0.45 + (rng() - 0.5) * 0.2;
        const len = 5 + rng() * 6;
        g.moveTo(x + (k - 1) * 2.4, y)
          .lineTo(x + (k - 1) * 2.4 + Math.cos(a) * len, y + Math.sin(a) * len)
          .stroke({ width: 1.4, color: th.blade, alpha: 0.5 });
      }
    }
  } else if (decor === 'desert') {
    // 沙丘波纹
    for (let i = 0; i < 70; i++) {
      const x = rng() * WORLD_W, y = rng() * WORLD_H;
      g.moveTo(x - 26, y).quadraticCurveTo(x, y - 9, x + 26, y).stroke({ width: 1.6, color: th.blade, alpha: 0.42 });
    }
  } else if (decor === 'volcano') {
    // 熔岩裂缝（暗红 + 亮橙细线，低数量不抢主体）
    for (let i = 0; i < 46; i++) {
      const x = rng() * WORLD_W, y = rng() * WORLD_H;
      let px = x, py = y;
      const n = 3 + Math.floor(rng() * 3);
      for (let k = 0; k < n; k++) {
        const nx = px + (rng() - 0.5) * 40, ny = py + (rng() - 0.5) * 34;
        g.moveTo(px, py).lineTo(nx, ny).stroke({ width: 3.2, color: 0x6a2818, alpha: 0.55 });
        g.moveTo(px, py).lineTo(nx, ny).stroke({ width: 1.2, color: 0xff7a3d, alpha: 0.5 });
        px = nx; py = ny;
      }
    }
  }
  // 小石
  for (let i = 0; i < 70; i++) {
    const x = rng() * WORLD_W, y = rng() * WORLD_H;
    g.ellipse(x, y, 3 + rng() * 4, 2 + rng() * 2.5).fill({ color: th.rocks[0], alpha: 0.45 });
    g.ellipse(x - 1, y - 1, 1.4 + rng() * 1.4, 1).fill({ color: th.rocks[1], alpha: 0.35 });
  }
  // 小花 / 亮点
  for (let i = 0; i < 60; i++) {
    const x = rng() * WORLD_W, y = rng() * WORLD_H;
    const col = th.flowers[Math.floor(rng() * th.flowers.length)];
    g.circle(x, y, 1.7 + rng() * 1.0).fill({ color: col, alpha: 0.5 });
  }
  // 边界
  g.rect(0, 0, WORLD_W, WORLD_H).stroke({ width: 8, color: th.border });
  groundLayer.addChild(g);
}

// ---------- 不可毁坏障碍物：生成 / 清理 / 碰撞 ----------
let obstacleSeq = 0;
function clearObstacles() {
  for (const o of obstacles) {
    if (o.el && !o.el.destroyed) { if (o.el.parent) o.el.parent.removeChild(o.el); o.el.destroy({ children: true }); }
  }
  obstacles = [];
}
function spawnObstacles() {
  clearObstacles();
  const th = THEMES[currentTheme] || THEMES.grass;
  const pool = th.obstacles || ['boulder'];
  const count = randInt(OBSTACLE_MIN, OBSTACLE_MAX);
  const placed = [];
  for (let i = 0; i < count; i++) {
    const type = pool[Math.floor(rnd('map') * pool.length)];
    const r = OBSTACLE_TYPES[type]?.r || 20;
    let spot = null;
    for (let attempt = 0; attempt < 160; attempt++) {
      const x = rand(90, WORLD_W - 90), y = rand(90, WORLD_H - 90);
      if (dist2(x, y, WORLD_W / 2, WORLD_H / 2) < OBSTACLE_PLAYER_GAP * OBSTACLE_PLAYER_GAP) continue; // 玩家出生点留空
      if (placed.some(o => dist2(x, y, o.x, o.y) < (OBSTACLE_GAP + o.r + r) * (OBSTACLE_GAP + o.r + r))) continue;
      spot = { x, y }; break;
    }
    if (!spot) continue;
    placed.push({ x: spot.x, y: spot.y, r });
    const el = makeObstacle(type);
    el.position.set(spot.x, spot.y);
    obstacleLayer.addChild(el);
    obstacles.push({ id: ++obstacleSeq, type, x: spot.x, y: spot.y, r, el });
  }
  return obstacles.length;
}
// ---------- 大型地标：生成 / 清理 / 动效（湖泊、喷泉） ----------
function clearLandmarks() {
  for (const lm of landmarks) {
    if (lm.el && !lm.el.destroyed) { if (lm.el.parent) lm.el.parent.removeChild(lm.el); lm.el.destroy({ children: true }); }
  }
  landmarks = [];
}
function createLandmark(type, x, y, r) {
  const key = LANDMARK_TYPES[type] ? type : 'lake';
  const t = LANDMARK_TYPES[key];
  const rr = r != null ? r : rand(t.rMin, t.rMax);
  const th = THEMES[currentTheme] || THEMES.grass;
  const el = makeLandmark(key, rr, th.water);
  el.position.set(x, y);
  landmarkLayer.addChild(el);
  const lm = { id: ++landmarkSeq, type: key, x, y, r: rr, solid: !!t.solid, el };
  landmarks.push(lm);
  return lm;
}
// 每波随机：湖泊 1–2 个 + 喷泉 0–1 个；避让玩家、障碍物、彼此（椭圆间距，大湖留足空间）
function spawnLandmarks() {
  clearLandmarks();
  const placed = [];
  const half = (type, r) => type === 'lake' ? { hw: r * 1.06 + 18, hh: r * 0.82 + 14 } : { hw: r + 12, hh: r * 0.72 + 16 };
  const trySpawn = (type, n) => {
    const t = LANDMARK_TYPES[type];
    if (!t) return;
    for (let i = 0; i < n; i++) {
      const rr = rand(t.rMin, t.rMax);
      const { hw, hh } = half(type, rr);
      let spot = null;
      for (let attempt = 0; attempt < 220; attempt++) {
        const x = rand(36 + hw, WORLD_W - 36 - hw);
        const y = rand(64 + hh, WORLD_H - 56 - hh);
        const pg = LANDMARK_PLAYER_GAP + Math.max(hw, hh);
        if (dist2(x, y, P.x, P.y) < pg * pg) continue;
        let ok = true;
        for (const o of obstacles) {
          const g = o.r + Math.max(hw, hh) + LANDMARK_OBSTACLE_GAP;
          if (dist2(x, y, o.x, o.y) < g * g) { ok = false; break; }
        }
        if (!ok) continue;
        for (const p of placed) {
          const gx = (p.hw + hw) * 0.92 + LANDMARK_GAP;
          const gy = (p.hh + hh) * 0.95 + LANDMARK_GAP;
          const dx = x - p.x, dy = y - p.y;
          if ((dx * dx) / (gx * gx) + (dy * dy) / (gy * gy) < 1) { ok = false; break; }
        }
        if (!ok) continue;
        spot = { x, y }; break;
      }
      if (!spot) continue;
      placed.push({ x: spot.x, y: spot.y, hw, hh });
      createLandmark(type, spot.x, spot.y, rr);
    }
  };
  trySpawn('lake', randInt(LAKE_MIN, LAKE_MAX));
  if (rnd('map') < FOUNTAIN_CHANCE) trySpawn('fountain', 1);
  return landmarks.length;
}
// 每帧：湖面高光呼吸 / 喷泉水花脉动
function updateLandmarks() {
  for (const lm of landmarks) {
    const el = lm.el;
    if (!el || el.destroyed) continue;
    if (el.ripple) el.ripple.alpha = 0.62 + 0.34 * Math.sin(elapsed * 1.7 + lm.id * 1.9);
    if (el.spray) {
      el.spray.scale.y = 1 + 0.10 * Math.sin(elapsed * 4.2 + lm.id * 1.3);
      el.spray.alpha = 0.82 + 0.18 * Math.sin(elapsed * 5.5 + lm.id);
    }
  }
}

// 把实体推出障碍物（圆形碰撞）。tx/ty 传入目标点时沿切线向目标方向滑行（供敌人绕障）。
// 大型地标（湖泊/喷泉）同样参与阻挡。
function resolveSolids(ent, radius, tx, ty) {
  let x = ent.x, y = ent.y, blocked = false;
  for (let iter = 0; iter < 2; iter++) {
    for (const o of obstacles) {
      const dx = x - o.x, dy = y - o.y;
      const minD = o.r + radius;
      const d2 = dx * dx + dy * dy;
      if (d2 >= minD * minD) continue;
      blocked = true;
      const d = Math.sqrt(d2) || 0.001;
      const ux = dx / d, uy = dy / d;
      x = o.x + ux * minD; y = o.y + uy * minD;
      if (tx != null) {
        // 切线 (-uy, ux) 上朝目标方向滑动一点，避免正对障碍时被顶死
        const toX = tx - x, toY = ty - y;
        const cross = (-uy) * toX + ux * toY;
        const s = cross >= 0 ? 1 : -1;
        x += -uy * s * 1.6; y += ux * s * 1.6;
      }
    }
    for (const lm of landmarks) {
      if (!lm.solid) continue;
      const dx = x - lm.x, dy = y - lm.y;
      const minD = lm.r + radius;
      const d2 = dx * dx + dy * dy;
      if (d2 >= minD * minD) continue;
      blocked = true;
      const d = Math.sqrt(d2) || 0.001;
      const ux = dx / d, uy = dy / d;
      x = lm.x + ux * minD; y = lm.y + uy * minD;
      if (tx != null) {
        const toX = tx - x, toY = ty - y;
        const cross = (-uy) * toX + ux * toY;
        const s = cross >= 0 ? 1 : -1;
        x += -uy * s * 1.6; y += ux * s * 1.6;
      }
    }
  }
  ent.x = clamp(x, 20, WORLD_W - 20);
  ent.y = clamp(y, 20, WORLD_H - 20);
  return blocked;
}

// ---------- 敌方弹药（小 Boss / Boss 技能弹幕） ----------
function spawnEnemyShot(kind, x, y, ang, speed, dmg, radius, range = 420) {
  const sp = makeEnemyShot(kind);
  sp.position.set(x, y);
  sp.scale.set(1);
  entityLayer.addChild(sp);
  enemyShots.push({
    kind, sp, x, y, vx: Math.cos(ang) * speed, vy: Math.sin(ang) * speed, speed,
    dmg, r: radius || SHOT_R[kind] || 9, life: 5.0, range, travel: 0,
  });
}
function clearEnemyShots() {
  for (const s of enemyShots) {
    if (s.sp && !s.sp.destroyed) { if (s.sp.parent) s.sp.parent.removeChild(s.sp); s.sp.destroy(); }
  }
  enemyShots = [];
}
// 圣盾协议（商店特殊技能）：周期展开屏障，摧毁周围敌方弹幕
// Lv1 半径 110 / 冷却 8s；每层 +40 半径、-1s 冷却（Lv3：半径 190 / 冷却 6s）
function updateShield(dt) {
  const lv = P.mods.shield || 0;
  if (!lv) return;
  P._shieldT = (P._shieldT == null ? 0 : P._shieldT) - dt;
  if (P._shieldT > 0) return;
  P._shieldT = Math.max(3, 8 - (lv - 1));
  const rr = 110 + (lv - 1) * 40;
  let n = 0;
  for (let i = enemyShots.length - 1; i >= 0; i--) {
    const s = enemyShots[i];
    if (dist2(s.x, s.y, P.x, P.y) > rr * rr) continue;
    playFx('poof', s.x, s.y, { scale: 0.4, tint: 0x8fd8ff });
    if (s.sp && !s.sp.destroyed) { if (s.sp.parent) s.sp.parent.removeChild(s.sp); s.sp.destroy(); }
    enemyShots.splice(i, 1);
    n++;
  }
  const ring = new Graphics();
  ring.circle(0, 0, rr).stroke({ width: 5, color: 0x8fd8ff, alpha: 0.42 });
  ring.circle(0, 0, rr * 0.85).stroke({ width: 2, color: 0xffffff, alpha: 0.52 });
  ring.position.set(P.x, P.y);
  playCustomFx(() => ring, 0.5, (dtx, f) => {
    const k = clamp(f.life / 0.5, 0, 1);
    ring.alpha = 1 - k;
    ring.scale.set(0.8 + k * 0.25);
    return k >= 1;
  });
  if (n > 0) SFX.hit();
}
function updateEnemyShots(dt) {
  for (let i = enemyShots.length - 1; i >= 0; i--) {
    const s = enemyShots[i];
    s.x += s.vx * dt; s.y += s.vy * dt; s.life -= dt;
    s.travel = (s.travel || 0) + (s.speed || Math.sqrt(s.vx * s.vx + s.vy * s.vy)) * dt;
    s.sp.position.set(s.x, s.y);
    if (s.kind === 'rock') s.sp.rotation += dt * 4;
    else if (s.kind === 'fireball') s.sp.rotation = Math.atan2(s.vy, s.vx);
    // 敌方弹幕有射程上限，不再横穿整个地图；超时/越界/飞满射程都会消失
    let dead = s.life <= 0 || s.travel > (s.range || 420) || s.x < 0 || s.y < 0 || s.x > WORLD_W || s.y > WORLD_H;
    // 被不可毁坏障碍物挡住
    if (!dead) {
      for (const o of obstacles) {
        const rr = o.r + s.r * 0.6;
        if (dist2(s.x, s.y, o.x, o.y) < rr * rr) { dead = true; break; }
      }
    }
    if (!dead) {
      const rr = s.r + 16;
      if (dist2(s.x, s.y, P.x, P.y) < rr * rr) {
        if (P.invuln <= 0) hurtPlayer(s.dmg);
        dead = true;
      }
    }
    if (dead) {
      if (s.sp.parent) s.sp.parent.removeChild(s.sp);
      if (!s.sp.destroyed) s.sp.destroy();
      enemyShots.splice(i, 1);
    }
  }
}

// ---------- 冲击波圈（小 Boss 技能 / Boss 技能的范围预警与爆发） ----------
function spawnShockwave(x, y, r, color = 0xffd93d, life = 0.45) {
  const g = new Graphics().circle(0, 0, r).stroke({ width: 3, color, alpha: 0.9 });
  g.position.set(x, y);
  g.scale.set(0.2);
  fxLayer.addChild(g);
  shockwaves.push({ g, t: 0, life, r });
}
function updateShockwaves(dt) {
  for (let i = shockwaves.length - 1; i >= 0; i--) {
    const s = shockwaves[i];
    s.t += dt;
    const k = clamp(s.t / s.life, 0, 1);
    s.g.scale.set(0.2 + k * 0.8);
    s.g.alpha = 1 - k;
    if (k >= 1 || s.g.destroyed) {
      if (!s.g.destroyed) { if (s.g.parent) s.g.parent.removeChild(s.g); s.g.destroy(); }
      shockwaves.splice(i, 1);
    }
  }
}

// ---------- 自定义逐帧特效（落雷 / 天降物 / 镰刀横扫） ----------
// 与 pixelfx 特效共用 effects 生命周期；tick(dt, fx) 返回 true 时提前结束。
function playCustomFx(build, ttl, tick) {
  const sp = build();
  fxLayer.addChild(sp);
  const fx = { sp, life: 0, done: false, ttl, dead: false, tick };
  effects.push(fx);
  return fx;
}
function strokePolyline(g, pts, width, color, alpha = 1) {
  g.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) g.lineTo(pts[i][0], pts[i][1]);
  g.stroke({ width, color, alpha });
}
// 从落点正上方 148px 落下的视觉：lightning=雷云+锯齿雷柱，meteor=火球，star=星屑，lava=熔岩弹
function playSkyStrike(x, y, kind = 'lightning', scale = 1) {
  const c = new Container();
  const top = -148 * scale;
  let falling = null;
  if (kind === 'lightning') {
    // 雷云：三层灰云团 + 闪电柱（外辉 / 黄芯 / 白亮芯）
    const cloud = new Graphics();
    cloud.ellipse(-26, 0, 25, 13).fill(0x697185).stroke({ width: 2, color: 0x343c4f });
    cloud.ellipse(0, -7, 31, 17).fill(0x7b8499).stroke({ width: 2, color: 0x343c4f });
    cloud.ellipse(27, 2, 22, 12).fill(0x5f687c).stroke({ width: 2, color: 0x343c4f });
    cloud.ellipse(-6, 8, 27, 9).fill(0x555e72);
    cloud.position.set(0, top);
    c.addChild(cloud);
    falling = new Graphics();
    const pts = [[0, 0], [-10, 24], [7, 40], [-8, 66], [11, 84], [-5, 112], [3, 132], [0, 148]];
    strokePolyline(falling, pts, 13 * scale, 0x7f6cff, 0.3);
    strokePolyline(falling, pts, 6 * scale, 0xffe14d, 0.95);
    strokePolyline(falling, pts, 2.2 * scale, 0xffffff, 1);
    falling.position.set(0, top);
    c.addChild(falling);
  } else {
    falling = new Graphics();
    if (kind === 'star') {
      const pts = [];
      for (let i = 0; i < 10; i++) {
        const a = -Math.PI / 2 + i * Math.PI / 5, r = (i % 2 ? 6 : 15) * scale;
        pts.push(Math.cos(a) * r, Math.sin(a) * r);
      }
      falling.poly(pts).fill(0xfff0a8).stroke({ width: 2, color: 0xffa726 });
      falling.moveTo(0, 12 * scale).lineTo(0, 62 * scale).stroke({ width: 5 * scale, color: 0xffd166, alpha: 0.45 });
    } else if (kind === 'lava') {
      falling.circle(0, 0, 15 * scale).fill(0xff5722).stroke({ width: 2, color: 0x8b1f00 });
      falling.circle(-3, -3, 7 * scale).fill(0xffc43d);
      falling.moveTo(0, 13 * scale).lineTo(0, 68 * scale).stroke({ width: 9 * scale, color: 0xff6b2c, alpha: 0.42 });
    } else {
      falling.circle(0, 0, 13 * scale).fill(0xff6b2c).stroke({ width: 2, color: 0x7a2400 });
      falling.circle(-3, -3, 6 * scale).fill(0xffd166);
      falling.moveTo(0, 12 * scale).lineTo(0, 66 * scale).stroke({ width: 8 * scale, color: 0xff9a3d, alpha: 0.4 });
    }
    falling.position.set(0, top);
    c.addChild(falling);
  }
  const ground = new Graphics().ellipse(0, 0, 30 * scale, 11 * scale)
    .fill({ color: kind === 'lightning' ? 0xfff6b0 : 0xffc43d, alpha: 0.85 });
  c.addChild(ground);
  c.position.set(x, y);
  const duration = 0.62;
  playCustomFx(() => c, duration, (dt, f) => {
    const k = clamp(f.life / duration, 0, 1);
    if (k < 0.16) {
      // 下落阶段：从云层/高空落到落点
      falling.y = top * (1 - k / 0.16);
      falling.alpha = 1;
      ground.alpha = 0;
    } else if (k < 0.34) {
      // 命中闪光：闪电额外做频闪
      falling.alpha = kind === 'lightning' && Math.floor(f.life * 46) % 2 ? 0.35 : 1;
      ground.alpha = 0.85 * (1 - (k - 0.16) / 0.18);
    } else {
      c.alpha = 1 - (k - 0.34) / 0.66;
    }
    return k >= 1;
  });
}
// 镰刀：弯月刀刃 + 短柄（刀口朝右），三把沿弧线依次横扫
function drawScythe(g) {
  g.moveTo(-20, 13).lineTo(8, -4).stroke({ width: 4.5, color: 0x7a4a22 });
  g.moveTo(-20, 13).lineTo(8, -4).stroke({ width: 1.5, color: 0xc98d53 });
  g.moveTo(4, -6)
    .quadraticCurveTo(24, -32, 44, -22)
    .quadraticCurveTo(27, -18, 22, -2)
    .quadraticCurveTo(14, -12, 4, -6)
    .fill(0xf4faff).stroke({ width: 1.8, color: 0x7fb8d8 });
  g.moveTo(9, -10).quadraticCurveTo(26, -27, 39, -22).stroke({ width: 2.4, color: 0xffffff, alpha: 0.95 });
  return g;
}
function spawnScytheSweep(x, y, ang, reach, level) {
  const c = new Container();
  const rr = reach * 0.78;
  const arc = new Graphics();
  arc.arc(0, 0, rr, -1.05, 1.05).stroke({ width: 13, color: 0x9fe8ff, alpha: 0.45 });
  arc.arc(0, 0, rr, -0.92, 0.92).stroke({ width: 3.5, color: 0xffffff, alpha: 0.85 });
  c.addChild(arc);
  const n = 3 + Math.min(2, Math.floor((level - 1) / 2));
  for (let i = 0; i < n; i++) {
    const b = drawScythe(new Graphics());
    const a = -0.95 + (n === 1 ? 0 : (i / (n - 1)) * 1.9);
    b.position.set(Math.cos(a) * rr, Math.sin(a) * rr);
    b.rotation = a + 0.3;
    b.scale.set(0.85);
    c.addChild(b);
  }
  c.position.set(x, y);
  c.rotation = ang;
  playCustomFx(() => c, 0.42, (dt, f) => {
    const k = clamp(f.life / 0.42, 0, 1);
    c.rotation = ang - 0.85 + k * 1.7;
    c.alpha = k < 0.12 ? k / 0.12 : 1 - (k - 0.12) / 0.88;
    return k >= 1;
  });
}

// ---------- 加载 pixelfx 精灵图（并行） ----------
// 字段说明：json/fps/loop/scale 同旧；以下为可选扩展（旧 6 组不填 → 行为完全不变）：
//   pivot: true     —— 按 json.meta.pixelfx.pivot 换算 anchor（命中点 / 脚底对齐用）
//   anchor: [x, y]  —— 显式 anchor（精灵表 pivot 被裁切掉或需对齐视觉中心时用）
//   cropH: n        —— 只取每帧顶部 n 行（素材底部烘焙了地影 / 地面光时，飞行弹体不想要它）
async function loadFX() {
  const defs = {
    xp:      { json: 'xp-orb',          fps: 30, loop: true,  scale: 0.78 },
    collect: { json: 'collect-burst',   fps: 30, loop: false, scale: 0.7 },
    pow:     { json: 'cartoon-pow',     fps: 30, loop: false, scale: 0.85 },
    boom:    { json: 'small-explosion', fps: 30, loop: false, scale: 0.62, tint: true },
    heart:   { json: 'heart-pickup',    fps: 30, loop: true,  scale: 0.95 },
    star:    { json: 'power-star',      fps: 30, loop: false, scale: 0.8 },
    // —— 打击反馈三件套（pivot = 命中点，朝右绘制，用命中来向旋转）——
    // 注：playFx 里实际缩放 = opt.scale × def.scale，下面 scale 已按「峰值画面尺寸 ≈ 旧 pow 命中特效」校准
    hitSpark:   { json: 'hit-spark',   fps: 30, loop: false, scale: 1.35, pivot: true },
    critHit:    { json: 'crit-hit',    fps: 30, loop: false, scale: 1.1,  pivot: true },
    poof:       { json: 'poof',        fps: 30, loop: false, scale: 1.3,  pivot: true },
    // —— 怪物替换试点（正面绘制，无方向）——
    // 体型放大（0.62→0.95 / 0.66→1.0）：与 78px 高的奶龙主角同级，不再显得像小不点
    slime:      { json: 'slime',       fps: 30, loop: true,  scale: 1.0,  anchor: [0.5, 0.818], ground: true },
    bat:        { json: 'bat',         fps: 30, loop: true,  scale: 1.0,  anchor: [0.5, 0.5] },
    // 暗影蝙蝠弹体：复用同一张 bat 精灵表，缩小并锚在脚底，避免和敌人蝙蝠同尺寸
    batProj:    { json: 'bat',         fps: 30, loop: true,  scale: 0.32, anchor: [0.5, 0.9] },
    // —— 新增怪物（中后期出场）：幽灵（远程）/ 毒蛙（跳跃突进）/ 鬼火（高速速射）/ 水母（环形弹幕）——
    ghost:      { json: 'ghost',       fps: 30, loop: true,  scale: 1.3,  anchor: [0.5, 0.9],   ground: true },
    frog:       { json: 'frog',        fps: 30, loop: true,  scale: 1.15, anchor: [0.5, 0.909], ground: true },
    wisp:       { json: 'wisp',        fps: 30, loop: true,  scale: 0.95, anchor: [0.5, 0.923], ground: true },
    jellyfish:  { json: 'jellyfish',   fps: 30, loop: true,  scale: 0.85, anchor: [0.5, 0.5] },
    // —— 弹体试点（朝右绘制，pivot = 弹头/前沿）——
    fireball:   { json: 'fireball',    fps: 30, loop: true,  scale: 0.5 },
    iceLance:   { json: 'ice-lance',   fps: 30, loop: true,  scale: 0.42 },
    energyDisc: { json: 'energy-disc', fps: 30, loop: true,  scale: 0.55 },
    // 金币素材 y48–49 有烘焙地影：裁掉底部 14 行（coin 占 y16–41，中间 y42–47 为空），anchor 对准金币中心 (28, 28.5)
    coinSpin:   { json: 'coin-spin',   fps: 30, loop: true,  scale: 0.9,  cropH: 42, anchor: [0.5, 0.678] },
    // 法球素材 y76+ 有地面紫光、pivot 在地面线 (68,104)：裁掉底部 36 行，anchor 对准法球中心 (68, 52)
    arcaneOrb:  { json: 'arcane-orb',  fps: 30, loop: true,  scale: 0.5,  cropH: 76, anchor: [0.5, 0.684] },
    // 爪击素材 pivot 在攻击者脚底 (36,84)、爪痕在右上：弹体用爪痕视觉中心 (68, 63) 作 anchor
    clawSwipe:  { json: 'claw-swipe',  fps: 30, loop: false, scale: 0.75, anchor: [0.531, 0.656] },
  };
  await Promise.all(Object.keys(defs).map(async (key) => {
    const d = defs[key];
    const [json, base] = await Promise.all([
      fetch(`./assets/fx/${d.json}.json`).then(r => r.json()),
      Assets.load(`./assets/fx/${d.json}.png`),
    ]);
    const meta = json.meta?.pixelfx || {};
    const fh = d.cropH && meta.frameSize ? Math.min(d.cropH, meta.frameSize[1]) : null;
    const frames = json.frames.map(f => new Texture({
      source: base.source,
      frame: new Rectangle(f.frame.x, f.frame.y, f.frame.w, fh ? Math.min(fh, f.frame.h) : f.frame.h),
    }));
    let anchor = d.anchor || null;
    if (!anchor && d.pivot && meta.pivot && meta.frameSize) {
      anchor = [meta.pivot[0] / meta.frameSize[0], meta.pivot[1] / (fh || meta.frameSize[1])];
    }
    fxTextures[key] = { frames, fps: meta.fps || d.fps, loop: d.loop ?? meta.loop, scale: d.scale, tint: d.tint, anchor, ground: !!d.ground };
  }));
}

// ---------- 加载 9 只奶龙立绘 ----------
async function loadCharacters() {
  await Promise.all(CHARACTERS.map(async (c) => {
    try {
      charTextures[c.id] = await Assets.load(`./assets/characters/${c.id}.png`);
    } catch (e) {
      console.warn('角色立绘加载失败:', c.id, e);
    }
  }));
}

// ---------- 本地存档 ----------
function loadSave() {
  try {
    const b = +localStorage.getItem(LS_BEST);
    if (Number.isFinite(b) && b > bestWave) bestWave = b;
    // 解锁存档：奶霸 / 奶凰 / 四位旁亲
    const u = JSON.parse(localStorage.getItem(LS_UNLOCK) || 'null');
    if (u && typeof u === 'object') {
      unlocked = { boss: !!u.boss, phoenix: !!u.phoenix, frog: !!u.frog, frogkid: !!u.frogkid, egg: !!u.egg, mouse: !!u.mouse };
    }
    // 旁亲解锁进度（按角色分别记录）
    const sp = JSON.parse(localStorage.getItem(LS_SIDE_PROGRESS) || 'null');
    if (sp && typeof sp === 'object') {
      const norm = (o) => {
        const out = {};
        if (o && typeof o === 'object') for (const k of Object.keys(o)) if (Number.isFinite(+o[k])) out[k] = Math.max(0, Math.floor(+o[k]));
        return out;
      };
      sideProgress = { kills: norm(sp.kills), wave: norm(sp.wave), clears: norm(sp.clears) };
    }
    const cid = localStorage.getItem(LS_CHAR);
    const c = CHARACTERS.find(x => x.id === cid);
    if (c && !isCharLocked(c)) pendingChar = c; // 已保存角色若未解锁则回退默认
    const m = localStorage.getItem(LS_MODE);
    if (m === 'limited' || m === 'endless') pendingMode = m;
    // 融合图鉴存档：只保留仍存在的融合神兵 key
    const fu = JSON.parse(localStorage.getItem(LS_FUSION) || 'null');
    if (fu && typeof fu === 'object') {
      fusionUnlocked = {};
      for (const k of Object.keys(fu)) if (fu[k] && WEAPONS[k] && WEAPONS[k].fusion) fusionUnlocked[k] = true;
    }
  } catch (e) { /* 隐私模式忽略 */ }
}
function saveBest() { try { localStorage.setItem(LS_BEST, String(bestWave)); } catch (e) { /* ignore */ } }
function saveLastChar() { try { localStorage.setItem(LS_CHAR, selectedChar.id); } catch (e) { /* ignore */ } }
function saveMode() { try { localStorage.setItem(LS_MODE, pendingMode); } catch (e) { /* ignore */ } }
function saveUnlock() { try { localStorage.setItem(LS_UNLOCK, JSON.stringify(unlocked)); } catch (e) { /* ignore */ } }
function saveSideProgress() { try { localStorage.setItem(LS_SIDE_PROGRESS, JSON.stringify(sideProgress)); } catch (e) { /* ignore */ } }
// 解锁角色（幂等）：返回 true 表示本次是新解锁
function unlockChar(id) {
  if (!(id in unlocked)) return false;
  const isNew = !unlocked[id];
  unlocked[id] = true;
  saveUnlock();
  if (isNew) { try { refreshCharGrid(); } catch (e) { /* 选角界面尚未初始化 */ } }
  return isNew;
}
// 旁亲解锁：仅普通奶龙（不含奶霸/奶凰/旁亲自身）触发。传入当前单局数据，刷新历史最好进度并解锁达标者。
// 返回本次新解锁的角色 id 列表（供提示用）。
function checkSideUnlocks(run) {
  if (!selectedChar || !isNormalChar(selectedChar)) return [];
  const hero = selectedChar.id;
  let changed = false;
  if (run && Number.isFinite(run.kills)) {
    const v = Math.max(0, Math.floor(run.kills));
    if (v > (sideProgress.kills[hero] || 0)) { sideProgress.kills[hero] = v; changed = true; }
  }
  if (run && Number.isFinite(run.wave)) {
    const v = Math.max(0, Math.floor(run.wave));
    if (v > (sideProgress.wave[hero] || 0)) { sideProgress.wave[hero] = v; changed = true; }
  }
  if (run && run.cleared) { sideProgress.clears[hero] = (sideProgress.clears[hero] || 0) + 1; changed = true; }
  if (changed) saveSideProgress();
  const newly = [];
  for (const s of SIDE_UNLOCKS) {
    if (s.hero !== hero || unlocked[s.id]) continue; // 只认绑定的具体奶龙
    const bucket = s.kind === 'kills' ? sideProgress.kills : s.kind === 'wave' ? sideProgress.wave : sideProgress.clears;
    const cur = bucket[hero] || 0;
    if (cur >= s.need && unlockChar(s.id)) newly.push(s.id);
  }
  return newly;
}
function updateBestRecord() {
  const el = $('#best-record');
  if (el) el.textContent = bestWave > 1 ? `🏆 最高纪录：第 ${bestWave} 波` : '🏆 还没留下纪录，冲吧！';
}

// ---------- 局数模式选择 ----------
function syncModePicker() {
  document.querySelectorAll('#mode-picker .mode-btn').forEach((b) => {
    const on = b.dataset.mode === pendingMode;
    b.classList.toggle('active', on);
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
  const hint = $('#mode-hint');
  if (hint) hint.textContent = pendingMode === 'limited'
    ? `有限模式：共 ${LIMITED_WAVES} 波，第 20 波击败死神即通关`
    : '无限模式：波次无上限，每 20 波死神都会再度降临';
}
function bindModePicker() {
  const picker = $('#mode-picker');
  if (!picker) return;
  picker.querySelectorAll('.mode-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const m = btn.dataset.mode;
      if (m !== 'limited' && m !== 'endless') return;
      pendingMode = m;
      saveMode();
      syncModePicker();
      SFX.select();
    });
  });
  syncModePicker();
}

// ---------- 角色选择界面 ----------
let pendingChar = CHARACTERS[0];
const charCardInner = (c) => {
  const locked = isCharLocked(c);
  return `
      <span class="badge">${locked ? '🔒' : c.emoji}</span>
      <img src="./assets/characters/${c.id}.png" alt="${c.name}">
      <div class="cn">${c.name}</div>
      <div class="cl">${locked ? '未解锁' : c.label}</div>`;
};
// 按当前解锁状态刷新选角卡（锁定：剪影+🔒，不可选中；解锁后立即恢复正常卡片）
function refreshCharGrid() {
  const grid = $('#char-grid');
  if (!grid) return;
  if (isCharLocked(pendingChar)) pendingChar = CHARACTERS.find(c => !isCharLocked(c)) || CHARACTERS[0];
  grid.querySelectorAll('.char-card').forEach((el) => {
    const c = CHARACTERS.find(x => x.id === el.dataset.id);
    if (!c) return;
    const locked = isCharLocked(c);
    el.className = 'char-card' + (c.id === pendingChar.id ? ' active' : '') + (c.boss ? ' boss-card' : '') + (locked ? ' locked' : '');
    el.innerHTML = charCardInner(c);
    el.title = locked ? (UNLOCK_HINT[c.unlock] || '未解锁').replace(/<[^>]+>/g, '') : '';
  });
  renderCharDetail(pendingChar);
}
function initCharSelect() {
  const grid = $('#char-grid');
  grid.innerHTML = '';
  if (!CHARACTERS.some(c => c.id === pendingChar.id) || isCharLocked(pendingChar)) pendingChar = CHARACTERS.find(c => !isCharLocked(c)) || CHARACTERS[0];
  CHARACTERS.forEach((c) => {
    const el = document.createElement('div');
    el.className = 'char-card';
    el.dataset.id = c.id;
    el.addEventListener('click', () => {
      if (isCharLocked(c)) {
        // 未解锁：只展示解锁条件，不选中、不显示技能与属性
        renderCharDetail(c);
        return;
      }
      pendingChar = c;
      SFX.select();
      grid.querySelectorAll('.char-card').forEach(x => x.classList.remove('active'));
      el.classList.add('active');
      renderCharDetail(c);
      const input = $('#hero-name-input');
      // 若用户未改过名字，跟随新选中的奶龙
      if (!input.dataset.edited) input.value = c.name;
    });
    grid.appendChild(el);
  });
  refreshCharGrid();
  const input = $('#hero-name-input');
  input.value = pendingChar.name;
  input.addEventListener('input', () => { input.dataset.edited = '1'; });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') confirmCharacter(); });
  $('#btn-to-select').addEventListener('click', () => {
    SFX.select();
    state = 'select';
    dom.menu.style.display = 'none';
    dom.select.style.display = 'flex';
    refreshCharGrid(); // 解锁状态可能在本局通关后变化
    const inp = $('#hero-name-input');
    inp.value = inp.dataset.edited ? inp.value : pendingChar.name;
    inp.focus();
  });
  $('#btn-start').addEventListener('click', confirmCharacter);
  const backBtn = $('#btn-select-back');
  if (backBtn) backBtn.addEventListener('click', backToMenuFromSelect);
}

// 选角界面 → 返回主页（选角不再是一条单行道）
function backToMenuFromSelect() {
  if (state !== 'select') return;
  SFX.select();
  const sel = $('#select'), menu = $('#menu');
  if (sel) sel.style.display = 'none';
  if (menu) menu.style.display = 'flex';
  state = 'menu';
  updateBestRecord();
}

function renderCharDetail(c) {
  const locked = isCharLocked(c);
  const img = $('#sel-hero-img');
  img.src = `./assets/characters/${c.id}.png`;
  img.classList.toggle('locked', locked);
  $('#sel-hero-name').textContent = c.name;
  $('#sel-hero-tag').textContent = locked ? '🔒 该角色尚未解锁' : c.tagline;
  const box = document.querySelector('#select .sel-skill-box');
  if (box) box.classList.toggle('locked', locked);
  if (locked) {
    // 未解锁：隐藏技能名称、描述与属性，只给出解锁条件
    $('#sel-skill-name').textContent = '🔒 技能未解锁';
    // 解锁提示里含 <b> 角色名（静态可信 HTML），用 innerHTML 渲染成加粗而不是显示字面标签
    $('#sel-skill-desc').innerHTML = UNLOCK_HINT[c.unlock] || '通关有限模式后解锁';
    $('#sel-stats').innerHTML = '<div style="grid-column:1/-1">解锁后可查看技能与属性</div>';
    return;
  }
  $('#sel-skill-name').textContent = `${c.emoji} ${c.skillName}`;
  $('#sel-skill-desc').textContent = c.skillDesc;
  const b = c.base;
  $('#sel-stats').innerHTML = `
    <div>生命 <b>${b.maxHp}</b></div>
    <div>移速 <b>${b.speed}</b></div>
    <div>伤害 <b>×${b.damage}</b></div>
    <div>拾取 <b>×${b.pickup}</b></div>
    <div>护甲 <b>${b.armor}</b></div>
    <div>初始武器 <b>${WEAPONS[c.weapon]?.name || '—'}</b></div>`;
}

function confirmCharacter() {
  if (isCharLocked(pendingChar)) pendingChar = CHARACTERS.find(c => !isCharLocked(c)) || CHARACTERS[0];
  const input = $('#hero-name-input');
  selectedChar = pendingChar;
  gameMode = pendingMode;
  heroName = (input.value || '').trim().slice(0, 10) || selectedChar.name;
  startGame();
}

// 播放一个 pixelfx 特效；tracked=false 的特效由调用方自行销毁（如地面爱心）
function playFx(key, x, y, opt = {}) {
  if (perfMode && PERF_SKIP_FX.has(key)) return null; // 性能模式：跳过命中粒子
  const d = fxTextures[key];
  if (!d) return null;
  const sp = new AnimatedSprite(d.frames);
  if (d.anchor) sp.anchor.set(d.anchor[0], d.anchor[1]); // 新特效：pivot/视觉中心对齐；旧 6 组无 anchor → 仍居中
  else sp.anchor.set(0.5);
  sp.position.set(x, y);
  sp.scale.set((opt.scale || 1) * d.scale);
  const fps = opt.fps || d.fps;
  sp.animationSpeed = fps / 60;
  sp.loop = opt.loop ?? d.loop;
  if (opt.tint != null) sp.tint = opt.tint;
  if (opt.rot != null) sp.rotation = opt.rot;
  if (opt.alpha != null) sp.alpha = opt.alpha;
  const duration = d.frames.length / Math.max(1, fps);
  const ttl = opt.ttl ?? (sp.loop ? (opt.maxLife ?? 8) : duration + 0.5);
  const fx = { sp, life: 0, done: false, ttl, dead: false };
  sp.onComplete = () => { fx.done = true; };
  sp.play();
  fxLayer.addChild(sp);
  if (opt.tracked !== false) effects.push(fx);
  return fx;
}
function destroyFx(f) {
  if (!f || f.dead) return;
  f.dead = true;
  if (f.sp) {
    try { f.sp.stop(); } catch (e) { /* ignore */ }
    if (f.sp.parent) f.sp.parent.removeChild(f.sp);
    if (!f.sp.destroyed) f.sp.destroy({ children: true });
  }
}

// ---------- UI 绑定（缓存 DOM 节点） ----------
function bindUI() {
  dom.hud = $('#hud');
  dom.hpWrap = $('#hp-wrap');
  dom.hpFill = $('#hp-fill'); dom.hpText = $('#hp-text');
  dom.xpFill = $('#xp-fill'); dom.lvText = $('#lv-text');
  dom.waveText = $('#wave-text'); dom.waveMod = $('#wave-mod'); dom.surgeChip = $('#surge-chip'); dom.featureChip = $('#feature-chip'); dom.killText = $('#kill-text'); dom.timeText = $('#time-text');
  dom.waveTimer = $('#wave-timer'); dom.coinText = $('#coin-text');
  dom.weaponList = $('#weapon-list');
  dom.synergyList = $('#synergy-list');
  dom.menu = $('#menu'); dom.select = $('#select'); dom.levelup = $('#levelup'); dom.gameover = $('#gameover');
  dom.shop = $('#shop'); dom.pause = $('#pause'); dom.revive = $('#revive'); dom.victory = $('#victory');
  dom.cards = $('#cards');
  dom.goStats = $('#go-stats');
  dom.lvUpNum = $('#lv-up-num'); dom.lvUpLeft = $('#lv-up-left');
  dom.shopWave = $('#shop-wave'); dom.shopCoins = $('#shop-coins');
  dom.shopOwned = $('#shop-owned'); dom.shopOwnCount = $('#shop-own-count');
  dom.shopStats = $('#shop-stats'); dom.shopSynergy = $('#shop-synergy');
  dom.shopItems = $('#shop-items');
  dom.shopRefreshBtn = $('#btn-shop-refresh');
  dom.shopTemperBtn = $('#btn-shop-temper');
  // btn-start 已在 initCharSelect 绑定到 confirmCharacter；btn-restart 用当前角色直接重开
  $('#btn-restart').addEventListener('click', startGame);
  $('#btn-victory-restart').addEventListener('click', startGame);
  $('#btn-victory-menu').addEventListener('click', quitToMenu);
  const ruBtn = $('#btn-reunion-continue');
  if (ruBtn) ruBtn.addEventListener('click', closeReunion);
  // 折扣券提示条为自动生效展示，不绑定点击
  const chestOk = $('#btn-chest-ok');
  if (chestOk) chestOk.addEventListener('click', () => closeChest());
  $('#btn-shop-next').addEventListener('click', closeShop);
  $('#btn-shop-refresh').addEventListener('click', refreshShop);
  if (dom.shopTemperBtn) dom.shopTemperBtn.addEventListener('click', temperCoin);
  $('#btn-resume').addEventListener('click', resumeGame);
  $('#btn-quit-menu').addEventListener('click', quitToMenu);
  // 诗句复活挑战
  $('#btn-rv-reroll').addEventListener('click', rerollRevive);
  $('#btn-rv-giveup').addEventListener('click', giveUpRevive);
  // HUD 右上角暂停按钮（点击/触屏均可；按钮在 paused/levelup/shop 时被 overlay 盖住，不会误触）
  dom.pauseBtn = $('#btn-pause');
  if (dom.pauseBtn) {
    dom.pauseBtn.addEventListener('click', (e) => { e.currentTarget.blur(); pauseGame(); });
    dom.pauseBtn.addEventListener('pointerdown', (e) => { e.stopPropagation(); });
  }
}

function digitIndex(e) {
  if (e.code && e.code.startsWith('Digit')) { const n = +e.code.slice(5); if (n >= 1 && n <= 9) return n - 1; }
  if (e.code && e.code.startsWith('Numpad')) { const n = +e.code.slice(6); if (n >= 1 && n <= 9) return n - 1; }
  if (e.key >= '1' && e.key <= '9') return +e.key - 1;
  return -1;
}

function bindKeys() {
  window.addEventListener('keydown', e => {
    const tgt = e.target;
    const typing = !!(tgt && (tgt.tagName === 'INPUT' || tgt.tagName === 'TEXTAREA'));
    // Esc 优先于输入框判断：选角界面名字框默认聚焦，Esc 仍应能返回主页
    if (e.code === 'Escape') {
      if (state === 'playing') { pauseGame(); e.preventDefault(); return; }
      if (state === 'paused') { resumeGame(); e.preventDefault(); return; }
      if (state === 'shop') { closeShop(); e.preventDefault(); return; }
      if (state === 'select') { backToMenuFromSelect(); e.preventDefault(); return; }
    }
    if (typing) return;
    // P 键与 Esc 等价：暂停 / 继续（部分 iframe / 浏览器里 Esc 被外层吞掉）
    if (e.code === 'KeyP') {
      if (state === 'playing') { pauseGame(); e.preventDefault(); return; }
      if (state === 'paused') { resumeGame(); e.preventDefault(); return; }
    }
    if (state === 'paused') {
      if (e.code === 'Enter' || e.code === 'Space') { resumeGame(); e.preventDefault(); }
      return;
    }
    if (state === 'gameover') {
      if (e.code === 'Enter') { startGame(); e.preventDefault(); }
      return;
    }
    const digit = digitIndex(e);
    if (state === 'revive') {
      // 诗句挑战：1–4 选择答案，R 换一首，Esc 放弃复活
      if (digit >= 0 && digit < 4) { answerRevive(digit); e.preventDefault(); return; }
      if (e.code === 'KeyR') { rerollRevive(); e.preventDefault(); return; }
      if (e.code === 'Escape') { giveUpRevive(); e.preventDefault(); return; }
      return;
    }
    if (state === 'chest') {
      if (e.code === 'Enter' || e.code === 'Space') {
        const okBtn = $('#btn-chest-ok');
        if (okBtn && okBtn.classList.contains('hidden')) finishChestRoll(); else closeChest();
        e.preventDefault();
      }
      return;
    }
    if (state === 'levelup') {
      if (digit >= 0 && digit < 3) { chooseCard(digit); e.preventDefault(); return; }
      if (e.code === 'Enter') { chooseCard(0); e.preventDefault(); }
      return;
    }
    if (state === 'shop') {
      if (digit >= 0 && digit < 6) { buyShopItem(digit); e.preventDefault(); return; }
      if (e.code === 'Enter') { closeShop(); e.preventDefault(); }
      return;
    }
    if (state !== 'playing') return;
    keys[e.code] = true;
    if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)) e.preventDefault();
  });
  window.addEventListener('keyup', e => { keys[e.code] = false; });
  // 失焦清空按键，避免"卡键"
  window.addEventListener('blur', () => { keys = {}; touchActive = false; touchVec.x = 0; touchVec.y = 0; });
  // 切换后台暂停 BGM（并清空按键；战斗中自动暂停）
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      keys = {};
      stopBGM();
      if (state === 'playing') pauseGame();
    } else if (state === 'playing') {
      startBGM();
    }
  });
}

// ---------- 触屏虚拟摇杆（左下角，pointer 事件） ----------
function initJoystick() {
  const el = $('#joystick');
  const base = $('#joystick-base');
  const knob = $('#joystick-knob');
  if (!el || !base || !knob) return;
  const isTouch = (window.matchMedia && window.matchMedia('(pointer: coarse)').matches) || ('ontouchstart' in window);
  if (isTouch) el.style.display = 'block';
  let pid = null, cx = 0, cy = 0;
  const R = 44;
  const onDown = (e) => {
    if (pid !== null) return;
    pid = e.pointerId;
    const rect = base.getBoundingClientRect();
    cx = rect.left + rect.width / 2;
    cy = rect.top + rect.height / 2;
    if (el.setPointerCapture) { try { el.setPointerCapture(pid); } catch (err) { /* ignore */ } }
    onMove(e);
    e.preventDefault();
  };
  const onMove = (e) => {
    if (pid === null || e.pointerId !== pid) return;
    let dx = e.clientX - cx, dy = e.clientY - cy;
    const len = Math.sqrt(dx * dx + dy * dy);
    if (len > R) { dx = dx / len * R; dy = dy / len * R; }
    knob.style.transform = `translate(${dx}px, ${dy}px)`;
    touchVec.x = dx / R;
    touchVec.y = dy / R;
    touchActive = len > 6;
    e.preventDefault();
  };
  const onUp = (e) => {
    if (pid === null || (e.pointerId !== undefined && e.pointerId !== pid)) return;
    pid = null;
    touchActive = false;
    touchVec.x = 0; touchVec.y = 0;
    knob.style.transform = 'translate(0px, 0px)';
  };
  el.addEventListener('pointerdown', onDown);
  el.addEventListener('pointermove', onMove);
  el.addEventListener('pointerup', onUp);
  el.addEventListener('pointercancel', onUp);
  el.addEventListener('lostpointercapture', onUp);
}

// ---------- 开始 / 重置 ----------
function cleanupWorld() {
  for (const f of effects) destroyFx(f);
  for (const e of enemies) {
    if (e.sprite && !e.sprite.destroyed) {
      if (e.sprite.parent) e.sprite.parent.removeChild(e.sprite);
      e.sprite.destroy({ children: true });
    }
  }
  for (const p of projectiles) {
    if (p.sp && !p.sp.destroyed) { if (p.sp.parent) p.sp.parent.removeChild(p.sp); p.sp.destroy(); }
    if (p.aura && !p.aura.destroyed) { if (p.aura.parent) p.aura.parent.removeChild(p.aura); p.aura.destroy(); }
  }
  for (const o of orbs) {
    if (o.sp && !o.sp.destroyed) { if (o.sp.parent) o.sp.parent.removeChild(o.sp); o.sp.destroy(); }
  }
  for (const p of pickups) {
    if (p.fx) destroyFx(p.fx);
    else if (p.sp && !p.sp.destroyed) { if (p.sp.parent) p.sp.parent.removeChild(p.sp); p.sp.destroy({ children: true }); }
  }
  for (const d of dmgTexts) releaseText(d.txt);
  for (const s of structures) {
    if (s.el && !s.el.destroyed) { if (s.el.parent) s.el.parent.removeChild(s.el); s.el.destroy({ children: true }); }
  }
  for (const key in orbitByWeapon) {
    for (const sp of orbitByWeapon[key]) {
      if (!sp.destroyed) { if (sp.parent) sp.parent.removeChild(sp); sp.destroy(); }
    }
  }
  for (const key in turrets) {
    for (const t of turrets[key]) {
      if (t.g && !t.g.destroyed) { if (t.g.parent) t.g.parent.removeChild(t.g); t.g.destroy(); }
    }
  }
  turrets = {};
  for (const v of vortices) {
    if (v.g && !v.g.destroyed) { if (v.g.parent) v.g.parent.removeChild(v.g); v.g.destroy(); }
  }
  vortices = [];
  clearEnemyShots();
  clearObstacles();
  clearLandmarks();
  for (const s of shockwaves) {
    if (s.g && !s.g.destroyed) { if (s.g.parent) s.g.parent.removeChild(s.g); s.g.destroy(); }
  }
  enemies = []; projectiles = []; orbs = []; effects = []; dmgTexts = []; pickups = []; structures = []; shockwaves = [];
  orbitByWeapon = {}; orbitTrackSeq = 0; orbitAngle = 0; rageT = 0;
  for (const key in awakenFx) {
    const g = awakenFx[key];
    if (g && !g.destroyed) { if (g.parent) g.parent.removeChild(g); g.destroy(); }
  }
  awakenFx = {};
  if (perkAura && !perkAura.destroyed) { if (perkAura.parent) perkAura.parent.removeChild(perkAura); perkAura.destroy(); }
  perkAura = null;
  if (playerSprite && !playerSprite.destroyed) {
    if (playerSprite.parent) playerSprite.parent.removeChild(playerSprite);
    playerSprite.destroy({ children: true });
  }
  playerSprite = null;
  if (obstacleLayer) obstacleLayer.removeChildren();
  if (landmarkLayer) landmarkLayer.removeChildren();
  structLayer.removeChildren();
  entityLayer.removeChildren();
  fxLayer.removeChildren();
  uiLayer.removeChildren();
}

// 指定种子重开：调试钩子用，绕过 URL 种子直接以给定种子开局
function startGameWithSeed(seed) {
  seedOverride = seed >>> 0;
  startGame();
  seedOverride = null;
}
let seedOverride = null;
function startGame() {
  SFX.select();
  // 种子化：优先调试指定种子，其次 URL ?seed=，否则每局用新种子
  resetRng(seedOverride != null ? seedOverride : (urlSeed != null ? urlSeed : (Date.now() >>> 0)));
  cleanupWorld();
  keys = {};
  touchActive = false; touchVec.x = 0; touchVec.y = 0;
  pendingLevelUps = 0; currentChoices = [];
  for (const k in hudCache) delete hudCache[k];
  hudTimer = 0;

  const b = selectedChar.base;
  const startWeapon = selectedChar.weapon;
  Object.assign(P, {
    x: WORLD_W / 2, y: WORLD_H / 2, vx: 0, vy: 0,
    hp: b.maxHp, maxHp: b.maxHp, speed: b.speed,
    damage: b.damage, fireRate: b.fireRate, pickup: b.pickup, armor: b.armor, regen: b.regen,
    level: 1, xp: 0, xpNext: XP_NEXT_BASE, invuln: 0, facing: 1, hitSquash: 0, freezeT: 0, burnT: 0, burnAcc: 0,
    weapons: { [startWeapon]: { level: 1, cd: 0, paid: weaponPrice(startWeapon, 1, 1, 1) } },
    mods: { extraShots: 0, bounce: 0, pierceBonus: 0, reflect: 0, lifesteal: 0, maxHpBonus: 0, shield: 0 },
    coinTemper: 0,
  });
  // 角色专属开局加成（统一只带 1 把武器）
  if (selectedChar.perk === 'satchel') P.weapons[startWeapon].level = 2; // 旅行奶龙：初始护航泡泡 Lv.2
  refreshSynergy(); // 计算初始羁绊
  wave = 1; waveTimer = 0; waveDuration = 26; spawnAcc = 0; kills = 0; elapsed = 0; coins = 0; bossAlive = false; shake = 0; runComplete = false; gameMode = pendingMode;
  waveMod = null; // 第 1–4 波为新手期，无波次变异
  perfLowT = 0; perfHighT = 0; perfNoGainT = 0; perfDisabled = false; // 性能模式计时/本局禁用状态每局重置
  // 折扣券 / 怪物宝箱 / 特殊技能掉落：每局重置
  coupons = { skill: false, refresh: false }; shopCoupon = null;
  hideAwakenNotice(); lastAwakenKey = '';
  chestGrace = 0; chestOpen = false; chestResult = null; magnetT = 0;
  powerStats = { dropped: 0, magnet: 0, clear: 0, shield: 0 };
  if (chestRollTimer) { clearInterval(chestRollTimer); chestRollTimer = null; }
  const chestEl = $('#chest'); if (chestEl) chestEl.classList.remove('show');
  revivesLeft = REVIVE_MAX; reviveQuiz = null; reviveWrong = 0; reviveTime = 0; reviveRerollLeft = 1; reviveLastTitle = '';
  rageT = 0;
  giftStats = { spawned: 0, picked: 0, coin: 0, heal: 0, xp: 0, rage: 0, coinTotal: 0, xpTotal: 0 };
  // 第 1 波地图主题（随机起点，之后每波轮换）
  themeOffset = randInt(0, THEME_KEYS.length - 1);
  featureLavaBursts = 0;
  clearFeatureMap();
  applyTheme(THEME_KEYS[(themeOffset + wave - 1) % THEME_KEYS.length]);
  spawnObstacles(); // 不可毁坏障碍物（与主题对应）
  spawnLandmarks(); // 大型地标：湖泊 / 喷泉（每波随机）
  spawnStructures(); // 每波开始：清掉旧建筑并随机生成 10–14 个新建筑
  camX = P.x - app.screen.width / 2; camY = P.y - app.screen.height / 2;
  perkState = { sunrise: 0, sleepCd: 0, sleepActive: 0, crit: selectedChar.perk === 'champion' ? 0.25 : 0, critPicks: 0, phoenixUsed: false, dashT: 0, dashVx: 0, dashVy: 0, dashHit: null };

  playerSprite = makeNailong(charTextures[selectedChar.id], selectedChar.size || 1);
  playerSprite.position.set(P.x, P.y);
  entityLayer.addChild(playerSprite);

  state = 'playing';
  dom.menu.style.display = 'none';
  dom.select.style.display = 'none';
  dom.gameover.style.display = 'none';
  if (dom.victory) dom.victory.style.display = 'none';
  dom.levelup.style.display = 'none';
  dom.shop.style.display = 'none';
  dom.pause.style.display = 'none';
  dom.revive.style.display = 'none';
  const ru = $('#reunion'); if (ru) ru.classList.remove('show');
  showHud(true);
  $('#hero-name-tag').textContent = '🦖 ' + heroName;
  $('#perk-chip').innerHTML = `${selectedChar.emoji} <b>${selectedChar.skillName}</b> · ${selectedChar.skillDesc}`;
  saveLastChar();
  updateHUD(); updateWeaponList();
  SFX.wave(); startBGM();
  showBanner(`${heroName} · ${gameMode === 'limited' ? `第 1/${LIMITED_WAVES} 波` : '无限模式 · 第 1 波'} · ${THEMES[currentTheme].emoji}${THEMES[currentTheme].name}`);
}

function showBanner(text) {
  const b = $('#banner');
  b.textContent = text;
  b.classList.remove('show');
  void b.offsetWidth;
  b.classList.add('show');
}
// ---------- 融合奥义 / 血月降临：大字横幅 + 全屏闪光 + 多层冲击环 + 音效 ----------
let ultBannerTimer = null;
function showUltBanner(title, sub = '', color = '#ffe27a') {
  const el = $('#ult-banner');
  if (!el) return;
  el.style.color = color;
  el.innerHTML = sub ? `${title}<small>${sub}</small>` : title;
  el.classList.remove('show');
  void el.offsetWidth;
  el.classList.add('show');
  clearTimeout(ultBannerTimer);
  ultBannerTimer = setTimeout(() => el.classList.remove('show'), 1300);
}
let fusionFlashTimer = null;
function flashScreen() {
  if (reduceMotion) return;
  const el = $('#fusion-flash');
  if (!el) return;
  el.classList.remove('show');
  void el.offsetWidth;
  el.classList.add('show');
  clearTimeout(fusionFlashTimer);
  fusionFlashTimer = setTimeout(() => el.classList.remove('show'), 620);
}
function sfxUlt() { SFX.ult(); }
// 多层冲击环：三圈同心扩散 + 8 道放射光线 + 旋转，用于融合奥义 / Boss 二阶段 / 血月降临
function ultShockRing(x, y, r, colorOuter = 0xffd54a, colorInner = 0xc084ff, dur = 0.62) {
  if (perfMode) return null;
  const g = new Graphics();
  g.circle(0, 0, r).stroke({ width: 7, color: colorOuter, alpha: 0.85 });
  g.circle(0, 0, r * 0.72).stroke({ width: 4, color: colorInner, alpha: 0.7 });
  g.circle(0, 0, r * 0.42).stroke({ width: 2.5, color: 0xffffff, alpha: 0.62 });
  for (let i = 0; i < 8; i++) {
    const a = i * Math.PI / 4;
    g.moveTo(Math.cos(a) * r * 0.36, Math.sin(a) * r * 0.36).lineTo(Math.cos(a) * r * 0.98, Math.sin(a) * r * 0.98)
      .stroke({ width: 3, color: colorOuter, alpha: 0.55 });
  }
  g.position.set(x, y);
  g.scale.set(0.25);
  return playCustomFx(() => g, dur, (dtx, f) => {
    const k = clamp(f.life / dur, 0, 1);
    const e = 1 - Math.pow(1 - k, 2.4);
    g.scale.set(0.25 + e * 0.85);
    g.alpha = (1 - k) * 0.95;
    g.rotation += dtx * 1.1;
    return k >= 1;
  });
}
// 延迟范围爆发（用于融合奥义的连段：先闪一轮，0.3~0.5s 后第二段）
function scheduleAoe(x, y, r, dmgVal, sd, delay, opts = {}) {
  const marker = new Graphics();
  marker.visible = false;
  let done = false;
  const fire = () => {
    ultShockRing(x, y, r, opts.color1 || 0xffd54a, opts.color2 || 0xffffff, 0.55);
    playFx('boom', x, y, { scale: Math.min(3.2, r / 62), tint: opts.color1 || 0xffd54a });
    if (opts.clearShots) {
      for (let i = enemyShots.length - 1; i >= 0; i--) {
        const s = enemyShots[i];
        if (dist2(s.x, s.y, x, y) > r * r) continue;
        playFx('poof', s.x, s.y, { scale: 0.5, tint: 0xfff3b0 });
        if (s.sp && !s.sp.destroyed) { if (s.sp.parent) s.sp.parent.removeChild(s.sp); s.sp.destroy(); }
        enemyShots.splice(i, 1);
      }
    }
    for (const e of enemies) {
      if (e.dead || dist2(x, y, e.x, e.y) > (r + e.r) * (r + e.r)) continue;
      if (dmgVal > 0 && sd) damageEnemy(e, dmgVal, x, y, sd);
      if (!e.dead && !e.bossLike && opts.kb) {
        const a = Math.atan2(e.y - y, e.x - x);
        e.kb = 0.16; e.kbx = Math.cos(a) * opts.kb; e.kby = Math.sin(a) * opts.kb;
      }
    }
    for (const st of structures) {
      if (dmgVal > 0 && !st.dead && dist2(x, y, st.x, st.y) < (r + st.r) * (r + st.r)) damageStructure(st, dmgVal, x, y);
    }
    if (!reduceMotion) shake = Math.max(shake, opts.shake || 7);
  };
  playCustomFx(() => marker, delay + 0.06, (dtx, f) => {
    if (!done && f.life >= delay) { done = true; fire(); }
    return f.life >= delay + 0.05;
  });
}
// ---------- 传说武器满级觉醒提示（Lv.6 达成瞬间弹出说明，非阻塞、自动消失） ----------
let awakenNoticeTimer = null;
let lastAwakenKey = '';
function showAwakenNotice(key) {
  const def = WEAPONS[key];
  const el = $('#awaken-toast');
  if (!def || !el) return;
  lastAwakenKey = key;
  el.innerHTML = `<div class="aw-ico">${def.icon}</div><div class="aw-body"><div class="aw-title">✨ 满级觉醒 · <b>${def.name}</b> Lv.6</div><div class="aw-desc">${def.awakenDesc || def.desc}</div></div>`;
  el.classList.remove('fusion');
  el.classList.remove('show');
  void el.offsetWidth;
  el.classList.add('show');
  clearTimeout(awakenNoticeTimer);
  awakenNoticeTimer = setTimeout(() => el.classList.remove('show'), 4700);
}
function hideAwakenNotice() {
  const el = $('#awaken-toast');
  if (el) el.classList.remove('show');
  if (awakenNoticeTimer) { clearTimeout(awakenNoticeTimer); awakenNoticeTimer = null; }
}
// 武器升级统一检查：从 <6 升到 ≥6 的传说武器 → 弹出满级觉醒说明；若配对的两把传说都已满级 → 自动融合
function afterWeaponLevelUp(key, prevLevel) {
  const w = P.weapons[key], def = WEAPONS[key];
  if (!w || !def) return;
  if (prevLevel < 6 && w.level >= 6 && weaponTier(def) === 4) showAwakenNotice(key);
  if (w.level >= 6 && weaponTier(def) === 4 && !def.fusion) fusionCheck();
}
// HUD 显隐统一入口：同时控制舞台外左侧武器栏（#weapon-bar 已移出 #stage）
function showHud(on) {
  dom.hud.style.display = on ? 'block' : 'none';
  const wb = dom.weaponBar || (dom.weaponBar = $('#weapon-bar'));
  if (wb) wb.classList.toggle('show', !!on);
}

// ---------- 自动性能模式（连续 FPS < 50 超过 2 秒触发；FPS 恢复后自动退出） ----------
// 触发后：关闭命中粒子（hitSpark/critHit/poof/pow）、伤害飘字减半、关闭震屏，HUD 角落显示 ⚡ 性能模式图标
// 降载无效保护：进入后 fps 仍 < 50 持续 4s（环境锁帧，降载救不回来）→ 自动退出且本局禁用自动触发
let perfMode = false, perfLowT = 0, perfHighT = 0, perfNoGainT = 0, perfFps = 60, perfTextSkip = false, perfDisabled = false;
const PERF_FPS_LOW = 50, PERF_FPS_OK = 54, PERF_HOLD_LOW = 2.0, PERF_HOLD_OK = 1.5, PERF_NO_GAIN_HOLD = 4.0;
const PERF_SKIP_FX = new Set(['hitSpark', 'critHit', 'poof', 'pow']);
function applyPerfMode(on) {
  if (perfMode === on) return;
  perfMode = on;
  perfLowT = 0; perfHighT = 0; perfNoGainT = 0;
  const badge = dom.perfBadge || (dom.perfBadge = document.getElementById('perf-badge'));
  if (badge) badge.classList.toggle('on', on);
  document.body.classList.toggle('perf-mode', on);
}
function trackPerf(deltaMs) {
  const ms = Math.max(1, deltaMs || 16.7);
  perfFps = 1000 / ms;
  if (!perfMode) {
    if (perfDisabled) return; // 本局已判定锁帧：不再自动降载
    if (perfFps < PERF_FPS_LOW) { perfLowT += ms / 1000; if (perfLowT >= PERF_HOLD_LOW) applyPerfMode(true); }
    else perfLowT = 0;
  } else if (perfFps >= PERF_FPS_OK) {
    perfNoGainT = 0;
    perfHighT += ms / 1000;
    if (perfHighT >= PERF_HOLD_OK) applyPerfMode(false);
  } else if (perfFps >= PERF_FPS_LOW) {
    perfHighT = 0; perfNoGainT = 0; // 部分有效（50–54）：重置无效计时，保持性能模式继续观察
  } else {
    perfHighT = 0;
    perfNoGainT += ms / 1000;
    if (perfNoGainT >= PERF_NO_GAIN_HOLD) { perfDisabled = true; applyPerfMode(false); }
  }
}

// ---------- 主循环 ----------
function update(ticker) {
  const dt = Math.min(ticker.deltaMS / 1000, 0.05);
  if (state === 'playing') trackPerf(ticker.deltaMS); // 仅战斗中统计帧率
  if (state === 'revive') { updateReviveTimer(dt); return; }
  if (state !== 'playing') return;
  if (perfMode) shake = 0; // 性能模式：关闭震屏
  elapsed += dt;
  waveTimer += dt;
  if (rageT > 0) rageT = Math.max(0, rageT - dt);
  if (magnetT > 0) magnetT = Math.max(0, magnetT - dt); // 吸星大法剩余时间
  // 熔岩甲虫岩浆灼烧：每 0.5s 掉当前最大生命 3%（可被无敌帧规避）
  if (P.burnT > 0) {
    P.burnT = Math.max(0, P.burnT - dt);
    P.burnAcc += dt;
    if (P.burnAcc >= 0.5) {
      P.burnAcc -= 0.5;
      if (P.invuln <= 0 && !P.god) {
        const bd = Math.max(1, Math.round(maxHpTotal() * 0.03));
        P.hp -= bd;
        spawnDmgText('-' + bd, P.x, P.y - 46, 0xff7a3d, false, { noJitter: true, vy: -18 });
      }
    }
  }

  movePlayer(dt);
  updateWeapons(dt);
  spawnEnemies(dt);
  updateEnemies(dt);
  updateEnemyShots(dt);
  updateShield(dt);
  updateLandmarks();
  updateStructures(dt);
  updateProjectiles(dt);
  updateVortices(dt);
  updateOrbs(dt);
  updatePickups(dt);
  updateEffects(dt);
  updateShockwaves(dt);
  updateDmgTexts(dt);
  sweepDeadEnemies();
  updateWaves(dt);
  updateCamera(dt);

  // 回血规则：这里不再有任何持续自动回血（吃经验只给经验和金币）
  updatePerks(dt);
  updateFeatureMap(dt); // 特色地图：熔岩喷发 hazard

  // HUD 约 6–7Hz 刷新（值变才写）
  hudTimer += dt;
  if (hudTimer >= 0.15) { hudTimer = 0; updateHUD(); }
}

// ---------- 各奶龙特色技能（持续型） ----------
function updatePerks(dt) {
  const perk = selectedChar.perk;
  // 炎拳：每 7 秒轰出一圈炎浪，震伤并灼烧近身敌人
  if (perk === 'fist') {
    perkState.sunrise += dt;
    if (perkState.sunrise >= 7) {
      perkState.sunrise -= 7;
      playFx('boom', P.x, P.y, { scale: 1.7, tint: 0xff7a3d });
      showBanner('🥊 炎拳震地！');
      let hit = false;
      for (const e of enemies) {
        if (e.dead) continue;
        if (dist2(P.x, P.y, e.x, e.y) < 150 * 150) {
          damageEnemy(e, 42 * dmgMul(), P.x, P.y);
          e.burn = Math.max(e.burn || 0, 2.5);
          e.burnTick = Math.max(e.burnTick || 0, 7);
          hit = true;
        }
      }
      if (hit) SFX.explode();
    }
  }
  // 旅行：每 12 秒打开行囊，回血 + 金币
  if (perk === 'satchel') {
    perkState.sunrise += dt;
    if (perkState.sunrise >= 12) {
      perkState.sunrise -= 12;
      const m = maxHpTotal();
      const hv = Math.min(10, m - P.hp);
      if (hv > 0) { P.hp += hv; SFX.heal(); spawnDmgText('+' + hv, P.x, P.y - 44, 0x7dff9b); }
      coins += 20; updateHUD();
      playFx('star', P.x, P.y, { scale: 1.2, tint: 0xd9a066 });
      showBanner('🎒 旅行补给：+20 金币' + (hv > 0 ? ' · +' + hv + ' 生命' : ''));
    }
  }
  // 星辉：每 12 秒展开星环，2 秒无敌 + 回血 10% + 星辉冲击波
  if (perk === 'starlight') {
    perkState.sunrise += dt;
    if (perkState.sunrise >= 12) {
      perkState.sunrise -= 12;
      const m = maxHpTotal();
      const hv = Math.round(m * 0.1);
      P.hp = Math.min(m, P.hp + hv);
      P.invuln = Math.max(P.invuln, 2);
      SFX.levelup();
      showBanner('✨ 星辉护佑！');
      playFx('star', P.x, P.y, { scale: 2.0, tint: 0xffe9a8 });
      spawnDmgText('+' + hv, P.x, P.y - 44, 0x7dff9b);
      for (const e of enemies) {
        if (e.dead) continue;
        if (dist2(P.x, P.y, e.x, e.y) < 180 * 180) damageEnemy(e, 38 * dmgMul(), P.x, P.y);
      }
    }
  }
  // 晚安：低血自动无敌 2 秒（22 秒 CD）
  if (perk === 'sleep') {
    if (perkState.sleepActive > 0) {
      perkState.sleepActive -= dt;
      P.invuln = Math.max(P.invuln, 0.1);
      playerSprite.alpha = 0.55 + 0.25 * Math.sin(elapsed * 10);
      if (perkState.sleepActive <= 0) { playerSprite.alpha = 1; showBanner('💤 睡醒了！'); }
    } else {
      perkState.sleepCd = Math.max(0, perkState.sleepCd - dt);
      if (P.hp / P.maxHp < 0.35 && perkState.sleepCd <= 0) {
        perkState.sleepActive = 2;
        perkState.sleepCd = 22;
        SFX.levelup();
        playFx('star', P.x, P.y, { scale: 1.1, tint: 0x9fb8ff });
        showBanner('🌙 安眠庇护！');
      }
    }
  }
  // 奶霸：万龙之王（IMPL-FIX-05 重做，不再与其他角色雷同）
  //   被动「龙威」：所有受到的伤害额外 -25%（见 hurtPlayer）
  //   主动「黑羽龙息」：每 9 秒展开黑羽，向四周喷出 8 枚自动追踪的龙焰弹（附带灼烧），
  //                    并获得 1.5 秒无敌 + 回复 8% 最大生命
  if (perk === 'titan') {
    perkState.sunrise += dt;
    if (perkState.sunrise >= 9) {
      perkState.sunrise -= 9;
      playFx('star', P.x, P.y, { scale: 2.2, tint: 0xffd700 });
      P.invuln = Math.max(P.invuln, 1.5);
      SFX.levelup();
      showBanner('👑 黑羽龙息！');
      const m = maxHpTotal();
      const hv = Math.round(m * 0.08);
      P.hp = Math.min(m, P.hp + hv);
      spawnDmgText('+' + hv, P.x, P.y - 44, 0x7dff9b);
      for (let k = 0; k < 8; k++) {
        const a = (k / 8) * Math.PI * 2 + elapsed;
        spawnProj('fire', P.x, P.y, a, 300, 30 * dmgMul(), 1, { homing: 3.4, burn: true, tint: 0xffe066 }, 620);
      }
      SFX.shoot();
    }
  }
  // 奶凰：涅槃圣光（特殊款，与奶霸同级）
  //   被动「圣辉」：所受伤害额外 -20%（见 hurtPlayer）
  //   主动：每 8 秒展开圣光羽翼，回复 12% 最大生命 + 震伤 220 半径敌人 + 4 枚追踪圣羽
  //   涅槃：生命首次低于 25% 时回满 + 3 秒无敌（每局 1 次）
  if (perk === 'phoenix') {
    perkState.sunrise += dt;
    if (perkState.sunrise >= 8) {
      perkState.sunrise -= 8;
      playFx('star', P.x, P.y, { scale: 2.0, tint: 0xfff3b0 });
      SFX.heal();
      showBanner('🕊️ 圣光羽翼！');
      const m = maxHpTotal();
      const hv = Math.round(m * 0.12);
      P.hp = Math.min(m, P.hp + hv);
      spawnDmgText('+' + hv, P.x, P.y - 44, 0xfff3b0);
      let hit = false;
      for (const e of enemies) {
        if (e.dead) continue;
        if (dist2(P.x, P.y, e.x, e.y) < 220 * 220) {
          damageEnemy(e, 36 * dmgMul(), P.x, P.y);
          hit = true;
        }
      }
      if (hit) SFX.explode();
      for (let k = 0; k < 4; k++) {
        const a = (k / 4) * Math.PI * 2 + elapsed;
        spawnProj('feather', P.x, P.y, a, 320, 26 * dmgMul(), 1, { homing: 3.0, tint: 0xfff3b0 }, 560);
      }
    }
    if (!perkState.phoenixUsed && P.hp > 0 && P.hp < maxHpTotal() * 0.25) {
      perkState.phoenixUsed = true;
      playFx('boom', P.x, P.y, { scale: 2.6, tint: 0xfff3b0 });
      P.hp = maxHpTotal();
      P.invuln = Math.max(P.invuln, 3);
      SFX.levelup();
      showBanner('🕊️ 涅槃重生！');
      for (const e of enemies) {
        if (e.dead) continue;
        if (dist2(P.x, P.y, e.x, e.y) < 260 * 260) damageEnemy(e, 60 * dmgMul(), P.x, P.y);
      }
    }
  }
  // 奶蛙「大佬威压」：周身 140 半径暗红气场常驻，每 0.5 秒灼伤并减速圈内敌人（击杀额外金币见 killEnemy）
  if (perk === 'frog') {
    let ring = perkAura;
    if (!ring || ring.destroyed) {
      ring = perkAura = new Graphics();
      ring.circle(0, 0, 140).fill({ color: 0x7a1f2b, alpha: 0.07 });
      ring.circle(0, 0, 140).stroke({ width: 2.5, color: 0xc94a4a, alpha: 0.36 });
      ring.circle(0, 0, 112).stroke({ width: 1.2, color: 0xff8a8a, alpha: 0.2 });
      entityLayer.addChild(ring);
    }
    ring.position.set(P.x, P.y);
    ring.alpha = 0.5 + 0.22 * Math.sin(elapsed * 4);
    perkState.sunrise += dt;
    if (perkState.sunrise >= 0.5) {
      perkState.sunrise -= 0.5;
      for (const e of enemies) {
        if (e.dead || dist2(P.x, P.y, e.x, e.y) > 140 * 140) continue;
        damageEnemy(e, 18 * dmgMul(), P.x, P.y);
        e.slow = Math.max(e.slow || 0, 0.6);
      }
    }
  }
  // 小奶蛙「滑板冲刺」：每 7 秒朝最近敌人方向滑板冲刺 0.36 秒（约 220px），冲刺中无敌并撞击敌人
  if (perk === 'frogkid') {
    if (perkState.dashT > 0) {
      perkState.dashT -= dt;
      P.x = clamp(P.x + perkState.dashVx * dt, 24, WORLD_W - 24);
      P.y = clamp(P.y + perkState.dashVy * dt, 24, WORLD_H - 24);
      if (obstacles.length || landmarks.length) resolveSolids(P, 16);
      P.invuln = Math.max(P.invuln, 0.12);
      playerSprite.position.set(P.x, P.y);
      for (const e of enemies) {
        if (e.dead || perkState.dashHit.has(e.id)) continue;
        const rr = e.r + 30;
        if (dist2(P.x, P.y, e.x, e.y) > rr * rr) continue;
        perkState.dashHit.add(e.id);
        damageEnemy(e, 55 * dmgMul(), P.x, P.y);
        const ea = Math.atan2(e.y - P.y, e.x - P.x);
        e.kb = 0.16; e.kbx = Math.cos(ea) * 220; e.kby = Math.sin(ea) * 220;
        playFx('pow', e.x, e.y, { scale: 0.8, tint: 0x8b7bff });
      }
      if (perkState.dashT <= 0) perkState.dashHit = null;
    } else {
      perkState.sunrise += dt;
      if (perkState.sunrise >= 7) {
        perkState.sunrise -= 7;
        const tgt = nearestEnemy(520);
        const ang = tgt ? Math.atan2(tgt.y - P.y, tgt.x - P.x) : (P.facing < 0 ? Math.PI : 0);
        perkState.dashT = 0.36;
        perkState.dashVx = Math.cos(ang) * 620;
        perkState.dashVy = Math.sin(ang) * 620;
        perkState.dashHit = new Set();
        playFx('star', P.x, P.y, { scale: 1.2, tint: 0x8b7bff });
        showBanner('🛹 滑板冲刺！');
        SFX.select();
      }
    }
  }
  // 奶蛋：每 9 秒挥动魔法棒放出 6 枚追踪星弹（命中减速 1.4 秒）
  if (perk === 'egg') {
    perkState.sunrise += dt;
    if (perkState.sunrise >= 9) {
      perkState.sunrise -= 9;
      playFx('star', P.x, P.y, { scale: 1.5, tint: 0xa98bff });
      showBanner('🪄 星星魔法！');
      for (let k = 0; k < 6; k++) {
        const a = (k / 6) * Math.PI * 2 + elapsed;
        spawnProj('star', P.x, P.y, a, 300, 24 * dmgMul(), 1, { homing: 2.6, slow: true }, 560);
      }
      SFX.shoot();
    }
  }
  // 奶团「极速配送」：每 9 秒召唤外卖骑手，向 6 名敌人投递订单（追踪弹 + 命中掉金币）；被动好评返现见 killEnemy
  if (perk === 'delivery') {
    perkState.sunrise += dt;
    if (perkState.sunrise >= 9) {
      perkState.sunrise -= 9;
      showBanner('🛵 极速配送！订单来了');
      SFX.select();
      playFx('star', P.x, P.y, { scale: 1.3, tint: 0xe0574a });
      const targets = enemies.filter(e => !e.dead).slice(0, 6);
      if (targets.length) {
        for (const t of targets) {
          const a = Math.atan2(t.y - P.y, t.x - P.x);
          spawnProj('coin', P.x, P.y, a, 340, 26 * dmgMul(), 1,
            { homing: 3.2, delivery: true, tint: 0xffd166 }, 620);
        }
      } else {
        // 无敌人时向四周撒出订单弹，避免空放
        for (let k = 0; k < 6; k++) {
          const a = (k / 6) * Math.PI * 2 + elapsed;
          spawnProj('coin', P.x, P.y, a, 300, 26 * dmgMul(), 1,
            { homing: 2.4, delivery: true, tint: 0xffd166 }, 520);
        }
      }
    }
  }
}

function movePlayer(dt) {
  let dx = 0, dy = 0;
  if (keys.KeyW || keys.ArrowUp) dy -= 1;
  if (keys.KeyS || keys.ArrowDown) dy += 1;
  if (keys.KeyA || keys.ArrowLeft) dx -= 1;
  if (keys.KeyD || keys.ArrowRight) dx += 1;
  if (touchActive) { dx += touchVec.x; dy += touchVec.y; }
  const moving = dx !== 0 || dy !== 0;
  if (moving) {
    const len = Math.sqrt(dx * dx + dy * dy);
    if (len > 1) { dx /= len; dy /= len; }
    if (dx < 0) P.facing = -1; else if (dx > 0) P.facing = 1;
  }
  // 霜骨巫妖「绝对零度」冻结：移速减半
  const freezeMul = P.freezeT > 0 ? 0.5 : 1;
  if (P.freezeT > 0) P.freezeT = Math.max(0, P.freezeT - dt);
  const mapSpeedMul = featurePlayerSpeedMul(); // 特色地图：狂风过境 玩家移速 +15%
  P.x = clamp(P.x + dx * P.speed * freezeMul * mapSpeedMul * dt, 24, WORLD_W - 24);
  P.y = clamp(P.y + dy * P.speed * freezeMul * mapSpeedMul * dt, 24, WORLD_H - 24);
  if (obstacles.length || landmarks.length) resolveSolids(P, 16); // 不可毁坏障碍物 + 湖泊/喷泉：不能直接走过去
  playerSprite.position.set(P.x, P.y);

  // 受击挤压（缩放 squash）替代 alpha 抖动
  let bx = 1, by = 1;
  if (P.hitSquash > 0) {
    P.hitSquash = Math.max(0, P.hitSquash - dt);
    const s = Math.sin((P.hitSquash / 0.18) * Math.PI);
    bx = 1 + 0.35 * s; by = 1 - 0.28 * s;
  }
  playerSprite.body.scale.x = bx * (1 - Math.sin(elapsed * 12) * (moving ? 0.03 : 0));
  playerSprite.body.scale.y = by * (1 + Math.sin(elapsed * 12) * (moving ? 0.05 : 0.02));
  playerSprite.scale.x = P.facing;
  // 狂暴 buff 视觉提示：轻微红晕（只改 tint，不叠加缩放）
  playerSprite.tint = rageT > 0 ? 0xffb3a0 : 0xffffff;
  if (P.invuln > 0) P.invuln -= dt;
}

// ---------- 武器系统 ----------
let orbitByWeapon = {}; // key -> [环绕精灵]（带 hitAt Map：0.45s 后可再次命中）
let turrets = {}; // 炮台型武器 key -> [{ g, cd, x, y }]（环绕浮游炮台）
let vortices = []; // 漩涡 / 灵界之门：{ key, g, x, y, r, life, maxLife, tick, pull, dmg, def, aw }
let awakenFx = {}; // 传说觉醒常驻视觉（熔岩天罚周身熔岩圈等），key -> Graphics
let perkAura = null; // 角色常驻光环视觉（奶蛙「大佬威压」暗红气场）

// ================= 传说融合：两把配对的传说都到 Lv.6 → 自动合成融合神兵（空出 1 个武器槽） =================
// 融合武器已是满级觉醒形态（level 6），并周期释放 def.ultimate 描述的「融合奥义」。
function showFusionNotice(key) {
  const def = WEAPONS[key];
  const el = $('#awaken-toast');
  if (!def || !el) return;
  lastAwakenKey = key;
  el.innerHTML = `<div class="aw-ico">${def.icon}</div><div class="aw-body"><div class="aw-title">⚡ 传说融合 · <b>${def.name}</b></div><div class="aw-desc">${def.awakenDesc || def.desc}</div></div>`;
  el.classList.add('fusion');
  el.classList.remove('show');
  void el.offsetWidth;
  el.classList.add('show');
  clearTimeout(awakenNoticeTimer);
  awakenNoticeTimer = setTimeout(() => el.classList.remove('show'), 5600);
}
// 检查并执行所有可融合的传说配对；返回本次新合成的融合武器 key 列表
function fusionCheck() {
  const fused = [];
  for (const f of FUSION_DEFS) {
    const wa = P.weapons[f.a], wb = P.weapons[f.b];
    if (!wa || !wb) continue;
    if (P.weapons[f.key]) continue; // 同一对只融合一次
    if (wa.level < 6 || wb.level < 6) continue;
    const paid = (wa.paid || 0) + (wb.paid || 0);
    removeWeapon(f.a);
    removeWeapon(f.b);
    const ultCd = WEAPONS[f.key].ultimate?.cd || 7;
    P.weapons[f.key] = { level: 6, cd: 0, paid, _ultT: ultCd * 0.55 }; // 合成后约一半冷却即放第一发奥义
    fused.push(f.key);
    unlockFusion(f.key); // 融合成功 → 永久点亮融合图鉴
    if (typeof playFx === 'function') {
      playFx('star', P.x, P.y, { scale: 2.8, tint: 0xffd54a });
      if (typeof spawnDmgText === 'function') spawnDmgText('⚡ ' + WEAPONS[f.key].name, P.x, P.y - 62, 0xffe27a);
      if (typeof SFX !== 'undefined') SFX.levelup();
    }
    if (!reduceMotion) shake = Math.max(shake, 12);
  }
  if (fused.length) {
    refreshSynergy();
    updateWeaponList();
    updateHUD();
    showFusionNotice(fused[0]);
    const fd0 = WEAPONS[fused[0]];
    showUltBanner('⚡ 传说融合 · ' + fd0.name, `${fd0.icon} 融合奥义 · ${fd0.ultName || '觉醒'}`, '#ffe27a');
    flashScreen();
    ultShockRing(P.x, P.y, 200, 0xffd54a, 0xc084ff, 0.72);
    if (state === 'shop') renderShop();
  }
  return fused;
}

// ---------- 武器融合图（暂停界面） ----------
// 规则：融合成功过的组合永久解锁（localStorage）；未解锁前只展示当前拥有的传说武器——
//   拥有成对的两把但还没融合 → 只显示这两把「待融合」（不显示融合神兵）；只拥有一把 → 只显示这一把。
function unlockFusion(key) {
  if (!WEAPONS[key] || !WEAPONS[key].fusion || fusionUnlocked[key]) return false;
  fusionUnlocked[key] = true;
  try { localStorage.setItem(LS_FUSION, JSON.stringify(fusionUnlocked)); } catch (e) { /* ignore */ }
  return true;
}
function fusionGraphModel() {
  const owned = new Set(Object.keys(P.weapons).filter(k => WEAPONS[k]));
  const unlockedList = [], pending = [], singles = [];
  const shown = new Set();
  for (const f of FUSION_DEFS) {
    if (fusionUnlocked[f.key] || owned.has(f.key)) {
      unlockedList.push({ kind: 'unlocked', key: f.key, a: f.a, b: f.b, owned: owned.has(f.key) });
      shown.add(f.a); shown.add(f.b);
    }
  }
  for (const f of FUSION_DEFS) {
    if (fusionUnlocked[f.key] || owned.has(f.key)) continue;
    if (owned.has(f.a) && owned.has(f.b)) {
      pending.push({ kind: 'pending', key: '', a: f.a, b: f.b });
      shown.add(f.a); shown.add(f.b);
    }
  }
  for (const f of FUSION_DEFS) {
    if (fusionUnlocked[f.key] || owned.has(f.key)) continue;
    for (const k of [f.a, f.b]) {
      if (owned.has(k) && !shown.has(k)) { singles.push({ kind: 'single', key: '', a: k, b: '' }); shown.add(k); }
    }
  }
  return { unlocked: unlockedList, pending, singles, total: FUSION_DEFS.length };
}
function fusionChipHtml(k, extra = '') {
  const d = WEAPONS[k];
  if (!d) return '';
  const c = CATEGORIES[d.cat] || { color: '#ffd54a' };
  return `<span class="fg-chip" style="--c:${c.color}"><span class="fg-ico">${d.icon}</span><span class="fg-nm">${d.name}</span>${extra}</span>`;
}
function renderFusionGraph() {
  const box = $('#fusion-graph');
  const cnt = $('#fusion-count');
  if (!box) return;
  const g = fusionGraphModel();
  if (cnt) cnt.textContent = `已解锁 ${g.unlocked.length} / ${g.total}`;
  if (!g.unlocked.length && !g.pending.length && !g.singles.length) {
    box.innerHTML = '<div class="fg-empty">还没有可展示的融合路线：拿到两把可配对的传说武器后，这里会显示它们的组合；两把都升到 Lv.6 自动融合，融合成功即永久点亮该融合神兵的图鉴。</div>';
    return;
  }
  const html = [];
  for (const it of g.unlocked) {
    const f = WEAPONS[it.key];
    html.push(`<div class="fg-item unlocked" data-kind="unlocked" data-key="${it.key}" data-a="${it.a}" data-b="${it.b}">`
      + `<span class="fg-tag">✨ 已解锁${it.owned ? ' · 已融合' : ''}</span>`
      + fusionChipHtml(it.a) + '<span class="fg-op">+</span>' + fusionChipHtml(it.b) + '<span class="fg-op">➜</span>'
      + `<span class="fg-chip fusion" style="--c:#ffd54a"><span class="fg-ico">${f.icon}</span><span class="fg-nm">${f.name}</span><span class="fg-ult">${f.ultName || ''}</span></span>`
      + '</div>');
  }
  for (const it of g.pending) {
    const la = P.weapons[it.a]?.level || 0, lb = P.weapons[it.b]?.level || 0;
    html.push(`<div class="fg-item pending" data-kind="pending" data-a="${it.a}" data-b="${it.b}">`
      + '<span class="fg-tag">⏳ 待融合</span>'
      + fusionChipHtml(it.a, `<i>Lv.${la}</i>`) + '<span class="fg-op">+</span>' + fusionChipHtml(it.b, `<i>Lv.${lb}</i>`) + '<span class="fg-op">➜</span>'
      + '<span class="fg-chip mystery"><span class="fg-ico">❓</span><span class="fg-nm">？</span></span>'
      + '<span class="fg-hint">两把都升到 Lv.6 自动融合</span>'
      + '</div>');
  }
  for (const it of g.singles) {
    const lv = P.weapons[it.a]?.level || 0;
    html.push(`<div class="fg-item single" data-kind="single" data-a="${it.a}">`
      + '<span class="fg-tag">🗡 已拥有</span>'
      + fusionChipHtml(it.a, `<i>Lv.${lv}</i>`)
      + '<span class="fg-hint">还需要另一把可配对的传说武器才能组成融合路线</span>'
      + '</div>');
  }
  box.innerHTML = html.join('');
}

function updateWeapons(dt) {
  for (const key in P.weapons) {
    const w = P.weapons[key];
    const def = WEAPONS[key];
    if (!def) continue;
    // 武器等级成长（强化反馈更明显）：每级伤害 +42%，每级攻速 +12%，每 2 级 +1 发弹药（Lv3 / Lv5）
    // Lv.6 合计 ≈ 3.1 倍伤害 × 1.6 倍攻速 × 3 发弹 ≈ 15 倍 DPS（旧：2.4×1.5 ≈ 3.6 倍，几乎无感）
    const levelMul = 1 + (w.level - 1) * 0.42;
    const levelShots = Math.floor((w.level - 1) / 2);
    const extraShots = P.mods.extraShots || 0;
    // 融合神兵（Lv.6）本身已是「满级觉醒」形态，数值额外 ×1.25（再叠加融合奥义）
    const dmg = () => def.dmg * dmgMul() * levelMul * (def.fusion ? 1.25 : 1);
    // 满级觉醒参数（仅传说 / 融合武器 Lv.6 生效）
    const aw = (isAwakened(key) && def.awaken) ? def.awaken : {};

    // —— 传说觉醒（Lv.6 满级专属特效，每帧逻辑） ——
    if (isAwakened(key)) {
      // 创世星环：每 12 秒「创世新星」——清除全屏敌方弹幕 + 全场敌人受 60% 伤害（清屏级救援）
      if (aw.genesisNova) {
        w._novaT = (w._novaT == null ? 0 : w._novaT) + dt;
        if (w._novaT >= 12) {
          w._novaT = 0;
          for (const s of enemyShots) playFx('poof', s.x, s.y, { scale: 0.5, tint: 0xfff3b0 });
          clearEnemyShots();
          const nd = dmg() * 0.6;
          for (const e of enemies) if (!e.dead) damageEnemy(e, nd, e.x, e.y, def);
          const nova = new Graphics();
          nova.circle(0, 0, 26).stroke({ width: 10, color: 0xffd54a, alpha: 0.62 });
          nova.circle(0, 0, 44).stroke({ width: 3, color: 0xffffff, alpha: 0.4 });
          nova.position.set(P.x, P.y);
          playCustomFx(() => nova, 0.7, (dtx, f) => {
            const k = clamp(f.life / 0.7, 0, 1);
            nova.alpha = (1 - k) * 0.85;
            nova.scale.set(1 + k * 16);
            return k >= 1;
          });
          if (!reduceMotion) shake = Math.max(shake, 9);
          spawnDmgText('✦ 创世新星', P.x, P.y - 56, 0xffd54a);
          SFX.explode();
        }
      }
      // 熔岩天罚：周身熔岩圈（半径 118）持续灼烧——0.4s 一跳 35% 伤害并点燃
      if (aw.lavaRing) {
        w._lavaT = (w._lavaT == null ? 0 : w._lavaT) + dt;
        let ring = awakenFx[key];
        if (!ring || ring.destroyed) {
          ring = awakenFx[key] = new Graphics();
          ring.circle(0, 0, 118).fill({ color: 0xff5722, alpha: 0.05 });
          ring.circle(0, 0, 118).stroke({ width: 3, color: 0xff5722, alpha: 0.3 });
          ring.circle(0, 0, 96).stroke({ width: 1.5, color: 0xffc43d, alpha: 0.22 });
          entityLayer.addChild(ring);
        }
        ring.position.set(P.x, P.y);
        ring.alpha = 0.55 + 0.2 * Math.sin(elapsed * 5);
        if (w._lavaT >= 0.4) {
          w._lavaT = 0;
          const ld = dmg() * 0.35;
          for (const e of enemies) {
            if (e.dead || dist2(P.x, P.y, e.x, e.y) > 118 * 118) continue;
            damageEnemy(e, ld, e.x, e.y, def);
            e.burn = Math.max(e.burn || 0, 1.6);
            e.burnTick = Math.max(e.burnTick || 0, 0.2 * ld);
          }
        }
      }
      // 融合神兵：周期释放「融合奥义」（每 def.ultimate.cd 秒一次）
      if (def.ultimate) {
        w._ultT = (w._ultT == null ? 0 : w._ultT) + dt;
        if (w._ultT >= (def.ultimate.cd || 7)) {
          w._ultT = 0;
          fireFusionUltimate(key, w, def, dmg());
        }
      }
    }

    // —— 环绕型 ——（hitSet 以时间戳过期：每 0.45s 可再次命中；旋转吃 rateMul）
    if (def.behavior === 'orbit') {
      let arr = orbitByWeapon[key];
      if (!arr) { arr = orbitByWeapon[key] = []; if (w._track == null) w._track = orbitTrackSeq++; }
      const want = (def.orbitBase || def.count || 2) + Math.min(3, levelShots) + (aw.orbitAdd || 0);
      while (arr.length < want) {
        const sp = makeProjectileSprite(def.shape);
        // 环绕体略微放大（手绘图形 1.15×；pixelfx 动画在其 def.scale 上乘 1.15）
        if (sp._fxAnim) sp.scale.set(sp._fxBaseScale * 1.15); else sp.scale.set(1.15);
        sp.alpha = PLAYER_PROJ_ALPHA; // 与普通弹幕一致淡化，和敌方弹幕拉开层次
        sp.hitAt = new Map();
        entityLayer.addChild(sp);
        arr.push(sp);
      }
      while (arr.length > want) {
        const sp = arr.pop();
        if (sp.parent) sp.parent.removeChild(sp);
        sp.destroy();
      }
      orbitAngle += dt * (1.8 + w.level * 0.12) * rateMul();
      const track = w._track || 0;
      // IMPL-FIX-07：命中半径 e.r+14 → e.r+28、轨道半径 62+4L → 60+2L（更贴近主角），Lv1 覆盖约 20–104px，贴脸敌人也能打到
      const R = (60 + w.level * 2 + track * 6) * (aw.orbitRadiusMul || 1);
      for (let i = 0; i < arr.length; i++) {
        const sp = arr[i];
        const a = orbitAngle * (track % 2 ? -1 : 1) + (i / arr.length) * Math.PI * 2 + track;
        const ox = P.x + Math.cos(a) * R, oy = P.y + Math.sin(a) * R;
        sp.position.set(ox, oy);
        const hitAt = sp.hitAt;
        for (const e of enemies) {
          if (e.dead) continue;
          const rr = e.r + 28;
          if (dist2(ox, oy, e.x, e.y) > rr * rr) continue;
          const last = hitAt.get(e.id);
          if (last !== undefined && elapsed - last < 0.45) continue;
          hitAt.set(e.id, elapsed);
          damageEnemy(e, dmg(), ox, oy, def);
          if (def.kb && !e.dead) {
            const kd = Math.sqrt(dist2(ox, oy, e.x, e.y)) || 1;
            e.kb = 0.16; e.kbx = (e.x - ox) / kd * def.kb; e.kby = (e.y - oy) / kd * def.kb;
          }
        }
        // 环绕范围也能砸到建筑（不触发敌人暴击/元素逻辑）
        for (const st of structures) {
          if (st.dead) continue;
          const rr = st.r + 28;
          if (dist2(ox, oy, st.x, st.y) > rr * rr) continue;
          const hk = 's' + st.id;
          const last = hitAt.get(hk);
          if (last !== undefined && elapsed - last < 0.45) continue;
          hitAt.set(hk, elapsed);
          damageStructure(st, dmg(), ox, oy);
        }
        if (hitAt.size > 48) {
          for (const [id, t] of hitAt) if (elapsed - t > 1) hitAt.delete(id);
        }
      }
      continue;
    }

    // —— 炮台型：环绕浮游炮台自动索敌射击 ——
    if (def.behavior === 'turret') {
      let arr = turrets[key];
      if (!arr) arr = turrets[key] = [];
      const want = (def.turretCount || 1) + (aw.turretAdd || 0);
      while (arr.length < want) {
        const g = new Graphics();
        g.circle(0, 0, 15).fill({ color: 0x2b2140, alpha: 0.9 }).stroke({ width: 2.4, color: 0xffd54a });
        for (let i = 0; i < 3; i++) { const a = i * Math.PI * 2 / 3; g.circle(Math.cos(a) * 16, Math.sin(a) * 16, 3.6).fill(0xffb02e); }
        g.circle(0, 0, 9).fill({ color: 0xffd54a, alpha: 0.92 });
        g.circle(0, 0, 4).fill(0xffffff);
        entityLayer.addChild(g);
        arr.push({ g, cd: rand(0, 0.5), x: P.x, y: P.y });
      }
      while (arr.length > want) {
        const t = arr.pop();
        if (t.g && !t.g.destroyed) { if (t.g.parent) t.g.parent.removeChild(t.g); t.g.destroy(); }
      }
      const fireInt = (def.baseCd || 0.9) / (rateMul() * (1 + (w.level - 1) * 0.12) * (aw.turretRateMul || 1));
      for (let i = 0; i < arr.length; i++) {
        const t = arr[i];
        const ang = elapsed * 0.75 + (i / arr.length) * Math.PI * 2;
        t.x = P.x + Math.cos(ang) * 76; t.y = P.y + Math.sin(ang) * 76;
        t.g.position.set(t.x, t.y);
        t.g.rotation += dt * 1.2;
        t.cd -= dt;
        const tgt = nearestEnemy(460, t.x, t.y);
        if (!tgt) { t.cd = Math.max(t.cd, 0.12); continue; }
        if (t.cd > 0) continue;
        t.cd = fireInt;
        const a = Math.atan2(tgt.y - t.y, tgt.x - t.x);
        spawnProj(def.turretShape || 'droneNeedle', t.x, t.y, a, 460, dmg() * (def.turretDmgMul || 0.6), 1, { ...def, boomOnHit: false, antiShot: false, homing: 0, mine: false }, 460);
        SFX.shoot();
      }
      continue;
    }

    w.cd -= dt;
    if (w.cd > 0) continue;
    w.cd = def.baseCd * (aw.cdMul || 1) / (rateMul() * (1 + (w.level - 1) * 0.12));

    const range = weaponRange(def);
    const target = nearestEnemy(range);
    const aimAng = target ? Math.atan2(target.y - P.y, target.x - P.x) : rand(0, Math.PI * 2);
    const count = (def.count || 1) + extraShots + levelShots + (aw.extraCount || 0);
    const tier4 = weaponTier(def) === 4;
    // 传说 / 融合武器通用弹体标记：把 def 与觉醒字段合并成弹体附加参数
    const buildShotDef = () => {
      const need = {};
      if (def.antiShot || aw.antiShot) need.antiShot = true;
      const boom = typeof def.boomOnHit === 'number' ? def.boomOnHit
        : typeof aw.boomOnHit === 'number' ? aw.boomOnHit
        : (def.boomOnHit || aw.boomOnHit) ? 60 : 0;
      if (boom) need.boomOnHit = boom;
      if (def.holyBurn || aw.holyBurn) need.holyBurn = true;
      if (def.burn || aw.burnAll) need.burn = true;
      if (def.slow || aw.slow) { need.slow = true; need.slowDur = Math.max(aw.slowDur || 0, def.slowDur || 0, 2.0); }
      const wb = (def.wallBounce || 0) + (aw.wallBounceAdd || 0);
      if (wb) need.wallBounce = wb;
      if (def.behavior === 'boomerang' || def.boomerang || def.returnDouble || aw.returnDouble) { need.boomerang = true; if (def.returnDouble || aw.returnDouble) need.returnDouble = true; }
      const gr = (def.grow || 0) + (aw.growAdd || 0);
      if (gr) need.grow = gr;
      if (def.chain) need.chain = true;
      return Object.keys(need).length ? { ...def, ...need } : def;
    };

    if (def.behavior === 'aim' || def.behavior === 'fan' || def.behavior === 'slash' || def.behavior === 'boomerang' || def.behavior === 'ricochet') {
      const spreadBase = def.behavior === 'fan' ? 0.22 : def.behavior === 'slash' ? 0.16 : 0.13;
      const needTarget = def.behavior !== 'fan';
      // 射程内没有敌人时不开火，并快速重试（不再把整段冷却浪费掉）
      if (!target && needTarget) { w.cd = 0.15; continue; }
      const pierce = (def.pierce || 1) + (aw.pierceAdd || 0);
      const shootCount = count;
      const spread = def.behavior === 'fan' ? spreadBase * Math.min(1, (def.count || 1) / shootCount) : spreadBase;
      const shotDef = buildShotDef();
      const sizeMul = aw.sizeMul || 1;
      for (let i = 0; i < shootCount; i++) {
        const a = aimAng + (i - (shootCount - 1) / 2) * spread;
        const pr = spawnProj(def.shape, P.x, P.y, a, def.speed || 340, dmg(), pierce, shotDef, range);
        if (sizeMul !== 1 && pr) pr.sp.scale.set(pr.sp.scale.x * sizeMul);
      }
      SFX.shoot();
    } else if (def.behavior === 'ring') {
      // 环形武器：固定弹数，升级不再加弹（靠 levelMul 提伤）；每颗弹只命中 1 个目标（pierce 1）
      const ringCount = count;
      const shotDef = buildShotDef();
      for (let i = 0; i < ringCount; i++) {
        const a = (i / ringCount) * Math.PI * 2 + elapsed * 0.4;
        const sd = def.rainbow ? { ...shotDef, tint: RAINBOW_COLORS[i % RAINBOW_COLORS.length] } : shotDef;
        spawnProj(def.shape, P.x, P.y, a, def.speed || 260, dmg(), (def.pierce || 1) + (aw.pierceAdd || 0), sd, range);
      }
      SFX.shoot2();
    } else if (def.behavior === 'beam') {
      // 直线光束：瞬间贯穿整条射线（宽度内所有敌人各受 1 次伤害），命中可附带灼烧/减速/星爆
      if (!target) { w.cd = 0.15; continue; }
      const halfW = (def.beamWidth || 30) * (aw.widthMul || 1) / 2;
      const beams = Math.max(1, Math.min(6, count));
      const sd = buildShotDef();
      for (let bi = 0; bi < beams; bi++) {
        const ang = aimAng + (beams > 1 ? (bi - (beams - 1) / 2) * 0.14 : 0);
        castBeam(P.x, P.y, ang, halfW, range, dmg(), sd);
      }
      if (tier4) playFx('star', target.x, target.y, { scale: 1.4, tint: 0xffd54a });
      if (!reduceMotion) shake = Math.max(shake, 3.5);
      SFX.shoot();
    } else if (def.behavior === 'mine') {
      // 符文 / 地雷：在敌人附近或玩家四周布下延时引爆的陷阱
      const blastR = (def.blastR || 80) * (aw.mineRadiusMul || 1);
      const n = Math.max(1, Math.min(10, count));
      for (let i = 0; i < n; i++) {
        let mx, my;
        if (i === 0 && target) { mx = target.x + rand(-18, 18); my = target.y + rand(-18, 18); }
        else {
          const t = nearestEnemy(range, P.x + rand(-220, 220), P.y + rand(-220, 220));
          if (t) { mx = t.x + rand(-26, 26); my = t.y + rand(-26, 26); }
          else { mx = P.x + rand(-140, 140); my = P.y + rand(-140, 140); }
        }
        mx = clamp(mx, 30, WORLD_W - 30); my = clamp(my, 30, WORLD_H - 30);
        spawnProj(def.shape, mx, my, 0, 0, dmg(), 1, { ...buildShotDef(), mine: true, fuse: def.fuse || 1.1, blastR }, range);
      }
      SFX.select();
    } else if (def.behavior === 'vortex') {
      // 漩涡 / 黑洞：持续吸附 + 周期伤害（可叠觉醒字段：半径 / 持续 / 数量 / 消散海爆）
      const maxActive = (def.vortexMax || 1) + (aw.vortexMaxAdd || 0);
      const mine = vortices.filter(v => v.key === key);
      if (mine.length >= maxActive) { w.cd = 0.25; continue; }
      let vx = target ? target.x : P.x + rand(-180, 180);
      let vy = target ? target.y : P.y + rand(-180, 180);
      if (mine.length > 0) { vx = P.x + rand(-190, 190); vy = P.y + rand(-190, 190); }
      vx = clamp(vx, 60, WORLD_W - 60); vy = clamp(vy, 60, WORLD_H - 60);
      createVortex(key, vx, vy, def, dmg(), aw);
      SFX.shoot2();
    } else if (def.behavior === 'storm') {
      // 雷云风暴：雷云在敌人上方生成，一道道锯齿雷柱从天劈下（不再从玩家向四周散弹）
      const strikes = Math.max(1, Math.min(12, count));
      const rr = (56 + w.level * 4) * (aw.radiusMul || 1);
      const sdef = aw.slowDur || aw.slow ? { ...def, slow: def.slow || aw.slow || false, slowDur: Math.max(def.slowDur || 0, aw.slowDur || 0) } : def;
      const sImpact = def.impact || 'lightning';
      for (let i = 0; i < strikes; i++) {
        let sx, sy;
        if (i === 0 && target) {
          sx = target.x + rand(-16, 16); sy = target.y + rand(-16, 16);
        } else {
          const t = nearestEnemy(range, P.x + rand(-240, 240), P.y + rand(-240, 240));
          if (t) { sx = t.x + rand(-28, 28); sy = t.y + rand(-28, 28); }
          else { sx = P.x + rand(-200, 200); sy = P.y + rand(-200, 200); }
        }
        playSkyStrike(sx, sy, sImpact, 0.72 + w.level * 0.04);
        for (const e of enemies) {
          if (e.dead) continue;
          if (dist2(sx, sy, e.x, e.y) < rr * rr) damageEnemy(e, dmg(), sx, sy, sdef);
        }
        for (const st of structures) {
          if (st.dead) continue;
          if (dist2(sx, sy, st.x, st.y) < rr * rr) damageStructure(st, dmg(), sx, sy);
        }
      }
      if (tier4) playFx('star', P.x, P.y, { scale: 0.8, tint: 0xffd54a });
      if (!reduceMotion) shake = Math.max(shake, 6);
      SFX.explode();
    } else if (def.behavior === 'meteor') {
      // 落点范围爆炸：在射程内最近的敌人附近，或玩家周围 200px 内随机落点
      const mx = target ? target.x + rand(-20, 20) : P.x + rand(-180, 180);
      const my = target ? target.y + rand(-20, 20) : P.y + rand(-180, 180);
      const rr = (96 + w.level * 8) * (aw.radiusMul || 1); // IMPL-FIX-07：爆炸半径 70+6L → 96+8L（Lv1 104 → Lv6 144）
      // 视觉与武器名对齐：雷神之锤=云中落雷 / 星陨天降=星屑坠落 / 熔岩天罚=熔岩弹 / 流星火雨=火陨石
      playSkyStrike(mx, my, def.impact || 'meteor', 0.85 + Math.min(0.5, w.level * 0.06));
      playFx('boom', mx, my, { scale: 1.3 * rr / 70, tint: def.impact === 'lightning' ? 0xffe14d : 0xff7a3d });
      if (def.impact === 'lava') {
        // 熔岩天罚：落点残留 1.5s 熔岩巨坑（纯视觉，伤害仍由本次 AOE 一次性结算）
        const pool = new Graphics()
          .ellipse(0, 0, rr * 0.55, rr * 0.22).fill({ color: 0x8b1f00, alpha: 0.78 })
          .ellipse(0, 0, rr * 0.42, rr * 0.15).fill({ color: 0xff5722, alpha: 0.72 });
        for (let i = 0; i < 5; i++) {
          pool.circle(rand(-rr * 0.32, rr * 0.32), rand(-rr * 0.1, rr * 0.1), rand(2, 5))
            .fill({ color: 0xffc43d, alpha: 0.85 });
        }
        pool.position.set(mx, my);
        playCustomFx(() => pool, 1.5, (dt, f) => {
          const k = clamp(f.life / 1.5, 0, 1);
          pool.alpha = k < 0.15 ? k / 0.15 : 1 - Math.max(0, (k - 0.65) / 0.35);
          return k >= 1;
        });
      }
      if (weaponTier(def) === 4) {
        playFx('star', mx, my, { scale: 2.0 * rr / 70, tint: 0xffd54a });
        if (!reduceMotion) shake = Math.max(shake, 8);
      }
      for (const e of enemies) {
        if (e.dead) continue;
        if (dist2(mx, my, e.x, e.y) < rr * rr) damageEnemy(e, dmg(), mx, my, def);
      }
      for (const st of structures) {
        if (st.dead) continue;
        if (dist2(mx, my, st.x, st.y) < rr * rr) damageStructure(st, dmg(), mx, my);
      }
      if (!reduceMotion) shake = Math.max(shake, 5);
      SFX.explode();
    } else if (def.behavior === 'melee') {
      // 近战：范围扇形打击
      if (!target) continue;
      const reach = 96 + w.level * 6; // IMPL-FIX-07：近战半径 70+5L → 96+6L，扇形半角 1.1 → 1.25 rad
      for (const e of enemies) {
        if (e.dead) continue;
        const ddx = e.x - P.x, ddy = e.y - P.y;
        if (ddx * ddx + ddy * ddy > reach * reach) continue;
        const ang = Math.atan2(ddy, ddx);
        const diff = Math.abs(((ang - aimAng + Math.PI * 3) % (Math.PI * 2)) - Math.PI);
        if (diff < 1.25) {
          damageEnemy(e, dmg(), P.x, P.y, def);
          e.kb = 0.14; e.kbx = Math.cos(ang) * 200; e.kby = Math.sin(ang) * 200;
        }
      }
      for (const st of structures) {
        if (st.dead) continue;
        const ddx = st.x - P.x, ddy = st.y - P.y;
        if (ddx * ddx + ddy * ddy > reach * reach) continue;
        const ang = Math.atan2(ddy, ddx);
        const diff = Math.abs(((ang - aimAng + Math.PI * 3) % (Math.PI * 2)) - Math.PI);
        if (diff < 1.1) damageStructure(st, dmg(), P.x, P.y);
      }
      if (key === 'scythe') {
        // 收割镰刀：多把弯月镰刀沿弧线横扫，取代通用爪击 pow
        spawnScytheSweep(P.x, P.y, aimAng, reach, w.level);
        playFx('hitSpark', P.x + Math.cos(aimAng) * reach * 0.7, P.y + Math.sin(aimAng) * reach * 0.7,
          { scale: 0.65, rot: aimAng });
      } else {
        playFx('pow', P.x + Math.cos(aimAng) * 46, P.y + Math.sin(aimAng) * 46, { scale: 0.85, tint: weaponTier(def) === 4 ? 0xffd54a : undefined });
        if (weaponTier(def) === 4) playFx('star', P.x + Math.cos(aimAng) * 46, P.y + Math.sin(aimAng) * 46, { scale: 1.3, tint: 0xffd54a });
      }
      SFX.hit();
    } else if (def.behavior === 'nova') {
      // 光环：治疗 + 周身震伤；IMPL-FIX-07：半径 120+8L → 152+10L（Lv1 162 → Lv6 212）
      // 传说 / 融合 nova 可用 def.radius 覆盖基础半径（潮汐圣铃 / 泰坦震击 / 超新星 / 泰坦神域）
      const rr = (def.radius ? def.radius + (w.level - 1) * 8 : 152 + w.level * 10) * (aw.radiusMul || 1);
      const ndef = (aw.slow || aw.slowDur || aw.burnAll) ? { ...def, slow: def.slow || aw.slow || false, slowDur: Math.max(def.slowDur || 0, aw.slowDur || 0), burn: def.burn || aw.burnAll || false } : def;
      // 双层同心光圈向外扩散（传说 / 融合为金色）
      const ringCol = tier4 ? 0xffd54a : 0xffe066;
      const haloRing = new Graphics();
      haloRing.arc(0, 0, rr, 0, Math.PI * 2).stroke({ width: 8, color: ringCol, alpha: 0.42 });
      haloRing.arc(0, 0, rr * 0.82, 0, Math.PI * 2).stroke({ width: 3, color: 0xffffff, alpha: 0.62 });
      haloRing.position.set(P.x, P.y);
      playCustomFx(() => haloRing, 0.55, (dt, f) => {
        const k = clamp(f.life / 0.55, 0, 1);
        haloRing.alpha = 1 - k;
        haloRing.scale.set(0.75 + k * 0.35);
        return k >= 1;
      });
      if (def.clearShots || aw.clearShots) {
        for (let j = enemyShots.length - 1; j >= 0; j--) {
          const s = enemyShots[j];
          if (dist2(P.x, P.y, s.x, s.y) > rr * rr) continue;
          playFx('poof', s.x, s.y, { scale: 0.5, tint: 0xfff3b0 });
          if (s.sp && !s.sp.destroyed) { if (s.sp.parent) s.sp.parent.removeChild(s.sp); s.sp.destroy(); }
          enemyShots.splice(j, 1);
        }
      }
      for (const e of enemies) {
        if (e.dead) continue;
        if (dist2(P.x, P.y, e.x, e.y) < rr * rr) {
          damageEnemy(e, dmg(), P.x, P.y, ndef);
          if (def.kb && !e.dead && !e.bossLike) {
            const a = Math.atan2(e.y - P.y, e.x - P.x);
            e.kb = 0.16; e.kbx = Math.cos(a) * def.kb; e.kby = Math.sin(a) * def.kb;
          }
        }
      }
      for (const st of structures) {
        if (st.dead) continue;
        if (dist2(P.x, P.y, st.x, st.y) < rr * rr) damageStructure(st, dmg(), P.x, P.y);
      }
      if (def.heal) {
        const hv = def.heal * w.level;
        P.hp = Math.min(maxHpTotal(), P.hp + hv);
        spawnDmgText('+' + hv, P.x, P.y - 44, 0x7dff9b);
      }
      if (tier4) { playFx('star', P.x, P.y, { scale: 1.5 * rr / 170, tint: 0xffd54a }); if (!reduceMotion) shake = Math.max(shake, 5); }
      SFX.explode();
    }
  }
}

// ---------- 漩涡 / 灵界之门：定点持续吸附 + 周期伤害 + 消散海爆 ----------
function createVortex(key, x, y, def, baseDmg, aw = {}) {
  const r = (def.vortexR || 100) * (aw.vortexRadiusMul || 1);
  const dur = (def.vortexDur || 3) + (aw.vortexDurAdd || 0);
  const g = new Graphics();
  // 漩涡演出：深紫底 + 双层边界光晕 + 5 道螺旋臂 + 亮核（燃烧漩涡用橙红螺旋）
  g.circle(0, 0, r).fill({ color: 0x160b2e, alpha: 0.42 });
  g.circle(0, 0, r).stroke({ width: 3.2, color: 0xc084ff, alpha: 0.55 });
  g.circle(0, 0, r * 0.86).stroke({ width: 1.6, color: 0xffd54a, alpha: 0.35 });
  for (let i = 0; i < 5; i++) {
    const rr = r * (0.22 + i * 0.165);
    g.arc(0, 0, rr, i * 1.26, i * 1.26 + Math.PI * 1.42)
      .stroke({ width: 5.4 - i * 0.72, color: i % 2 ? (def.burn ? 0xff7a3d : 0x8be8ff) : 0xffd54a, alpha: 0.74 - i * 0.09 });
  }
  g.circle(0, 0, r * 0.2).fill({ color: 0xfff3b0, alpha: 0.85 });
  g.circle(0, 0, r * 0.1).fill({ color: 0xffffff, alpha: 0.95 });
  g.position.set(x, y);
  entityLayer.addChild(g);
  const tick = def.vortexTick || 0.25;
  const v = {
    key, x, y, r, base: baseDmg || def.dmg, perTick: (baseDmg || def.dmg) * tick * 0.9,
    life: dur, maxLife: dur, tick, tickT: 0.05, pull: def.vortexPull || 120,
    def, aw, g, phase: rand(0, 6), slow: !!(def.slow || aw.slow), burn: !!(def.burn),
    boom: !!aw.vortexBoom, kb: def.kb || 0,
  };
  vortices.push(v);
  return v;
}
function updateVortices(dt) {
  for (let i = vortices.length - 1; i >= 0; i--) {
    const v = vortices[i];
    v.life -= dt;
    v.tickT -= dt;
    v.phase += dt;
    const g = v.g;
    if (g && !g.destroyed) {
      g.rotation += dt * 3.2;
      const k = clamp(v.life / Math.max(0.01, v.maxLife), 0, 1);
      g.alpha = k < 0.2 ? k / 0.2 : 0.86 + 0.14 * Math.sin(v.phase * 6);
    }
    // 吸附：1.35 倍半径内的敌人被拉向中心（Boss 只受 18% 牵引），并附带减速
    const pr = v.r * 1.35, pr2 = pr * pr;
    for (const e of enemies) {
      if (e.dead) continue;
      const d2v = dist2(v.x, v.y, e.x, e.y);
      if (d2v > pr2) continue;
      const d = Math.sqrt(d2v) || 1;
      if (d > v.r * 0.35) {
        const pull = v.pull * dt * (e.bossLike ? 0.18 : 1);
        e.x = clamp(e.x - (e.x - v.x) / d * pull, 20, WORLD_W - 20);
        e.y = clamp(e.y - (e.y - v.y) / d * pull, 20, WORLD_H - 20);
      }
      if (v.slow) e.slow = Math.max(e.slow || 0, 0.35);
    }
    if (v.tickT <= 0) {
      v.tickT = v.tick;
      const sd = { ...v.def };
      if (v.slow) sd.slow = true;
      if (v.def.slowDur) sd.slowDur = v.def.slowDur;
      for (const e of enemies) {
        if (e.dead || dist2(v.x, v.y, e.x, e.y) > v.r * v.r) continue;
        damageEnemy(e, v.perTick, v.x, v.y, sd);
        if (v.burn && !e.dead) { e.burn = Math.max(e.burn || 0, 1.6); }
      }
      for (const st of structures) {
        if (st.dead || dist2(v.x, v.y, st.x, st.y) > (v.r + st.r) * (v.r + st.r)) continue;
        damageStructure(st, v.perTick, v.x, v.y);
      }
    }
    if (v.life <= 0) {
      // 觉醒：漩涡消散时海爆（半径 r*1.4，80% 基础伤害）
      if (v.boom) {
        const br = v.r * 1.4;
        const bd = v.base * 0.8;
        const sd = { ...v.def, slow: true, slowDur: 2.2 };
        for (const e of enemies) {
          if (e.dead || dist2(v.x, v.y, e.x, e.y) > (br + e.r) * (br + e.r)) continue;
          damageEnemy(e, bd, v.x, v.y, sd);
          if (!e.bossLike && !e.dead) { const a = Math.atan2(e.y - v.y, e.x - v.x); e.kb = 0.16; e.kbx = Math.cos(a) * 260; e.kby = Math.sin(a) * 260; }
        }
        playFx('boom', v.x, v.y, { scale: br / 70, tint: 0x8be8ff });
        playFx('star', v.x, v.y, { scale: br / 90, tint: 0xffd54a });
        if (!reduceMotion) shake = Math.max(shake, 6);
        SFX.explode();
      }
      if (g && !g.destroyed) { if (g.parent) g.parent.removeChild(g); g.destroy(); }
      vortices.splice(i, 1);
    }
  }
}

// ---------- 融合奥义：直线光束（贯穿整条射线）----------
function castBeam(ox, oy, ang, halfW, range, dmgVal, sd, tint = 0xffd54a) {
  const dx = Math.cos(ang), dy = Math.sin(ang);
  const ex = ox + dx * range, ey = oy + dy * range;
  // 光束演出：外辉 / 中彩 / 金芯 / 白芯四层 + 起点爆闪 + 终点爆点（普通光束武器与融合奥义共用）
  if (!perfMode) {
    const g = new Graphics();
    g.moveTo(ox, oy).lineTo(ex, ey).stroke({ width: halfW * 3.8, color: tint, alpha: 0.15 });
    g.moveTo(ox, oy).lineTo(ex, ey).stroke({ width: halfW * 2.3, color: tint, alpha: 0.4 });
    g.moveTo(ox, oy).lineTo(ex, ey).stroke({ width: halfW * 1.15, color: 0xffb02e, alpha: 0.72 });
    g.moveTo(ox, oy).lineTo(ex, ey).stroke({ width: Math.max(3, halfW * 0.5), color: 0xffffff, alpha: 0.98 });
    g.circle(ox, oy, halfW * 1.2).fill({ color: tint, alpha: 0.32 });
    g.circle(ox, oy, halfW * 0.62).fill({ color: 0xffffff, alpha: 0.85 });
    g.circle(ex, ey, halfW * 0.95).fill({ color: tint, alpha: 0.48 });
    g.circle(ex, ey, halfW * 0.42).fill({ color: 0xffffff, alpha: 0.92 });
    playCustomFx(() => g, 0.34, (dtx, f) => {
      const k = clamp(f.life / 0.34, 0, 1);
      g.alpha = (1 - k) * 0.98;
      return k >= 1;
    });
  }
  const hitOne = (tx, ty, tr) => {
    const px = tx - ox, py = ty - oy;
    const proj = clamp(px * dx + py * dy, 0, range);
    const qx = ox + dx * proj, qy = oy + dy * proj;
    return dist2(qx, qy, tx, ty) <= (halfW + tr) * (halfW + tr);
  };
  for (const e of enemies) {
    if (e.dead || !hitOne(e.x, e.y, e.r)) continue;
    damageEnemy(e, dmgVal, ox, oy, sd);
    if (!e.dead) playFx('hitSpark', e.x, e.y, { scale: 0.7, tint });
    if (!e.dead && sd?.boomOnHit) {
      const br = typeof sd.boomOnHit === 'number' ? sd.boomOnHit : 60;
      for (const e2 of enemies) {
        if (e2.dead || e2 === e) continue;
        if (dist2(e.x, e.y, e2.x, e2.y) < br * br) damageEnemy(e2, dmgVal * 0.5, e.x, e.y, sd);
      }
      playFx('boom', e.x, e.y, { scale: br / 70, tint: 0xffd54a });
    }
  }
  for (const st of structures) {
    if (!st.dead && hitOne(st.x, st.y, st.r + 4)) damageStructure(st, dmgVal, ox, oy);
  }
}

// ---------- 融合奥义：每把融合神兵周期释放的专属大招（8 种类型）----------
// 演出层次：大字横幅 + 全屏闪光 + 施法者多层冲击环 + 专属音效；各类型的命中点再叠专属特效（扩散冲击环 / 天降光柱 / 光束爆点）
function fireFusionUltimate(key, w, def, dmgVal) {
  const u = def.ultimate;
  if (!u) return;
  const n = u.n || 6, mul = u.mul || 1, r = u.r || 90;
  const ultName = def.ultName || '融合奥义';
  // ① 通用演出：大字横幅、全屏闪白、施法者冲击环、星爆、震屏、专属音效
  showUltBanner('⚡ 奥义 · ' + ultName, `${def.icon} ${def.name}`, '#ffe9a8');
  flashScreen();
  ultShockRing(P.x, P.y, Math.max(200, r * 1.15), 0xffd54a, 0xc084ff, 0.62);
  playFx('star', P.x, P.y, { scale: 2.6, tint: 0xffd54a });
  if (!reduceMotion) shake = Math.max(shake, 10);
  SFX.ult();
  // 取落点目标：优先最近的敌人，否则玩家四周随机
  const pickTarget = (i) => {
    if (i === 0) { const t = nearestEnemy(620); if (t) return { x: t.x, y: t.y }; }
    const t = nearestEnemy(620, P.x + rand(-260, 260), P.y + rand(-260, 260));
    if (t) return { x: t.x + rand(-24, 24), y: t.y + rand(-24, 24) };
    return { x: clamp(P.x + rand(-220, 220), 40, WORLD_W - 40), y: clamp(P.y + rand(-220, 220), 40, WORLD_H - 40) };
  };
  const kbApply = (e, cx, cy, force) => { if (!e.dead && !e.bossLike) { const a = Math.atan2(e.y - cy, e.x - cx); e.kb = 0.16; e.kbx = Math.cos(a) * force; e.kby = Math.sin(a) * force; } };

  if (u.type === 'meteorRain' || u.type === 'skyRain') {
    const kind = u.kind || 'meteor';
    const isMeteor = u.type === 'meteorRain';
    const tint = kind === 'ice' ? 0x8be8ff : kind === 'raven' ? 0xc9a8ff : kind === 'lightning' ? 0xffe14d : 0xff9f43;
    const burnOn = !!(u.burn || (isMeteor && def.burn));
    const sd = { ...def, burn: burnOn, slow: !!u.slow, slowDur: 2.8, chain: !!u.chain, boomOnHit: 0, antiShot: false };
    // 第一波：天降物落下（放大 1.6×）+ 大范围爆炸 + 扩散冲击环 + 击退
    for (let i = 0; i < n; i++) {
      const t = pickTarget(i);
      const mx = clamp(t.x, 30, WORLD_W - 30), my = clamp(t.y, 30, WORLD_H - 30);
      playSkyStrike(mx, my, kind, 1.6);
      playFx('boom', mx, my, { scale: r / 52, tint });
      playFx('star', mx, my, { scale: r / 95, tint: 0xfff3b0 });
      ultShockRing(mx, my, r, tint, 0xfff3b0, 0.5);
      for (const e of enemies) {
        if (e.dead || dist2(mx, my, e.x, e.y) > (r + e.r) * (r + e.r)) continue;
        damageEnemy(e, dmgVal * mul, mx, my, sd);
        kbApply(e, mx, my, 190);
      }
      for (const st of structures) {
        if (!st.dead && dist2(mx, my, st.x, st.y) < (r + st.r) * (r + st.r)) damageStructure(st, dmgVal * mul, mx, my);
      }
      if (!reduceMotion && i % 2 === 0) shake = Math.max(shake, 5);
    }
    // 第二波余震：0.42s 后不到 6 处落点再爆一轮（70% 伤害 + 击退）
    for (let i = 0; i < Math.min(n, 5); i++) {
      const t = pickTarget(i + 50);
      const mx = clamp(t.x, 30, WORLD_W - 30), my = clamp(t.y, 30, WORLD_H - 30);
      scheduleAoe(mx, my, r * 0.9, dmgVal * mul * 0.7, sd, 0.42, { color1: tint, color2: 0xffffff, shake: 5, kb: 160 });
    }
    SFX.explode();
  } else if (u.type === 'bladeStorm' || u.type === 'boomerangRing') {
    const isBoom = u.type === 'boomerangRing';
    const shp = u.shape || 'axe';
    const sd = { ...def, shape: shp, fusion: true,
      boomerang: isBoom, returnDouble: false, wallBounce: 0, grow: 0,
      burn: def.burn || false, slow: false, chain: true, boomOnHit: 0, antiShot: false, homing: 0, mine: false };
    const rot = elapsed * 0.7;
    // 双环齐射：外环 n 枚，紧接着内环（反向错位、0.86 倍速）形成密不透风的刃轮风暴
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 + rot;
      spawnProj(shp, P.x, P.y, a, u.speed || 420, dmgVal * mul, u.pierce || 4, sd, isBoom ? (u.range || 500) : 620);
    }
    const n2 = Math.round(n * 0.6);
    for (let i = 0; i < n2; i++) {
      const a = (i / n2) * Math.PI * 2 + rot + 0.4;
      spawnProj(shp, P.x, P.y, a, (u.speed || 420) * 0.86, dmgVal * mul, u.pierce || 4, sd, isBoom ? (u.range || 500) : 620);
    }
    ultShockRing(P.x, P.y, 190, isBoom ? 0x9fe8ff : 0xffd54a, 0xff7a3d, 0.55);
    SFX.shoot();
  } else if (u.type === 'superNova') {
    const sd = { ...def, slow: !!u.slow, slowDur: 2.8, boomOnHit: 0, antiShot: false };
    if (u.clearShots) {
      for (const s of enemyShots) playFx('poof', s.x, s.y, { scale: 0.55, tint: 0xfff3b0 });
      clearEnemyShots();
    }
    // 视觉：三圈依次扩散的超新星环 + 六道星芒
    const ring = new Graphics();
    ring.circle(0, 0, 30).stroke({ width: 14, color: 0xffd54a, alpha: 0.8 });
    ring.circle(0, 0, 58).stroke({ width: 6, color: 0xffffff, alpha: 0.6 });
    ring.circle(0, 0, 90).stroke({ width: 3, color: 0xc084ff, alpha: 0.5 });
    for (let i = 0; i < 6; i++) {
      const a = i * Math.PI / 3;
      ring.moveTo(Math.cos(a) * 20, Math.sin(a) * 20).lineTo(Math.cos(a) * r * 0.95, Math.sin(a) * r * 0.95).stroke({ width: 4, color: 0xffe9a8, alpha: 0.5 });
    }
    ring.position.set(P.x, P.y);
    ring.scale.set(0.5);
    playCustomFx(() => ring, 0.85, (dtx, f) => {
      const k = clamp(f.life / 0.85, 0, 1);
      ring.alpha = (1 - k) * 0.95;
      ring.scale.set(0.5 + k * (r / 60));
      ring.rotation += dtx * 0.8;
      return k >= 1;
    });
    for (const e of enemies) {
      if (e.dead || dist2(P.x, P.y, e.x, e.y) > (r + e.r) * (r + e.r)) continue;
      damageEnemy(e, dmgVal * mul, P.x, P.y, sd);
      kbApply(e, P.x, P.y, 300);
    }
    for (const st of structures) {
      if (!st.dead && dist2(P.x, P.y, st.x, st.y) < (r + st.r) * (r + st.r)) damageStructure(st, dmgVal * mul, P.x, P.y);
    }
    // 第二段：0.4s 后 0.72× 半径的余波（70% 伤害、再次清弹 + 击退）
    scheduleAoe(P.x, P.y, r * 0.72, dmgVal * mul * 0.7, sd, 0.4, { color1: 0xffd54a, color2: 0xffffff, shake: 10, kb: 320, clearShots: u.clearShots });
    ultShockRing(P.x, P.y, r, 0xffd54a, 0xc084ff, 0.78);
    if (!reduceMotion) shake = Math.max(shake, 13);
    playFx('boom', P.x, P.y, { scale: r / 52, tint: 0xffd54a });
    SFX.explode();
  } else if (u.type === 'mineField') {
    const sd = { ...def, fusion: true, burn: !!u.burn, slow: false, chain: false, boomOnHit: 0, antiShot: false, homing: 0, mine: true, fuse: 1.15, blastR: r };
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 + rand(-0.14, 0.14);
      const d = rand(120, 280);
      const mx = clamp(P.x + Math.cos(a) * d, 30, WORLD_W - 30), my = clamp(P.y + Math.sin(a) * d, 30, WORLD_H - 30);
      spawnProj('rune', mx, my, 0, 0, dmgVal * mul, 1, sd, 1);
    }
    ultShockRing(P.x, P.y, 260, 0xff7a3d, 0xffd54a, 0.6);
    SFX.select();
  } else if (u.type === 'vortexGate') {
    const vd = { vortexR: r, vortexDur: u.dur || 3.6, vortexTick: 0.25, vortexPull: u.pull || 160,
      vortexTickMul: 0.55, burn: true, slow: false, cat: def.cat, name: '灵界之门' };
    for (let i = 0; i < n; i++) {
      const t = i === 0 ? pickTarget(0) : { x: P.x + rand(-220, 220), y: P.y + rand(-220, 220) };
      const vx = clamp(t.x, 80, WORLD_W - 80), vy = clamp(t.y, 80, WORLD_H - 80);
      createVortex('ult_' + key, vx, vy, vd, dmgVal * mul, {});
      ultShockRing(vx, vy, r * 0.95, 0xc084ff, 0xffd54a, 0.7);
    }
    SFX.shoot2();
  } else if (u.type === 'beamCross') {
    const sd = { ...def, fusion: true, burn: false, slow: def.slow || false, boomOnHit: 0, antiShot: false };
    const wd = u.width || 44;
    const off = elapsed * 0.5;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 + off;
      castBeam(P.x, P.y, a, wd / 2, 660, dmgVal * mul, sd, i % 2 ? 0xffd54a : 0xff9f43);
      const ex = clamp(P.x + Math.cos(a) * 600, 40, WORLD_W - 40), ey = clamp(P.y + Math.sin(a) * 600, 40, WORLD_H - 40);
      playFx('star', ex, ey, { scale: 1.5, tint: 0xffe9a8 });
    }
    // 击退：让被光束命中的敌人被震开（非 Boss）
    for (const e of enemies) if (!e.dead && dist2(P.x, P.y, e.x, e.y) < 660 * 660) kbApply(e, P.x, P.y, 230);
    if (!reduceMotion) shake = Math.max(shake, 9);
    SFX.shoot();
  }
  // 额外爆炸音效（超新星 / 天降系已在分支内单独播放过）
  if (u.type !== 'superNova' && u.type !== 'meteorRain' && u.type !== 'skyRain') SFX.explode?.();
}

function nearestEnemy(maxR = Infinity, fromX = P.x, fromY = P.y) {
  let best = null, bd = Number.isFinite(maxR) ? maxR * maxR : Infinity;
  for (const e of enemies) {
    if (e.dead) continue;
    const d = dist2(fromX, fromY, e.x, e.y);
    if (d < bd) { bd = d; best = e; }
  }
  return best;
}

// ---------- 投射物外观：pixelfx 弹体动画 ----------
// 这 6 种形状的弹体换成 pixelfx 精灵动画（朝右绘制）；不在表内的形状继续走 entities.js 的 Graphics 手绘。
// 注意：动画弹体带 _fxAnim / _fxBaseScale 标记，spawnProj 里跳过 tint、旋转与旋转动画（不破坏已烘焙色板）。
const SHAPE_FX = { fire: 'fireball', ice: 'iceLance', coin: 'coinSpin', orb: 'arcaneOrb', claw: 'clawSwipe', bat: 'batProj' };
// 彩虹泡泡：七色弹幕按顺序循环上色（只改弹体 tint，不变更伤害/穿透/定价）
const RAINBOW_COLORS = [0xff5b6e, 0xffa63d, 0xffe14d, 0x7ede7e, 0x5fc8ff, 0x8b7dff, 0xe77dff];
function makeProjectileSprite(kind) {
  const fxKey = SHAPE_FX[kind];
  const d = fxKey ? fxTextures[fxKey] : null;
  if (!d) return makeProjectile(kind);
  const sp = new AnimatedSprite(d.frames);
  const anc = d.anchor || [0.5, 0.5];
  sp.anchor.set(anc[0], anc[1]);
  sp.animationSpeed = d.fps / 60;
  // 弹体存活期间循环播放（claw-swipe 原素材是 one-shot，飞行中停在末帧会「定格」）
  sp.loop = true;
  sp.scale.set(d.scale);
  sp.play();
  sp._fxAnim = true;
  sp._fxBaseScale = d.scale;
  return sp;
}

// 弹体硬上限：后期弹幕过多时优先回收「飞得最远 / 最旧」的非追踪弹（玩家基本无感知），保证帧率
const MAX_PROJECTILES = 220;
// 玩家弹幕整体透明度：稍微淡化（0.8），后期满屏弹幕时更容易与敌方红环弹幕区分
const PLAYER_PROJ_ALPHA = 0.8;
function recycleOneProjectile() {
  if (!projectiles.length) return;
  let idx = -1, bestTravel = -1;
  for (let i = 0; i < projectiles.length; i++) {
    const p = projectiles[i];
    if (p.homing) continue; // 追踪弹优先保留
    const tv = p.travel || 0;
    if (tv > bestTravel) { bestTravel = tv; idx = i; } // 距离相同取索引更靠前（更旧）的一颗
  }
  if (idx < 0) idx = 0; // 全是追踪弹：回收最旧的一颗
  const p = projectiles[idx];
  if (p.sp && !p.sp.destroyed) { if (p.sp.parent) p.sp.parent.removeChild(p.sp); p.sp.destroy(); }
  if (p.aura && !p.aura.destroyed) { if (p.aura.parent) p.aura.parent.removeChild(p.aura); p.aura.destroy(); }
  projectiles.splice(idx, 1);
}
function spawnProj(kind, x, y, ang, speed, dmg, pierce = 1, def, range = 480) {
  if (projectiles.length >= MAX_PROJECTILES) recycleOneProjectile(); // 超限先回收最远/最旧的非追踪弹
  if (!(pierce >= 1)) pierce = 1; // 未配置穿透的弹药一律只命中 1 个目标
  // 商店特殊技能：贯通强化让所有子弹穿透 +N；弹射强化赋予弹射次数
  const modPierce = P.mods.pierceBonus || 0;
  const basePierce = pierce;
  pierce = pierce + modPierce;
  const sp = makeProjectileSprite(kind);
  sp.position.set(x, y);
  // pixelfx 弹体素材本身就是朝右绘制 → rotation 直接用飞行角；手绘 spike/needle/bone 是竖直绘制才补 π/2
  sp.rotation = sp._fxAnim ? ang : ang + (kind === 'spike' || kind === 'needle' || kind === 'bone' || kind === 'javelin' ? Math.PI / 2 : 0);
  // 用类别/形状色调区分投射物（包子/爱心保持原色；火焰弹默认原色，奶霸龙焰可染色）
  // pixelfx 弹体色板已烘焙在素材里 → 不再 tint（否则整体被染成单色）
  if (!sp._fxAnim && kind !== 'bun' && kind !== 'heart') {
    const tint = def?.tint || projColor(kind);
    // 已自带配色的形状不覆盖，仅对纯白系（以及需要染色的火焰弹）上色
    if (kind === 'needle' || kind === 'bone' || kind === 'dart' || kind === 'claw' || kind === 'feather'
      || ((kind === 'fire' || kind === 'bubble') && def?.tint != null)) sp.tint = tint;
  }
  entityLayer.addChild(sp);
  sp.alpha = PLAYER_PROJ_ALPHA; // 玩家弹幕略微淡化，避免与敌方红环弹幕混淆
  // 传说弹体：金色双层光环 + 更大体积 + 闪电链，视觉与实战都明显强于普通弹
  const legendary = !!(def && weaponTier(def) === 4);
  const fusion = !!(def && def.fusion);
  let aura = null;
  if (legendary) {
    aura = new Graphics();
    if (fusion) {
      // 融合神兵弹体：三重金紫流光环 + 四道星芒，体积更大（1.75×），一眼区别于普通传说
      aura.circle(0, 0, 18).stroke({ width: 3, color: 0xffd54a, alpha: 0.62 });
      aura.circle(0, 0, 25).stroke({ width: 1.8, color: 0xc084ff, alpha: 0.58 });
      aura.circle(0, 0, 32).stroke({ width: 1.2, color: 0xffffff, alpha: 0.32 });
      for (let i = 0; i < 4; i++) {
        const a = i * Math.PI / 2;
        aura.moveTo(Math.cos(a) * 20, Math.sin(a) * 20).lineTo(Math.cos(a) * 35, Math.sin(a) * 35).stroke({ width: 2.4, color: 0xffe27a, alpha: 0.72 });
      }
    } else {
      aura.circle(0, 0, 14).stroke({ width: 2.4, color: 0xffd54a, alpha: 0.45 });
      aura.circle(0, 0, 21).stroke({ width: 1.2, color: 0xffffff, alpha: 0.2 });
    }
    aura.position.set(x, y);
    entityLayer.addChild(aura);
    sp.scale.set(sp._fxAnim ? sp._fxBaseScale * (fusion ? 1.75 : 1.4) : (fusion ? 1.75 : 1.4));
  }
  // 银河漩涡：星系法球外圈星环（细环 + 四颗小星），复用 aura 通道随弹体移动/旋转
  if (!legendary && def?.galaxy) {
    aura = new Graphics();
    aura.circle(0, 0, 15).stroke({ width: 1.2, color: 0x9db8ff, alpha: 0.36 });
    for (let i = 0; i < 4; i++) {
      const a = i * Math.PI / 2;
      aura.circle(Math.cos(a) * 15, Math.sin(a) * 15, 1.8).fill({ color: 0xfff3b0, alpha: 0.75 });
    }
    aura.position.set(x, y);
    entityLayer.addChild(aura);
  }
  const proj = {
    sp, aura, legendary, fusion, x, y, vx: Math.cos(ang) * speed, vy: Math.sin(ang) * speed,
    dmg, pierce, basePierce, life: 2.8, hit: new Set(), kind, speed, def,
    range: range || 480, travel: 0,
    homing: def?.homing || 0, burn: !!def?.burn, slow: !!def?.slow, chain: !!def?.chain || legendary,
    // 传说觉醒标记：龙息重炮击落敌方弹幕 + 命中小爆炸 / 星界麒麟圣火灼烧 / 海啸减速持续翻倍
    antiShot: !!def?.antiShot,
    boomOnHit: typeof def?.boomOnHit === 'number' ? def.boomOnHit : (def?.boomOnHit ? 60 : 0),
    holyBurn: !!def?.holyBurn, slowDur: def?.slowDur || 0,
    bounce: P.mods.bounce || 0,
    // —— 新攻击类型标记 ——
    wallBounce: def?.wallBounce || 0,              // 弹跳：边界 / 障碍反弹次数
    boomerang: !!def?.boomerang,                    // 回旋：飞出后折返
    returnDouble: !!def?.returnDouble,              // 回旋觉醒：返程伤害翻倍
    returning: false, doubled: false, outTravel: 0, // 回旋状态
    grow: def?.grow || 0,                          // 成长：飞行中体积放大
    baseScale: sp.scale.x,                         // 原始缩放（成长缩放基准）
    mine: !!def?.mine, fuse: def?.fuse || 0, blastR: def?.blastR || 80, // 延时符文 / 地雷
    launchX: x, launchY: y,
    target: null, rf: 0,
  };
  projectiles.push(proj);
  // 金币自带 coin-spin 动画 → 不再叠 onRender 自转（其余 bun/star/petal 手绘弹仍保持原自转）
  if (!sp._fxAnim && (kind === 'bun' || kind === 'star' || kind === 'petal')) { sp.rotation = 0; sp.onRender = () => { sp.rotation += 0.22; }; }
  return proj;
}

// ---------- 敌人 ----------
let enemyId = 0;
// 统一创建敌人实体（含 Boss 字段齐全：burn/slow/burnAcc/baseScale 等，避免 NaN 与缩放累乘）
// 使用 pixelfx 精灵动画的怪物类型（其余（石头怪 / Boss）仍走 entities.js 的手绘 Graphics）
const ANIM_ENEMIES = new Set(['slime', 'bat', 'ghost', 'frog', 'wisp', 'jellyfish']);
function makeEnemyEntity(type, x, y, elite) {
  const t = ENEMY_TYPES[type];
  const isGrand = GRAND_BOSSES.has(type);       // 死神 / 暴走火龙（最终级体型）
  const isMini = MINI_BOSSES.includes(type);    // 大关卡专属小 Boss
  const isBossLike = BOSS_TYPES.has(type);
  // 史莱姆 / 蝙蝠 / 幽灵 / 毒蛙 / 鬼火 / 水母用 pixelfx 精灵动画（loadFX 已加载）；其余类型仍用 entities.js 的 Graphics 手绘
  const anim = ANIM_ENEMIES.has(type) ? fxTextures[type] : null;
  const sprite = makeEnemy(type, isBossLike ? false : elite, anim);
  sprite.position.set(x, y);
  entityLayer.addChild(sprite);
  const hpBar = makeHpBar(isGrand ? 96 : isMini ? 74 : 40, isGrand ? 8 : isMini ? 7 : 6);
  hpBar.position.set(0, -t.r - (isBossLike ? 14 : 8));
  hpBar.visible = elite || isBossLike;
  sprite.addChild(hpBar);

  // 敌人成长：基础曲线 ×（第 15 波起）血月狂怒倍率；精英 hp×2.2 / dmg×1.5 / speed×1.15 / xp×3；
  // 单次受击伤害受软上限保护（w≥15 起上限逐波放开：normal 0.55→0.85，boss 0.72→1.05）。
  const surge = isSurgeWave(wave);
  const hpMul = enemyHpMul(wave);
  const dmgMulE = enemyDmgMul(wave);
  const speedMul = enemySpeedMul(wave) * featureEnemySpeedMul(); // 冰封大地：怪物移速 +25%
  const capNormal = dmgSoftCapFor(wave, false), capBoss = dmgSoftCapFor(wave, true);
  const playerMaxHp = maxHpTotal();
  let hp, spd, dmg, rawDmg, xp, r;
  if (isGrand) {
    // 死神在无限模式会反复出现，血量倍率封顶，避免后期变成无法击杀的血包
    hp = t.hp * (type === 'reaper' ? Math.min(hpMul, BOSS_HP_CAP) : Math.min(hpMul, BOSS_HP_CAP * 1.6));
    spd = t.speed * Math.min(1.5, speedMul);
    rawDmg = t.dmg * (1 + Math.max(0, wave - 5) * 0.25) * surgeDmgMul(wave);
    dmg = Math.min(rawDmg, playerMaxHp * capBoss);
    xp = t.xp;
    r = t.r;
  } else if (isMini) {
    hp = t.hp * Math.min(hpMul, MINI_HP_CAP);
    spd = t.speed * Math.min(1.6, speedMul);
    rawDmg = t.dmg * dmgMulE;
    dmg = Math.min(rawDmg, playerMaxHp * capBoss);
    xp = t.xp;
    r = t.r;
  } else {
    hp = t.hp * Math.min(hpMul, NORMAL_HP_CAP) * (elite ? ELITE.hp : 1);
    spd = t.speed * speedMul * (elite ? ELITE.speed : 1);
    rawDmg = t.dmg * dmgMulE * (elite ? ELITE.dmg : 1);
    dmg = Math.min(rawDmg, playerMaxHp * capNormal);
    xp = t.xp * (elite ? ELITE.xp : 1);
    r = t.r * (elite ? ELITE.r : 1);
  }

  const e = {
    id: ++enemyId, type, sprite, hpBar, x, y,
    elite: isBossLike ? false : elite, isElite: elite || isBossLike,
    bossLike: isBossLike, grandBoss: isGrand, miniBoss: isMini,
    baseScale: isBossLike ? 1 : (elite ? ELITE.r : 1),
    hp, maxHp: hp, speed: spd, dmg, rawDmg, xp, r,
    kb: 0, kbx: 0, kby: 0, flicker: 0,
    burn: 0, slow: 0, burnAcc: 0, burnTick: 0,
    dead: false, barShowT: 0, lastDmg: null,
    surge, phase2: false, followT: 0, trailT: 0, // 血月狂怒 / Boss 二阶段 / 延迟追弹 / 冲刺火尾
    dashCd: 3, dashT: 0, atkCd: rand(1.4, 2.8, 'spawn'), frogLeapT: 0,
    skillCd: rand(1.6, 3.4, 'spawn'), leapT: 0, skillPhase: 0, skillTimer: 0, // 小 Boss / Boss 技能冷却、跳跃、死神三段轮换与延迟冲击波
  };
  // 血月狂怒视觉：精英 / Boss 身上套一圈赤红怒环（普通怪不加，避免画面过度拥挤）
  if (surge && (elite || isBossLike)) {
    const aura = new Graphics().circle(0, 0, t.r + (isBossLike ? 10 : 7)).stroke({ width: 2.4, color: 0xff4d2e, alpha: 0.7 });
    aura.circle(0, 0, t.r + (isBossLike ? 16 : 11)).stroke({ width: 1.2, color: 0xffc43d, alpha: 0.42 });
    sprite.addChildAt(aura, 0);
    e.rageAura = aura;
  }
  if (obstacles.length || landmarks.length) resolveSolids(e, r * 0.85, P.x, P.y); // 不刷在障碍物 / 湖泊里
  enemies.push(e);
  return e;
}

// 调试/报告用：任意波次的敌人数值与刷怪参数（不依赖当前波次，不修改任何状态）
function buildWaveStats(w = wave) {
  const wn = Math.max(1, Math.round(w));
  const hpMul = enemyHpMul(wn), dmgMulE = enemyDmgMul(wn), speedMul = enemySpeedMul(wn);
  const eliteChance = eliteChanceFor(wn), rate = enemySpawnRate(wn), batchChance = enemyBatchChance(wn);
  const playerMaxHp = maxHpTotal();
  const capNormal = playerMaxHp * dmgSoftCapFor(wn, false), capBoss = playerMaxHp * dmgSoftCapFor(wn, true);
  const mk = (type, elite) => {
    const t = ENEMY_TYPES[type];
    const isBoss = BOSS_TYPES.has(type);
    const isMini = MINI_BOSSES.includes(type);
    let hp, rawDmg, spd, r, xp;
    if (isBoss && !isMini) {
      hp = t.hp * (type === 'reaper' ? Math.min(hpMul, BOSS_HP_CAP) : Math.min(hpMul, BOSS_HP_CAP * 1.6));
      spd = t.speed * Math.min(1.5, speedMul); rawDmg = t.dmg * (1 + Math.max(0, wn - 5) * 0.25) * surgeDmgMul(wn); r = t.r; xp = t.xp;
    } else if (isMini) {
      hp = t.hp * Math.min(hpMul, MINI_HP_CAP); spd = t.speed * Math.min(1.6, speedMul); rawDmg = t.dmg * dmgMulE; r = t.r; xp = t.xp;
    } else {
      hp = t.hp * Math.min(hpMul, NORMAL_HP_CAP) * (elite ? ELITE.hp : 1);
      spd = t.speed * speedMul * (elite ? ELITE.speed : 1);
      rawDmg = t.dmg * dmgMulE * (elite ? ELITE.dmg : 1);
      r = t.r * (elite ? ELITE.r : 1); xp = t.xp * (elite ? ELITE.xp : 1);
    }
    const cap = isBoss ? capBoss : capNormal;
    return { hp: Math.round(hp), dmg: +Math.min(rawDmg, cap).toFixed(1), rawDmg: +rawDmg.toFixed(1), speed: +spd.toFixed(1), r: +r.toFixed(1), xp };
  };
  return {
    wave: wn, hpMul: +hpMul.toFixed(3), dmgMul: +dmgMulE.toFixed(3), speedMul: +speedMul.toFixed(3),
    hpMulBase: +enemyHpMulBase(wn).toFixed(3), dmgMulBase: +enemyDmgMulBase(wn).toFixed(3),
    surge: { active: wn >= SURGE_WAVE, from: SURGE_WAVE, hp: +surgeHpMul(wn).toFixed(3), dmg: +surgeDmgMul(wn).toFixed(3),
      softCapNormal: +dmgSoftCapFor(wn, false).toFixed(3), softCapBoss: +dmgSoftCapFor(wn, true).toFixed(3), rage: wn >= SURGE_WAVE },
    eliteChance: +eliteChance.toFixed(3), spawnRate: +rate.toFixed(2), aliveCap: aliveCapFor(wn),
    batchChance: +batchChance.toFixed(3), effectiveRate: +(rate * (1 + batchChance)).toFixed(2),
    spawns26s: Math.round(rate * 26), spawns26sEffective: Math.round(rate * (1 + batchChance) * 26),
    spawns36sEffective: Math.round(rate * (1 + batchChance) * 36),
    eliteMul: { hp: ELITE.hp, dmg: ELITE.dmg, speed: ELITE.speed, xp: ELITE.xp },
    dmgCap: { normal: Math.round(capNormal), boss: Math.round(capBoss), playerMaxHp: Math.round(playerMaxHp) },
    slime: mk('slime', false), bat: mk('bat', false), rock: mk('rock', false), boss: mk('boss', false),
    miniLava: mk('miniLava', false), miniFrost: mk('miniFrost', false), miniShadow: mk('miniShadow', false), reaper: mk('reaper', false),
    ghost: mk('ghost', false), frog: mk('frog', false), wisp: mk('wisp', false), jellyfish: mk('jellyfish', false),
    elite: { slime: mk('slime', true), bat: mk('bat', true), rock: mk('rock', true) },
  };
}

function spawnEnemy(forceElite = false) {
  // 刷怪类型（按概率分层，只在对应波次解锁新种类；wave1–2 仍只有史莱姆，wave3–4 仍是 岩石/蝙蝠/史莱姆）：
  //   wave≥3 岩石怪 12% / 蝙蝠 30%；wave≥5 幽灵 14%；wave≥6 毒蛙 12%；wave≥7 鬼火 10%；wave≥9 水母 8%
  const r = rnd('spawn');
  let type = 'slime';
  if (wave >= 3 && r < 0.12) type = 'rock';
  else if (wave >= 3 && r < 0.42) type = 'bat';
  else if (wave >= 5 && r < 0.56) type = 'ghost';
  else if (wave >= 6 && r < 0.68) type = 'frog';
  else if (wave >= 7 && r < 0.78) type = 'wisp';
  else if (wave >= 9 && r < 0.86) type = 'jellyfish';
  const elite = forceElite || (wave >= ELITE.minWave && rnd('spawn') < Math.min(1, eliteChanceFor(wave) + waveModEliteAdd()));

  // 屏幕边缘外生成
  const ang = rand(0, Math.PI * 2, 'spawn');
  const R = Math.max(app.screen.width, app.screen.height) * 0.62 + rand(40, 160, 'spawn');
  const x = clamp(P.x + Math.cos(ang) * R, 30, WORLD_W - 30);
  const y = clamp(P.y + Math.sin(ang) * R, 30, WORLD_H - 30);
  return makeEnemyEntity(type, x, y, elite);
}

function spawnEnemies(dt) {
  if (state !== 'playing') return;
  // 刷怪率 rate(w) = min(7.2, 0.8 + 0.33w + 0.010w²)；wave≥8 每 tick 有 batchChance 一次刷 2 只（IMPL-FIX-07 下调，存活上限 150）
  const rate = enemySpawnRate(wave) * waveModRateMul();
  const batchChance = enemyBatchChance(wave);
  const aliveCap = aliveCapFor(wave);
  spawnAcc += dt * rate;
  while (spawnAcc >= 1) {
    spawnAcc -= 1;
    let n = 1;
    if (batchChance > 0 && rnd('spawn') < batchChance) n = 2;
    for (let k = 0; k < n && enemies.length < aliveCap; k++) spawnEnemy();
  }
  if (spawnAcc > 4) spawnAcc = 4; // 防止长时间暂停/卡顿后一次性爆刷
}

function updateEnemies(dt) {
  for (let i = enemies.length - 1; i >= 0; i--) {
    const e = enemies[i];
    if (e.dead) continue;

    // —— Boss 二阶段「狂怒化」：血量首次 ≤ 50% 时触发（解锁新招式、缩短冷却、赤红冲击环）——
    if (e.bossLike && !e.phase2 && e.hp <= e.maxHp * 0.5) {
      e.phase2 = true;
      const ENRAGE = { boss: '🐲 烈焰狂暴', reaper: '☠ 深渊狂怒', miniLava: '🔥 熔核暴走', miniFrost: '❄ 绝对冰狱', miniShadow: '🌑 影后暴怒' };
      showBanner(`⚠ ${ENRAGE[e.type] || '狂怒'}！${ENEMY_TYPES[e.type].name}进入二阶段`);
      spawnShockwave(e.x, e.y, 210, 0xff4d2e, 0.6);
      spawnShockwave(e.x, e.y, 130, 0xffc43d, 0.4);
      playFx('star', e.x, e.y, { scale: 2.2, tint: 0xff7a3c });
      playFx('boom', e.x, e.y, { scale: 1.6, tint: 0xff4d2e });
      if (!reduceMotion) shake = Math.max(shake, 9);
      e.dashCd = Math.min(e.dashCd, 1.1);
      e.skillCd = Math.min(e.skillCd, 0.7);
      // 二阶段视觉：额外一圈更亮的赤红怒环（Boss 本体）
      const ring2 = new Graphics().circle(0, 0, e.r + 16).stroke({ width: 3, color: 0xff6b3d, alpha: 0.8 });
      e.sprite.addChild(ring2);
      SFX.explode();
    }
    // —— 延迟追弹：二阶段 Boss 的连段第二波（followKind 决定弹型/方向）——
    if (e.followT > 0) {
      e.followT -= dt;
      if (e.followT <= 0) {
        const aimF = Math.atan2(P.y - e.y, P.x - e.x);
        if (e.followKind === 'bossRing') {
          for (let k = 0; k < 12; k++) spawnEnemyShot('fireball', e.x, e.y, (k / 12) * Math.PI * 2 + 0.13, 190, e.dmg * 0.45, 10, 300);
          playFx('pow', e.x, e.y, { scale: 0.9, tint: 0xff7a3d });
        } else if (e.followKind === 'lavaRing') {
          for (let k = 0; k < 6; k++) spawnEnemyShot('fireball', e.x, e.y, (k / 6) * Math.PI * 2 + 0.3, 185, e.dmg * 0.45, 10, 300);
        } else if (e.followKind === 'reaperRing') {
          for (let k = 0; k < 12; k++) spawnEnemyShot('darkOrb', e.x, e.y, (k / 12) * Math.PI * 2 + 0.2, 225, e.dmg * 0.5, 10, 340);
          playFx('pow', e.x, e.y, { scale: 1.0, tint: 0x9b6bff });
        } else if (e.followKind === 'miniFrostRing') {
          for (let k = 0; k < 6; k++) spawnEnemyShot('ice', e.x, e.y, aimF + (k - 2.5) * 0.2, 245, e.dmg * 0.5, 10, 320);
        } else if (e.followKind === 'miniShadowRing') {
          for (let k = 0; k < 8; k++) spawnEnemyShot('darkOrb', e.x, e.y, aimF + (k - 3.5) * 0.16, 235, e.dmg * 0.45, 9, 320);
        } else if (e.followKind === 'jellyRing') {
          for (let k = 0; k < 6; k++) spawnEnemyShot('darkOrb', e.x, e.y, (k / 6) * Math.PI * 2 - elapsed * 0.6, 160, e.dmg * 0.45, 8, 280);
        }
        e.followKind = '';
      }
    }

    // 大 Boss：暴走火龙（经典）与死神（有限/无限终极）技能组不同
    if (e.type === 'boss' || e.type === 'reaper') {
      e.dashCd -= dt;
      if (e.dashT > 0) {
        e.dashT -= dt;
        // 二阶段冲刺拖尾：一路留下火球 / 暗影弹（每 0.16s 一枚，随机方向）
        if (e.phase2) {
          e.trailT -= dt;
          if (e.trailT <= 0) {
            e.trailT = 0.16;
            spawnEnemyShot(e.type === 'reaper' ? 'darkOrb' : 'fireball', e.x, e.y, rand(0, Math.PI * 2), 172, e.dmg * 0.4, 9, 300);
          }
        }
      }
      if (e.dashCd <= 0 && e.dashT <= 0) {
        e.dashT = e.type === 'reaper' ? 0.8 : 1;
        e.dashCd = e.phase2 ? (e.type === 'reaper' ? 3.8 : 3.4) : (e.type === 'reaper' ? 5.5 : 5);
        SFX.dash();
        if (e.type === 'boss') {
          for (let k = 0; k < 6; k++) {
            const a = rand(0, Math.PI * 2);
            const rr = rand(36, 70);
            makeEnemyEntity('bat',
              clamp(e.x + Math.cos(a) * rr, 30, WORLD_W - 30),
              clamp(e.y + Math.sin(a) * rr, 30, WORLD_H - 30), false);
          }
        }
      }
      // 死神「死亡三连」：延迟冲击波队列（幽影翻涌的分段爆发）
      if (e.type === 'reaper' && e.skillTimer > 0) {
        e.skillTimer -= dt;
        if (e.skillTimer <= 0 && e.skillPhase === 3) {
          spawnShockwave(e.x, e.y, 200, 0x9b6bff, 0.5);
          playFx('boom', e.x, e.y, { scale: 1.2, tint: 0x6b3fa0 });
          if (P.invuln <= 0 && dist2(e.x, e.y, P.x, P.y) < 200 * 200) hurtPlayer(e.dmg * 0.8);
        }
      }
      e.skillCd -= dt;
      if (e.skillCd <= 0) {
        const aim = Math.atan2(P.y - e.y, P.x - e.x);
        if (e.type === 'reaper') {
          // 终极 Boss 死神：三段技能轮换；二阶段（血量 ≤ 50%）加入第 ④ 式「黄泉引渡」（瞬移 + 环形弹幕）并全面缩短冷却
          const cyc = e.phase2 ? 4 : 3;
          const cdK = e.phase2 ? 0.84 : 1;
          e.skillPhase = (e.skillPhase || 0) % cyc + 1;
          if (e.skillPhase === 1) {
            // ①亡者镰刀：260 半径巨型冲击波 + 8 向暗影弹 + 近身重伤
            e.skillCd = 4.0 * cdK;
            spawnShockwave(e.x, e.y, 260, 0xb79bff, 0.65);
            playFx('boom', e.x, e.y, { scale: 1.6, tint: 0x9b6bff });
            showBanner('☠ 亡者镰刀！');
            if (P.invuln <= 0 && dist2(e.x, e.y, P.x, P.y) < 260 * 260) hurtPlayer(e.dmg * 1.2);
            const n1 = e.phase2 ? 12 : 8;
            for (let k = 0; k < n1; k++) spawnEnemyShot('darkOrb', e.x, e.y, aim + (k / n1) * Math.PI * 2, 250, e.dmg * 0.55, 10);
            SFX.shoot();
          } else if (e.skillPhase === 2) {
            // ②亡灵召唤：6 只精英蝙蝠 + 自身吸血回复 10%（二阶段 8 只）
            e.skillCd = 4.4 * cdK;
            showBanner('☠ 亡灵召唤！');
            playFx('star', e.x, e.y, { scale: 1.8, tint: 0x9b6bff });
            const nBat = e.phase2 ? 8 : 6;
            for (let k = 0; k < nBat; k++) {
              const a = (k / nBat) * Math.PI * 2;
              makeEnemyEntity('bat',
                clamp(e.x + Math.cos(a) * 60, 30, WORLD_W - 30),
                clamp(e.y + Math.sin(a) * 60, 30, WORLD_H - 30), true);
            }
            e.hp = Math.min(e.maxHp, e.hp + e.maxHp * 0.1);
            e.hpBar.update(e.hp / e.maxHp);
            SFX.levelup();
          } else if (e.skillPhase === 3) {
            // ③幽影翻涌：连环冲击波（立刻一圈 + 延迟一圈，玩家需连续走位）
            e.skillCd = 4.2 * cdK;
            showBanner('☠ 幽影翻涌！');
            spawnShockwave(e.x, e.y, 130, 0x7a4fd0, 0.45);
            e.skillTimer = 0.85; // 延迟触发第二段（见上方 skillTimer 处理）
            playFx('pow', e.x, e.y, { scale: 1.1, tint: 0x9b6bff });
            if (P.invuln <= 0 && dist2(e.x, e.y, P.x, P.y) < 130 * 130) hurtPlayer(e.dmg * 0.7);
            SFX.dash();
          } else {
            // ④黄泉引渡（二阶段专属）：瞬移到玩家身边 150px 处 + 180 冲击环 + 延迟两圈暗影弹
            e.skillCd = 3.6;
            showBanner('☠ 黄泉引渡！');
            playFx('poof', e.x, e.y, { scale: 1.2, tint: 0x9b6bff });
            const ta = rand(0, Math.PI * 2);
            e.x = clamp(P.x + Math.cos(ta) * 150, 50, WORLD_W - 50);
            e.y = clamp(P.y + Math.sin(ta) * 150, 50, WORLD_H - 50);
            e.sprite.position.set(e.x, e.y);
            playFx('star', e.x, e.y, { scale: 1.9, tint: 0xb79bff });
            spawnShockwave(e.x, e.y, 180, 0xb79bff, 0.5);
            if (P.invuln <= 0 && dist2(e.x, e.y, P.x, P.y) < 120 * 120) hurtPlayer(e.dmg * 0.8);
            e.followT = 0.5; e.followKind = 'reaperRing';
            SFX.dash();
          }
        } else {
          if (e.phase2) {
            // 暴走火龙二阶段「烈焰风暴」：12 向环形火球 + 5 连高速扇形 + 0.45s 后第二轮环射
            e.skillCd = 2.9;
            showBanner('🔥 烈焰风暴！');
            for (let k = 0; k < 12; k++) spawnEnemyShot('fireball', e.x, e.y, (k / 12) * Math.PI * 2 + aim * 0.2, 205, e.dmg * 0.5, 11);
            for (let k = 0; k < 5; k++) spawnEnemyShot('fireball', e.x, e.y, aim + (k - 2) * 0.15, 300, e.dmg * 0.6, 11);
            e.followT = 0.45; e.followKind = 'bossRing';
            playFx('pow', e.x, e.y, { scale: 1.0, tint: 0xff5722 });
          } else {
            e.skillCd = 3.6;
            for (let k = 0; k < 7; k++) {
              spawnEnemyShot('fireball', e.x, e.y, aim + (k - 3) * 0.19, 235, e.dmg * 0.55, 11);
            }
            playFx('pow', e.x, e.y, { scale: 0.7, tint: 0xff7a3d });
          }
          SFX.shoot();
        }
      }
    }

    // 小 Boss（精英怪）特殊技能：不再只是血厚
    //  史莱姆 → 蓄力跳砸（2.9 倍速扑向玩家，落地 92 半径冲击波）
    //  蝙蝠   → 暗影齐射（5 枚扇形暗影弹）
    //  石头怪 → 落石投掷（3 枚重型岩石弹）
    // 血月狂怒（第 15 波起）：普通小怪也会发动各自物种技能（冷却更长 1.6×），精英/Boss 冷却再 -10%
    if ((e.elite || e.miniBoss || e.surge) && !e.grandBoss) {
      const sm = (e.elite || e.miniBoss) ? (e.surge ? 0.9 : 1) : 1.6;
      if (e.leapT > 0) {
        e.leapT -= dt;
        if (e.leapT <= 0) {
          spawnShockwave(e.x, e.y, 92, 0x7fd4ff, 0.42);
          playFx('boom', e.x, e.y, { scale: 1.15, tint: 0x7fd4ff });
          if (!reduceMotion) shake = Math.max(shake, 6);
          SFX.explode();
          if (P.invuln <= 0 && dist2(e.x, e.y, P.x, P.y) < 92 * 92) hurtPlayer(e.dmg * 1.25);
        }
      } else {
        e.skillCd -= dt;
        if (e.skillCd <= 0) {
          const aim = Math.atan2(P.y - e.y, P.x - e.x);
          if (e.type === 'slime') {
            e.leapT = 0.55; e.skillCd = 4.6 * sm;
            spawnShockwave(e.x, e.y, 40, 0x7fd4ff, 0.3);
          } else if (e.type === 'bat') {
            e.skillCd = 3.3 * sm;
            const nb = (e.elite || e.miniBoss) ? 5 : 3;
            for (let k = 0; k < nb; k++) spawnEnemyShot('darkOrb', e.x, e.y, aim + (k - (nb - 1) / 2) * 0.22, 215, e.dmg * 0.8, 9);
            playFx('pow', e.x, e.y, { scale: 0.5, tint: 0xb79bff });
          } else if (e.type === 'rock') {
            e.skillCd = 4.2 * sm;
            const nr = (e.elite || e.miniBoss) ? 3 : 2;
            for (let k = 0; k < nr; k++) spawnEnemyShot('rock', e.x, e.y, aim + (k - (nr - 1) / 2) * 0.26, 190, e.dmg * 1.05, 10);
            playFx('pow', e.x, e.y, { scale: 0.5, tint: 0xffd8a0 });
          } else if (e.type === 'miniLava') {
            // 熔岩甲虫「熔岩爆裂」：双层岩浆冲击圈（内圈重击 + 外圈灼烧）+ 4 连火球；二阶段「熔岩喷发」：10 向环形火球 + 6 连环爆
            e.skillCd = e.phase2 ? 3.3 : 4.0;
            showBanner(e.phase2 ? '🔥 熔岩喷发！' : '🔥 熔岩爆裂！');
            const r1L = e.phase2 ? 100 : 82, r2L = e.phase2 ? 162 : 128;
            spawnShockwave(e.x, e.y, r1L, 0xff7a3d, 0.42);
            spawnShockwave(e.x, e.y, r2L, 0xff5722, 0.6);
            if (e.phase2) {
              for (let k = 0; k < 10; k++) spawnEnemyShot('fireball', e.x, e.y, (k / 10) * Math.PI * 2 + rand(-0.08, 0.08), 205, e.dmg * 0.55, 11);
              e.followT = 0.5; e.followKind = 'lavaRing';
            } else {
              for (let k = 0; k < 4; k++) spawnEnemyShot('fireball', e.x, e.y, aim + (k - 1.5) * 0.26, 215, e.dmg * 0.8, 11);
            }
            const dL = dist2(e.x, e.y, P.x, P.y);
            if (P.invuln <= 0 && dL < r2L * r2L) {
              hurtPlayer(e.dmg * (dL < r1L * r1L ? (e.phase2 ? 1.0 : 0.9) : 0.5));
              P.burnT = Math.max(P.burnT || 0, e.phase2 ? 3 : 2); // 岩浆灼烧：持续掉血
            }
            playFx('boom', e.x, e.y, { scale: e.phase2 ? 1.3 : 1.0, tint: 0xff7a3d });
          } else if (e.type === 'miniFrost') {
            // 霜骨巫妖「绝对零度」：8 向冰锥环射 + 150 冰霜新星 + 冻结玩家减速 1.6s；二阶段「永冻领域」：10 向冰环 + 175 新星 + 延迟 6 连冰锥
            e.skillCd = e.phase2 ? 3.4 : 4.2;
            showBanner(e.phase2 ? '❄ 永冻领域！' : '❄ 绝对零度！');
            const nRing = e.phase2 ? 10 : 8, nrF = e.phase2 ? 175 : 150;
            for (let k = 0; k < nRing; k++) spawnEnemyShot('ice', e.x, e.y, (k / nRing) * Math.PI * 2, 205, e.dmg * (e.phase2 ? 0.62 : 0.7), 11);
            spawnShockwave(e.x, e.y, nrF, 0x9fe8ff, 0.55);
            if (e.phase2) {
              spawnShockwave(e.x, e.y, nrF + 42, 0x4fc3f7, 0.72);
              e.followT = 0.45; e.followKind = 'miniFrostRing';
            }
            if (P.invuln <= 0 && dist2(e.x, e.y, P.x, P.y) < nrF * nrF) {
              hurtPlayer(e.dmg * (e.phase2 ? 0.85 : 0.75));
              P.freezeT = Math.max(P.freezeT, e.phase2 ? 2.0 : 1.6);
            }
            playFx('boom', e.x, e.y, { scale: e.phase2 ? 1.2 : 0.9, tint: 0x9fe8ff });
          } else if (e.type === 'miniShadow') {
            // 暗影蜂后「蜂群降临」：召唤 4 只蝙蝠 + 6 向暗影齐射；二阶段「万蜂噬心」：6 只蝙蝠 + 10 向环射 + 延迟 8 连暗影弹
            e.skillCd = e.phase2 ? 3.0 : 3.6;
            showBanner(e.phase2 ? '🌑 万蜂噬心！' : '🌑 蜂群降临！');
            const nBatS = e.phase2 ? 6 : 4;
            for (let k = 0; k < nBatS; k++) {
              const a = (k / nBatS) * Math.PI * 2;
              makeEnemyEntity('bat',
                clamp(e.x + Math.cos(a) * 44, 30, WORLD_W - 30),
                clamp(e.y + Math.sin(a) * 44, 30, WORLD_H - 30), false);
            }
            for (let k = 0; k < 6; k++) spawnEnemyShot('darkOrb', e.x, e.y, aim + (k - 2.5) * 0.32, 245, e.dmg * 0.55, 9);
            if (e.phase2) {
              for (let k = 0; k < 10; k++) spawnEnemyShot('darkOrb', e.x, e.y, (k / 10) * Math.PI * 2 + rand(-0.08, 0.08), 195, e.dmg * 0.45, 9);
              e.followT = 0.45; e.followKind = 'miniShadowRing';
            }
            playFx('pow', e.x, e.y, { scale: 0.7, tint: 0x9b6bff });
          }
        }
      }
    }

    // 普通怪差异化攻击（幽灵=远程暗弹 / 毒蛙=蓄力跳扑 / 鬼火=高速速射 / 水母=环形弹幕）；精英同样发动
    // 血月狂怒（第 15 波起）升级版：幽灵三连扇射 / 鬼火双发冰锥 / 水母 8 向环射 + 延迟第二轮 / 毒蛙落地毒爆
    if (!e.bossLike) {
      e.atkCd -= dt;
      const pdx = P.x - e.x, pdy = P.y - e.y;
      const distP = Math.sqrt(pdx * pdx + pdy * pdy);
      if (e.type === 'frog') {
        if (e.frogLeapT > 0) {
          e.frogLeapT -= dt;
          if (e.frogLeapT <= 0) {
            playFx('poof', e.x, e.y, { scale: 0.3 });
            if (e.surge) {
              // 落地毒爆：小范围毒圈 + 3 发毒液弹
              spawnShockwave(e.x, e.y, 66, 0x7fd636, 0.4);
              if (P.invuln <= 0 && dist2(e.x, e.y, P.x, P.y) < 66 * 66) hurtPlayer(e.dmg * 0.4);
              const faim = Math.atan2(P.y - e.y, P.x - e.x);
              for (let k = 0; k < 3; k++) spawnEnemyShot('orb', e.x, e.y, faim + (k - 1) * 0.26, 190, e.dmg * 0.5, 9);
            }
          }
        } else if (e.atkCd <= 0 && distP < 380) {
          e.frogLeapT = 0.42; e.atkCd = rand(2.6, 3.6) * (e.surge ? 0.8 : 1);
          playFx('pow', e.x, e.y, { scale: 0.35, tint: 0x7fd636 });
          SFX.dash();
        }
      } else if (e.type === 'ghost') {
        if (e.atkCd <= 0 && distP < 460) {
          e.atkCd = e.surge ? 2.7 : 3.4;
          const aim = Math.atan2(P.y - e.y, P.x - e.x);
          if (e.surge) { for (let k = 0; k < 3; k++) spawnEnemyShot('darkOrb', e.x, e.y, aim + (k - 1) * 0.2, 165, e.dmg * 0.6, 9); }
          else spawnEnemyShot('darkOrb', e.x, e.y, aim, 150, e.dmg * 0.7, 9);
          playFx('pow', e.x, e.y, { scale: 0.4, tint: 0xb9c6ff });
        }
      } else if (e.type === 'wisp') {
        if (e.atkCd <= 0 && distP < 360) {
          e.atkCd = e.surge ? 2.2 : 2.8;
          const aim = Math.atan2(P.y - e.y, P.x - e.x);
          if (e.surge) {
            spawnEnemyShot('ice', e.x, e.y, aim - 0.12, 225, e.dmg * 0.5, 8);
            spawnEnemyShot('ice', e.x, e.y, aim + 0.12, 225, e.dmg * 0.5, 8);
          } else spawnEnemyShot('ice', e.x, e.y, aim, 215, e.dmg * 0.6, 8);
        }
      } else if (e.type === 'jellyfish') {
        if (e.atkCd <= 0 && distP < 320) {
          e.atkCd = e.surge ? 3.4 : 4.4;
          const nj = e.surge ? 8 : 6;
          for (let k = 0; k < nj; k++) spawnEnemyShot('darkOrb', e.x, e.y, (k / nj) * Math.PI * 2 + elapsed * 0.5, 150, e.dmg * 0.55, 9);
          if (e.surge) { e.followT = 0.5; e.followKind = 'jellyRing'; }
          playFx('pow', e.x, e.y, { scale: 0.55, tint: 0xf25cc1 });
        }
      }
    }

    let dx = P.x - e.x, dy = P.y - e.y;
    const d2v = dx * dx + dy * dy;
    const d = Math.sqrt(d2v) || 1;
    dx /= d; dy /= d;
    // 击退：击退期间同步削弱追击速度，避免两者反向抵消让击退手感丢失（KB-01）
    let kbChaseMul = 1;
    if (e.kb > 0) {
      e.x += e.kbx * dt; e.y += e.kby * dt;
      e.kb -= dt;
      kbChaseMul = 0.15;
    }
    const slowMul = e.slow > 0 ? 0.55 : 1;
    if (e.slow > 0) e.slow -= dt;
    const dashMul = e.grandBoss && e.dashT > 0 ? (e.type === 'reaper' ? 2.4 : 3) : 1;
    const leapMul = (e.leapT > 0 || e.frogLeapT > 0) ? 2.9 : 1;
    const chaseStep = e.speed * slowMul * dashMul * leapMul * kbChaseMul * dt;
    e.x = clamp(e.x + dx * chaseStep, 20, WORLD_W - 20);
    e.y = clamp(e.y + dy * chaseStep, 20, WORLD_H - 20);
    if (obstacles.length || landmarks.length) resolveSolids(e, e.r * 0.85, P.x, P.y); // 障碍物 / 湖泊挡路（沿切线绕过）
    e.sprite.position.set(e.x, e.y);

    // 灼烧：每 0.4 秒跳伤 = 0.35 × 武器伤害（含羁绊与等级倍率）
    if (e.burn > 0) {
      e.burn -= dt; e.burnAcc += dt;
      if (e.burnAcc >= 0.4) {
        e.burnAcc -= 0.4;
        const bd = e.burnTick || 0;
        if (bd > 0) {
          e.hp -= bd;
          e.hpBar.update(Math.max(0, e.hp / e.maxHp));
          spawnDmgText(Math.round(bd), e.x, e.y - e.r - 8, 0xff9f43);
          if (e.hp <= 0) { killEnemy(e); continue; }
        }
      }
      if (e.burn <= 0) { e.burnTick = 0; e.burnAcc = 0; }
    }

    // 朝向玩家翻转：用固定基准 baseScale，绝不基于当前 scale.x 累乘
    e.sprite.scale.x = dx < 0 ? -e.baseScale : e.baseScale;

    // 跳动/浮动
    if (e.type === 'slime') e.sprite.body.y = -Math.abs(Math.sin(elapsed * 8 + e.id)) * 4;
    else if (e.type === 'bat') e.sprite.body.y = Math.sin(elapsed * 14 + e.id) * 5 - 6;
    else if (e.type === 'boss') e.sprite.body.y = Math.sin(elapsed * 5) * 3;
    else if (e.type === 'reaper') e.sprite.body.y = Math.sin(elapsed * 3.4) * 6 - 3;
    else if (e.type === 'miniFrost' || e.type === 'miniShadow') e.sprite.body.y = Math.sin(elapsed * 6 + e.id) * 4 - 2;
    else if (e.type === 'ghost') e.sprite.body.y = Math.sin(elapsed * 3.2 + e.id) * 4 - 3;
    else if (e.type === 'wisp') e.sprite.body.y = Math.sin(elapsed * 7 + e.id) * 5;
    else if (e.type === 'frog') e.sprite.body.y = -Math.abs(Math.sin(elapsed * 9 + e.id)) * 6;
    else if (e.type === 'jellyfish') e.sprite.body.y = Math.sin(elapsed * 2.6 + e.id) * 4 - 2;

    if (e.flicker > 0) {
      e.flicker -= dt;
      e.sprite.gfx.alpha = e.flicker > 0 ? 0.6 : 1;
    } else if (e.sprite.gfx.alpha !== 1) {
      e.sprite.gfx.alpha = 1;
    }

    // 血条：精英/Boss 常驻；普通怪受伤后显示 2 秒
    if (e.isElite) {
      if (!e.hpBar.visible) e.hpBar.visible = true;
    } else if (e.barShowT > 0) {
      e.barShowT -= dt;
      if (e.barShowT <= 0) e.hpBar.visible = false;
    }

    // 碰撞玩家
    const rr = e.r + 16;
    if (d2v < rr * rr && P.invuln <= 0) {
      hurtPlayer(e.dmg);
      // 弹开
      e.kb = 0.18; e.kbx = -dx * 220; e.kby = -dy * 220;
    }
  }
}

function damageEnemy(e, dmg, hx, hy, def = null) {
  if (!e || e.dead) return;
  const burnBase = dmg;
  const cc = critChance();
  const crit = cc > 0 && rnd('crit') < cc;
  if (crit) dmg *= 2.3; // 暴击伤害 ×2.3
  e.hp -= dmg;
  e.flicker = 0.08;
  if (!e.isElite) { e.barShowT = 2; e.hpBar.visible = true; }
  e.hpBar.update(e.hp / e.maxHp);
  // 击退
  if (!e.bossLike) {
    const ang = Math.atan2(e.y - hy, e.x - hx);
    e.kb = 0.12; e.kbx = Math.cos(ang) * 130; e.kby = Math.sin(ang) * 130;
  }
  // 元素状态：灼烧 / 减速
  if (def?.burn) {
    e.burn = Math.max(e.burn || 0, 2.5);
    e.burnTick = Math.max(e.burnTick || 0, 0.35 * burnBase);
  }
  if (def?.slow) e.slow = Math.max(e.slow || 0, def?.slowDur || 2.0); // 海啸觉醒 slowDur 4s（持续翻倍）
  // 闪电链：弹射到附近另一个敌人
  if ((def?.chain || def?.tier === 4) && !e._chained) {
    let near = null, nd = 130 * 130;
    for (const o of enemies) {
      if (o === e || o.dead) continue;
      const dd = dist2(e.x, e.y, o.x, o.y);
      if (dd < nd) { nd = dd; near = o; }
    }
    if (near) {
      // 闪电链视觉：锯齿电弧从命中点跳向目标（伤害与原先一致，仅补连线）
      const dxArc = near.x - e.x, dyArc = near.y - e.y;
      const lenArc = Math.sqrt(dxArc * dxArc + dyArc * dyArc) || 1;
      const nxArc = -dyArc / lenArc, nyArc = dxArc / lenArc;
      const ptsArc = [[e.x, e.y]];
      for (let s = 1; s < 5; s++) {
        const t = s / 5, jitter = (s % 2 ? 1 : -1) * Math.min(14, lenArc * 0.18);
        ptsArc.push([e.x + dxArc * t + nxArc * jitter, e.y + dyArc * t + nyArc * jitter]);
      }
      ptsArc.push([near.x, near.y]);
      const arcG = new Graphics();
      strokePolyline(arcG, ptsArc, 5, 0x7f6cff, 0.35);
      strokePolyline(arcG, ptsArc, 2.2, 0xffe14d, 0.95);
      playCustomFx(() => arcG, 0.18, (dt, f) => {
        arcG.alpha = 1 - clamp(f.life / 0.18, 0, 1);
        return f.life >= 0.18;
      });
      near._chained = true;
      damageEnemy(near, dmg * 0.55, e.x, e.y, null);
      near._chained = false;
      playFx('pow', near.x, near.y, { scale: 0.4, tint: 0xffe14d });
    }
  }
  // 伤害数字：同一目标 80ms 内合并累加
  addDamageNumber(e, Math.round(dmg), crit, e.x, e.y - e.r - 10);
  // 打击反馈：hit-spark / crit-hit 朝右绘制、pivot=命中点 → 按「命中来向」旋转（无来向时默认朝右）
  const hitRot = (hx != null && hy != null) ? Math.atan2(e.y - hy, e.x - hx) : 0;
  if (crit) playFx('critHit', e.x, e.y, { scale: 0.7, rot: hitRot });
  else if (rnd('visual') < 0.5) playFx('hitSpark', e.x, e.y, { scale: 0.55, rot: hitRot });
  SFX.hit();
  if (e.hp <= 0) killEnemy(e);
}

// 标记死亡（帧末统一清扫），避免边遍历边 splice 漏判
function killEnemy(e) {
  if (e.dead) return;
  e.dead = true;
  kills++;
  // 奶蛙「收保护费」：击杀敌人额外 +2 金币
  if (selectedChar.perk === 'frog') coins += 2;
  // 奶团「好评返现」：击杀敌人 25% 概率额外 +2 金币
  if (selectedChar.perk === 'delivery' && rnd('loot') < 0.25) coins += 2;
  // 旁亲解锁进度：单局击杀达阈值时检查（kills 逐 1 递增，必然经过阈值，避免频繁写存档）
  if (kills === 60 || kills === 120) checkSideUnlocks({ kills });
  // 吸血獠牙：每层击杀回复 1% 最大生命（最多 3 层 → 3%）
  if (P.mods.lifesteal > 0) {
    const hv = maxHpTotal() * MOD_PER.lifesteal * P.mods.lifesteal;
    if (hv > 0 && P.hp < maxHpTotal()) {
      P.hp = Math.min(maxHpTotal(), P.hp + hv);
      spawnDmgText('+' + hv.toFixed(0), P.x, P.y - 40, 0xff6b9d);
    }
  }
  if (e.bossLike || e.elite) {
    playFx('boom', e.x, e.y);
    SFX.explode();
    if (!reduceMotion) shake = Math.max(shake, 14);
  } else {
    playFx('poof', e.x, e.y, { scale: 0.55 });
  }
  // 血月狂怒（第 15 波起）：小怪阵亡时「狂怒爆裂」——精英必爆一圈暗影弹，普通怪 22% 概率爆 4 枚
  if (e.surge && !e.bossLike && !e.noBurst && (e.elite || rnd('loot') < 0.22)) {
    const cnt = e.elite ? 6 : 4;
    const off = rand(0, Math.PI * 2);
    for (let k = 0; k < cnt; k++) spawnEnemyShot('darkOrb', e.x, e.y, off + (k / cnt) * Math.PI * 2, 165, Math.max(3, e.dmg * 0.35), 8, 300);
    if (e.elite) playFx('boom', e.x, e.y, { scale: 0.7, tint: 0xff4d2e });
  }
  if (e.sprite.parent) e.sprite.parent.removeChild(e.sprite);
  if (!e.sprite.destroyed) e.sprite.destroy({ children: true });

  // 掉落经验球（干饭奶龙：额外 +1 颗）
  const baseOrbs = Math.min(8, 1 + Math.floor(e.xp / 4));
  const bonus = selectedChar.perk === 'eat' ? 1 : 0;
  const n = Math.min(8, baseOrbs + bonus);
  const per = Math.max(1, Math.ceil(e.xp / n));
  for (let i = 0; i < n; i++) {
    spawnOrb(e.x + rand(-14, 14), e.y + rand(-14, 14), per);
  }
  // 偶掉爱心
  if (rnd('loot') < (e.bossLike ? 1 : 0.02)) spawnPickup('heart', e.x, e.y);
  // 小怪极小概率掉落特殊技能（吸星大法 / 清屏一击 / 龙神庇护）；Boss / 小 Boss 不掉落
  if (!e.bossLike) {
    const ch = e.elite ? POWER_DROP_CHANCE_ELITE : POWER_DROP_CHANCE;
    if (rnd('loot') < ch) {
      const a = rand(0, Math.PI * 2), rr = rand(8, 26);
      spawnPower(rollPowerKind(),
        clamp(e.x + Math.cos(a) * rr, 24, WORLD_W - 24),
        clamp(e.y + Math.sin(a) * rr, 24, WORLD_H - 24));
    }
  }
  if (e.bossLike) {
    bossAlive = false;
    // 击杀任意波次 Boss 直接结束本波
    waveTimer = waveDuration;
    // 小 Boss（熔岩甲虫 / 霜骨巫妖 / 暗影蜂后）掉落怪物宝箱：给玩家最多 CHEST_GRACE 秒开箱，再结束本波进商店
    if (MINI_BOSSES.includes(e.type)) {
      spawnChest(e.x, e.y);
      chestGrace = CHEST_GRACE;
      showBanner('🎁 怪物宝箱掉落！快去打开');
    }
    // 有限模式第 20 波击败死神 = 通关，不再进商店
    if (gameMode === 'limited' && e.type === 'reaper' && wave >= LIMITED_WAVES) {
      runComplete = true;
      state = 'victory'; // 立刻冻结战斗，避免出现「已通关还被打死」
      handleLimitedVictory(); // 解锁新角色（奶霸 / 奶凰）并决定是否播放团圆动画
      if (reunionPending) setTimeout(showReunion, 500);
      else setTimeout(showVictoryPanel, 500);
    }
  }
}

function sweepDeadEnemies() {
  let has = false;
  for (const e of enemies) if (e.dead) { has = true; break; }
  if (has) enemies = enemies.filter(e => !e.dead);
}

// ---------- 投射物 ----------
// 弹体朝向角：pixelfx 动画朝右绘制直接用航向角；竖绘手绘弹（spike/needle/bone/javelin）补 π/2
function projRotFor(p, ang) {
  if (p.sp && p.sp._fxAnim) return ang;
  return ang + ((p.kind === 'spike' || p.kind === 'needle' || p.kind === 'bone' || p.kind === 'javelin') ? Math.PI / 2 : 0);
}
// 弹体命中后爆炸（boomOnHit）：以 p.boomOnHit 为半径的 AOE（主目标之外的敌人受 50% 伤害）
function projBoom(p, cx, cy, except) {
  const br = typeof p.boomOnHit === 'number' ? p.boomOnHit : 60;
  if (br <= 0) return;
  for (const e2 of enemies) {
    if (e2.dead || e2 === except || p.hit.has(e2.id)) continue;
    if (dist2(cx, cy, e2.x, e2.y) < br * br) damageEnemy(e2, p.dmg * 0.5, cx, cy, p.def);
  }
  playFx('boom', cx, cy, { scale: br / 70, tint: 0xffd54a });
}
function despawnProjectile(p) {
  if (p.sp && !p.sp.destroyed) { if (p.sp.parent) p.sp.parent.removeChild(p.sp); p.sp.destroy(); }
  if (p.aura && !p.aura.destroyed) { if (p.aura.parent) p.aura.parent.removeChild(p.aura); p.aura.destroy(); }
}
function updateProjectiles(dt) {
  for (let i = projectiles.length - 1; i >= 0; i--) {
    const p = projectiles[i];

    // —— 延时符文 / 地雷：原地待机，敌人靠近或引信归零后范围引爆 ——
    if (p.mine) {
      p.fuse -= dt;
      p.sp.rotation += dt * 0.8;
      if (p.aura && !p.aura.destroyed) {
        p.aura.position.set(p.x, p.y);
        p.aura.rotation += dt * 2.4;
      }
      let trigger = p.fuse <= 0;
      if (!trigger) {
        const tr = p.blastR * 0.5;
        for (const e of enemies) {
          if (!e.dead && dist2(p.x, p.y, e.x, e.y) < (tr + e.r) * (tr + e.r)) { trigger = true; break; }
        }
      }
      if (!trigger) continue;
      const br = p.blastR;
      for (const e of enemies) {
        if (e.dead || dist2(p.x, p.y, e.x, e.y) > (br + e.r) * (br + e.r)) continue;
        damageEnemy(e, p.dmg, p.x, p.y, p.def);
      }
      for (const st of structures) {
        if (!st.dead && dist2(p.x, p.y, st.x, st.y) < (br + st.r) * (br + st.r)) damageStructure(st, p.dmg, p.x, p.y);
      }
      playFx('boom', p.x, p.y, { scale: br / 70, tint: 0xff7a3d });
      if (p.legendary) playFx('star', p.x, p.y, { scale: 1.3 * br / 70, tint: 0xffd54a });
      if (!reduceMotion) shake = Math.max(shake, 3);
      SFX.explode();
      despawnProjectile(p);
      projectiles.splice(i, 1);
      continue;
    }

    // 追踪弹：每 6 帧重选一次目标（只在追踪范围内锁定；回旋返程不追踪）
    if (p.homing && !p.returning) {
      p.rf++;
      if (!p.target || p.target.dead || p.rf % 6 === 1) p.target = nearestEnemy(360, p.x, p.y);
      const t = p.target;
      if (t) {
        const desired = Math.atan2(t.y - p.y, t.x - p.x);
        let cur = Math.atan2(p.vy, p.vx);
        const diff = ((desired - cur + Math.PI * 3) % (Math.PI * 2)) - Math.PI;
        cur += clamp(diff, -p.homing * dt, p.homing * dt);
        p.vx = Math.cos(cur) * p.speed; p.vy = Math.sin(cur) * p.speed;
        p.sp.rotation = projRotFor(p, cur);
      }
    }
    // 回旋：去程飞满射程 55% 后折返，返程追踪回主角；返程可再命中同一敌人（清空命中表并恢复穿透）
    let boomerDone = false;
    if (p.boomerang) {
      if (!p.returning) {
        p.outTravel = (p.outTravel || 0) + p.speed * dt;
        if (p.outTravel >= (p.range || 480) * 0.55) {
          p.returning = true;
          p.hit.clear();
          p.pierce = Math.max(1, (p.basePierce || 1) + (P.mods.pierceBonus || 0));
          p.travel = 0;
          if (p.returnDouble && !p.doubled) { p.dmg *= 2; p.doubled = true; }
          p.homing = 0; p.target = null;
          playFx('star', p.x, p.y, { scale: 0.5, tint: 0xffd54a });
        }
      } else {
        const a = Math.atan2(P.y - p.y, P.x - p.x);
        const spd = p.speed * 1.08;
        p.vx += (Math.cos(a) * spd - p.vx) * Math.min(1, dt * 10);
        p.vy += (Math.sin(a) * spd - p.vy) * Math.min(1, dt * 10);
        if (dist2(p.x, p.y, P.x, P.y) < 36 * 36) boomerDone = true;
      }
    }
    // 边界 / 射程反弹（流星星矢等 ricochet）：撞到世界边界 / 障碍物 / 射程边缘时反射并消耗弹跳次数
    let dead = p.life <= 0 || boomerDone;
    if (!dead && !p.returning && (p.travel || 0) > (p.range || 480)) {
      if (p.wallBounce > 0) {
        // 射程边缘镜面反弹：沿「玩家 → 弹体」径向反射回场内（消耗 1 次弹跳）
        const nx = p.x - P.x, ny = p.y - P.y;
        const nl = Math.sqrt(nx * nx + ny * ny) || 1;
        const ux = nx / nl, uy = ny / nl;
        const dot = p.vx * ux + p.vy * uy;
        p.vx -= 2 * dot * ux; p.vy -= 2 * dot * uy;
        p.wallBounce--; p.travel = 0; p.life = Math.max(p.life, 1.4);
        playFx('pow', p.x, p.y, { scale: 0.42, tint: 0xffd54a });
        p.sp.rotation = projRotFor(p, Math.atan2(p.vy, p.vx));
      } else {
        dead = true;
      }
    }
    if (p.boomerang && p.returning && (p.travel || 0) > (p.range || 480) * 1.4) dead = true;
    if (!dead && p.wallBounce > 0 && !p.returning) {
      let hitWall = false;
      if (p.x < 0) { p.x = 0; p.vx = Math.abs(p.vx); hitWall = true; }
      else if (p.x > WORLD_W) { p.x = WORLD_W; p.vx = -Math.abs(p.vx); hitWall = true; }
      if (p.y < 0) { p.y = 0; p.vy = Math.abs(p.vy); hitWall = true; }
      else if (p.y > WORLD_H) { p.y = WORLD_H; p.vy = -Math.abs(p.vy); hitWall = true; }
      if (hitWall) {
        p.wallBounce--;
        p.travel = 0; p.life = Math.max(p.life, 1.4);
        playFx('pow', p.x, p.y, { scale: 0.42, tint: 0xffd54a });
        p.sp.rotation = projRotFor(p, Math.atan2(p.vy, p.vx));
      }
    } else if (p.x < 0 || p.y < 0 || p.x > WORLD_W || p.y > WORLD_H) {
      dead = true;
    }
    p.x += p.vx * dt; p.y += p.vy * dt;
    p.travel = (p.travel || 0) + p.speed * dt;
    p.life -= dt;
    if (p.boomerang && !p.sp._fxAnim) p.sp.rotation += dt * 13; // 轮刃自转
    // 成长型弹体（龙牙月斩）：随飞行距离放大体积与命中范围
    if (p.grow) {
      const gk = 1 + p.grow * Math.min(1, (p.travel || 0) / (p.range || 480));
      p.growK = gk;
      p.sp.scale.set((p.baseScale || 1) * gk);
    }
    p.sp.position.set(p.x, p.y);
    if (p.aura && !p.aura.destroyed) {
      p.aura.position.set(p.x, p.y);
      p.aura.rotation += dt * (p.fusion ? 4.6 : 3.2);
      const s = (1 + (p.fusion ? 0.14 : 0.1) * Math.sin(elapsed * (p.fusion ? 16 : 12))) * (p.growK || 1);
      p.aura.scale.set(s);
    }
    let bounced = false;
    // 不可毁坏障碍物挡子弹（弹跳弹会反射并消耗 1 次弹跳）
    if (!dead) {
      for (const o of obstacles) {
        const rr = o.r + 4;
        if (dist2(p.x, p.y, o.x, o.y) < rr * rr) {
          if (p.wallBounce > 0 && !p.returning) {
            const nx = p.x - o.x, ny = p.y - o.y;
            const nl = Math.sqrt(nx * nx + ny * ny) || 1;
            const ux = nx / nl, uy = ny / nl;
            const dot = p.vx * ux + p.vy * uy;
            if (dot < 0) { p.vx -= 2 * dot * ux; p.vy -= 2 * dot * uy; }
            p.x = o.x + ux * (rr + 1); p.y = o.y + uy * (rr + 1);
            p.wallBounce--;
            p.travel = 0; p.life = Math.max(p.life, 1.4);
            playFx('pow', p.x, p.y, { scale: 0.42, tint: 0xffd54a });
            p.sp.rotation = projRotFor(p, Math.atan2(p.vy, p.vx));
            p.sp.position.set(p.x, p.y);
            continue;
          }
          playFx('pow', p.x, p.y, { scale: 0.28 });
          dead = true; break;
        }
      }
    }
    if (!dead) {
      // 龙息重炮觉醒：龙焰弹击落接触到的敌方弹幕（不消耗穿透）
      if (p.antiShot) {
        for (let j = enemyShots.length - 1; j >= 0; j--) {
          const s = enemyShots[j];
          const rr = s.r + 12;
          if (dist2(p.x, p.y, s.x, s.y) > rr * rr) continue;
          playFx('pow', s.x, s.y, { scale: 0.45, tint: 0xffd54a });
          if (s.sp && !s.sp.destroyed) { if (s.sp.parent) s.sp.parent.removeChild(s.sp); s.sp.destroy(); }
          enemyShots.splice(j, 1);
        }
      }
      const hitPad = 8 + ((p.growK || 1) - 1) * 30; // 成长弹体命中范围随体积放大
      for (const e of enemies) {
        if (e.dead || p.hit.has(e.id)) continue;
        const rr = e.r + hitPad;
        if (dist2(p.x, p.y, e.x, e.y) > rr * rr) continue;
        damageEnemy(e, p.dmg, p.x, p.y, p.def || { burn: p.burn, slow: p.slow, chain: p.chain });
        // 奶团「极速配送」：订单弹命中掉落金币（好评返现）
        if (p.def?.delivery) {
          coins += 1;
          spawnDmgText('+1', e.x, e.y - e.r - 6, 0xffd166, false, { noJitter: true, vy: -16 });
          updateHUD();
        }
        // 星界麒麟觉醒：撕咬点燃 3.5 秒圣火（每 0.4s 跳 50% 弹体伤害）
        if (p.holyBurn && !e.dead) {
          e.burn = Math.max(e.burn || 0, 3.5);
          e.burnTick = Math.max(e.burnTick || 0, 0.5 * p.dmg);
        }
        // 命中爆炸（龙息重炮 / 寻梦泡影 / 彗星贯枪觉醒）：以 p.boomOnHit 为半径
        if (p.boomOnHit) projBoom(p, p.x, p.y, e);
        if (p.legendary) {
          playFx('pow', p.x, p.y, { scale: 0.55, tint: 0xffd54a });
          if (!reduceMotion) shake = Math.max(shake, 2.4);
        }
        p.hit.add(e.id);
        if (--p.pierce <= 0) {
          if (p.bounce > 0 && bounceProjectile(p)) { bounced = true; break; }
          dead = true; break;
        }
      }
    }
    // 建筑：同样消耗穿透次数（普通弹 pierce=1 命中即消失；穿透弹每命中一次 --pierce）
    if (!dead && !bounced) {
      for (const st of structures) {
        if (st.dead) continue;
        const hk = 's' + st.id;
        if (p.hit.has(hk)) continue;
        const rr = st.r + 4;
        if (dist2(p.x, p.y, st.x, st.y) > rr * rr) continue;
        damageStructure(st, p.dmg, p.x, p.y);
        p.hit.add(hk);
        if (--p.pierce <= 0) {
          if (p.bounce > 0 && bounceProjectile(p)) { bounced = true; break; }
          dead = true; break;
        }
      }
    }
    if (dead) {
      despawnProjectile(p);
      projectiles.splice(i, 1);
    }
  }
}

// 弹射：子弹打完后跳向附近另一个尚未命中的敌人（消耗 1 次弹射，恢复 1 次穿透 + 贯通加成）
function bounceProjectile(p) {
  let best = null, bd = 240 * 240;
  for (const e of enemies) {
    if (e.dead || p.hit.has(e.id)) continue;
    const dd = dist2(p.x, p.y, e.x, e.y);
    if (dd < bd) { bd = dd; best = e; }
  }
  if (!best) return false;
  const ang = Math.atan2(best.y - p.y, best.x - p.x);
  p.vx = Math.cos(ang) * p.speed; p.vy = Math.sin(ang) * p.speed;
  if (p.sp && p.sp._fxAnim) p.sp.rotation = ang; // 弹射后重新对准新航向（动画弹体朝右绘制）
  p.bounce--;
  p.pierce = Math.max(1, (p.basePierce || 1) + (P.mods.pierceBonus || 0));
  p.life = Math.max(p.life, 1.2);
  p.travel = 0; // 每段弹射重新计算射程
  p.homing = 0; p.target = null;
  playFx('pow', p.x, p.y, { scale: 0.32, tint: 0xffe066 });
  return true;
}

// ---------- 经验球 ----------
function spawnOrb(x, y, val) {
  const sp = new AnimatedSprite(fxTextures.xp.frames);
  sp.anchor.set(0.5);
  sp.position.set(x, y);
  sp.scale.set(fxTextures.xp.scale);
  sp.animationSpeed = fxTextures.xp.fps / 60;
  sp.play();
  entityLayer.addChild(sp);
  orbs.push({ sp, x, y, val, t: rand(0, 6), vx: rand(-30, 30), vy: rand(-30, 30) });
}
// 经验球吸收判定半径（px）。放宽到 32：低帧率 / 高 pickup 时单帧步长更大也必命中。
const ORB_ABSORB_R = 32;
const ORB_ABSORB_D2 = ORB_ABSORB_R * ORB_ABSORB_R;
function updateOrbs(dt) {
  const magnet = 150 * P.pickup * (1 + (synergyCache.bonus.pickup || 0)); // 磁吸范围加大 + 羁绊加成
  const mag2 = magnet * magnet;
  const globalMagnet = magnetT > 0; // 吸星大法：全场经验球 5 秒内全部飞向玩家
  for (let i = orbs.length - 1; i >= 0; i--) {
    const o = orbs[i];
    o.t += dt;
    const d2v = dist2(o.x, o.y, P.x, P.y);
    let absorbed = d2v < ORB_ABSORB_D2;
    if (!absorbed && (globalMagnet || d2v < mag2)) {
      const d = Math.sqrt(d2v) || 1;
      const a = Math.atan2(P.y - o.y, P.x - o.x);
      // 吸星大法（全场磁吸）下，远处经验球的「磁吸范围 - 距离」为负 → 保底拉力，避免被推远
      const pull = globalMagnet ? Math.max(760, 620 + (magnet - d) * 6) : 620 + (magnet - d) * 6;
      const k = clamp(d / 40, 0.35, 1);
      const speed = pull * k;
      o.vx = Math.cos(a) * speed;
      o.vy = Math.sin(a) * speed;
      // 关键修复：朝主角的单帧位移不超过「到主角的距离」，绝不越过主角。
      // 旧实现直接 o.x += vx*dt，高 pickup / 掉帧时单帧步长（可达 100px+）大于判定直径，
      // 球会从主角一侧越到另一侧、下一帧反向再越过，在主角周围 60–110px 的环上无限振荡。
      const step = Math.min(speed * dt, d);
      o.x += Math.cos(a) * step;
      o.y += Math.sin(a) * step;
    } else {
      o.vx *= 0.94; o.vy *= 0.94; // 范围外缓慢漂移
      o.x += o.vx * dt; o.y += o.vy * dt;
    }
    o.sp.position.set(o.x, o.y);
    if (!absorbed && dist2(o.x, o.y, P.x, P.y) < ORB_ABSORB_D2) absorbed = true;
    if (absorbed) {
      coins += Math.round(2 * waveModCoinMul()); // 每颗掉落物 2 金币（狂潮词缀 ×1.3）
      gainXP(o.val);
      playFx('collect', o.x, o.y, { scale: 0.5 });
      if (orbs.length < 30) SFX.xp();
      if (o.sp.parent) o.sp.parent.removeChild(o.sp);
      o.sp.destroy();
      orbs.splice(i, 1);
    } else if (o.t > 30) {
      if (o.sp.parent) o.sp.parent.removeChild(o.sp);
      o.sp.destroy();
      orbs.splice(i, 1);
    }
  }
}

function gainXP(v) {
  if (selectedChar.perk === 'eat') v += 1; // 大胃王：每颗经验球经验 +1
  P.xp += v;
  let ups = 0;
  while (P.xp >= P.xpNext) {
    P.xp -= P.xpNext;
    P.level++;
    P.xpNext = xpNextFor(P.xpNext);
    ups++;
  }
  if (ups > 0) {
    pendingLevelUps += ups;
    if (state === 'playing') showLevelUp();
  }
}

// ---------- 掉落物 ----------
function spawnPickup(kind, x, y) {
  const fx = playFx('heart', x, y, { scale: 1, tracked: false });
  if (!fx) return;
  pickups.push({ kind, x, y, sp: fx.sp, fx, t: 0 });
}
// 礼物盒：建筑掉落。80px 内轻微磁吸，34px 内拾取并随机给一种奖励。
function spawnGift(kind, x, y) {
  const gk = GIFT_TABLE.some(g => g.kind === kind) ? kind : rollGiftKind();
  const sp = makeGiftBox();
  sp.position.set(x, y);
  entityLayer.addChild(sp);
  giftStats.spawned++;
  pickups.push({ kind: 'gift', giftKind: gk, x, y, sp, fx: null, t: 0, phase: rand(0, Math.PI * 2), picked: false });
  return gk;
}
function destroyGiftSprite(p) {
  if (p.sp && !p.sp.destroyed) {
    if (p.sp.parent) p.sp.parent.removeChild(p.sp);
    p.sp.destroy({ children: true });
  }
}
// 拾取礼物：金币 12~28（随波次略增，封顶 28）/ 回血 15 / 经验 8~16 / 狂暴 8 秒（伤害 +25%，再拾取刷新时间）
function collectGift(p) {
  if (p.picked) return;
  p.picked = true;
  giftStats.picked++;
  const gk = p.giftKind;
  if (gk === 'coin') {
    const gain = Math.min(28, 12 + randInt(0, 8) + Math.floor((wave - 1) * 0.6));
    coins += Math.round(gain * waveModCoinMul());
    giftStats.coin++; giftStats.coinTotal += gain;
    spawnDmgText(`+${gain} 金币`, P.x, P.y - 50, 0xffd93d, false, { noJitter: true, vy: -34 });
    SFX.pickup();
  } else if (gk === 'heal') {
    P.hp = Math.min(maxHpTotal(), P.hp + 15);
    giftStats.heal++;
    spawnDmgText('+15 生命', P.x, P.y - 50, 0x7dff9b, false, { noJitter: true, vy: -34 });
    playFx('star', P.x, P.y - 12, { scale: 0.55, tint: 0x7dff9b });
    SFX.heal();
  } else if (gk === 'xp') {
    const gain = randInt(8, 16);
    giftStats.xp++; giftStats.xpTotal += gain;
    spawnDmgText(`+${gain} 经验`, P.x, P.y - 50, 0x7ee0ff, false, { noJitter: true, vy: -34 });
    SFX.xp();
    gainXP(gain); // 可能触发升级面板
  } else if (gk === 'rage') {
    rageT = RAGE_DURATION; // 再次拾取刷新为 8 秒
    giftStats.rage++;
    spawnDmgText('⚡ 狂暴！伤害 +25%', P.x, P.y - 54, 0xffb347, false, { noJitter: true, vy: -30 });
    showBanner('⚡ 狂暴！伤害 +25%（8 秒）');
    playFx('star', P.x, P.y - 10, { scale: 0.9, tint: 0xff8a3d });
    SFX.select(); SFX.pickup();
  }
  updateHUD();
}
// ---------- 怪物宝箱：拾取 → 抽奖动画 → 随机一只已拥有武器提升 1–3 级 ----------
function spawnChest(x, y) {
  const sp = makeMonsterChest();
  sp.position.set(x, y);
  entityLayer.addChild(sp);
  pickups.push({ kind: 'chest', x, y, sp, fx: null, t: 0, phase: rand(0, Math.PI * 2), picked: false });
}
function hasUnopenedChest() { return pickups.some(p => p.kind === 'chest'); }
function collectChest(p) {
  if (p.picked) return;
  p.picked = true;
  chestGrace = 0;
  openChest();
}
// 掷抽奖结果：随机一只已拥有且未满级的武器（全满级则任取一只），随机 +1 / +2 / +3 级（3 = 最高 → 烟花）
function rollChestResult(forceRoll) {
  const keys = Object.keys(P.weapons);
  if (!keys.length) return null;
  const eligible = keys.filter(k => P.weapons[k].level < 6);
  const pool = eligible.length ? eligible : keys;
  const key = pool[randInt(0, pool.length - 1)];
  const w = P.weapons[key];
  const rolled = forceRoll ? forceRoll : randInt(1, 2);
  const before = w.level;
  const after = Math.min(6, before + rolled);
  return { key, name: WEAPONS[key]?.name || key, icon: WEAPONS[key]?.icon || '🗡️', before, after, rolled, gained: after - before, capped: after - before < rolled, jackpot: rolled === 3 };
}
function openChest(forceRoll) {
  if (state !== 'playing') return null;
  const res = rollChestResult(forceRoll);
  if (!res) return null;
  state = 'chest';
  chestOpen = true;
  chestResult = res;
  const chestPrevLv = P.weapons[res.key].level;
  P.weapons[res.key].level = res.after; // 立即结算（动画负责展示结果）
  afterWeaponLevelUp(res.key, chestPrevLv); // 宝箱把传说武器升到 Lv.6 时同样弹出觉醒说明
  const el = $('#chest');
  if (!el) { state = 'playing'; chestOpen = false; return res; }
  // 复位面板
  const roll = $('#chest-roll'), ico = $('#chest-ico'), num = $('#chest-num');
  const rEl = $('#chest-result'), btn = $('#btn-chest-ok'), fw = $('#chest-fireworks');
  if (fw) fw.innerHTML = '';
  if (rEl) rEl.innerHTML = '';
  if (btn) btn.classList.add('hidden');
  if (roll) { roll.classList.remove('done'); roll.classList.add('rolling'); }
  if (num) num.textContent = '?';
  if (ico) ico.textContent = res.icon;
  el.classList.add('show');
  SFX.levelup();
  // 滚动动画：图标与点数快速跳动 ~1.5 秒后停在结果
  const icons = Object.keys(P.weapons).map(k => WEAPONS[k]?.icon || '🗡️');
  clearInterval(chestRollTimer);
  let ticks = 0;
  chestRollTimer = setInterval(() => {
    ticks++;
    if (ticks >= 16) { clearInterval(chestRollTimer); chestRollTimer = null; revealChestResult(); return; }
    if (ico) ico.textContent = icons[randInt(0, icons.length - 1)];
    if (num) num.textContent = String(randInt(1, 3));
  }, 90);
  return res;
}
function revealChestResult() {
  if (!chestResult) return;
  const res = chestResult;
  if (chestRollTimer) { clearInterval(chestRollTimer); chestRollTimer = null; }
  const roll = $('#chest-roll'), ico = $('#chest-ico'), num = $('#chest-num'), rEl = $('#chest-result'), btn = $('#btn-chest-ok');
  if (roll) { roll.classList.remove('rolling'); roll.classList.add('done'); }
  if (ico) ico.textContent = res.icon;
  if (num) num.textContent = '+' + res.rolled;
  if (rEl) {
    rEl.innerHTML = `<b>${res.icon} ${res.name}</b> <span>Lv.${res.before} → Lv.${res.after}</span> <span class="cr-gain">（+${res.gained} 级${res.capped ? ' · 已满级封顶' : ''}）</span>`
      + (res.jackpot ? `<span class="cr-jackpot">✨ 最高奖励 +3！烟花庆祝！</span>` : '');
  }
  if (btn) btn.classList.remove('hidden');
  if (res.jackpot) playChestFireworks();
  SFX.levelup();
}
// 抽到最高 +3 级：面板内放三簇烟花庆祝
function playChestFireworks() {
  const box = $('#chest-fireworks');
  if (!box) return;
  box.innerHTML = '';
  const colors = ['#ffd93d', '#ff6b8a', '#7ee0ff', '#7dff9b', '#c4a6ff', '#ffb347'];
  for (let b = 0; b < 3; b++) {
    const burst = document.createElement('div');
    burst.className = 'fw-burst';
    burst.style.left = (32 + b * 18) + '%';
    burst.style.top = (26 + (b % 2) * 18) + '%';
    for (let i = 0; i < 18; i++) {
      const s = document.createElement('span');
      s.style.setProperty('--a', (i * 20 + b * 7) + 'deg');
      s.style.setProperty('--r', (46 + randInt(0, 36)) + 'px');
      s.style.setProperty('--dl', (b * 0.18) + 's');
      s.style.background = colors[i % colors.length];
      burst.appendChild(s);
    }
    box.appendChild(burst);
  }
  setTimeout(() => { if (box) box.innerHTML = ''; }, 2600);
}
function finishChestRoll() {
  if (chestOpen && chestResult) revealChestResult();
  return true;
}
function closeChest() {
  if (state !== 'chest') return false;
  if (chestRollTimer) { clearInterval(chestRollTimer); chestRollTimer = null; }
  const el = $('#chest'); if (el) el.classList.remove('show');
  const fw = $('#chest-fireworks'); if (fw) fw.innerHTML = '';
  chestOpen = false;
  state = 'playing';
  updateHUD(); updateWeaponList(); refreshSynergy();
  SFX.pickup();
  return true;
}

function updatePickups(dt) {
  for (let i = pickups.length - 1; i >= 0; i--) {
    const p = pickups[i];
    p.t += dt;
    if (p.kind === 'gift') {
      const d2v = dist2(p.x, p.y, P.x, P.y);
      if (d2v < GIFT_PICKUP_R * GIFT_PICKUP_R) {
        collectGift(p);
        destroyGiftSprite(p);
        pickups.splice(i, 1);
        continue;
      }
      if (d2v < GIFT_MAGNET_R * GIFT_MAGNET_R) {
        const d = Math.sqrt(d2v) || 1;
        const step = Math.min(300 * dt, d); // 单帧位移不超过到主角距离，不会越过主角
        p.x += (P.x - p.x) / d * step;
        p.y += (P.y - p.y) / d * step;
      }
      if (p.t > GIFT_LIFE) { // 超时消失（最后 4 秒闪烁提示）
        destroyGiftSprite(p);
        pickups.splice(i, 1);
        continue;
      }
      // 上下漂浮 + 轻微摇摆
      p.sp.position.set(p.x, p.y - 7 + Math.sin(p.t * 4.2 + p.phase) * 4);
      p.sp.rotation = Math.sin(p.t * 3 + p.phase) * 0.08;
      p.sp.alpha = p.t > GIFT_LIFE - 4 ? 0.45 + 0.45 * Math.abs(Math.sin(p.t * 9)) : 1;
      continue;
    }
    if (p.kind === 'chest') {
      const d2v = dist2(p.x, p.y, P.x, P.y);
      if (d2v < CHEST_PICKUP_R * CHEST_PICKUP_R) {
        collectChest(p);
        destroyGiftSprite(p);
        pickups.splice(i, 1);
        continue;
      }
      if (d2v < CHEST_MAGNET_R * CHEST_MAGNET_R) {
        const d = Math.sqrt(d2v) || 1;
        const step = Math.min(320 * dt, d);
        p.x += (P.x - p.x) / d * step;
        p.y += (P.y - p.y) / d * step;
      }
      if (p.t > CHEST_LIFE) { destroyGiftSprite(p); pickups.splice(i, 1); continue; }
      // 漂浮 + 轻微摇摆 + 呼吸放大
      p.sp.position.set(p.x, p.y - 8 + Math.sin(p.t * 4 + p.phase) * 4);
      p.sp.rotation = Math.sin(p.t * 2.6 + p.phase) * 0.06;
      p.sp.scale.set(1 + 0.06 * Math.sin(p.t * 6));
      continue;
    }
    if (p.kind === 'power') {
      const d2v = dist2(p.x, p.y, P.x, P.y);
      if (d2v < POWER_PICKUP_R * POWER_PICKUP_R) {
        applyPowerUp(p);
        destroyFx(p.fx);
        pickups.splice(i, 1);
        continue;
      }
      if (d2v < POWER_MAGNET_R * POWER_MAGNET_R) {
        const d = Math.sqrt(d2v) || 1;
        const step = Math.min(260 * dt, d);
        p.x += (P.x - p.x) / d * step;
        p.y += (P.y - p.y) / d * step;
      }
      if (p.t > POWER_LIFE) { destroyFx(p.fx); pickups.splice(i, 1); continue; }
      p.sp.position.set(p.x, p.y - 8 + Math.sin(p.t * 4.5 + p.phase) * 4);
      p.sp.alpha = p.t > POWER_LIFE - 3 ? 0.45 + 0.45 * Math.abs(Math.sin(p.t * 9)) : 1;
      continue;
    }
    const d2v = dist2(p.x, p.y, P.x, P.y);
    if (d2v < 26 * 26 || p.t > 25) {
      if (d2v < 26 * 26 && p.kind === 'heart') {
        P.hp = Math.min(maxHpTotal(), P.hp + 25);
        SFX.heal();
        playFx('star', P.x, P.y - 20, { scale: 0.5 });
        spawnDmgText('+25', P.x, P.y - 44, 0x7dff9b);
      }
      // 收尾后自行销毁（不再进入 effects，避免循环特效永不结束）
      p.sp.loop = false;
      p.sp.onComplete = () => destroyFx(p.fx);
      try { p.sp.gotoAndPlay(0); } catch (err) { destroyFx(p.fx); }
      setTimeout(() => destroyFx(p.fx), 450);
      pickups.splice(i, 1);
    }
  }
}

// ---------- 伤害数字（Text 池化 + 80ms 合并） ----------
const textPool = [];
function acquireText() {
  const t = textPool.pop();
  if (t) return t;
  return new Text({
    text: '',
    style: {
      fontFamily: 'Arial Black, Microsoft YaHei, sans-serif', fontSize: 20, fontWeight: '900',
      fill: 0xfff3b0, stroke: { color: 0x000000, width: 4 }, align: 'center',
    },
  });
}
function releaseText(t) {
  if (!t || t.destroyed) return;
  if (t.parent) t.parent.removeChild(t);
  if (textPool.length < 48) { t.alpha = 1; t.visible = true; textPool.push(t); }
  else t.destroy();
}
function spawnDmgText(val, x, y, color = 0xfff3b0, crit = false, opt = {}) {
  if (perfMode) { perfTextSkip = !perfTextSkip; if (perfTextSkip) return null; } // 性能模式：伤害飘字减半
  const txt = acquireText();
  txt.anchor.set(0.5);
  txt.text = crit ? `${val}!` : String(val);
  txt.style.fontSize = crit ? 28 : 20;
  txt.style.fill = color;
  txt.style.stroke = { color: 0x000000, width: 4 };
  txt.style.fontWeight = '900';
  txt.position.set(x + (opt.noJitter ? 0 : rand(-6, 6)), y);
  txt.alpha = 1;
  txt.visible = true;
  txt.scale.set(1);
  uiLayer.addChild(txt);
  const entry = { txt, x, y, t: 0, vy: opt.vy ?? -42, crit, color, dead: false };
  dmgTexts.push(entry);
  return entry;
}
// 同一目标 80ms 内的伤害累加合并到同一飘字
function addDamageNumber(e, val, crit, x, y) {
  const last = e.lastDmg;
  if (last && last.entry && !last.entry.dead && elapsed - last.at < 0.08) {
    last.sum += val;
    last.at = elapsed;
    if (!last.crit && crit) {
      last.crit = true;
      last.entry.txt.style.fontSize = 28;
      last.entry.txt.style.fill = 0xff5c3d;
    }
    last.entry.txt.text = last.crit ? `${last.sum}!` : String(last.sum);
    return;
  }
  const entry = spawnDmgText(val, x, y, crit ? 0xff5c3d : 0xfff3b0, crit);
  e.lastDmg = { entry, at: elapsed, sum: val, crit };
}
function updateDmgTexts(dt) {
  for (let i = dmgTexts.length - 1; i >= 0; i--) {
    const d = dmgTexts[i];
    d.t += dt; d.y += d.vy * dt; d.vy += 60 * dt;
    d.txt.position.y = d.y;
    d.txt.alpha = Math.max(0, 1 - d.t / 0.7);
    if (d.t > 0.7) {
      d.dead = true;
      releaseText(d.txt);
      dmgTexts.splice(i, 1);
    }
  }
}

function updateEffects(dt) {
  for (let i = effects.length - 1; i >= 0; i--) {
    const f = effects[i];
    f.life += dt;
    if (!f.done && f.tick && f.tick(dt, f) === true) f.done = true;
    if (f.done || f.life >= f.ttl) {
      destroyFx(f);
      effects.splice(i, 1);
    }
  }
}

// ---------- 可破坏建筑（随机分布、每波重刷、不阻挡移动） ----------
function clearStructures() {
  for (const s of structures) {
    if (s.el && !s.el.destroyed) { if (s.el.parent) s.el.parent.removeChild(s.el); s.el.destroy({ children: true }); }
  }
  structures = [];
}
function createStructure(type, x, y, hpOverride) {
  const key = STRUCT_TYPES[type] ? type : 'crate';
  const t = STRUCT_TYPES[key];
  const el = makeStructure(key);
  el.position.set(x, y);
  structLayer.addChild(el);
  const hp = hpOverride != null ? hpOverride : t.hp;
  const hpBar = makeHpBar(Math.round(t.r * 2 + 4), 5);
  hpBar.position.set(0, t.barY);
  hpBar.update(1);
  el.addChild(hpBar);
  const st = {
    id: ++structureGenSeq, type: key, x, y, r: t.r, hp, maxHp: hp,
    el, body: el.body, hpBar, dead: false, shake: 0, flicker: 0, barShowT: 0,
  };
  structures.push(st);
  return st;
}
function findStructureSpot(placed, r = 18) {
  const pad = 64;
  const playerGap = STRUCT_PLAYER_GAP + (r > 30 ? 90 : 0); // 大宅/风车离玩家更远
  const farFromPlayer = (x, y) => dist2(x, y, P.x, P.y) >= playerGap * playerGap;
  const farFromOthers = (x, y) => {
    for (const s of placed) {
      // 普通建筑间距 ≥60（保持原规则）；涉及大建筑时按体型外扩避免视觉重叠
      const need = STRUCT_GAP + (r > 30 ? r * 0.7 : 0) + (s.r > 30 ? s.r * 0.7 : 0);
      if (dist2(x, y, s.x, s.y) < need * need) return false;
    }
    for (const o of obstacles) { const g = o.r + r + 40; if (dist2(x, y, o.x, o.y) < g * g) return false; }
    for (const lm of landmarks) {
      const g = (lm.type === 'lake' ? lm.r * 1.06 + 18 : lm.r + 12) + r + 36;
      if (dist2(x, y, lm.x, lm.y) < g * g) return false;
    }
    return true;
  };
  for (let attempt = 0; attempt < 180; attempt++) {
    const x = rand(pad, WORLD_W - pad), y = rand(pad + 24, WORLD_H - pad);
    if (farFromPlayer(x, y) && farFromOthers(x, y)) return { x, y };
  }
  // 兜底：按网格扫描找空位（随机尝试 180 次仍失败时才会走到这里）
  for (let gy = 96; gy < WORLD_H - 60; gy += 84) {
    for (let gx = 84; gx < WORLD_W - 60; gx += 84) {
      if (farFromPlayer(gx, gy) && farFromOthers(gx, gy)) return { x: gx, y: gy };
    }
  }
  return null;
}
// 每波开始调用：清空旧建筑，随机生成 10–14 个（4 种普通建筑各 1 个保底 + 1–2 个大型建筑大宅/风车 + 其余随机普通建筑），
// 避开玩家（大建筑 ≥270px）、障碍物、湖泊/喷泉，建筑间距 ≥60px（大建筑按体型外扩）、不超出世界边界（四边留 64px 余量）。
function spawnStructures() {
  clearStructures();
  const count = randInt(STRUCT_MIN, STRUCT_MAX);
  const types = [...STRUCT_BASE_TYPES]; // crate / barrel / house / totem 各 1 个保底
  const bigCount = Math.min(count - types.length, randInt(STRUCT_BIG_MIN, STRUCT_BIG_MAX));
  for (let i = 0; i < bigCount; i++) types.push(STRUCT_BIG_TYPES[randInt(0, STRUCT_BIG_TYPES.length - 1)]);
  while (types.length < count) types.push(rollStructureType());
  shuffle(types);
  const placed = [];
  for (let i = 0; i < count; i++) {
    const type = types[i];
    const r = STRUCT_TYPES[type]?.r || 18;
    const spot = findStructureSpot(placed, r);
    if (!spot) continue;
    placed.push({ x: spot.x, y: spot.y, r });
    createStructure(type, spot.x, spot.y);
  }
  return structures.length;
}
function updateStructures(dt) {
  for (const st of structures) {
    if (st.dead) continue;
    // 风车叶片持续旋转
    if (st.type === 'windmill' && st.el && !st.el.destroyed && st.el.__blades) st.el.__blades.rotation = elapsed * 0.9 + st.id;
    if (st.shake > 0) {
      st.shake = Math.max(0, st.shake - dt);
      const k = st.shake / 0.16;
      st.body.x = Math.sin(elapsed * 85 + st.id * 1.7) * 2.4 * k;
      st.body.rotation = Math.sin(elapsed * 70 + st.id) * 0.05 * k;
      if (st.shake <= 0) { st.body.x = 0; st.body.rotation = 0; }
    }
    if (st.flicker > 0) {
      st.flicker = Math.max(0, st.flicker - dt);
      st.body.alpha = st.flicker > 0 ? 0.62 : 1;
    }
    if (st.barShowT > 0) {
      st.barShowT -= dt;
      if (st.barShowT <= 0) st.hpBar.visible = false;
    }
  }
}
function damageStructure(st, dmg, hx, hy) {
  if (!st || st.dead) return;
  st.hp -= dmg;
  st.flicker = 0.09;
  st.shake = 0.16;
  st.barShowT = 3;
  st.hpBar.visible = true;
  st.hpBar.update(Math.max(0, st.hp / st.maxHp));
  // 建筑只吃纯伤害：不参与暴击 / 灼烧 / 减速 / 闪电链
  spawnDmgText(Math.round(dmg), st.x + rand(-5, 5), st.y - st.r - 16, 0xfff1d6);
  SFX.hit();
  if (st.hp <= 0) destroyStructure(st, true);
}
function destroyStructure(st, dropGifts = true) {
  if (!st || st.dead) return;
  st.dead = true;
  const t = STRUCT_TYPES[st.type];
  const cx = st.x, cy = st.y;
  if (st.el && !st.el.destroyed) { if (st.el.parent) st.el.parent.removeChild(st.el); st.el.destroy({ children: true }); }
  if (st.type === 'barrel') {
    // 木桶：爆裂特效 + 半径 90 内敌人受 25×dmgMul 伤害并强力击退
    playFx('boom', cx, cy, { scale: 1.5, tint: 0xffb03a });
    playFx('pow', cx, cy, { scale: 0.9, tint: 0xffd166 });
    if (!reduceMotion) shake = Math.max(shake, 9);
    SFX.explode();
    const R = t.boomR || 90, R2 = R * R;
    const boomDmg = (t.boomDmg || 25) * dmgMul();
    for (const e of enemies) {
      if (e.dead) continue;
      if (dist2(cx, cy, e.x, e.y) > R2) continue;
      const ang = Math.atan2(e.y - cy, e.x - cx);
      damageEnemy(e, boomDmg, cx, cy);
      // 击退在 damageEnemy 之后覆写（damageEnemy 默认只给 130 的小击退）；Boss 不吃击退
      if (!e.dead && !e.bossLike) { e.kb = 0.30; e.kbx = Math.cos(ang) * 420; e.kby = Math.sin(ang) * 420; }
    }
  } else {
    // 建筑摧毁特效：大宅/风车更大更炸裂
    const big = st.type === 'manor' ? 2 : st.type === 'windmill' ? 1.6 : st.type === 'house' ? 1.1 : 1;
    playFx('pow', cx, cy, { scale: 0.85 * big, tint: st.type === 'manor' ? 0xffe066 : undefined });
    playFx('boom', cx, cy, { scale: 0.7 * big, tint: 0xffd8a0 });
    if (st.type === 'manor' || st.type === 'windmill') {
      playFx('star', cx, cy, { scale: 0.95 * big, tint: 0xffd54a });
    }
    if (!reduceMotion) shake = Math.max(shake, st.type === 'manor' ? 10 : st.type === 'windmill' ? 8 : st.type === 'house' ? 7 : 4);
    SFX.explode();
  }
  // 概率掉落礼物：按 dropChance 掷骰命中才掉落 drops 区间内数量（不再必然掉落）
  const n = dropGifts ? rollStructureDrop(st.type) : 0;
  st.dropped = n;
  for (let i = 0; i < n; i++) {
    const a = rand(0, Math.PI * 2), rr = rand(6, st.r * 0.7);
    spawnGift(rollGiftKind(),
      clamp(cx + Math.cos(a) * rr, 24, WORLD_W - 24),
      clamp(cy + Math.sin(a) * rr, 24, WORLD_H - 24));
  }
}
// 单次破坏的礼物掉落数：先按 dropChance 掷骰，未命中返回 0；命中返回 drops 区间随机整数
function rollStructureDrop(type) {
  const t = STRUCT_TYPES[type];
  if (!t) return 0;
  const chance = t.dropChance != null ? t.dropChance : 0.6;
  if (rnd('map') >= chance) return 0;
  return randInt(t.drops[0], t.drops[1]);
}

// ---------- 波次 ----------
function updateWaves(dt) {
  if (runComplete) return;
  if (state === 'playing' && waveTimer >= waveDuration) {
    // 小 Boss 掉落的怪物宝箱还在场上：最多等 CHEST_GRACE 秒让玩家开箱，再结束本波进商店
    if (hasUnopenedChest() && chestGrace > 0) { chestGrace -= dt; return; }
    // 每波结束先进商店，玩家确认后开始下一波
    openShop();
  }
}
// ---------- 大关卡 Boss 排程 ----------
// 每 20 波：死神（有限模式的最终战 / 无限模式的周期大 Boss）
// 其余 5 的倍数波：熔岩甲虫 → 霜骨巫妖 → 暗影蜂后 循环，三种外观与技能完全不同
function bossTypeForWave(w) {
  const n = Math.max(1, Math.round(w));
  if (n % 20 === 0) return 'reaper';
  if (n % 5 === 0) return MINI_BOSSES[(Math.floor((n % 20 || 20) / 5) - 1) % MINI_BOSSES.length];
  return null;
}
const BOSS_LABEL = {
  reaper: '☠ 死神', miniLava: '🔥 熔岩甲虫', miniFrost: '❄ 霜骨巫妖', miniShadow: '🌑 暗影蜂后', boss: '🐲 暴走火龙',
};

// 商店确认后进入下一波
function nextWave() {
  if (runComplete) return;
  wave++;
  if (wave > bestWave) { bestWave = wave; saveBest(); }
  // 旁亲解锁：普通奶龙单局到达第 N 波（如小奶蛙需第 6 波）
  checkSideUnlocks({ wave });
  const bossType = bossTypeForWave(wave);
  // 大关卡 Boss 波 36 秒，普通波 26 秒
  waveDuration = bossType ? 36 : 26;
  waveTimer = 0;
  // 每波切换地图主题（配色/装饰/障碍物全变），重刷障碍物与建筑
  applyTheme(THEME_KEYS[(themeOffset + wave - 1) % THEME_KEYS.length]);
  spawnObstacles();
  spawnLandmarks(); // 大型地标（湖泊/喷泉）随主题重刷
  // 建筑每波重刷：清除上一波未破坏的旧建筑，按新波次随机生成 10–14 个（不跨波累积）
  spawnStructures();
  const th = THEMES[currentTheme];
  SFX.wave();
  // 后期特色地图（第 10 波起、非 Boss 波、40% 概率）：按当波主题附加天气/地形规则
  const fm = rollFeatureMap();
  // 波次变异：第 5/10/15… 波掷一个新词缀，持续到下一个 5 波
  const mod = rollWaveMod();
  if (mod && mod.id === 'chest') {
    // 宝箱雨：本波开始额外掉落 1 个怪物宝箱（落在玩家附近但超出宝箱磁吸半径 96，避免一进波就自动开箱打断节奏）
    for (let i = 0; i < (mod.chestExtra || 1); i++) {
      const ma = rand(0, Math.PI * 2), mr = rand(170, 290);
      spawnChest(clamp(P.x + Math.cos(ma) * mr, 40, WORLD_W - 40), clamp(P.y + Math.sin(ma) * mr, 40, WORLD_H - 40));
    }
  }
  const modTag = mod ? ` · ${mod.icon}${mod.name}` : '';
  const surgeTag = wave === SURGE_WAVE ? ' · 🌑血月狂怒降临' : '';
  const featureTag = fm ? ` · ${fm.emoji}${fm.name}` : '';
  if (bossType && !bossAlive) {
    spawnWaveBoss(bossType);
    showBanner(`⚠ 第 ${wave} 波 · ${BOSS_LABEL[bossType]}来了！${th.emoji}${th.name}${modTag}${featureTag}${surgeTag}`);
  } else {
    showBanner(`第 ${wave} 波 · ${th.emoji}${th.name}${modTag}${featureTag}${surgeTag}`);
  }
  if (fm) {
    // 特色地图开场提示：主题横幅 + 专属规则说明
    setTimeout(() => { if (state === 'playing' || state === 'paused') showBanner(`${fm.emoji} ${fm.name}！${fm.desc}`); }, 450);
  }
  // 血月狂怒里程碑提示（第 15 波起怪物大幅强化，屏幕中央闪一下赤红警示）
  if (wave === SURGE_WAVE) {
    showUltBanner('🌑 血月狂怒', '怪物血量/攻击大幅提升 · 全员狂怒技能 · Boss 二阶段', '#ff9a6c');
    flashScreen();
    ultShockRing(P.x, P.y, 240, 0xff4d2e, 0xffc43d, 0.8);
    if (!reduceMotion) shake = Math.max(shake, 9);
    sfxUlt();
  }
  // 回血规则：波间不再自动回血（只通过升级卡/角色技能/道具/商店回血）
}

function spawnWaveBoss(type) {
  const t = type && ENEMY_TYPES[type] ? type : 'boss';
  bossAlive = true;
  const ang = rand(0, Math.PI * 2, 'spawn');
  const R = Math.max(app.screen.width, app.screen.height) * 0.6;
  const x = clamp(P.x + Math.cos(ang) * R, 50, WORLD_W - 50);
  const y = clamp(P.y + Math.sin(ang) * R, 50, WORLD_H - 50);
  const e = makeEnemyEntity(t, x, y, false);
  e.hpBar.visible = true;
  return e;
}

// 兼容旧调试/测试接口：直接刷经典暴走火龙
function spawnBoss() { return spawnWaveBoss('boss'); }

// ---------- 玩家受击 ----------
let hurtFlashTimer = null;
function flashHurt() {
  if (reduceMotion) return;
  const v = $('#hurt-vignette');
  if (!v) return;
  v.classList.add('show');
  clearTimeout(hurtFlashTimer);
  hurtFlashTimer = setTimeout(() => v.classList.remove('show'), 90);
}
function hurtPlayer(dmg) {
  if (P.god || perkState.sleepActive > 0) return;
  // 护甲：百分比减伤 armor / (armor + 40)；奶霸「龙威」-25%、奶凰「圣辉」-20%、郊游「好心情」-12%
  const armor = armorTotal();
  let real = Math.max(1, dmg * (1 - armor / (armor + 40)));
  if (selectedChar.perk === 'titan') real = Math.max(1, real * 0.75);
  if (selectedChar.perk === 'phoenix') real = Math.max(1, real * 0.8);
  if (selectedChar.perk === 'picnic') real = Math.max(1, real * 0.88);
  P.hp -= real;
  P.invuln = 0.7;
  P.hitSquash = 0.18; // 受击缩放挤压
  if (!reduceMotion && !perfMode) shake = Math.max(shake, 8); // 性能模式：关闭震屏
  SFX.hurt();
  playFx('pow', P.x, P.y, { scale: 0.5, tint: 0xff4d4d });
  flashHurt();
  spawnDmgText('-' + Math.round(real), P.x, P.y - 46, 0xff4d4d, false, { noJitter: true, vy: -18 });
  // 荆棘反甲：受击反弹 20%×层数（最多 3 层 = 60%）给 140px 内敌人
  if (P.mods.reflect > 0) {
    playFx('star', P.x, P.y, { scale: 1.2, tint: 0xffb02e });
    for (const e of enemies) {
      if (e.dead || dist2(P.x, P.y, e.x, e.y) > 140 * 140) continue;
      damageEnemy(e, real * MOD_PER.reflect * P.mods.reflect, P.x, P.y, { reflect: true });
    }
  }
  // HP 条抖动（性能模式关闭：同时清掉残留 class）
  if (dom.hpWrap) {
    if (!perfMode) {
      dom.hpWrap.classList.remove('shake');
      void dom.hpWrap.offsetWidth;
      dom.hpWrap.classList.add('shake');
    } else {
      dom.hpWrap.classList.remove('shake');
    }
  }
  if (P.hp <= 0) gameOver();
}

// ---------- 升级三选一（删去与商店同质的 3 张属性卡；移速与拾取合并；暴击卡改暴伤；保底 1 张武器强化） ----------
// ---------- 升级三选一：只给「武器强化 + 基础属性」，数值已下调 ----------
// 吸血 / 反甲 / 圣盾 / 贯通 / 弹射 等技能只在商店用 💎 购买（不再从升级白嫖，避免太 bug）；
// 基础属性卡的加成也调小：移速 / 拾取 / 护甲 / 回血 / 暴击都只给一小步。
const UPGRADE_POOL = [
  { icon: '🦶', title: '风火轮·吸星大法', desc: '移动速度 +4%，拾取范围 +8%', avail: () => P.speed < 320, apply: () => { P.speed = Math.min(320, P.speed + 8); P.pickup += 0.08; } },
  { icon: '🛡️', title: '龙鳞护甲', desc: '护甲 +1（按 armor/(armor+40) 百分比减伤）', avail: () => P.armor < 20, apply: () => { P.armor = Math.min(20, P.armor + 1); } },
  { icon: '💚', title: '龙之恢复', desc: '立即回复 12% 最大生命（一次性，不提供持续回血）', avail: () => P.hp < maxHpTotal() - 0.5, apply: () => { const m = maxHpTotal(); P.hp = Math.min(m, P.hp + m * 0.12); SFX.heal(); } },
  // 致命一击：×2.3 暴伤对所有暴击恒定、非本卡提供；暴击率每次 +3%，最多 2 次（暴击率总上限 50%）
  { icon: '🎯', title: '致命一击', key: 'crit', desc: '暴击率 +3%（最高 2 层，暴击率上限 50%）', avail: () => (perkState.critPicks || 0) < CRIT_PICK_CAP, apply: () => { perkState.crit = Math.min(CRIT_CAP, perkState.crit + 0.03); perkState.critPicks = (perkState.critPicks || 0) + 1; } },
  { icon: '💨', title: '疾风步', desc: '移动速度 +8（上限 320）', avail: () => P.speed < 320, apply: () => { P.speed = Math.min(320, P.speed + 8); } },
];
const CRIT_PICK_CAP = 2;
// 升级三选一不出武器强化卡：只从 UPGRADE_POOL 抽；池子被拿空（全满层 / 满血 / 属性到顶）时用保底卡补足 3 张
const UPGRADE_FALLBACK = [
  { icon: '💎', title: '金币红包', desc: '立即获得 20 + 2×波次 金币', apply: () => { const g = 20 + wave * 2; coins += g; updateHUD(); spawnDmgText('+' + g + '💎', P.x, P.y - 44, 0xffd93d); } },
  { icon: '🍯', title: '元气点心', desc: '立即回复 10% 最大生命', apply: () => { const m = maxHpTotal(); P.hp = Math.min(m, P.hp + m * 0.10); SFX.heal(); } },
  { icon: '🍀', title: '幸运四叶草', desc: '立即获得 12 + 波次 金币并回复 5% 最大生命', apply: () => { const g = 12 + wave; coins += g; const m = maxHpTotal(); P.hp = Math.min(m, P.hp + m * 0.05); updateHUD(); spawnDmgText('+' + g + '💎', P.x, P.y - 44, 0xffd93d); SFX.heal(); } },
];

function showLevelUp() {
  if (pendingLevelUps <= 0) return;
  state = 'levelup';
  SFX.levelup();
  playFx('star', P.x, P.y - 20, { scale: 0.7 });

  // 升级三选一不再刷新武器强化卡（也不再刷技能卡）：只从 5 张基础属性卡抽；
  // 达到上限的卡（致命一击 2 层 / 移速护甲到顶 / 满血时的回血）不进卡池，池子不够 3 张时用保底卡补足
  const utilCards = UPGRADE_POOL.filter(u => !u.avail || u.avail()).map(u => ({ ...u }));
  shuffle(utilCards);
  const picks = [];
  while (picks.length < 3 && utilCards.length) picks.push(utilCards.shift());
  let fi = 0;
  while (picks.length < 3) { picks.push({ ...UPGRADE_FALLBACK[fi % UPGRADE_FALLBACK.length] }); fi++; }
  shuffle(picks);
  currentChoices = picks;

  dom.cards.innerHTML = '';
  picks.forEach((u, idx) => {
    const card = document.createElement('div');
    card.className = 'card';
    const catTag = u.cat
      ? `<div style="font-size:12px;font-weight:800;color:${CATEGORIES[u.cat].color};border:1px solid ${CATEGORIES[u.cat].color};border-radius:8px;padding:2px 8px">${CATEGORIES[u.cat].icon} ${CATEGORIES[u.cat].name}</div>`
      : '';
    card.innerHTML = `<div class="key-hint">${idx + 1}</div>${catTag}<div class="ci">${u.icon}</div><div class="ct">${u.title}</div><div class="cd">${u.desc}</div>`;
    card.addEventListener('click', () => chooseCard(idx));
    dom.cards.appendChild(card);
  });
  dom.lvUpNum.textContent = P.level;
  dom.lvUpLeft.textContent = pendingLevelUps > 1 ? `（还剩 ${pendingLevelUps} 次升级）` : '';
  dom.levelup.style.display = 'flex';
}

function chooseCard(idx) {
  if (state !== 'levelup') return;
  const u = currentChoices[idx];
  if (!u) return;
  SFX.select();
  u.apply();
  // 感恩奶龙：每次升级回血 25 + 随机强化一项已有武器
  if (selectedChar.perk === 'thanks') {
    P.hp = Math.min(maxHpTotal(), P.hp + 25);
    const owned = Object.keys(P.weapons).filter(k => P.weapons[k].level < 6);
    if (owned.length) {
      const k = owned[Math.floor(rnd('loot') * owned.length)];
      const prev = P.weapons[k].level;
      P.weapons[k].level++;
      afterWeaponLevelUp(k, prev);
    }
    spawnDmgText('+25', P.x, P.y - 44, 0x7dff9b);
    SFX.heal();
  }
  pendingLevelUps = Math.max(0, pendingLevelUps - 1);
  dom.levelup.style.display = 'none';
  currentChoices = [];
  refreshSynergy();
  updateWeaponList();
  updateHUD();
  // 连升多级：选完一张再弹下一张
  if (pendingLevelUps > 0) {
    showLevelUp();
  } else {
    state = 'playing';
  }
}

// ---------- 波间商店 ----------
// 补给 / 特殊技能：每张商品卡在本店只能买一次（买完立即「已购买」），同店可买多件不同商品；
// 刷新商店会重新随机上架（同一补给可再次出现，再买一次叠 1 层，直到各自上限）。
// 每次加成都已收敛（伤害 +15%、攻速 +10%、多重 +1、弹射 +1、贯通 +1、反甲 20%、吸血 1%、生命上限 8%），
// 避免单次买太多直接数值失控。
const SHOP_STOCK = [
  // 属性强化类（有上限，可重复购买到上限）
  { kind: 'stat', id: 'dmg',  icon: '🥟', name: '力量磨刀石', desc: '全武器伤害 +15%（上限 ×1.60）', basePrice: 12,
    step: 0.15, cap: 1.6, cur: () => P.damage, fmt: (v) => `×${v.toFixed(2)}`,
    apply: () => { P.damage = Math.min(1.6, P.damage + 0.15); } },
  { kind: 'stat', id: 'rate', icon: '⚡', name: '急速符文', desc: '攻击速度 +10%（上限 ×1.40）', basePrice: 12,
    step: 0.10, cap: 1.4, cur: () => P.fireRate, fmt: (v) => `×${v.toFixed(2)}`,
    apply: () => { P.fireRate = Math.min(1.4, P.fireRate + 0.10); } },
  { kind: 'stat', id: 'hp',   icon: '❤️', name: '生命结晶', desc: '最大生命 +30 并回满（上限 320）', basePrice: 14,
    step: 30, cap: 320, cur: () => P.maxHp, fmt: (v) => `${Math.round(v)}`,
    apply: () => { P.maxHp = Math.min(320, P.maxHp + 30); P.hp = maxHpTotal(); } },
  { kind: 'stat', id: 'armor', icon: '🛡️', name: '龙鳞甲', desc: '护甲 +3（百分比减伤，上限 20）', basePrice: 12,
    step: 3, cap: 20, cur: () => P.armor, fmt: (v) => `${Math.round(v)}`,
    apply: () => { P.armor = Math.min(20, P.armor + 3); } },
  { kind: 'stat', id: 'speed', icon: '🦶', name: '疾风靴', desc: '移动速度 +26（上限 320）', basePrice: 10,
    step: 26, cap: 320, cur: () => P.speed, fmt: (v) => `${Math.round(v)}`,
    apply: () => { P.speed = Math.min(320, P.speed + 26); } },
  { kind: 'stat', id: 'heal', icon: '💚', name: '治疗药膏', desc: '立即回复 60 生命', basePrice: 8,
    apply: () => { P.hp = Math.min(maxHpTotal(), P.hp + 60); } },
  // 特殊技能：每次只加一小步，层数上限见 MOD_CAP（多重 +2 / 弹射 2 / 贯通 +1 / 反甲 2 层 / 吸血 2 层 / 生命上限 2 层 / 圣盾 2 层）
  { kind: 'mod', stat: 'extraShots', cap: 2, step: 1, id: 'extraShot', icon: '✨', name: '多重射击',
    desc: '瞄准/扇形/环形武器每次多发 1 枚弹药（最多 +2）', basePrice: 30,
    apply: () => { P.mods.extraShots = Math.min(MOD_CAP.extraShots, P.mods.extraShots + 1); } },
  { kind: 'mod', stat: 'bounce', cap: 2, step: 1, id: 'bounce', icon: '⚡', name: '弹射强化',
    desc: '子弹命中后弹射到附近敌人（每次 +1 次弹射，最多 2 次）', basePrice: 26,
    apply: () => { P.mods.bounce = Math.min(MOD_CAP.bounce, P.mods.bounce + 1); } },
  { kind: 'mod', stat: 'pierceBonus', cap: 1, step: 1, id: 'pierce', icon: '⭐', name: '贯通强化',
    desc: '所有子弹额外穿透 +1 个敌人（最多 +1）', basePrice: 24,
    apply: () => { P.mods.pierceBonus = Math.min(MOD_CAP.pierceBonus, P.mods.pierceBonus + 1); } },
  { kind: 'mod', stat: 'reflect', cap: 2, step: 1, id: 'reflect', icon: '🛡️', name: '荆棘反甲',
    desc: '受击时反弹 20% 伤害给 140px 内敌人（每层 +20%，最多 2 层）', basePrice: 28,
    apply: () => { P.mods.reflect = Math.min(MOD_CAP.reflect, P.mods.reflect + 1); } },
  { kind: 'mod', stat: 'maxHpBonus', cap: 2, step: 1, id: 'maxHpUp', icon: '💗', name: '不灭龙躯',
    desc: '最大生命上限 +8%（每层 +8%，最多 2 层，并立即回满）', basePrice: 30,
    apply: () => { P.mods.maxHpBonus = Math.min(MOD_CAP.maxHpBonus, P.mods.maxHpBonus + 1); P.hp = maxHpTotal(); } },
  { kind: 'mod', stat: 'lifesteal', cap: 2, step: 1, id: 'lifesteal', icon: '🩸', name: '吸血獠牙',
    desc: '击杀敌人回复 1% 最大生命（每层 +1%，最多 2 层）', basePrice: 32,
    apply: () => { P.mods.lifesteal = Math.min(MOD_CAP.lifesteal, P.mods.lifesteal + 1); } },
  { kind: 'mod', stat: 'shield', cap: 2, step: 1, id: 'shield', icon: '🌀', name: '圣盾协议',
    desc: '周期展开神圣屏障，摧毁周围敌方弹幕（每层 +40 半径、冷却 -1 秒，最多 2 层）', basePrice: 28,
    apply: () => { P.mods.shield = Math.min(MOD_CAP.shield, P.mods.shield + 1); } },
];
let shopItems = [];
let shopRefreshCost = 6;
let shopRefreshCount = 0;
// 本店已买过的补给/特殊技能 id：同一家商店（含反复刷新）每种只能买 1 次；
// 进入下一波的新商店时清空，可再买 1 层（跨店累计，受各自上限约束）。
let shopBoughtIds = new Set();
// 本店已买过同名合成卡的武器 key：同一家商店（含反复刷新）每把武器合成卡只出 1 张且只能买 1 次；
// 进入下一波的新商店时清空，下一家店可再买 1 次合成。
let shopBoughtMerge = new Set();

// ---------- 商店折扣券（小概率刷新，掷中即自动生效并提示，无需手动点击购买） ----------
const COUPON_CHANCE = 0.15; // 每次开店 / 刷新有 15% 概率触发折扣券
let couponChance = COUPON_CHANCE; // 掷骰概率（调试钩子可改；正常游戏恒为 0.15）
let shopCoupon = null;      // 本店刚触发的折扣券通知 { type, icon, name, short, desc, auto }（已自动生效）
let coupons = { skill: false, refresh: false }; // 本局已生效折扣：技能折扣 / 刷新折扣
const COUPON_DEFS = {
  skill:   { icon: '🎟️', name: '技能折扣券', short: '补给/技能 7 折', desc: '本局内强化补给与特殊技能全部 7 折' },
  refresh: { icon: '🎫', name: '刷新折扣券', short: '刷新费用减半', desc: '本局内商店刷新费用减半' },
};
function rollCouponRaw(chance = couponChance) {
  const pool = Object.keys(COUPON_DEFS).filter(t => !coupons[t]);
  if (!pool.length) return null;
  if (rnd('shop') >= chance) return null;
  const type = pool[randInt(0, pool.length - 1)];
  return { type, ...COUPON_DEFS[type] };
}
// 随机掷券：命中即直接生效（免费、无需点击），记录通知供商店面板展示
function rollCoupon() {
  shopCoupon = null;
  const c = rollCouponRaw();
  if (!c) return null;
  coupons[c.type] = true;
  shopCoupon = { ...c, auto: true };
  if (c.type === 'refresh') shopRefreshCost = refreshCostFor(shopRefreshCount);
  return shopCoupon;
}
// 强制触发指定折扣券（调试 / 测试用）：同样直接生效并弹出提示
function grantCoupon(type) {
  const def = COUPON_DEFS[type];
  if (!def || coupons[type]) return null;
  coupons[type] = true;
  shopCoupon = { type, ...def, auto: true };
  if (type === 'refresh') shopRefreshCost = refreshCostFor(shopRefreshCount);
  syncShopItems(); // 技能折扣券立即对本店补给/技能生效
  return { ...shopCoupon };
}
// 刷新费用：round((5 + 2*wave) × 等级系数 × 折扣(刷新券 0.5) × 1.5^已刷新次数)
function refreshCostFor(count) {
  return Math.round(shopRefreshBaseCost(wave) * (coupons.refresh ? 0.5 : 1) * Math.pow(1.5, count));
}

// 强化补给价格：basePrice × 波次系数 × 主角等级系数（技能折扣券 7 折）
const priceOfSupply = (base) => Math.round(base * wavePriceMul(wave) * levelPriceMul(P.level) * (coupons.skill ? 0.7 : 1));

// 替换目标（武器栏满时）：新武器只能替换「级别更低」的已有武器；优先最低级别，同级优先等级最低
function findReplaceTarget(newKey) {
  const nd = WEAPONS[newKey];
  if (!nd) return null;
  const nt = weaponTier(nd);
  let best = null;
  for (const k in P.weapons) {
    const t = weaponTier(WEAPONS[k]);
    if (t >= nt) continue;
    const lv = P.weapons[k].level;
    if (!best || t < best.t || (t === best.t && lv < best.lv)) best = { key: k, t, lv };
  }
  return best ? best.key : null;
}
// 新武器能否进入本轮商店：
//  · 未拥有；传说武器（tier 4）需 wave ≥ LEGEND_MIN_WAVE
//  · 武器栏已满时：仅 wave ≥ REPLACE_MIN_WAVE、且为史诗/传说（tier ≥ 3）、且存在可被替换的更低级武器
function canOfferNew(key, full) {
  const d = WEAPONS[key];
  if (!d || d.fusion || P.weapons[key]) return false; // 融合武器只能靠配对合成，不进商店
  // 已合成对应融合神兵后，其两把配对传说不再重复出售（避免买了也无法再融合的死角）
  for (const f of FUSION_DEFS) {
    if (P.weapons[f.key] && (f.a === key || f.b === key)) return false;
  }
  const t = weaponTier(d);
  if (t >= 4 && wave < LEGEND_MIN_WAVE) return false;
  if (full) {
    if (wave < REPLACE_MIN_WAVE || t < 3) return false;
    if (!findReplaceTarget(key)) return false;
  }
  return true;
}
// 按级别加权抽取新武器（普通/稀有更常见，传说很稀有且每轮最多 1 把），不重复
const NEW_WEAPON_WEIGHT = { 1: 3, 2: 2.6, 3: 2, 4: 0.55 };
// 传说权重修正：① 已拥有某传说的融合伙伴时权重 ×4（更容易凑对）；② 波次越靠后略微提高
function newWeaponWeight(key) {
  const d = WEAPONS[key];
  if (!d || d.fusion) return 0;
  let w = NEW_WEAPON_WEIGHT[weaponTier(d)] || 1;
  if (weaponTier(d) === 4) {
    for (const f of FUSION_DEFS) {
      if ((f.a === key && P.weapons[f.b]) || (f.b === key && P.weapons[f.a])) { w *= 4; break; }
    }
    w *= Math.min(1.8, 1 + Math.max(0, wave - LEGEND_MIN_WAVE) * 0.08);
  }
  return w;
}
function pickNewWeapons(keys, n) {
  const pool = keys.slice();
  const out = [];
  let hasLegend = false;
  while (out.length < n) {
    const cand = pool.filter(k => !WEAPONS[k].fusion && !(hasLegend && weaponTier(WEAPONS[k]) === 4));
    if (!cand.length) break;
    let total = 0;
    for (const k of cand) total += newWeaponWeight(k);
    let r = rnd('shop') * total;
    let chosen = cand[cand.length - 1];
    for (const k of cand) {
      r -= newWeaponWeight(k);
      if (r < 0) { chosen = k; break; }
    }
    out.push(chosen);
    pool.splice(pool.indexOf(chosen), 1);
    if (weaponTier(WEAPONS[chosen]) === 4) hasLegend = true; // 同一轮最多出 1 把传说
  }
  return out;
}

// 同步商品状态：
//  · 新武器：已拥有或武器栏已满 → 不可再买
//  · 同名合成副本：按「已拥有武器的当前等级 L」实时定价（Lv.L → Lv.L+1，Lv.6 满级后不再可买）
//  · 强化补给：按当前波次 + 主角等级重新计价
function syncShopItems() {
  const ownedCount = Object.keys(P.weapons).length;
  for (const it of shopItems) {
    if (it.kind === 'weapon' && it.merge) {
      const w = P.weapons[it.key];
      const def0 = WEAPONS[it.key];
      it.tier = weaponTier(def0);
      if (!w) {
        const fusedBy = FUSION_DEFS.find(f => (f.a === it.key || f.b === it.key) && P.weapons[f.key]);
        it.sold = true; it.unavailable = fusedBy ? '已融合' : '未拥有'; it.level = null; continue;
      }
      it.level = w.level;
      if (w.level >= 6) {
        it.sold = true; it.unavailable = 'Lv.6 已满级';
        it.price = weaponPrice(it.key, wave, 6);
        continue;
      }
      if (it.maxBuy && it.bought >= it.maxBuy) {
        it.sold = true; it.unavailable = '已购买';
        it.price = weaponPrice(it.key, wave, w.level);
        continue;
      }
      it.sold = false; it.unavailable = '';
      it.price = weaponPrice(it.key, wave, w.level);
      it.desc = `同名合成：两把 Lv.${w.level} ${def0.name} 叠升为 Lv.${w.level + 1}`;
      it.descShort = `同名合成 Lv.${w.level}→${w.level + 1}`;
    } else if (it.kind === 'weapon') {
      const d = WEAPONS[it.key];
      it.tier = weaponTier(d);
      it.replaceKey = null; it.replaceRefund = 0;
      const dps = Math.round(weaponDps(d)), rng = Math.round(weaponRange(d));
      const baseDesc = it.baseDesc ?? `${d.desc} · DPS≈${dps} · 射程${rng}px`;
      it.baseDesc = baseDesc;
      it.desc = baseDesc;
      it.descShort = `DPS≈${dps} · 射程${rng}px`;
      if (P.weapons[it.key]) { it.sold = true; it.unavailable = '已拥有'; continue; }
      if (FUSION_DEFS.some(f => (f.a === it.key || f.b === it.key) && P.weapons[f.key])) { it.sold = true; it.unavailable = '已融合'; continue; }
      if (ownedCount >= MAX_WEAPONS) {
        const rk = (wave >= REPLACE_MIN_WAVE && it.tier >= 3) ? findReplaceTarget(it.key) : null;
        if (!rk) { it.sold = true; it.unavailable = '武器栏已满'; continue; }
        const rw = P.weapons[rk], rd = WEAPONS[rk];
        it.sold = false; it.unavailable = '';
        it.replaceKey = rk;
        it.replaceRefund = Math.round((rw.paid || weaponPrice(rk, wave, rw.level)) * 0.5);
        it.price = weaponPrice(it.key, wave, 1);
        // 替换卡：数值信息优先（2 行内放得下），末尾写明替换目标与返还
        it.desc = `DPS≈${dps} · 射程${rng}px · 将替换 ${rd.name} Lv.${rw.level}（返还 <span class="nb">${it.replaceRefund}💎</span>）`;
        it.descShort = `DPS≈${dps} · 返${it.replaceRefund}💎`;
        continue;
      }
      it.sold = false; it.unavailable = '';
      it.price = weaponPrice(it.key, wave, 1);
    } else if (it.kind === 'mod' || it.kind === 'stat') {
      it.price = priceOfSupply(it.basePrice || 0);
      const cur = it.kind === 'mod' ? (P.mods[it.stat] || 0) : (it.cur ? it.cur() : 0);
      const atCap = it.cap != null && cur >= it.cap - 1e-9;
      const boughtOut = it.maxBuy && it.bought >= it.maxBuy;
      if (atCap) { it.sold = true; it.unavailable = '已达上限'; }
      else if (boughtOut) { it.sold = true; it.unavailable = '已购买'; }
      else { it.sold = false; it.unavailable = ''; }
      // 用 baseDesc 每次重建描述：此前直接在 it.desc 上反复追加「（当前 x → y）」，每次购买/渲染都会多叠一段，
      // 卡片越买越高把商店面板一直往下顶（多买几次窗口就往下了）
      if (it.kind === 'mod') {
        const next = Math.min(it.cap, cur + it.step);
        it.desc = `${it.baseDesc ?? it.desc}（当前 ${cur} → ${next}）`;
      } else if (it.cur && it.cap != null) {
        const next = Math.min(it.cap, cur + it.step);
        it.desc = `${it.baseDesc ?? it.desc}（当前 ${it.fmt(cur)} → ${it.fmt(next)}）`;
      }
    } else {
      it.price = priceOfSupply(it.basePrice || 0);
    }
  }
}

// 生成一轮商店商品（固定 6 格）：
//   ① 新武器（Lv.1）：槽未满时随机 2–3 把未拥有武器；槽满 6 把时 wave≥4 可出 1 把史诗/传说（替换卡）
//   ② 同名同阶副本（合成）：槽未满 1–2 张；槽满 2–3 张（newCount>0 时 2 张）
//   ③ 强化补给：补足 6 格
//   ④ 补给被买光时限购耗尽 → 用剩余可合成武器补满 6 格（仍每店每武器 1 张、只买 1 次）
//   ⑤ 极端兜底：可重复购买的治疗药膏补满 6 格
function rollShopItems() {
  const owned = Object.keys(P.weapons);
  const slotsFull = owned.length >= MAX_WEAPONS;
  const items = [];

  // ① 新武器（Lv.1）：
  //   · 槽未满：按级别加权随机 2–3 把未拥有武器（传说需 wave ≥ LEGEND_MIN_WAVE）
  //   · 槽满：wave ≥ REPLACE_MIN_WAVE 时可出 1 把史诗/传说武器，买下即替换掉级别更低的弱武器
  const pool = Object.keys(WEAPONS).filter(k => canOfferNew(k, slotsFull));
  const newCount = slotsFull ? (pool.length ? 1 : 0) : Math.min(pool.length, randInt(2, 3));
  for (const key of pickNewWeapons(pool, newCount)) {
    const w = WEAPONS[key], tier = weaponTier(w);
    const dps = Math.round(weaponDps(w)), rng = Math.round(weaponRange(w));
    const desc = `${w.desc} · DPS≈${dps} · 射程${rng}px`;
    const descShort = `DPS≈${dps} · 射程${rng}px`;
    items.push({
      kind: 'weapon', key, merge: false, level: 1, tier, icon: w.icon, name: w.name, desc, descShort, baseDesc: desc,
      cat: w.cat, price: weaponPrice(key, wave, 1), sold: false, bought: 0, maxBuy: 1,
    });
  }

  // ② 同名同阶副本（用于合成升级）：同一家商店（含刷新）每把武器最多 1 张、每张只能买 1 次；
  //    本店买过该武器合成卡后刷新不再出现某武器（shopBoughtMerge），下一波新商店重置。
  //    每波合成卡数量收紧为 1–2 张（旧 2–3 / 槽满 4–5），放缓武器升级速度。
  const eligible = owned.filter(k => P.weapons[k].level < 6 && !shopBoughtMerge.has(k));
  let mergeTarget;
  if (slotsFull) {
    mergeTarget = newCount > 0 ? 2 : randInt(2, 3);
  } else {
    mergeTarget = randInt(1, 2);
  }
  if (eligible.length) {
    shuffle(eligible);
    const take = Math.min(mergeTarget, eligible.length);
    for (let i = 0; i < take; i++) {
      const key = eligible[i], w = WEAPONS[key];
      items.push({
        kind: 'weapon', key, merge: true, level: null, tier: weaponTier(w), icon: w.icon, name: w.name,
        desc: '', cat: w.cat, price: 0, sold: false, bought: 0, maxBuy: 1,
      });
    }
  }

  // ③ 强化补给补足 6 格（回血药膏在随机池中，保留出现机会）
  // 限购语义：同一家商店（含刷新）每种补给/特殊技能只能买 1 次，买过即从本店池移除；
  // 进入下一波的新商店后重置，可再买 1 层，跨店累计直到各自上限（已达上限的不再出现）。
  const stats = SHOP_STOCK.filter(s => {
    if (shopBoughtIds.has(s.id)) return false;
    if (s.kind === 'mod' && s.stat && (P.mods[s.stat] || 0) >= s.cap) return false;
    if (s.kind === 'stat' && s.cur && s.cap != null && s.cur() >= s.cap - 1e-9) return false;
    return true;
  }).map(s => ({ ...s }));
  shuffle(stats);
  for (const s of stats) {
    if (items.length >= 6) break;
    items.push({
      kind: s.kind || 'stat', stat: s.stat, cap: s.cap, step: s.step, cur: s.cur, fmt: s.fmt,
      id: s.id, icon: s.icon, name: s.name, desc: s.desc, baseDesc: s.desc, basePrice: s.basePrice,
      price: priceOfSupply(s.basePrice), bought: 0, maxBuy: 1, sold: false, apply: s.apply,
    });
  }
  // ④ 补位：补给已被买光 / 限购时，用剩余可合成的武器补足 6 格
  //    （同一家店每把武器仍只出 1 张、每张只能买 1 次；本店已买过合成的武器不再出现）
  if (items.length < 6) {
    const rest = owned.filter(k => P.weapons[k].level < 6 && !shopBoughtMerge.has(k) && !items.some(it => it.merge && it.key === k));
    shuffle(rest);
    for (const key of rest) {
      if (items.length >= 6) break;
      const w = WEAPONS[key];
      items.push({
        kind: 'weapon', key, merge: true, level: null, tier: weaponTier(w), icon: w.icon, name: w.name,
        desc: '', cat: w.cat, price: 0, sold: false, bought: 0, maxBuy: 1,
      });
    }
  }
  // ⑤ 兜底：全武器 Lv.6 且补给本店已买完时，用可重复购买的治疗药膏补满 6 格（不参与限购）
  while (items.length < 6) {
    const h = SHOP_STOCK.find(s => s.id === 'heal');
    items.push({
      kind: h.kind, stat: h.stat, cap: h.cap, step: h.step, cur: h.cur, fmt: h.fmt,
      id: h.id, icon: h.icon, name: h.name, desc: h.desc, baseDesc: h.desc, basePrice: h.basePrice,
      price: priceOfSupply(h.basePrice), bought: 0, maxBuy: 1, sold: false, apply: h.apply,
    });
  }
  shopItems = items.slice(0, 6);
  rollCoupon(); // 每次开店 / 刷新：小概率触发折扣券（直接生效 + 弹出提示，不占 6 格商品位）
  syncShopItems(); // 折扣券（技能 7 折 / 刷新减半）立即作用到本店商品与刷新费
}

function openShop() {
  if (state === 'shop') return;
  state = 'shop';
  SFX.levelup();
  shopRefreshCount = 0;
  shopBoughtIds = new Set(); // 新商店重置本店限购（上一家买过的补给这店可再买 1 层）
  shopBoughtMerge = new Set(); // 新商店重置本店合成限购
  // 刷新费 = round((5 + 2*wave) * 等级系数)，同一商店每刷一次 +50%（刷新折扣券减半）
  shopRefreshCost = refreshCostFor(0);
  rollShopItems();
  renderShop();
  dom.shop.style.display = 'flex';
}

function refreshShop() {
  if (state !== 'shop') return false;
  if (coins < shopRefreshCost) return false;
  coins -= shopRefreshCost;
  shopRefreshCount++;
  shopRefreshCost = refreshCostFor(shopRefreshCount);
  SFX.select();
  rollShopItems();
  renderShop();
  updateHUD();
  return true;
}

// 金币淬炼：商店内每花 20💎 → +1% 全伤害（无上限），后期金币出口
function temperCoin() {
  if (state !== 'shop') return false;
  if (coins < COIN_TEMPER_COST) return false;
  coins -= COIN_TEMPER_COST;
  P.coinTemper = (P.coinTemper || 0) + 1;
  SFX.pickup();
  updateHUD();
  renderShop();
  return true;
}

function renderShop() {
  syncShopItems();
  dom.shopWave.textContent = wave;
  dom.shopCoins.textContent = coins;
  renderShopInfo();
  dom.shopItems.innerHTML = '';
  shopItems.forEach((it, idx) => {
    const card = document.createElement('div');
    const maxed = it.maxBuy && it.bought >= it.maxBuy;
    const isSold = it.sold || maxed;
    const affordable = coins >= it.price;
    const canBuy = !isSold && affordable;
    const tier = it.kind === 'weapon' ? (it.tier || weaponTier(WEAPONS[it.key])) : 0;
    const tierInfo = tier ? TIERS[tier] : null;
    card.className = 'shop-item' + (it.merge ? ' merge' : '') + (isSold ? ' sold' : '') + (it.replaceKey && !isSold ? ' replace' : '');
    if (tier) card.dataset.tier = String(tier);
    const catColor = it.cat ? CATEGORIES[it.cat].color : '#ffd93d';
    let tag;
    if (it.kind === 'weapon' && it.merge) {
      tag = `<div class="si-cat" style="color:${catColor};border-color:${catColor}">🔁 同名合成</div>`;
    } else if (it.kind === 'weapon' && it.replaceKey && !isSold) {
      tag = `<div class="si-cat" style="color:#ffd93d;border-color:#ffd93d">♻️ 替换弱武器</div>`;
    } else if (it.kind === 'weapon') {
      tag = `<div class="si-cat" style="color:${catColor};border-color:${catColor}">🆕 新武器</div>`;
    } else if (it.kind === 'mod') {
      tag = `<div class="si-cat" style="color:#c4a6ff;border-color:#c4a6ff">✨ 特殊技能</div>`;
    } else {
      tag = `<div class="si-cat" style="color:#9fb3c8;border-color:#4a6076">强化补给</div>`;
    }
    // 同名合成卡单独一行写清 Lv.L → Lv.L+1；所有卡片都用 .si-mid 占位，保证卡片行高在商品变化时保持一致
    const mergeLine = it.kind === 'weapon' && it.merge && !isSold
      ? `<div class="si-merge">Lv.${it.level} → Lv.${it.level + 1}</div>`
      : '';
    // 武器类别标签（飞射系/泡泡系/元素系/近战系/召唤系/奥妙系）：所有武器卡都显示，放在原本占位的 .si-mid 行里不增加卡片高度
    const catInfo = it.kind === 'weapon' && it.cat ? CATEGORIES[it.cat] : null;
    // 同类别羁绊收益：买下这件武器后该类别会到几件、能吃到什么加成（元素系=伤害+暴击 / 泡泡系=攻速+拾取 …）
    const synInfo = it.kind === 'weapon' && it.cat ? shopSynergyPreview(it.cat, !!it.merge) : null;
    const catChip = catInfo
      ? `<span class="si-kind" style="--kc:${catInfo.color}" title="${catInfo.name}：${catInfo.desc}${synInfo ? '｜' + synInfo.title : ''}"><span class="si-kind-ico">${catInfo.icon}</span><span class="si-kind-name">${catInfo.name}</span></span>`
      : '';
    const midLine = `<div class="si-mid">${mergeLine}${catChip}</div>`;
    // 描述区固定 3 行：第 1 行是类别羁绊收益，后 2 行是武器描述（不增加卡片高度）
    const synLine = synInfo
      ? `<div class="si-syn" style="--kc:${synInfo.color}" title="${synInfo.title}"><span class="si-syn-full">${synInfo.full}</span><span class="si-syn-short">${synInfo.short}</span></div>`
      : '';
    const mini = it.descShort ? `<div class="si-txt-mini">${it.descShort}</div>` : '';
    const descBlock = `<div class="si-desc${synInfo ? '' : ' no-syn'}">${synLine}<div class="si-txt">${it.desc}</div>${mini}</div>`;
    // 武器级别标识：卡片右上角级别名（传说/史诗/稀有/普通）+ 名字前星级；边框色同步按级别区分
    const tierBadge = tierInfo ? `<div class="si-tier" style="--tc:${tierInfo.color}">${tierInfo.name}</div>` : '';
    const stars = tierInfo ? `<span class="si-stars" style="color:${tierInfo.color}">${tierStars(tier)}</span>` : '';
    let label;
    if (isSold) {
      if (it.kind === 'weapon' && it.merge) label = it.unavailable || '已售罄';
      else if (it.kind === 'weapon') label = it.unavailable === '武器栏已满' ? '武器栏已满' : it.unavailable || '已购买';
      else label = it.unavailable || '本店已售罄';
    } else {
      label = `💎 ${it.price}`;
    }
    // 图标方块：武器卡用类别色描边 + 淡色底，补给卡保持中性灰
    const iconStyle = catInfo
      ? ` style="--kcb:${hexA(catInfo.color, 0.55)};background:linear-gradient(180deg, ${hexA(catInfo.color, 0.16)}, rgba(0,0,0,.24))"`
      : '';
    // 卡片结构：顶栏（序号 + 类型标签 + 级别角标）/ 主行（图标方块 + 名称 + 等级与类别胶囊）/ 描述区 / 购买按钮
    card.innerHTML = `
      <div class="si-top">
        <span class="key-hint">${idx + 1}</span>
        ${tag}
        ${tierBadge}
      </div>
      <div class="si-main">
        <div class="si-icon"${iconStyle}>${it.icon}</div>
        <div class="si-head">
          <div class="si-name">${stars}${it.name}</div>
          ${midLine}
        </div>
      </div>
      ${descBlock}
      <div class="si-buy ${canBuy ? '' : 'disabled'}">${label}</div>`;
    if (canBuy) card.addEventListener('click', () => buyShopItem(idx));
    dom.shopItems.appendChild(card);
  });
  // 商店折扣券提示（右上角悬浮，不占商品位 / 布局高度）：掷中即自动生效，仅作提示，无需点击
  const cpEl = dom.shopCoupon || (dom.shopCoupon = $('#shop-coupon'));
  if (cpEl) {
    if (shopCoupon) {
      cpEl.style.display = 'flex';
      cpEl.className = 'shop-coupon auto';
      cpEl.innerHTML = `<span class="cp-txt"><b class="cp-long">${shopCoupon.icon} ${shopCoupon.name} · 已自动生效！</b><b class="cp-short">${shopCoupon.icon} ${shopCoupon.name.replace('折扣券', '券')}已生效</b><i>${shopCoupon.desc}</i></span>`;
      cpEl.title = `${shopCoupon.name}：${shopCoupon.desc}（已自动生效，无需购买）`;
    } else {
      cpEl.style.display = 'none';
      cpEl.innerHTML = '';
    }
  }
  const btn = dom.shopRefreshBtn;
  if (btn) {
    btn.textContent = `🔄 刷新商品 💎 ${shopRefreshCost}`;
    btn.disabled = coins < shopRefreshCost;
  }
  const tb = dom.shopTemperBtn;
  if (tb) {
    // 窄屏（≤820px）用短文案，避免 3 个按钮挤不下换行把商店面板撑出屏幕
    const narrow = window.innerWidth <= 820;
    tb.textContent = narrow
      ? `⚡ 淬炼 +${P.coinTemper || 0}%`
      : `⚡ 金币淬炼 +${P.coinTemper || 0}% · 💎${COIN_TEMPER_COST}`;
    tb.disabled = coins < COIN_TEMPER_COST;
    tb.title = `每 ${COIN_TEMPER_COST}💎 提升 1% 全伤害，无上限（当前已淬炼 ${P.coinTemper || 0} 层，共 +${P.coinTemper || 0}% 全伤害）`;
  }
}

// 商店里的「已拥有武器（可出售）+ 当前属性」面板
function renderShopInfo() {
  const ownedEl = dom.shopOwned;
  if (ownedEl) {
    const keys = Object.keys(P.weapons);
    const chips = keys.map(k => {
      const d = WEAPONS[k];
      const c = CATEGORIES[d.cat] || { icon: '❔', name: '未知', color: '#9fb3c8' };
      const T = TIERS[weaponTier(d)];
      const w = P.weapons[k];
      const refund = Math.round((w.paid || weaponPrice(k, wave, Math.min(6, w.level))) * 0.5);
      const lastOne = keys.length <= 1;
      return `<div class="wchip" style="--c:${c.color};--tc:${T.color}" title="${d.name} · ${T.name} Lv.${w.level}｜同类${activeCatBonusText(d.cat)}">
        <span class="wicon">${d.icon}</span>
        <div class="wtxt"><b>${d.name}</b><i>Lv.${w.level}<span class="wtier">${tierStars(weaponTier(d))}</span></i></div>
        <button class="sell-btn" data-key="${k}" title="${lastOne ? '至少保留 1 把武器' : `出售返还 ${refund} 💎（${c.name}）`}">×</button>
      </div>`;
    });
    for (let i = keys.length; i < MAX_WEAPONS; i++) {
      chips.push('<div class="wchip empty"><span class="wicon">➕</span><div class="wtxt"><b>空槽</b></div></div>');
    }
    ownedEl.innerHTML = chips.join('');
    ownedEl.querySelectorAll('.sell-btn').forEach(btn => {
      btn.addEventListener('click', (ev) => { ev.stopPropagation(); sellWeapon(btn.dataset.key); });
    });
    if (dom.shopOwnCount) dom.shopOwnCount.textContent = `${keys.length} / ${MAX_WEAPONS}`;
  }
  const statsEl = dom.shopStats;
  if (statsEl) {
    const pickupMul = P.pickup * (1 + (synergyCache.bonus.pickup || 0));
    const stats = [
      ['生命', `${Math.ceil(Math.max(0, P.hp))}/${maxHpTotal()}`],
      ['伤害', `×${dmgMul().toFixed(2)}`],
      ['攻速', `×${rateMul().toFixed(2)}`],
      ['移速', `${Math.round(P.speed)}`],
      ['护甲', `${armorTotal()}`],
      ['减伤', `${Math.round((armorTotal() / (armorTotal() + 40)) * 100)}%`],
      ['拾取', `×${pickupMul.toFixed(2)}`],
      ['暴击', `${Math.round(critChance() * 100)}%`, `暴击率上限 ${Math.round(CRIT_CAP * 100)}%`],
      ['多重', `+${P.mods.extraShots || 0}`, `上限 +${MOD_CAP.extraShots}`],
      ['弹射', `${P.mods.bounce || 0}`, `上限 ${MOD_CAP.bounce} 次`],
      ['贯通', `+${P.mods.pierceBonus || 0}`, `上限 +${MOD_CAP.pierceBonus}`],
      ['反弹', `${Math.round((P.mods.reflect || 0) * MOD_PER.reflect * 100)}%`, `上限 ${Math.round(MOD_CAP.reflect * MOD_PER.reflect * 100)}%`],
      ['吸血', `${(P.mods.lifesteal || 0) * Math.round(MOD_PER.lifesteal * 100)}%`, `上限 ${Math.round(MOD_CAP.lifesteal * MOD_PER.lifesteal * 100)}%`],
      ['生命上限', `+${(P.mods.maxHpBonus || 0) * Math.round(MOD_PER.maxHpBonus * 100)}%`, `上限 +${Math.round(MOD_CAP.maxHpBonus * MOD_PER.maxHpBonus * 100)}%`],
    ];
    statsEl.innerHTML = stats.map(([k, v, tip]) => `<div class="sstat"${tip ? ` title="${tip}"` : ''}><span>${k}</span><b>${v}</b></div>`).join('');
  }
  const synEl = dom.shopSynergy;
  if (synEl) {
    synEl.innerHTML = synergyCache.active.map(a => {
      const tierTxt = a.tier >= 5 ? '满阶' : a.tier >= 4 ? '四阶' : a.tier >= 3 ? '进阶' : '已激活';
      const bt = bonusText(a.activeBonus);
      return `<div class="synergy-badge" style="border-color:${hexA(a.color, 0.5)};color:${a.color}" title="${a.name} ×${a.count} · ${bt}（${tierTxt}）">
        <span class="sc">${a.icon}</span>${a.name} ×${a.count}<span class="sn">${tierTxt}</span>
      </div>`;
    }).join('');
  }
}

function buyShopItem(idx) {
  if (state !== 'shop') return false;
  const it = shopItems[idx];
  if (!it) return false;
  syncShopItems(); // 以当前武器栏/等级为准同步价格与可售状态
  if (it.sold || it.unavailable || (it.maxBuy && it.bought >= it.maxBuy)) return false;
  if (coins < it.price) return false;
  if (it.kind === 'weapon' && it.merge) {
    // 同名合成：买副本 → 已拥有武器 Lv.L → Lv.L+1（Lv.6 封顶）；paid 累加用于出售返还
    const w = P.weapons[it.key];
    if (!w || w.level >= 6) return false;
    coins -= it.price;
    const prevLv = w.level;
    w.level++;
    w.paid = (w.paid || 0) + it.price;
    it.bought = (it.bought || 0) + 1;
    if (it.maxBuy && it.bought >= it.maxBuy) { it.sold = true; it.unavailable = '已购买'; }
    shopBoughtMerge.add(it.key); // 本店该武器合成已买：刷新不再出现（下一家新商店重置）
    afterWeaponLevelUp(it.key, prevLv); // 传说武器升到 Lv.6 → 弹出满级觉醒说明
    SFX.pickup();
  } else if (it.kind === 'weapon') {
    // 新武器：槽未满直接入手；槽满（wave ≥ REPLACE_MIN_WAVE 且新武器为史诗/传说）时替换掉级别更低的弱武器，旧武器按 50% 返还
    const ownedCount = Object.keys(P.weapons).length;
    let rk = null, refund = 0;
    if (ownedCount >= MAX_WEAPONS) {
      rk = it.replaceKey || ((wave >= REPLACE_MIN_WAVE && weaponTier(WEAPONS[it.key]) >= 3) ? findReplaceTarget(it.key) : null);
      if (!rk || !P.weapons[rk]) return false;
      const rw = P.weapons[rk];
      refund = Math.round((rw.paid || weaponPrice(rk, wave, rw.level)) * 0.5);
    }
    coins -= it.price;
    if (rk) { removeWeapon(rk); coins += refund; it.replaced = rk; }
    P.weapons[it.key] = { level: 1, cd: 0, paid: it.price };
    it.bought = 1;
    it.sold = true;
    SFX.pickup();
  } else {
    // 强化补给 / 特殊技能：本店每种限购 1 次（买过即记入 shopBoughtIds，本店刷新也不再出现）；
    // 进入下一波的新商店后重置，可再买 1 层（受上限/封顶约束）
    coins -= it.price;
    it.apply();
    it.bought = (it.bought || 0) + 1;
    if (it.id) shopBoughtIds.add(it.id);
    if (it.maxBuy && it.bought >= it.maxBuy) { it.sold = true; it.unavailable = '已购买'; }
    SFX.pickup();
  }
  refreshSynergy();
  updateWeaponList();
  updateHUD();
  renderShop(); // 立即刷新：武器栏 / 商店（合成卡按新等级改价改标签）/ 羁绊 / 金币
  return true;
}

// 移除一把已拥有武器（并清理其环绕精灵）；出售 / 被替换 / 重开共用
function removeWeapon(key) {
  if (!P.weapons[key]) return false;
  delete P.weapons[key];
  const arr = orbitByWeapon[key];
  if (arr) {
    for (const sp of arr) {
      if (sp && !sp.destroyed) { if (sp.parent) sp.parent.removeChild(sp); sp.destroy(); }
    }
    delete orbitByWeapon[key];
  }
  // 传说觉醒常驻视觉（熔岩圈等）随武器移除一并清理
  const g = awakenFx[key];
  if (g && !g.destroyed) { if (g.parent) g.parent.removeChild(g); g.destroy(); }
  delete awakenFx[key];
  // 炮台 / 漩涡随武器移除一并清理
  const arrT = turrets[key];
  if (arrT) {
    for (const t of arrT) if (t.g && !t.g.destroyed) { if (t.g.parent) t.g.parent.removeChild(t.g); t.g.destroy(); }
    delete turrets[key];
  }
  for (let i = vortices.length - 1; i >= 0; i--) {
    if (vortices[i].key !== key) continue;
    const vg = vortices[i].g;
    if (vg && !vg.destroyed) { if (vg.parent) vg.parent.removeChild(vg); vg.destroy(); }
    vortices.splice(i, 1);
  }
  return true;
}

// 出售已拥有武器：返还 50% 金币（至少保留 1 把）
function sellWeapon(key) {
  if (state !== 'shop') return false;
  const w = P.weapons[key];
  if (!w) return false;
  if (Object.keys(P.weapons).length <= 1) return false;
  const paidPrice = w.paid || weaponPrice(key, wave, Math.min(6, w.level));
  const refund = Math.round(paidPrice * 0.5);
  coins += refund;
  removeWeapon(key);
  SFX.pickup();
  refreshSynergy();
  updateWeaponList();
  updateHUD();
  renderShop();
  return refund;
}

function closeShop() {
  if (state !== 'shop') return;
  dom.shop.style.display = 'none';
  state = 'playing';
  nextWave();
  updateHUD();
}

// ---------- 暂停 / 回主菜单 ----------
function pauseGame() {
  if (state !== 'playing') return;
  state = 'paused';
  keys = {};
  touchActive = false; touchVec.x = 0; touchVec.y = 0;
  // 释放焦点：避免暂停按钮仍持有焦点时用 Space/Enter 恢复又触发一次 click
  if (document.activeElement && document.activeElement.blur && document.activeElement !== document.body) document.activeElement.blur();
  renderFusionGraph(); // 暂停时刷新「武器融合图」（已解锁图鉴 + 当前拥有的传说组合）
  dom.pause.style.display = 'flex';
  stopBGM();
}
function resumeGame() {
  if (state !== 'paused') return;
  state = 'playing';
  keys = {};
  if (document.activeElement && document.activeElement.blur && document.activeElement !== document.body) document.activeElement.blur();
  dom.pause.style.display = 'none';
  startBGM();
}
function quitToMenu() {
  dom.pause.style.display = 'none';
  dom.gameover.style.display = 'none';
  if (dom.victory) dom.victory.style.display = 'none';
  const ru = $('#reunion'); if (ru) ru.classList.remove('show');
  hideAwakenNotice();
  clearFeatureMap(); // 关闭特色地图（隐藏沙暴遮罩）
  dom.revive.style.display = 'none';
  showHud(false);
  dom.shop.style.display = 'none';
  dom.levelup.style.display = 'none';
  dom.select.style.display = 'none';
  state = 'menu';
  stopBGM();
  cleanupWorld();
  if (wave > bestWave) { bestWave = wave; saveBest(); }
  updateBestRecord();
  dom.menu.style.display = 'flex';
}

// ---------- 结束 / 诗句复活 ----------
// 死亡 → 若还有复活机会则进入「诗句挑战」，否则直接结算
function gameOver() {
  if (state !== 'playing') return;
  state = 'dying';
  SFX.gameover();
  stopBGM();
  playFx('boom', P.x, P.y);
  if (!reduceMotion) shake = 20;
  if (playerSprite) playerSprite.visible = false;
  if (wave > bestWave) { bestWave = wave; saveBest(); }
  showHud(false);
  setTimeout(() => {
    if (state !== 'dying') return;
    if (revivesLeft > 0) openReviveChallenge();
    else showGameOverPanel();
  }, 700);
}

// 结算面板（挑战失败 / 用完复活机会 / 放弃复活）
function showGameOverPanel(reason = '') {
  state = 'gameover';
  dom.revive.style.display = 'none';
  // 死亡面板显示本局所选角色的立绘（不再固定为默认奶龙图）
  const goImg = dom.gameover.querySelector('.dino-img');
  if (goImg) { goImg.src = `./assets/characters/${selectedChar.id}.png`; goImg.alt = selectedChar.name; }
  $('#go-title').textContent = `${heroName} 倒下了`;
  dom.goStats.innerHTML = `
    <div><span>存活波数</span><b>${wave}</b></div>
    <div><span>击杀数</span><b>${kills}</b></div>
    <div><span>等级</span><b>${P.level}</b></div>
    <div><span>存活时间</span><b>${Math.floor(elapsed / 60)}:${String(Math.floor(elapsed % 60)).padStart(2, '0')}</b></div>
    <div style="grid-column:1/-1"><span>最高纪录</span><b>第 ${bestWave} 波</b></div>`;
  const tip = $('#go-tip');
  if (tip) {
    tip.textContent = reason || (revivesLeft > 0 ? '复活机会已用完' : '');
    tip.style.display = reason || revivesLeft > 0 ? 'block' : 'none';
  }
  dom.gameover.style.display = 'flex';
}

// ---------- 有限模式通关：解锁新角色 + 奶氏家族团圆动画 ----------
let reunionPending = false; // 奶霸通关：先播团圆动画，结束后再显示通关面板
let victoryUnlockMsg = '';  // 本次通关的解锁提示（写入 #vic-unlock）
// 任一奶龙通关有限模式 → 解锁奶霸；奶霸通关 → 解锁奶凰（并触发团圆动画）
function handleLimitedVictory() {
  const id = selectedChar.id;
  victoryUnlockMsg = '';
  reunionPending = false;
  const SIDE_NAME = { frog: '奶蛙', frogkid: '小奶蛙', egg: '奶蛋', mouse: '奶团' };
  const msgs = [];
  if (id === 'boss') {
    const isNew = unlockChar('phoenix');
    // 解锁剧情（团圆动画 + 解锁提示）只在首次解锁奶凰时播放；已解锁后奶霸再次通关直接进普通通关面板
    if (isNew) {
      msgs.push('🔓 解锁新角色：<b>奶凰</b>（奶氏家族主母）');
      reunionPending = true;
    }
  } else if (id !== 'phoenix') {
    if (unlockChar('boss')) msgs.push('🔓 解锁新角色：<b>奶霸</b>（奶氏家族掌门人）');
    // 普通奶龙通关：结算旁亲解锁（奶团需通关；其余按已累计进度达标）
    const newly = checkSideUnlocks({ cleared: true });
    for (const sid of newly) msgs.push(`🔓 解锁旁亲：<b>${SIDE_NAME[sid] || sid}</b>`);
  }
  victoryUnlockMsg = msgs.join('<br>');
}
function showReunion() {
  const el = $('#reunion');
  if (!el) { showVictoryPanel(); return; }
  showHud(false);
  dom.revive.style.display = 'none';
  dom.victory.style.display = 'none';
  el.classList.add('show');
  const btn = $('#btn-reunion-continue');
  if (btn) { try { btn.focus(); } catch (e) { /* ignore */ } }
}
function closeReunion() {
  const el = $('#reunion');
  if (el) el.classList.remove('show');
  reunionPending = false;
  showVictoryPanel();
}

// 有限模式通关面板：第 20 波击败死神后展示
function showVictoryPanel() {
  if (dom.victory && dom.victory.style.display === 'flex') return;
  state = 'victory';
  SFX.wave();
  stopBGM();
  if (playerSprite) playerSprite.visible = true;
  showHud(false);
  dom.revive.style.display = 'none';
  dom.gameover.style.display = 'none';
  dom.shop.style.display = 'none';
  $('#vic-title').textContent = `🏆 ${heroName} 击败死神，通关！`;
  const vicImg = dom.victory?.querySelector('.dino-img');
  if (vicImg) { vicImg.src = `./assets/characters/${selectedChar.id}.png`; vicImg.alt = selectedChar.name; }
  const ul = $('#vic-unlock');
  if (ul) { ul.innerHTML = victoryUnlockMsg || ''; ul.classList.toggle('show', !!victoryUnlockMsg); }
  $('#vic-stats').innerHTML = `
    <div><span>通关波数</span><b>${LIMITED_WAVES}</b></div>
    <div><span>击杀数</span><b>${kills}</b></div>
    <div><span>等级</span><b>${P.level}</b></div>
    <div><span>用时</span><b>${Math.floor(elapsed / 60)}:${String(Math.floor(elapsed % 60)).padStart(2, '0')}</b></div>
    <div style="grid-column:1/-1"><span>模式</span><b>有限 · ${LIMITED_WAVES} 波</b></div>`;
  if (dom.victory) dom.victory.style.display = 'flex';
}

// ---------- 诗句挑战 ----------
function openReviveChallenge() {
  state = 'revive';
  reviveWrong = 0;
  reviveTime = REVIVE_TIME_LIMIT;
  reviveRerollLeft = 1;
  reviveResolved = false;
  newReviveQuiz();
  dom.revive.style.display = 'flex';
  renderReviveChallenge();
  SFX.levelup();
}

// 只负责出题与记录标题（P0-4）：倒计时/容错/resolved 的重置只在 openReviveChallenge 首次开启时进行。
// 「换一首」调用本函数换题，必须保留剩余时间与已错次数，否则换题严格优于继续答题、且可错 2 次后换题排除全部选项。
function newReviveQuiz() {
  reviveQuiz = makeQuiz(() => rnd('quiz'), reviveLastTitle);
  if (reviveQuiz) reviveLastTitle = reviveQuiz.poem.t;
}

function renderReviveChallenge() {
  if (!reviveQuiz) return;
  const q = reviveQuiz;
  $('#rv-left').textContent = String(revivesLeft);
  const rw = $('#rv-reward');
  if (rw) rw.textContent = `答对后回复 ${Math.round(REVIVE_HP_RATIO * 100)}% 生命 · ${REVIVE_INVULN} 秒无敌`;
  $('#rv-dir').textContent = `请接${q.ask}`;
  $('#rv-line').textContent = q.given;
  $('#rv-title').textContent = `${q.poem.d}·${q.poem.a}`;
  $('#rv-bar').style.width = `${Math.max(0, Math.min(100, (reviveTime / REVIVE_TIME_LIMIT) * 100))}%`;
  $('#btn-rv-reroll').disabled = reviveRerollLeft <= 0;
  // 换题后反映真实容错状态（P0-4）：已错次数保留，不显示成"满血"默认提示；进度条沿用保留的 reviveTime
  const tip = $('#rv-hint');
  if (tip) tip.textContent = reviveWrong > 0
    ? `已错 ${reviveWrong} 次（还可错 ${REVIVE_MAX_WRONG - reviveWrong} 次）· 换题不重置 · 点击正确的一句`
    : '点击正确的一句 · 或按 1 / 2 / 3 / 4';
  const box = $('#rv-options');
  box.innerHTML = q.options.map((text, i) =>
    `<button class="rv-opt" type="button" data-i="${i}"><span class="rv-k">${i + 1}</span><span class="rv-tx">${text}</span></button>`
  ).join('');
  for (const btn of box.querySelectorAll('.rv-opt')) {
    btn.addEventListener('click', () => answerRevive(+btn.dataset.i));
  }
}

function updateReviveTimer(dt) {
  if (state !== 'revive' || reviveResolved) return;
  reviveTime -= dt;
  const bar = $('#rv-bar');
  if (bar) bar.style.width = `${Math.max(0, Math.min(100, (reviveTime / REVIVE_TIME_LIMIT) * 100))}%`;
  if (reviveTime <= 0) failRevive('时间到，挑战失败');
}

// 选答案：答对 → 揭晓全诗后复活；答错 → 标记该项并扣一次机会
function answerRevive(idx) {
  if (state !== 'revive' || !reviveQuiz || reviveResolved) return false;
  const q = reviveQuiz;
  if (!Number.isInteger(idx) || idx < 0 || idx >= q.options.length) return false;
  if (idx === q.answerIndex) { revealAnswer(q, idx); return true; }
  reviveWrong++;
  const btn = document.querySelector(`#rv-options .rv-opt[data-i="${idx}"]`);
  if (btn) { btn.classList.add('wrong'); btn.disabled = true; }
  SFX.hurt();
  if (reviveWrong >= REVIVE_MAX_WRONG) failRevive('答错太多，挑战失败');
  else {
    const tip = $('#rv-hint');
    if (tip) tip.textContent = `答错了（还可错 ${REVIVE_MAX_WRONG - reviveWrong} 次）· 再选一次`;
  }
  return false;
}

// 答对：先揭晓全诗，1 秒后再复活
function revealAnswer(q, idx) {
  reviveResolved = true;
  const btn = document.querySelector(`#rv-options .rv-opt[data-i="${idx}"]`);
  if (btn) { btn.classList.add('right'); btn.disabled = true; }
  for (const b of document.querySelectorAll('#rv-options .rv-opt')) b.disabled = true;
  const dir = $('#rv-dir');
  if (dir) dir.textContent = '答对了！';
  const tip = $('#rv-hint');
  if (tip) tip.textContent = `《${q.poem.t}》·${q.poem.a}：${q.poem.u}，${q.poem.l}`;
  const bar = $('#rv-bar');
  if (bar) bar.style.width = '100%';
  SFX.levelup();
  setTimeout(() => { if (state === 'revive') succeedRevive(); }, 1000);
}

// 换一首：重新出题（次数有限）
function rerollRevive() {
  if (state !== 'revive' || reviveRerollLeft <= 0 || reviveResolved) return false;
  reviveRerollLeft--;
  newReviveQuiz();
  renderReviveChallenge();
  return true;
}

// 答对：原地复活
function succeedRevive() {
  if (state !== 'revive') return;
  const q = reviveQuiz;
  revivesLeft--;
  state = 'playing';
  dom.revive.style.display = 'none';
  showHud(true);
  P.hp = Math.max(1, Math.round(maxHpTotal() * REVIVE_HP_RATIO));
  P.invuln = REVIVE_INVULN;
  P.hitSquash = 0;
  if (playerSprite) { playerSprite.visible = true; playerSprite.alpha = 1; }
  // 复活冲击波：清掉身边的普通敌人，避免复活即被打死（P0-3）
  // Boss 不参与清场：否则送死→对诗复活即可秒掉 Boss 并置 waveTimer=waveDuration 白嫖整场 Boss 战。
  playFx('star', P.x, P.y, { scale: 1.6, tint: 0xffe066 });
  for (const e of enemies) {
    if (e.dead || e.bossLike) continue;
    if (dist2(P.x, P.y, e.x, e.y) < REVIVE_CLEAR_R * REVIVE_CLEAR_R) damageEnemy(e, 1e9, e.x, e.y);
  }
  updateHUD();
  startBGM();
  showBanner(`📜 复活成功！${q.poem.t}·${q.poem.a}`);
  SFX.levelup();
}

// 挑战失败
function failRevive(reason = '挑战失败') {
  if (state !== 'revive') return;
  const q = reviveQuiz;
  reviveResolved = true;
  state = 'gameover';
  dom.revive.style.display = 'none';
  const suffix = q ? `（正确答案：${q.answer} · 《${q.poem.t}》）` : '';
  showGameOverPanel(reason + suffix);
}

// 放弃复活：直接结算
function giveUpRevive() {
  if (state !== 'revive') return;
  reviveResolved = true;
  state = 'gameover';
  dom.revive.style.display = 'none';
  showGameOverPanel('放弃了复活机会');
}

// ---------- 相机 ----------
function updateCamera(dt) {
  // 地图小于屏幕时（超宽屏 / 小地图）居中显示，避免世界贴边留出一侧空白
  const sw = app.screen.width, sh = app.screen.height;
  const tx = WORLD_W <= sw ? (WORLD_W - sw) / 2 : clamp(P.x - sw / 2, 0, WORLD_W - sw);
  const ty = WORLD_H <= sh ? (WORLD_H - sh) / 2 : clamp(P.y - sh / 2, 0, WORLD_H - sh);
  camX += (tx - camX) * Math.min(1, dt * 6);
  camY += (ty - camY) * Math.min(1, dt * 6);
  // 屏幕抖动已按需求取消：不再对镜头施加晃动偏移（shake 变量保留仅做衰减占位）
  if (shake > 0) shake = Math.max(0, shake - dt * 40);
  world.position.set(-camX, -camY);
}

// ---------- HUD（缓存节点，值变才写；约 6–7Hz 刷新；血条用 transform:scaleX） ----------
const hudCache = {};
function setTextCached(el, key, val) {
  if (!el) return;
  if (hudCache[key] !== val) { hudCache[key] = val; el.textContent = val; }
}
function updateHUD() {
  const mhp = maxHpTotal();
  const hpPct = clamp(P.hp / mhp, 0, 1);
  const hpKey = hpPct.toFixed(3);
  if (hudCache.hpPct !== hpKey) {
    hudCache.hpPct = hpKey;
    dom.hpFill.style.transform = `scaleX(${hpKey})`;
    const col = hpPct > 0.5 ? 'linear-gradient(90deg,#22c55e,#4ade80)'
              : hpPct > 0.25 ? 'linear-gradient(90deg,#f59e0b,#fbbf24)'
              : 'linear-gradient(90deg,#dc2626,#f87171)';
    if (hudCache.hpCol !== col) { hudCache.hpCol = col; dom.hpFill.style.background = col; }
    const low = hpPct < 0.25;
    if (hudCache.low !== low) {
      hudCache.low = low;
      if (dom.hpWrap) dom.hpWrap.classList.toggle('low', low);
    }
  }
  setTextCached(dom.hpText, 'hpText', `${Math.ceil(Math.max(0, P.hp))} / ${mhp}`);
  const xpKey = clamp(P.xp / P.xpNext, 0, 1).toFixed(3);
  if (hudCache.xpPct !== xpKey) {
    hudCache.xpPct = xpKey;
    dom.xpFill.style.transform = `scaleX(${xpKey})`;
  }
  setTextCached(dom.lvText, 'lv', 'Lv.' + P.level);
  setTextCached(dom.waveText, 'wave', gameMode === 'limited' ? `第 ${wave}/${LIMITED_WAVES} 波` : '第 ' + wave + ' 波');
  const modId = waveMod ? waveMod.id : '';
  if (hudCache.waveMod !== modId) {
    hudCache.waveMod = modId;
    if (dom.waveMod) {
      dom.waveMod.style.display = waveMod ? '' : 'none';
      dom.waveMod.textContent = waveMod ? `${waveMod.icon} ${waveMod.name}` : '';
      dom.waveMod.title = waveMod ? `波次变异 · ${waveMod.name}：${waveMod.desc}` : '';
      if (waveMod) { dom.waveMod.style.color = waveMod.color; dom.waveMod.style.borderColor = waveMod.color; }
    }
  }
  // 血月狂怒（第 15 波起）HUD 标记
  const surKey = isSurgeWave(wave) ? 'S' + wave : '';
  if (hudCache.surge !== surKey) {
    hudCache.surge = surKey;
    if (dom.surgeChip) {
      const on = !!surKey;
      dom.surgeChip.style.display = on ? '' : 'none';
      if (on) {
        dom.surgeChip.textContent = '🌑 血月狂怒';
        dom.surgeChip.style.color = '#ff7a5c';
        dom.surgeChip.style.borderColor = '#ff4d2e';
        dom.surgeChip.style.boxShadow = '0 0 10px rgba(255,77,46,.45)';
        dom.surgeChip.title = `血月狂怒（第 ${SURGE_WAVE} 波起）· 怪物血量 ×${surgeHpMul(wave).toFixed(2)}、攻击 ×${surgeDmgMul(wave).toFixed(2)}；全员掌握狂怒技能、Boss 二阶段、死亡爆裂`;
      }
    }
  }
  // 特色地图（后期天气/地形）HUD 标记
  const featKey = featureMap ? featureMap.theme + ':' + featureMap.id : '';
  if (hudCache.feature !== featKey) {
    hudCache.feature = featKey;
    if (dom.featureChip) {
      const on = !!featureMap;
      dom.featureChip.style.display = on ? '' : 'none';
      if (on) {
        dom.featureChip.textContent = `${featureMap.emoji} ${featureMap.name}`;
        dom.featureChip.style.color = featureMap.color;
        dom.featureChip.style.borderColor = featureMap.color;
        dom.featureChip.style.boxShadow = `0 0 10px ${featureMap.color}66`;
        dom.featureChip.title = `特色地图 · ${THEMES[featureMap.theme]?.name || ''}：${featureMap.desc}`;
      }
    }
  }
  setTextCached(dom.killText, 'kills', '击杀 ' + kills);
  setTextCached(dom.coinText, 'coins', '💎 ' + coins);
  setTextCached(dom.timeText, 'time', formatTime(elapsed));
  const secs = Math.max(0, Math.ceil(waveDuration - waveTimer));
  setTextCached(dom.waveTimer, 'waveTimer', '下一波 ' + secs + 's');
}
function formatTime(s) {
  return Math.floor(s / 60) + ':' + String(Math.floor(s % 60)).padStart(2, '0');
}
// 十六进制颜色 + 透明度 → rgba()（用于武器槽描边/羁绊徽章的半透明色边）
function hexA(hex, a) {
  const h = String(hex || '#9fb3c8').replace('#', '');
  const full = h.length === 3 ? h.split('').map(c => c + c).join('') : h;
  const n = parseInt(full, 16);
  if (!Number.isFinite(n)) return `rgba(159,179,200,${a})`;
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

function updateWeaponList() {
  const entries = [];
  for (const k in P.weapons) {
    const w = P.weapons[k];
    const d = WEAPONS[k];
    if (!d) continue;
    const c = CATEGORIES[d.cat] || { icon: '❔', name: '未知', color: '#9fb3c8' };
    const tier = weaponTier(d), T = TIERS[tier];
    // 图标槽样式：不写全名/大胶囊，完整信息放 title / aria-label 提示
    const tip = `${d.name} · ${T.name}${tierStars(tier)}${d.fusion ? ' · 融合神兵' : ''} · ${c.name} · Lv.${w.level} · 射程 ${Math.round(weaponRange(d))}px · ${d.desc}｜同类${activeCatBonusText(d.cat)}`;
    entries.push(`<div class="wslot tier-${tier}${d.fusion ? ' fusion-slot' : ''}" data-key="${k}" data-tier="${tier}" style="--c:${c.color};--tb:${T.color};--tg:${hexA(T.color, 0.6)}" title="${tip}" aria-label="${tip}">
      <span class="wslot-tier">${tierStars(tier)}</span>
      <span class="wslot-icon">${d.icon}</span>
      <span class="wslot-lv">${w.level}</span>
    </div>`);
  }
  const used = entries.length;
  for (let i = used; i < MAX_WEAPONS; i++) {
    entries.push('<div class="wslot empty" aria-hidden="true"><span class="wslot-icon">＋</span></div>');
  }
  if (dom.weaponList) dom.weaponList.innerHTML = entries.join('');
}

function renderSynergyHUD() {
  const el = dom.synergyList || $('#synergy-list');
  if (!el) return;
  el.innerHTML = synergyCache.active.map(a => {
    const tierTxt = a.tier >= 5 ? '满阶' : a.tier >= 4 ? '四阶' : a.tier >= 3 ? '进阶' : '已激活';
    const bt = bonusText(a.activeBonus);
    return `<div class="synergy-badge" style="border-color:${hexA(a.color, 0.5)};color:${a.color}" title="${a.name} ×${a.count} · ${bt}（${tierTxt}）">
      <span class="sc">${a.icon}</span>${a.name} ×${a.count}<span class="sn">${tierTxt}</span>
    </div>`;
  }).join('');
}

boot().catch(err => {
  console.error(err);
  $('#loading').innerHTML = `<div style="color:#ff6b6b;font-size:18px">加载失败：${err.message}</div>
    <div class="hint">请用本地服务器打开（不能直接双击 html）</div>`;
});
