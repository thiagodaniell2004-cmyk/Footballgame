import * as THREE from 'three';
import { clamp, saturate } from '../core/math';
import { Ball } from './Ball';
import { BALL_R, GRAVITY, PITCH } from './constants';
import type { MatchPlayer } from './MatchPlayer';
import type { Match } from './Match';

/**
 * PlayerActions: all ball-striking and defensive actions shared by the human controller and AI.
 * Execution quality depends on attributes, pressure, body orientation, power and difficulty.
 */

const UP = new THREE.Vector3(0, 1, 0);
const tmpA = new THREE.Vector3();
const tmpB = new THREE.Vector3();

export type KickKind = 'pass' | 'through' | 'lofted' | 'cross' | 'shot' | 'finesse' | 'chip' | 'volley' | 'header' | 'clearance' | 'throw' | 'punt' | 'throwIn' | 'freeKick' | 'penalty' | 'goalKick' | 'corner';

/** Pressure 0..1 from nearby opponents (closer & more of them = higher). */
export function pressureOn(m: Match, p: MatchPlayer): number {
  let pr = 0;
  for (const o of m.opponentsOf(p)) {
    const d = Math.hypot(o.pos.x - p.pos.x, o.pos.z - p.pos.z);
    if (d < 4) pr += (4 - d) / 4;
  }
  return saturate(pr);
}

/** Minimum distance from any opponent of `team` to the segment a→b (passing-lane safety). */
export function laneClearance(m: Match, team: number, ax: number, az: number, bx: number, bz: number): number {
  let best = 99;
  const abx = bx - ax, abz = bz - az;
  const len2 = abx * abx + abz * abz || 1;
  for (const o of m.players) {
    if (o.team === team || !o.onPitch) continue;
    const t = clamp(((o.pos.x - ax) * abx + (o.pos.z - az) * abz) / len2, 0, 1);
    // opponents near the start of a lane can't intercept as easily (ball is already past)
    const d = Math.hypot(o.pos.x - (ax + abx * t), o.pos.z - (az + abz * t)) + (t < 0.1 ? 1.5 : 0);
    if (d < best) best = d;
  }
  return best;
}

/**
 * Solve the launch velocity so that a ball struck from `from` with horizontal speed `vh` and spin `spin`
 * crosses the target point. Iteratively corrects the aim using the full physics simulation (drag + Magnus).
 */
export function solveLaunch(from: THREE.Vector3, target: THREE.Vector3, vh: number, spin: THREE.Vector3, iterations = 3): THREE.Vector3 {
  const aim = target.clone();
  const v = new THREE.Vector3();
  for (let i = 0; i < iterations; i++) {
    const dx = aim.x - from.x, dz = aim.z - from.z;
    const d = Math.hypot(dx, dz) || 0.01;
    const t = d / vh;
    const vy = (aim.y - from.y + 0.5 * GRAVITY * t * t) / t;
    v.set((dx / d) * vh, vy, (dz / d) * vh);
    // drag compensation
    v.multiplyScalar(1 + 0.0125 * vh * t * 0.5);
    const pts = Ball.simulate(from, v, spin, t * 2 + 0.5, 400);
    // find point closest to target distance along travel
    const td = Math.hypot(target.x - from.x, target.z - from.z);
    let hit: THREE.Vector3 | null = null;
    for (let k = 1; k < pts.length; k++) {
      const d1 = Math.hypot(pts[k].x - from.x, pts[k].z - from.z);
      if (d1 >= td) {
        const d0 = Math.hypot(pts[k - 1].x - from.x, pts[k - 1].z - from.z);
        const f = (td - d0) / Math.max(1e-4, d1 - d0);
        hit = pts[k - 1].clone().lerp(pts[k], f);
        break;
      }
    }
    if (!hit) { aim.y += 1.0; continue; }
    aim.x += (target.x - hit.x) * 0.9;
    aim.y += (target.y - hit.y) * 0.9;
    aim.z += (target.z - hit.z) * 0.9;
  }
  return v;
}

/** Rotate a horizontal vector by angle error. */
function yawError(v: THREE.Vector3, ang: number) {
  const c = Math.cos(ang), s = Math.sin(ang);
  const x = v.x * c - v.z * s, z = v.x * s + v.z * c;
  v.x = x; v.z = z;
}

/** Choose the best pass receiver in a direction (assisted passing). */
export function findPassTarget(m: Match, p: MatchPlayer, dir: THREE.Vector3 | null, through: boolean): MatchPlayer | null {
  let best: MatchPlayer | null = null, bestScore = -1e9;
  const ad = m.attackDir(p.team);
  for (const q of m.teammatesOf(p)) {
    if (q === p || !q.onPitch || q.state === 'fallen') continue;
    const vx = q.pos.x - p.pos.x, vz = q.pos.z - p.pos.z;
    const d = Math.hypot(vx, vz);
    if (d < 2.5 || d > 55) continue;
    let score = 0;
    if (dir && (dir.x || dir.z)) {
      const dl = Math.hypot(dir.x, dir.z);
      const cos = (vx * dir.x + vz * dir.z) / (d * dl);
      if (cos < 0.55) continue;
      score += cos * 4;
    }
    score -= d / (through ? 60 : 35);
    const clear = laneClearance(m, p.team, p.pos.x, p.pos.z, q.pos.x, q.pos.z);
    score += Math.min(clear, 4) * 0.35;
    if (through) score += ((q.pos.x - p.pos.x) * ad) / 25 + (q.vel.x * ad > 2 ? 0.6 : 0);
    if (q.isGK) score -= 1.5;
    if (score > bestScore) { bestScore = score; best = q; }
  }
  return best;
}

/** Common bookkeeping and physics when a player strikes the ball. */
function strike(m: Match, p: MatchPlayer, v: THREE.Vector3, spin: THREE.Vector3, kind: KickKind, receiver: MatchPlayer | null, anim: Parameters<MatchPlayer['play']>[0], animDur = 0.4) {
  const ball = m.ball;
  // move ball to the foot if it was slightly away
  ball.kick(v, spin, p, m.time);
  p.noTouchUntil = m.time + 0.28;
  if (p.state !== 'header' && p.state !== 'dive') p.setState('kick', animDur * 0.75);
  p.play(anim, animDur, '', p.data.foot === 'L' ? -1 : 1);
  m.registerKick(p, kind, receiver, v.length());
}

/** Ground pass / lofted pass / through ball. power01 from button hold. */
export function doPass(m: Match, p: MatchPlayer, dir: THREE.Vector3 | null, power01: number, mode: 'ground' | 'lofted' | 'through', errMul = 1): void {
  const ball = m.ball;
  let recv = findPassTarget(m, p, dir, mode === 'through');
  let target = new THREE.Vector3();
  const fwd = p.forward(tmpA);
  if (!recv && dir && (dir.x || dir.z)) {
    // pass into space in the given direction
    const d = 10 + power01 * 25;
    const dl = Math.hypot(dir.x, dir.z);
    target.set(p.pos.x + (dir.x / dl) * d, 0, p.pos.z + (dir.z / dl) * d);
  } else if (!recv) {
    target.set(p.pos.x + fwd.x * 15, 0, p.pos.z + fwd.z * 15);
  } else {
    const d0 = Math.hypot(recv.pos.x - ball.pos.x, recv.pos.z - ball.pos.z);
    const travel = d0 / (mode === 'lofted' ? 17 : 14);
    target.set(recv.pos.x + recv.vel.x * travel * 0.8, 0, recv.pos.z + recv.vel.z * travel * 0.8);
    if (mode === 'through') {
      const ad = m.attackDir(p.team);
      const lead = 5 + power01 * 9;
      // lead toward goal and along the runner's motion
      const rs = Math.hypot(recv.vel.x, recv.vel.z);
      const rx = rs > 2 ? recv.vel.x / rs : ad, rz = rs > 2 ? recv.vel.z / rs : 0;
      target.set(recv.pos.x + rx * lead + recv.vel.x * travel * 0.4, 0, recv.pos.z + rz * lead + recv.vel.z * travel * 0.4);
    }
  }
  target.x = clamp(target.x, -PITCH.HL + 1, PITCH.HL - 1);
  target.z = clamp(target.z, -PITCH.HW + 0.8, PITCH.HW - 0.8);
  const dist = Math.hypot(target.x - ball.pos.x, target.z - ball.pos.z);
  const skill = mode === 'ground' ? p.a('shortPassing') * 0.8 + p.a('vision') * 0.2 : p.a('longPassing') * 0.8 + p.a('vision') * 0.2;
  const pressure = pressureOn(m, p);
  const facing = Math.cos(Math.atan2(target.z - p.pos.z, target.x - p.pos.x) - p.heading);
  const errAng = (0.012 + (1 - skill) * 0.075) * (1 + pressure * 0.8) * (1 + (1 - facing) * 0.35) * (1 + dist / 60) * errMul;
  const spin = new THREE.Vector3();
  const v = new THREE.Vector3();
  const lofted = mode === 'lofted' || dist > 38 || (mode === 'through' && power01 > 0.7);
  if (!lofted) {
    const vEnd = mode === 'through' ? 5.5 + power01 * 3.5 : 7 + power01 * 5;
    const sp = clamp(Ball.groundPassSpeed(dist, vEnd) * (1 + m.rng.gauss(0, 0.05 * (1 - skill) * errMul + 0.01)), 5, 32);
    v.set(target.x - ball.pos.x, 0, target.z - ball.pos.z).normalize().multiplyScalar(sp);
    yawError(v, m.rng.gauss(0, errAng));
    v.y = 0.4;
    strike(m, p, v, spin, mode === 'through' ? 'through' : 'pass', recv, 'pass', 0.35);
  } else {
    const vh = clamp(12 + dist * 0.28, 14, 28);
    const dirN = tmpB.set(target.x - ball.pos.x, 0, target.z - ball.pos.z).normalize();
    spin.copy(dirN).cross(UP).multiplyScalar(-8); // backspin (lift)
    const tgt = new THREE.Vector3(target.x, recv ? 0.6 : 0.3, target.z);
    v.copy(solveLaunch(ball.pos, tgt, vh, spin, 2));
    yawError(v, m.rng.gauss(0, errAng));
    v.multiplyScalar(1 + m.rng.gauss(0, 0.04 * (1 - skill) * errMul));
    strike(m, p, v, spin, mode === 'through' ? 'through' : 'lofted', recv, 'pass', 0.45);
  }
  if (recv) recv.expectingPass = true;
}

/** Cross into the box. Picks a teammate in the box and aims for head height. */
export function doCross(m: Match, p: MatchPlayer, power01: number, errMul = 1, low = false): void {
  const ad = m.attackDir(p.team);
  const gx = ad * PITCH.HL;
  let best: MatchPlayer | null = null, bs = -1e9;
  for (const q of m.teammatesOf(p)) {
    if (q === p || q.isGK) continue;
    const dGoal = Math.abs(gx - q.pos.x);
    if (dGoal > 22 || Math.abs(q.pos.z) > 18) continue;
    const s = -dGoal * 0.1 - Math.abs(q.pos.z) * 0.05 + (q.data.attrs.heading / 100) * 1.5 + Math.random() * 0.6;
    if (s > bs) { bs = s; best = q; }
  }
  const tgt = new THREE.Vector3();
  if (best) tgt.set(best.pos.x + best.vel.x * 0.9, low ? 0.4 : 1.8, best.pos.z + best.vel.z * 0.9);
  else tgt.set(gx - ad * (8 + power01 * 6), 1.8, -Math.sign(p.pos.z || 1) * (2 + power01 * 5));
  tgt.x = clamp(tgt.x, -PITCH.HL + 2, PITCH.HL - 2);
  const ball = m.ball;
  const dist = Math.hypot(tgt.x - ball.pos.x, tgt.z - ball.pos.z);
  const skill = p.a('crossing');
  const vh = low ? clamp(16 + dist * 0.35, 18, 28) : clamp(15 + dist * 0.25, 16, 25);
  const dirN = tmpB.set(tgt.x - ball.pos.x, 0, tgt.z - ball.pos.z).normalize();
  // whipped cross: side spin curving away from keeper + backspin
  const side = Math.sign(p.pos.z) * ad;
  const spin = dirN.clone().cross(UP).multiplyScalar(-5).addScaledVector(UP, side * 10);
  const v = solveLaunch(ball.pos, tgt, vh, spin, 2);
  yawError(v, m.rng.gauss(0, (0.015 + (1 - skill) * 0.08) * (1 + pressureOn(m, p) * 0.6) * errMul));
  v.multiplyScalar(1 + m.rng.gauss(0, 0.05 * (1 - skill) * errMul));
  strike(m, p, v, spin, 'cross', best, 'cross', 0.5);
  if (best) best.expectingPass = true;
}

export interface ShotOptions {
  /** desired lateral aim on goal -1..1 (null = auto pick side away from keeper) */
  aimZ: number | null;
  power: number;          // 0..1
  kind: 'normal' | 'finesse' | 'chip' | 'volley' | 'header' | 'driven';
  errMul?: number;
}

/** Shoot at the opponent's goal. */
export function doShoot(m: Match, p: MatchPlayer, o: ShotOptions): void {
  const ball = m.ball;
  const ad = m.attackDir(p.team);
  const gx = ad * PITCH.HL;
  const gk = m.goalkeeperOf(p.team === 0 ? 1 : 0);
  let aimZ: number;
  if (o.aimZ === null) {
    const gkz = gk ? gk.pos.z : 0;
    aimZ = gkz > ball.pos.z * 0.15 ? -0.75 : 0.75;
    if (Math.random() < 0.25) aimZ = -aimZ * 0.6;
  } else aimZ = clamp(o.aimZ, -1, 1);
  const tz = aimZ * (PITCH.GOAL_HW - 0.45);
  const dist = Math.hypot(gx - ball.pos.x, tz - ball.pos.z);
  const pw = clamp(o.power, 0.05, 1);
  // Base speeds
  const powerAttr = p.a('shotPower');
  let vh = 15 + pw * (10 + powerAttr * 10);
  let ty = 0.35 + pw * pw * 1.2;
  const spin = new THREE.Vector3();
  const dirN = new THREE.Vector3(gx - ball.pos.x, 0, tz - ball.pos.z).normalize();
  const sideAxis = dirN.clone().cross(UP); // right-hand
  let finishing = dist < 18 ? p.a('finishing') : p.a('longShots') * 0.7 + p.a('finishing') * 0.3;
  let anim: Parameters<MatchPlayer['play']>[0] = 'kick';
  switch (o.kind) {
    case 'finesse': {
      vh *= 0.78; ty = 0.9 + pw * 0.6;
      // curl toward goal centre from the outside
      // Magnus F = k(ω×v); with ω = s·UP, F_z = -s·vx. To curl toward goal centre (−sign(tz)), s = sign(tz)·ad.
      spin.addScaledVector(UP, Math.sign(tz || 1) * ad * (18 + p.a('ballControl') * 10));
      finishing = finishing * 0.85 + p.a('ballControl') * 0.15 + 0.05;
      break;
    }
    case 'chip': {
      vh = 9 + dist * 0.38 + pw * 3; ty = 1.9;
      spin.addScaledVector(sideAxis, -6);
      anim = 'chip';
      break;
    }
    case 'volley': {
      finishing = finishing * 0.7 + p.a('ballControl') * 0.3 - 0.08;
      anim = 'volley';
      break;
    }
    case 'header': {
      vh = 9 + p.a('heading') * 8 + pw * 3; ty = 0.5;
      finishing = p.a('heading') * 0.85 + p.a('jumping') * 0.15 - 0.05;
      anim = 'header';
      break;
    }
    case 'driven': { vh *= 1.08; ty = 0.3 + pw * 0.4; break; }
    default: {
      // topspin / slight side spin based on foot
      spin.addScaledVector(sideAxis, 4 + pw * 6);
      break;
    }
  }
  const pressure = pressureOn(m, p);
  const facing = Math.cos(Math.atan2(tz - p.pos.z, gx - p.pos.x) - p.heading);
  const balance = p.a('balance');
  const errMul = (o.errMul ?? 1) * (1 + pressure * 0.7 * (1.2 - balance)) * (1 + (1 - facing) * 0.5) * (1 + Math.pow(pw, 3) * 0.9) * (1 + Math.max(0, dist - 16) / 25);
  const angErr = (0.008 + (1 - finishing) * 0.055) * errMul;
  const yErr = (0.12 + (1 - finishing) * 0.6) * errMul * (0.5 + pw);
  const target = new THREE.Vector3(gx, clamp(ty + m.rng.gauss(0, yErr) + (pw > 0.92 ? m.rng.range(0, 1.2) : 0), 0.15, 4.5), tz);
  const from = ball.pos.clone();
  if (o.kind === 'header') from.y = Math.max(from.y, 1.6);
  let v: THREE.Vector3;
  if (o.kind === 'chip') {
    // lob: land just under the bar
    v = solveLaunch(from, target.set(gx, 2.0, tz), vh, spin, 3);
  } else if (o.kind === 'finesse') {
    v = solveLaunch(from, target, vh, spin, 3);
  } else {
    v = solveLaunch(from, target, vh, spin, 2);
  }
  yawError(v, m.rng.gauss(0, angErr));
  if (o.kind === 'header') { p.setState('header', 0.5); p.play('header', 0.5); }
  strike(m, p, v, spin, o.kind === 'header' ? 'header' : o.kind === 'chip' ? 'chip' : o.kind === 'finesse' ? 'finesse' : o.kind === 'volley' ? 'volley' : 'shot', null, anim, 0.5);
  m.onShot(p, v);
}

/** Header pass/clearance (non-goal-bound). */
export function doHeaderDirected(m: Match, p: MatchPlayer, dir: THREE.Vector3, speed: number, up = 3) {
  const v = new THREE.Vector3(dir.x, 0, dir.z).normalize().multiplyScalar(speed);
  v.y = up;
  yawError(v, m.rng.gauss(0, 0.05 + (1 - p.a('heading')) * 0.25));
  p.setState('header', 0.5); p.play('header', 0.5);
  strike(m, p, v, new THREE.Vector3(), 'header', null, 'header', 0.5);
}

/** Big clearance upfield and wide. */
export function doClearance(m: Match, p: MatchPlayer) {
  const ad = m.attackDir(p.team);
  const sideZ = Math.sign(p.pos.z || (Math.random() - 0.5)) * m.rng.range(8, 28);
  const target = new THREE.Vector3(p.pos.x + ad * m.rng.range(30, 50), 0, sideZ);
  target.x = clamp(target.x, -PITCH.HL + 5, PITCH.HL - 5);
  const spin = new THREE.Vector3(target.x - p.pos.x, 0, target.z - p.pos.z).normalize().cross(UP).multiplyScalar(-6);
  const v = solveLaunch(m.ball.pos, target, 22, spin, 1);
  yawError(v, m.rng.gauss(0, 0.12));
  strike(m, p, v, spin, 'clearance', null, 'kick', 0.45);
}

/** Standing tackle: lunge at the ball carrier; success depends on tackling vs dribbling/strength and angle. */
export function doTackle(m: Match, p: MatchPlayer): void {
  if (!p.canAct || p.state === 'tackle') return;
  p.setState('tackle', 0.45);
  p.play('tackle', 0.45);
  const fwd = p.forward(tmpA);
  p.vel.addScaledVector(fwd, 2.2);
  const owner = m.ball.owner;
  if (!owner || owner.team === p.team) {
    // tackling a loose ball: poke it if close
    const d = Math.hypot(m.ball.pos.x - p.pos.x, m.ball.pos.z - p.pos.z);
    if (!owner && d < 1.6 && m.ball.pos.y < 0.8) {
      m.ball.vel.set(fwd.x * 6, 0.5, fwd.z * 6);
      m.ball.lastTouch = p;
    }
    return;
  }
  const dx = m.ball.pos.x - p.pos.x, dz = m.ball.pos.z - p.pos.z;
  const d = Math.hypot(dx, dz);
  const toCarrierAng = Math.atan2(owner.pos.z - p.pos.z, owner.pos.x - p.pos.x);
  const facingBall = Math.cos(Math.atan2(dz, dx) - p.heading);
  if (d > 2.0 || facingBall < 0.2) {
    // whiffed: may still clip the player
    const dp = Math.hypot(owner.pos.x - p.pos.x, owner.pos.z - p.pos.z);
    if (dp < 1.1 && Math.random() < 0.35) m.fouls.challengeContact(p, owner, 'trip', { missedBall: true });
    return;
  }
  p.stats.tackles++;
  // relative angle: from behind if tackler is behind the carrier's heading
  const behind = Math.cos(toCarrierAng - owner.heading) > 0.5; // tackler direction roughly same as carrier facing => behind
  const side = !behind && Math.abs(Math.cos(toCarrierAng - owner.heading)) < 0.5;
  const evading = owner.evadeUntil > m.time;
  // shoulder challenge when side-on
  if (side && Math.hypot(owner.pos.x - p.pos.x, owner.pos.z - p.pos.z) < 1.4) {
    const pw = 0.5 + (p.a('strength') - owner.a('strength')) * 0.9 + (p.a('balance') - owner.a('balance')) * 0.25 + (p.a('tackling') - 0.5) * 0.2;
    p.play('shoulder', 0.4);
    if (Math.random() < clamp(pw, 0.1, 0.9) && !evading) {
      m.loseBall(owner, p, 'shoulder');
      owner.setState('react', 0.35); owner.play('stumble', 0.5);
      p.stats.tacklesWon++;
      m.fouls.challengeContact(p, owner, 'shoulder', { wonBall: true });
    } else {
      p.setState('react', 0.4); p.play('stumble', 0.5);
      m.fouls.challengeContact(p, owner, 'push', { wonBall: false });
    }
    return;
  }
  let chance = 0.48 + (p.a('tackling') - owner.a('dribbling')) * 0.75 + (p.a('defAwareness') - 0.5) * 0.2 + (p.a('strength') - owner.a('strength')) * 0.15;
  chance -= owner.speed > 6 ? 0.08 : 0;
  if (behind) chance -= 0.2;
  if (evading) chance -= 0.5;
  chance = clamp(chance, 0.05, 0.92);
  if (Math.random() < chance) {
    p.stats.tacklesWon++;
    const keep = Math.random() < 0.35 + p.a('ballControl') * 0.3;
    m.loseBall(owner, keep ? p : null, 'tackle');
    if (!keep) { m.ball.vel.set(fwd.x * m.rng.range(3, 7) + m.rng.gauss(0, 1.5), 0.3, fwd.z * m.rng.range(3, 7) + m.rng.gauss(0, 1.5)); m.ball.lastTouch = p; }
    owner.setState('react', 0.3); owner.play('stumble', 0.45);
    if (behind) m.fouls.challengeContact(p, owner, 'tackleBehind', { wonBall: true });
  } else {
    const dp = Math.hypot(owner.pos.x - p.pos.x, owner.pos.z - p.pos.z);
    if (dp < 1.3) m.fouls.challengeContact(p, owner, behind ? 'tackleBehind' : 'lateTackle', { missedBall: true });
  }
}

/** Slide tackle: committed glide; resolved over time in Match.updateSlides(). */
export function doSlide(m: Match, p: MatchPlayer, dir?: THREE.Vector3): void {
  if (!p.canAct || m.ball.owner === p) return;
  const fwd = dir && (dir.x || dir.z) ? dir.clone().setY(0).normalize() : p.forward(new THREE.Vector3());
  p.slideDir.copy(fwd);
  p.heading = Math.atan2(fwd.z, fwd.x);
  p.setState('slide', 0.85);
  p.play('slide', 1.3);
  (p as any).slideResolved = false;
  p.stats.tackles++;
}

/** Skill move: feint/sidestep that grants a short tackle-evasion window. */
export function doSkill(m: Match, p: MatchPlayer, side: number): void {
  if (m.ball.owner !== p || p.state === 'skill') return;
  p.setState('skill', 0.45);
  p.play('skill', 0.5, '', side);
  p.evadeUntil = m.time + 0.3 + p.a('agility') * 0.25 + p.a('dribbling') * 0.15;
  const r = new THREE.Vector3(-Math.sin(p.heading), 0, Math.cos(p.heading));
  p.vel.addScaledVector(r, side * (2.5 + p.a('agility') * 2.5));
  m.bus.emit('skill', { player: p });
}

/** GK throw / roll to a teammate. */
export function doThrow(m: Match, gk: MatchPlayer, dir: THREE.Vector3 | null, long: boolean): void {
  let recv = findPassTarget(m, gk, dir, false);
  m.ball.held = false;
  m.ball.pos.copy(gk.pos).add(gk.forward(tmpA).multiplyScalar(0.6)); m.ball.pos.y = 1.8;
  if (long || !recv) {
    // punt / drop-kick upfield
    const ad = m.attackDir(gk.team);
    const tgt = recv && Math.abs(recv.pos.x - gk.pos.x) > 30 ? recv.pos.clone() : new THREE.Vector3(gk.pos.x + ad * m.rng.range(45, 60), 0, m.rng.range(-20, 20));
    tgt.x = clamp(tgt.x, -PITCH.HL + 5, PITCH.HL - 5);
    const spin = new THREE.Vector3(tgt.x - gk.pos.x, 0, tgt.z - gk.pos.z).normalize().cross(UP).multiplyScalar(-6);
    m.ball.pos.y = 0.6;
    const v = solveLaunch(m.ball.pos, tgt, 24, spin, 1);
    yawError(v, m.rng.gauss(0, 0.04 + (1 - gk.a('gkKicking')) * 0.12));
    strike(m, gk, v, spin, 'punt', null, 'gkKick', 0.6);
  } else {
    const d = Math.hypot(recv.pos.x - gk.pos.x, recv.pos.z - gk.pos.z);
    const sp = clamp(Ball.groundPassSpeed(d, 6), 8, 22);
    const v = new THREE.Vector3(recv.pos.x - gk.pos.x, 0, recv.pos.z - gk.pos.z).normalize().multiplyScalar(sp);
    v.y = 2.5;
    m.ball.pos.y = 1.4;
    strike(m, gk, v, new THREE.Vector3(), 'throw', recv, 'throw', 0.5);
    recv.expectingPass = true;
  }
  gk.setState('normal');
}

/** Throw-in: two-handed throw to a teammate. */
export function doThrowIn(m: Match, p: MatchPlayer, dir: THREE.Vector3 | null, power01: number): void {
  let recv = findPassTarget(m, p, dir, false);
  const tgt = recv ? recv.pos.clone().addScaledVector(recv.vel, 0.6) : p.pos.clone().addScaledVector(dir && (dir.x || dir.z) ? dir.clone().normalize() : new THREE.Vector3(m.attackDir(p.team), 0, -Math.sign(p.pos.z)), 12);
  const d = Math.min(28, Math.hypot(tgt.x - p.pos.x, tgt.z - p.pos.z));
  m.ball.pos.set(p.pos.x, 2.1, p.pos.z);
  m.ball.held = false;
  const vh = clamp(8 + d * 0.35 + power01 * 3, 8, 16);
  tgt.y = recv ? 1.0 : 0.2;
  const v = solveLaunch(m.ball.pos, tgt, vh, new THREE.Vector3(), 1);
  yawError(v, m.rng.gauss(0, 0.05));
  strike(m, p, v, new THREE.Vector3(), 'throwIn', recv, 'throwIn', 0.6);
  if (recv) recv.expectingPass = true;
}

/** Utility for AI: expected goal-ish chance quality from a position. */
export function chanceQuality(m: Match, p: MatchPlayer): number {
  const ad = m.attackDir(p.team);
  const gx = ad * PITCH.HL;
  const dx = Math.abs(gx - p.pos.x), dz = Math.abs(p.pos.z);
  const dist = Math.hypot(dx, dz);
  // angle subtended by goal
  const a1 = Math.atan2(PITCH.GOAL_HW - p.pos.z, dx), a2 = Math.atan2(-PITCH.GOAL_HW - p.pos.z, dx);
  const angle = Math.abs(a1 - a2);
  let q = angle * 0.9 * Math.exp(-dist / 22);
  // blockers between ball and goal
  let blockers = 0;
  for (const o of m.opponentsOf(p)) {
    if (o.isGK) continue;
    const ox = (o.pos.x - p.pos.x) * ad;
    if (ox < 0 || ox > dx) continue;
    const t = ox / dx;
    const lz = p.pos.z + (0 - p.pos.z) * t;
    if (Math.abs(o.pos.z - lz) < 1.2 + t * 2) blockers++;
  }
  q *= Math.pow(0.6, blockers);
  q *= 0.6 + (dist < 18 ? p.a('finishing') : p.a('longShots')) * 0.6;
  q *= 1 - pressureOn(m, p) * 0.35;
  return q;
}

export { BALL_R };
