// 3D stickman: a line-and-ball body driven by a motion-captured skeleton (see anim.js),
// with item poses layered on top, held item, name tag and HP bar.
import * as THREE from 'three';
import { ITEMS, MAX_HP, BASE_SPEED, SHOVEL, SIGMA } from './config.js';
import { getModel, SHOVEL_MODEL } from './models.js';
import { ANIM, makeSkeleton } from './anim.js';

const loader = new THREE.TextureLoader();
export const itemTextures = {};
for (const [k, it] of Object.entries(ITEMS)) {
  const tex = loader.load(it.img);
  tex.colorSpace = THREE.SRGBColorSpace;
  if (k === 'sword') { tex.magFilter = THREE.NearestFilter; tex.minFilter = THREE.NearestFilter; tex.generateMipmaps = false; } // crisp pixel art
  itemTextures[k] = tex;
}

// six deliberately uncool haircuts given by the clipper
const HAIR_COLORS = [0x5a3a1a, 0xff4fd8, 0x22dd55, 0xffe14d, 0x3a7dff, 0xff7b00];
function makeHair(style) {
  const g = new THREE.Group();
  const m = (c) => new THREE.MeshLambertMaterial({ color: c });
  if (style === 0) {        // bald with one sad strand (comb-over)
    const shine = new THREE.Mesh(new THREE.SphereGeometry(0.226, 14, 10, 0, Math.PI * 2, 0, Math.PI / 2), m(0xffd9b0));
    g.add(shine);
    const strand = new THREE.Mesh(new THREE.TorusGeometry(0.12, 0.012, 4, 12, Math.PI), m(0x222222));
    strand.position.set(0, 0.22, 0); strand.rotation.y = Math.PI / 2; g.add(strand);
  } else if (style === 1) { // bowl cut
    const bowl = new THREE.Mesh(new THREE.SphereGeometry(0.25, 16, 10, 0, Math.PI * 2, 0, Math.PI / 2.1), m(0x5a3a1a));
    bowl.position.y = 0.02; g.add(bowl);
  } else if (style === 2) { // pink mohawk
    for (let i = 0; i < 6; i++) {
      const c = new THREE.Mesh(new THREE.ConeGeometry(0.045, 0.22, 6), m(0xff4fd8));
      const a = -1.1 + i * 0.44;
      c.position.set(0, Math.cos(a) * 0.24, Math.sin(a) * 0.24); c.rotation.x = a; g.add(c);
    }
  } else if (style === 3) { // rainbow afro
    for (let i = 0; i < 14; i++) {
      const b = new THREE.Mesh(new THREE.SphereGeometry(0.12, 8, 6), m(HAIR_COLORS[i % 6]));
      const a = (i / 14) * Math.PI * 2;
      b.position.set(Math.cos(a) * 0.22, 0.17 + (i % 2) * 0.1, Math.sin(a) * 0.22); g.add(b);
    }
  } else if (style === 4) { // half shaved: one side only
    const half = new THREE.Mesh(new THREE.SphereGeometry(0.245, 14, 10, 0, Math.PI, 0, Math.PI / 1.8), m(0xffe14d));
    half.rotation.y = Math.PI / 2; g.add(half);
  } else {                  // two antenna pigtails
    for (const sx of [-1, 1]) {
      const stick = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.015, 0.3, 5), m(0x222222));
      stick.position.set(sx * 0.12, 0.3, 0); stick.rotation.z = -sx * 0.4; g.add(stick);
      const ball = new THREE.Mesh(new THREE.SphereGeometry(0.06, 8, 6), m(0x22dd55));
      ball.position.set(sx * 0.18, 0.44, 0); g.add(ball);
    }
  }
  return g;
}


const R = 0.065; // limb thickness
const cylGeo = new THREE.CylinderGeometry(R, R, 1, 8);
const jointGeo = new THREE.SphereGeometry(R, 10, 8);   // same radius as the sticks: smooth joints, no lumps
const SCALE = 0.95;                           // mocap actor is ~1.9 m tall; our players are 1.8 m

// bone -> child links drawn as sticks
const LINKS = [
  ['upper_arm_L', 'forearm_L'], ['forearm_L', 'hand_L'], ['upper_arm_R', 'forearm_R'], ['forearm_R', 'hand_R'],
  ['thigh_L', 'shin_L'], ['shin_L', 'foot_L'], ['foot_L', 'toe_L'],
  ['thigh_R', 'shin_R'], ['shin_R', 'foot_R'], ['foot_R', 'toe_R'],
];
// straight sticks between two bones, re-placed every frame: one clean line for the back
// (the mocap spine has 5 small bones) plus collar and hip lines out to the limbs
const LINES = [['hips', 'neck', 1.25], ['neck', 'upper_arm_L', 1], ['neck', 'upper_arm_R', 1],
  ['hips', 'thigh_L', 1], ['hips', 'thigh_R', 1], ['neck', 'head', 1]];
const JOINTS = ['upper_arm_L', 'upper_arm_R', 'thigh_L', 'thigh_R', 'neck', 'hips'];
const LIMBS = { armL: ['upper_arm_L', 'forearm_L'], armR: ['upper_arm_R', 'forearm_R'], legL: ['thigh_L', 'shin_L'], legR: ['thigh_R', 'shin_R'] };

// ground locomotion clips and the speed (m/s) each one is made for
const LOCO = [['Idle_Loop', 0], ['Walk_Loop', 1.2], ['Jog_Fwd_Loop', 3.0], ['Sprint_Loop', 5.5]];
const BASES = ['Idle_Loop', 'Walk_Loop', 'Jog_Fwd_Loop', 'Sprint_Loop', 'Jump_Loop', 'Death01'];
// one-shot clips: play from `from` to `to` (seconds of the clip) at `speed`
const SHOTS = {
  punch1: { clip: 'Punch_Jab', from: 0.1, to: 0.65, speed: 1.4 },     // fist fully out ~0.1 s after the press
  punch2: { clip: 'Punch_Cross', from: 0.15, to: 0.8, speed: 1.5 },
  swing: { clip: 'Sword_Attack', from: 0.38, to: 1.0, speed: 1.5 },   // the slash, without the long wind-up
  hit1: { clip: 'Hit_Chest', from: 0, to: 0.33, speed: 1 },
  hit2: { clip: 'Hit_Head', from: 0, to: 0.42, speed: 1 },
  land: { clip: 'Jump_Land', from: 0.08, to: 0.75, speed: 1.5 },
  throw: { clip: 'Spell_Simple_Shoot', from: 0, to: 0.5, speed: 1.2 },
};

const lerp = (a, b, k) => a + (b - a) * k;
const ease = (k) => k * k * (3 - 2 * k);
const _i1 = new THREE.Vector3(), _i2 = new THREE.Vector3(), _i3 = new THREE.Vector3(), _i4 = new THREE.Vector3(), _i5 = new THREE.Vector3(), _i6 = new THREE.Vector3();
const X = new THREE.Vector3(1, 0, 0), Y = new THREE.Vector3(0, 1, 0), DOWN = new THREE.Vector3(0, -1, 0);
const _e = new THREE.Euler(), _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _pq = new THREE.Quaternion();
const _wq = new THREE.Quaternion(), _d = new THREE.Quaternion(), _v = new THREE.Vector3(), _v2 = new THREE.Vector3();
const _d1 = new THREE.Vector3(), _d2 = new THREE.Vector3();

// limb direction (body space) from the classic stick-figure angles: swing forward/back (x),
// out to the side (z) and elbow/knee bend
function limbDirs(x, z, bend, out1, out2) {
  _e.set(x, 0, z); _q.setFromEuler(_e);
  out1.copy(DOWN).applyQuaternion(_q);
  _q.multiply(_q2.setFromAxisAngle(X, bend));
  out2.copy(DOWN).applyQuaternion(_q);
}

export class Stickman {
  constructor(scene, color, name) {
    this.scene = scene;
    this.mat = new THREE.MeshLambertMaterial({ color, emissive: 0x000000 });
    const g = this.group = new THREE.Group();
    this.body = new THREE.Group(); g.add(this.body);
    this.rig = new THREE.Group(); this.rig.scale.setScalar(SCALE); this.body.add(this.rig);

    const sk = makeSkeleton();
    this.bones = sk.bones;
    this.rig.add(sk.root);
    this.seg = {};
    for (const [a, b] of LINKS) {
      const t = this.bones[b].userData.rest;
      const m = new THREE.Mesh(cylGeo, this.mat);
      m.quaternion.setFromUnitVectors(Y, _v.copy(t).normalize());
      m.position.copy(t).multiplyScalar(0.5); m.scale.y = t.length(); m.castShadow = true;
      this.bones[a].add(m);
      this.seg[b] = { m, t };
      const j = new THREE.Mesh(jointGeo, this.mat); this.bones[b].add(j);
    }
    for (const b of JOINTS) this.bones[b].add(new THREE.Mesh(jointGeo, this.mat));
    this.lines = LINES.map(([a, b, w]) => {
      const m = new THREE.Mesh(cylGeo, this.mat);
      m.castShadow = true; m.scale.x = m.scale.z = w;
      this.rig.add(m);
      return { m, a: this.bones[a], b: this.bones[b] };
    });
    for (const h of ['hand_L', 'hand_R']) {
      const hand = new THREE.Mesh(new THREE.SphereGeometry(0.07, 8, 6), this.mat);
      hand.position.y = 0.05; this.bones[h].add(hand);
    }

    // head: a frame aligned with the body in the rest pose that follows the head bone
    sk.root.updateMatrixWorld(true);
    const hb = this.bones.head;
    const restQ = hb.getWorldQuaternion(new THREE.Quaternion()).premultiply(this.rig.getWorldQuaternion(_q).invert());
    const head = this.head = new THREE.Group();
    head.quaternion.copy(restQ).invert();
    head.position.set(0, 0.14, 0.02).applyQuaternion(head.quaternion);
    head.scale.setScalar(1 / SCALE);
    hb.add(head);
    const ball = new THREE.Mesh(new THREE.SphereGeometry(0.22, 16, 12), this.mat);
    ball.castShadow = true; head.add(ball);
    // face so you can tell which way they're looking
    const eyeMat = this.eyeMat = new THREE.MeshBasicMaterial({ color: 0x111111 });
    for (const s of [-1, 1]) {
      const e = new THREE.Mesh(new THREE.SphereGeometry(0.035, 6, 4), eyeMat);
      e.position.set(s * 0.08, 0.04, 0.19); head.add(e);
    }
    // Fake Smile mask worn on the face
    this.maskMesh = new THREE.Mesh(new THREE.PlaneGeometry(0.62, 0.62), new THREE.MeshBasicMaterial({ map: itemTextures.mask, transparent: true, alphaTest: 0.1 }));
    this.maskMesh.position.set(0, 0.05, 0.235); this.maskMesh.visible = false;
    head.add(this.maskMesh);

    // animation layers
    this.mixer = new THREE.AnimationMixer(sk.root);
    this.actions = {};
    this.base = {}; for (const n of BASES) this.base[n] = n === 'Idle_Loop' ? 1 : 0;
    this.clock = {};                   // free-running clip times (idle, jump, death)
    this.phase = 0;                    // shared gait phase (0..1) keeps walk/jog/sprint feet in step
    this.shot = null; this.shotFlip = false;
    this.limb = {}; for (const k in LIMBS) this.limb[k] = { w: 0, d1: new THREE.Vector3(0, -1, 0), d2: new THREE.Vector3(0, -1, 0) };
    this.bodyQ = new THREE.Quaternion();
    this.armK = 1;
    this.lastAct = ''; this.lastAt = 0; this.lastHp = MAX_HP; this.air = 0; this.wasDead = false;

    // held item: a sprite placed at the hand every frame (so stretched arms don't distort it)
    this.itemSprite = new THREE.Sprite(new THREE.SpriteMaterial({ transparent: true, alphaTest: 0.1 }));
    this.itemSprite.scale.set(0.55, 0.55, 1);
    scene.add(this.itemSprite);
    this.item = null;

    // name tag + hp bar
    this.tagCanvas = document.createElement('canvas');
    this.tagCanvas.width = 256; this.tagCanvas.height = 80;
    this.tagTex = new THREE.CanvasTexture(this.tagCanvas);
    this.tagTex.colorSpace = THREE.SRGBColorSpace;
    this.tag = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.tagTex, depthTest: false, transparent: true }));
    this.tag.scale.set(1.6, 0.5, 1); this.tag.position.y = 2.3; this.tag.renderOrder = 10;
    g.add(this.tag);
    this.tagKey = '';

    // aura shown while buffed
    this.aura = new THREE.Mesh(new THREE.SphereGeometry(1, 16, 10), new THREE.MeshBasicMaterial({ color: 0x55ccff, transparent: true, opacity: 0.18, depthWrite: false }));
    this.aura.scale.set(0.7, 1.1, 0.7); this.aura.position.y = 0.95; this.aura.visible = false;
    g.add(this.aura);

    // two-handed weapons (GLB models) live in body space; the arms are solved to grip them
    this.shovelRoot = new THREE.Group(); this.sigmaRoot = new THREE.Group();
    this.shovelRoot.visible = this.sigmaRoot.visible = false;
    this.body.add(this.shovelRoot, this.sigmaRoot);
    this.holdW = 0; this.lastCh = 0;
    this.hp3 = { x: 0, y: 1.05, z: 0.55, rx: -0.95, rz: 0 };

    // stun stars
    this.stars = new THREE.Group(); this.stars.position.y = 2.05; this.stars.visible = false;
    const starMat = new THREE.MeshBasicMaterial({ color: 0xffe14d });
    for (let i = 0; i < 3; i++) { const m = new THREE.Mesh(new THREE.OctahedronGeometry(0.09), starMat); m.position.set(Math.cos(i * 2.094) * 0.35, 0, Math.sin(i * 2.094) * 0.35); this.stars.add(m); }
    g.add(this.stars);

    this.time = 0;
    this.name = name; this.color = color;
    scene.add(g);
  }

  action(name) {
    let a = this.actions[name];
    if (!a) {
      const c = ANIM.clips[name];
      a = this.actions[name] = { U: this.mixer.clipAction(c.upper), L: this.mixer.clipAction(c.lower), dur: c.dur };
      for (const x of [a.U, a.L]) { x.setEffectiveWeight(0); x.play(); }
    }
    return a;
  }

  setItem(kind) {
    if (this.item === kind) return;
    this.item = kind;
    this.itemSprite.material.map = kind ? itemTextures[kind] : null;
    this.itemSprite.material.needsUpdate = true;
    const s = kind === 'sword' ? 0.8 : kind === 'nuke' ? 1.5 : kind === 'tnt' ? 0.5 : kind === 'grapes' ? 0.5 : 0.6;
    this.itemSprite.scale.set(s, s, 1);
  }

  drawTag(hp, extra) {
    const key = `${this.name}|${hp}|${extra}`;
    if (key === this.tagKey) return;
    this.tagKey = key;
    const c = this.tagCanvas.getContext('2d');
    c.clearRect(0, 0, 256, 80);
    c.font = 'bold 26px system-ui, sans-serif';
    c.textAlign = 'center';
    c.lineWidth = 5; c.strokeStyle = 'rgba(0,0,0,.8)';
    const label = (extra ? extra + ' ' : '') + this.name;
    c.strokeText(label, 128, 30); c.fillStyle = '#fff'; c.fillText(label, 128, 30);
    c.fillStyle = 'rgba(0,0,0,.6)'; c.fillRect(38, 44, 180, 18);
    const f = Math.max(0, hp) / MAX_HP;
    c.fillStyle = f > 0.5 ? '#4f4' : f > 0.25 ? '#fc3' : '#f44';
    c.fillRect(41, 47, 174 * f, 12);
    this.tagTex.needsUpdate = true;
  }

  setHair(style) {
    if (this.hairStyle === style) return;
    this.hairStyle = style;
    if (this.hair) this.head.remove(this.hair);
    this.hair = style >= 0 ? makeHair(style) : null;
    if (this.hair) this.head.add(this.hair);
  }

  play(shot) { this.shot = { ...SHOTS[shot], t: SHOTS[shot].from }; }

  // put the straight body sticks between their bones (rig space)
  placeLines() {
    this.group.updateMatrixWorld(true);
    for (const l of this.lines) {
      this.rig.worldToLocal(l.a.getWorldPosition(_v));
      this.rig.worldToLocal(l.b.getWorldPosition(_v2));
      l.m.position.addVectors(_v, _v2).multiplyScalar(0.5);
      _v2.sub(_v);
      const len = _v2.length();
      l.m.scale.y = len;
      if (len > 1e-5) l.m.quaternion.setFromUnitVectors(Y, _v2.multiplyScalar(1 / len));
    }
  }

  // turn a bone so its length axis points along `dir` (body space), blended by w
  aim(bone, dir, w) {
    bone.parent.getWorldQuaternion(_pq);
    _wq.copy(_pq).multiply(bone.quaternion);
    _v.copy(Y).applyQuaternion(_wq);
    _v2.copy(dir).applyQuaternion(this.bodyQ);
    _wq.premultiply(_d.setFromUnitVectors(_v, _v2));
    bone.quaternion.slerp(_q.copy(_pq).invert().multiply(_wq), w);
  }

  // rotate a bone about a body-space axis
  turn(bone, axis, angle) {
    bone.parent.getWorldQuaternion(_pq);
    _wq.copy(_pq).multiply(bone.quaternion);
    _wq.premultiply(_d.setFromAxisAngle(_v.copy(axis).applyQuaternion(this.bodyQ), angle));
    bone.quaternion.copy(_q.copy(_pq).invert().multiply(_wq));
  }

  ensureModels() {
    if (!this.shovelRoot.children.length) { const m = getModel('shovel'); if (m) this.shovelRoot.add(m); }
    if (!this.sigmaRoot.children.length) { const m = getModel('sigma'); if (m) this.sigmaRoot.add(m); }
  }

  // two-bone IK in body space: put the wrist of arm `side` ('L' | 'R') on T, elbow bent down and out
  ikArm(side, T, w) {
    const up = this.bones['upper_arm_' + side], lo = this.bones['forearm_' + side], hand = this.bones['hand_' + side];
    const S = up.getWorldPosition(_i1); this.body.worldToLocal(S);
    const l1 = lo.userData.rest.length() * SCALE * this.armK, l2 = hand.userData.rest.length() * SCALE * this.armK;
    const dir = _i2.subVectors(T, S);
    let dist = Math.max(0.05, dir.length()); dir.divideScalar(dist);
    dist = Math.min(dist, l1 + l2 - 0.01);
    const a = (l1 * l1 - l2 * l2 + dist * dist) / (2 * dist);
    const h = Math.sqrt(Math.max(0, l1 * l1 - a * a));
    const pole = _i3.set(Math.sign(S.x || 1) * 0.6, -1, -0.25);
    pole.addScaledVector(dir, -pole.dot(dir)).normalize();
    const E = _i4.copy(S).addScaledVector(dir, a).addScaledVector(pole, h);
    const W = _i5.copy(S).addScaledVector(dir, dist);
    const d1 = _i6.subVectors(E, S).normalize();
    this.aim(up, d1.clone(), w);
    this.aim(lo, W.sub(E).normalize().clone(), w);
  }

  // shovel / Sigma Gang: move the model with the body (idle breathing, walking bob, wind-up, swing,
  // throw) and make both hands grip it
  updateHold(dt, s, v, act) {
    this.ensureModels();
    const kind = (this.item === 'shovel' || this.item === 'sigma') ? this.item : null;
    this.holdW = kind ? Math.min(1, this.holdW + dt * 10) : 0;
    const t = this.time;
    this.shovelRoot.visible = kind === 'shovel' && this.shovelRoot.children.length > 0;
    this.sigmaRoot.visible = kind === 'sigma' && this.sigmaRoot.children.length > 0 && !(s.wc > 0.01);
    if (!kind) return;

    const move = Math.min(1, v / 3);
    const bob = Math.sin(this.phase * Math.PI * 4) * 0.035 * move + Math.sin(t * 1.6) * 0.008;
    const sway = Math.sin(this.phase * Math.PI * 2) * 0.07 * move;
    const P = this.hp3;
    let ty, tz, trx, trz = sway, tx = 0, rate = 18;
    if (kind === 'shovel') {
      ty = 1.05 + bob; tz = 0.55; trx = -0.95;
      if (s.ch >= 0 && act !== 'shovel') {                       // winding up: blade goes back over the shoulder
        const f = s.ch; this.lastCh = f; const e = ease(f);
        trx = lerp(-0.95, 2.3, e); ty = lerp(1.05, 1.45, e) + bob * 0.3; tz = lerp(0.55, 0.25, e);
        if (f >= 0.999) tx = Math.sin(t * 45) * 0.012;             // trembling at full power
      } else if (act === 'shovel') {                             // the swing
        const prog = 1 - Math.min(1, (s.at || 0) / SHOVEL.swingTime), e0 = ease(this.lastCh);
        const sx = lerp(-0.95, 2.3, e0), sy = lerp(1.05, 1.45, e0), sz = lerp(0.55, 0.25, e0);
        if (prog < 0.45) { const k = Math.pow(prog / 0.45, 2); trx = lerp(sx, -0.7, k); ty = lerp(sy, 0.95, k); tz = lerp(sz, 0.75, k); }
        else { const k = (prog - 0.45) / 0.55; trx = lerp(-0.7, -0.95, k); ty = lerp(0.95, 1.05, k); tz = lerp(0.75, 0.55, k); }
        rate = 80;
      }
    } else {
      ty = 2.35 + bob * 0.3; tz = 0.05; trx = 0;
      if (s.ch >= 0) { const f = s.ch; ty += f * 0.1; trx = -f * 0.35; if (f >= 0.999) tx = Math.sin(t * 45) * 0.012; }
      if (act === 'sigthrow') {
        const prog = 1 - Math.min(1, (s.at || 0) / SIGMA.throwTime), k = Math.min(1, prog / 0.5);
        ty = lerp(2.35, 1.55, k); tz = lerp(0.05, 0.9, k); trx = lerp(0, 0.9, k); rate = 80;
      }
    }
    const kk = Math.min(1, dt * rate);
    P.x = lerp(P.x, tx, kk); P.y = lerp(P.y, ty, kk); P.z = lerp(P.z, tz, kk); P.rx = lerp(P.rx, trx, kk); P.rz = lerp(P.rz, trz, kk);
    const root = kind === 'shovel' ? this.shovelRoot : this.sigmaRoot;
    root.position.set(P.x, P.y, P.z); root.rotation.set(P.rx, 0, P.rz); root.updateMatrix();

    // grips: shovel = one hand near the top, one lower on the shaft; Sigma = a hand on each side
    this.group.updateMatrixWorld(true);
    this.body.getWorldQuaternion(this.bodyQ);
    const sR = this.bones.upper_arm_R.getWorldPosition(new THREE.Vector3()); this.body.worldToLocal(sR);
    const side = Math.sign(sR.x || -1);
    const gR = new THREE.Vector3(), gL = new THREE.Vector3();
    if (kind === 'shovel') { gR.set(0, SHOVEL_MODEL.gripTop, 0); gL.set(0, SHOVEL_MODEL.gripLow, 0); }
    else { gR.set(side * 0.3, -0.32, 0); gL.set(-side * 0.3, -0.32, 0); }
    gR.applyMatrix4(root.matrix); gL.applyMatrix4(root.matrix);
    this.ikArm('R', gR, this.holdW);
    this.ikArm('L', gL, this.holdW);
  }

  // s: { mv, g, act, at, wb, db, dead, gr, gb, hp, ... }
  update(dt, s, showTag = true) {
    this.time += dt;
    const t = this.time;
    this.setHair(s.dead ? -1 : (s.hs ?? -1));
    const k = (rate) => Math.min(1, dt * rate);

    const buffed = s.wb > 0, drunk = s.db > 0, rage = s.rg > 0, sad = s.sd > 0;
    const dizzy = s.dz > 0, poison = s.ps > 0, stun = s.stn > 0;
    this.aura.visible = buffed || drunk;
    this.aura.material.color.set(drunk ? 0xb6ff4d : 0x55ccff);
    this.aura.material.opacity = 0.12 + 0.08 * Math.sin(t * 8);
    this.mat.color.set(rage ? 0x111111 : this.color);
    if (rage) this.mat.emissive.setRGB(0, 0, 0);
    else this.mat.emissive.setRGB(drunk ? 0.15 + 0.1 * Math.sin(t * 10) : 0, drunk ? 0.25 : poison ? 0.35 + 0.15 * Math.sin(t * 14) : 0, 0);
    this.stars.visible = stun && !s.dead;
    if (stun) this.stars.rotation.y = t * 6;
    this.eyeMat.color.set(rage ? 0xff2020 : 0x111111);
    if (rage && !drunk && !buffed) this.aura.visible = false;
    this.maskMesh.visible = s.mk > 0 && !s.dead;
    this.group.visible = true;

    // ---- events: new action, took damage, landed, died
    const act = s.dead ? '' : (s.act || '');
    const at = s.at || 0;
    const fresh = act && (act !== this.lastAct || at > this.lastAt + 0.05);
    this.lastAct = act; this.lastAt = at;
    if (fresh) {
      if (act === 'punch') { this.shotFlip = !this.shotFlip; this.play(this.shotFlip ? 'punch1' : 'punch2'); }
      else if (act === 'swing') this.play('swing');
      else if (act === 'throw') this.play('throw');
    }
    if (!s.dead && s.hp < this.lastHp - 0.5 && !fresh && !(this.shot && /punch|swing|throw/.test(this.shot.clip))) this.play(Math.random() < 0.5 ? 'hit1' : 'hit2');
    this.lastHp = s.hp;
    if (!s.dead && s.g && this.air > 0.35 && !this.shot) this.play('land');
    this.air = s.g ? 0 : this.air + dt;
    if (s.dead && !this.wasDead) { this.clock.Death01 = 0; this.shot = null; }
    if (!s.dead && this.wasDead) { for (const n of BASES) this.base[n] = 0; this.base.Idle_Loop = 1; }
    this.wasDead = s.dead;

    // ---- base layer: idle / walk / jog / sprint by speed, jump in the air, death
    const v = Math.max(0, (s.mv || 0) * BASE_SPEED) * (sad ? 0.6 : 1);
    const want = {};
    for (const n of BASES) want[n] = 0;
    if (s.dead) want.Death01 = 1;
    else if (!s.g && !s.gb) want.Jump_Loop = 1;
    else if (v < 0.15) want.Idle_Loop = 1;
    else {
      let i = 1;
      while (i < LOCO.length - 1 && v > LOCO[i][1]) i++;
      const [a, va] = LOCO[i - 1], [b, vb] = LOCO[i];
      const f = Math.min(1, Math.max(0, (v - va) / (vb - va)));
      want[a] = 1 - f; want[b] = f;
    }
    let sum = 0;
    for (const n of BASES) { this.base[n] += (want[n] - this.base[n]) * k(s.dead ? 20 : 9); sum += this.base[n]; }
    for (const n of BASES) this.base[n] /= sum || 1;

    // gait phase: cycles per second of the blended clips, scaled to the real ground speed
    let rate = 0, mw = 0;
    for (let i = 1; i < LOCO.length; i++) {
      const [n, nat] = LOCO[i], w = this.base[n];
      if (w > 0.001) { rate += w * (Math.min(1.7, Math.max(0.6, v / nat)) / ANIM.clips[n].dur); mw += w; }
    }
    if (mw > 0) this.phase = (this.phase + dt * rate / mw) % 1;
    for (const n of ['Idle_Loop', 'Jump_Loop']) this.clock[n] = ((this.clock[n] || 0) + dt) % ANIM.clips[n].dur;
    this.clock.Death01 = Math.min(ANIM.clips.Death01.dur, (this.clock.Death01 || 0) + dt * 1.3);

    // ---- one-shot layer (punch, sword, hit, landing) over the base, legs only when standing still
    let wU = 0, wL = 0, sh = this.shot;
    if (sh) {
      sh.t += dt * sh.speed;
      if (sh.t >= sh.to || s.dead) { this.action(sh.clip).U.setEffectiveWeight(0); this.action(sh.clip).L.setEffectiveWeight(0); this.shot = sh = null; }
      else {
        const env = Math.min(1, (sh.t - sh.from) / (0.06 * sh.speed), (sh.to - sh.t) / (0.15 * sh.speed));
        wU = Math.max(0, env);
        wL = wU * Math.max(0, 1 - v / 1.2) * (s.g ? 1 : 0) * (sh.clip === 'Jump_Land' ? 1 : 0.85);
        if (sh.clip === 'Jump_Land') wU *= Math.max(0, 1 - v / 3);
      }
    }
    for (const n of BASES) {
      const w = this.base[n];
      if (w < 0.001 && !this.actions[n]) continue;
      const a = this.action(n);
      a.U.time = a.L.time = LOCO.some((l) => l[0] === n && n !== 'Idle_Loop') ? this.phase * a.dur : this.clock[n] || 0;
      a.U.setEffectiveWeight(w * (1 - wU)); a.L.setEffectiveWeight(w * (1 - wL));
    }
    if (sh) {
      const a = this.action(sh.clip);
      a.U.time = a.L.time = Math.min(sh.t, a.dur);
      a.U.setEffectiveWeight(wU); a.L.setEffectiveWeight(wL);
    }
    this.mixer.update(0);

    // long arms from the water buff (bones translate, sticks stretch)
    this.armK += ((buffed ? 2.6 : 1) - this.armK) * k(6);
    for (const n of ['forearm_L', 'hand_L', 'forearm_R', 'hand_R']) {
      this.bones[n].position.copy(this.bones[n].userData.rest).multiplyScalar(this.armK);
      const sg = this.seg[n]; sg.m.position.copy(sg.t).multiplyScalar(0.5 * this.armK); sg.m.scale.y = sg.t.length() * this.armK;
    }

    if (s.dead) {
      this.placeLines();
      this.itemSprite.visible = false;
      this.shovelRoot.visible = this.sigmaRoot.visible = false; this.stars.visible = false; this.holdW = 0;
      this.body.rotation.set(0, 0, 0);
      this.drawTag(0, '💀');
      this.tag.visible = showTag;
      return;
    }

    // ---- item poses on top of the mocap (arm/leg directions in body space)
    const pose = {};
    const dragging = this.item === 'nuke' && act !== 'nuke' && !s.gb;
    if (act === 'call') pose.armR = [-2.6, 0.5, -2.4];
    else if (act === 'drink' || act === 'eat') pose.armR = [-2.4, 0.3, -2.2 + Math.sin(t * 12) * 0.2];
    else if (act === 'drop') pose.armR = [-0.8, -0.15, 0];
    else if (act === 'wear') { pose.armR = [-2.7, 0.4, -1.6]; pose.armL = [-2.7, -0.4, -1.6]; }
    else if (act === 'shave') pose.armR = [-1.5 + Math.sin(t * 40) * 0.15, 0.2, -0.6];
    else if (act === 'nuke') { pose.armR = [-3.0, 0.25, 0]; pose.armL = [-3.0, -0.25, 0]; pose.legL = [-0.3, 0.05, 0.5]; pose.legR = [0.3, -0.05, 0.3]; }
    if (dragging && !act) pose.armR = [0.7, -0.1, 0];
    if (s.sun && !act) pose.armL = { a: [0.55, 0.75, 0.25], b: [-0.95, 0.1, 0.3] };   // hand over the forehead
    if (sad && !act) { pose.armL = [0.05, 0.08, 0]; pose.armR = [0.05, -0.08, 0]; }
    if (s.gr) { pose.armR = [-Math.PI / 2 - 0.3, 0.1, 0]; pose.armL = [-Math.PI / 2 - 0.3, -0.1, 0]; }
    if (s.gb) { pose.armL = [-2.8, 0.3, 0]; pose.armR = [-2.8, -0.3, 0]; pose.legL = [0.6, 0.1, 0.3]; pose.legR = [-0.6, -0.1, 0.3]; }

    this.body.getWorldQuaternion(this.bodyQ);
    for (const name in LIMBS) {
      const L = this.limb[name], p = pose[name];
      if (p) {
        if (p.a) { _d1.fromArray(p.a).normalize(); _d2.fromArray(p.b).normalize(); } else limbDirs(p[0], p[1], p[2], _d1, _d2);
        if (L.w < 0.02) { L.d1.copy(_d1); L.d2.copy(_d2); }
        L.d1.lerp(_d1, k(16)).normalize(); L.d2.lerp(_d2, k(16)).normalize();
        L.w += (1 - L.w) * k(14);
      } else L.w += (0 - L.w) * k(10);
      if (L.w > 0.005) {
        const [up, lo] = LIMBS[name];
        this.aim(this.bones[up], L.d1, L.w);
        this.aim(this.bones[lo], L.d2, L.w);
      }
    }
    if (sad) { this.turn(this.bones.neck, X, 0.2); this.turn(this.bones.head, X, 0.25); }

    // drunk sway / grabbed wiggle / leaning into the nuke
    this.body.rotation.z = (drunk || dizzy) ? Math.sin(t * 2.5) * 0.25 : stun ? Math.sin(t * 5) * 0.12 : s.gb ? Math.sin(t * 20) * 0.2 : 0;
    this.body.rotation.x = dragging ? 0.25 : stun ? 0.3 : 0;
    this.updateHold(dt, s, v, act);

    // held item follows the right hand
    this.placeLines();
    this.bones.hand_R.localToWorld(this.itemSprite.position.set(0, 0.09, 0));
    if (act === 'nuke') this.itemSprite.position.set(this.group.position.x, this.group.position.y + 2.7, this.group.position.z);
    else if (dragging) {
      const ry = this.group.rotation.y;
      this.itemSprite.position.set(this.group.position.x - Math.sin(ry) * 1.0, this.group.position.y + 0.55, this.group.position.z - Math.cos(ry) * 1.0);
    }
    const swingK = act === 'swing' ? 1 - Math.min(1, at / 0.3) : -1;
    this.itemSprite.material.rotation = this.item === 'sword' ? (swingK >= 0 ? 0.6 - swingK * 2.2 : 0.3) : 0;
    this.itemSprite.visible = !!this.item && !s.gr && !(this.item === 'mask' && s.mk > 0) && this.item !== 'shovel' && this.item !== 'sigma';

    let extra = '';
    if (drunk) extra = '🥴'; else if (buffed) extra = '💧';
    if (sad) extra = '😢'; else if (rage) extra = '😡';
    if (act === 'call') extra = '📞';
    if (s.sh > 0) extra = s.sun ? '🥵' : '😳';
    if (dizzy) extra = '🥴'; if (poison) extra = '☠️'; if (stun) extra = '💫';
    if (this.item === 'nuke') extra = '☢️';
    this.drawTag(s.hp, extra);
    this.tag.visible = showTag;
  }

  dispose() {
    this.mixer.stopAllAction();
    this.scene.remove(this.group);
    this.scene.remove(this.itemSprite);
  }
}
