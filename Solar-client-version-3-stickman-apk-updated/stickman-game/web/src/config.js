// Shared game constants (used by the host's authoritative logic and by every client).
import tntImg from '../assets/tnt.png';
import phoneImg from '../assets/phone.png';
import waterImg from '../assets/water.png';
import grapesImg from '../assets/grapes.png';
import maskImg from '../assets/mask.png';
import nukeImg from '../assets/nuke.png';
import clipperImg from '../assets/clipper.png';
import swordImg from '../assets/sword.png';
import shovelGlb from '../assets/shovel.glb';
import sigmaGlb from '../assets/sigma.glb';
export { shovelGlb, sigmaGlb };
export { default as swordSound } from '../assets/sword-swing.mp3';
export { default as nukeSiren } from '../assets/nuke-siren.mp3';   // first 20 s of the siren

export const MAX_HP = 100;
export const GRAVITY = 25;
export const BASE_SPEED = 6;
export const JUMP_V = 9;                 // ~1.6 m jump
export const RADIUS = 0.4;
export const HEIGHT = 1.8;
export const ARENA = 44;                 // half size of the play area
export const RESPAWN_TIME = 3;
export const MAP_TIME = 600;              // each map lasts 10 minutes
export const VOTE_TIME = 30;              // voting for the next map opens in the last 30 s

// punch: range/forgiveness widened so hits land; cooldown +0.1 s (was 0.45)
export const PUNCH = { damage: 10, range: 2.4, cooldown: 0.55, knock: 6 };

// Shovel: hold to wind up (2 s = full power). Damage and stun grow with the wind-up time.
export const SHOVEL = {
  chargeTime: 2, minDamage: 5, maxDamage: 25,
  maxStun: 2, minStunFrac: 0.3,       // stun = maxStun * frac^2, none under 30% charge
  stunImmune: 3,                      // after a stun ends the victim can't be stunned again for 3 s
  cooldown: 1.2, range: 2.7, knock: 7, moveMul: 0.55, swingTime: 0.4,
};

// Sigma Gang: hold to throw further. A hit = dizzy + poison (-5 HP every 0.5 s for 2.5 s, no stacking)
export const SIGMA = {
  chargeTime: 1.5, minDist: 6, maxDist: 24, angle: 0.6, cooldown: 4, moveMul: 0.7,
  dizzyTime: 4, poisonTick: 0.5, poisonDamage: 5, poisonTime: 2.5, hitRadius: 1.1, throwTime: 0.4,
};

// bots are tuned to be beatable
export const BOT = { speedMul: 0.62, damageMul: 0.7, punchRate: 1.1, aimError: 0.55, reactTime: 0.35, itemRate: 0.6 };

// small emoji icon for items that have no picture
function emojiIcon(ch) {
  const c = document.createElement('canvas'); c.width = c.height = 128;
  const x = c.getContext('2d');
  x.font = '92px "Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif';
  x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillText(ch, 64, 70);
  return c.toDataURL();
}

export const ITEMS = {
  tnt: {
    name: 'TNT', img: tntImg, cooldown: 5,
    damage: 20, radius: 4,
    desc: 'วางลงพื้น ระเบิด 20 ดาเมจ',
  },
  phone: {
    name: 'OPPO A5 Pro', img: phoneImg, cooldown: 10,
    damage: 100, callTime: 2, distance: 12, busSpeed: 32, busLen: 80,
    desc: 'โทรเรียกรถโรงเรียน 100 ดาเมจ',
  },
  water: {
    name: 'น้ำสิงห์', img: waterImg, cooldown: 120,
    drinkTime: 1.2, buff: 60, speedMul: 1, jumpMul: 5, throwDamage: 20, grabRange: 7,
    desc: 'กระโดด x5 มือยาว จับโยน 20',
  },
  grapes: {
    name: 'องุ่นเขียว', img: grapesImg, cooldown: 50,
    eatTime: 1, buff: 20,
    desc: 'เมา อมตะ 20 วิ',
  },
  mask: {
    name: 'หน้ากาก Fake Smile', img: maskImg, cooldown: 80,
    sadTime: 3, surviveChance: 0.3, wearTime: 60,
    regenTime: 30, regenPerSec: 6, punchDamage: 20, speedMul: 1.8,
    desc: 'เศร้า 70% ตาย / 30% รอด กลายเป็นร่างโมโห',
  },
  clipper: {
    name: 'ที่โกนหัว', img: clipperImg, cooldown: 2,
    range: 1.7, shameTime: 30, sunDamagePerSec: 4,
    desc: 'เข้าใกล้คนอื่นเพื่อโกนหัว เขาต้องหลบแดด',
  },
  sword: {
    name: 'ดาบเพชร', img: swordImg, cooldown: 0,
    damage: 15, range: 2.4, knock: 18, knockUp: 8,
    desc: 'ตี 15 ดาเมจ ศัตรูกระเด็นไกล',
  },
  shovel: {
    name: 'พลั่ว', img: emojiIcon('⛏️'), cooldown: 0,
    desc: 'กดค้างเพื่อง้าง 2 วิ ปล่อยเพื่อตี ดาเมจสูงสุด 25 + สตั้น 2 วิ',
  },
  sigma: {
    name: 'Sigma Gang', img: emojiIcon('🐷'), cooldown: 0,
    desc: 'กดค้างเพื่อปาไกลขึ้น โดนแล้วเมา + ติดพิษ',
  },
  nuke: {
    name: 'นิวเคลียร์', img: nukeImg, cooldown: 80, chance: 0.05,
    riseTime: 1.4, hangTime: 0.5, fallTime: 0.6, height: 30, flash: 2,
    desc: 'กดแล้วทุกคนตาย',
  },
};
export const ITEM_KEYS = Object.keys(ITEMS);
export const FIRST_ITEM = 'tnt';

export const COLORS = ['#ff4d4d', '#3d8bff', '#33cc66', '#ffcc00', '#c056ff', '#ff8a00', '#00d5d5', '#ffffff'];

export const PEER_PREFIX = 'stkbrawl3d-';
// ?peerhost=...&peerport=... lets you use your own PeerJS server instead of the free cloud one
const q = new URLSearchParams(location.search);
export const PEER_OPTIONS = {
  debug: 1,
  ...(q.get('peerhost') ? { host: q.get('peerhost'), port: +(q.get('peerport') || 9000), path: '/', secure: q.get('peersecure') === '1' } : {}),
  config: {
    iceServers: [
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'stun:stun1.l.google.com:19302' },
      { urls: 'stun:global.stun.twilio.com:3478' },
    ],
  },
};
