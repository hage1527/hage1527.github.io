// 实体绘制与数据：奶龙、敌人、投射物。
// 奶龙主角用透明 PNG 立绘（九宫格抠图），其余为 PixiJS Graphics 代码绘制。
// 敌人统一深棕描边（2.5px）+ 顶部白色高光 + 底部椭圆影；配色取色弱安全色。
import { Container, Graphics, Sprite, AnimatedSprite } from 'pixi.js';

// 由 game.js 注入种子化随机源（视觉流），保证同一 seed 下礼物配色也可复现；未注入时回退原生随机
let entityRnd = Math.random;
export function setEntityRnd(fn) { entityRnd = typeof fn === 'function' ? fn : Math.random; }

// ---------- 奶龙主角（PNG 立绘） ----------
// texture: game.js 加载好的角色纹理；传入即显示对应奶龙。
export function makeNailong(texture, sizeMul = 1) {
  const c = new Container();
  const shadow = new Graphics().ellipse(0, 20, 17, 7).fill({ color: 0x000000, alpha: 0.28 });
  const body = new Container();
  if (texture) {
    const sp = new Sprite(texture);
    sp.anchor.set(0.5, 0.88);                  // 脚底锚点
    // 统一显示高度约 78px，再乘角色专属系数（按主体核心尺寸校准，保证各奶龙视觉大小一致）
    const scale = (78 / texture.height) * sizeMul;
    sp.scale.set(scale);
    shadow.scale.set(sizeMul);
    body.addChild(sp);
    body.__sprite = sp;
  } else {
    // 兜底简版（纹理加载失败时）
    const g = new Graphics();
    g.ellipse(0, 2, 17, 16).fill(0xffe08a);
    g.ellipse(0, 0, 20, 21).fill(0xffd21f).stroke({ width: 2.5, color: 0xd9a400 });
    g.circle(0, -16, 17).fill(0xffdc3d).stroke({ width: 2.5, color: 0xd9a400 });
    g.ellipse(-7, -18, 3.6, 4.6).fill(0x2a2211);
    g.ellipse(7, -18, 3.6, 4.6).fill(0x2a2211);
    body.addChild(g);
  }
  c.addChild(shadow, body);
  c.body = body;
  return c;
}

// ---------- 敌人 ----------
// 色弱安全配色：蓝（史莱姆）/ 橙（蝙蝠）/ 灰（石头怪）/ 朱红（Boss），明度也拉开差异。
export const ENEMY_TYPES = {
  slime:  { color: 0x56b4e9, dark: 0x1f6f9e, hp: 24, speed: 84,  dmg: 8,  xp: 3, r: 15, name: '史莱姆' },
  bat:    { color: 0xe69f00, dark: 0x8a5a00, hp: 16, speed: 132, dmg: 7,  xp: 4, r: 13, name: '小蝙蝠' },
  rock:   { color: 0xb0a08c, dark: 0x6d6152, hp: 70, speed: 60,  dmg: 14, xp: 8, r: 20, name: '石头怪' },
  boss:   { color: 0xd55e00, dark: 0x7a2e00, hp: 780, speed: 100, dmg: 26, xp: 48, r: 38, name: '暴走火龙' },
  // 大关卡专属小 Boss：三种完全不同的轮廓/配色，不再长得和精英怪一样
  miniLava:   { color: 0xd94a2b, dark: 0x7a1d0b, hp: 880, speed: 74,  dmg: 21, xp: 48, r: 28, name: '熔岩甲虫' },
  miniFrost:  { color: 0x73d7ff, dark: 0x21618c, hp: 1100, speed: 68,  dmg: 23, xp: 56, r: 30, name: '霜骨巫妖' },
  miniShadow: { color: 0x9b6bff, dark: 0x45207f, hp: 1000, speed: 108, dmg: 22, xp: 52, r: 27, name: '暗影蜂后' },
  // 两种模式的终极 Boss
  reaper: { color: 0x2b1b3d, dark: 0x140b20, hp: 2100, speed: 88, dmg: 36, xp: 120, r: 46, name: '死神' },
  // —— 中后期新增普通怪（pixelfx 精灵动画；各有独立攻击方式：远程/跳跃突进/速射/环形弹幕）——
  ghost:     { color: 0xc9d4ff, dark: 0x555b9e, hp: 34, speed: 78,  dmg: 11, xp: 6, r: 16, name: '幽灵' },
  frog:      { color: 0x7fd636, dark: 0x2f5e12, hp: 46, speed: 88,  dmg: 13, xp: 7, r: 16, name: '毒蛙' },
  wisp:      { color: 0x3be0c8, dark: 0x0f5f5e, hp: 22, speed: 138, dmg: 9,  xp: 5, r: 12, name: '鬼火' },
  jellyfish: { color: 0xf25cc1, dark: 0x6b1a55, hp: 64, speed: 58,  dmg: 15, xp: 8, r: 17, name: '水母' },
};

// 大关卡 Boss 类型（击杀后直接结束本波）
export const BOSS_TYPES = new Set(['boss', 'miniLava', 'miniFrost', 'miniShadow', 'reaper']);
export const MINI_BOSSES = ['miniLava', 'miniFrost', 'miniShadow'];
export const GRAND_BOSSES = new Set(['boss', 'reaper']);

const OUTLINE = 0x2b1b0c;   // 统一深棕描边
const OUTLINE_W = 2.5;

// anim：可选 pixelfx 精灵动画定义（{ frames, fps, loop, scale, anchor }，由 game.js loadFX 提供）
// 传入且 type 为 slime/bat 时用 AnimatedSprite 取代 Graphics 手绘；其余类型 / 无动画时仍走手绘。
export function makeEnemy(type, isElite = false, anim = null) {
  const t = ENEMY_TYPES[type];
  const c = new Container();
  const shadow = new Graphics().ellipse(0, t.r * 0.78, t.r * 0.92, t.r * 0.34).fill({ color: 0x000000, alpha: 0.28 });
  const s = isElite ? 1.25 : 1;
  c.scale.set(s);
  c.baseScale = s;

  // —— 精灵动画分支（史莱姆 / 蝙蝠）——
  // 结构保持 [shadow, inner(动画), ring?]：
  //   c.body = inner  —— updateEnemy 每帧「赋值」body.y（浮动），动画在 inner 内部有固定基准 y，不会被吃掉；
  //   c.gfx  = 动画精灵 —— 受击闪烁时改 alpha；
  //   c.scale / c.baseScale 与手绘分支一致（朝向翻转 / 精英 1.25× 照旧）。
  if (anim) {
    const inner = new Container();
    const a = new AnimatedSprite(anim.frames);
    const anc = anim.anchor || [0.5, 0.5];
    a.anchor.set(anc[0], anc[1]);
    a.animationSpeed = anim.fps / 60;
    a.loop = anim.loop !== false;
    a.scale.set(anim.scale || 1);
    if (anim.ground) a.y = t.r * 0.78; // 脚底锚点素材（史莱姆/幽灵/毒蛙/鬼火）：落到阴影中心（阴影 ellipse 也在 y = t.r*0.78）
    a.play();
    inner.addChild(a);
    c.addChild(shadow, inner);
    if (isElite) {
      // 精英（小 Boss）金环标识：独立 Graphics，不随动画位移
      const ring = new Graphics();
      ring.circle(0, 0, t.r + 6).stroke({ width: 2.4, color: 0xffd93d, alpha: 0.85 });
      ring.circle(0, 0, t.r + 10).stroke({ width: 1.4, color: 0xffb347, alpha: 0.45 });
      c.addChild(ring);
    }
    c.gfx = a;
    c.body = inner;
    c.elite = isElite;
    return c;
  }

  const g = new Graphics();

  if (type === 'slime') {
    g.ellipse(0, 0, t.r, t.r * 0.85).fill(t.color).stroke({ width: OUTLINE_W, color: OUTLINE });
    // 顶部高光 + 底影
    g.ellipse(-t.r * 0.28, -t.r * 0.42, t.r * 0.42, t.r * 0.24).fill({ color: 0xffffff, alpha: 0.42 });
    g.ellipse(0, t.r * 0.55, t.r * 0.55, t.r * 0.18).fill({ color: 0x000000, alpha: 0.16 });
    g.circle(-5, -2, 2.6).fill(0x222); g.circle(5, -2, 2.6).fill(0x222);
    g.moveTo(-4, 5).quadraticCurveTo(0, 8, 4, 5).stroke({ width: 1.5, color: OUTLINE });
  } else if (type === 'bat') {
    g.moveTo(0, 0).lineTo(-t.r - 8, -10).lineTo(-t.r, 8).lineTo(-4, 4).fill(t.dark).stroke({ width: OUTLINE_W, color: OUTLINE });
    g.moveTo(0, 0).lineTo(t.r + 8, -10).lineTo(t.r, 8).lineTo(4, 4).fill(t.dark).stroke({ width: OUTLINE_W, color: OUTLINE });
    g.circle(0, 0, t.r * 0.7).fill(t.color).stroke({ width: OUTLINE_W, color: OUTLINE });
    g.moveTo(-5, -8).lineTo(-8, -14).lineTo(-2, -9).fill(t.color).stroke({ width: 1.5, color: OUTLINE });
    g.moveTo(5, -8).lineTo(8, -14).lineTo(2, -9).fill(t.color).stroke({ width: 1.5, color: OUTLINE });
    g.ellipse(-4, -8, 4.5, 2.6).fill({ color: 0xffffff, alpha: 0.4 });
    g.circle(-4, -1, 2.4).fill(0xffffff); g.circle(4, -1, 2.4).fill(0xffffff);
    g.circle(-4, -1, 1.2).fill(0x222); g.circle(4, -1, 1.2).fill(0x222);
  } else if (type === 'rock') {
    g.poly([-t.r, 6, -t.r * 0.8, -t.r * 0.6, 0, -t.r, t.r * 0.8, -t.r * 0.5, t.r, 6, 0, t.r])
      .fill(t.color).stroke({ width: OUTLINE_W, color: OUTLINE });
    g.poly([-8, -6, 2, -10, 8, -2, 0, 4]).fill({ color: 0xffffff, alpha: 0.3 });
    g.ellipse(0, t.r * 0.55, t.r * 0.55, t.r * 0.18).fill({ color: 0x000000, alpha: 0.16 });
    g.rect(-6, -3, 3, 3).fill(0x222); g.rect(3, -3, 3, 3).fill(0x222);
  } else if (type === 'ghost' || type === 'frog' || type === 'wisp' || type === 'jellyfish') {
    // 兜底手绘（精灵素材加载失败时）：圆身 + 眼睛
    g.circle(0, 0, t.r).fill(t.color).stroke({ width: OUTLINE_W, color: OUTLINE });
    g.circle(-t.r * 0.32, -2, 2.4).fill(0x222); g.circle(t.r * 0.32, -2, 2.4).fill(0x222);
  } else if (type === 'boss') {
    g.circle(0, 0, t.r).fill(t.color).stroke({ width: OUTLINE_W, color: OUTLINE });
    g.moveTo(-t.r + 4, -t.r + 6).lineTo(-t.r - 6, -t.r - 10).lineTo(-t.r + 14, -t.r + 2).fill(0xffd42e).stroke({ width: 2, color: OUTLINE });
    g.moveTo(t.r - 4, -t.r + 6).lineTo(t.r + 6, -t.r - 10).lineTo(t.r - 14, -t.r + 2).fill(0xffd42e).stroke({ width: 2, color: OUTLINE });
    g.ellipse(-t.r * 0.32, -t.r * 0.42, t.r * 0.36, t.r * 0.2).fill({ color: 0xffffff, alpha: 0.38 });
    g.ellipse(0, t.r * 0.55, t.r * 0.55, t.r * 0.18).fill({ color: 0x000000, alpha: 0.16 });
    g.ellipse(-12, -6, 6, 8).fill(0xffffff).stroke({ width: 1.5, color: OUTLINE });
    g.ellipse(12, -6, 6, 8).fill(0xffffff).stroke({ width: 1.5, color: OUTLINE });
    g.circle(-11, -4, 3.2).fill(0x111); g.circle(13, -4, 3.2).fill(0x111);
    g.moveTo(-12, 12).lineTo(-6, 20).lineTo(0, 13).lineTo(6, 20).lineTo(12, 12).stroke({ width: 2.5, color: 0xffffff });
    g.circle(0, 4, 5).fill({ color: 0xffc107, alpha: 0.8 });
  } else if (type === 'miniLava') {
    // 熔岩甲虫：低矮硬壳 + 熔岩裂纹 + 双角，和圆滚滚的史莱姆完全不同
    g.ellipse(0, 3, t.r, t.r * 0.76).fill(t.color).stroke({ width: OUTLINE_W, color: OUTLINE });
    g.moveTo(-t.r + 5, -3).quadraticCurveTo(0, -t.r * 0.92, t.r - 5, -3).stroke({ width: 2.4, color: 0x7a1d0b });
    g.moveTo(-t.r + 5, 9).quadraticCurveTo(0, t.r * 0.65, t.r - 5, 9).stroke({ width: 2, color: 0x7a1d0b });
    g.moveTo(-14, -6).lineTo(-6, 2).lineTo(-11, 11).stroke({ width: 2.6, color: 0xffc107 });
    g.moveTo(9, -8).lineTo(4, 3).lineTo(13, 9).stroke({ width: 2.6, color: 0xffc107 });
    g.circle(-16, 8, 3).fill(0xffd93d); g.circle(15, 7, 3).fill(0xffd93d);
    g.circle(0, -17, 10).fill(t.dark).stroke({ width: OUTLINE_W, color: OUTLINE });
    g.moveTo(-8, -23).lineTo(-11, -33).lineTo(-3, -25).fill(0xffd42e).stroke({ width: 1.8, color: OUTLINE });
    g.moveTo(8, -23).lineTo(11, -33).lineTo(3, -25).fill(0xffd42e).stroke({ width: 1.8, color: OUTLINE });
    g.circle(-4, -18, 2.6).fill(0xfff3b0); g.circle(4, -18, 2.6).fill(0xfff3b0);
    for (let i = -1; i <= 1; i++) {
      g.moveTo(i * 11 - 4, 18).lineTo(i * 11 - 9, 27).stroke({ width: 2.2, color: OUTLINE });
      g.moveTo(i * 11 + 4, 18).lineTo(i * 11 + 9, 27).stroke({ width: 2.2, color: OUTLINE });
    }
  } else if (type === 'miniFrost') {
    // 霜骨巫妖：尖顶兜帽 + 冰晶法杖 + 浮空长袍，冷蓝配色
    g.poly([-t.r + 4, t.r + 4, -16, -8, -10, -22, 0, -28, 10, -22, 16, -8, t.r - 4, t.r + 4, 8, t.r - 2, 0, t.r + 8, -8, t.r - 2])
      .fill(0x2f6f9e).stroke({ width: OUTLINE_W, color: OUTLINE });
    g.poly([-9, -10, 0, -26, 9, -10, 0, -4]).fill(t.color).stroke({ width: 1.8, color: OUTLINE });
    g.ellipse(0, -17, 12, 13).fill(0x123047).stroke({ width: OUTLINE_W, color: OUTLINE });
    g.circle(-4.5, -18, 3.2).fill(0xd8fbff); g.circle(4.5, -18, 3.2).fill(0xd8fbff);
    g.poly([0, -36, -5, -27, 0, -22, 5, -27]).fill(0xbdf1ff).stroke({ width: 1.6, color: OUTLINE });
    g.moveTo(20, -30).lineTo(22, 24).stroke({ width: 3.2, color: 0x8a5a2b });
    g.poly([22, -36, 15, -26, 22, -18, 29, -26]).fill(0x9fe8ff).stroke({ width: 2, color: OUTLINE });
    g.moveTo(-19, 2).lineTo(-26, -4).stroke({ width: 2, color: 0xbdf1ff });
    g.moveTo(13, 12).lineTo(20, 8).stroke({ width: 2, color: 0xbdf1ff });
  } else if (type === 'miniShadow') {
    // 暗影蜂后：透明双翼 + 条纹腹部 + 螫针，飞行轮廓
    g.ellipse(-19, -12, 17, 10).fill({ color: 0xc9a8ff, alpha: 0.45 }).stroke({ width: 1.8, color: 0x6b3fb0 });
    g.ellipse(19, -12, 17, 10).fill({ color: 0xc9a8ff, alpha: 0.45 }).stroke({ width: 1.8, color: 0x6b3fb0 });
    g.ellipse(0, 7, 16, 18).fill(t.color).stroke({ width: OUTLINE_W, color: OUTLINE });
    g.moveTo(-14, 2).lineTo(14, 2).stroke({ width: 3, color: t.dark });
    g.moveTo(-13, 11).lineTo(13, 11).stroke({ width: 3, color: t.dark });
    g.circle(0, -10, 11).fill(t.dark).stroke({ width: OUTLINE_W, color: OUTLINE });
    g.circle(0, -20, 8).fill(t.color).stroke({ width: 1.8, color: OUTLINE });
    g.circle(-3.5, -21, 2.4).fill(0xfff3b0); g.circle(3.5, -21, 2.4).fill(0xfff3b0);
    g.moveTo(-4, -27).lineTo(-9, -36).stroke({ width: 1.8, color: OUTLINE });
    g.moveTo(4, -27).lineTo(9, -36).stroke({ width: 1.8, color: OUTLINE });
    g.circle(-9, -36, 2).fill(0xffd93d); g.circle(9, -36, 2).fill(0xffd93d);
    g.poly([-5, 22, 5, 22, 0, 34]).fill(0xffd93d).stroke({ width: 1.8, color: OUTLINE });
  } else if (type === 'reaper') {
    // 死神：兜帽长袍 + 发光双眼 + 巨大镰刀，终极 Boss 的剪影一眼可辨
    g.circle(0, 0, t.r + 8).stroke({ width: 2.4, color: 0x9b6bff, alpha: 0.5 });
    g.poly([-30, 40, -23, -6, -13, -29, 0, -38, 13, -29, 23, -6, 30, 40, 13, 30, 0, 40, -13, 30])
      .fill(t.color).stroke({ width: OUTLINE_W, color: OUTLINE });
    g.ellipse(0, -19, 15, 17).fill(0x3a2450).stroke({ width: 2, color: OUTLINE });
    g.ellipse(0, -18, 10.5, 12).fill(0x0b0612);
    g.circle(-5, -19, 3.4).fill(0x9dff6b); g.circle(5, -19, 3.4).fill(0x9dff6b);
    g.moveTo(-6, -8).lineTo(0, -3).lineTo(6, -8).stroke({ width: 2, color: 0x9dff6b, alpha: 0.8 });
    g.circle(0, 9, 6).fill(0xe8e3f5).stroke({ width: 1.6, color: OUTLINE });
    g.circle(-2, 8, 1.6).fill(0x2b1b3d); g.circle(2, 8, 1.6).fill(0x2b1b3d);
    g.moveTo(19, -33).lineTo(30, 36).stroke({ width: 4.5, color: 0x6b4a2a });
    g.moveTo(12, -33).quadraticCurveTo(31, -50, 50, -25).quadraticCurveTo(32, -34, 12, -33)
      .fill({ color: 0xdfe8ff, alpha: 0.92 }).stroke({ width: 2, color: OUTLINE });
  }

  // 精英（小 Boss）金环标识：一眼与普通怪区分
  if (isElite) {
    g.circle(0, 0, t.r + 6).stroke({ width: 2.4, color: 0xffd93d, alpha: 0.85 });
    g.circle(0, 0, t.r + 10).stroke({ width: 1.4, color: 0xffb347, alpha: 0.45 });
  }
  c.addChild(shadow, g);
  c.gfx = g;
  c.body = g;
  c.elite = isElite;
  return c;
}

// ---------- 不可毁坏障碍物（阻挡玩家/敌人移动，不可被摧毁） ----------
// 贴纸卡通风格：深棕描边 + 顶部高光 + 底影；原点在底部中心附近，碰撞圆以 (0, 0) 为圆心近似。
export function makeObstacle(type) {
  const c = new Container();
  const shadow = new Graphics();
  const body = new Graphics();
  shadow.ellipse(0, 14, 22, 8).fill({ color: 0x000000, alpha: 0.30 });

  if (type === 'tree') {
    // 大树：树干 + 三团树冠 + 果实高光
    body.roundRect(-6, -6, 12, 26, 4).fill(0x8a5a2b).stroke({ width: OUTLINE_W, color: OUTLINE });
    body.circle(-14, -22, 16).fill(0x3f8f4f).stroke({ width: OUTLINE_W, color: OUTLINE });
    body.circle(14, -22, 15).fill(0x3a8649).stroke({ width: OUTLINE_W, color: OUTLINE });
    body.circle(0, -38, 18).fill(0x4aa05a).stroke({ width: OUTLINE_W, color: OUTLINE });
    body.circle(-4, -44, 7).fill({ color: 0xffffff, alpha: 0.22 });
    body.circle(-16, -30, 3.2).fill(0xff8a5c).stroke({ width: 1.2, color: OUTLINE });
    body.circle(13, -28, 3.2).fill(0xff8a5c).stroke({ width: 1.2, color: OUTLINE });
    body.circle(4, -22, 2.8).fill(0xffd93d).stroke({ width: 1, color: OUTLINE });
  } else if (type === 'pine') {
    // 松树：三层三角形针叶
    body.roundRect(-5, 4, 10, 18, 3).fill(0x7a4e26).stroke({ width: OUTLINE_W, color: OUTLINE });
    body.poly([0, -54, 22, -18, -22, -18]).fill(0x2f7a45).stroke({ width: OUTLINE_W, color: OUTLINE });
    body.poly([0, -38, 26, 2, -26, 2]).fill(0x357f4b).stroke({ width: OUTLINE_W, color: OUTLINE });
    body.poly([-12, -30, 0, -50, 6, -34]).fill({ color: 0xffffff, alpha: 0.2 });
    body.poly([0, -54, 8, -40, -2, -44]).fill({ color: 0xffffff, alpha: 0.35 });
  } else if (type === 'boulder') {
    // 大岩石：多边形 + 棱面高光 + 裂纹
    body.poly([-26, 10, -24, -12, -8, -26, 10, -24, 26, -6, 24, 12, 0, 18])
      .fill(0x8f9188).stroke({ width: OUTLINE_W, color: OUTLINE });
    body.poly([-14, -6, -4, -20, 10, -16, 12, -2, 0, 6]).fill({ color: 0xffffff, alpha: 0.22 });
    body.moveTo(-6, -20).lineTo(-2, -6).lineTo(-8, 4).stroke({ width: 1.6, color: 0x5b5d57 });
    body.moveTo(10, -2).lineTo(16, 8).stroke({ width: 1.4, color: 0x5b5d57 });
  } else if (type === 'cactus') {
    // 仙人掌：主柱 + 两侧臂 + 刺 + 花
    body.roundRect(-10, -42, 20, 56, 10).fill(0x3f9b5a).stroke({ width: OUTLINE_W, color: OUTLINE });
    body.roundRect(-26, -24, 12, 22, 6).fill(0x3f9b5a).stroke({ width: OUTLINE_W, color: OUTLINE });
    body.roundRect(-28, -6, 22, 10, 5).fill(0x3f9b5a).stroke({ width: OUTLINE_W, color: OUTLINE });
    body.roundRect(14, -32, 12, 20, 6).fill(0x3f9b5a).stroke({ width: OUTLINE_W, color: OUTLINE });
    body.roundRect(6, -20, 20, 10, 5).fill(0x3f9b5a).stroke({ width: OUTLINE_W, color: OUTLINE });
    body.roundRect(-6, -38, 5, 45, 2.5).fill({ color: 0xffffff, alpha: 0.2 });
    for (const [sx, sy] of [[-12, -30], [-12, -16], [12, -26], [12, -12], [-22, -14], [22, -28]]) {
      body.moveTo(sx, sy).lineTo(sx + (sx < 0 ? -4 : 4), sy - 2).stroke({ width: 1.4, color: 0xffe9a8 });
    }
    body.circle(0, -44, 5).fill(0xff7aa8).stroke({ width: 1.6, color: OUTLINE });
    body.circle(0, -44, 2).fill(0xffe066);
  } else if (type === 'ruin') {
    // 遗迹石柱：八角断柱 + 裂纹 + 青苔
    body.poly([-16, 16, -16, -40, -10, -50, 8, -46, 14, -36, 14, 16])
      .fill(0xb9b2a0).stroke({ width: OUTLINE_W, color: OUTLINE });
    body.rect(-19, 8, 38, 9).fill(0x9a9484).stroke({ width: OUTLINE_W, color: OUTLINE });
    body.poly([-12, 4, -12, -38, -6, -44, 2, -42]).fill({ color: 0xffffff, alpha: 0.24 });
    body.moveTo(2, -36).lineTo(-2, -22).lineTo(4, -10).stroke({ width: 1.6, color: 0x6f6a5c });
    body.moveTo(-11, -6).quadraticCurveTo(-4, -12, 0, -4).stroke({ width: 2.2, color: 0x5f9a5a, alpha: 0.85 });
    body.moveTo(6, 6).lineTo(13, 2).stroke({ width: 1.4, color: 0x6f6a5c });
  } else if (type === 'iceSpire') {
    // 冰晶柱：多根冰刺 + 高光
    body.poly([0, -56, 12, -10, -12, -10]).fill(0x9fe0f5).stroke({ width: OUTLINE_W, color: 0x2b1b0c });
    body.poly([-14, -36, -2, -8, -22, -8]).fill(0x7fcce8).stroke({ width: 2.2, color: 0x2b1b0c });
    body.poly([16, -40, 26, -8, 8, -8]).fill(0x7fcce8).stroke({ width: 2.2, color: 0x2b1b0c });
    body.poly([0, -56, 4, -14, -2, -14]).fill({ color: 0xffffff, alpha: 0.45 });
    body.ellipse(0, 6, 20, 6).fill({ color: 0xdff6ff, alpha: 0.6 });
  } else if (type === 'obsidian') {
    // 黑曜石：黑紫棱柱 + 橙红熔岩缝
    body.poly([-24, 10, -20, -14, -6, -34, 8, -30, 22, -10, 24, 12, 0, 18])
      .fill(0x3a3340).stroke({ width: OUTLINE_W, color: 0x2b1b0c });
    body.poly([-12, -6, -4, -24, 6, -22, 10, -6, 0, 4]).fill({ color: 0xffffff, alpha: 0.14 });
    body.moveTo(-8, -20).lineTo(-2, -8).lineTo(-6, 6).stroke({ width: 2.2, color: 0xff7a3d });
    body.moveTo(8, -14).lineTo(12, 0).lineTo(6, 10).stroke({ width: 1.8, color: 0xffb03a });
    body.circle(0, 8, 6).fill({ color: 0xff5722, alpha: 0.55 });
  } else if (type === 'crystal') {
    // 晶簇：三根彩色晶体 + 闪光
    body.poly([0, -50, 12, -14, 0, 2, -12, -14]).fill(0xc48bff).stroke({ width: OUTLINE_W, color: 0x2b1b0c });
    body.poly([-20, -34, -8, -6, -20, 6, -30, -8]).fill(0x9f6bff).stroke({ width: 2.2, color: 0x2b1b0c });
    body.poly([20, -38, 30, -10, 20, 6, 8, -8]).fill(0x8be0ff).stroke({ width: 2.2, color: 0x2b1b0c });
    body.poly([0, -50, 4, -16, -1, -14]).fill({ color: 0xffffff, alpha: 0.45 });
    body.poly([-22, -26, -18, -10, -22, -8]).fill({ color: 0xffffff, alpha: 0.35 });
    body.ellipse(0, 10, 24, 7).fill({ color: 0xd9c4ff, alpha: 0.35 });
  } else if (type === 'mushroom') {
    // 大蘑菇：粉色伞盖 + 白色斑点 + 粗柄
    body.roundRect(-9, -6, 18, 26, 7).fill(0xf3e2c7).stroke({ width: OUTLINE_W, color: OUTLINE });
    body.ellipse(0, -24, 28, 22).fill(0xff6b9d).stroke({ width: OUTLINE_W, color: OUTLINE });
    body.ellipse(-10, -34, 8, 4.5).fill({ color: 0xffffff, alpha: 0.35 });
    body.circle(-12, -26, 4).fill(0xfff3d6); body.circle(10, -30, 3.4).fill(0xfff3d6); body.circle(14, -18, 3).fill(0xfff3d6);
    body.ellipse(0, -8, 22, 5).fill({ color: 0x5c2a3d, alpha: 0.35 });
    body.circle(0, 2, 1.4).fill(0x6b4a2b); body.circle(3, 2, 1.2).fill(0x6b4a2b);
  } else {
    body.poly([-22, 10, -18, -14, 0, -30, 20, -12, 22, 12, 0, 18]).fill(0x8f9188).stroke({ width: OUTLINE_W, color: OUTLINE });
  }
  c.addChild(shadow, body);
  c.body = body;
  return c;
}

// ---------- 敌方弹药（小 Boss / Boss 技能） ----------
// 与玩家子弹明显区分：统一「危险红」设计语言 —— 红色脉冲警示外环 + 高对比白芯 + 深色底，
// 玩家子弹是蓝/青/黄/粉/白等冷色或无外环；敌方弹一律带红色外环，一眼能认出要躲。
// darkOrb 暗影弹（紫芯红环） / rock 落石（暗红棕 + 红环） / fireball 火球（烈红 + 黄色火芯 + 红环）
export function makeEnemyShot(kind) {
  const g = new Graphics();
  if (kind === 'darkOrb') {
    g.circle(0, 0, 15).fill({ color: 0xff1744, alpha: 0.22 });
    g.circle(0, 0, 12).stroke({ width: 2.6, color: 0xff2d55 });
    g.circle(0, 0, 8.5).fill(0x7a1fd6).stroke({ width: 2, color: 0xffd0dc });
    g.circle(-2.5, -2.5, 3).fill(0xffffff);
  } else if (kind === 'rock') {
    g.circle(0, 0, 16).fill({ color: 0xff1744, alpha: 0.2 });
    g.circle(0, 0, 13).stroke({ width: 2.4, color: 0xff3b30 });
    g.poly([-10, 2, -7, -8, 3, -10, 10, -3, 8, 8, -3, 10]).fill(0x6b4a3a).stroke({ width: 2.2, color: 0xffb199 });
    g.poly([-4, -3, 1, -7, 5, -2]).fill({ color: 0xffffff, alpha: 0.4 });
    g.circle(2, 2, 2.4).fill(0xff5c3d);
  } else if (kind === 'fireball') {
    g.circle(0, 0, 17).fill({ color: 0xff1744, alpha: 0.24 });
    g.circle(0, 0, 13.5).stroke({ width: 2.6, color: 0xff2d55 });
    g.circle(0, 0, 10).fill(0xff3b1f);
    g.circle(0, 0, 6.5).fill(0xffc107);
    g.circle(-2, -2, 3).fill(0xffffff);
  } else if (kind === 'ice') {
    // 冰锥：仍然保留危险红警示环，但核心是冰蓝色，和火球区分
    g.circle(0, 0, 15).fill({ color: 0xff1744, alpha: 0.22 });
    g.circle(0, 0, 12).stroke({ width: 2.6, color: 0xff2d55 });
    g.poly([0, -11, -8, 0, 0, 11, 8, 0]).fill(0x9fe8ff).stroke({ width: 2, color: 0xe8fbff });
    g.poly([0, -11, -8, 0, 0, 0]).fill({ color: 0xffffff, alpha: 0.55 });
  } else {
    g.circle(0, 0, 14).fill({ color: 0xff1744, alpha: 0.22 });
    g.circle(0, 0, 11).stroke({ width: 2.4, color: 0xff2d55 });
    g.circle(0, 0, 7.5).fill(0xff3b30).stroke({ width: 2, color: 0xffe0e0 });
    g.circle(-2, -2, 2.6).fill(0xffffff);
  }
  return g;
}

// ---------- 投射物 ----------
// kind 决定形状；武器通过 shape + tint 复用这些基础形状。
const PROJ_COLORS = {
  bun: 0xfff8e7, bubble: 0x6fd6ff, spike: 0xffe066, heart: 0xff5c9d,
  bullet: 0xffd166, needle: 0xe8eef5, wind: 0xa8f0d8, dart: 0xff8f5c,
  orb: 0xb79bff, fire: 0xff7a3d, ice: 0x9fe8ff, bolt: 0xffe14d,
  leaf: 0x8fe06f, star: 0xffe066, bone: 0xf0e6d2, coin: 0xffd700,
  moon: 0xc9d4ff, claw: 0xff6b8a, feather: 0xfff2c8, wave: 0x7ee0ff,
  javelin: 0xffd166, fairy: 0xa8f0ff, scythe: 0xe8f2ff,
  sunwheel: 0xffd166, arrow: 0xffd166, crescent: 0xfff0a8, rune: 0xff7a3d,
};
export function projColor(kind) { return PROJ_COLORS[kind] ?? 0xffffff; }

export function makeProjectile(kind) {
  const g = new Graphics();
  if (kind === 'bun') {
    g.circle(0, 2, 8).fill(0xfff8e7).stroke({ width: 1.5, color: 0xe0c896 });
    g.circle(0, -3, 4).fill(0xfff).stroke({ width: 1, color: 0xe0c896 });
    g.moveTo(-3, -5).lineTo(0, -8).lineTo(3, -5).stroke({ width: 1, color: 0xd9b978 });
  } else if (kind === 'bubble') {
    g.circle(0, 0, 6).fill({ color: 0x6fd6ff, alpha: 0.85 }).stroke({ width: 2, color: 0x2a9fd8 });
    g.circle(-2, -2, 1.8).fill(0xffffff);
  } else if (kind === 'spike') {
    g.poly([-4, 8, 0, -12, 4, 8, 0, 4]).fill(0xffe066).stroke({ width: 1.5, color: 0xd89b00 });
  } else if (kind === 'heart') {
    g.moveTo(0, 9)
      .bezierCurveTo(-16, -2, -10, -13, 0, -6)
      .bezierCurveTo(10, -13, 16, -2, 0, 9)
      .fill(0xff5c9d).stroke({ width: 1.5, color: 0xc2185b });
    g.circle(-3, -2, 1.6).fill({ color: 0xffffff, alpha: 0.8 });
  } else if (kind === 'bullet' || kind === 'needle') {
    g.roundRect(-3.5, -11, 7, 19, 3.5).fill(PROJ_COLORS[kind]).stroke({ width: 1.2, color: 0x8a6a00 });
    g.circle(0, -10, 3.2).fill(0xffffff);
  } else if (kind === 'wind') {
    // 御风刃：带风纹的锐刃（横向朝右，环形发射时随航向旋转）
    g.poly([-9, -3, 2, -7, 11, 0, 2, 7, -9, 3]).fill(PROJ_COLORS[kind]).stroke({ width: 1.2, color: 0xffffff, alpha: 0.85 });
    g.moveTo(-5, 0).quadraticCurveTo(1, -3, 7, 0).stroke({ width: 1, color: 0xffffff, alpha: 0.6 });
  } else if (kind === 'wave') {
    // 潮汐波纹 / 灭世海啸：2–3 层同心弧波纹（横向朝前）
    for (let i = 0; i < 3; i++) {
      g.arc(0, 0, 6 + i * 4, -0.95, 0.95).stroke({ width: 2.4 - i * 0.5, color: PROJ_COLORS[kind], alpha: 0.95 - i * 0.22 });
    }
  } else if (kind === 'dart') {
    // 回旋飞镖：横向 V 形双翼，尖角朝右，中心铆钉（不补 π/2）
    g.poly([-10, -9, -2, -3, 11, 0, -2, 3, -10, 9, -5, 0])
      .fill(PROJ_COLORS[kind]).stroke({ width: 1.4, color: 0xffffff, alpha: 0.9 });
    g.circle(-2, 0, 2).fill(0xffffff);
  } else if (kind === 'claw') {
    g.poly([0, -12, 6, 0, 0, 12, -6, 0]).fill(PROJ_COLORS[kind]).stroke({ width: 1.2, color: 0xffffff });
    g.circle(0, 0, 2).fill(0xffffff);
  } else if (kind === 'orb' || kind === 'moon') {
    g.circle(0, 0, 9).fill({ color: PROJ_COLORS[kind], alpha: 0.9 }).stroke({ width: 2, color: 0xffffff });
    g.circle(3, 3, 3).fill({ color: 0xffffff, alpha: 0.85 });
  } else if (kind === 'fire') {
    g.circle(0, 0, 9).fill({ color: 0xff5722, alpha: 0.85 });
    g.circle(0, 0, 6).fill(0xffb03a);
    g.circle(-2, -2, 2).fill(0xfff3c4);
  } else if (kind === 'ice') {
    g.poly([0, -11, 8, -5, 8, 5, 0, 11, -8, 5, -8, -5]).fill({ color: 0x9fe8ff, alpha: 0.9 }).stroke({ width: 1.5, color: 0x3aa8d8 });
    g.moveTo(0, -9).lineTo(0, 9).stroke({ width: 1.2, color: 0xffffff });
  } else if (kind === 'bolt') {
    g.poly([2, -12, -5, -1, 0, -1, -3, 12, 7, -2, 1, -2]).fill(PROJ_COLORS[kind]).stroke({ width: 1, color: 0xffffff });
  } else if (kind === 'javelin') {
    // 雷霆标枪：竖直长矛（矛头朝上），飞行时补 π/2 对准前进方向
    g.roundRect(-1.8, -4, 3.6, 20, 1.5).fill(0xb8894e).stroke({ width: 1, color: 0x6d4a24 });
    g.poly([0, -15, 5, -3, 0, -6, -5, -3]).fill(0xffd166).stroke({ width: 1.2, color: 0xffffff });
    g.moveTo(-6, 12).lineTo(0, 15).lineTo(6, 12).stroke({ width: 1.6, color: 0x9fe8ff });
  } else if (kind === 'fairy') {
    // 花仙光灵：发光球体 + 两片半透明翅膀（追踪飞行，无需方向）
    g.ellipse(-7, -1, 6, 9).fill({ color: 0xd8f4ff, alpha: 0.75 }).stroke({ width: 1, color: 0xffffff, alpha: 0.8 });
    g.ellipse(7, -1, 6, 9).fill({ color: 0xd8f4ff, alpha: 0.75 }).stroke({ width: 1, color: 0xffffff, alpha: 0.8 });
    g.circle(0, 2, 5.5).fill(0xa8f0ff).stroke({ width: 1.2, color: 0xffffff });
    g.circle(-1.8, 0.5, 1.4).fill(0xffffff);
  } else if (kind === 'scythe') {
    // 收割镰刀（备用弹体形状，近战横扫由 game.js 的 spawnScytheSweep 绘制）
    g.moveTo(-16, 10).lineTo(6, -3).stroke({ width: 3.5, color: 0x7a4a22 });
    g.moveTo(3, -5).quadraticCurveTo(20, -26, 34, -18).quadraticCurveTo(21, -14, 17, -1)
      .quadraticCurveTo(11, -9, 3, -5).fill(0xe8f2ff).stroke({ width: 1.3, color: 0x9fb6c9 });
  } else if (kind === 'leaf') {
    // 荆棘叶刃：横向椭圆叶 + 中脉与侧脉
    g.ellipse(0, 0, 10, 5).fill(PROJ_COLORS[kind]).stroke({ width: 1, color: 0xffffff });
    g.moveTo(-9, 0).lineTo(9, 0).stroke({ width: 1, color: 0xffffff, alpha: 0.6 });
    for (let i = -1; i <= 1; i++) {
      g.moveTo(i * 4, 0).lineTo(i * 4 + 3, -3).stroke({ width: 0.8, color: 0xffffff, alpha: 0.35 });
      g.moveTo(i * 4, 0).lineTo(i * 4 + 3, 3).stroke({ width: 0.8, color: 0xffffff, alpha: 0.35 });
    }
  } else if (kind === 'feather') {
    // 羽刃风暴 / 涅槃圣羽：羽轴 + 倒钩（横向朝右，飞行时不补 π/2）
    g.moveTo(-11, 0).lineTo(11, 0).stroke({ width: 1.6, color: 0xffffff, alpha: 0.9 });
    for (let i = 0; i < 6; i++) {
      const x = -9 + i * 3.4;
      g.moveTo(x, 0).lineTo(x - 3, -4.5).stroke({ width: 1.4, color: PROJ_COLORS[kind], alpha: 0.9 });
      g.moveTo(x, 0).lineTo(x - 3, 4.5).stroke({ width: 1.4, color: PROJ_COLORS[kind], alpha: 0.9 });
    }
  } else if (kind === 'petal') {
    // 樱花飞舞：粉色五瓣花（自转由 spawnProj 的 onRender 驱动）
    for (let i = 0; i < 5; i++) {
      const a = i * Math.PI * 2 / 5;
      g.ellipse(Math.cos(a) * 6, Math.sin(a) * 6, 4.4, 6)
        .fill({ color: 0xff9ec4, alpha: 0.95 }).stroke({ width: 1, color: 0xff5c9d });
    }
    g.circle(0, 0, 2.6).fill(0xffe14d);
  } else if (kind === 'hammer') {
    // 流星锤：横向重锤（木柄 + 金属锤头）
    g.roundRect(-13, -2, 19, 4, 2).fill(0x7a4a22).stroke({ width: 1, color: 0x5a3215 });
    g.roundRect(4, -10, 13, 20, 3).fill(0xb9c6d6).stroke({ width: 2, color: 0x6c7b8f });
    g.roundRect(4, -10, 4, 20, 2).fill(0x8b98a8);
    g.moveTo(17, -7).lineTo(17, 7).stroke({ width: 2, color: 0xffffff, alpha: 0.8 });
  } else if (kind === 'axe') {
    // 龙神裂天斧：横向巨斧（木柄 + 弯月斧刃）
    g.roundRect(-14, -2, 22, 4, 2).fill(0x7a4a22).stroke({ width: 1, color: 0x5a3215 });
    g.moveTo(3, -12).quadraticCurveTo(16, -6, 15, 0)
      .quadraticCurveTo(16, 6, 3, 12).quadraticCurveTo(9, 0, 3, -12)
      .fill(0xd9e4f0).stroke({ width: 1.6, color: 0x7b8ca3 });
    g.moveTo(6, -8).quadraticCurveTo(12, -4, 12, 0).stroke({ width: 2, color: 0xffffff, alpha: 0.8 });
  } else if (kind === 'kirin') {
    // 星界麒麟：横向麒麟首 + 独角 + 圣火鬃毛
    g.poly([-12, -6, 2, -8, 12, 0, 2, 8, -12, 6]).fill(0xfff3d0).stroke({ width: 1.6, color: 0xd9a441 });
    g.poly([-3, -7, 5, -20, 8, -6]).fill(0xffe066).stroke({ width: 1.2, color: 0xffffff });
    for (let i = 0; i < 4; i++) {
      g.moveTo(-10 + i * 3, -6).lineTo(-14 + i * 3, -12 - i).stroke({ width: 2.4, color: 0xff9f43, alpha: 0.85 });
      g.moveTo(-10 + i * 3, 6).lineTo(-14 + i * 3, 12 + i).stroke({ width: 2.4, color: 0xff9f43, alpha: 0.85 });
    }
    g.circle(4, -2, 1.6).fill(0x3b2a1a);
  } else if (kind === 'dragonfire') {
    // 龙息重炮：火球 + 双龙角 + 鳞纹（横向朝右）
    g.circle(0, 0, 9).fill({ color: 0xff5722, alpha: 0.9 }).stroke({ width: 1.5, color: 0x8b1f00 });
    g.circle(-2, -2, 5).fill(0xffb03a);
    g.circle(-3, -3, 2.2).fill(0xfff3c4);
    g.poly([1, -7, 12, -10, 6, -2]).fill(0xffd166).stroke({ width: 1, color: 0xffffff });
    g.poly([1, 7, 12, 10, 6, 2]).fill(0xffd166).stroke({ width: 1, color: 0xffffff });
    g.moveTo(-5, 5).lineTo(0, 7).stroke({ width: 1, color: 0xffc43d, alpha: 0.8 });
  } else if (kind === 'droneNeedle') {
    // 机械蜂群：横向细针 + 半透明蜂翼 + 金色蜂纹
    g.roundRect(-10, -1.6, 18, 3.2, 1.6).fill(0xe8eef5).stroke({ width: 1, color: 0x8a6a00 });
    g.poly([8, -3.2, 14, 0, 8, 3.2]).fill(0xffe066);
    g.ellipse(-3, -5, 5, 2.3).fill({ color: 0xd8f4ff, alpha: 0.75 }).stroke({ width: 1, color: 0xffffff, alpha: 0.8 });
    g.ellipse(-3, 5, 5, 2.3).fill({ color: 0xd8f4ff, alpha: 0.75 }).stroke({ width: 1, color: 0xffffff, alpha: 0.8 });
    g.roundRect(-8, -2, 3, 4, 1).fill(0xffd166);
  } else if (kind === 'sunwheel') {
    // 烈阳轮刃 / 命运轮盘：金轮 + 六辐 + 中心宝珠（自转）
    g.circle(0, 0, 13).stroke({ width: 3, color: 0xffc43d }).fill({ color: 0xffe066, alpha: 0.55 });
    for (let i = 0; i < 6; i++) {
      const a = i * Math.PI / 3;
      g.moveTo(Math.cos(a) * 3, Math.sin(a) * 3).lineTo(Math.cos(a) * 12, Math.sin(a) * 12)
        .stroke({ width: 2.2, color: 0xfff3b0 });
    }
    g.circle(0, 0, 4).fill(0xff8f1f).stroke({ width: 1.2, color: 0xfff3b0 });
    g.circle(-2, -2, 1.6).fill(0xffffff);
  } else if (kind === 'arrow') {
    // 流星星矢：横向箭矢，星形箭头朝右
    g.roundRect(-13, -1.6, 18, 3.2, 1.5).fill(0xffd166).stroke({ width: 1, color: 0x8a6a00 });
    g.poly([4, -7, 15, 0, 4, 7, 7, 0]).fill(0xfff3b0).stroke({ width: 1.2, color: 0xff9f1f });
    g.poly([-13, -1.5, -8, -6, -6, -1.5, -8, 1.5]).fill(0xff9f43);
    g.circle(0, 0, 2.2).fill(0xffffff);
  } else if (kind === 'crescent') {
    // 龙牙月斩：巨型弯月剑气（朝右弯月）
    g.moveTo(-6, -20).quadraticCurveTo(24, -12, 22, 0).quadraticCurveTo(24, 12, -6, 20)
      .quadraticCurveTo(8, 0, -6, -20)
      .fill({ color: 0xfff0a8, alpha: 0.92 }).stroke({ width: 1.8, color: 0xffb02e });
    g.moveTo(-2, -14).quadraticCurveTo(16, -7, 15, 0).quadraticCurveTo(16, 7, -2, 14)
      .stroke({ width: 2.2, color: 0xffffff, alpha: 0.85 });
    g.circle(11, 0, 3).fill({ color: 0xffffff, alpha: 0.85 });
  } else if (kind === 'rune') {
    // 炎爆符文：六边符文石 + 中心火种
    g.poly([0, -11, 9, -5, 9, 6, 0, 11, -9, 6, -9, -5])
      .fill({ color: 0x5a1f0a, alpha: 0.9 }).stroke({ width: 2, color: 0xff7a3d });
    g.poly([0, -6, 5, 0, 2, 6, -2, 6, -5, 0]).stroke({ width: 1.6, color: 0xffd166 });
    g.circle(0, 0, 2.4).fill(0xff5722);
  } else if (kind === 'star') {
    const pts = [];
    for (let i = 0; i < 10; i++) {
      const a = -Math.PI / 2 + i * Math.PI / 5;
      const r = i % 2 ? 4 : 10;
      pts.push(Math.cos(a) * r, Math.sin(a) * r);
    }
    g.poly(pts).fill(0xffe066).stroke({ width: 1, color: 0xffa500 });
  } else if (kind === 'coin') {
    g.circle(0, 0, 8).fill(0xffd700).stroke({ width: 2, color: 0xb8860b });
    g.circle(0, 0, 4).stroke({ width: 1.5, color: 0xfff3c4 });
  } else if (kind === 'bone') {
    g.roundRect(-2.5, -9, 5, 18, 2).fill(PROJ_COLORS[kind]);
    g.circle(-4, -9, 3.5).fill(PROJ_COLORS[kind]); g.circle(4, -9, 3.5).fill(PROJ_COLORS[kind]);
  }
  return g;
}

// ---------- 可破坏建筑（IMPL-FIX-04） ----------
// 贴纸卡通风格：统一深棕描边 + 顶部高光 + 底部椭圆影 + 体积感分层；原点在建筑中心，底影在脚下。
export function makeStructure(type) {
  const c = new Container();
  const shadow = new Graphics();
  const body = new Graphics();

  if (type === 'crate') {
    // 木箱：34×34 圆角木箱，斜向加固板 + 四角铁钉
    shadow.ellipse(0, 16, 21, 7.5).fill({ color: 0x000000, alpha: 0.28 });
    body.roundRect(-17, -16, 34, 34, 5).fill(0xc98a4b).stroke({ width: OUTLINE_W, color: OUTLINE });
    // 横板拼缝
    body.moveTo(-16, -5).lineTo(16, -5).stroke({ width: 1.5, color: 0x8a5a2b, alpha: 0.7 });
    body.moveTo(-16, 5).lineTo(16, 5).stroke({ width: 1.5, color: 0x8a5a2b, alpha: 0.7 });
    // 斜向加固板（深底 + 亮面）
    body.moveTo(-12, 12).lineTo(12, -12).stroke({ width: 6, color: 0x9a6534 });
    body.moveTo(-12, 12).lineTo(12, -12).stroke({ width: 2.6, color: 0xe6b277 });
    // 顶部高光与铁钉
    body.ellipse(-7, -12, 7, 2.4).fill({ color: 0xffffff, alpha: 0.3 });
    for (const [nx, ny] of [[-13, -12], [13, -12], [-13, 12], [13, 12]]) {
      body.circle(nx, ny, 1.9).fill(0x707a88).stroke({ width: 0.8, color: OUTLINE });
    }
  } else if (type === 'barrel') {
    // 木桶：鼓形桶身 + 两道铁箍 + 桶盖 + 引线（暗示会爆炸）
    shadow.ellipse(0, 18, 20, 7).fill({ color: 0x000000, alpha: 0.28 });
    // 引线先画（在桶盖后面）
    body.moveTo(2, -23).quadraticCurveTo(8, -33, 14, -29).stroke({ width: 2.6, color: 0x5b4636 });
    body.circle(14, -29, 3).fill(0xffb03a).stroke({ width: 1.2, color: 0xd97700 });
    body.roundRect(-15, -21, 30, 40, 10).fill(0xb9773f).stroke({ width: OUTLINE_W, color: OUTLINE });
    // 木板竖缝
    body.moveTo(-5, -19).lineTo(-5, 17).stroke({ width: 1.2, color: 0x8a5527, alpha: 0.6 });
    body.moveTo(5, -19).lineTo(5, 17).stroke({ width: 1.2, color: 0x8a5527, alpha: 0.6 });
    // 左侧高光
    body.roundRect(-12, -15, 6, 27, 3).fill({ color: 0xffffff, alpha: 0.18 });
    // 铁箍
    body.roundRect(-16, -11, 32, 6, 2).fill(0x8b93a1).stroke({ width: 1.5, color: 0x3b4250 });
    body.roundRect(-16, 6, 32, 6, 2).fill(0x8b93a1).stroke({ width: 1.5, color: 0x3b4250 });
    body.circle(-10, -8, 1.2).fill(0xd7dde6); body.circle(10, -8, 1.2).fill(0xd7dde6);
    body.circle(-10, 9, 1.2).fill(0xd7dde6); body.circle(10, 9, 1.2).fill(0xd7dde6);
    // 桶盖（顶面椭圆，营造俯视体积感）
    body.ellipse(0, -20, 14, 5).fill(0xcf9258).stroke({ width: 2, color: OUTLINE });
    body.ellipse(0, -20, 9, 3).fill(0x9a6534);
  } else if (type === 'house') {
    // 小木屋：奶油色墙体 + 红色尖顶 + 烟囱 + 木门 + 亮灯窗
    shadow.ellipse(0, 23, 36, 10).fill({ color: 0x000000, alpha: 0.28 });
    // 烟囱（在屋顶后面）
    body.roundRect(12, -36, 10, 18, 2).fill(0xb5654a).stroke({ width: 2, color: OUTLINE });
    body.roundRect(10, -39, 14, 5, 2).fill(0xd98a6a).stroke({ width: 1.8, color: OUTLINE });
    // 墙体
    body.roundRect(-24, -8, 48, 30, 4).fill(0xf1d3a0).stroke({ width: OUTLINE_W, color: OUTLINE });
    // 木筋
    body.moveTo(-24, 0).lineTo(24, 0).stroke({ width: 2, color: 0x9a6534, alpha: 0.45 });
    body.moveTo(-11, -8).lineTo(-11, 22).stroke({ width: 2, color: 0x9a6534, alpha: 0.45 });
    body.moveTo(11, -8).lineTo(11, 22).stroke({ width: 2, color: 0x9a6534, alpha: 0.45 });
    // 木门 + 门把手
    body.roundRect(-9, 2, 17, 20, 3).fill(0x8a5527).stroke({ width: 2, color: OUTLINE });
    body.moveTo(-9, 9).lineTo(8, 9).stroke({ width: 1.4, color: 0x5c3518, alpha: 0.7 });
    body.circle(4.5, 13, 1.9).fill(0xffd93d).stroke({ width: 0.8, color: OUTLINE });
    // 亮灯窗
    body.roundRect(14, 3, 9, 10, 2).fill(0xffe082).stroke({ width: 1.8, color: OUTLINE });
    body.moveTo(18.5, 3).lineTo(18.5, 13).stroke({ width: 1.2, color: 0x9a6534 });
    body.moveTo(14, 8).lineTo(23, 8).stroke({ width: 1.2, color: 0x9a6534 });
    // 红屋顶（压在墙体上沿）
    body.poly([-31, -6, 0, -36, 31, -6]).fill(0xe0584b).stroke({ width: OUTLINE_W, color: OUTLINE });
    body.poly([-22, -9, 0, -29, 22, -9]).fill({ color: 0xffffff, alpha: 0.14 });
    body.moveTo(-31, -6).lineTo(31, -6).stroke({ width: 2, color: 0x9a2f27, alpha: 0.8 });
    body.circle(0, -36, 3).fill(0xffd93d).stroke({ width: 1.5, color: OUTLINE });
  } else if (type === 'manor') {
    // 大宅：双层奶油墙体 + 大红屋顶 + 阁楼圆窗 + 双窗 + 门廊 + 烟囱 + 旗杆（大型可破坏地标）
    shadow.ellipse(0, 44, 58, 16).fill({ color: 0x000000, alpha: 0.30 });
    // 烟囱（屋顶后）
    body.roundRect(24, -66, 15, 32, 3).fill(0xb5654a).stroke({ width: OUTLINE_W, color: OUTLINE });
    body.roundRect(21, -71, 21, 7, 2).fill(0xd98a6a).stroke({ width: 2, color: OUTLINE });
    // 主墙体
    body.roundRect(-46, -10, 92, 52, 5).fill(0xf3d9ad).stroke({ width: OUTLINE_W, color: OUTLINE });
    // 墙体木筋（横梁 + 竖柱）
    body.moveTo(-46, 6).lineTo(46, 6).stroke({ width: 2.4, color: 0x9a6534, alpha: 0.5 });
    for (const vx of [-34, -16, 16, 34]) body.moveTo(vx, -10).lineTo(vx, 42).stroke({ width: 2, color: 0x9a6534, alpha: 0.42 });
    // 石基
    body.roundRect(-48, 34, 96, 10, 3).fill(0xb9b2a0).stroke({ width: 2, color: OUTLINE });
    body.moveTo(-28, 34).lineTo(-28, 44).stroke({ width: 1.4, color: 0x7d786c, alpha: 0.7 });
    body.moveTo(0, 34).lineTo(0, 44).stroke({ width: 1.4, color: 0x7d786c, alpha: 0.7 });
    body.moveTo(28, 34).lineTo(28, 44).stroke({ width: 1.4, color: 0x7d786c, alpha: 0.7 });
    // 左窗 / 右窗（亮灯 + 窗棂 + 花箱）
    for (const wx of [-34, 22]) {
      body.roundRect(wx, 12, 16, 17, 3).fill(0xffe082).stroke({ width: 2.2, color: OUTLINE });
      body.moveTo(wx + 8, 12).lineTo(wx + 8, 29).stroke({ width: 1.4, color: 0x9a6534 });
      body.moveTo(wx, 20.5).lineTo(wx + 16, 20.5).stroke({ width: 1.4, color: 0x9a6534 });
      body.roundRect(wx - 2, 29, 20, 5, 2).fill(0x6f9a4f).stroke({ width: 1.6, color: OUTLINE });
      body.circle(wx + 3, 28, 2.2).fill(0xff8fb0); body.circle(wx + 9, 27.4, 2.2).fill(0xffd93d); body.circle(wx + 14, 28, 2.2).fill(0xff8fb0);
    }
    // 木门 + 门廊柱 + 把手
    body.roundRect(-14, 10, 28, 34, 4).fill(0x8a5527).stroke({ width: 2.4, color: OUTLINE });
    body.moveTo(-14, 18).lineTo(14, 18).stroke({ width: 1.6, color: 0x5c3518, alpha: 0.7 });
    body.circle(8, 28, 2.6).fill(0xffd93d).stroke({ width: 1, color: OUTLINE });
    body.roundRect(-22, 2, 7, 42, 2).fill(0xe9c58c).stroke({ width: 2, color: OUTLINE });
    body.roundRect(15, 2, 7, 42, 2).fill(0xe9c58c).stroke({ width: 2, color: OUTLINE });
    body.roundRect(-26, -3, 52, 7, 2).fill(0xd98a6a).stroke({ width: 2, color: OUTLINE });
    // 大红屋顶
    body.poly([-56, -8, 0, -60, 56, -8]).fill(0xe0584b).stroke({ width: OUTLINE_W, color: OUTLINE });
    body.poly([-40, -14, 0, -50, 40, -14]).fill({ color: 0xffffff, alpha: 0.15 });
    // 瓦片横线
    for (const ty of [-16, -26, -36]) {
      const hw = 56 * (1 - (-ty + 8) / 52 * 0.86) - 8;
      body.moveTo(-hw, ty).lineTo(hw, ty).stroke({ width: 1.6, color: 0x9a2f27, alpha: 0.45 });
    }
    body.moveTo(-56, -8).lineTo(56, -8).stroke({ width: 2.4, color: 0x9a2f27, alpha: 0.85 });
    // 阁楼圆窗
    body.circle(0, -24, 10).fill(0xffe082).stroke({ width: 2.4, color: OUTLINE });
    body.moveTo(-9, -24).lineTo(9, -24).stroke({ width: 1.6, color: 0x9a6534 });
    body.moveTo(0, -33).lineTo(0, -15).stroke({ width: 1.6, color: 0x9a6534 });
    // 旗杆 + 黄旗
    body.moveTo(0, -60).lineTo(0, -80).stroke({ width: 2.6, color: 0x5c3518 });
    body.poly([0, -80, 20, -74, 0, -68]).fill(0xffd93d).stroke({ width: 1.8, color: OUTLINE });
    body.circle(0, -60, 3.4).fill(0xffd93d).stroke({ width: 1.6, color: OUTLINE });
  } else if (type === 'windmill') {
    // 风车：石砌圆塔 + 红顶 + 木门 + 四片旋转风叶（el.blades 由 updateStructures 驱动）
    shadow.ellipse(0, 42, 44, 13).fill({ color: 0x000000, alpha: 0.30 });
    // 塔身（上窄下宽）
    body.poly([-30, 40, -19, -40, 19, -40, 30, 40]).fill(0xf1e4c8).stroke({ width: OUTLINE_W, color: OUTLINE });
    // 塔身石纹与高光
    body.poly([-24, 34, -15, -34, -8, -34, -15, 34]).fill({ color: 0xffffff, alpha: 0.18 });
    body.roundRect(-31, 34, 62, 10, 3).fill(0xb9b2a0).stroke({ width: 2, color: OUTLINE });
    body.moveTo(-14, 18).lineTo(14, 18).stroke({ width: 1.8, color: 0xc4b393, alpha: 0.8 });
    body.moveTo(-18, -4).lineTo(18, -4).stroke({ width: 1.8, color: 0xc4b393, alpha: 0.8 });
    // 木门 + 小窗
    body.roundRect(-10, 16, 20, 26, 4).fill(0x8a5527).stroke({ width: 2.4, color: OUTLINE });
    body.circle(5, 30, 2.2).fill(0xffd93d).stroke({ width: 0.8, color: OUTLINE });
    body.roundRect(-6, -26, 12, 14, 3).fill(0xffe082).stroke({ width: 2.2, color: OUTLINE });
    body.moveTo(0, -26).lineTo(0, -12).stroke({ width: 1.4, color: 0x9a6534 });
    // 红塔顶
    body.poly([-25, -40, 0, -60, 25, -40]).fill(0xe0584b).stroke({ width: OUTLINE_W, color: OUTLINE });
    body.poly([-17, -43, 0, -56, 17, -43]).fill({ color: 0xffffff, alpha: 0.15 });
    // 旋转叶片容器（挂在塔顶前方）
    const blades = new Container();
    blades.position.set(0, -42);
    const hub = new Graphics().circle(0, 0, 8).fill(0x6b4a2b).stroke({ width: 2.2, color: OUTLINE });
    blades.addChild(hub);
    for (let i = 0; i < 4; i++) {
      const b = new Graphics();
      // 单叶朝上：主轴 + 帆布 + 横格
      b.roundRect(-3, -58, 6, 52, 2).fill(0x8a5a2b).stroke({ width: 1.8, color: OUTLINE });
      b.roundRect(-11, -54, 19, 40, 3).fill(0xfff3d6).stroke({ width: 2, color: OUTLINE });
      b.moveTo(-10, -40).lineTo(7, -40).stroke({ width: 1.4, color: 0xc4a77a });
      b.moveTo(-10, -27).lineTo(7, -27).stroke({ width: 1.4, color: 0xc4a77a });
      b.moveTo(0, -54).lineTo(0, -14).stroke({ width: 1.4, color: 0xc4a77a });
      b.rotation = i * Math.PI / 2;
      blades.addChild(b);
    }
    c.__blades = blades;
    // 叶片要压在塔顶前面：先挂载 body 再添加 blades
    c.addChild(shadow, body, blades);
    c.body = body;
    return c;
  } else {
    // 图腾柱 totem：彩色面具柱 + 羽毛翅膀 + 金色双角
    shadow.ellipse(0, 20, 19, 7).fill({ color: 0x000000, alpha: 0.28 });
    // 两侧羽毛翅
    body.poly([-11, -14, -29, -22, -14, -1]).fill(0xff8c42).stroke({ width: 2, color: OUTLINE });
    body.poly([11, -14, 29, -22, 14, -1]).fill(0xff8c42).stroke({ width: 2, color: OUTLINE });
    body.moveTo(-14, -9).lineTo(-23, -16).stroke({ width: 1.5, color: 0xffe0b0, alpha: 0.8 });
    body.moveTo(14, -9).lineTo(23, -16).stroke({ width: 1.5, color: 0xffe0b0, alpha: 0.8 });
    // 金角
    body.poly([-10, -33, -15, -45, -3, -36]).fill(0xffd93d).stroke({ width: 2, color: OUTLINE });
    body.poly([10, -33, 15, -45, 3, -36]).fill(0xffd93d).stroke({ width: 2, color: OUTLINE });
    // 柱身（紫色，底部略收）
    body.roundRect(-12, -18, 24, 38, 6).fill(0x9c6ade).stroke({ width: OUTLINE_W, color: OUTLINE });
    body.roundRect(-9, -14, 6, 28, 3).fill({ color: 0xffffff, alpha: 0.16 });
    // 柱身几何刻纹
    body.poly([0, -12, 6, -6, 0, 0, -6, -6]).fill(0xffd93d).stroke({ width: 1.5, color: 0x5c3a99 });
    body.rect(-9, 4, 18, 4).fill(0x5ec8c0); body.rect(-9, 11, 18, 4).fill(0xff8c42);
    // 面具头（青色）
    body.roundRect(-12, -35, 24, 19, 6).fill(0x5ec8c0).stroke({ width: OUTLINE_W, color: OUTLINE });
    body.circle(-5, -26, 4).fill(0xffffff).stroke({ width: 1.5, color: OUTLINE });
    body.circle(5, -26, 4).fill(0xffffff).stroke({ width: 1.5, color: OUTLINE });
    body.circle(-5, -26, 2).fill(0x222222); body.circle(5, -26, 2).fill(0x222222);
    body.poly([-5, -20, 5, -20, 0, -15]).fill(0xff8c42).stroke({ width: 1.5, color: OUTLINE });
  }

  c.addChild(shadow, body);
  c.body = body;
  return c;
}

// ---------- 大型地标（不可破坏地形：湖泊 / 喷泉） ----------
// lake：椭圆湖泊（岸线 + 浅滩 + 深水 + 主题专属装饰：荷叶小鸭 / 冰裂 / 熔岩泡）
// fountain：石砌双层喷泉（中央水柱 + 动态水花 spray）
// water = { fill, deep, glow, bank, kind: 'water'|'ice'|'lava' }，由主题决定配色
export function makeLandmark(type, r = 130, water = {}) {
  const c = new Container();
  const shadow = new Graphics();
  const body = new Graphics();
  const w = {
    fill: water.fill ?? 0x4aa8d8,
    deep: water.deep ?? 0x2f7fb8,
    glow: water.glow ?? 0xbfe9ff,
    bank: water.bank ?? 0xd9c98f,
    kind: water.kind || 'water',
  };
  if (type === 'lake') {
    const rx = r * 1.06, ry = r * 0.82;
    // 岸（外圈沙地 / 浅滩）+ 底影
    shadow.ellipse(0, 8, rx + 18, ry + 14).fill({ color: 0x000000, alpha: 0.22 });
    body.ellipse(0, 3, rx + 18, ry + 14).fill(w.bank).stroke({ width: 3, color: 0x5b4636, alpha: 0.55 });
    // 浅水过渡带
    body.ellipse(0, 1, rx + 8, ry + 6).fill(w.glow).stroke({ width: 2, color: w.fill, alpha: 0.8 });
    // 水面
    body.ellipse(0, 0, rx, ry).fill(w.fill).stroke({ width: 3, color: w.deep });
    // 深水区
    body.ellipse(-rx * 0.1, ry * 0.12, rx * 0.7, ry * 0.6).fill({ color: w.deep, alpha: 0.42 });
    // 水面高光弧
    body.moveTo(-rx * 0.55, -ry * 0.3).quadraticCurveTo(-rx * 0.2, -ry * 0.6, rx * 0.25, -ry * 0.42).stroke({ width: 3.4, color: 0xffffff, alpha: 0.4 });
    body.moveTo(rx * 0.1, ry * 0.28).quadraticCurveTo(rx * 0.38, ry * 0.14, rx * 0.62, ry * 0.12).stroke({ width: 2.6, color: 0xffffff, alpha: 0.28 });
    // 岸边石头
    body.ellipse(-rx * 0.86, ry * 0.42, 15, 10).fill(0x8f9188).stroke({ width: 2, color: 0x3b2f22 });
    body.ellipse(rx * 0.8, -ry * 0.5, 12, 8).fill(0xa3a59c).stroke({ width: 2, color: 0x3b2f22 });
    if (w.kind === 'lava') {
      // 熔岩湖：亮橙裂纹 + 气泡
      body.moveTo(-rx * 0.45, 0).quadraticCurveTo(-rx * 0.1, -ry * 0.3, rx * 0.3, -ry * 0.05).stroke({ width: 2.4, color: 0xffe066, alpha: 0.75 });
      body.moveTo(-rx * 0.2, ry * 0.34).quadraticCurveTo(rx * 0.12, ry * 0.16, rx * 0.46, ry * 0.3).stroke({ width: 2, color: 0xffd23a, alpha: 0.7 });
      for (const [bx, by, br] of [[-rx * 0.3, -ry * 0.2, 7], [rx * 0.18, ry * 0.24, 5], [rx * 0.42, -ry * 0.28, 4]]) {
        body.circle(bx, by, br).fill({ color: 0xffe066, alpha: 0.85 });
      }
    } else if (w.kind === 'ice') {
      // 冰湖：冰裂纹
      body.moveTo(-rx * 0.4, -ry * 0.15).lineTo(-rx * 0.12, ry * 0.05).lineTo(rx * 0.1, -ry * 0.2).lineTo(rx * 0.36, ry * 0.02)
        .stroke({ width: 2, color: 0xffffff, alpha: 0.6 });
      body.moveTo(-rx * 0.12, ry * 0.05).lineTo(-rx * 0.02, ry * 0.42).stroke({ width: 1.6, color: 0xffffff, alpha: 0.5 });
    } else {
      // 荷叶 + 睡莲 + 小黄鸭
      for (const [lx, ly, lr] of [[-rx * 0.42, ry * 0.3, 12], [-rx * 0.2, ry * 0.5, 9], [rx * 0.34, ry * 0.34, 10]]) {
        body.ellipse(lx, ly, lr, lr * 0.62).fill(0x4fae62).stroke({ width: 1.8, color: 0x2b6b3a });
        body.moveTo(lx, ly).lineTo(lx + lr * 0.7, ly - lr * 0.25).stroke({ width: 1.4, color: 0x2b6b3a, alpha: 0.8 });
      }
      body.circle(-rx * 0.42, ry * 0.26, 4).fill(0xff8fb0);
      body.circle(-rx * 0.42, ry * 0.26, 1.6).fill(0xffe066);
      // 小黄鸭
      const dx = rx * 0.16, dy = -ry * 0.22;
      body.ellipse(dx, dy, 11, 8).fill(0xffe066).stroke({ width: 2, color: 0x5b4636 });
      body.circle(dx + 8, dy - 7, 6).fill(0xffe066).stroke({ width: 2, color: 0x5b4636 });
      body.poly([dx + 12, dy - 8, dx + 20, dy - 5, dx + 12, dy - 3]).fill(0xff8c42).stroke({ width: 1.4, color: 0x5b4636 });
      body.circle(dx + 9, dy - 8, 1.8).fill(0x2a2211);
    }
    // 动态高光层（updateLandmarks 做呼吸效果）
    const gloss = new Graphics();
    gloss.ellipse(-rx * 0.2, -ry * 0.34, rx * 0.26, ry * 0.1).fill({ color: 0xffffff, alpha: 0.22 });
    gloss.ellipse(rx * 0.3, ry * 0.08, rx * 0.16, ry * 0.06).fill({ color: 0xffffff, alpha: 0.16 });
    c.addChild(shadow, body, gloss);
    c.ripple = gloss;
  } else {
    // 喷泉：石砌双层水池 + 中央水柱 + 动态水花
    const wr = r * 0.9;
    shadow.ellipse(0, 26, wr + 10, 13).fill({ color: 0x000000, alpha: 0.26 });
    body.ellipse(0, 12, wr + 4, wr * 0.56).fill(0xcfc9bb).stroke({ width: OUTLINE_W, color: OUTLINE });
    body.ellipse(0, 8, wr, wr * 0.46).fill(w.fill).stroke({ width: 2.6, color: w.deep });
    body.ellipse(-wr * 0.3, 2, wr * 0.4, wr * 0.16).fill({ color: 0xffffff, alpha: 0.28 });
    body.roundRect(-6, -26, 12, 36, 3).fill(0xd6d0c2).stroke({ width: 2.4, color: OUTLINE });
    body.ellipse(0, -27, 19, 7).fill(0xddd7c8).stroke({ width: 2.4, color: OUTLINE });
    body.ellipse(0, -27, 14, 4.2).fill(w.glow);
    body.ellipse(0, -23, 6, 2.4).fill({ color: w.fill, alpha: 0.75 });
    body.circle(0, -31, 4).fill(0xe8e2d4).stroke({ width: 2, color: OUTLINE });
    // 动态水花（spray 由 updateLandmarks 做缩放脉动）
    const spray = new Container();
    spray.position.set(0, -30);
    const sg = new Graphics();
    sg.roundRect(-3, -24, 6, 26, 3).fill(w.glow).stroke({ width: 1.6, color: w.fill });
    sg.moveTo(0, -22).quadraticCurveTo(-18, -26, -24, 6).stroke({ width: 3, color: w.glow, alpha: 0.9 });
    sg.moveTo(0, -22).quadraticCurveTo(18, -26, 24, 6).stroke({ width: 3, color: w.glow, alpha: 0.9 });
    for (const [sx, sy, sr] of [[-25, 10, 3.2], [25, 10, 3.2], [-12, -27, 2.6], [12, -27, 2.6], [0, -30, 3]]) {
      sg.circle(sx, sy, sr).fill(w.glow).stroke({ width: 1.2, color: w.deep, alpha: 0.8 });
    }
    spray.addChild(sg);
    c.addChild(shadow, body, spray);
    c.spray = spray;
  }
  c.body = body;
  return c;
}

// ---------- 礼物盒（建筑掉落物） ----------
// 彩色礼盒 + 金色丝带蝴蝶结 + 右上角小闪光，底部自带椭圆影；原点在盒子中心。
export function makeGiftBox() {
  const c = new Container();
  const palettes = [
    { box: 0xff5c8a, lid: 0xff86ab },
    { box: 0x4ea8ff, lid: 0x82c4ff },
    { box: 0xa77bff, lid: 0xc4a6ff },
    { box: 0x2fc6a2, lid: 0x6fe3c6 },
    { box: 0xffa630, lid: 0xffc56b },
  ];
  const pal = palettes[Math.floor(entityRnd() * palettes.length)];
  const g = new Graphics();
  // 底影
  g.ellipse(0, 13, 14, 4.5).fill({ color: 0x000000, alpha: 0.25 });
  // 盒身
  g.roundRect(-11, -4, 22, 17, 4).fill(pal.box).stroke({ width: 2.2, color: 0x3a2230 });
  g.ellipse(-6, 2, 2.6, 5).fill({ color: 0xffffff, alpha: 0.28 });
  // 盒盖
  g.roundRect(-13, -11, 26, 9, 3).fill(pal.lid).stroke({ width: 2.2, color: 0x3a2230 });
  // 竖丝带
  g.rect(-2.5, -11, 5, 24).fill(0xffe066).stroke({ width: 1.2, color: 0xa86b00 });
  // 蝴蝶结
  g.ellipse(-5.5, -15.5, 5.5, 4).fill(0xffe066).stroke({ width: 1.8, color: 0x9a5f00 });
  g.ellipse(5.5, -15.5, 5.5, 4).fill(0xffe066).stroke({ width: 1.8, color: 0x9a5f00 });
  g.circle(0, -13, 3).fill(0xfff3b0).stroke({ width: 1.6, color: 0x9a5f00 });
  // 右上角闪光
  g.poly([12, -22, 13.6, -18.4, 17.2, -16.8, 13.6, -15.2, 12, -11.6, 10.4, -15.2, 6.8, -16.8, 10.4, -18.4])
    .fill({ color: 0xfff3b0, alpha: 0.95 });
  c.addChild(g);
  return c;
}

// 怪物宝箱（击杀小 Boss 掉落）：暗紫箱体 + 金边 + 尖角 + 发光锁孔，拾取后触发武器升级抽奖
export function makeMonsterChest() {
  const c = new Container();
  const g = new Graphics();
  // 底影
  g.ellipse(0, 17, 22, 6).fill({ color: 0x000000, alpha: 0.3 });
  // 箱身
  g.roundRect(-20, -6, 40, 24, 6).fill(0x5b2a6e).stroke({ width: 2.6, color: 0x24102e });
  g.roundRect(-17, -3, 34, 7, 3).fill({ color: 0xffffff, alpha: 0.12 });
  // 箱盖（弧顶）
  g.roundRect(-22, -17, 44, 13, 6).fill(0x7b3a94).stroke({ width: 2.6, color: 0x24102e });
  // 金色包边与竖带
  g.rect(-22, -6, 44, 4).fill(0xffcf5c);
  g.rect(-4, -17, 8, 35).fill({ color: 0xffcf5c, alpha: 0.9 });
  // 锁孔
  g.circle(0, 2, 6.5).fill(0xffe066).stroke({ width: 1.8, color: 0x7a4a00 });
  g.circle(0, 1, 2.4).fill(0x3a1b4a);
  g.rect(-1.2, 1, 2.4, 4).fill(0x3a1b4a);
  // 怪物尖角
  g.poly([-20, -17, -14, -29, -7, -17]).fill(0xff6b6b).stroke({ width: 2.2, color: 0x24102e });
  g.poly([20, -17, 14, -29, 7, -17]).fill(0xff6b6b).stroke({ width: 2.2, color: 0x24102e });
  // 发光双眼
  g.circle(-9, -11, 2.4).fill(0xfff3b0);
  g.circle(9, -11, 2.4).fill(0xfff3b0);
  // 角标闪光
  g.poly([17, -28, 18.6, -24.4, 22.2, -22.8, 18.6, -21.2, 17, -17.6, 15.4, -21.2, 11.8, -22.8, 15.4, -24.4])
    .fill({ color: 0xfff3b0, alpha: 0.95 });
  c.addChild(g);
  return c;
}

// 血条（跟随敌人）：40×6（Boss 更宽），黑底 + 1px 白边 + 三档填充色；
// 默认隐藏，普通怪仅在受伤后 2 秒显示，精英/Boss 常驻。
export function makeHpBar(width = 40, height = 6) {
  const c = new Container();
  const bg = new Graphics().roundRect(-width / 2, 0, width, height, height / 2)
    .fill(0x000000).stroke({ width: 1, color: 0xffffff });
  // 前景从左端绘制，scale.x 收缩时左对齐（不会向中心缩）
  const fg = new Graphics().roundRect(0, 0, width, height, height / 2).fill(0x5cff6b);
  fg.position.x = -width / 2;
  c.addChild(bg, fg);
  c.fg = fg;
  c.width0 = width;
  c.height0 = height;
  c.update = (ratio) => {
    const r = Math.max(0, Math.min(1, ratio));
    fg.scale.x = r;
    fg.tint = r > 0.5 ? 0x5cff6b : r > 0.25 ? 0xffd23a : 0xff5c5c;
  };
  c.visible = false;
  return c;
}
