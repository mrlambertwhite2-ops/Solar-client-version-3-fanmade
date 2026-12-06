// Host-side anti-cheat. The host owns HP, damage, items and cooldowns, so god mode /
// damage hacks on a client do nothing. Movement is reported by each client, so every
// position update is checked here: speed hacks, teleports, flying, hovering, noclip,
// leaving the arena and message spam. Bad updates are rejected (the cheater is pulled
// back), and players who keep cheating are kicked and banned from the room.
import { BASE_SPEED, JUMP_V, GRAVITY, ITEMS, ARENA, RADIUS, HEIGHT } from './config.js';
import { BOXES, groundAt } from './world.js';

const KICK_SCORE = 12;          // violation points before a kick
const DECAY_PER_SEC = 0.5;      // points forgiven per second of clean play
const MSG_PER_SEC = 80;         // max messages a client may send per second
const SLACK = 1.5;              // metres of free movement per update (lag / rounding)

export class AntiCheat {
  constructor(onViolation) {
    this.onViolation = onViolation;   // (player, reason, points) => void
  }

  reset(p, t) {
    p.ac = p.ac || { score: 0, warned: 0 };
    Object.assign(p.ac, {
      last: { ...p.pos }, lastT: t, budget: 3, takeoffY: p.pos.y, hover: 0, graceUntil: t + 1.5, win: t, n: 0,
    });
  }

  // after the host moves or launches a player itself (respawn, throw, explosion, map change)
  grace(p, t, sec = 2.5) { if (p.ac) { p.ac.graceUntil = Math.max(p.ac.graceUntil, t + sec); p.ac.last = { ...p.pos }; } }

  decay(p, dt) { if (p.ac && p.ac.score > 0) p.ac.score = Math.max(0, p.ac.score - DECAY_PER_SEC * dt); }

  // message flood protection; returns false if this message must be dropped
  rate(p, t) {
    const a = p.ac;
    if (t - a.win >= 1) { a.win = t; a.n = 0; }
    a.n++;
    if (a.n === MSG_PER_SEC + 1) this.onViolation(p, 'ส่งข้อมูลถี่ผิดปกติ', 2);
    return a.n <= MSG_PER_SEC;
  }

  // validate a reported position; returns the position to accept, or null to reject it
  checkMove(p, q, t, state) {
    const a = p.ac;
    const dt = Math.max(0, t - a.lastT);
    a.lastT = t; a.now = t;
    const grace = t < a.graceUntil || state.nuke || state.dead;

    // allowed horizontal speed right now
    const speed = BASE_SPEED * (state.rage ? ITEMS.mask.speedMul : 1) * (state.water ? ITEMS.water.speedMul : 1) * 1.25;
    a.budget = Math.min(a.budget + speed * dt, speed * 1.2 + SLACK);   // movement allowance builds up over time

    // outside the arena
    if (Math.abs(q.x) > ARENA + 1 || Math.abs(q.z) > ARENA + 1 || q.y < -1 || q.y > 60) return this.reject(p, 'ออกนอกแมพ', 3);

    const dist = Math.hypot(q.x - a.last.x, q.z - a.last.z);
    if (!grace && dist > a.budget + SLACK) return this.reject(p, dist > 15 ? 'วาร์ป' : 'วิ่งเร็วเกิน', dist > 15 ? 3 : 2);
    a.budget = Math.max(0, a.budget - dist);

    if (!grace) {
      // noclip: standing inside a solid box
      for (const k of BOXES) {
        if (Math.abs(q.x - k.x) < k.w / 2 - RADIUS * 0.25 && Math.abs(q.z - k.z) < k.d / 2 - RADIUS * 0.25 &&
            q.y < k.y + k.h - 0.5 && q.y + HEIGHT > k.y + 0.2) return this.reject(p, 'เดินทะลุกำแพง', 2);
      }
      // flying: higher above the take-off point than a jump can reach
      const ground = groundAt(q.x, q.z, q.y + 0.01, RADIUS * 0.7);
      const h = q.y - ground;
      if (h <= 0.3) a.takeoffY = q.y;
      const jv = JUMP_V * (state.water ? Math.sqrt(ITEMS.water.jumpMul) : 1);
      const maxJump = (jv * jv) / (2 * GRAVITY) + 0.8;
      if (q.y - a.takeoffY > maxJump) return this.reject(p, 'บิน', 3);
      // hovering: in the air but not falling (gravity always moves you up or down)
      if (h > 0.5 && Math.abs(q.y - a.last.y) < 0.03) a.hover += dt; else a.hover = 0;
      if (a.hover > 0.6) { a.hover = 0; return this.reject(p, 'ลอยค้างกลางอากาศ', 2); }
    } else {
      a.takeoffY = q.y;   // knocked into the air by the host: measure any further climb from here
      a.hover = 0;
    }
    a.last = { ...q };
    return q;
  }

  reject(p, reason, points) {
    const a = p.ac;
    // one incident = one penalty: updates still in flight before the pull-back arrives are
    // rejected without extra points, so a single lag spike never gets anyone kicked
    if (!(a.now < a.quietUntil)) { this.onViolation(p, reason, points); a.quietUntil = a.now + 0.6; }
    return null;
  }

  shouldKick(p) { return p.ac && p.ac.score >= KICK_SCORE; }
}
