// 3D models for the two-handed weapons (shovel.glb, sigma.glb). The GLB files are embedded in the
// bundle (build.mjs loads .glb as binary). Textures were shrunk and the PBR material replaced by a
// plain lit material: the originals are fully "metallic" and would render black without an
// environment map.
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { shovelGlb, sigmaGlb } from './config.js';

// ---- tweak here if a model looks the wrong way round / the wrong size ----
export const SHOVEL_MODEL = { length: 1.4, gripTop: 0.25, gripLow: -0.10, originAt: 0.69 };   // origin = 69% up the shaft
export const SIGMA_MODEL = { size: 0.8, rotY: 0, rotX: 0 };

const loader = new GLTFLoader();
const templates = {};

function lit(root) {
  root.traverse((o) => {
    if (!o.isMesh) return;
    const old = o.material;
    if (old.map) old.map.colorSpace = THREE.SRGBColorSpace;
    o.material = new THREE.MeshLambertMaterial({ map: old.map || null, color: old.map ? 0xffffff : 0xc8a060, side: THREE.DoubleSide });
    o.castShadow = true; o.frustumCulled = false;
  });
}

function wrapShovel(scene) {
  lit(scene);
  const box = new THREE.Box3().setFromObject(scene), size = box.getSize(new THREE.Vector3());
  const k = SHOVEL_MODEL.length / size.y;
  const inner = new THREE.Group(); inner.add(scene); inner.scale.setScalar(k);
  const c = box.getCenter(new THREE.Vector3());
  scene.position.set(-c.x, -(box.min.y + size.y * SHOVEL_MODEL.originAt), -c.z);   // origin on the shaft, +Y toward the handle top
  const g = new THREE.Group(); g.add(inner);
  return g;
}

function wrapSigma(scene) {
  lit(scene);
  const box = new THREE.Box3().setFromObject(scene), size = box.getSize(new THREE.Vector3());
  const k = SIGMA_MODEL.size / Math.max(size.x, size.y, size.z);
  const c = box.getCenter(new THREE.Vector3());
  scene.position.set(-c.x, -c.y, -c.z);
  const inner = new THREE.Group(); inner.add(scene); inner.scale.setScalar(k);
  inner.rotation.set(SIGMA_MODEL.rotX, SIGMA_MODEL.rotY, 0);
  const g = new THREE.Group(); g.add(inner);
  return g;
}

function load(kind, data, wrap) {
  const ab = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
  try {
    loader.parse(ab, '', (gltf) => { templates[kind] = wrap(gltf.scene); }, (e) => console.warn('glb', kind, e));
  } catch (e) { console.warn('glb', kind, e); }
}
load('shovel', shovelGlb, wrapShovel);
load('sigma', sigmaGlb, wrapSigma);

// a fresh copy (geometry and materials are shared), or null while the file is still being parsed
export function getModel(kind) {
  const t = templates[kind];
  return t ? t.clone(true) : null;
}
