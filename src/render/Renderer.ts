import * as THREE from 'three';
import type { Quality } from '../save/Settings';

/** Owns the WebGLRenderer, scene, lighting and quality-dependent settings. */
export class Renderer {
  renderer: THREE.WebGLRenderer;
  scene = new THREE.Scene();
  sun: THREE.DirectionalLight;
  hemi: THREE.HemisphereLight;
  quality: Quality = 'Medium';
  private fpsAcc = 0; private fpsFrames = 0; fps = 60;
  /** adaptive resolution: drops pixel ratio when frame time is consistently high */
  adaptive = true;
  private baseRatio = 1;
  private ratio = 1;
  private slowFrames = 0;
  private fastFrames = 0;

  constructor(public canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance', stencil: false });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.scene.background = new THREE.Color('#0d1626');
    this.scene.fog = new THREE.Fog('#0d1626', 160, 420);
    this.hemi = new THREE.HemisphereLight('#cfe3ff', '#2d4a22', 1.35);
    this.scene.add(this.hemi);
    this.sun = new THREE.DirectionalLight('#fff4e0', 2.1);
    this.sun.position.set(-40, 80, 30);
    this.scene.add(this.sun, this.sun.target);
    this.setQuality('Medium');
    this.resize();
  }

  setQuality(q: Quality) {
    this.quality = q;
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    this.baseRatio = { Low: Math.min(dpr, 1), Medium: Math.min(dpr, 1.5), High: Math.min(dpr, 2), Ultra: Math.min(dpr, 2.5) }[q];
    this.ratio = this.baseRatio;
    this.renderer.setPixelRatio(this.ratio);
    const shadows = q === 'High' || q === 'Ultra';
    this.renderer.shadowMap.enabled = shadows;
    this.renderer.shadowMap.type = q === 'Ultra' ? THREE.PCFSoftShadowMap : THREE.PCFShadowMap;
    this.sun.castShadow = shadows;
    if (shadows) {
      const s = q === 'Ultra' ? 2048 : 1024;
      this.sun.shadow.mapSize.set(s, s);
      const c = this.sun.shadow.camera;
      c.left = -60; c.right = 60; c.top = 45; c.bottom = -45; c.near = 20; c.far = 200;
      c.updateProjectionMatrix();
      this.sun.shadow.bias = -0.0008;
      this.sun.shadow.normalBias = 0.02;
    }
    this.resize();
  }

  resize() {
    const w = window.innerWidth, h = window.innerHeight;
    this.renderer.setSize(w, h, false);
    this.canvas.style.width = w + 'px';
    this.canvas.style.height = h + 'px';
  }

  get aspect() { return window.innerWidth / Math.max(1, window.innerHeight); }

  render(cam: THREE.Camera, dt: number) {
    this.renderer.render(this.scene, cam);
    this.fpsAcc += dt; this.fpsFrames++;
    if (this.fpsAcc >= 0.5) {
      this.fps = this.fpsFrames / this.fpsAcc; this.fpsAcc = 0; this.fpsFrames = 0;
      if (this.adaptive) {
        // dynamic resolution keeps frame rate stable on weaker phones
        if (this.fps < 40) { this.slowFrames++; this.fastFrames = 0; } else if (this.fps > 57) { this.fastFrames++; this.slowFrames = 0; }
        if (this.slowFrames >= 3 && this.ratio > 0.6) { this.ratio = Math.max(0.6, this.ratio - 0.15); this.renderer.setPixelRatio(this.ratio); this.resize(); this.slowFrames = 0; }
        if (this.fastFrames >= 6 && this.ratio < this.baseRatio) { this.ratio = Math.min(this.baseRatio, this.ratio + 0.1); this.renderer.setPixelRatio(this.ratio); this.resize(); this.fastFrames = 0; }
      }
    }
  }

  get info() { const i = this.renderer.info; return { calls: i.render.calls, tris: i.render.triangles, geos: i.memory.geometries, tex: i.memory.textures }; }
}
