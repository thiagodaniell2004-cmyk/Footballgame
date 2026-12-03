import { appBus } from '../core/EventBus';
import type { Difficulty } from '../match/constants';
import { saves } from './SaveSystem';

export type Quality = 'Low' | 'Medium' | 'High' | 'Ultra';
export type CameraMode = 'broadcast' | 'dynamic' | 'player' | 'wide' | 'free';
export type Language = 'en' | 'es' | 'pt' | 'fr';

export interface ControlLayout { [id: string]: { x: number; y: number } }

export interface Settings {
  quality: Quality;
  showFps: boolean;
  masterVol: number; sfxVol: number; crowdVol: number; uiVol: number;
  commentary: boolean; commentaryVoice: boolean;
  buttonScale: number; buttonOpacity: number; sensitivity: number; deadzone: number;
  joystickMode: 'dynamic' | 'fixed';
  layout: ControlLayout;
  autoSwitch: boolean;
  haptics: boolean;
  camera: CameraMode;
  cameraZoom: number;
  replays: boolean;
  language: Language;
  difficulty: Difficulty;
  halfLength: number;
  strictness: number;
  offside: boolean;
  aimAssist: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  quality: 'Medium', showFps: false,
  masterVol: 0.8, sfxVol: 0.9, crowdVol: 0.7, uiVol: 0.6,
  commentary: true, commentaryVoice: false,
  buttonScale: 1, buttonOpacity: 0.75, sensitivity: 1, deadzone: 0.12,
  joystickMode: 'dynamic', layout: {}, autoSwitch: true, haptics: true,
  camera: 'broadcast', cameraZoom: 1, replays: true,
  language: 'en',
  difficulty: 'Semi-Pro', halfLength: 3, strictness: 1, offside: true, aimAssist: true,
};

class SettingsStore {
  data: Settings = { ...DEFAULT_SETTINGS };
  load() {
    const r = saves.load<Partial<Settings>>('settings');
    if (r.ok) this.data = { ...DEFAULT_SETTINGS, ...r.data, layout: { ...(r.data.layout ?? {}) } };
    // sensible default for weak devices on first run
    if (!r.ok) {
      const cores = navigator.hardwareConcurrency ?? 4;
      const mem = (navigator as any).deviceMemory ?? 4;
      if (cores <= 4 || mem <= 3) this.data.quality = 'Low';
    }
  }
  save() { saves.save('settings', this.data); appBus.emit('settingsChanged', this.data); }
  set<K extends keyof Settings>(k: K, v: Settings[K]) { this.data[k] = v; this.save(); }
  reset() { this.data = { ...DEFAULT_SETTINGS }; this.save(); }
}
export const settings = new SettingsStore();
