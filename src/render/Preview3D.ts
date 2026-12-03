import * as THREE from 'three';
import type { Appearance, Kit } from '../data/types';
import type { AnimAction, AnimState } from '../match/MatchPlayer';
import { ActorAnimator, type Animatable } from './AnimationSystem';
import { buildHumanoid, type HumanoidRig } from './HumanoidRig';
import { kitMaterial } from './KitAtlas';

/**
 * Small standalone 3D viewer for the customisation screens: shows a player model with the chosen
 * appearance and kit, idles, can play celebrations, and rotates by dragging. Owns its own (small)
 * WebGL context and disposes it when its canvas leaves the DOM.
 */
export class Preview3D {
  canvas: HTMLCanvasElement;
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private cam = new THREE.PerspectiveCamera(30, 1, 0.1, 50);
  private rig: HumanoidRig | null = null;
  private animator: ActorAnimator | null = null;
  private actor: Animatable;
  private yaw = 0.35;
  private raf = 0;
  private last = performance.now();
  private alive = true;
  private ball: THREE.Mesh;

  constructor() {
    this.canvas = document.createElement('canvas');
    this.renderer = new THREE.WebGLRenderer({ canvas: this.canvas, antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.scene.add(new THREE.HemisphereLight('#dfe9ff', '#3a4a30', 1.6));
    const d = new THREE.DirectionalLight('#ffffff', 2.2); d.position.set(2, 4, 3); this.scene.add(d);
    const ground = new THREE.Mesh(new THREE.CircleGeometry(1.4, 40).rotateX(-Math.PI / 2), new THREE.MeshLambertMaterial({ color: '#2f7d3a' }));
    this.scene.add(ground);
    this.ball = new THREE.Mesh(new THREE.SphereGeometry(0.11, 16, 12), new THREE.MeshLambertMaterial({ color: '#f2f2f2' }));
    this.ball.position.set(0.45, 0.11, 0.35);
    this.scene.add(this.ball);
    this.cam.position.set(0, 1.15, 4.6);
    this.cam.lookAt(0, 0.95, 0);
    const anim: AnimState = { action: 'none', t: 0, dur: 0, variant: '', side: 1, loop: false };
    this.actor = { pos: new THREE.Vector3(), vel: new THREE.Vector3(), heading: Math.PI / 2, anim, state: 'normal', jumpY: 0, sprinting: false, faceTarget: null };
    let drag: number | null = null, lx = 0;
    this.canvas.addEventListener('pointerdown', (e) => { drag = e.pointerId; lx = e.clientX; try { this.canvas.setPointerCapture(e.pointerId); } catch { /* */ } });
    this.canvas.addEventListener('pointermove', (e) => { if (drag === e.pointerId) { this.yaw += (e.clientX - lx) * 0.012; lx = e.clientX; } });
    this.canvas.addEventListener('pointerup', () => (drag = null));
    this.raf = requestAnimationFrame(this.loop);
  }

  setPlayer(ap: Appearance, kit: Kit, number: number, isGK = false) {
    if (this.rig) { this.scene.remove(this.rig.root); this.rig.mesh.geometry.dispose(); this.rig.lowMesh?.geometry.dispose(); }
    this.rig = buildHumanoid({ appearance: ap, number, isGK, lod: 'high' }, kitMaterial(kit, true), false);
    this.scene.add(this.rig.root);
    this.animator = new ActorAnimator(this.rig);
    const h = ap.height / 100;
    this.cam.position.set(0, 1.0 * h, 4.4 * h);
    this.cam.lookAt(0, 0.9 * h, 0);
  }

  play(action: AnimAction, dur: number, variant = '') {
    const a = this.actor.anim;
    a.action = action; a.t = 0; a.dur = dur; a.variant = variant; a.side = 1; a.loop = false;
  }

  private loop = (now: number) => {
    if (!this.alive) return;
    if (!this.canvas.isConnected && now - this.last > 0) { if (!document.body.contains(this.canvas)) { this.dispose(); return; } }
    this.raf = requestAnimationFrame(this.loop);
    const dt = Math.min(0.05, (now - this.last) / 1000);
    this.last = now;
    const w = this.canvas.clientWidth, hh = this.canvas.clientHeight;
    if (w && hh && (this.canvas.width !== Math.floor(w * this.renderer.getPixelRatio()) || this.canvas.height !== Math.floor(hh * this.renderer.getPixelRatio()))) {
      this.renderer.setSize(w, hh, false); this.cam.aspect = w / hh; this.cam.updateProjectionMatrix();
    }
    const a = this.actor.anim;
    if (a.action !== 'none') { a.t += dt; if (a.t >= a.dur) { a.action = 'none'; } }
    if (this.rig && this.animator) {
      this.rig.root.rotation.y = this.yaw + (this.actor.jumpY ? 0 : 0);
      this.animator.update(this.actor, dt, now / 1000);
    }
    this.renderer.render(this.scene, this.cam);
  };

  dispose() {
    this.alive = false;
    cancelAnimationFrame(this.raf);
    if (this.rig) { this.rig.mesh.geometry.dispose(); }
    this.renderer.dispose();
    this.renderer.forceContextLoss();
  }
}
