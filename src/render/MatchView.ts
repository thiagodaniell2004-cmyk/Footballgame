import * as THREE from 'three';
import { Random } from '../core/Random';
import { randomAppearance } from '../data/Database';
import type { Kit } from '../data/types';
import { BALL_R, PITCH } from '../match/constants';
import type { Match } from '../match/Match';
import type { MatchPlayer } from '../match/MatchPlayer';
import type { ReplayActorFrame } from '../match/Replay';
import type { Quality } from '../save/Settings';
import { ActorAnimator, type Animatable } from './AnimationSystem';
import { buildHumanoid, type HumanoidRig } from './HumanoidRig';
import { kitMaterial } from './KitAtlas';

const REF_KIT: Kit = { shirt: '#111318', shorts: '#111318', socks: '#111318', trim: '#e8d23a', pattern: 'plain' };

interface ActorVisual {
  rig: HumanoidRig;
  animator: ActorAnimator;
  src: MatchPlayer | null;     // null = referee
  lowActive: boolean;
}

/** A proxy Animatable fed from replay frames. */
class ReplayProxy implements Animatable {
  pos = new THREE.Vector3(); vel = new THREE.Vector3(); heading = 0; jumpY = 0; sprinting = false; state = 'normal';
  anim = { action: 'none' as any, t: 0, dur: 1, variant: '', side: 1, loop: false };
  faceTarget = null; isGK = false;
}

function ballTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas'); c.width = 256; c.height = 128;
  const g = c.getContext('2d')!;
  g.fillStyle = '#f4f4f4'; g.fillRect(0, 0, 256, 128);
  // stylised panel pattern (original design)
  const cols = ['#1a2a6c', '#e63946'];
  for (let i = 0; i < 10; i++) {
    const x = (i % 5) * 52 + (i >= 5 ? 26 : 0), y = i >= 5 ? 88 : 36;
    g.fillStyle = cols[i % 2];
    g.beginPath();
    for (let k = 0; k < 5; k++) { const a = (k / 5) * Math.PI * 2 - Math.PI / 2; g.lineTo(x + 12 + Math.cos(a) * 13, y + Math.sin(a) * 15); }
    g.closePath(); g.fill();
  }
  g.strokeStyle = 'rgba(0,0,0,0.25)'; g.lineWidth = 1.5;
  for (let x = 0; x < 256; x += 26) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x + 13, 128); g.stroke(); }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 2;
  return t;
}

function blobTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const g = c.getContext('2d')!;
  const gr = g.createRadialGradient(32, 32, 2, 32, 32, 31);
  gr.addColorStop(0, 'rgba(0,0,0,0.55)'); gr.addColorStop(0.6, 'rgba(0,0,0,0.3)'); gr.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(c);
}

/**
 * MatchView: renders every actor of a Match (22 players + referee) with procedural skinned rigs,
 * the ball, blob shadows (one instanced draw call), the controlled-player marker, pass-receiver
 * marker, set-piece aim preview/reticle, and handles replay playback & substitutions.
 */
export class MatchView {
  group = new THREE.Group();
  actors: ActorVisual[] = [];
  ball: THREE.Mesh;
  private blobs: THREE.InstancedMesh;
  private ring: THREE.Mesh;
  private ringArrow: THREE.Mesh;
  private recvMarker: THREE.Mesh;
  private aimLine: THREE.InstancedMesh;
  private aimMat = new THREE.Matrix4();
  private reticle: THREE.Mesh;
  private powerArc: THREE.Mesh;
  private proxy = new ReplayProxy();
  private frame = {} as ReplayActorFrame;
  private bframe = { x: 0, y: 0, z: 0, q: [0, 0, 0, 1] as [number, number, number, number] };
  private dummy = new THREE.Object3D();
  private lodDist: number;
  private standardMat: boolean;
  private unsub: (() => void)[] = [];
  private refApp = randomAppearance(new Random(99));
  private tmpV = new THREE.Vector3();
  showMarkers = true;

  constructor(private m: Match, private quality: Quality, private cam: THREE.Camera) {
    this.lodDist = { Low: 22, Medium: 32, High: 48, Ultra: 70 }[quality];
    this.standardMat = quality === 'High' || quality === 'Ultra';
    for (let i = 0; i < m.players.length; i++) this.actors.push(this.buildActor(m.players[i]));
    this.actors.push(this.buildReferee());

    // ball
    const segs = quality === 'Low' ? 12 : 20;
    const bm = this.standardMat
      ? new THREE.MeshStandardMaterial({ map: ballTexture(), roughness: 0.45, metalness: 0 })
      : new THREE.MeshLambertMaterial({ map: ballTexture() });
    this.ball = new THREE.Mesh(new THREE.SphereGeometry(BALL_R, segs, Math.round(segs * 0.75)), bm);
    this.ball.castShadow = this.standardMat;
    this.group.add(this.ball);

    // blob shadows (players + ref + ball)
    const n = this.actors.length + 1;
    const bmat = new THREE.MeshBasicMaterial({ map: blobTexture(), transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 });
    const bgeo = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
    this.blobs = new THREE.InstancedMesh(bgeo, bmat, n);
    this.blobs.frustumCulled = false;
    this.blobs.renderOrder = 1;
    this.group.add(this.blobs);

    // controlled player ring + direction arrow
    const ringMat = new THREE.MeshBasicMaterial({ color: '#ffe14d', transparent: true, opacity: 0.9, depthWrite: false });
    this.ring = new THREE.Mesh(new THREE.RingGeometry(0.55, 0.7, 28).rotateX(-Math.PI / 2), ringMat);
    this.ring.position.y = 0.03; this.ring.renderOrder = 2;
    const arrowShape = new THREE.Shape();
    arrowShape.moveTo(0, 0.95); arrowShape.lineTo(-0.22, 0.72); arrowShape.lineTo(0.22, 0.72); arrowShape.closePath();
    this.ringArrow = new THREE.Mesh(new THREE.ShapeGeometry(arrowShape).rotateX(-Math.PI / 2), ringMat);
    this.ringArrow.position.y = 0.035;
    this.group.add(this.ring, this.ringArrow);
    this.recvMarker = new THREE.Mesh(new THREE.ConeGeometry(0.22, 0.4, 4).rotateX(Math.PI), new THREE.MeshBasicMaterial({ color: '#4dd7ff' }));
    this.group.add(this.recvMarker);

    // aim preview line + reticle
    // dotted trajectory: instanced spheres stay readable on small screens (GL lines are 1px)
    this.aimLine = new THREE.InstancedMesh(new THREE.SphereGeometry(0.09, 8, 6), new THREE.MeshBasicMaterial({ color: '#fff36b', transparent: true, opacity: 0.9, depthTest: false }), 64);
    this.aimLine.frustumCulled = false; this.aimLine.renderOrder = 5; this.aimLine.count = 0;
    this.reticle = new THREE.Mesh(new THREE.RingGeometry(0.18, 0.26, 24), new THREE.MeshBasicMaterial({ color: '#ffe14d', side: THREE.DoubleSide, depthTest: false, transparent: true }));
    this.reticle.renderOrder = 6;
    this.powerArc = new THREE.Mesh(new THREE.CircleGeometry(0.17, 24), new THREE.MeshBasicMaterial({ color: '#ff5a3c', side: THREE.DoubleSide, depthTest: false, transparent: true, opacity: 0.55 }));
    this.powerArc.renderOrder = 6;
    this.group.add(this.aimLine, this.reticle, this.powerArc);

    this.unsub.push(m.bus.on('substitution', (e: { on: MatchPlayer }) => this.replaceActor(e.on)));
  }

  private buildActor(p: MatchPlayer): ActorVisual {
    const tr = this.m.teams[p.team];
    const kit = p.isGK ? tr.gkKit : tr.kit;
    const rig = buildHumanoid({ appearance: p.data.appearance, number: p.data.number || 1, isGK: p.isGK, lod: 'high' }, kitMaterial(kit, this.standardMat), true);
    rig.mesh.castShadow = this.standardMat;
    this.group.add(rig.root);
    return { rig, animator: new ActorAnimator(rig), src: p, lowActive: false };
  }

  private buildReferee(): ActorVisual {
    const rig = buildHumanoid({ appearance: this.refApp, number: 0, isGK: false, lod: 'high' }, kitMaterial(REF_KIT, this.standardMat), true);
    rig.mesh.castShadow = this.standardMat;
    this.group.add(rig.root);
    return { rig, animator: new ActorAnimator(rig), src: null, lowActive: false };
  }

  private disposeActor(a: ActorVisual) {
    this.group.remove(a.rig.root);
    a.rig.mesh.geometry.dispose();
    a.rig.lowMesh?.geometry.dispose();
    a.rig.mesh.skeleton.dispose();
  }

  /** Swap the visual of a substituted player (same index). */
  replaceActor(p: MatchPlayer) {
    const old = this.actors[p.idx];
    if (old) this.disposeActor(old);
    this.actors[p.idx] = this.buildActor(p);
  }

  update(dt: number) {
    const m = this.m;
    const time = m.time;
    const replay = m.replay.playing;
    const camPos = this.cam.position;
    const blobs = this.blobs;
    const d = this.dummy;
    let bi = 0;
    const realDt = m.paused ? 0 : dt;

    for (let i = 0; i < this.actors.length; i++) {
      const av = this.actors[i];
      const root = av.rig.root;
      let src: Animatable;
      let visible = true;
      if (replay) {
        const f = m.replay.actorFrame(i, this.frame);
        if (!f) { root.visible = false; continue; }
        const px = this.proxy;
        px.pos.set(f.x, 0, f.z);
        px.vel.set(Math.cos(f.heading) * f.speed, 0, Math.sin(f.heading) * f.speed);
        px.heading = f.heading; px.jumpY = f.jumpY; px.state = f.state;
        px.sprinting = (f as any).sprinting;
        px.anim.action = f.action; px.anim.t = f.animT; px.anim.dur = Math.max(f.animT + 0.01, (av.src?.anim.dur) || 1);
        px.anim.variant = f.variant; px.anim.side = f.side; px.anim.loop = false;
        px.isGK = av.src?.isGK ?? false;
        src = px;
      } else if (av.src) {
        const p = av.src;
        visible = p.onPitch;
        src = p as unknown as Animatable;
      } else {
        src = m.referee.actor as unknown as Animatable;
        const card = av.rig.card;
        if (card) {
          const c = m.referee.actor.cardColor;
          card.visible = !!c;
          if (c) (card.material as THREE.MeshBasicMaterial).color.set(c === 'red' ? '#e3171b' : '#ffd400');
        }
      }
      root.visible = visible;
      if (!visible) continue;
      root.position.set(src.pos.x, 0, src.pos.z);
      root.rotation.y = Math.PI / 2 - src.heading;
      av.animator.update(src, replay ? dt * 0.75 : realDt, time);

      // LOD by camera distance
      const dist = camPos.distanceTo(root.position);
      const low = dist > this.lodDist;
      if (low !== av.lowActive && av.rig.lowMesh) {
        av.lowActive = low;
        av.rig.mesh.visible = !low;
        av.rig.lowMesh.visible = low;
      }

      // blob shadow
      const s = 0.95 + Math.max(0, src.jumpY) * -0.4;
      d.position.set(src.pos.x, 0.025, src.pos.z);
      d.rotation.set(0, 0, 0);
      d.scale.set(s, 1, s * 1.15);
      d.updateMatrix();
      blobs.setMatrixAt(bi++, d.matrix);
    }

    // ball
    if (replay) {
      const b = m.replay.ballFrame(this.bframe);
      this.ball.position.set(b.x, b.y, b.z);
      this.ball.quaternion.set(b.q[0], b.q[1], b.q[2], b.q[3]);
    } else {
      this.ball.position.copy(m.ball.pos);
      this.ball.quaternion.copy(m.ball.rot);
    }
    const by = this.ball.position.y;
    const bs = Math.max(0.12, 0.42 - by * 0.05);
    d.position.set(this.ball.position.x, 0.026, this.ball.position.z);
    d.scale.set(bs, 1, bs);
    d.updateMatrix();
    blobs.setMatrixAt(bi++, d.matrix);
    blobs.count = bi;
    blobs.instanceMatrix.needsUpdate = true;

    this.updateMarkers(replay);
  }

  private updateMarkers(replay: boolean) {
    const m = this.m;
    const hc = m.humanCtl;
    const show = this.showMarkers && !replay && !m.cutscene && !!hc && m.phase !== 'goal' && m.phase !== 'intro';
    const c = hc?.controlled;
    this.ring.visible = this.ringArrow.visible = show && !!c && c.onPitch;
    if (this.ring.visible && c) {
      this.ring.position.set(c.pos.x, 0.03, c.pos.z);
      this.ringArrow.position.set(c.pos.x, 0.035, c.pos.z);
      this.ringArrow.rotation.y = Math.PI / 2 - c.heading;
      const charging = hc!.charge > 0;
      const mat = this.ring.material as THREE.MeshBasicMaterial;
      mat.color.set(charging ? '#ff8a3c' : m.ball.owner === c ? '#ffe14d' : '#7cf2ff');
    }
    // pass receiver marker
    let recv: MatchPlayer | null = null;
    if (show) for (const p of m.players) if (p.expectingPass && p.team === m.humanTeam && p.onPitch) { recv = p; break; }
    this.recvMarker.visible = !!recv;
    if (recv) {
      this.recvMarker.position.set(recv.pos.x, 2.35 + Math.sin(m.time * 6) * 0.08, recv.pos.z);
      this.recvMarker.rotation.y += 0.05;
    }

    // set piece aim
    const sp = m.setPieces;
    const aiming = !replay && !m.cutscene && sp.isHumanTaker && (m.phase === 'freeKick' || m.phase === 'corner' || m.phase === 'goalKick' || m.phase === 'throwIn' || m.phase === 'penalty' || m.phase === 'shootout');
    const pts = sp.preview;
    this.aimLine.visible = aiming && pts.length > 1 && m.phase !== 'penalty' && m.phase !== 'shootout';
    if (this.aimLine.visible) {
      const n = Math.min(64, pts.length);
      for (let i = 0; i < n; i++) {
        const sc = 1 - (i / n) * 0.45;
        this.aimMat.makeScale(sc, sc, sc).setPosition(pts[i].x, Math.max(0.08, pts[i].y), pts[i].z);
        this.aimLine.setMatrixAt(i, this.aimMat);
      }
      this.aimLine.count = n;
      this.aimLine.instanceMatrix.needsUpdate = true;
    }
    const penAim = aiming && (m.phase === 'penalty' || m.phase === 'shootout') && sp.pen.stage === 'aim';
    const fkAim = aiming && m.phase === 'freeKick' && sp.direct;
    this.reticle.visible = this.powerArc.visible = penAim || fkAim;
    if (this.reticle.visible && sp.taker) {
      const ad = m.attackDir(sp.taker.team);
      const gx = ad * (PITCH.HL + 0.05);
      const az = penAim ? sp.pen.aimZ : sp.aim.z;
      const ay = penAim ? sp.pen.aimY : sp.aim.y;
      this.reticle.position.set(gx, 0.15 + ay * (PITCH.GOAL_H - 0.2), az * PITCH.GOAL_HW);
      this.reticle.rotation.set(0, Math.PI / 2, 0);
      const pw = penAim ? sp.pen.power : sp.power;
      this.powerArc.position.copy(this.reticle.position);
      this.powerArc.rotation.copy(this.reticle.rotation);
      this.powerArc.scale.setScalar(0.05 + pw);
      (this.reticle.material as THREE.MeshBasicMaterial).color.set(sp.chip ? '#7cf2ff' : '#ffe14d');
    }
  }

  dispose() {
    for (const a of this.actors) this.disposeActor(a);
    for (const u of this.unsub) u();
    this.group.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (mesh.geometry && !(o as any).isSkinnedMesh) mesh.geometry.dispose();
    });
  }
}
