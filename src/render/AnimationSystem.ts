import * as THREE from 'three';
import { clamp, damp, smoothstep, wrapAngle } from '../core/math';
import type { AnimAction, AnimState } from '../match/MatchPlayer';
import { BONES, BI, type BoneName, type HumanoidRig } from './HumanoidRig';

/** Anything that can be animated: players, referee, replay ghosts. */
export interface Animatable {
  pos: THREE.Vector3; vel: THREE.Vector3; heading: number; anim: AnimState; state: string; jumpY: number;
  sprinting: boolean; faceTarget?: THREE.Vector3 | null; isGK?: boolean;
}

const NB = BONES.length;
// Pose layout: NB*3 euler values + extras
const EX = NB * 3;
const P_ROOT_Y = EX, P_HIPS_Y = EX + 1, P_SIZE = EX + 2;

type Pose = Float32Array;
const newPose = () => new Float32Array(P_SIZE);

function set(p: Pose, b: BoneName, x: number, y = 0, z = 0) { const i = BI[b] * 3; p[i] = x; p[i + 1] = y; p[i + 2] = z; }
function addTo(p: Pose, b: BoneName, x: number, y = 0, z = 0) { const i = BI[b] * 3; p[i] += x; p[i + 1] += y; p[i + 2] += z; }

/** Keyframe interpolation: keys = [[u, value], ...] with smoothstep easing between keys. */
function kf(u: number, keys: number[][]): number {
  if (u <= keys[0][0]) return keys[0][1];
  for (let i = 1; i < keys.length; i++) {
    if (u <= keys[i][0]) {
      const [u0, v0] = keys[i - 1], [u1, v1] = keys[i];
      const t = smoothstep(0, 1, (u - u0) / (u1 - u0));
      return v0 + (v1 - v0) * t;
    }
  }
  return keys[keys.length - 1][1];
}

/** Per-actor animation state (phase, smoothing buffers). */
export class ActorAnimator {
  phase = Math.random() * Math.PI * 2;
  cur = newPose();
  tgt = newPose();
  act = newPose();
  actionW = 0;
  lastAction: AnimAction = 'none';
  lastVariant = '';
  prevHeading = 0;
  turnRate = 0;
  prevSpeed = 0;
  accel = 0;
  idleSeed = Math.random() * 10;
  euler = new THREE.Euler();
  heldActionT = 0;
  /** extra root rotation that must not be smoothed (backflip) */
  rawRootPitch = 0;
  rootPitch = 0; rootRoll = 0;
  heldAction: AnimState = { action: 'none', t: 0, dur: 0, variant: '', side: 1, loop: false };

  constructor(public rig: HumanoidRig) {}

  update(a: Animatable, dt: number, time: number) {
    const tgt = this.tgt;
    tgt.fill(0);
    const sp = Math.hypot(a.vel.x, a.vel.z);
    // body-local velocity
    const fx = Math.cos(a.heading), fz = Math.sin(a.heading);
    const vFwd = a.vel.x * fx + a.vel.z * fz;
    const vSide = -a.vel.x * fz + a.vel.z * fx;  // +left
    this.turnRate = this.turnRate + (wrapAngle(a.heading - this.prevHeading) / Math.max(dt, 1e-3) - this.turnRate) * damp(8, dt);
    this.prevHeading = a.heading;
    this.accel = this.accel + ((sp - this.prevSpeed) / Math.max(dt, 1e-3) - this.accel) * damp(6, dt);
    this.prevSpeed = sp;

    // ---------------- locomotion layer
    const back = vFwd < -0.3 && Math.abs(vFwd) > Math.abs(vSide) * 0.8;
    const strafe = Math.abs(vSide) > Math.abs(vFwd) * 1.2 && sp > 0.5;
    const strideLen = 1.0 + sp * 0.3;
    this.phase += dt * (sp / strideLen) * Math.PI * 2 * (back ? -1 : 1);
    const A = clamp(sp / 9, 0, 1);
    const walkA = clamp(sp / 2.5, 0, 1);
    const ph = this.phase;
    const idle = 1 - walkA;
    const legAmp = (0.25 + 0.75 * A) * walkA * (back ? 0.6 : 1);
    if (!strafe) {
      set(tgt, 'thighL', -Math.sin(ph) * legAmp * 0.9);
      set(tgt, 'thighR', Math.sin(ph) * legAmp * 0.9);
      const kneeL = (0.1 + (0.4 + 1.2 * A) * Math.max(0, Math.cos(ph))) * walkA;
      const kneeR = (0.1 + (0.4 + 1.2 * A) * Math.max(0, -Math.cos(ph))) * walkA;
      set(tgt, 'shinL', kneeL); set(tgt, 'shinR', kneeR);
      set(tgt, 'footL', -0.15 * walkA + Math.sin(ph) * 0.2 * walkA);
      set(tgt, 'footR', -0.15 * walkA - Math.sin(ph) * 0.2 * walkA);
    } else {
      // side-steps: legs abduct alternately, slight crossover
      const s = Math.sign(vSide);
      const amp = 0.25 * walkA;
      set(tgt, 'thighL', 0, 0, (Math.sin(ph) * amp + 0.05) * 1);
      set(tgt, 'thighR', 0, 0, (-Math.sin(ph) * amp - 0.05) * 1);
      set(tgt, 'shinL', 0.25 * walkA + Math.max(0, Math.cos(ph)) * 0.3);
      set(tgt, 'shinR', 0.25 * walkA + Math.max(0, -Math.cos(ph)) * 0.3);
      addTo(tgt, 'hips', 0, s * 0.15, 0);
    }
    const armAmp = (0.25 + 0.9 * A) * walkA;
    set(tgt, 'uArmL', Math.sin(ph) * armAmp, 0, 0.1 + A * 0.12);
    set(tgt, 'uArmR', -Math.sin(ph) * armAmp, 0, -0.1 - A * 0.12);
    set(tgt, 'fArmL', -(0.25 + A * 1.15));
    set(tgt, 'fArmR', -(0.25 + A * 1.15));
    // torso lean with speed and acceleration, counter-rotation, lean into turns
    const lean = (back ? -0.08 : 0.04 + A * 0.24) + clamp(this.accel * 0.025, -0.15, 0.2);
    set(tgt, 'spine', lean, 0, 0);
    set(tgt, 'chest', 0.02, Math.sin(ph) * 0.18 * A, 0);
    set(tgt, 'hips', 0, -Math.sin(ph) * 0.12 * A, clamp(-this.turnRate * sp * 0.012, -0.3, 0.3));
    tgt[P_HIPS_Y] = walkA * (A * 0.045 * Math.cos(2 * ph) - A * 0.05);
    // idle breathing / weight shift
    if (idle > 0) {
      const t = time + this.idleSeed;
      addTo(tgt, 'chest', Math.sin(t * 1.8) * 0.015 * idle);
      addTo(tgt, 'hips', 0, 0, Math.sin(t * 0.5) * 0.03 * idle);
      addTo(tgt, 'head', Math.sin(t * 0.7) * 0.03 * idle, Math.sin(t * 0.4) * 0.15 * idle);
      addTo(tgt, 'thighL', 0, 0, 0.04 * idle); addTo(tgt, 'thighR', 0, 0, -0.04 * idle);
    }
    // defensive jockey / GK ready stance when facing a target and moving slowly
    if (a.faceTarget && sp < 5 && (a.state === 'normal')) {
      const crouch = a.isGK ? 0.9 : 0.45;
      addTo(tgt, 'thighL', -0.35 * crouch); addTo(tgt, 'thighR', -0.35 * crouch);
      addTo(tgt, 'shinL', 0.7 * crouch); addTo(tgt, 'shinR', 0.7 * crouch);
      addTo(tgt, 'spine', 0.25 * crouch);
      tgt[P_HIPS_Y] -= 0.08 * crouch;
      if (a.isGK) { set(tgt, 'uArmL', -0.4, 0, 0.7); set(tgt, 'uArmR', -0.4, 0, -0.7); set(tgt, 'fArmL', -0.6); set(tgt, 'fArmR', -0.6); }
      else { addTo(tgt, 'uArmL', 0, 0, 0.25); addTo(tgt, 'uArmR', 0, 0, -0.25); }
    }

    // ---------------- action layer
    let action = a.anim.action;
    let at = a.anim.t, dur = Math.max(0.01, a.anim.dur);
    const variant = a.anim.variant, side = a.anim.side || 1;
    // persistent states without an explicit anim
    if (action === 'none' && a.state === 'fallen') { action = 'fall'; at = 2; dur = 2; }
    if (action === 'none' && a.state === 'slide') { action = 'slide'; at = 0.5; dur = 1.3; }
    if (action === 'none' && a.state === 'dive') { action = 'dive'; at = 0.7; dur = 1.2; }
    if (action === 'none' && a.state === 'injured') { action = 'injured'; at = 1; dur = 2; }
    if (action === 'none' && a.state === 'gkHold') { action = 'catch'; at = 0.5; dur = 0.6; }
    const act = this.act;
    act.fill(0);
    let w = 0;
    let rootPitch = 0, rootRoll = 0, rootY = 0, raw = false;
    let full = false; // action overrides locomotion entirely
    if (action !== 'none') {
      const u = clamp(at / dur, 0, 1);
      w = 1;
      const fadeIn = clamp(at / 0.08, 0, 1);
      const fadeOut = a.anim.loop ? 1 : clamp((dur - at) / 0.12, 0, 1);
      w = Math.min(fadeIn, fadeOut);
      // the kicking leg: right foot unless side=-1
      const K: ['thighR', 'shinR', 'footR'] | ['thighL', 'shinL', 'footL'] = side >= 0 ? ['thighR', 'shinR', 'footR'] : ['thighL', 'shinL', 'footL'];
      const Sp: ['thighR', 'shinR'] | ['thighL', 'shinL'] = side >= 0 ? ['thighL', 'shinL'] : ['thighR', 'shinR'];
      const armOut = (z: number) => { set(act, 'uArmL', -0.2, 0, z); set(act, 'uArmR', -0.2, 0, -z); };
      switch (action) {
        case 'kick': case 'gkKick': case 'chip': {
          full = true;
          const amp = action === 'chip' ? 0.8 : 1;
          set(act, K[0], kf(u, [[0, 0], [0.35, 0.75], [0.5, -1.25 * amp], [0.75, -1.0 * amp], [1, 0]]));
          set(act, K[1], kf(u, [[0, 0.2], [0.35, 1.5], [0.5, 0.15], [1, 0.2]]));
          set(act, Sp[0], kf(u, [[0, 0], [0.4, -0.25], [1, 0]])); set(act, Sp[1], kf(u, [[0, 0.2], [0.4, 0.5], [1, 0.15]]));
          set(act, 'spine', kf(u, [[0, 0.1], [0.35, 0.2], [0.55, action === 'chip' ? -0.25 : -0.1], [1, 0.05]]), kf(u, [[0, 0], [0.35, 0.25 * side], [0.6, -0.2 * side], [1, 0]]));
          armOut(kf(u, [[0, 0.3], [0.4, 1.0], [0.6, 0.9], [1, 0.3]]));
          rootY = kf(u, [[0, 0], [0.45, 0.04], [0.6, 0], [1, 0]]);
          break;
        }
        case 'pass': {
          set(act, K[0], kf(u, [[0, 0], [0.35, 0.45], [0.55, -0.65], [1, 0]]), kf(u, [[0, 0], [0.3, 0.35 * side], [1, 0]]));
          set(act, K[1], kf(u, [[0, 0.2], [0.35, 0.7], [0.55, 0.1], [1, 0.2]]));
          set(act, Sp[1], 0.3);
          set(act, 'spine', 0.15, kf(u, [[0, 0], [0.5, -0.15 * side], [1, 0]]));
          armOut(0.5);
          full = true;
          break;
        }
        case 'cross': {
          full = true;
          set(act, K[0], kf(u, [[0, 0], [0.3, 0.8], [0.5, -1.1], [0.8, -0.8], [1, 0]]), kf(u, [[0, 0], [0.4, -0.4 * side], [1, 0]]), kf(u, [[0, 0], [0.5, 0.25 * -side], [1, 0]]));
          set(act, K[1], kf(u, [[0, 0.2], [0.3, 1.4], [0.5, 0.2], [1, 0.2]]));
          set(act, Sp[1], 0.35);
          set(act, 'spine', kf(u, [[0, 0.1], [0.5, -0.25], [1, 0]]), kf(u, [[0, 0], [0.5, 0.4 * side], [1, 0]]), 0);
          armOut(kf(u, [[0, 0.4], [0.5, 1.3], [1, 0.4]]));
          break;
        }
        case 'volley': {
          full = true;
          set(act, K[0], kf(u, [[0, 0], [0.3, 0.3], [0.5, -1.4], [1, -0.2]]), 0, kf(u, [[0, 0], [0.5, 0.9 * -side], [1, 0]]));
          set(act, K[1], kf(u, [[0, 0.5], [0.5, 0.2], [1, 0.3]]));
          rootRoll = kf(u, [[0, 0], [0.5, 0.35 * side], [1, 0]]);
          set(act, 'spine', -0.1, 0.3 * side);
          armOut(1.2);
          break;
        }
        case 'header': {
          full = true;
          set(act, 'thighL', kf(u, [[0, -0.4], [0.4, -0.1], [1, 0]])); set(act, 'thighR', kf(u, [[0, -0.4], [0.4, -0.1], [1, 0]]));
          set(act, 'shinL', kf(u, [[0, 0.8], [0.4, 0.4], [1, 0.2]])); set(act, 'shinR', kf(u, [[0, 0.8], [0.4, 0.6], [1, 0.2]]));
          set(act, 'spine', kf(u, [[0, 0.2], [0.35, -0.35], [0.55, 0.35], [1, 0.1]]));
          set(act, 'neck', kf(u, [[0, 0], [0.35, -0.3], [0.55, 0.45], [1, 0]]));
          set(act, 'uArmL', -0.8, 0, 0.9); set(act, 'uArmR', -0.8, 0, -0.9);
          set(act, 'fArmL', -0.8); set(act, 'fArmR', -0.8);
          break;
        }
        case 'tackle': {
          full = true;
          set(act, K[0], kf(u, [[0, 0], [0.3, -1.1], [0.8, -1.0], [1, 0]]), 0, 0.15 * -side);
          set(act, K[1], kf(u, [[0, 0.3], [0.3, 0.1], [1, 0.2]]));
          set(act, Sp[0], kf(u, [[0, 0], [0.3, 0.3], [1, 0]])); set(act, Sp[1], kf(u, [[0, 0.2], [0.3, 1.1], [1, 0.2]]));
          set(act, 'spine', kf(u, [[0, 0.2], [0.3, 0.45], [1, 0.1]]));
          armOut(0.6);
          rootY = kf(u, [[0, 0], [0.3, -0.22], [0.8, -0.2], [1, 0]]);
          break;
        }
        case 'slide': {
          full = true;
          rootPitch = kf(u, [[0, 0], [0.15, -1.15], [0.65, -1.2], [0.85, -0.6], [1, 0]]);
          rootY = kf(u, [[0, 0], [0.15, 0.15], [0.65, 0.15], [1, 0]]);
          set(act, K[0], kf(u, [[0, 0], [0.15, -0.35], [0.65, -0.35], [1, 0]]));
          set(act, K[1], 0.05);
          set(act, Sp[0], kf(u, [[0, 0], [0.15, -0.9], [0.7, -0.9], [1, 0]]), 0, 0.2 * side); set(act, Sp[1], kf(u, [[0, 0], [0.15, 1.9], [0.7, 1.9], [1, 0.3]]));
          set(act, 'spine', kf(u, [[0, 0], [0.15, 0.6], [0.65, 0.6], [1, 0]]));
          set(act, 'uArmL', 0.6, 0, 0.6); set(act, 'uArmR', 0.6, 0, -0.6);
          set(act, 'neck', 0.4);
          break;
        }
        case 'fall': case 'stumble': {
          if (action === 'stumble') {
            set(act, 'spine', kf(u, [[0, 0], [0.3, 0.5], [0.7, 0.3], [1, 0]]), 0, kf(u, [[0, 0], [0.3, 0.3], [1, 0]]));
            set(act, 'uArmL', -0.5, 0, kf(u, [[0, 0.2], [0.3, 1.4], [1, 0.2]])); set(act, 'uArmR', -0.8, 0, -kf(u, [[0, 0.2], [0.4, 1.2], [1, 0.2]]));
            rootRoll = kf(u, [[0, 0], [0.35, 0.15], [1, 0]]);
            break;
          }
          full = true;
          rootPitch = kf(u, [[0, 0], [0.25, 0.6], [0.45, 1.45], [1, 1.5]]);
          rootY = kf(u, [[0, 0], [0.45, 0.1], [1, 0.12]]);
          set(act, 'uArmL', kf(u, [[0, 0], [0.4, -2.2], [1, -2.6]]), 0, 0.4); set(act, 'uArmR', kf(u, [[0, 0], [0.4, -2.2], [1, -2.6]]), 0, -0.4);
          set(act, 'fArmL', -0.4); set(act, 'fArmR', -0.4);
          set(act, 'thighL', 0.1); set(act, 'shinL', kf(u, [[0, 0.3], [1, 0.6]]));
          set(act, 'thighR', 0.2); set(act, 'shinR', kf(u, [[0, 0.3], [1, 1.2]]));
          set(act, 'neck', -0.6);
          break;
        }
        case 'getup': {
          full = true;
          rootPitch = kf(u, [[0, 1.45], [0.4, 0.9], [0.75, 0.2], [1, 0]]);
          rootY = kf(u, [[0, 0.12], [0.6, 0.0], [1, 0]]);
          set(act, 'thighL', kf(u, [[0, 0], [0.4, -1.4], [1, 0]])); set(act, 'shinL', kf(u, [[0, 0.5], [0.4, 2.0], [1, 0.1]]));
          set(act, 'thighR', kf(u, [[0, 0], [0.5, -0.8], [1, 0]])); set(act, 'shinR', kf(u, [[0, 0.5], [0.5, 1.6], [1, 0.1]]));
          set(act, 'uArmL', kf(u, [[0, -2.2], [0.5, -0.5], [1, 0]]), 0, 0.3); set(act, 'uArmR', kf(u, [[0, -2.2], [0.5, -0.5], [1, 0]]), 0, -0.3);
          break;
        }
        case 'dive': {
          full = true;
          const hi = variant === 'high' ? 1 : variant === 'low' ? -0.6 : 0;
          rootRoll = kf(u, [[0, 0], [0.12, 0.3 * side], [0.4, 1.35 * side], [1, 1.5 * side]]);
          rootY = kf(u, [[0, 0], [0.3, 0.35 + hi * 0.35], [0.55, 0.15], [0.7, 0.08], [1, 0.08]]);
          // arms extended over the head toward the dive side
          set(act, 'uArmL', -0.3, 0, kf(u, [[0, 0.5], [0.25, 2.9], [1, 2.8]]));
          set(act, 'uArmR', -0.3, 0, -kf(u, [[0, 0.5], [0.25, 2.9], [1, 2.8]]));
          set(act, 'fArmL', -0.1); set(act, 'fArmR', -0.1);
          set(act, 'thighL', -0.2, 0, 0.15 * side); set(act, 'thighR', -0.1, 0, 0.15 * side);
          set(act, 'shinL', 0.3); set(act, 'shinR', 0.4);
          set(act, 'spine', 0, 0, 0.15 * side);
          break;
        }
        case 'catch': {
          set(act, 'uArmL', -1.35, 0, -0.15); set(act, 'uArmR', -1.35, 0, 0.15);
          set(act, 'fArmL', -0.7); set(act, 'fArmR', -0.7);
          set(act, 'spine', 0.25);
          break;
        }
        case 'parry': case 'punch': {
          const up = action === 'punch' ? -2.8 : -1.8;
          set(act, side >= 0 ? 'uArmR' : 'uArmL', kf(u, [[0, -1.0], [0.3, up], [1, up * 0.7]]), 0, 0.2 * -side);
          set(act, 'spine', -0.1);
          break;
        }
        case 'throw': {
          full = true;
          set(act, 'uArmR', kf(u, [[0, -1.0], [0.35, -2.9], [0.6, -1.0], [1, -0.4]]), 0, -0.2);
          set(act, 'fArmR', kf(u, [[0, -0.5], [0.35, -1.2], [0.6, 0], [1, -0.2]]));
          set(act, 'uArmL', -1.2, 0, 0.3);
          set(act, 'spine', kf(u, [[0, 0], [0.35, -0.2], [0.65, 0.35], [1, 0.1]]), kf(u, [[0, 0], [0.35, 0.4], [0.7, -0.3], [1, 0]]));
          set(act, 'thighL', -0.4); set(act, 'shinL', 0.3);
          break;
        }
        case 'throwIn': {
          full = true;
          const hold = variant === 'hold';
          const armX = hold ? -3.0 : kf(u, [[0, -3.0], [0.3, -3.3], [0.6, -1.4], [1, -0.6]]);
          set(act, 'uArmL', armX, 0, 0.1); set(act, 'uArmR', armX, 0, -0.1);
          set(act, 'fArmL', hold ? -1.0 : kf(u, [[0, -1.2], [0.5, -0.1], [1, -0.2]])); set(act, 'fArmR', hold ? -1.0 : kf(u, [[0, -1.2], [0.5, -0.1], [1, -0.2]]));
          set(act, 'spine', hold ? -0.15 : kf(u, [[0, -0.3], [0.5, 0.3], [1, 0.1]]));
          set(act, 'thighL', -0.2);
          break;
        }
        case 'skill': {
          set(act, 'hips', 0, 0, 0.3 * side);
          set(act, side > 0 ? 'thighL' : 'thighR', -0.3, 0, 0.45 * side);
          set(act, 'spine', 0.2, 0.2 * side, -0.25 * side);
          armOut(0.9);
          rootRoll = kf(u, [[0, 0], [0.4, 0.15 * side], [1, 0]]);
          break;
        }
        case 'trap': {
          set(act, K[0], kf(u, [[0, 0], [0.4, -0.55], [1, 0]]));
          set(act, K[1], kf(u, [[0, 0.2], [0.4, 0.7], [1, 0.2]]));
          set(act, 'spine', 0.15);
          break;
        }
        case 'shoulder': {
          set(act, 'spine', 0.15, 0, 0.35 * side);
          set(act, side > 0 ? 'uArmL' : 'uArmR', 0, 0, 0.05);
          rootRoll = kf(u, [[0, 0], [0.3, 0.2 * side], [1, 0]]);
          break;
        }
        case 'celebrate': this.celebrate(act, variant, at, u, time); full = variant !== 'run'; if (variant === 'kneeSlide') { rootY = -0.42; } if (variant === 'backflip') { const bu = clamp(at / 0.9, 0, 1); rootPitch = -Math.PI * 2 * smoothstep(0.15, 0.85, bu); raw = true; rootY = Math.sin(Math.PI * bu) * 1.0; } if (variant === 'jumpFist' || variant === 'team') rootY = Math.max(0, Math.sin(at * 7)) * 0.25; break;
        case 'dejected': {
          full = true;
          const v = (this.idleSeed | 0) % 3;
          if (v === 0) { // hands on head
            set(act, 'uArmL', -2.4, 0, 0.6); set(act, 'uArmR', -2.4, 0, -0.6); set(act, 'fArmL', -2.3); set(act, 'fArmR', -2.3);
            set(act, 'neck', 0.3); set(act, 'spine', -0.05);
          } else if (v === 1) { // hands on knees
            set(act, 'spine', 0.9); set(act, 'thighL', -0.35); set(act, 'thighR', -0.35); set(act, 'shinL', 0.5); set(act, 'shinR', 0.5);
            set(act, 'uArmL', -0.9, 0, 0.1); set(act, 'uArmR', -0.9, 0, -0.1); rootY = -0.06;
          } else { // crouch, head down
            set(act, 'thighL', -1.6); set(act, 'thighR', -1.6); set(act, 'shinL', 2.3); set(act, 'shinR', 2.3); rootY = -0.5;
            set(act, 'spine', 0.6); set(act, 'neck', 0.5); set(act, 'uArmL', -0.6, 0, 0.2); set(act, 'uArmR', -0.6, 0, -0.2);
          }
          break;
        }
        case 'clap': {
          const c = Math.sin(at * 14) * 0.18;
          set(act, 'uArmL', -1.1, 0, -0.2 + c); set(act, 'uArmR', -1.1, 0, 0.2 - c);
          set(act, 'fArmL', -1.0); set(act, 'fArmR', -1.0);
          break;
        }
        case 'injured': {
          full = true;
          rootPitch = -1.45; rootY = 0.1;
          set(act, 'thighR', -1.2); set(act, 'shinR', 2.0);
          set(act, 'uArmL', -1.6, 0, 0.3); set(act, 'uArmR', -1.6, 0, -0.3); set(act, 'fArmL', -1.2); set(act, 'fArmR', -1.2);
          set(act, 'neck', 0.4 + Math.sin(time * 3) * 0.1);
          break;
        }
        case 'whistle': {
          set(act, 'uArmR', -1.4, 0, 0.35); set(act, 'fArmR', -2.2);
          set(act, 'uArmL', kf(u, [[0, 0], [0.3, -0.3], [1, -0.2]]), 0, kf(u, [[0, 0.1], [0.3, 1.2], [1, 1.1]]));
          break;
        }
        case 'point': {
          const arm: BoneName = side >= 0 ? 'uArmL' : 'uArmR';
          set(act, arm, -0.3, 0, kf(u, [[0, 0.1], [0.2, 1.5], [1, 1.5]]) * (side >= 0 ? 1 : -1));
          set(act, side >= 0 ? 'fArmL' : 'fArmR', 0);
          set(act, 'uArmR', -1.4, 0, 0.35); set(act, 'fArmR', -2.2);
          break;
        }
        case 'card': {
          set(act, 'uArmR', kf(u, [[0, 0], [0.2, -3.05], [0.85, -3.05], [1, 0]]), 0, -0.05);
          set(act, 'fArmR', 0);
          set(act, 'spine', -0.08);
          set(act, 'uArmL', -0.2, 0, 0.3);
          break;
        }
        case 'advantage': {
          set(act, 'uArmL', kf(u, [[0, 0], [0.25, -1.45], [0.8, -1.45], [1, 0]]), 0, 0.2);
          set(act, 'uArmR', kf(u, [[0, 0], [0.25, -1.45], [0.8, -1.45], [1, 0]]), 0, -0.2);
          set(act, 'fArmL', 0); set(act, 'fArmR', 0);
          break;
        }
        case 'wave': {
          set(act, 'uArmR', -2.6, 0, -0.3); set(act, 'fArmR', -0.4 + Math.sin(at * 10) * 0.35);
          break;
        }
        case 'gkReady': {
          full = true;
          const bob = Math.sin(time * 6) * 0.04;
          set(act, 'thighL', -0.5, 0, 0.2); set(act, 'thighR', -0.5, 0, -0.2);
          set(act, 'shinL', 0.9); set(act, 'shinR', 0.9);
          set(act, 'spine', 0.35);
          set(act, 'uArmL', -0.5, 0, 0.9); set(act, 'uArmR', -0.5, 0, -0.9); set(act, 'fArmL', -0.4); set(act, 'fArmR', -0.4);
          rootY = -0.12 + bob;
          break;
        }
        case 'placeBall': {
          full = true;
          set(act, 'spine', kf(u, [[0, 0], [0.4, 1.0], [0.7, 1.0], [1, 0]]));
          set(act, 'thighL', kf(u, [[0, 0], [0.4, -0.6], [1, 0]])); set(act, 'shinL', kf(u, [[0, 0], [0.4, 1.0], [1, 0]]));
          set(act, 'uArmL', kf(u, [[0, 0], [0.4, -1.2], [1, 0]])); set(act, 'uArmR', kf(u, [[0, 0], [0.4, -1.2], [1, 0]]));
          rootY = kf(u, [[0, 0], [0.4, -0.15], [1, 0]]);
          break;
        }
        default: w = 0;
      }
    }
    this.actionW = w;
    // blend action over locomotion: full-body actions replace, partial ones replace only bones they set
    for (let i = 0; i < EX; i++) {
      const v = act[i];
      if (full) tgt[i] = tgt[i] * (1 - w) + v * w;
      else if (v !== 0) tgt[i] = tgt[i] * (1 - w) + v * w;
    }
    tgt[P_ROOT_Y] = rootY * w + a.jumpY;
    rootPitch *= w; rootRoll *= w;
    // smooth toward target (no snapping between states)
    const k = damp(raw ? 60 : 22, dt);
    const cur = this.cur;
    for (let i = 0; i < P_SIZE; i++) cur[i] += (tgt[i] - cur[i]) * k;
    if (raw) { this.rootPitch = rootPitch; }
    else this.rootPitch += (rootPitch - this.rootPitch) * k;
    this.rootRoll += (rootRoll - this.rootRoll) * k;
    this.apply();
  }

  private celebrate(act: Pose, v: string, at: number, u: number, time: number) {
    switch (v) {
      case 'run': set(act, 'uArmL', -0.3, 0, 2.4); set(act, 'uArmR', -0.3, 0, -2.4); set(act, 'fArmL', -0.4); set(act, 'fArmR', -0.4); break;
      case 'kneeSlide':
        set(act, 'thighL', 0.05, 0, 0.15); set(act, 'thighR', 0.05, 0, -0.15); set(act, 'shinL', 1.55); set(act, 'shinR', 1.55);
        set(act, 'footL', 0.4); set(act, 'footR', 0.4);
        set(act, 'spine', -0.45); set(act, 'chest', -0.15); set(act, 'neck', -0.35);
        set(act, 'uArmL', -0.4, 0, 1.6); set(act, 'uArmR', -0.4, 0, -1.6); set(act, 'fArmL', -0.3); set(act, 'fArmR', -0.3);
        break;
      case 'armsRaised': {
        const b = Math.sin(at * 5) * 0.08;
        set(act, 'uArmL', -0.2, 0, 2.75 + b); set(act, 'uArmR', -0.2, 0, -2.75 - b); set(act, 'fArmL', -0.2); set(act, 'fArmR', -0.2);
        set(act, 'spine', -0.2); set(act, 'neck', -0.4);
        break;
      }
      case 'cornerRun': case 'jumpFist': {
        const pump = Math.sin(at * 8);
        set(act, 'uArmR', -1.2 - Math.max(0, pump) * 1.6, 0, -0.3); set(act, 'fArmR', -1.6 + Math.max(0, pump) * 1.2);
        set(act, 'uArmL', -0.4, 0, 0.6); set(act, 'fArmL', -1.2);
        set(act, 'thighL', -0.3 * Math.max(0, Math.sin(at * 7))); set(act, 'shinL', 0.6 * Math.max(0, Math.sin(at * 7)));
        set(act, 'neck', -0.3);
        break;
      }
      case 'pointCrowd':
        set(act, 'uArmR', -2.2, 0, -0.2); set(act, 'fArmR', 0);
        set(act, 'uArmL', -1.2, 0, 1.2); set(act, 'fArmL', -2.0);
        set(act, 'spine', -0.15, -0.3); set(act, 'neck', -0.25);
        break;
      case 'airplane': {
        const sway = Math.sin(at * 3) * 0.35;
        set(act, 'uArmL', 0, 0, 1.55); set(act, 'uArmR', 0, 0, -1.55); set(act, 'fArmL', 0); set(act, 'fArmR', 0);
        set(act, 'spine', 0.15, 0, sway);
        break;
      }
      case 'backflip':
        set(act, 'thighL', kf(u, [[0, -0.6], [0.4, -1.6], [0.8, -0.3], [1, 0]])); set(act, 'thighR', kf(u, [[0, -0.6], [0.4, -1.6], [0.8, -0.3], [1, 0]]));
        set(act, 'shinL', kf(u, [[0, 1.0], [0.4, 2.2], [0.8, 0.4], [1, 0]])); set(act, 'shinR', kf(u, [[0, 1.0], [0.4, 2.2], [0.8, 0.4], [1, 0]]));
        set(act, 'uArmL', -0.2, 0, kf(u, [[0, 0.5], [0.3, 2.8], [1, 2.7]])); set(act, 'uArmR', -0.2, 0, -kf(u, [[0, 0.5], [0.3, 2.8], [1, 2.7]]));
        break;
      case 'shush':
        set(act, 'uArmR', -1.25, 0, 0.45); set(act, 'fArmR', -2.45); set(act, 'neck', 0.1, 0.25);
        set(act, 'uArmL', 0, 0, 0.3); set(act, 'spine', -0.1);
        break;
      case 'heartHands':
        set(act, 'uArmL', -1.6, 0, -0.35); set(act, 'uArmR', -1.6, 0, 0.35); set(act, 'fArmL', -1.3); set(act, 'fArmR', -1.3);
        set(act, 'neck', -0.15);
        break;
      case 'dance': {
        const t = at * 2 * Math.PI * 1.6;
        set(act, 'hips', 0, Math.sin(t) * 0.35, Math.sin(t) * 0.12);
        set(act, 'uArmL', -1.0 + Math.sin(t) * 1.2, 0, 0.8); set(act, 'uArmR', -1.0 - Math.sin(t) * 1.2, 0, -0.8);
        set(act, 'fArmL', -1.2); set(act, 'fArmR', -1.2);
        set(act, 'thighL', -Math.max(0, Math.sin(t)) * 0.6); set(act, 'shinL', Math.max(0, Math.sin(t)) * 1.0);
        set(act, 'thighR', -Math.max(0, -Math.sin(t)) * 0.6); set(act, 'shinR', Math.max(0, -Math.sin(t)) * 1.0);
        set(act, 'neck', 0, Math.sin(t) * 0.3);
        break;
      }
      case 'team':
        set(act, 'uArmL', -1.3, 0, -0.3); set(act, 'uArmR', -1.3, 0, 0.3); set(act, 'fArmL', -0.9); set(act, 'fArmR', -0.9);
        set(act, 'spine', 0.15);
        break;
      default: // generic joy
        set(act, 'uArmL', -0.3, 0, 2.5); set(act, 'uArmR', -0.3, 0, -2.5);
    }
    void time;
  }

  /** Write the current pose to the rig bones. */
  private apply() {
    const b = this.rig.bones;
    const cur = this.cur;
    const e = this.euler;
    for (let i = 1; i < NB; i++) {
      const bone = b[BONES[i]];
      e.set(cur[i * 3], cur[i * 3 + 1], cur[i * 3 + 2], 'XYZ');
      bone.quaternion.setFromEuler(e);
    }
    // root: pivot at feet; pitch/roll for falls/dives/slides; vertical lift
    const r = b.root;
    e.set(this.rootPitch, 0, -this.rootRoll, 'XYZ');
    r.quaternion.setFromEuler(e);
    r.position.y = cur[P_ROOT_Y];
    b.hips.position.y = 0.96 + cur[P_HIPS_Y];
  }
}
