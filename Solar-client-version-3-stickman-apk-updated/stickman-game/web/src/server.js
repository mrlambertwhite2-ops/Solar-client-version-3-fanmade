// Authoritative game logic. Runs only on the host's phone (or in solo mode).
// Clients own their movement; the host owns HP, items, cooldowns, deaths and hazards.
import { ITEMS, ITEM_KEYS, FIRST_ITEM, MAX_HP, PUNCH, SHOVEL, SIGMA, BOT, RESPAWN_TIME, BASE_SPEED, JUMP_V, HEIGHT, MAP_TIME, VOTE_TIME } from './config.js';
import { AntiCheat } from './anticheat.js';
import { stepBody, randomSpawn, groundAt, inShade, BOXES, TREES, SHELTERS, MAPS, setMap, mapIndex } from './world.js';

const now = () => performance.now() / 1000;
const BOT_NAMES = ['บอทสมชาย', 'บอทมานี', 'บอทปิติ', 'บอทชูใจ', 'บอทวีระ'];
let nextEnt = 1;

export class Server {
  constructor(send) {
    this.send = send;          // send(toId | null, msg)  null = everyone
    this.players = new Map();
    this.tnts = [];
    this.buses = [];
    this.sigs = [];            // Sigma Gang projectiles in flight
    this.pending = [];         // delayed actions {at, fn}
    this.snapTimer = 0;
    setMap(0);
    this.mapEnd = now() + MAP_TIME;
    this.voting = false;
    this.votes = new Map();     // playerId -> map index
    this.ac = new AntiCheat((p, reason, pts) => this.violation(p, reason, pts));
    this.onKick = null;         // set by the network layer: (playerId, reason) => void
  }

  // ---------- anti-cheat ----------
  violation(p, reason, pts) {
    if (p.bot || p.id === 'host' || !this.players.has(p.id)) return;
    p.ac.score += pts;
    this.send(p.id, { t: 'cheat', reason });
    if (this.ac.shouldKick(p)) this.kick(p, reason);
  }

  kick(p, reason) {
    this.feed(`🚫 ${p.name} ถูกเตะออก (ใช้โปร: ${reason})`);
    this.onKick?.(p.id, reason, p.name);
    this.removePlayer(p.id, true);
  }

  // the host moved this player itself: tell the client and relax the movement checks briefly
  teleport(p, grace = 2.5) {
    this.send(p.id, { t: 'tp', p: [p.pos.x, p.pos.y, p.pos.z] });
    this.ac.grace(p, now(), grace);
  }

  // ---------- map rotation ----------
  voteCounts() {
    const c = MAPS.map(() => 0);
    for (const [id, m] of this.votes) if (this.players.has(id)) c[m]++;
    return c;
  }

  changeMap() {
    const c = this.voteCounts(), best = Math.max(...c);
    let pick;
    if (best === 0) {                       // nobody voted: random other map
      const others = MAPS.map((_, i) => i).filter(i => i !== mapIndex);
      pick = others[Math.floor(Math.random() * others.length)];
    } else {                                // most votes wins, ties broken at random
      const top = c.map((n, i) => (n === best ? i : -1)).filter(i => i >= 0);
      pick = top[Math.floor(Math.random() * top.length)];
    }
    setMap(pick);
    this.voting = false; this.votes.clear();
    this.mapEnd = now() + MAP_TIME;
    this.tnts = []; this.buses = []; this.sigs = [];
    this.fx({ k: 'map', i: pick });
    this.feed(`🗺️ เปลี่ยนแมพ: ${MAPS[pick].emoji} ${MAPS[pick].name}`);
    for (const p of this.players.values()) {
      this.release(p); p.grabbedBy = 0; p.nuke = null; p.charging = null;
      p.pos = randomSpawn(); p.v = { x: 0, y: 0, z: 0 };
      this.teleport(p);
    }
  }

  // ---------- players ----------
  addPlayer(id, name, color, bot = false) {
    const sp = randomSpawn();
    const p = {
      id, name: String(name || 'Player').slice(0, 12), color, bot,
      pos: sp, v: { x: 0, y: 0, z: 0 }, onGround: true, ry: 0, mv: 0,
      hp: MAX_HP, dead: false, respawnAt: 0,
      item: FIRST_ITEM, cd: {}, punchAt: 0,
      act: '', actUntil: 0, waterUntil: 0, drunkUntil: 0,
      maskUntil: 0, sadUntil: 0, rageUntil: 0, regenUntil: 0,
      shameUntil: 0, hair: -1, shavedBy: null, nuke: null,
      grabbedBy: 0, grabbing: 0, grabAt: 0,
      kills: 0, deaths: 0,
      charging: null, wcMax: PUNCH.cooldown,
      stunUntil: 0, stunImmuneUntil: 0, dizzyUntil: 0, poisonUntil: 0, poisonBy: null, poisonNext: 0,
      ai: { next: 0, dir: 0, jumpAt: 0, weaponAt: 0, chargeFor: 0, seenAt: 0, seen: null, nukeAt: 0 },
    };
    this.players.set(id, p);
    this.ac.reset(p, now());
    this.send(id, { t: 'tp', p: [sp.x, sp.y, sp.z] });
    this.feed(`${p.name} เข้าร่วม`);
    return p;
  }

  addBot() {
    const id = 'bot' + nextEnt++;
    const n = [...this.players.values()].filter(p => p.bot).length;
    this.addPlayer(id, BOT_NAMES[n % BOT_NAMES.length], ['#ff8a00', '#c056ff', '#00d5d5', '#33cc66', '#ffcc00'][n % 5], true);
  }

  removePlayer(id, quiet = false) {
    const p = this.players.get(id);
    if (!p) return;
    this.release(p);
    for (const o of this.players.values()) if (o.grabbing === id) { o.grabbing = 0; }
    this.players.delete(id);
    if (!quiet) this.feed(`${p.name} ออกจากห้อง`);
  }

  feed(msg) { this.send(null, { t: 'feed', msg }); }
  fx(msg) { msg.t = 'fx'; this.send(null, msg); }

  // ---------- messages from clients ----------
  onMessage(id, m) {
    const p = this.players.get(id);
    if (!p || !m || typeof m !== 'object') return;
    const t = now();
    if (!p.bot && !this.ac.rate(p, t)) return;          // flood protection
    switch (m.t) {
      case 'st': {
        if (!Array.isArray(m.p) || m.p.length !== 3 || !m.p.every(Number.isFinite)) return;
        const ry = Number(m.ry);
        if (Number.isFinite(ry)) p.ry = ry;
        p.mv = Math.max(0, Math.min(8, Number(m.mv) || 0)); p.onGround = !!m.g;
        if (p.grabbedBy || p.dead) return;               // the host positions these players itself
        const q = { x: m.p[0], y: m.p[1], z: m.p[2] };
        const ok = id === 'host' ? q : this.ac.checkMove(p, q, t, {
          rage: t < p.rageUntil, water: t < p.waterUntil, nuke: !!p.nuke || p.act === 'nuke', dead: p.dead,
        });
        if (ok) p.pos = ok;
        else if (t - (p.ac.lastFix || 0) > 0.3) {         // pull the cheater back to the last good spot
          p.ac.lastFix = t;
          p.pos = { ...p.ac.last };
          this.send(id, { t: 'tp', p: [p.pos.x, p.pos.y, p.pos.z] });
        }
        break;
      }
      case 'atk': this.attack(p); break;
      case 'cs': this.chargeStart(p); break;      // hold: start winding up (shovel / sigma)
      case 'cr': this.chargeRelease(p); break;    // release: swing / throw
      case 'use': this.useItem(p); break;
      case 'vote':
        if (Number.isInteger(m.m) && m.m >= 0 && m.m < MAPS.length) { if (this.voting) this.votes.set(id, m.m); }
        else this.violation(p, 'ส่งคำสั่งปลอม', 3);
        break;
      default:
        // items, HP, kills and cooldowns can only be changed by the host. A client sending any
        // other command (e.g. "give me the nuke", "set hp") is trying to cheat.
        this.violation(p, 'พยายามเสกของ/ส่งคำสั่งปลอม', 4);
    }
  }

  fwd(p) { return { x: Math.sin(p.ry), z: Math.cos(p.ry) }; }

  // nobody can touch you while drunk (grapes)
  immune(o) { return now() < o.drunkUntil; }

  stunned(p) { return now() < p.stunUntil; }

  canAct(p) { return !p.dead && !p.grabbedBy && !this.stunned(p) && now() >= p.actUntil; }

  // punch, or with the water buff: grab / throw
  attack(p) {
    const t = now();
    if (p.dead || p.grabbedBy || this.stunned(p) || t < p.punchAt) return;
    if (p.item === 'shovel' || p.item === 'sigma') return;   // these use hold-to-charge (cs / cr)
    p.punchAt = t + PUNCH.cooldown; p.wcMax = PUNCH.cooldown;
    if (p.grabbing) { this.throwHeld(p); return; }
    const f = this.fwd(p);
    const buffed = t < p.waterUntil;
    if (buffed) {
      const target = this.findTarget(p, f, ITEMS.water.grabRange, 0.4);
      if (target) {
        p.grabbing = target.id; p.grabAt = t;
        target.grabbedBy = p.id;
        this.release(target);
        this.setAct(p, 'grab', 0.4);
        this.fx({ k: 'grab', a: p.id, b: target.id });
        return;
      }
    }
    const bm = p.bot ? BOT.damageMul : 1;
    const sword = p.item === 'sword', sw = ITEMS.sword;
    this.setAct(p, sword ? 'swing' : 'punch', sword ? 0.3 : 0.25);
    if (sword) this.fx({ k: 'swing', id: p.id });
    if (sword) {   // diamond sword: no skill, just a big knockback hit
      const target = this.findTarget(p, f, p.bot ? sw.range : sw.range + 0.3, 0.0);
      const dmg = Math.round((t < p.rageUntil ? Math.max(sw.damage, ITEMS.mask.punchDamage) : sw.damage) * bm);
      if (target) { this.impact(target, p, 'sword', 1); this.damage(target, dmg, p, '🗡️', { x: f.x * sw.knock, y: sw.knockUp, z: f.z * sw.knock }); }
      return;
    }
    // punch: wide cone + a little lag forgiveness so hits actually land
    const target = this.findTarget(p, f, buffed ? 4 : p.bot ? 1.9 : PUNCH.range, -0.1);
    const dmg = Math.round((t < p.rageUntil ? ITEMS.mask.punchDamage : PUNCH.damage) * bm);
    if (target) {
      this.impact(target, p, 'punch', t < p.rageUntil ? 1 : 0.6);
      this.damage(target, dmg, p, t < p.rageUntil ? '😡' : '👊', { x: f.x * PUNCH.knock, y: 4, z: f.z * PUNCH.knock });
    }
  }

  // hit effect (sparks + sound + shake) shown to everybody
  impact(o, from, kind, power) {
    this.fx({ k: 'impact', id: o.id, a: from.id, w: kind, n: power, p: [o.pos.x, o.pos.y + 1.2, o.pos.z] });
  }

  // nearest target in front of p. Targets very close always count; the cone check is only
  // for far ones. Non-bot attackers get a little extra reach to make up for network lag.
  findTarget(p, f, range, minDot) {
    const tol = p.bot ? 0 : 0.35;
    let best = null, bs = Infinity;
    for (const o of this.players.values()) {
      if (o === p || o.dead || o.grabbedBy || this.immune(o)) continue;
      const dx = o.pos.x - p.pos.x, dz = o.pos.z - p.pos.z, dy = o.pos.y - p.pos.y;
      const d = Math.hypot(dx, dz);
      if (d > range + tol || Math.abs(dy) > 2.2) continue;
      const dot = d < 0.01 ? 1 : (dx * f.x + dz * f.z) / d;
      if (d > 1.0 && dot < minDot) continue;
      const score = d * (2 - dot);
      if (score < bs) { bs = score; best = o; }
    }
    return best;
  }

  // ---------- hold-to-charge weapons: shovel + Sigma Gang ----------
  chargeStart(p) {
    const t = now();
    if (p.charging || (p.item !== 'shovel' && p.item !== 'sigma')) return;
    if (!this.canAct(p) || p.grabbing || t < p.punchAt) return;
    p.charging = { t0: t, kind: p.item };
    this.setAct(p, 'charge', 30);
  }

  cancelCharge(p) {
    if (!p.charging) return;
    p.charging = null;
    if (p.act === 'charge') p.act = '';
  }

  chargeFrac(p, t = now()) {
    if (!p.charging) return -1;
    const full = p.charging.kind === 'shovel' ? SHOVEL.chargeTime : SIGMA.chargeTime;
    return Math.max(0, Math.min(1, (t - p.charging.t0) / full));
  }

  chargeRelease(p) {
    const c = p.charging;
    if (!c) return;
    const t = now();
    const frac = this.chargeFrac(p, t);
    p.charging = null; p.act = '';
    if (p.dead || p.grabbedBy || this.stunned(p) || p.item !== c.kind) return;
    const f = this.fwd(p);
    if (c.kind === 'shovel') {
      const dmgBase = SHOVEL.minDamage + (SHOVEL.maxDamage - SHOVEL.minDamage) * frac;
      const bm = p.bot ? BOT.damageMul : 1;
      p.punchAt = t + SHOVEL.cooldown; p.wcMax = SHOVEL.cooldown;
      this.setAct(p, 'shovel', SHOVEL.swingTime);
      this.fx({ k: 'swing', id: p.id });
      const target = this.findTarget(p, f, SHOVEL.range, 0.0);
      if (!target) return;
      const stun = frac >= SHOVEL.minStunFrac ? SHOVEL.maxStun * frac * frac : 0;
      this.impact(target, p, 'shovel', 0.5 + frac);
      const k = SHOVEL.knock * (0.4 + 0.6 * frac);
      this.damage(target, Math.round(dmgBase * bm), p, '⛏️', { x: f.x * k, y: 3 + 3 * frac, z: f.z * k });
      if (stun >= 0.3 && !target.dead) this.applyStun(target, stun);
    } else {
      const dist = SIGMA.minDist + (SIGMA.maxDist - SIGMA.minDist) * frac;
      // launch speed that lands `dist` metres away, accounting for the 2.1 m release height
      const cs = Math.cos(SIGMA.angle), sn = Math.sin(SIGMA.angle);
      const rangeOf = (u) => u * cs * (u * sn + Math.sqrt(u * u * sn * sn + 2 * 25 * 2.1)) / 25;
      let lo = 3, hi = 60;
      for (let i = 0; i < 24; i++) { const mid = (lo + hi) / 2; if (rangeOf(mid) < dist) lo = mid; else hi = mid; }
      const v = (lo + hi) / 2;
      const e = {
        id: nextEnt++, owner: p.id, age: 0,
        p: { x: p.pos.x + f.x * 0.5, y: p.pos.y + 2.1, z: p.pos.z + f.z * 0.5 },
        v: { x: f.x * v * Math.cos(SIGMA.angle), y: v * Math.sin(SIGMA.angle), z: f.z * v * Math.cos(SIGMA.angle) },
      };
      this.sigs.push(e);
      p.punchAt = t + SIGMA.cooldown; p.wcMax = SIGMA.cooldown;
      this.setAct(p, 'sigthrow', SIGMA.throwTime);
      this.fx({ k: 'sig', id: e.id, o: p.id, p: [e.p.x, e.p.y, e.p.z], v: [e.v.x, e.v.y, e.v.z] });
    }
  }

  // stun: frozen (no move / attack / items) for `dur`; then 3 s of stun immunity so nobody can chain-stun
  applyStun(o, dur) {
    const t = now();
    if (o.dead || this.immune(o) || t < o.stunImmuneUntil) return;
    o.stunUntil = t + dur;
    o.stunImmuneUntil = o.stunUntil + SHOVEL.stunImmune;
    this.cancelCharge(o); this.release(o); o.act = '';
    this.fx({ k: 'stun', id: o.id, d: dur });
  }

  tickSig(dt) {
    for (let i = this.sigs.length - 1; i >= 0; i--) {
      const e = this.sigs[i];
      let done = false;
      for (let sub = 0; sub < 2 && !done; sub++) {
        const h = dt / 2;
        e.v.y -= 25 * h;
        e.p.x += e.v.x * h; e.p.y += e.v.y * h; e.p.z += e.v.z * h;
        e.age += h;
        for (const o of this.players.values()) {
          if (o.id === e.owner || o.dead) continue;
          if (Math.hypot(o.pos.x - e.p.x, o.pos.z - e.p.z) < SIGMA.hitRadius && e.p.y > o.pos.y - 0.3 && e.p.y < o.pos.y + HEIGHT + 0.5) {
            this.sigHit(e, o); done = true; break;
          }
        }
        if (done) break;
        const wall = BOXES.some(k => Math.abs(e.p.x - k.x) < k.w / 2 && Math.abs(e.p.z - k.z) < k.d / 2 && e.p.y > k.y && e.p.y < k.y + k.h);
        if (wall || e.p.y <= groundAt(e.p.x, e.p.z, e.p.y + 0.6) || e.age > 4) {
          this.fx({ k: 'sigend', id: e.id, p: [e.p.x, Math.max(0, e.p.y), e.p.z] });
          done = true;
        }
      }
      if (done) this.sigs.splice(i, 1);
    }
  }

  sigHit(e, o) {
    const t = now();
    this.fx({ k: 'sigend', id: e.id, p: [e.p.x, e.p.y, e.p.z], hit: o.id });
    if (this.immune(o)) { this.fx({ k: 'immune', id: o.id }); return; }
    o.dizzyUntil = t + SIGMA.dizzyTime;
    o.poisonUntil = t + SIGMA.poisonTime;       // refreshed, never stacked
    o.poisonBy = e.owner; o.poisonNext = t + SIGMA.poisonTick;
    this.fx({ k: 'say', id: o.id, s: '🥴☠️ เมา + พิษ!' });
    const from = this.players.get(e.owner);
    if (from) this.feed(`🐷 ${from.name} ปา Sigma Gang ใส่ ${o.name}`);
  }

  throwHeld(p) {
    const o = this.players.get(p.grabbing);
    p.grabbing = 0;
    if (!o) return;
    o.grabbedBy = 0;
    const f = this.fwd(p);
    this.setAct(p, 'throw', 0.35);
    // start it from the hand so it flies out in front
    o.pos = { x: p.pos.x + f.x * 2, y: p.pos.y + 2.5, z: p.pos.z + f.z * 2 };
    this.teleport(o, 3);
    this.damage(o, ITEMS.water.throwDamage, p, '🤾', { x: f.x * 20, y: 11, z: f.z * 20 }, true);
  }

  release(p) { // p lets go of whoever it holds
    if (!p.grabbing) return;
    const o = this.players.get(p.grabbing);
    if (o) o.grabbedBy = 0;
    p.grabbing = 0;
  }

  setAct(p, act, dur) { p.act = act; p.actUntil = now() + dur; }

  useItem(p) {
    if (p.item === 'sword') { this.attack(p); return; }   // the item button swings too
    if (p.item === 'shovel' || p.item === 'sigma') return;  // hold-to-charge, see chargeStart
    const t = now();
    if (!this.canAct(p) || p.grabbing) return;
    const it = ITEMS[p.item];
    if ((p.cd[p.item] || 0) > t) return;
    p.cd[p.item] = t + it.cooldown;
    const f = this.fwd(p);
    switch (p.item) {
      case 'tnt': {
        this.setAct(p, 'drop', 0.3);
        const e = { id: nextEnt++, owner: p.id, p: { x: p.pos.x + f.x * 0.9, y: p.pos.y + 1.1, z: p.pos.z + f.z * 0.9 }, v: { x: f.x * 3, y: 2.5, z: f.z * 3 }, onGround: false };
        this.tnts.push(e);
        this.fx({ k: 'tnt', id: e.id, p: [e.p.x, e.p.y, e.p.z], v: [e.v.x, e.v.y, e.v.z] });
        break;
      }
      case 'phone': {
        this.setAct(p, 'call', it.callTime);
        const target = { x: p.pos.x + f.x * it.distance, z: p.pos.z + f.z * it.distance };
        const dir = { x: f.z, z: -f.x };   // bus crosses in front of the caller
        const id = nextEnt++;
        // only the caller sees where the bus will come
        this.send(p.id, { t: 'fx', k: 'warn', id, p: [target.x, target.z], d: [dir.x, dir.z], time: it.callTime, len: it.busLen });
        this.later(it.callTime, () => {
          const start = { x: target.x - dir.x * it.busLen / 2, z: target.z - dir.z * it.busLen / 2 };
          this.buses.push({ id, owner: p.id, start, dir, t: 0, hit: new Set() });
          this.fx({ k: 'bus', id, p: [start.x, start.z], d: [dir.x, dir.z], speed: it.busSpeed, len: it.busLen });
        });
        break;
      }
      case 'water':
        this.setAct(p, 'drink', it.drinkTime);
        p.waterUntil = t + it.drinkTime + it.buff;
        this.fx({ k: 'say', id: p.id, s: '💧 สดชื่น!' });
        break;
      case 'grapes':
        this.setAct(p, 'eat', it.eatTime);
        p.drunkUntil = t + it.buff;
        this.release(p);
        this.fx({ k: 'say', id: p.id, s: '🥴 เมาองุ่น!' });
        break;
      case 'clipper': {
        p.cd.clipper = 0; // the button just tries to shave whoever is close
        let best = null, bd = it.range + 0.8;
        for (const o of this.players.values()) {
          const d = Math.hypot(o.pos.x - p.pos.x, o.pos.z - p.pos.z);
          if (o !== p && d < bd && this.canShave(o)) { bd = d; best = o; }
        }
        if (best) this.shave(p, best);
        break;
      }
      case 'nuke': {
        this.setAct(p, 'nuke', it.riseTime + it.hangTime + it.fallTime);
        p.nuke = { t0: t, y0: p.pos.y, x: p.pos.x, z: p.pos.z };
        this.release(p);
        this.fx({ k: 'nuke', id: p.id, time: it.riseTime + it.hangTime + it.fallTime });
        this.feed(`☢️ ${p.name} กำลังทิ้งนิวเคลียร์!`);
        this.later(it.riseTime + it.hangTime + it.fallTime, () => {
          p.nuke = null;
          if (!this.players.has(p.id) || p.dead) return;
          this.fx({ k: 'nukeboom', id: p.id, p: [p.pos.x, groundAt(p.pos.x, p.pos.z, p.pos.y + 0.5), p.pos.z], flash: it.flash });
          for (const o of this.players.values()) {
            if (o === p || o.dead) continue;
            o.hp = 0;
            this.kill(o, p, '☢️');
          }
        });
        break;
      }
      case 'mask': {
        this.setAct(p, 'wear', 0.6);
        const until = t + it.wearTime;
        p.maskUntil = until; p.sadUntil = t + it.sadTime;
        this.fx({ k: 'say', id: p.id, s: '😢 เศร้า...' });
        this.later(it.sadTime, () => {
          if (p.dead || p.maskUntil !== until || !this.players.has(p.id)) return;
          p.sadUntil = 0;
          if (Math.random() < it.surviveChance) {
            p.rageUntil = until; p.regenUntil = now() + it.regenTime;
            this.fx({ k: 'say', id: p.id, s: '😡 ร่างโมโห!' });
            this.fx({ k: 'rage', id: p.id });
          } else {
            this.fx({ k: 'say', id: p.id, s: '💔 เศร้าจนตาย' });
            p.hp = 0;
            this.kill(p, null, '😢', `${p.name} เศร้าจนตาย 😢`);
          }
        });
        break;
      }
    }
  }

  canShave(o) { return !o.dead && now() >= o.shameUntil && !this.immune(o); }

  shave(p, o) {
    const it = ITEMS.clipper;
    p.cd.clipper = now() + it.cooldown;
    o.hair = Math.floor(Math.random() * 6);
    o.shameUntil = now() + it.shameTime;
    o.shavedBy = p.id;
    this.setAct(p, 'shave', 0.5);
    this.fx({ k: 'shave', a: p.id, id: o.id });
    this.feed(`✂️ ${p.name} โกนหัว ${o.name}`);
  }

  later(sec, fn) { this.pending.push({ at: now() + sec, fn }); }

  damage(o, amount, from, icon, knock, ignoreImmune = false) {
    if (o.dead) return;
    if (this.immune(o) && !ignoreImmune) {
      this.fx({ k: 'immune', id: o.id });
      return;
    }
    if (this.immune(o)) amount = 0; // thrown while immune: flies but no damage
    o.hp = Math.max(0, o.hp - amount);
    if (amount) this.fx({ k: 'hit', id: o.id, n: amount });
    if (knock) this.launch(o, knock);
    if (o.hp <= 0) this.kill(o, from, icon);
  }

  launch(o, v) {
    if (o.bot) { o.v = { ...v }; o.onGround = false; o.pos.y += 0.05; }
    else { this.send(o.id, { t: 'launch', v: [v.x, v.y, v.z] }); this.ac.grace(o, now(), 3); }
  }

  kill(o, from, icon, msg) {
    o.dead = true; o.deaths++;
    o.respawnAt = now() + RESPAWN_TIME;
    this.release(o);
    if (o.grabbedBy) { const g = this.players.get(o.grabbedBy); if (g) g.grabbing = 0; o.grabbedBy = 0; }
    o.waterUntil = 0; o.drunkUntil = 0; o.act = '';
    o.maskUntil = 0; o.sadUntil = 0; o.rageUntil = 0; o.regenUntil = 0;
    o.shameUntil = 0; o.hair = -1; o.nuke = null;
    o.charging = null; o.stunUntil = 0; o.stunImmuneUntil = 0; o.dizzyUntil = 0; o.poisonUntil = 0;
    if (from && from !== o) from.kills++;
    this.feed(msg || (from && from !== o ? `${from.name} ${icon} ${o.name}` : `${o.name} ตาย`));
  }

  rollItem(old) {
    if (old !== 'nuke' && Math.random() < ITEMS.nuke.chance) return 'nuke';   // 5% jackpot
    const choices = ITEM_KEYS.filter(k => k !== old && k !== 'nuke');
    return choices[Math.floor(Math.random() * choices.length)];
  }

  respawn(o) {
    o.item = this.rollItem(o.item);
    o.cd = {}; o.hp = MAX_HP; o.dead = false; o.punchAt = 0; o.charging = null;
    o.pos = randomSpawn(); o.v = { x: 0, y: 0, z: 0 };
    this.teleport(o);
    this.send(o.id, { t: 'newItem', item: o.item });
    if (o.item === 'nuke') {   // everyone hears the siren when somebody gets the nuke
      this.fx({ k: 'nukeget', id: o.id });
      this.feed(`☢️ ${o.name} ได้นิวเคลียร์!`);
    }
  }

  // ---------- simulation ----------
  tick(dt) {
    const t = now();
    for (let i = this.pending.length - 1; i >= 0; i--) {
      if (this.pending[i].at <= t) { const a = this.pending.splice(i, 1)[0]; a.fn(); }
    }
    for (const p of this.players.values()) {
      if (p.dead && t >= p.respawnAt) this.respawn(p);
      this.ac.decay(p, dt);
      if (p.grabbedBy || p.nuke) this.ac.grace(p, t, 2);
      if (p.act && t >= p.actUntil) p.act = '';
      if (p.charging && (p.dead || p.grabbedBy || p.item !== p.charging.kind || this.stunned(p))) this.cancelCharge(p);
      if (!p.dead && t < p.poisonUntil + 0.05 && t >= p.poisonNext) {   // Sigma poison: -5 every 0.5 s for 2.5 s
        p.poisonNext += SIGMA.poisonTick;
        if (!this.immune(p)) {
          p.hp = Math.max(0, p.hp - SIGMA.poisonDamage);
          this.fx({ k: 'hit', id: p.id, n: SIGMA.poisonDamage });
          if (p.hp <= 0) this.kill(p, this.players.get(p.poisonBy), '☠️');
        }
      }
      if (!p.dead && t < p.regenUntil) p.hp = Math.min(MAX_HP, p.hp + ITEMS.mask.regenPerSec * dt);
      if (p.item === 'clipper' && !p.dead && !p.grabbedBy && (p.cd.clipper || 0) <= t) {
        for (const o of this.players.values()) {
          if (o !== p && this.canShave(o) && Math.hypot(o.pos.x - p.pos.x, o.pos.z - p.pos.z) < ITEMS.clipper.range && Math.abs(o.pos.y - p.pos.y) < 1.5) { this.shave(p, o); break; }
        }
      }
      if (!p.dead && t < p.shameUntil) {
        p.inSun = !inShade(p.pos.x, p.pos.y, p.pos.z);
        if (p.inSun) {
          p.hp -= ITEMS.clipper.sunDamagePerSec * dt;
          if (p.hp <= 0) { p.hp = 0; this.kill(p, this.players.get(p.shavedBy), '☀️', `${p.name} อายแดดจนตาย ☀️`); }
        }
      } else if (p.hair >= 0 && t >= p.shameUntil) { p.hair = -1; p.inSun = false; }
      if (p.bot && p.nuke) {
        const n = ITEMS.nuke, e = t - p.nuke.t0;
        p.pos.y = p.nuke.y0 + nukeHeight(e, n);
      }
      if (p.maskUntil && t >= p.maskUntil) {
        p.maskUntil = 0; p.rageUntil = 0; p.sadUntil = 0;
        this.fx({ k: 'say', id: p.id, s: '🎭 หน้ากากหล่น' });
      }
      // auto-throw if held too long, or drop if the buff ran out
      if (p.grabbing && (t - p.grabAt > 4 || t > p.waterUntil)) this.throwHeld(p);
      if (p.grabbedBy) {
        const g = this.players.get(p.grabbedBy);
        if (!g || g.dead) p.grabbedBy = 0;
        else {
          const f = this.fwd(g);
          p.pos = { x: g.pos.x + f.x * 1.6, y: g.pos.y + 2.2, z: g.pos.z + f.z * 1.6 };
        }
      }
      if (p.bot) this.botThink(p, dt, t);
    }
    this.tickTnt(dt);
    this.tickBus(dt);
    this.tickSig(dt);

    if (!this.voting && t >= this.mapEnd - VOTE_TIME) {
      this.voting = true; this.votes.clear();
      this.feed('🗳️ โหวตแมพถัดไปได้แล้ว! (30 วิ)');
      for (const p of this.players.values()) if (p.bot) this.votes.set(p.id, Math.floor(Math.random() * MAPS.length));
    }
    if (t >= this.mapEnd) this.changeMap();

    this.snapTimer -= dt;
    if (this.snapTimer <= 0) { this.snapTimer = 1 / 15; this.broadcastSnap(t); }
  }

  tickTnt(dt) {
    for (let i = this.tnts.length - 1; i >= 0; i--) {
      const e = this.tnts[i];
      e.v.y -= 25 * dt;
      e.p.x += e.v.x * dt; e.p.y += e.v.y * dt; e.p.z += e.v.z * dt;
      const g = groundAt(e.p.x, e.p.z, e.p.y + 0.6);
      if (e.p.y <= g && e.v.y < 0) {
        e.p.y = g;
        this.tnts.splice(i, 1);
        this.explode(e);
      }
    }
  }

  explode(e) {
    const it = ITEMS.tnt;
    this.fx({ k: 'boom', id: e.id, p: [e.p.x, e.p.y, e.p.z] });
    const owner = this.players.get(e.owner);
    for (const o of this.players.values()) {
      if (o.id === e.owner || o.dead) continue;
      const dx = o.pos.x - e.p.x, dy = o.pos.y + 0.9 - e.p.y, dz = o.pos.z - e.p.z;
      const d = Math.hypot(dx, dy, dz);
      if (d > it.radius) continue;
      const h = Math.hypot(dx, dz) || 1;
      this.damage(o, it.damage, owner, '🧨', { x: dx / h * 9, y: 8, z: dz / h * 9 });
    }
  }

  tickBus(dt) {
    const it = ITEMS.phone;
    for (let i = this.buses.length - 1; i >= 0; i--) {
      const b = this.buses[i];
      b.t += dt;
      const s = b.t * it.busSpeed;
      if (s > it.busLen + 6) { this.buses.splice(i, 1); continue; }
      const cx = b.start.x + b.dir.x * s, cz = b.start.z + b.dir.z * s;
      const owner = this.players.get(b.owner);
      for (const o of this.players.values()) {
        if (o.id === b.owner || o.dead || b.hit.has(o.id)) continue;
        const rx = o.pos.x - cx, rz = o.pos.z - cz;
        const along = rx * b.dir.x + rz * b.dir.z;
        const side = rx * -b.dir.z + rz * b.dir.x;
        if (Math.abs(along) < 5 && Math.abs(side) < 1.8 && o.pos.y < 3.3) {
          b.hit.add(o.id);
          this.damage(o, it.damage, owner, '🚌', { x: b.dir.x * 22 + Math.sign(side || 1) * -b.dir.z * 6, y: 12, z: b.dir.z * 22 + Math.sign(side || 1) * b.dir.x * 6 });
        }
      }
    }
  }

  // ---------- bots ----------
  // Tuned to be beatable: slower, they react late, miss on purpose, hit softer and
  // use their items less often. Shovel / Sigma bots wind up like a player does.
  botThink(p, dt, t) {
    const stunned = this.stunned(p);
    if (p.dead || p.grabbedBy || p.nuke) { p.mv = 0; return; }
    const ai = p.ai;
    let target = null, bd = Infinity;
    for (const o of this.players.values()) {
      if (o === p || o.dead) continue;
      const d = Math.hypot(o.pos.x - p.pos.x, o.pos.z - p.pos.z);
      if (d < bd) { bd = d; target = o; }
    }
    const buffed = t < p.waterUntil;
    let mx = 0, mz = 0;
    const shamed = t < p.shameUntil && p.inSun;
    if (stunned) {
      // frozen: no thinking
    } else if (shamed) {   // run for the nearest shade
      let sx = 0, sz = 0, sd = Infinity;
      for (const [x, z] of [...TREES, ...SHELTERS]) { const d = Math.hypot(x - p.pos.x, z - p.pos.z); if (d < sd) { sd = d; sx = x; sz = z; } }
      p.ry = Math.atan2(sx - p.pos.x, sz - p.pos.z);
      mx = Math.sin(p.ry); mz = Math.cos(p.ry);
    } else if (target && t >= p.actUntil || (p.charging && target)) {
      const dx = target.pos.x - p.pos.x, dz = target.pos.z - p.pos.z;
      const want = Math.atan2(dx, dz);
      if (t > ai.next) { ai.next = t + 1 + Math.random() * 2; ai.dir = (Math.random() - 0.5) * 1.2; }
      const ry = bd > 3 ? want + ai.dir * Math.min(1, bd / 15) : want;
      p.ry = ry;
      if (bd > 1.8) { mx = Math.sin(ry); mz = Math.cos(ry); }
      // a bot only "notices" a target after a short reaction time
      if (ai.seen !== target.id) { ai.seen = target.id; ai.seenAt = t + BOT.reactTime + Math.random() * 0.4; }
      const aware = t >= ai.seenAt;
      const ready = (p.cd[p.item] || 0) <= t;
      const immune = t < target.drunkUntil;
      if (p.item === 'shovel' || p.item === 'sigma') {
        if (aware) this.botWeapon(p, bd, t, want);
      } else if (aware) {
        if (p.grabbing && t - p.grabAt > 0.8) this.attack(p);
        else if (!immune && bd < (buffed ? 5 : 1.8) && Math.random() < dt * BOT.punchRate) {
          p.ry = want + (Math.random() - 0.5) * BOT.aimError;      // sloppy aim
          this.attack(p);
        }
        if (ready && Math.random() < dt * BOT.itemRate) {
          if (p.item === 'tnt' && bd < 3.5) this.useItem(p);
          else if (p.item === 'phone' && bd > 8 && bd < 16 && Math.random() < 0.5) { p.ry = want + (Math.random() - 0.5) * 0.5; this.useItem(p); }
          else if (p.item === 'water') this.useItem(p);
          else if (p.item === 'grapes' && p.hp < 50) this.useItem(p);
          else if (p.item === 'mask' && Math.random() < 0.3) this.useItem(p);
          else if (p.item === 'nuke') { if (!ai.nukeAt) ai.nukeAt = t + 12 + Math.random() * 12; if (t >= ai.nukeAt) this.useItem(p); }
        }
      }
    }
    if (p.item !== 'nuke') ai.nukeAt = 0;
    let sp = BASE_SPEED * BOT.speedMul * (buffed ? ITEMS.water.speedMul * 0.6 : 1) * (t < p.rageUntil ? ITEMS.mask.speedMul : 1) * (t < p.sadUntil ? 0.4 : 1);
    if (p.charging) sp *= p.charging.kind === 'shovel' ? SHOVEL.moveMul : SIGMA.moveMul;
    if (t < p.dizzyUntil) sp *= 0.6;
    if (stunned) { mx = mz = 0; }
    if (p.onGround) {
      p.v.x = mx * sp; p.v.z = mz * sp;
      const bx = p.pos.x + mx * 0.8, bz = p.pos.z + mz * 0.8;
      if ((mx || mz) && groundAt(bx, bz, p.pos.y + 1.6, 0.3) > p.pos.y + 0.4 && t > ai.jumpAt) {
        p.v.y = JUMP_V; ai.jumpAt = t + 0.6;
      }
    } else {
      p.v.x += (mx * sp - p.v.x) * Math.min(1, dt * 2);
      p.v.z += (mz * sp - p.v.z) * Math.min(1, dt * 2);
    }
    const b = { p: p.pos, v: p.v, onGround: p.onGround };
    stepBody(b, dt);
    p.onGround = b.onGround;
    p.mv = Math.hypot(p.v.x, p.v.z) / BASE_SPEED;
  }

  // bots wind up the shovel / Sigma Gang for a random time, then swing / throw with some aim error
  botWeapon(p, bd, t, want) {
    const ai = p.ai, shovel = p.item === 'shovel';
    if (!p.charging) {
      if (t < p.punchAt || t < ai.weaponAt) return;
      if (shovel ? bd < 4 : bd > 7 && bd < SIGMA.maxDist) {
        this.chargeStart(p);
        if (p.charging) {
          ai.chargeFor = shovel ? 0.4 + Math.random() * 1.1
            : Math.max(0.25, ((bd - SIGMA.minDist) / (SIGMA.maxDist - SIGMA.minDist)) * SIGMA.chargeTime + (Math.random() - 0.5) * 0.4);
        }
      }
    } else if (t - p.charging.t0 >= ai.chargeFor) {
      p.ry = want + (Math.random() - 0.5) * (shovel ? 0.5 : 0.35);
      this.chargeRelease(p);
      ai.weaponAt = t + 1 + Math.random() * 1.5;
    }
  }

  broadcastSnap(t) {
    const ps = [];
    for (const p of this.players.values()) {
      ps.push({
        id: p.id, n: p.name, c: p.color,
        p: [+p.pos.x.toFixed(2), +p.pos.y.toFixed(2), +p.pos.z.toFixed(2)],
        ry: +p.ry.toFixed(2), mv: +p.mv.toFixed(2), g: p.onGround ? 1 : 0,
        hp: Math.ceil(p.hp), dead: p.dead ? 1 : 0, rs: p.dead ? Math.max(0, p.respawnAt - t) : 0,
        it: p.item, cd: Math.max(0, (p.cd[p.item] || 0) - t),
        act: p.act, at: Math.max(0, p.actUntil - t),
        wb: Math.max(0, p.waterUntil - t), db: Math.max(0, p.drunkUntil - t),
        mk: Math.max(0, p.maskUntil - t), sd: Math.max(0, p.sadUntil - t),
        rg: Math.max(0, p.rageUntil - t), rr: Math.max(0, p.regenUntil - t),
        hs: p.hair, sh: Math.max(0, p.shameUntil - t), sun: p.inSun && t < p.shameUntil ? 1 : 0,
        gb: p.grabbedBy || 0, gr: p.grabbing || 0, k: p.kills, d: p.deaths,
        ch: +this.chargeFrac(p, t).toFixed(2), wc: +Math.max(0, p.punchAt - t).toFixed(2), wm: p.wcMax,
        stn: +Math.max(0, p.stunUntil - t).toFixed(2), dz: Math.max(0, p.dizzyUntil - t), ps: Math.max(0, p.poisonUntil - t),
      });
    }
    this.send(null, {
      t: 'snap', ps, mi: mapIndex, mt: Math.max(0, this.mapEnd - t),
      vote: this.voting ? this.voteCounts() : null,
    });
  }
}
export { HEIGHT };

// height above the start point during the nuke jump (shared with the client animation)
export function nukeHeight(e, n) {
  if (e < n.riseTime) { const k = e / n.riseTime; return n.height * (1 - (1 - k) * (1 - k)); }
  if (e < n.riseTime + n.hangTime) return n.height;
  const k = Math.min(1, (e - n.riseTime - n.hangTime) / n.fallTime);
  return n.height * (1 - k * k);
}
