import * as THREE from 'three';
import { audio } from '../audio/AudioSystem';
import { appBus } from '../core/EventBus';
import { input } from '../core/Input';
import type { MatchConfig } from '../match/Match';
import { Renderer } from '../render/Renderer';
import { Stadium } from '../render/Stadium';
import { settings } from '../save/Settings';
import { clear, h } from '../ui/dom';
import { MatchSession, type MatchResult } from './MatchSession';

/**
 * Application shell: owns the renderer and the main loop, switches between menu screens (DOM) and
 * match sessions, and renders an animated stadium backdrop behind menus.
 */
export class App {
  renderer!: Renderer;
  ui!: HTMLElement;
  session: MatchSession | null = null;
  private screenEl: HTMLElement | null = null;
  private menuStadium: Stadium | null = null;
  private menuCam = new THREE.PerspectiveCamera(42, 1, 0.5, 700);
  private last = performance.now();
  private menuAcc = 0;
  private stack: (() => HTMLElement)[] = [];
  private loadingEl: HTMLElement | null = null;

  init(canvas: HTMLCanvasElement, ui: HTMLElement) {
    this.renderer = new Renderer(canvas);
    this.renderer.setQuality(settings.data.quality);
    this.ui = ui;
    window.addEventListener('resize', () => this.onResize());
    window.addEventListener('orientationchange', () => setTimeout(() => this.onResize(), 200));
    appBus.on('qualityChanged', (q: any) => { if (!this.session) { this.renderer.setQuality(q); this.buildMenuScene(); } });
    // audio must be unlocked by a user gesture on mobile
    const unlock = () => { audio.unlock(); window.removeEventListener('pointerdown', unlock); window.removeEventListener('keydown', unlock); };
    window.addEventListener('pointerdown', unlock); window.addEventListener('keydown', unlock);
    this.buildMenuScene();
    this.onResize();
    requestAnimationFrame(this.loop);
  }

  private buildMenuScene() {
    if (this.menuStadium) { this.renderer.scene.remove(this.menuStadium.group); this.menuStadium.dispose(); }
    this.menuStadium = new Stadium(this.renderer.quality === 'Ultra' ? 'High' : this.renderer.quality, ['#1b4fa0', '#ffffff'], ['#c8102e', '#ffffff']);
    this.menuStadium.setScreen('APEX FOOTBALL', 'WELCOME');
    this.renderer.scene.add(this.menuStadium.group);
  }

  private onResize() {
    this.renderer.resize();
    this.menuCam.aspect = this.renderer.aspect; this.menuCam.updateProjectionMatrix();
    this.session?.resize();
  }

  private loop = (now: number) => {
    requestAnimationFrame(this.loop);
    let dt = (now - this.last) / 1000;
    this.last = now;
    if (dt > 0.1) dt = 0.1;
    if (this.session) {
      this.session.frame(dt);
      this.renderer.render(this.session.camera, dt);
    } else if (this.menuStadium) {
      input.update(dt);
      // menus: 30 fps is plenty and saves battery
      this.menuAcc += dt;
      if (this.menuAcc < 1 / 30) return;
      const step = this.menuAcc; this.menuAcc = 0;
      const t = now / 1000;
      const a = t * 0.05;
      this.menuCam.position.set(Math.sin(a) * 70, 22 + Math.sin(t * 0.1) * 4, Math.cos(a) * 52);
      this.menuCam.lookAt(0, 2, 0);
      this.menuStadium.update(step, t);
      this.renderer.render(this.menuCam, step);
    }
  };

  // ------------------------------------------------------------------ screens
  /** Replace the current screen (push onto the back stack). */
  show(build: () => HTMLElement, push = true) {
    const el = this.build(build);
    if (!el) return;
    if (push) this.stack.push(build);
    this.mount(el);
  }
  /** Re-render the current screen in place (after state change). */
  refresh() { const b = this.stack[this.stack.length - 1]; if (b) this.mount(this.build(b)); }
  back() {
    audio.back();
    if (this.stack.length > 1) this.stack.pop();
    const b = this.stack[this.stack.length - 1];
    if (b) this.mount(this.build(b));
  }
  /** Reset navigation to a root screen. */
  home(build: () => HTMLElement) { this.stack = [build]; this.mount(this.build(build)); }

  private build(b: () => HTMLElement): HTMLElement | null {
    try { return b(); } catch (e) { console.error('[UI] screen failed to build', e); return null; }
  }

  private mount(el: HTMLElement | null) {
    if (!el) return;
    this.screenEl?.remove();
    this.screenEl = el;
    this.ui.appendChild(el);
  }

  loading(text: string | null) {
    if (text === null) { this.loadingEl?.remove(); this.loadingEl = null; return; }
    if (!this.loadingEl) { this.loadingEl = h('div.loading', null, h('div.spin'), h('div.txt')); document.body.appendChild(this.loadingEl); }
    (this.loadingEl.querySelector('.txt') as HTMLElement).textContent = text;
  }

  /** Start a playable match. `onDone` receives the result and should show the next screen. */
  startMatch(cfg: MatchConfig, onDone: (r: MatchResult) => void, opts: { canQuit?: boolean; label?: string } = {}) {
    this.loading('Preparing stadium…');
    // let the loading screen paint before the (synchronous) build
    setTimeout(() => {
      this.screenEl?.remove(); this.screenEl = null;
      if (this.menuStadium) { this.renderer.scene.remove(this.menuStadium.group); this.menuStadium.dispose(); this.menuStadium = null; }
      this.renderer.setQuality(settings.data.quality);
      try {
        this.session = new MatchSession(this.renderer, this.ui, cfg, (r) => {
          this.session = null;
          this.buildMenuScene();
          onDone(r);
        }, opts);
      } catch (e) {
        console.error(e);
        this.session = null;
        this.buildMenuScene();
        this.loading(null);
        this.refresh();
        return;
      }
      this.loading(null);
    }, 30);
  }

  clearScreen() { if (this.screenEl) clear(this.screenEl); }
}
export const app = new App();
