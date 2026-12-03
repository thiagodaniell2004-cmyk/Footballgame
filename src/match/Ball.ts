import * as THREE from 'three';
import { BALL_R, GRAVITY, PITCH } from './constants';
import type { MatchPlayer } from './MatchPlayer';

/**
 * BallController: rigid-sphere physics with gravity, quadratic air drag, Magnus force from spin,
 * bounce with restitution + friction/spin coupling, rolling resistance on grass, and collisions with
 * goal posts, crossbar and net volume. Runs at a fixed 120 Hz sub-step for stability.
 */
const DRAG_K = 0.0125;     // 0.5*rho*Cd*A/m
const MAGNUS_K = 0.0042;   // lift coefficient factor
const ROLL_DECEL = 2.3;    // m/s^2 grass rolling resistance
const RESTITUTION = 0.62;
const NET_DAMP = 0.15;

export interface BallEvents {
  onBounce?: (speed: number) => void;
  onPost?: (speed: number) => void;
  onNet?: (speed: number) => void;
}

export class Ball {
  pos = new THREE.Vector3(0, BALL_R, 0);
  vel = new THREE.Vector3();
  spin = new THREE.Vector3();          // angular velocity rad/s
  /** Visual rotation accumulator */
  rot = new THREE.Quaternion();
  owner: MatchPlayer | null = null;
  /** GK holding the ball in hands */
  held = false;
  lastTouch: MatchPlayer | null = null;
  lastKicker: MatchPlayer | null = null;
  lastKickTime = -10;
  /** set true while the ball is in the goal net (after a goal) */
  inNet = false;
  events: BallEvents = {};
  private acc = 0;
  private tmp = new THREE.Vector3();
  private tmp2 = new THREE.Vector3();

  get speed() { return this.vel.length(); }
  get groundSpeed() { return Math.hypot(this.vel.x, this.vel.z); }
  get airborne() { return this.pos.y > BALL_R + 0.05; }

  reset(x: number, z: number) {
    this.pos.set(x, BALL_R, z);
    this.vel.set(0, 0, 0);
    this.spin.set(0, 0, 0);
    this.owner = null; this.held = false; this.inNet = false;
  }

  kick(v: THREE.Vector3, spin: THREE.Vector3, by: MatchPlayer, time: number) {
    this.owner = null; this.held = false;
    this.vel.copy(v);
    this.spin.copy(spin);
    this.lastTouch = by; this.lastKicker = by; this.lastKickTime = time;
    if (this.pos.y < BALL_R) this.pos.y = BALL_R;
  }

  /** Free-ball physics step; owned balls are positioned by the dribble logic in MatchPlayer. */
  update(dt: number) {
    if (this.owner) return;
    this.acc += dt;
    const h = 1 / 120;
    let steps = 0;
    while (this.acc >= h && steps < 12) { this.step(h); this.acc -= h; steps++; }
    if (steps >= 12) this.acc = 0;
  }

  private step(h: number) {
    const v = this.vel, p = this.pos;
    const onGround = p.y <= BALL_R + 0.001 && Math.abs(v.y) < 0.6;
    const speed = v.length();
    if (!onGround) {
      // gravity
      v.y -= GRAVITY * h;
      // quadratic drag
      v.addScaledVector(v, -DRAG_K * speed * h);
      // Magnus: a = k * (w x v)
      this.tmp.crossVectors(this.spin, v).multiplyScalar(MAGNUS_K * h);
      v.add(this.tmp);
      this.spin.multiplyScalar(Math.exp(-0.25 * h));
    } else {
      // rolling: grass resistance + small drag; spin converges to rolling spin
      v.y = 0; p.y = BALL_R;
      const gs = Math.hypot(v.x, v.z);
      if (gs > 0.0001) {
        const dec = (ROLL_DECEL + 0.04 * gs) * h;
        const ns = Math.max(0, gs - dec);
        v.x *= ns / gs; v.z *= ns / gs;
        // residual side-spin curls a rolling ball slightly
        const side = this.spin.y * 0.02 * h;
        const vx = v.x, vz = v.z;
        v.x += -vz * side; v.z += vx * side;
      }
      this.spin.y *= Math.exp(-2.5 * h);
      // rolling spin about horizontal axis
      this.spin.x = v.z / BALL_R; this.spin.z = -v.x / BALL_R;
    }
    p.addScaledVector(v, h);

    // ground bounce
    if (p.y < BALL_R) {
      p.y = BALL_R;
      if (v.y < -0.6) {
        const impact = -v.y;
        v.y = impact * RESTITUTION * (impact > 8 ? 0.92 : 1);
        // friction impulse: backspin reduces horizontal speed, topspin adds
        const fr = 0.82;
        v.x *= fr; v.z *= fr;
        v.x += -this.spin.z * BALL_R * 0.08;
        v.z += this.spin.x * BALL_R * 0.08;
        this.spin.multiplyScalar(0.6);
        if (impact > 1.5) this.events.onBounce?.(impact);
      } else v.y = 0;
    }

    this.collideGoals();

    // visual rotation
    const w = this.spin.length();
    if (w > 0.01) {
      this.tmp2.copy(this.spin).divideScalar(w);
      const q = new THREE.Quaternion().setFromAxisAngle(this.tmp2, w * h);
      this.rot.premultiply(q);
    }
  }

  private collideGoals() {
    const p = this.pos, v = this.vel;
    for (const sx of [-1, 1]) {
      const gx = sx * PITCH.HL;
      // posts (vertical cylinders) and crossbar (horizontal cylinder) – only near goal mouth
      if (Math.abs(p.x - gx) < 1.0) {
        for (const sz of [-1, 1]) {
          const pz = sz * PITCH.GOAL_HW;
          if (p.y < PITCH.GOAL_H + BALL_R) this.collideCylinder(gx, pz, 'y');
        }
        if (Math.abs(p.z) < PITCH.GOAL_HW + BALL_R) this.collideCylinder(gx, PITCH.GOAL_H, 'z');
      }
      // net volume behind line
      const behind = sx > 0 ? p.x > gx : p.x < gx;
      if (behind && Math.abs(p.z) < PITCH.GOAL_HW + 0.3 && p.y < PITCH.GOAL_H + 0.3) {
        const depth = Math.abs(p.x - gx);
        let hitNet = false;
        if (depth > PITCH.GOAL_DEPTH - BALL_R) { p.x = gx + sx * (PITCH.GOAL_DEPTH - BALL_R); if (v.x * sx > 0) { v.x *= -NET_DAMP; hitNet = true; } }
        if (Math.abs(p.z) > PITCH.GOAL_HW - BALL_R && depth > 0.15) { p.z = Math.sign(p.z) * (PITCH.GOAL_HW - BALL_R); if (v.z * Math.sign(p.z) > 0) { v.z *= -NET_DAMP; hitNet = true; } }
        if (p.y > PITCH.GOAL_H - BALL_R && depth > 0.15) { p.y = PITCH.GOAL_H - BALL_R; if (v.y > 0) { v.y *= -NET_DAMP; hitNet = true; } }
        if (hitNet) {
          const s = v.length();
          v.multiplyScalar(0.55); this.spin.multiplyScalar(0.3);
          this.events.onNet?.(s);
        }
      }
      // side/top netting seen from outside (ball hits outside of net)
      const outsideBehind = behind && Math.abs(p.x - gx) < PITCH.GOAL_DEPTH;
      if (outsideBehind && Math.abs(p.z) >= PITCH.GOAL_HW + 0.3 && Math.abs(p.z) < PITCH.GOAL_HW + 0.3 + BALL_R && p.y < PITCH.GOAL_H) {
        v.z *= -0.2; v.x *= 0.4;
      }
    }
  }

  /** Collide with a cylinder of radius POST_R. axis 'y' = vertical post at (x,z=c); 'z' = crossbar at (x, y=c). */
  private collideCylinder(x: number, c: number, axis: 'y' | 'z') {
    const p = this.pos, v = this.vel;
    let dx: number, dc: number;
    if (axis === 'y') { dx = p.x - x; dc = p.z - c; } else { dx = p.x - x; dc = p.y - c; }
    const d = Math.hypot(dx, dc);
    const minD = BALL_R + PITCH.POST_R;
    if (d < minD && d > 1e-5) {
      const nx = dx / d, nc = dc / d;
      // push out
      const push = minD - d;
      if (axis === 'y') { p.x += nx * push; p.z += nc * push; } else { p.x += nx * push; p.y += nc * push; }
      const vn = axis === 'y' ? v.x * nx + v.z * nc : v.x * nx + v.y * nc;
      if (vn < 0) {
        const j = -(1 + 0.7) * vn;
        if (axis === 'y') { v.x += j * nx; v.z += j * nc; } else { v.x += j * nx; v.y += j * nc; }
        this.spin.multiplyScalar(0.5);
        this.events.onPost?.(Math.abs(vn));
      }
    }
  }

  /**
   * Predict position after t seconds without spin (fast, used by AI for interception & GK).
   * Uses analytic approximations: ballistic in air, linear deceleration on ground.
   */
  predict(t: number, out: THREE.Vector3): THREE.Vector3 {
    const p = this.pos, v = this.vel;
    if (this.owner) return out.copy(this.owner.pos);
    if (!this.airborne && Math.abs(v.y) < 0.6) {
      const gs = Math.hypot(v.x, v.z);
      const tStop = gs / (ROLL_DECEL + 0.04 * gs);
      const tt = Math.min(t, tStop);
      const dist = gs * tt - 0.5 * (ROLL_DECEL + 0.04 * gs) * tt * tt;
      if (gs < 1e-4) return out.copy(p);
      return out.set(p.x + (v.x / gs) * dist, BALL_R, p.z + (v.z / gs) * dist);
    }
    // simple ballistic with linear drag approx
    const drag = Math.max(0.6, 1 - DRAG_K * v.length() * t * 0.5);
    let y = p.y + v.y * t - 0.5 * GRAVITY * t * t;
    if (y < BALL_R) y = BALL_R;
    return out.set(p.x + v.x * t * drag, y, p.z + v.z * t * drag);
  }

  /** Simulate trajectory including spin for UI previews (free kick aim line). */
  static simulate(p0: THREE.Vector3, v0: THREE.Vector3, w0: THREE.Vector3, duration: number, samples: number): THREE.Vector3[] {
    const p = p0.clone(), v = v0.clone(), w = w0.clone();
    const pts: THREE.Vector3[] = [p.clone()];
    const h = 1 / 60;
    const tmp = new THREE.Vector3();
    const every = Math.max(1, Math.floor(duration / h / samples));
    for (let i = 1; i * h < duration; i++) {
      const s = v.length();
      v.y -= GRAVITY * h;
      v.addScaledVector(v, -DRAG_K * s * h);
      tmp.crossVectors(w, v).multiplyScalar(MAGNUS_K * h);
      v.add(tmp);
      w.multiplyScalar(Math.exp(-0.25 * h));
      p.addScaledVector(v, h);
      if (p.y < BALL_R) break;
      if (i % every === 0) pts.push(p.clone());
      if (Math.abs(p.x) > PITCH.HL + 0.5) { pts.push(p.clone()); break; }
    }
    return pts;
  }

  /** Initial speed needed for a ground pass to travel `d` metres and arrive at `vEnd` m/s. */
  static groundPassSpeed(d: number, vEnd: number): number {
    // approx with avg decel including speed-dependent term
    let v0 = Math.sqrt(vEnd * vEnd + 2 * ROLL_DECEL * d);
    v0 = Math.sqrt(vEnd * vEnd + 2 * (ROLL_DECEL + 0.04 * (v0 + vEnd) * 0.5) * d);
    return v0;
  }
}
