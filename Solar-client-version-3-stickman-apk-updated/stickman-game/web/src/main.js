// Client: menu, input (touch + keyboard), local movement, rendering and HUD.
import * as THREE from 'three';
import { ITEMS, COLORS, BASE_SPEED, JUMP_V, ARENA, VOTE_TIME, SHOVEL, SIGMA } from './config.js';
import { getModel, SHOVEL_MODEL } from './models.js';
import { BOXES, TREES, DECOR, MAPS, setMap, mapIndex, stepBody } from './world.js';
import { nukeHeight } from './server.js';
import { Stickman, itemTextures } from './stickman.js';
import { Effects, sfx, unlockAudio } from './fx.js';
import { HostNet, ClientNet } from './net.js';

const $ = (id) => document.getElementById(id);

// iOS Safari: stop pinch-zoom / double-tap zoom from hijacking the game controls
for (const ev of ['gesturestart', 'gesturechange', 'gestureend']) document.addEventListener(ev, (e) => e.preventDefault());
document.addEventListener('dblclick', (e) => e.preventDefault());
// PC = a mouse and no touch screen: mouse-look controls and no on-screen joystick
const isPC = !matchMedia('(pointer: coarse)').matches && !('ontouchstart' in window);
if (isPC) document.body.classList.add('pc');
const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const standalone = navigator.standalone || matchMedia('(display-mode: standalone), (display-mode: fullscreen)').matches;
if (isIOS && !standalone) $('iosHint').classList.remove('hidden');

// ---------------- menu ----------------
let myColor = localStorage.getItem('color') || COLORS[0];
$('name').value = localStorage.getItem('name') || '';
for (const c of COLORS) {
  const d = document.createElement('div');
  d.style.background = c;
  if (c === myColor) d.className = 'sel';
  d.onclick = () => { myColor = c; for (const e of $('colors').children) e.className = ''; d.className = 'sel'; };
  $('colors').appendChild(d);
}
function playerName() {
  const n = $('name').value.trim() || 'Player' + Math.floor(Math.random() * 100);
  localStorage.setItem('name', n); localStorage.setItem('color', myColor);
  return n;
}
$('btnHost').onclick = () => start('host');
$('btnJoin').onclick = () => {
  const code = $('code').value.trim().toUpperCase();
  if (code.length !== 5) { $('menuMsg').textContent = 'ใส่รหัสห้อง 5 ตัว'; return; }
  start('join', code);
};
$('btnSolo').onclick = () => start('solo');
$('bExit').onclick = () => { if (confirm('ออกจากเกม?')) location.reload(); };

let game = null;
function start(mode, code) {
  unlockAudio();
  const name = playerName();
  $('menuMsg').textContent = '';
  game = new Game(mode);
  // debug hook for automated tests only (local file + ?debug=1); never exposed in the apps
  if (location.protocol === 'file:' && new URLSearchParams(location.search).has('debug')) window.__game = game;
  const opts = { name, color: myColor, onMessage: (m) => game.onMessage(m), onStatus: (s, x) => game.onStatus(s, x) };
  if (mode === 'join') game.net = new ClientNet({ ...opts, code });
  else game.net = new HostNet({ ...opts, online: mode === 'host', bots: mode === 'solo' ? 3 : 0 });
  if (mode !== 'join') game.localId = 'host';
  $('menu').classList.add('hidden');
  $('hud').classList.remove('hidden');
  game.renderRoom();
  try { document.documentElement.requestFullscreen?.().catch(() => {}); } catch (e) { /* ignore */ }
}

// ---------------- game ----------------
class Game {
  constructor(mode) {
    this.mode = mode;
    this.localId = null;
    this.players = new Map();     // id -> { sm, s (latest snapshot), pos, ry }
    this.me = null;               // my latest snapshot entry
    this.body = { p: { x: 0, y: 0, z: 0 }, v: { x: 0, y: 0, z: 0 }, onGround: true, kb: 0 };
    this.ry = 0; this.yaw = 0; this.pitch = 0.35;
    this.fps = localStorage.getItem('view') !== 'tp'; this.fpPitch = 0; this.punchT = 0;
    this.sendT = 0; this.launchedAt = -9;
    this.feed = [];
    this.centerMsg = ''; this.centerUntil = 0;
    this.clock = new THREE.Clock();
    this.time = 0;
    this.initScene();
    this.initInput();
    this.fx = new Effects(this.scene);
    this.loop = this.loop.bind(this);
    requestAnimationFrame(this.loop);
  }

  // ---------- scene ----------
  initScene() {
    const r = this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    r.setPixelRatio(Math.min(devicePixelRatio, 1.5));
    r.setSize(innerWidth, innerHeight);
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFShadowMap;
    $('game').appendChild(r.domElement);
    const s = this.scene = new THREE.Scene();
    s.background = new THREE.Color(0x8fd3ff);
    s.fog = new THREE.Fog(0x8fd3ff, 60, 130);
    this.camera = new THREE.PerspectiveCamera(65, innerWidth / innerHeight, 0.1, 300);
    addEventListener('resize', () => {
      r.setSize(innerWidth, innerHeight);
      this.camera.aspect = innerWidth / innerHeight; this.camera.updateProjectionMatrix();
    });

    s.add(new THREE.HemisphereLight(0xffffff, 0x557744, 1.6));
    // first-person hand + held item, drawn on top of the world
    s.add(this.camera);
    const vm = this.viewModel = new THREE.Group();
    this.vmArmMat = new THREE.MeshBasicMaterial({ color: myColor, depthTest: false });
    const arm = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.04, 0.7, 8), this.vmArmMat);
    arm.rotation.x = Math.PI / 2 - 0.35; arm.position.set(0.05, -0.12, 0.3); arm.renderOrder = 50;
    const fist = new THREE.Mesh(new THREE.SphereGeometry(0.05, 10, 8), this.vmArmMat); fist.renderOrder = 50;
    this.vmItem = new THREE.Sprite(new THREE.SpriteMaterial({ transparent: true, alphaTest: 0.1, depthTest: false }));
    this.vmItem.scale.set(0.19, 0.19, 1); this.vmItem.position.set(-0.03, 0.08, -0.02); this.vmItem.renderOrder = 51;
    this.vmArm = arm;
    vm.add(arm, fist, this.vmItem);
    vm.position.set(0.34, -0.3, -0.7);
    this.camera.add(vm);
    // two-handed weapons (shovel / Sigma Gang): model + both arms in front of the camera
    this.vm2 = new THREE.Group(); this.vm2.visible = false; this.camera.add(this.vm2);
    this.vm2Arms = [0, 1].map(() => { const a = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.045, 1, 8), this.vmArmMat); a.renderOrder = 50; this.vm2.add(a); return a; });
    this.vm2Model = {};
    const sun = this.sun = new THREE.DirectionalLight(0xffffff, 1.8);
    sun.position.set(30, 50, 20);
    sun.castShadow = true;
    sun.shadow.mapSize.set(1024, 1024);
    Object.assign(sun.shadow.camera, { left: -30, right: 30, top: 30, bottom: -30, near: 1, far: 120 });
    s.add(sun); s.add(sun.target);

    this.mapIndex = -1;
    this.buildMap(mapIndex);
  }

  // ---------- map (rebuilt whenever the host switches maps) ----------
  buildMap(i) {
    if (i === this.mapIndex) return;
    setMap(i);
    this.mapIndex = i;
    const m = MAPS[i], s = this.scene;
    if (this.mapGroup) {
      s.remove(this.mapGroup);
      this.mapGroup.traverse(o => { o.geometry?.dispose(); const mt = o.material; if (mt) { mt.map?.dispose(); mt.dispose(); } });
    }
    const g = this.mapGroup = new THREE.Group();
    s.add(g);
    s.background = new THREE.Color(m.sky);
    s.fog = new THREE.Fog(m.sky, m.fog || 60, (m.fog || 60) + 70);
    const flat = (w, d, mat, x, y, z) => { const p = new THREE.Mesh(new THREE.PlaneGeometry(w, d), mat); p.rotation.x = -Math.PI / 2; p.position.set(x, y, z); p.receiveShadow = true; g.add(p); return p; };

    // checkered ground so movement is readable
    const c = document.createElement('canvas'); c.width = c.height = 256;
    const x = c.getContext('2d');
    for (let a = 0; a < 8; a++) for (let b = 0; b < 8; b++) { x.fillStyle = m.ground[(a + b) % 2]; x.fillRect(a * 32, b * 32, 32, 32); }
    const gt = new THREE.CanvasTexture(c); gt.wrapS = gt.wrapT = THREE.RepeatWrapping; gt.repeat.set(ARENA / 4, ARENA / 4); gt.colorSpace = THREE.SRGBColorSpace;
    flat(ARENA * 2 + 2, ARENA * 2 + 2, new THREE.MeshLambertMaterial({ map: gt }), 0, 0, 0);
    flat(400, 400, new THREE.MeshLambertMaterial({ color: m.outside }), 0, -0.02, 0);
    DECOR.forEach((d, k) => flat(d.w, d.d, d.glow ? new THREE.MeshBasicMaterial({ color: d.color }) : new THREE.MeshLambertMaterial({ color: d.color }), d.x, 0.01 + k * 0.002, d.z));

    const fenceMat = new THREE.MeshLambertMaterial({ color: i === 4 ? 0x2b2222 : 0xffffff });
    for (const [w, d, px, pz] of [[ARENA * 2, 0.3, 0, ARENA + 0.6], [ARENA * 2, 0.3, 0, -ARENA - 0.6], [0.3, ARENA * 2, ARENA + 0.6, 0], [0.3, ARENA * 2, -ARENA - 0.6, 0]]) {
      const f = new THREE.Mesh(new THREE.BoxGeometry(w, 1, d), fenceMat); f.position.set(px, 0.5, pz); g.add(f);
    }
    const geo = new THREE.BoxGeometry(1, 1, 1), mats = {};
    for (const b of BOXES) {
      const mt = mats[b.color] || (mats[b.color] = new THREE.MeshLambertMaterial({ color: b.color }));
      const mesh = new THREE.Mesh(geo, mt);
      mesh.scale.set(b.w, b.h, b.d); mesh.position.set(b.x, b.y + b.h / 2, b.z);
      mesh.castShadow = true; mesh.receiveShadow = true;
      g.add(mesh);
    }
    // tree tops in the map's style
    for (const [tx, tz] of TREES) {
      const t = new THREE.Group(); t.position.set(tx, 0, tz); g.add(t);
      if (m.leaves === 'round') {
        const l = new THREE.Mesh(new THREE.IcosahedronGeometry(2.2, 0), new THREE.MeshLambertMaterial({ color: 0x2f8f3a })); l.position.y = 4.2; t.add(l);
      } else if (m.leaves === 'palm') {
        const lm = new THREE.MeshLambertMaterial({ color: 0x3fa34d });
        for (let k = 0; k < 6; k++) {
          const leaf = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.1, 2.6), lm);
          const a = k / 6 * Math.PI * 2; leaf.position.set(Math.sin(a) * 1.2, 3.3, Math.cos(a) * 1.2); leaf.rotation.y = a; leaf.rotation.x = 0.35; t.add(leaf);
        }
      } else if (m.leaves === 'pine') {
        const lm = new THREE.MeshLambertMaterial({ color: 0x1f5e3a }), sm = new THREE.MeshLambertMaterial({ color: 0xffffff });
        [[2.4, 2.6], [1.8, 3.8], [1.2, 4.9]].forEach(([r, y], k) => { const cn = new THREE.Mesh(new THREE.ConeGeometry(r, 1.8, 8), lm); cn.position.y = y; t.add(cn); if (k === 2) { const cap = new THREE.Mesh(new THREE.ConeGeometry(0.6, 0.6, 8), sm); cap.position.y = 5.7; t.add(cap); } });
      } else {   // dead, burnt branches
        const bm = new THREE.MeshLambertMaterial({ color: 0x2b2222 });
        for (const [rz, ry] of [[0.7, 0], [-0.8, 1.2], [0.6, 2.4]]) { const br = new THREE.Mesh(new THREE.BoxGeometry(0.2, 1.8, 0.2), bm); br.position.y = 3.4; br.rotation.set(0, ry, rz); t.add(br); }
      }
      t.traverse(o => { if (o.isMesh) o.castShadow = true; });
    }
  }

  // ---------- input ----------
  initInput() {
    this.joy = { id: null, x: 0, y: 0, ox: 0, oy: 0 };
    this.look = { id: null, x: 0, y: 0 };
    this.keys = {};
    const cv = this.renderer.domElement;
    const stick = $('stick'), knob = $('knob');
    stick.style.pointerEvents = 'none';
    const R = 60;
    if (isPC) this.initMouse(cv);
    cv.addEventListener('pointerdown', (e) => {
      unlockAudio();
      if (isPC) return;
      if (e.clientX < innerWidth * 0.4 && this.joy.id === null && e.pointerType !== 'mouse') {
        this.joy.id = e.pointerId; this.joy.ox = e.clientX; this.joy.oy = e.clientY;
        stick.style.left = (e.clientX - 70) + 'px'; stick.style.top = (e.clientY - 70) + 'px'; stick.style.bottom = 'auto';
      } else if (this.look.id === null) {
        this.look.id = e.pointerId; this.look.x = e.clientX; this.look.y = e.clientY;
      }
      cv.setPointerCapture?.(e.pointerId);
    });
    cv.addEventListener('pointermove', (e) => {
      if (e.pointerId === this.joy.id) {
        let dx = e.clientX - this.joy.ox, dy = e.clientY - this.joy.oy;
        const d = Math.hypot(dx, dy);
        if (d > R) { dx *= R / d; dy *= R / d; }
        this.joy.x = dx / R; this.joy.y = -dy / R;
        knob.style.left = (45 + dx) + 'px'; knob.style.top = (45 + dy) + 'px';
      } else if (e.pointerId === this.look.id) {
        this.yaw -= (e.clientX - this.look.x) * 0.006;
        this.pitch = Math.max(-0.2, Math.min(1.2, this.pitch + (e.clientY - this.look.y) * 0.004));
        this.fpPitch = Math.max(-1.3, Math.min(1.3, this.fpPitch - (e.clientY - this.look.y) * 0.004));
        this.look.x = e.clientX; this.look.y = e.clientY;
      }
    });
    const up = (e) => {
      if (e.pointerId === this.joy.id) {
        this.joy.id = null; this.joy.x = this.joy.y = 0;
        knob.style.left = knob.style.top = '45px';
        stick.style.left = ''; stick.style.top = ''; stick.style.bottom = '';
      }
      if (e.pointerId === this.look.id) this.look.id = null;
    };
    cv.addEventListener('pointerup', up);
    cv.addEventListener('pointercancel', up);

    const btn = (el, fn) => el.addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); unlockAudio(); fn(); });
    // attack / item buttons are "hold" buttons: shovel and Sigma Gang wind up while held
    const hold = (el, kind) => {
      el.addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); unlockAudio(); this.press(kind); el.setPointerCapture?.(e.pointerId); });
      for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) el.addEventListener(ev, () => this.release());
    };
    hold($('bAtk'), 'atk'); hold($('bItem'), 'use');
    btn($('bJump'), () => { this.jumpQueued = true; });
    btn($('bView'), () => { this.fps = !this.fps; localStorage.setItem('view', this.fps ? 'fp' : 'tp'); });

    addEventListener('keydown', (e) => {
      if (e.target.tagName === 'INPUT') return;
      this.keys[e.code] = true;
      if (e.code === 'Space') this.jumpQueued = true;
      if (e.code === 'KeyF' || e.code === 'KeyJ') this.press('atk');
      if (e.code === 'KeyE' || e.code === 'KeyK') this.press('use');
      if (e.code === 'KeyV') { this.fps = !this.fps; localStorage.setItem('view', this.fps ? 'fp' : 'tp'); }
      const n = '12345'.indexOf(e.key);
      if (n >= 0 && this.vote) { this.myVote = n; this.net.send({ t: 'vote', m: n }); this.lastVoteKey = ''; }   // vote with 1-5
      if (['Space', 'ArrowUp', 'ArrowDown'].includes(e.code)) e.preventDefault();
    });
    addEventListener('keyup', (e) => { this.keys[e.code] = false; if (['KeyF', 'KeyJ', 'KeyE', 'KeyK'].includes(e.code)) this.release(); });
  }

  // PC: click to capture the mouse (pointer lock) then move to look, left click hit, right click item
  initMouse(cv) {
    const locked = () => document.pointerLockElement === cv;
    cv.addEventListener('contextmenu', (e) => e.preventDefault());
    cv.addEventListener('mousedown', (e) => {
      unlockAudio();
      if (!locked()) { cv.requestPointerLock?.(); return; }
      if (e.button === 0) this.press('atk');
      else if (e.button === 2) this.press('use');
    });
    document.addEventListener('mouseup', () => this.release());
    document.addEventListener('mousemove', (e) => {
      if (!locked()) return;
      const sens = 0.0025;
      this.yaw -= e.movementX * sens;
      this.pitch = Math.max(-0.2, Math.min(1.2, this.pitch + e.movementY * sens));
      this.fpPitch = Math.max(-1.3, Math.min(1.3, this.fpPitch - e.movementY * sens));
    });
    document.addEventListener('pointerlockchange', () => { $('pcHint').classList.toggle('locked', locked()); });
  }

  press(kind) {
    const me = this.me;
    if (!this.net || !me || me.dead) return;
    if (me.it === 'shovel' || me.it === 'sigma') {          // hold to wind up, release to swing / throw
      if (this.chargeHeld || me.stn > 0) return;
      this.chargeHeld = true; this.ry = this.yaw;
      this.sendState(); this.net.send({ t: 'cs' });
    } else this.action(kind);
  }

  release() {
    if (!this.chargeHeld) return;
    this.chargeHeld = false;
    const me = this.me;
    if (!this.net || !me || me.dead) return;
    const charged = me.ch >= 0;
    this.ry = this.yaw;
    this.sendState(); this.net.send({ t: 'cr' });
    if (charged) { if (me.it === 'shovel') sfx.sword(0.9); else sfx.pop(); }
  }

  action(kind) {
    if (!this.net || !this.me || this.me.dead || this.me.stn > 0) return;
    // always hit where the camera looks (third person too), so the swing goes at your crosshair
    this.ry = this.yaw;
    this.sendState();
    this.net.send({ t: kind });
    const swordSwing = this.me.it === 'sword';
    if (kind === 'atk' || swordSwing) { if (swordSwing) sfx.sword(1); else sfx.punch(); this.punchT = 0.25; }
    if (kind === 'use' && this.me) {
      const ready = this.me.cd <= 0;
      if (ready && this.me.it === 'phone') sfx.ring();
      if (ready && this.me.it === 'water') sfx.gulp();
      if (ready && this.me.it === 'grapes') { sfx.pop(); setTimeout(sfx.hic, 700); }
      if (ready && this.me.it === 'mask') sfx.sad();
    }
  }

  sendState() {
    const b = this.body;
    this.net.send({ t: 'st', p: [+b.p.x.toFixed(3), +b.p.y.toFixed(3), +b.p.z.toFixed(3)], ry: this.ry, mv: this.mv || 0, g: b.onGround ? 1 : 0 });
  }

  // ---------- network ----------
  onStatus(s, x) {
    if (s === 'ready') {
      if (this.mode === 'host') this.roomText = `ห้อง: <b>${x}</b> • ส่งรหัสให้เพื่อน`;
      else if (this.mode === 'join') { this.roomText = `ห้อง: <b>${x}</b>`; this.localId = this.net.localId; }
    } else if (s === 'error') {
      this.showCenter('⚠️ ' + x, 5);
      if (this.mode === 'join' && !this.localId) setTimeout(() => location.reload(), 3500);
    } else this.roomText = s;
    this.renderRoom();
  }

  renderRoom() {
    const el = $('roomInfo');
    let html = this.roomText || (this.mode === 'solo' ? '🤖 โหมดบอท' : '');
    el.innerHTML = html;
    if (this.mode !== 'join') {
      const b = document.createElement('button');
      b.textContent = '+🤖'; b.className = 'small';
      b.style.cssText = 'width:auto;margin:0 0 0 8px;padding:2px 8px;font-size:13px;pointer-events:auto';
      b.onclick = () => this.net.addBot();
      el.appendChild(b);
      el.style.pointerEvents = 'auto';
    }
  }

  onMessage(m) {
    switch (m.t) {
      case 'snap':
        if (m.mi !== undefined) this.buildMap(m.mi);
        this.mapTime = m.mt; this.vote = m.vote;
        this.applySnap(m.ps);
        break;
      case 'tp': {
        const b = this.body; b.p.x = m.p[0]; b.p.y = m.p[1]; b.p.z = m.p[2];
        b.v.x = b.v.y = b.v.z = 0; b.kb = 0;
        break;
      }
      case 'launch': {
        const b = this.body; b.v.x = m.v[0]; b.v.y = m.v[1]; b.v.z = m.v[2];
        b.onGround = false; b.kb = 1.0; b.p.y += 0.05; this.launchedAt = this.time;
        break;
      }
      case 'cheat': this.showCenter('⚠️ ตรวจพบการเคลื่อนที่ผิดปกติ', 1.5); break;
      case 'kicked':
        this.showCenter(`🚫 คุณถูกเตะออกจากห้อง\n(${m.reason})`, 30);
        this.net.close();
        setTimeout(() => location.reload(), 5000);
        break;
      case 'newItem': this.showCenter(`ได้ไอเทมใหม่: ${ITEMS[m.item].name}!`, 2.5); break;
      case 'feed':
        this.feed.unshift({ msg: m.msg, until: this.time + 5 });
        this.feed.length = Math.min(this.feed.length, 5);
        break;
      case 'fx': this.onFx(m); break;
    }
  }

  onFx(m) {
    const cam = this.camera.position;
    const pl = this.players.get(m.id);
    const head = pl ? new THREE.Vector3(pl.pos.x, pl.pos.y + 2.2, pl.pos.z) : null;
    switch (m.k) {
      case 'tnt': this.fx.tnt(m.id, m.p, m.v); break;
      case 'map': this.buildMap(m.i); this.myVote = -1; this.showCenter(`🗺️ ${MAPS[m.i].emoji} ${MAPS[m.i].name}`, 3); break;
      case 'swing':
        if (m.id !== this.localId && pl) sfx.sword(Math.max(0.1, 1 - cam.distanceTo(pl.pos) / 30));
        break;
      case 'boom': this.fx.boom(m.id, m.p, cam); break;
      case 'warn': this.fx.warn(m.id, m.p, m.d, m.time, m.len); break;
      case 'bus': this.fx.bus(m.id, m.p, m.d, m.speed, m.len, cam); break;
      case 'hit':
        if (head) this.fx.floatText(head, '-' + m.n, '#ff5555');
        if (m.id === this.localId) { sfx.hit(); this.hurtFlash = 0.3; }
        break;
      case 'impact': {
        const mine = m.a === this.localId, hurt = m.id === this.localId;
        this.fx.impact(m.p, m.n || 0.6, m.w);
        if (mine || hurt) { this.fx.shake = Math.max(this.fx.shake, 0.08 + 0.25 * (m.n || 0.6)); }
        if (mine) { this.hitMark = 0.22; sfx.hit(); }
        else if (pl) sfx.punch();
        break;
      }
      case 'stun':
        if (head) this.fx.floatText(head, '💫 สตั้น!', '#ffe14d');
        if (m.id === this.localId) this.showCenter(`💫 ติดสตั้น ${m.d.toFixed(1)} วิ`, m.d);
        break;
      case 'sig': this.fx.sig(m.id, m.p, m.v); break;
      case 'sigend': this.fx.sigEnd(m.id, m.p, m.hit); break;
      case 'immune': if (head) this.fx.floatText(head, 'อมตะ! 🥴', '#b6ff4d'); break;
      case 'say': if (head) this.fx.floatText(head, m.s, '#ffffff'); break;
      case 'nuke':
        if (m.id === this.localId) this.nukeAnim = { t0: this.time, y0: this.body.p.y, total: m.time };
        sfx.siren();
        this.showCenter(`☢️ ${pl ? pl.s.n : ''} กำลังทิ้งนิวเคลียร์!`, m.time);
        break;
      case 'nukeget':
        sfx.nukeSiren();
        this.showCenter(m.id === this.localId ? '☢️ คุณได้นิวเคลียร์!' : `☢️ ${pl ? pl.s.n : ''} ได้นิวเคลียร์!`, 3);
        break;
      case 'nukeboom': {
        // the bomb lands in front of the thrower so they get to watch the mushroom cloud
        const ry = pl ? pl.ry : 0;
        this.fx.nukeBoom([m.p[0] + Math.sin(ry) * 22, m.p[1], m.p[2] + Math.cos(ry) * 22]);
        const f = $('flash');
        f.style.transition = 'none'; f.style.opacity = '1';
        setTimeout(() => { f.style.transition = 'opacity 0.8s'; f.style.opacity = '0'; }, m.flash * 1000);
        break;
      }
      case 'shave':
        if (head) this.fx.floatText(head, '✂️ โดนโกนหัว!', '#ffe14d');
        sfx.buzz();
        if (m.id === this.localId) this.showCenter('โดนโกนหัว! 😳\nหลบแดด ไปอยู่ใต้ต้นไม้หรือที่ร่ม!', 3);
        break;
      case 'rage': if (m.id === this.localId) { sfx.roar(); this.showCenter('รอดแล้ว! ร่างโมโห 😡', 2.5); } break;
      case 'grab': if (m.b === this.localId) this.showCenter('โดนจับ! 😱', 1.5); break;
    }
  }

  applySnap(ps) {
    const seen = new Set();
    for (const s of ps) {
      seen.add(s.id);
      let pl = this.players.get(s.id);
      if (!pl) {
        pl = { sm: new Stickman(this.scene, s.c, s.n), pos: new THREE.Vector3(...s.p), ry: s.ry };
        this.players.set(s.id, pl);
      }
      pl.s = s;
      pl.sm.setItem(s.it);
      if (s.id === this.localId) {
        const was = this.me;
        this.me = s;
        if (was && !was.dead && s.dead) this.showCenter('', 0);
      }
    }
    for (const [id, pl] of this.players) if (!seen.has(id)) { pl.sm.dispose(); this.players.delete(id); }
    this.board = ps;
  }

  showCenter(msg, sec) { this.centerMsg = msg; this.centerUntil = this.time + sec; }

  // ---------- per-frame ----------
  loop() {
    requestAnimationFrame(this.loop);
    const dt = Math.min(0.05, this.clock.getDelta());
    this.time += dt;
    this.updateLocal(dt);
    this.updatePlayers(dt);
    this.fx.update(dt);
    this.updateCamera(dt);
    this.updateHud();
    this.renderer.render(this.scene, this.camera);
  }

  updateLocal(dt) {
    const me = this.me, b = this.body;
    let ix = this.joy.x, iy = this.joy.y;
    const k = this.keys;
    if (k.KeyW || k.ArrowUp) iy += 1;
    if (k.KeyS || k.ArrowDown) iy -= 1;
    if (k.KeyA || k.ArrowLeft) ix -= 1;
    if (k.KeyD || k.ArrowRight) ix += 1;
    if (k.KeyQ) this.yaw += dt * 2.5;
    if (k.KeyR) this.yaw -= dt * 2.5;
    if (me && me.stn > 0) { ix = iy = 0; this.jumpQueued = false; }          // stunned: frozen
    if (me && me.dead) this.chargeHeld = false;
    const il = Math.hypot(ix, iy);
    if (il > 1) { ix /= il; iy /= il; }
    this.inputX = ix; this.inputY = iy;
    if (!me) return;

    const grabbed = me.gb && this.time - this.launchedAt > 0.6;
    if (this.nukeAnim && !me.dead) {
      const e = this.time - this.nukeAnim.t0;
      b.p.y = this.nukeAnim.y0 + nukeHeight(e, ITEMS.nuke);
      b.v.x = b.v.y = b.v.z = 0; this.mv = 0;
      if (e >= this.nukeAnim.total) { b.p.y = this.nukeAnim.y0; this.nukeAnim = null; }
    } else if (me.dead) {
      this.nukeAnim = null;
      b.v.x = b.v.z = 0; this.mv = 0;
    } else if (grabbed) {
      const g = this.players.get(me.gb);
      if (g) {
        const fx = Math.sin(g.ry), fz = Math.cos(g.ry);
        b.p.x = g.pos.x + fx * 1.6; b.p.y = g.pos.y + 2.2; b.p.z = g.pos.z + fz * 1.6;
      }
      b.v.x = b.v.y = b.v.z = 0; b.kb = 0; this.mv = 0;
    } else {
      const buffed = me.wb > 0, drunk = me.db > 0 || me.dz > 0;
      const chargeMul = me.ch >= 0 ? (me.it === 'shovel' ? SHOVEL.moveMul : SIGMA.moveMul) : 1;
      const speed = BASE_SPEED * (buffed ? ITEMS.water.speedMul : 1) * (me.rg > 0 ? ITEMS.mask.speedMul : 1) * (me.sd > 0 ? 0.4 : 1) * chargeMul * (me.dz > 0 ? 0.7 : 1);
      const fx = Math.sin(this.yaw), fz = Math.cos(this.yaw);
      let mx = fx * iy - fz * ix, mz = fz * iy + fx * ix;
      if (drunk && (mx || mz)) { // wobbly drunk walking
        const a = Math.sin(this.time * 1.7) * 0.7, c = Math.cos(a), s = Math.sin(a);
        [mx, mz] = [mx * c - mz * s, mx * s + mz * c];
      }
      if (b.kb > 0) {
        b.kb -= dt;
        b.v.x += (mx * speed - b.v.x) * dt * 0.8;
        b.v.z += (mz * speed - b.v.z) * dt * 0.8;
        if (b.onGround && b.kb < 0.7) b.kb = 0;
      } else if (b.onGround) {
        b.v.x = mx * speed; b.v.z = mz * speed;
      } else {
        b.v.x += (mx * speed - b.v.x) * Math.min(1, dt * 6);
        b.v.z += (mz * speed - b.v.z) * Math.min(1, dt * 6);
      }
      if (this.jumpQueued && b.onGround) {
        b.v.y = JUMP_V * (buffed ? Math.sqrt(ITEMS.water.jumpMul) : 1);
        b.onGround = false;
      }
      if (this.fps || this.chargeHeld) this.ry = this.yaw;   // first person / winding up: body faces where you look
      else if (mx || mz) {
        const want = Math.atan2(mx, mz);
        let d = want - this.ry; d = Math.atan2(Math.sin(d), Math.cos(d));
        this.ry += d * Math.min(1, dt * 12);
      }
      stepBody(b, dt);
      this.mv = Math.hypot(b.v.x, b.v.z) / BASE_SPEED;
    }
    this.jumpQueued = false;
    this.sendT -= dt;
    if (this.sendT <= 0) { this.sendT = 1 / 20; this.sendState(); }
  }

  updatePlayers(dt) {
    for (const [id, pl] of this.players) {
      const s = pl.s;
      const isMe = id === this.localId;
      if (isMe) {
        pl.pos.set(this.body.p.x, this.body.p.y, this.body.p.z);
        pl.ry = this.ry;
      } else {
        const tx = s.p[0], ty = s.p[1], tz = s.p[2];
        const d = Math.hypot(tx - pl.pos.x, ty - pl.pos.y, tz - pl.pos.z);
        if (d > 12) pl.pos.set(tx, ty, tz);
        else pl.pos.lerp(new THREE.Vector3(tx, ty, tz), Math.min(1, dt * 14));
        let dr = s.ry - pl.ry; dr = Math.atan2(Math.sin(dr), Math.cos(dr));
        pl.ry += dr * Math.min(1, dt * 12);
      }
      pl.sm.group.position.copy(pl.pos);
      pl.sm.group.rotation.y = pl.ry;
      const st = isMe ? { ...s, mv: this.mv, g: this.body.onGround } : s;
      pl.sm.update(dt, st, !isMe);
      if (isMe && this.fps && !s.dead) { pl.sm.group.visible = false; pl.sm.itemSprite.visible = false; }
    }
  }

  updateMapHud() {
    const m = MAPS[this.mapIndex];
    const t = Math.max(0, Math.ceil(this.mapTime || 0));
    const txt = m ? `${m.emoji} ${m.name} • เปลี่ยนแมพใน ${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}` : '';
    if (txt !== this.lastMapTxt) { $('mapInfo').textContent = txt; this.lastMapTxt = txt; }
    const v = this.vote;
    $('vote').classList.toggle('hidden', !v);
    if (!v) { this.myVote = -1; return; }
    const title = `🗳️ โหวตแมพถัดไป • ${Math.max(0, Math.ceil((this.mapTime || 0)))} วิ`;
    if (title !== this.lastVoteTitle) { $('voteTitle').textContent = title; this.lastVoteTitle = title; }
    const key = v.join(',') + '|' + this.myVote;
    if (key === this.lastVoteKey) return;
    this.lastVoteKey = key;
    const box = $('voteBtns');
    box.innerHTML = '';
    MAPS.forEach((mp, i) => {
      const b = document.createElement('button');
      b.className = i === this.myVote ? 'mine' : '';
      b.innerHTML = `<b>${isPC ? `[${i + 1}] ` : ''}${mp.emoji} ${v[i]}</b>${mp.name}`;
      b.addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); this.myVote = i; this.net.send({ t: 'vote', m: i }); this.lastVoteKey = ''; });
      box.appendChild(b);
    });
  }

  updateViewModel(dt) {
    const me = this.me, vm = this.viewModel;
    const two = this.fps && !!me && !me.dead && (me.it === 'shovel' || me.it === 'sigma');
    this.vm2.visible = two;
    if (two) this.updateViewTwo(dt, me);
    vm.visible = this.fps && !!me && !me.dead && !two;
    if (!vm.visible) return;
    if (this.vmItemKind !== me.it) { this.vmItem.material.map = itemTextures[me.it]; this.vmItem.material.needsUpdate = true; this.vmItemKind = me.it; }
    this.vmItem.visible = !(me.it === 'mask' && me.mk > 0) && !me.gr;
    this.vmItem.material.rotation = me.it === 'sword' ? (this.punchT > 0 ? -0.6 + (0.25 - this.punchT) * 8 : 0.5) : 0;
    this.vmArmMat.color.set(me.rg > 0 ? 0x111111 : (this.players.get(this.localId)?.s.c || '#fff'));
    this.vmArm.scale.y = me.wb > 0 ? 1.8 : 1;
    const big = me.it === 'nuke';
    this.vmItem.scale.setScalar(big ? 0.45 : me.it === 'sword' ? 0.3 : 0.19);
    this.vmItem.position.set(big ? -0.12 : -0.03, big ? -0.02 : 0.08, -0.02);
    this.punchT = Math.max(0, this.punchT - dt);
    const bob = Math.sin(this.time * 9) * Math.min(1, this.mv || 0) * 0.02;
    let x = 0.34, y = -0.3 + bob, z = -0.7;
    if (me.it === 'sword' && this.punchT > 0) { const k = 1 - this.punchT / 0.25; x = 0.35 - k * 0.5; y = -0.05 - k * 0.3; z = -0.75; }
    else if (this.punchT > 0 || me.act === 'punch') { z = -0.95; x = 0.12; y = -0.2; }
    if (me.act === 'call') { x = 0.18; y = -0.05; z = -0.4; }
    if (me.act === 'drink' || me.act === 'eat' || me.act === 'wear') { x = 0.02; y = -0.12 + Math.sin(this.time * 12) * 0.02; z = -0.35; }
    if (me.act === 'drop') { y = -0.5; }
    if (me.act === 'shave') { x = 0.15 + Math.sin(this.time * 50) * 0.01; y = -0.15; z = -0.5; }
    if (me.gr) { x = 0; y = -0.1; z = -1.0; }
    vm.position.x += (x - vm.position.x) * Math.min(1, dt * 18);
    vm.position.y += (y - vm.position.y) * Math.min(1, dt * 18);
    vm.position.z += (z - vm.position.z) * Math.min(1, dt * 18);
  }

  // first person view of the two-handed weapons: the model and both arms gripping it
  updateViewTwo(dt, me) {
    const kind = me.it, t = this.time;
    for (const k of ['shovel', 'sigma']) {
      if (!this.vm2Model[k]) {
        const m = getModel(k);
        if (m) {
          m.traverse((o) => { if (o.isMesh) { o.material = o.material.clone(); o.material.depthTest = false; o.renderOrder = 52; o.castShadow = false; } });
          this.vm2.add(m); this.vm2Model[k] = m;
        }
      }
      if (this.vm2Model[k]) this.vm2Model[k].visible = k === kind && !(k === 'sigma' && me.wc > 0.01);
    }
    const m = this.vm2Model[kind];
    const lerp = (a, b, k) => a + (b - a) * k, ease = (k) => k * k * (3 - 2 * k);
    const P = this.vmP2 || (this.vmP2 = { x: 0, y: -0.3, z: -0.8, rx: 1.15, rz: 0 });
    const bob = Math.sin(t * 9) * Math.min(1, this.mv || 0) * 0.02;
    let sc, tx = 0, ty, tz, trx, rate = 16;
    if (kind === 'shovel') {
      sc = 0.62; tx = 0.05; ty = -0.32 + bob; tz = -0.8; trx = 1.15;
      if (me.ch >= 0 && me.act !== 'shovel') {
        const f = me.ch, e = ease(f); this.vmCh = f;
        trx = 1.15 + e * 2.35; ty = -0.32 + e * 0.3; tz = -0.8 + e * 0.1;
        if (f >= 0.999) tx += Math.sin(t * 45) * 0.01;
      } else if (me.act === 'shovel') {
        const prog = 1 - Math.min(1, (me.at || 0) / SHOVEL.swingTime), e0 = ease(this.vmCh || 0);
        const sx = 1.15 + e0 * 2.35, sy = -0.32 + e0 * 0.3, sz = -0.8 + e0 * 0.1;
        if (prog < 0.45) { const k = Math.pow(prog / 0.45, 2); trx = lerp(sx, 0.55, k); ty = lerp(sy, -0.45, k); tz = lerp(sz, -1.05, k); }
        else { const k = (prog - 0.45) / 0.55; trx = lerp(0.55, 1.15, k); ty = lerp(-0.45, -0.32, k); tz = lerp(-1.05, -0.8, k); }
        rate = 80;
      }
    } else {
      sc = 0.95; ty = 0.33 + bob * 0.3; tz = -0.85; trx = 0;
      if (me.ch >= 0) { const f = me.ch; ty += f * 0.06; trx = -f * 0.3; if (f >= 0.999) tx += Math.sin(t * 45) * 0.01; }
      if (me.act === 'sigthrow') { const k = Math.min(1, (1 - Math.min(1, (me.at || 0) / SIGMA.throwTime)) / 0.5); ty = lerp(0.33, -0.2, k); tz = lerp(-0.85, -1.5, k); rate = 80; }
      else if (me.wc > 0.01) { ty = -0.75; }                 // thrown: hands drop while it recharges
    }
    const kk = Math.min(1, dt * rate);
    P.x = lerp(P.x, tx, kk); P.y = lerp(P.y, ty, kk); P.z = lerp(P.z, tz, kk); P.rx = lerp(P.rx, trx, kk);
    if (!m) return;
    m.position.set(P.x, P.y, P.z); m.rotation.set(P.rx, 0, 0); m.scale.setScalar(sc); m.updateMatrix();
    const gR = new THREE.Vector3(), gL = new THREE.Vector3();
    if (kind === 'shovel') { gR.set(0, SHOVEL_MODEL.gripTop, 0); gL.set(0, SHOVEL_MODEL.gripLow, 0); }
    else { gR.set(0.3, -0.32, 0); gL.set(-0.3, -0.32, 0); }
    gR.applyMatrix4(m.matrix); gL.applyMatrix4(m.matrix);
    const Y = new THREE.Vector3(0, 1, 0);
    [[this.vm2Arms[0], new THREE.Vector3(0.6, -0.75, -0.3), gR], [this.vm2Arms[1], new THREE.Vector3(-0.6, -0.75, -0.3), gL]].forEach(([arm, a, b]) => {
      const d = b.clone().sub(a), len = d.length();
      arm.position.copy(a).addScaledVector(d, 0.5); arm.scale.y = len; arm.quaternion.setFromUnitVectors(Y, d.divideScalar(len || 1));
    });
  }

  updateCamera(dt) {
    const p = this.body.p;
    const me = this.me;
    this.updateViewModel(dt);
    if (this.fps && !(me && me.dead) && !this.nukeAnim) {
      const cam = this.camera;
      cam.rotation.order = 'YXZ';
      cam.position.set(p.x + Math.sin(this.yaw) * 0.12, p.y + 1.62, p.z + Math.cos(this.yaw) * 0.12);
      cam.rotation.set(this.fpPitch, this.yaw + Math.PI, me && (me.db > 0 || me.dz > 0) ? Math.sin(this.time * 1.3) * 0.12 : 0);
      if (this.fx.shake > 0) { const k = this.fx.shake; cam.position.x += (Math.random() - 0.5) * k; cam.position.y += (Math.random() - 0.5) * k; }
      this.sun.position.set(p.x + 30, 50, p.z + 20);
      this.sun.target.position.set(p.x, 0, p.z);
      return;
    }
    const dist = this.nukeAnim ? 14 : me && me.wb > 0 ? 7.5 : 6;
    const cp = Math.cos(this.pitch), sp = Math.sin(this.pitch);
    const fx = Math.sin(this.yaw), fz = Math.cos(this.yaw);
    const target = new THREE.Vector3(p.x, p.y + 1.6, p.z);
    const want = new THREE.Vector3(p.x - fx * dist * cp, p.y + 1.6 + dist * sp, p.z - fz * dist * cp);
    if (want.y < 0.3) want.y = 0.3;
    // pull the camera in front of walls/boxes so the player stays visible
    const dir = want.clone().sub(target), len = dir.length(); dir.divideScalar(len);
    for (let d = 0.6; d < len; d += 0.25) {
      const px = target.x + dir.x * d, py = target.y + dir.y * d, pz = target.z + dir.z * d;
      if (BOXES.some(k => Math.abs(px - k.x) < k.w / 2 + 0.2 && Math.abs(pz - k.z) < k.d / 2 + 0.2 && py > k.y - 0.2 && py < k.y + k.h + 0.2)) {
        want.copy(target).addScaledVector(dir, Math.max(0.6, d - 0.4));
        break;
      }
    }
    this.camera.position.lerp(want, Math.min(1, dt * 12));
    this.camera.lookAt(target);
    if (me && (me.db > 0 || me.dz > 0)) this.camera.rotation.z += Math.sin(this.time * 1.3) * 0.12; // drunk camera
    if (this.fx.shake > 0) {
      const s = this.fx.shake;
      this.camera.position.x += (Math.random() - 0.5) * s; this.camera.position.y += (Math.random() - 0.5) * s;
    }
    this.sun.position.set(p.x + 30, 50, p.z + 20);
    this.sun.target.position.set(p.x, 0, p.z);
  }

  updateHud() {
    const me = this.me;
    if (!me) return;
    $('hpBar').style.width = me.hp + '%';
    $('hpBar').style.background = me.hp > 50 ? 'linear-gradient(#5f5,#2b2)' : me.hp > 25 ? 'linear-gradient(#fd5,#c90)' : 'linear-gradient(#f66,#c22)';
    $('hpText').textContent = Math.ceil(me.hp);

    const buffs = [];
    if (me.wb > 0) buffs.push(`💧 น้ำสิงห์ กระโดด x5 มือยาว • ${Math.ceil(me.wb)}s`);
    if (me.db > 0) buffs.push(`🥴 เมา (อมตะ) • ${Math.ceil(me.db)}s`);
    if (me.sd > 0) buffs.push(`😢 เศร้า... (รอด 30%) • ${me.sd.toFixed(1)}s`);
    if (me.rg > 0) buffs.push(`😡 ร่างโมโห ต่อย 20 วิ่งไว • หน้ากากหล่นใน ${Math.ceil(me.rg)}s`);
    if (me.it === 'nuke' && !me.dead) buffs.push('☢️ ถือนิวเคลียร์ • ระวังโดนตี!');
    if (me.sh > 0) buffs.push(me.sun ? `🥵 โดนโกนหัว อายแดด! -4/วิ หาที่ร่ม • ${Math.ceil(me.sh)}s` : `😳 โดนโกนหัว • อยู่ในร่ม ปลอดภัย • ${Math.ceil(me.sh)}s`);
    if (me.rr > 0) buffs.push(`💚 รีเลือดไว • ${Math.ceil(me.rr)}s`);
    if (me.stn > 0) buffs.push(`💫 สตั้น ขยับไม่ได้ • ${me.stn.toFixed(1)}s`);
    if (me.dz > 0) buffs.push(`🥴 เมา • ${Math.ceil(me.dz)}s`);
    if (me.ps > 0) buffs.push(`☠️ ติดพิษ -5 ทุก 0.5 วิ • ${me.ps.toFixed(1)}s`);
    const bh = buffs.map(b => `<div>${b}</div>`).join('');
    if (bh !== this.lastBuffs) { $('buffs').innerHTML = bh; this.lastBuffs = bh; }

    const it = ITEMS[me.it];
    if (this.lastItem !== me.it) { $('itemImg').src = it.img; $('itemName').textContent = it.name; this.lastItem = me.it; }
    $('itemCd').style.display = me.cd > 0 ? 'flex' : 'none';
    $('itemCd').textContent = me.cd > 0 ? Math.ceil(me.cd) : '';
    $('bAtk').textContent = me.gr ? '🤾' : me.wb > 0 ? '✊' : me.it === 'sword' ? '🗡️' : me.it === 'shovel' ? '⛏️' : me.it === 'sigma' ? '🐷' : '👊';

    // short weapon bar at the bottom centre: shows the wind-up while charging, otherwise the cooldown
    const wf = $('wfill'), wb = $('wbar');
    let frac, cls;
    if (me.ch >= 0) { frac = me.ch; cls = me.ch >= 0.999 ? 'full' : 'charge'; }
    else if (me.wc > 0.001) { frac = 1 - me.wc / Math.max(0.01, me.wm || 0.5); cls = 'cool'; }
    else { frac = 1; cls = 'ready'; }
    wf.style.width = Math.max(0, Math.min(1, frac)) * 100 + '%';
    if (wb.dataset.cls !== cls) { wb.dataset.cls = cls; wb.className = cls; }
    const hm = $('hitmark');
    if (this.hitMark > 0) { this.hitMark -= 1 / 60; hm.style.opacity = Math.min(1, this.hitMark * 6); } else hm.style.opacity = 0;
    this.updateMapHud();

    let center = '';
    if (me.dead) center = `💀 คุณตาย\nเกิดใหม่ใน ${me.rs.toFixed(1)}\n(สุ่มไอเทมใหม่)`;
    else if (me.stn > 0) center = `💫 ติดสตั้น ${me.stn.toFixed(1)}`;
    else if (me.gb) center = 'โดนจับ! 😱';
    else if (me.sd > 0) center = '😢 เศร้า...';
    else if (this.time < this.centerUntil) center = this.centerMsg;
    if (center !== this.lastCenter) { $('center').textContent = center; this.lastCenter = center; }

    const fh = this.feed.filter(f => f.until > this.time).map(f => `<div>${esc(f.msg)}</div>`).join('');
    if (fh !== this.lastFeed) { $('feed').innerHTML = fh; this.lastFeed = fh; }

    if (this.board) {
      const bh2 = [...this.board].sort((a, b) => b.k - a.k).map(p =>
        `<div style="color:${p.c}"><span>${p.id === this.localId ? '▶ ' : ''}${esc(p.n)}</span><span>${p.k}/${p.d}</span></div>`).join('');
      if (bh2 !== this.lastBoard) { $('board').innerHTML = '<div><b>ผู้เล่น</b><b>ฆ่า/ตาย</b></div>' + bh2; this.lastBoard = bh2; }
    }
    if (this.hurtFlash > 0) {
      this.hurtFlash -= 1 / 60;
      this.renderer.domElement.style.filter = `brightness(1.2) sepia(${this.hurtFlash * 2}) saturate(${1 + this.hurtFlash * 6}) hue-rotate(-30deg)`;
    } else if (me.sd > 0) {
      this.renderer.domElement.style.filter = 'grayscale(0.85) brightness(0.8)';
    } else if (me.rg > 0) {
      this.renderer.domElement.style.filter = 'contrast(1.15) saturate(1.3) brightness(0.95)';
    } else if (me.ps > 0) {
      this.renderer.domElement.style.filter = 'hue-rotate(60deg) saturate(1.5) brightness(0.95)';
    } else if (me.db > 0 || me.dz > 0) {
      this.renderer.domElement.style.filter = `hue-rotate(${Math.sin(this.time) * 40}deg) saturate(1.4)`;
    } else this.renderer.domElement.style.filter = '';
  }
}

function esc(s) { return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
