import * as THREE from 'three';
import { clamp, damp, lerp } from '../core/math';
import { PITCH } from '../match/constants';
import type { Match } from '../match/Match';
import type { CameraMode } from '../save/Settings';

/**
 * CameraSystem: gameplay modes (broadcast / dynamic / player / wide / free) with smooth damped
 * following, plus cinematic control during cutscenes (intro, goal celebration, replays, cards,
 * half/full time) and dedicated set-piece views (penalty & direct free kick aim views).
 */
export class CameraSystem {
  camera: THREE.PerspectiveCamera;
  mode: CameraMode = 'broadcast';
  zoom = 1;
  private pos = new THREE.Vector3(0, 25, 60);
  private look = new THREE.Vector3();
  private desiredPos = new THREE.Vector3();
  private desiredLook = new THREE.Vector3();
  private dynYaw = 0;
  free = { yaw: 0.6, pitch: 0.5, dist: 38 };
  private cutT = 0;
  private lastCut = '';
  private replayAngle = 0;
  private snapNext = true;
  private shake = 0;

  constructor(aspect: number) {
    this.camera = new THREE.PerspectiveCamera(40, aspect, 0.3, 700);
    this.camera.position.copy(this.pos);
  }

  /** Ground-projected right/forward used by HumanController to map the joystick. */
  basis(right: THREE.Vector3, fwd: THREE.Vector3) {
    const m = this.camera.matrixWorld.elements;
    right.set(m[0], 0, m[2]).normalize();
    fwd.set(-m[8], 0, -m[10]).normalize();
  }

  snap() { this.snapNext = true; }
  addShake(v: number) { this.shake = Math.min(1, this.shake + v); }

  update(m: Match, dt: number, controlledPos: THREE.Vector3 | null, replayBall: THREE.Vector3 | null) {
    const b = replayBall ?? m.ball.pos;
    let k = damp(3.2, dt), kl = damp(4.5, dt);
    let fov = 40;
    const cs = m.cutscene;
    const phase = m.phase;
    let cine = '';
    if (m.replay.playing) cine = 'replay';
    else if (cs) cine = cs.type;
    else if (phase === 'goal') cine = 'goal';
    else if (phase === 'penalty' || (phase === 'shootout')) cine = 'penalty';
    else if (phase === 'freeKick' && m.setPieces.direct && m.setPieces.isHumanTaker) cine = 'fkAim';
    if (cine !== this.lastCut) { this.cutT = 0; this.lastCut = cine; if (cine === 'replay' || cine === 'penalty' || cine === 'fkAim' || cine === 'card' || cine === 'intro') this.snapNext = true; }
    this.cutT += dt;
    const t = this.cutT;

    switch (cine) {
      case 'intro': {
        // 0-3.2s stadium flyover, 3.2-6s lineup pan, then referee close-up
        if (t < 3.2) {
          const a = -0.8 + t * 0.35;
          this.desiredPos.set(Math.sin(a) * 95, 55 - t * 6, Math.cos(a) * 85);
          this.desiredLook.set(0, 0, 0);
          k = damp(30, dt); kl = damp(30, dt);
        } else if (t < 6.2) {
          const u = (t - 3.2) / 3;
          this.desiredPos.set(lerp(-14, 14, u), 2.2, 9);
          this.desiredLook.set(lerp(-12, 12, u), 1.3, 2);
          if (t < 3.3) this.snapNext = true;
          k = damp(6, dt); kl = damp(6, dt);
          fov = 32;
        } else {
          const r = m.referee.actor.pos;
          this.desiredPos.set(r.x + 1, 1.9, r.z + 4.5);
          this.desiredLook.set(r.x, 1.5, r.z);
          if (t < 6.3) this.snapNext = true;
          fov = 30;
        }
        break;
      }
      case 'goal': {
        const c: any = (m as any).celebrant;
        const p = c ? c.pos : b;
        const a = t * 0.35;
        this.desiredPos.set(p.x + Math.sin(a) * 7, 2.6, p.z + Math.cos(a) * 7 * (p.z > 0 ? -1 : 1));
        this.desiredLook.set(p.x, 1.2, p.z);
        k = damp(2.5, dt); kl = damp(5, dt); fov = 38;
        break;
      }
      case 'replay': {
        // two angles: low behind the goal-line, then side tracking
        const dur = m.replay.playDur;
        const u = m.replay.playT / Math.max(0.01, dur);
        const goalSide = Math.sign(b.x || 1);
        if (u < 0.5) {
          if (this.replayAngle !== 1) { this.replayAngle = 1; this.snapNext = true; }
          this.desiredPos.set(goalSide * (PITCH.HL + 9), 3.2, b.z * 0.4 + 6);
          this.desiredLook.copy(b);
        } else {
          if (this.replayAngle !== 2) { this.replayAngle = 2; this.snapNext = true; }
          this.desiredPos.set(b.x - goalSide * 10, 6, b.z + 18);
          this.desiredLook.copy(b);
        }
        k = damp(5, dt); kl = damp(10, dt); fov = 34;
        break;
      }
      case 'card': {
        const p = cs?.data?.player?.pos ?? b;
        const r = m.referee.actor.pos;
        const mx = (p.x + r.x) / 2, mz = (p.z + r.z) / 2;
        this.desiredPos.set(mx + 2.5, 2.0, mz + 5.5);
        this.desiredLook.set(mx, 1.5, mz);
        k = damp(4, dt); fov = 34;
        break;
      }
      case 'halftime': case 'fulltime': {
        const a = t * 0.12;
        this.desiredPos.set(Math.sin(a) * 60, 30, 55 + Math.cos(a) * 10);
        this.desiredLook.set(0, 0, -5);
        k = damp(1.5, dt);
        break;
      }
      case 'penalty': {
        const tk = m.setPieces.taker;
        const ad = tk ? m.attackDir(tk.team) : 1;
        const spot = (m.phase === 'shootout' || m.phase === 'penalty') ? (tk ? new THREE.Vector3(ad * (PITCH.HL - PITCH.PEN_SPOT), 0, 0) : b) : b;
        this.desiredPos.set(spot.x - ad * 8.5, 2.6, 0.01);
        this.desiredLook.set(ad * PITCH.HL, 1.0, 0);
        fov = 36;
        if (m.ball.pos.distanceTo(spot) > 3 && m.phase === 'shootout') { this.desiredLook.lerp(m.ball.pos, 0.3); }
        break;
      }
      case 'fkAim': {
        const tk = m.setPieces.taker!;
        const ad = m.attackDir(tk.team);
        const gx = ad * PITCH.HL;
        const dir = new THREE.Vector3(gx - b.x, 0, -b.z).normalize();
        this.desiredPos.set(b.x - dir.x * 7, 2.4, b.z - dir.z * 7);
        this.desiredLook.set(gx, 1.2, 0);
        fov = 42;
        break;
      }
      default: this.gameplay(m, dt, b, controlledPos); fov = this.mode === 'wide' ? 36 : 40;
    }

    if (this.snapNext) { this.pos.copy(this.desiredPos); this.look.copy(this.desiredLook); this.snapNext = false; }
    else { this.pos.lerp(this.desiredPos, k); this.look.lerp(this.desiredLook, kl); }
    this.camera.position.copy(this.pos);
    if (this.shake > 0.001) {
      this.shake *= Math.exp(-dt * 5);
      this.camera.position.x += (Math.random() - 0.5) * this.shake * 0.25;
      this.camera.position.y += (Math.random() - 0.5) * this.shake * 0.25;
    }
    this.camera.lookAt(this.look);
    const f = fov / this.zoom;
    if (Math.abs(this.camera.fov - f) > 0.05) { this.camera.fov += (f - this.camera.fov) * damp(4, dt); this.camera.updateProjectionMatrix(); }
  }

  private gameplay(m: Match, dt: number, b: THREE.Vector3, ctrl: THREE.Vector3 | null) {
    const focus = new THREE.Vector3(b.x, 0, b.z);
    if (ctrl && m.phase === 'play') focus.lerp(new THREE.Vector3(ctrl.x, 0, ctrl.z), 0.25);
    // lead the play slightly in the direction of the ball's movement
    focus.x += clamp(m.ball.vel.x * 0.25, -5, 5);
    const hTeam = m.humanTeam === -1 ? 0 : m.humanTeam;
    switch (this.mode) {
      case 'broadcast': case 'wide': {
        const wide = this.mode === 'wide';
        const h = wide ? 42 : 19, dist = wide ? 66 : 38;
        const edge = Math.abs(focus.z) / PITCH.HW;
        this.desiredPos.set(clamp(focus.x * 0.88, -PITCH.HL + 8, PITCH.HL - 8), h + edge * 3, PITCH.HW + dist - 30 + focus.z * 0.25);
        this.desiredLook.set(clamp(focus.x, -PITCH.HL + 4, PITCH.HL - 4), 0, focus.z * 0.55 - 2);
        break;
      }
      case 'dynamic': {
        const ad = m.attackDir(hTeam as 0 | 1);
        // yaw smoothly toward the human team's attacking direction
        const targetYaw = ad > 0 ? 0 : Math.PI;
        let dy = targetYaw - this.dynYaw;
        while (dy > Math.PI) dy -= Math.PI * 2; while (dy < -Math.PI) dy += Math.PI * 2;
        this.dynYaw += dy * damp(1.2, dt);
        const fx = Math.cos(this.dynYaw), fz = Math.sin(this.dynYaw);
        this.desiredPos.set(focus.x - fx * 24, 14, focus.z * 0.8 - fz * 24);
        this.desiredLook.set(focus.x + fx * 10, 0, focus.z * 0.9 + fz * 10);
        break;
      }
      case 'player': {
        const p = ctrl ?? focus;
        const ad = m.attackDir(hTeam as 0 | 1);
        this.desiredPos.set(p.x - ad * 13, 8, p.z * 0.9);
        this.desiredLook.set(p.x + ad * 9, 0.5, p.z);
        break;
      }
      case 'free': {
        const f = this.free;
        this.desiredPos.set(focus.x + Math.sin(f.yaw) * Math.cos(f.pitch) * f.dist, 2 + Math.sin(f.pitch) * f.dist, focus.z + Math.cos(f.yaw) * Math.cos(f.pitch) * f.dist);
        this.desiredLook.copy(focus);
        break;
      }
    }
  }

  /** Free camera orbit input (drag / right stick). */
  orbit(dx: number, dy: number, dz = 0) {
    this.free.yaw -= dx * 0.005;
    this.free.pitch = clamp(this.free.pitch + dy * 0.004, 0.12, 1.35);
    this.free.dist = clamp(this.free.dist + dz, 12, 90);
  }

  /** Arbitrary scripted camera (menus / customisation preview). */
  setStatic(pos: THREE.Vector3, look: THREE.Vector3) {
    this.pos.copy(pos); this.look.copy(look);
    this.camera.position.copy(pos); this.camera.lookAt(look);
  }
  resize(aspect: number) { this.camera.aspect = aspect; this.camera.updateProjectionMatrix(); }
}
