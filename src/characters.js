// 九只奶龙的角色设定与特色技能。
// 每只对应 assets/characters/<id>.png 一张透明立绘（从用户提供的九宫格抠出）。
// perk 为技能标识，具体逻辑在 game.js 的 applyPerk / 各 update 钩子中实现。

export const CHARACTERS = [
  {
    id: 'morning', label: '早安', name: '早安奶龙', emoji: '🌅',
    tagline: '睡帽一戴，元气醒来',
    skillName: '阳光唤醒', skillDesc: '每 6 秒回复 15 点生命，并释放一圈阳光冲击波震伤周围敌人',
    perk: 'sunrise', accent: '#ffd166',
    base: { maxHp: 110, speed: 205, damage: 0.95, fireRate: 1.0, pickup: 1.0, armor: 0, regen: 0 },
    weapon: 'halo', size: 1.06,
  },
  {
    id: 'eat', label: '开饭啦', name: '干饭奶龙', emoji: '🍚',
    tagline: '干饭最积极，经验全吸走',
    skillName: '大胃王', skillDesc: '击杀敌人额外 +1 颗经验球，每颗经验球经验 +1，拾取范围扩大',
    perk: 'eat', accent: '#ff9f68',
    base: { maxHp: 100, speed: 210, damage: 1.0, fireRate: 1.0, pickup: 1.4, armor: 0, regen: 0 },
    weapon: 'bun', size: 0.96,
  },
  {
    id: 'hm', label: '嗯', name: '傲娇奶龙', emoji: '😏',
    tagline: '哼，才不是在关心你',
    skillName: '傲娇气场', skillDesc: '护甲 +5；受到攻击时反弹一圈怒气，震伤贴近的敌人',
    perk: 'tsundere', accent: '#c8b6ff',
    base: { maxHp: 105, speed: 205, damage: 1.0, fireRate: 1.0, pickup: 1.0, armor: 5, regen: 0 },
    weapon: 'claw', size: 1.0,
  },
  {
    id: 'hug', label: '拥抱', name: '拥抱奶龙', emoji: '🤗',
    tagline: '过来，抱一个！',
    skillName: '温暖怀抱', skillDesc: '初始武器 Lv.2、拾取范围扩大，贴身敌人会被持续弹开',
    perk: 'hug', accent: '#ffb3c6',
    base: { maxHp: 100, speed: 200, damage: 1.0, fireRate: 1.0, pickup: 1.5, armor: 0, regen: 0 },
    weapon: 'orbit', size: 1.11,
  },
  {
    id: 'thanks', label: '谢谢', name: '谢礼奶龙', emoji: '🙏',
    tagline: '礼多人不怪，越谢越强',
    skillName: '感恩回馈', skillDesc: '每次升级回复 25 点生命，并随机强化一项已有武器',
    perk: 'thanks', accent: '#a8e6cf',
    base: { maxHp: 100, speed: 210, damage: 1.0, fireRate: 1.05, pickup: 1.0, armor: 0, regen: 0 },
    weapon: 'blossom', size: 0.95,
  },
  {
    id: 'night', label: '晚安', name: '晚安奶龙', emoji: '🌙',
    tagline: '困了就睡，睡醒无敌',
    skillName: '安眠庇护', skillDesc: '生命低于 35% 时自动进入 2 秒无敌并加速，每 22 秒触发一次',
    perk: 'sleep', accent: '#9fb8ff',
    base: { maxHp: 110, speed: 210, damage: 1.0, fireRate: 1.0, pickup: 1.0, armor: 0, regen: 0 },
    weapon: 'moon', size: 0.95,
  },
  {
    id: 'best', label: '你是最棒的', name: '冠军奶龙', emoji: '🏆',
    tagline: '奖项拿到手软',
    skillName: '冠军之力', skillDesc: '基础伤害 +25%，攻击有 25% 概率暴击（造成 2.3 倍伤害）',
    perk: 'champion', accent: '#ffd700',
    base: { maxHp: 100, speed: 210, damage: 1.25, fireRate: 1.0, pickup: 1.0, armor: 0, regen: 0 },
    weapon: 'star', size: 0.97,
  },
  {
    id: 'miss', label: '想你', name: '思念奶龙', emoji: '💗',
    tagline: '想你的人，隔老远都能吸过来',
    skillName: '思念引力', skillDesc: '拾取范围大幅扩大，经验球更快飞来，移动速度 +12%',
    perk: 'miss', accent: '#ff9ecd',
    base: { maxHp: 100, speed: 235, damage: 1.0, fireRate: 1.0, pickup: 2.4, armor: 0, regen: 0 },
    weapon: 'galaxy', size: 0.96,
  },
  {
    id: 'mua', label: 'mua', name: '飞吻奶龙', emoji: '💋',
    tagline: 'mua～ 爱心子弹发射！',
    skillName: '爱心飞吻', skillDesc: '开场武器换成会自动追踪敌人的爱心飞吻，攻击速度 +20%',
    perk: 'kiss', accent: '#ff6b9d',
    base: { maxHp: 100, speed: 210, damage: 1.0, fireRate: 1.2, pickup: 1.0, armor: 0, regen: 0 },
    weapon: 'heart', size: 0.95,
  },
  {
    id: 'boss', label: '奶霸', name: '奶霸', emoji: '👑',
    tagline: '堕落神明 · 万龙之王',
    skillName: '万龙之王', skillDesc: '被动「龙威」：所受伤害额外 -25%；每 9 秒展开黑羽喷出 8 枚追踪龙焰弹（附带灼烧），并获得 1.5 秒无敌与 8% 最大生命回复',
    perk: 'titan', accent: '#ffcf5c', boss: true,
    base: { maxHp: 190, speed: 215, damage: 1.3, fireRate: 1.15, pickup: 1.5, armor: 5, regen: 0 },
    weapon: 'crown', size: 1.2,
  },
];

export const getCharacter = (id) => CHARACTERS.find(c => c.id === id) || CHARACTERS[0];
