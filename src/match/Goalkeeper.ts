import * as THREE from 'three';
import { clamp } from '../core/math';
import { BALL_R, GRAVITY, PITCH, type TeamSide } from './constants';
import type { MatchPlayer } from './MatchPlayer';
import type { Match } from './Match';
import { doThrow, doPass } from './PlayerActions';

/**
 * GoalkeeperAI: positioning on the ball–goal line (narrowing the angle), sweeping when the ball is
 * far upfield, shot detection with reaction delay, dives with reach based on GK attributes, catch vs
 * parry decisions, claiming crosses, 1v1 rushing/smothering and distribution (throw / roll / punt).
 */
interface ShotTrack { active: boolean; reactAt: number; committed: boolean; crossZ: number; crossY: number; tCross: number; }

export class GoalkeeperAI {
  private track: [ShotTrack, ShotTrack] = [
    { active: false, reactAt: 0, committed: false, crossZ: 0, crossY: 0, tCross: 0 },
    { active: false, reactAt: 0, committed: false, crossZ: 0, crossY: 0, tCross: 0 },
  ];
  holdTimer: [number, number] = [0, 0];
  /** set by penalty system when a human controls the keeper's dive */
  manualDive: [boolean, boolean] = [false, false];
  private tmp = new THREE.Vector3();

  constructor(private m: Match) {
    m.bus.on('kick', () => { this.track[0].active = false; this.track[1].active = false; });
  }

  update(dt: number) {
    for (const t of [0, 1] as TeamSide[]) {
      const gk = this.m.goalkeeperOf(t);
      if (gk && gk.onPitch && !gk.human) this.updateKeeper(gk, t, dt);
      else if (gk && gk.human && this.m.ball.held && this.m.ball.owner === gk) { /* human distributes */ }
    }
  }

  private ownGoalX(t: TeamSide) { return -this.m.attackDir(t) * PITCH.HL; }

  private updateKeeper(gk: MatchPlayer, t: TeamSide, dt: number) {
    const m = this.m;
    const b = m.ball;
    const gx = this.ownGoalX(t);
    const out = Math.sign(-gx); // direction from goal into the pitch
    gk.faceTarget = b.pos;
    if (m.phase !== 'play') {
      if (m.phase !== 'penalty' && m.phase !== 'goalKick') this.position(gk, t);
      return;
    }
    // Holding the ball: wait then distribute
    if (b.held && b.owner === gk) {
      if (gk.state === 'dive' || gk.state === 'getup') return;
      this.holdTimer[t] += dt;
      gk.desiredVel.set(0, 0, 0);
      const wait = 1.2 + Math.random() * 0.02;
      if (this.holdTimer[t] > wait) {
        this.holdTimer[t] = 0;
        // throw to a free fullback/CB if safe, otherwise punt
        let best: MatchPlayer | null = null, bs = -1e9;
        for (const q of m.teamsPlayers(t)) {
          if (q === gk || !q.onPitch) continue;
          const d = Math.hypot(q.pos.x - gk.pos.x, q.pos.z - gk.pos.z);
          if (d > 35) continue;
          let near = 99;
          for (const o of m.opponentsOf(q)) near = Math.min(near, Math.hypot(o.pos.x - q.pos.x, o.pos.z - q.pos.z));
          const s = near - d * 0.1;
          if (s > bs) { bs = s; best = q; }
        }
        if (best && bs > 6) doThrow(m, gk, new THREE.Vector3(best.pos.x - gk.pos.x, 0, best.pos.z - gk.pos.z), false);
        else doThrow(m, gk, null, true);
      }
      return;
    }
    if (b.owner === gk) {
      // ball at feet (back-pass): pass it quickly
      gk.aiDecisionTimer -= dt;
      if (gk.aiDecisionTimer <= 0) {
        gk.aiDecisionTimer = 0.6;
        doPass(m, gk, null, 0.8, Math.random() < 0.5 ? 'lofted' : 'ground', 1);
      }
      gk.desiredVel.set(0, 0, 0);
      return;
    }
    if (gk.state === 'dive' || gk.state === 'getup' || gk.state === 'fallen') return;
    if ((gk as any).penaltyMode) { gk.desiredVel.set(0, 0, 0); return; } // penalty: keeper must guess, no tracking

    // ---- shot detection
    const tr = this.track[t];
    const towardGoal = b.vel.x * Math.sign(gx) > 3;
    if (!b.owner && !b.held && towardGoal && b.lastTouch && b.lastTouch.team !== t) {
      const tCross = (gx - b.pos.x) / b.vel.x;
      if (tCross > 0 && tCross < 2.5) {
        const zc = b.pos.z + b.vel.z * tCross;
        const yc = b.pos.y + b.vel.y * tCross - 0.5 * GRAVITY * tCross * tCross;
        const onFrame = Math.abs(zc) < PITCH.GOAL_HW + 1.2 && yc < PITCH.GOAL_H + 0.8;
        if (onFrame && !tr.active) {
          tr.active = true; tr.committed = false;
          const react = 0.16 + (1 - gk.a('gkReflexes')) * 0.22 + (t !== m.humanTeam ? m.diff.gkReact : 0.05) - gk.a('reactions') * 0.05;
          tr.reactAt = m.time + Math.max(0.05, react);
        }
        if (tr.active && m.time >= tr.reactAt && !tr.committed) {
          // intercept plane: keeper's current x
          const tPlane = Math.max(0.02, (gk.pos.x - b.pos.x) / b.vel.x);
          const zp = b.pos.z + b.vel.z * tPlane;
          const yp = Math.max(BALL_R, b.pos.y + b.vel.y * tPlane - 0.5 * GRAVITY * tPlane * tPlane);
          tr.crossZ = zp; tr.crossY = yp; tr.tCross = tPlane;
          const dz = zp - gk.pos.z;
          if (Math.abs(dz) > 0.9 || yp > 2.1) {
            tr.committed = true;
            const reach = 1.9 + gk.a('gkDiving') * 1.5;
            const side = Math.sign(dz) || 1;
            gk.setState('dive', 1.1);
            // dive animation side relative to keeper's facing (keeper faces outfield)
            const facingSide = side * Math.sign(-gx) * -1;
            gk.play('dive', 1.2, yp > 1.5 ? 'high' : yp < 0.5 ? 'low' : 'mid', facingSide);
            const lat = clamp(dz, -reach, reach);
            gk.vel.set(0, 0, lat / Math.max(0.25, tPlane) * 0.9);
            if (Math.abs(gk.vel.z) > 7.5) gk.vel.z = Math.sign(gk.vel.z) * 7.5;
            gk.jumpY = 0;
            (gk as any).diveReach = reach; (gk as any).diveTargetY = yp;
          } else {
            tr.committed = true;
            gk.desiredVel.set(0, 0, dz * 6);
            gk.play('catch', 0.6);
          }
        }
      }
    } else if (!towardGoal) tr.active = false;

    // ---- crosses / loose balls in the box
    if (!b.owner && !b.held && b.lastTouch && b.lastTouch.team !== t && !tr.active) {
      for (let tt = 0.2; tt < 2.2; tt += 0.2) {
        b.predict(tt, this.tmp);
        const inBox = Math.abs(this.tmp.x - gx) < 11 && Math.abs(this.tmp.z) < 13;
        if (!inBox) continue;
        if (this.tmp.y < 3.0 && gk.timeToReach(this.tmp.x, this.tmp.z) < tt) {
          // claim: run to the ball
          const dx = this.tmp.x - gk.pos.x, dz = this.tmp.z - gk.pos.z;
          const d = Math.hypot(dx, dz) || 1;
          gk.sprinting = true;
          gk.desiredVel.set((dx / d) * gk.sprintMax(), 0, (dz / d) * gk.sprintMax());
          return;
        }
        break;
      }
    }

    // ---- 1v1: rush the attacker
    const carrier = b.owner;
    if (carrier && carrier.team !== t) {
      const dGoal = Math.hypot(carrier.pos.x - gx, carrier.pos.z);
      let covered = false;
      for (const d of m.teamsPlayers(t)) {
        if (d === gk || !d.onPitch) continue;
        if (Math.abs(d.pos.x - gx) < Math.abs(carrier.pos.x - gx) && Math.hypot(d.pos.x - carrier.pos.x, d.pos.z - carrier.pos.z) < 5) covered = true;
      }
      if (dGoal < 15 && !covered) {
        const tx = carrier.pos.x - (carrier.pos.x - gx) * 0.12, tz = carrier.pos.z * 0.85;
        const dx = tx - gk.pos.x, dz = tz - gk.pos.z;
        const d = Math.hypot(dx, dz) || 1;
        gk.sprinting = true;
        gk.desiredVel.set((dx / d) * gk.sprintMax(), 0, (dz / d) * gk.sprintMax());
        const dc = Math.hypot(carrier.pos.x - gk.pos.x, carrier.pos.z - gk.pos.z);
        if (dc < 1.8 && Math.random() < 0.08 + gk.a('gkPositioning') * 0.08) {
          // smother
          gk.setState('dive', 0.9); gk.play('dive', 1.0, 'low', Math.random() < 0.5 ? -1 : 1);
          if (carrier.evadeUntil < m.time && Math.random() < 0.35 + gk.a('gkDiving') * 0.4 - carrier.a('dribbling') * 0.25) {
            m.loseBall(carrier, null, 'smother');
            this.catchBall(gk);
          }
        }
        return;
      }
    }
    this.position(gk, t);
  }

  /** Angle-narrowing position on the line between ball and goal centre. */
  position(gk: MatchPlayer, t: TeamSide) {
    const m = this.m;
    const gx = this.ownGoalX(t);
    const b = m.ball.pos;
    const dBall = Math.hypot(b.x - gx, b.z);
    const out = -Math.sign(gx);
    let d = clamp(dBall * 0.11, 0.6, 4.5);
    // sweeper keeper when ball is in the opposition half
    if ((b.x - 0) * out > 5) d = clamp(8 + gk.a('gkPositioning') * 6, 8, 14);
    const dirx = (b.x - gx) / (dBall || 1), dirz = b.z / (dBall || 1);
    let tx = gx + dirx * d, tz = dirz * d;
    tz = clamp(tz, -PITCH.GOAL_HW + 0.3, PITCH.GOAL_HW - 0.3) * (d > 6 ? 2 : 1);
    if (Math.abs(tx - gx) < 0.4) tx = gx + out * 0.4;
    const dx = tx - gk.pos.x, dz = tz - gk.pos.z;
    const dist = Math.hypot(dx, dz);
    const sp = Math.min(gk.jogMax(), dist * 2.5);
    gk.sprinting = dist > 6;
    if (dist < 0.15) gk.desiredVel.set(0, 0, 0);
    else gk.desiredVel.set((dx / dist) * sp, 0, (dz / dist) * sp);
    gk.faceTarget = b;
  }

  /**
   * Called each physics frame by the Match when the free ball is near a goalkeeper.
   * Returns true if the keeper handled the ball (save/catch/parry).
   */
  trySave(gk: MatchPlayer, dt: number): boolean {
    const m = this.m;
    const b = m.ball;
    const t = gk.team;
    const gx = this.ownGoalX(t);
    if (Math.abs(gk.pos.x - gx) > PITCH.BOX_D + 0.5 || Math.abs(gk.pos.z) > PITCH.BOX_HW + 0.5) return false; // hands only in own box
    if (b.lastTouch === gk && m.time - b.lastKickTime < 0.4) return false;
    if (gk.noTouchUntil > m.time) return false;
    // reach volume: body capsule + arms; extended when diving
    const diving = gk.state === 'dive';
    const reachH = diving ? 1.25 : 0.75;
    const handY = diving ? clamp((gk as any).diveTargetY ?? 1, 0.2, 2.6) : 1.0;
    const dx = b.pos.x - gk.pos.x, dz = b.pos.z - gk.pos.z;
    const dh = Math.hypot(dx, dz);
    const topReach = 2.3 + gk.a('jumping') * 0.5 + (diving ? 0.3 : 0);
    if (dh > reachH + 0.25 || b.pos.y > topReach) return false;
    if (diving && Math.abs(b.pos.y - handY) > 1.2 && dh > 0.6) return false;
    // back-pass rule: deliberate pass from a teammate's foot can't be handled
    if (b.lastTouch && b.lastTouch.team === t && m.lastKickKind !== 'header' && m.lastKickKind !== 'throwIn' && b.lastTouch !== gk) {
      return false; // regular outfield control will take over
    }
    const speed = b.speed;
    const shotFromOpp = b.lastTouch && b.lastTouch.team !== t;
    // Save probability
    const stretch = diving ? clamp(dh / (reachH + 0.2), 0, 1) : 0.2;
    let p = 0.97 - stretch * 0.35 - Math.max(0, speed - 18) * 0.012;
    p += (gk.a('gkReflexes') - 0.7) * 0.4 + (gk.a('gkDiving') - 0.7) * 0.25;
    if (t !== m.humanTeam) p -= m.diff.gkReact * 0.8;
    if (!shotFromOpp) p = 0.99;
    p = clamp(p, 0.08, 0.99);
    if (Math.random() > p) {
      // fingertip miss: ball continues, slight deflection
      gk.noTouchUntil = m.time + 0.5;
      if (Math.random() < 0.35) { b.vel.multiplyScalar(0.85); b.vel.z += m.rng.gauss(0, 1.5); }
      return false;
    }
    const catchable = speed < 16 + gk.a('gkHandling') * 12 && stretch < 0.75 && b.pos.y < 2.3;
    if (catchable && Math.random() < 0.55 + gk.a('gkHandling') * 0.45) {
      this.catchBall(gk);
      if (shotFromOpp) { gk.stats.saves++; m.stats.teams[t].saves++; m.bus.emit('save', { keeper: gk, caught: true }); }
    } else {
      // parry / punch away from goal and wide
      const out = -Math.sign(gx);
      const side = Math.sign(b.pos.z || (Math.random() - 0.5));
      const sp = Math.max(6, speed * 0.45);
      // stretched saves on shots towards the corners are often tipped round the post / over the bar
      const tipBehind = shotFromOpp && stretch > 0.35 && Math.abs(b.pos.z) > 1.2 && Math.random() < 0.5;
      if (tipBehind) b.vel.set(-out * sp * 0.45, b.pos.y > 1.8 ? 4 + Math.random() * 2 : 1 + Math.random() * 2, side * sp * 0.75);
      else b.vel.set(out * sp * 0.6, 2 + Math.random() * 3, side * sp * 0.8);
      b.spin.set(0, 0, 0);
      b.lastTouch = gk;
      b.lastKickTime = m.time;
      gk.noTouchUntil = m.time + 0.6;
      gk.play(b.pos.y > 2 ? 'punch' : 'parry', 0.5);
      if (shotFromOpp) { gk.stats.saves++; m.stats.teams[t].saves++; m.bus.emit('save', { keeper: gk, caught: false }); }
      m.offside.onTouch(gk);
    }
    this.track[t].active = false;
    return true;
  }

  catchBall(gk: MatchPlayer) {
    const m = this.m;
    const b = m.ball;
    b.owner = gk; b.held = true; b.vel.set(0, 0, 0); b.spin.set(0, 0, 0);
    b.lastTouch = gk;
    gk.gainedAt = m.time;
    if (gk.state !== 'dive') { gk.setState('gkHold'); gk.play('catch', 0.5); }
    this.holdTimer[gk.team] = 0;
    m.offside.onTouch(gk);
    m.onPossession(gk);
  }
}
