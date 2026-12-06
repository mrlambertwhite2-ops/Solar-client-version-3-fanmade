// Motion-captured animations (Quaternius Universal Animation Library, CC0) for the stickman.
// tools/extract_anims.py packs the body bones of every clip we use into web/assets/anims.bin.
import * as THREE from 'three';
import animsBin from '../assets/anims.bin';

const UPPER = new Set(['spine_002', 'spine_003', 'neck', 'head', 'shoulder_L', 'upper_arm_L', 'forearm_L', 'hand_L',
  'shoulder_R', 'upper_arm_R', 'forearm_R', 'hand_R']);

function parse(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const len = dv.getUint32(0, true);
  const head = JSON.parse(new TextDecoder().decode(bytes.subarray(4, 4 + len)));
  const start = 4 + len + ((4 - ((4 + len) % 4)) % 4);
  const data = new Int16Array(bytes.buffer.slice(bytes.byteOffset + start, bytes.byteOffset + bytes.byteLength));
  const bones = head.bones.map((b) => ({ ...b, n: b.n.replace(/\./g, '_') }));   // dots break track names
  const nb = bones.length, stride = nb * 4 + 3;
  const clips = {};
  for (const c of head.clips) {
    const times = new Float32Array(c.f);
    for (let f = 0; f < c.f; f++) times[f] = f / head.fps;
    const upper = [], lower = [];
    for (let b = 0; b < nb; b++) {
      const v = new Float32Array(c.f * 4);
      for (let f = 0; f < c.f; f++) for (let k = 0; k < 4; k++) v[f * 4 + k] = data[c.off + f * stride + b * 4 + k] / 32767;
      (UPPER.has(bones[b].n) ? upper : lower).push(new THREE.QuaternionKeyframeTrack(bones[b].n + '.quaternion', times, v));
    }
    const p = new Float32Array(c.f * 3);
    for (let f = 0; f < c.f; f++) for (let k = 0; k < 3; k++) p[f * 3 + k] = data[c.off + f * stride + nb * 4 + k] / 10000;
    lower.push(new THREE.VectorKeyframeTrack('hips.position', times, p));
    const dur = (c.f - 1) / head.fps;
    // every clip is split in two so the arms can punch while the legs keep running
    clips[c.n] = { dur, upper: new THREE.AnimationClip(c.n + '_U', dur, upper), lower: new THREE.AnimationClip(c.n + '_L', dur, lower) };
  }
  return { bones, clips };
}

export const ANIM = parse(animsBin);

// a fresh skeleton in its rest pose; returns { root, bones: { name: Bone } }
export function makeSkeleton() {
  const list = ANIM.bones.map((b) => {
    const o = new THREE.Bone();
    o.name = b.n;
    o.position.fromArray(b.t);
    o.quaternion.fromArray(b.r);
    o.userData.rest = o.position.clone();
    return o;
  });
  ANIM.bones.forEach((b, i) => { if (b.p >= 0) list[b.p].add(list[i]); });
  const bones = {};
  for (const o of list) bones[o.name] = o;
  return { root: list[0], bones, list };
}
