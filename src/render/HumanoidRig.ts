import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { Appearance, BodyType } from '../data/types';
import { REG, type Region } from './KitAtlas';

/**
 * Procedural humanoid built as ONE SkinnedMesh with rigid skinning (each primitive is weighted 100%
 * to a bone). Character faces +Z in local space; left side is +X.
 */
export const BONES = [
  'root', 'hips', 'spine', 'chest', 'neck', 'head',
  'uArmL', 'fArmL', 'handL', 'uArmR', 'fArmR', 'handR',
  'thighL', 'shinL', 'footL', 'thighR', 'shinR', 'footR',
] as const;
export type BoneName = (typeof BONES)[number];
export const BI: Record<BoneName, number> = Object.fromEntries(BONES.map((b, i) => [b, i])) as any;

export interface RigOptions {
  appearance: Appearance;
  number: number;           // 0 = no number (referee)
  isGK: boolean;
  lod: 'high' | 'low';
}

interface Dims { scale: number; shoulder: number; torsoR: number; limb: number; }
function dims(height: number, build: BodyType): Dims {
  const scale = height / 180;
  const b = { lean: [0.92, 0.9, 0.9], average: [1, 1, 1], stocky: [1.06, 1.12, 1.08], muscular: [1.1, 1.06, 1.12] }[build];
  return { scale, shoulder: b[0], torsoR: b[1], limb: b[2] };
}

/** Rest-pose joint positions (model space, metres, before height scale). */
function joints(d: Dims) {
  const sh = 0.19 * d.shoulder;
  return {
    hips: new THREE.Vector3(0, 0.96, 0),
    spine: new THREE.Vector3(0, 0.1, 0),
    chest: new THREE.Vector3(0, 0.2, 0),
    neck: new THREE.Vector3(0, 0.26, 0),
    head: new THREE.Vector3(0, 0.09, 0),
    uArmL: new THREE.Vector3(sh, 0.21, 0), fArmL: new THREE.Vector3(0, -0.29, 0), handL: new THREE.Vector3(0, -0.26, 0),
    uArmR: new THREE.Vector3(-sh, 0.21, 0), fArmR: new THREE.Vector3(0, -0.29, 0), handR: new THREE.Vector3(0, -0.26, 0),
    thighL: new THREE.Vector3(0.095, -0.06, 0), shinL: new THREE.Vector3(0, -0.44, 0), footL: new THREE.Vector3(0, -0.43, 0),
    thighR: new THREE.Vector3(-0.095, -0.06, 0), shinR: new THREE.Vector3(0, -0.44, 0), footR: new THREE.Vector3(0, -0.43, 0),
  };
}
const PARENT: Record<BoneName, BoneName | null> = {
  root: null, hips: 'root', spine: 'hips', chest: 'spine', neck: 'chest', head: 'neck',
  uArmL: 'chest', fArmL: 'uArmL', handL: 'fArmL', uArmR: 'chest', fArmR: 'uArmR', handR: 'fArmR',
  thighL: 'hips', shinL: 'thighL', footL: 'shinL', thighR: 'hips', shinR: 'thighR', footR: 'shinR',
};

const tmpColor = new THREE.Color();

/** Remap a primitive's UVs into an atlas region and paint vertex colours / skin indices. */
function prep(geo: THREE.BufferGeometry, bone: BoneName, color: string, region: Region, offset: THREE.Matrix4): THREE.BufferGeometry {
  let g = geo.index ? geo.toNonIndexed() : geo;
  g.applyMatrix4(offset);
  const n = g.attributes.position.count;
  const uv = g.attributes.uv as THREE.BufferAttribute;
  for (let i = 0; i < n; i++) {
    const u = uv.getX(i), v = uv.getY(i);
    uv.setXY(i, region[0] + (region[2] - region[0]) * u, region[1] + (region[3] - region[1]) * (1 - v));
  }
  const col = new Float32Array(n * 3);
  tmpColor.set(color).convertSRGBToLinear();
  for (let i = 0; i < n; i++) { col[i * 3] = tmpColor.r; col[i * 3 + 1] = tmpColor.g; col[i * 3 + 2] = tmpColor.b; }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  const si = new Uint16Array(n * 4), sw = new Float32Array(n * 4);
  const b = BI[bone];
  for (let i = 0; i < n; i++) { si[i * 4] = b; sw[i * 4] = 1; }
  g.setAttribute('skinIndex', new THREE.BufferAttribute(si, 4));
  g.setAttribute('skinWeight', new THREE.BufferAttribute(sw, 4));
  if (g.attributes.normal === undefined) g.computeVertexNormals();
  return g;
}

export interface HumanoidRig {
  mesh: THREE.SkinnedMesh;
  lowMesh: THREE.SkinnedMesh | null;
  bones: Record<BoneName, THREE.Bone>;
  root: THREE.Group;
  card: THREE.Mesh | null;
  height: number;
}

/**
 * Build the rig. `material` is the shared kit material for this actor's team.
 */
export function buildHumanoid(opts: RigOptions, material: THREE.Material, withLow: boolean): HumanoidRig {
  const ap = opts.appearance;
  const d = dims(ap.height, ap.build);
  const J = joints(d);
  // Bones
  const bones = {} as Record<BoneName, THREE.Bone>;
  for (const name of BONES) { bones[name] = new THREE.Bone(); bones[name].name = name; }
  for (const name of BONES) {
    const p = PARENT[name];
    if (p) { bones[p].add(bones[name]); bones[name].position.copy((J as any)[name]); }
  }
  const root = new THREE.Group();
  root.add(bones.root);
  bones.root.scale.setScalar(d.scale);
  bones.root.updateMatrixWorld(true);
  const boneArr = BONES.map((n) => bones[n]);
  const skeleton = new THREE.Skeleton(boneArr);

  const build = (lod: 'high' | 'low') => {
    const seg = lod === 'high' ? 8 : 5;
    const sph = lod === 'high' ? [10, 8] : [6, 5];
    const parts: THREE.BufferGeometry[] = [];
    // bone world matrices in model space (without the root scale, applied at mesh level)
    const worldOf = (b: BoneName) => {
      const m = new THREE.Matrix4();
      const chain: BoneName[] = [];
      let c: BoneName | null = b;
      while (c && c !== 'root') { chain.unshift(c); c = PARENT[c]; }
      for (const n of chain) m.multiply(new THREE.Matrix4().makeTranslation((J as any)[n].x, (J as any)[n].y, (J as any)[n].z));
      return m;
    };
    const add = (geo: THREE.BufferGeometry, bone: BoneName, color: string, region: Region, local: THREE.Matrix4) => {
      parts.push(prep(geo, bone, color, region, worldOf(bone).multiply(local)));
    };
    const T = (x: number, y: number, z: number) => new THREE.Matrix4().makeTranslation(x, y, z);
    const S = (x: number, y: number, z: number) => new THREE.Matrix4().makeScale(x, y, z);
    const W = '#ffffff';
    const skin = ap.skin;
    const L = d.limb;
    const gloves = opts.isGK || ap.gloves;
    const gloveCol = opts.isGK ? '#e8e8e8' : ap.gloveColor;

    // Hips / shorts
    add(new THREE.CylinderGeometry(0.155 * d.torsoR, 0.165 * d.torsoR, 0.2, seg), 'hips', W, REG.shorts, T(0, -0.02, 0).multiply(S(1, 1, 0.72)));
    // Torso (shirt pattern wraps around)
    add(new THREE.CylinderGeometry(0.19 * d.torsoR * d.shoulder, 0.155 * d.torsoR, 0.48, seg + 4, 1, true), 'spine', W, REG.shirt, T(0, 0.17, 0).multiply(S(1, 1, 0.62)));
    add(new THREE.SphereGeometry(0.19 * d.torsoR * d.shoulder, seg + 4, 4, 0, Math.PI * 2, 0, Math.PI / 2), 'chest', W, REG.shirtSolid, T(0, 0.14, 0).multiply(S(1, 0.4, 0.62)));
    add(new THREE.CircleGeometry(0.155 * d.torsoR, seg + 4), 'hips', W, REG.shirtSolid, T(0, 0.08, 0).multiply(new THREE.Matrix4().makeRotationX(Math.PI / 2)).multiply(S(1, 0.62, 1)));
    // Neck & head
    add(new THREE.CylinderGeometry(0.05, 0.055, 0.12, seg), 'neck', skin, REG.white, T(0, 0.03, 0));
    add(new THREE.SphereGeometry(0.105, sph[0], sph[1]), 'head', skin, REG.white, T(0, 0.1, 0.005).multiply(S(0.92, 1.12, 1)));
    // nose & ears
    add(new THREE.BoxGeometry(0.025, 0.04, 0.03), 'head', skin, REG.white, T(0, 0.09, 0.1));
    add(new THREE.SphereGeometry(0.025, 4, 3), 'head', skin, REG.white, T(0.098, 0.1, 0));
    add(new THREE.SphereGeometry(0.025, 4, 3), 'head', skin, REG.white, T(-0.098, 0.1, 0));
    // eyes
    add(new THREE.BoxGeometry(0.022, 0.014, 0.01), 'head', '#1a1a1a', REG.white, T(0.035, 0.125, 0.098));
    add(new THREE.BoxGeometry(0.022, 0.014, 0.01), 'head', '#1a1a1a', REG.white, T(-0.035, 0.125, 0.098));
    // hair
    const hc = ap.hairColor;
    switch (ap.hair) {
      case 'buzz': add(new THREE.SphereGeometry(0.11, sph[0], 4, 0, Math.PI * 2, 0, Math.PI * 0.45), 'head', hc, REG.white, T(0, 0.115, -0.005).multiply(S(0.94, 1.1, 1.02))); break;
      case 'short': add(new THREE.SphereGeometry(0.118, sph[0], 5, 0, Math.PI * 2, 0, Math.PI * 0.5), 'head', hc, REG.white, T(0, 0.11, -0.01).multiply(S(0.96, 1.15, 1.04))); break;
      case 'quiff':
        add(new THREE.SphereGeometry(0.118, sph[0], 5, 0, Math.PI * 2, 0, Math.PI * 0.5), 'head', hc, REG.white, T(0, 0.11, -0.01).multiply(S(0.96, 1.1, 1.04)));
        add(new THREE.BoxGeometry(0.12, 0.06, 0.1), 'head', hc, REG.white, T(0, 0.23, 0.04).multiply(new THREE.Matrix4().makeRotationX(-0.4))); break;
      case 'afro': add(new THREE.SphereGeometry(0.16, sph[0], sph[1]), 'head', hc, REG.white, T(0, 0.17, -0.02).multiply(S(1, 0.85, 1))); break;
      case 'long':
        add(new THREE.SphereGeometry(0.12, sph[0], 5, 0, Math.PI * 2, 0, Math.PI * 0.55), 'head', hc, REG.white, T(0, 0.11, -0.01).multiply(S(0.98, 1.15, 1.05)));
        add(new THREE.BoxGeometry(0.21, 0.2, 0.08), 'head', hc, REG.white, T(0, 0.04, -0.07)); break;
      case 'mohawk': add(new THREE.BoxGeometry(0.035, 0.07, 0.22), 'head', hc, REG.white, T(0, 0.22, -0.01)); break;
      case 'bun':
        add(new THREE.SphereGeometry(0.115, sph[0], 5, 0, Math.PI * 2, 0, Math.PI * 0.5), 'head', hc, REG.white, T(0, 0.11, -0.01).multiply(S(0.95, 1.1, 1.04)));
        add(new THREE.SphereGeometry(0.05, 6, 5), 'head', hc, REG.white, T(0, 0.23, -0.06)); break;
      default: break; // bald
    }
    if (ap.headband) add(new THREE.CylinderGeometry(0.112, 0.112, 0.025, sph[0], 1, true), 'head', W, REG.trim, T(0, 0.17, 0).multiply(S(0.94, 1, 1.02)));
    switch (ap.facialHair) {
      case 'beard': add(new THREE.SphereGeometry(0.085, 6, 4, 0, Math.PI * 2, Math.PI * 0.5, Math.PI * 0.5), 'head', hc, REG.white, T(0, 0.075, 0.03).multiply(S(1.05, 1.1, 1))); break;
      case 'goatee': add(new THREE.BoxGeometry(0.04, 0.04, 0.03), 'head', hc, REG.white, T(0, 0.02, 0.085)); break;
      case 'moustache': add(new THREE.BoxGeometry(0.06, 0.012, 0.02), 'head', hc, REG.white, T(0, 0.065, 0.1)); break;
      case 'stubble': add(new THREE.SphereGeometry(0.097, 6, 4, 0, Math.PI * 2, Math.PI * 0.55, Math.PI * 0.45), 'head', '#000000', REG.white, T(0, 0.1, 0.008).multiply(S(0.93, 1.12, 1.01))); break;
      default: break;
    }
    // Arms (sleeve + skin forearm unless long sleeves / GK)
    for (const side of ['L', 'R'] as const) {
      const u = `uArm${side}` as BoneName, f = `fArm${side}` as BoneName, h = `hand${side}` as BoneName;
      const longSl = ap.sleeves || opts.isGK;
      add(new THREE.SphereGeometry(0.06 * L, 6, 5), u, W, REG.shirtSolid, T(0, 0, 0));
      add(new THREE.CylinderGeometry(0.056 * L, 0.048 * L, 0.29, seg), u, longSl ? W : W, REG.shirtSolid, T(0, -0.145, 0));
      add(new THREE.CylinderGeometry(0.046 * L, 0.036 * L, 0.26, seg), f, longSl ? W : skin, longSl ? REG.shirtSolid : REG.white, T(0, -0.13, 0));
      if (ap.wristband && !longSl) add(new THREE.CylinderGeometry(0.04, 0.04, 0.04, seg), f, W, REG.trim, T(0, -0.24, 0));
      add(new THREE.SphereGeometry(gloves ? 0.052 : 0.045, 6, 5), h, gloves ? gloveCol : skin, REG.white, T(0, -0.05, 0.005).multiply(S(0.8, 1.2, 1)));
    }
    // Legs: shorts on upper thigh, skin knee, socks shin, boots
    for (const side of ['L', 'R'] as const) {
      const th = `thigh${side}` as BoneName, sh = `shin${side}` as BoneName, ft = `foot${side}` as BoneName;
      add(new THREE.CylinderGeometry(0.085 * L, 0.07 * L, 0.2, seg), th, W, REG.shorts, T(0, -0.07, 0));
      add(new THREE.CylinderGeometry(0.07 * L, 0.055 * L, 0.26, seg), th, skin, REG.white, T(0, -0.3, 0));
      add(new THREE.SphereGeometry(0.056 * L, 6, 5), sh, skin, REG.white, T(0, 0, 0));
      add(new THREE.CylinderGeometry(0.056 * L, 0.04 * L, 0.42, seg), sh, W, REG.socks, T(0, -0.21, 0));
      add(new THREE.BoxGeometry(0.085, 0.07, 0.25), ft, ap.boots, REG.white, T(0, -0.02, 0.06));
    }
    // Shirt number on the back (two digit quads)
    if (opts.number > 0 && lod === 'high') {
      const digits = String(opts.number).split('').map(Number);
      const w = 0.085, hgt = 0.15;
      digits.forEach((dg, i) => {
        const off = (digits.length === 1 ? 0 : (i === 0 ? 1 : -1) * w * 0.5);
        const plane = new THREE.PlaneGeometry(w, hgt);
        // face backwards (-Z)
        add(plane, 'spine', W, REG.digit(dg), T(off, 0.2, -0.104 * d.torsoR).multiply(new THREE.Matrix4().makeRotationY(Math.PI)));
      });
    }
    const merged = mergeGeometries(parts, false)!;
    merged.computeBoundingSphere();
    merged.boundingSphere!.radius = 1.5;
    merged.boundingSphere!.center.set(0, 0.9, 0);
    for (const p of parts) p.dispose();
    const mesh = new THREE.SkinnedMesh(merged, material);
    mesh.bind(skeleton, new THREE.Matrix4());
    mesh.frustumCulled = true;
    // fixed, generous bounds so dives/slides never get culled at screen edges (skips per-frame recompute)
    mesh.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0.8, 0), 2.4);
    return mesh;
  };

  // geometry is authored at unit scale; skinning uses bone matrices which include root scale
  const high = build('high');
  // bind with bones at rest: build in unit space then let root.scale apply through the bones
  bones.root.scale.setScalar(1);
  bones.root.updateMatrixWorld(true);
  high.bind(skeleton);
  let low: THREE.SkinnedMesh | null = null;
  if (withLow) { low = build('low'); low.bind(skeleton); low.visible = false; }
  bones.root.scale.setScalar(d.scale);
  root.add(high);
  if (low) root.add(low);

  // referee card (hidden; attached to right hand)
  let card: THREE.Mesh | null = null;
  if (opts.number === 0) {
    card = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.1, 0.005), new THREE.MeshBasicMaterial({ color: '#ffd400' }));
    card.position.set(0, -0.12, 0.02);
    card.visible = false;
    bones.handR.add(card);
  }
  return { mesh: high, lowMesh: low, bones, root, card, height: ap.height / 100 };
}
