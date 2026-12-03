import { audio } from '../audio/AudioSystem';
import { appBus } from '../core/EventBus';
import { DIFFICULTIES } from '../match/constants';
import { saves } from '../save/SaveSystem';
import { DEFAULT_SETTINGS, settings, type Settings } from '../save/Settings';
import { clear, confirmDialog, h, segmented, slider, toast, toggle } from './dom';
import { t } from './i18n';

export type SettingsTab = 'Graphics' | 'Audio' | 'Controls' | 'Camera' | 'Gameplay' | 'Language' | 'Difficulty' | 'Data';
const TABS: SettingsTab[] = ['Graphics', 'Audio', 'Controls', 'Camera', 'Gameplay', 'Difficulty', 'Language', 'Data'];

/**
 * All settings, grouped in tabs. Changes apply immediately and persist (settings.set → SaveSystem).
 * `ctx.inMatch` hides options that only make sense from the main menu (data management).
 */
export function settingsPanel(ctx: { inMatch: boolean; onEditLayout?: () => void }): HTMLElement {
  const root = h('div', { style: { display: 'flex', flexDirection: 'column', minHeight: '0', flex: '1' } });
  const tabs = h('div.tabs');
  const body = h('div.content');
  root.append(tabs, body);
  let cur: SettingsTab = 'Graphics';
  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => { settings.set(k, v); if (k.endsWith('Vol')) audio.applyVolumes(); };
  const renderTabs = () => {
    clear(tabs);
    for (const tb of TABS) {
      if (ctx.inMatch && (tb === 'Data' || tb === 'Language')) continue;
      tabs.appendChild(h('button.tab' + (tb === cur ? '.on' : ''), { onclick: () => { cur = tb; renderTabs(); render(); } }, t(tb)));
    }
  };
  const render = () => {
    clear(body);
    const s = settings.data;
    const p = h('div.panel');
    body.appendChild(p);
    switch (cur) {
      case 'Graphics':
        p.append(
          segmented('Quality', (['Low', 'Medium', 'High', 'Ultra'] as const).map((v) => ({ v, l: v })), s.quality, (v) => { set('quality', v); appBus.emit('qualityChanged', v); }),
          h('p.dim', { style: { fontSize: '12px' } }, 'Low: 1x resolution, small crowd, low-poly far players, no real-time shadows. Medium: 1.5x, more crowd. High: 2x, real-time shadows, PBR materials. Ultra: max crowd, soft 2K shadows. Dynamic resolution keeps the frame rate steady. Quality changes apply from the next match.'),
          toggle('Show FPS', s.showFps, (v) => set('showFps', v)),
          toggle('Goal replays', s.replays, (v) => set('replays', v)),
        );
        break;
      case 'Audio':
        p.append(
          slider('Master', s.masterVol, 0, 1, 0.05, (v) => set('masterVol', v), (v) => Math.round(v * 100) + '%'),
          slider('Effects', s.sfxVol, 0, 1, 0.05, (v) => set('sfxVol', v), (v) => Math.round(v * 100) + '%'),
          slider('Crowd', s.crowdVol, 0, 1, 0.05, (v) => set('crowdVol', v), (v) => Math.round(v * 100) + '%'),
          slider('Menu', s.uiVol, 0, 1, 0.05, (v) => set('uiVol', v), (v) => Math.round(v * 100) + '%'),
          toggle('Commentary captions', s.commentary, (v) => set('commentary', v)),
          toggle('Commentary voice (device TTS)', s.commentaryVoice, (v) => set('commentaryVoice', v)),
          h('div.btn-row', null, h('button.btn', { onclick: () => { audio.unlock(); audio.whistle('short'); setTimeout(() => audio.cheer(0.8, 2), 300); } }, 'Test sound')),
        );
        break;
      case 'Controls':
        p.append(
          slider('Button size', s.buttonScale, 0.7, 1.5, 0.05, (v) => { set('buttonScale', v); appBus.emit('controlsChanged'); }, (v) => Math.round(v * 100) + '%'),
          slider('Button opacity', s.buttonOpacity, 0.2, 1, 0.05, (v) => { set('buttonOpacity', v); appBus.emit('controlsChanged'); }, (v) => Math.round(v * 100) + '%'),
          slider('Stick sensitivity', s.sensitivity, 0.6, 1.8, 0.05, (v) => { set('sensitivity', v); appBus.emit('controlsChanged'); }, (v) => v.toFixed(2)),
          slider('Stick dead zone', s.deadzone, 0.02, 0.35, 0.01, (v) => { set('deadzone', v); appBus.emit('controlsChanged'); }, (v) => v.toFixed(2)),
          segmented('Joystick', [{ v: 'dynamic', l: 'Dynamic (appears under thumb)' }, { v: 'fixed', l: 'Fixed' }], s.joystickMode, (v) => { set('joystickMode', v as any); appBus.emit('controlsChanged'); }),
          toggle('Auto player switching', s.autoSwitch, (v) => { set('autoSwitch', v); appBus.emit('controlsChanged'); }),
          toggle('Vibration', s.haptics, (v) => set('haptics', v)),
          toggle('Aim assist / pass assistance', s.aimAssist, (v) => { set('aimAssist', v); appBus.emit('controlsChanged'); }),
          h('div.btn-row', null,
            ctx.onEditLayout ? h('button.btn', { onclick: ctx.onEditLayout }, 'Edit button layout') : null,
            h('button.btn', { onclick: () => { settings.data.layout = {}; settings.save(); appBus.emit('controlsChanged'); toast('Layout reset'); } }, 'Reset layout')),
          h('div.panel', { style: { marginTop: '8px' } }, h('h3', null, 'Keyboard / Controller'),
            h('div.kv', null,
              h('span', null, 'Move'), h('b', null, 'WASD / Arrows · Left stick'),
              h('span', null, 'Pass / Tackle (A)'), h('b', null, 'J or Space · Ⓐ'),
              h('span', null, 'Shoot / Slide (B)'), h('b', null, 'K · Ⓑ'),
              h('span', null, 'Through / Pressure (C)'), h('b', null, 'L · Ⓨ'),
              h('span', null, 'Cross / Team press (D)'), h('b', null, 'I · Ⓧ'),
              h('span', null, 'Skill / Finesse / Curve (E)'), h('b', null, 'U · RB'),
              h('span', null, 'Sprint'), h('b', null, 'Shift · RT'),
              h('span', null, 'Switch player'), h('b', null, 'Q · LB'),
              h('span', null, 'Pause'), h('b', null, 'Esc / P · Start'))),
        );
        break;
      case 'Camera':
        p.append(
          segmented('Camera', [{ v: 'broadcast', l: 'Broadcast' }, { v: 'dynamic', l: 'Dynamic' }, { v: 'player', l: 'Player' }, { v: 'wide', l: 'Wide' }, { v: 'free', l: 'Free (drag)' }], s.camera, (v) => { set('camera', v as any); appBus.emit('cameraChanged'); }),
          slider('Zoom', s.cameraZoom, 0.75, 1.4, 0.05, (v) => { set('cameraZoom', v); appBus.emit('cameraChanged'); }, (v) => v.toFixed(2) + 'x'),
          h('p.dim', { style: { fontSize: '12px' } }, 'Broadcast: classic side-on TV view. Dynamic: rotates behind your attacking direction. Player: close behind the controlled player. Wide: high tactical view. Free: drag with two fingers / mouse to orbit.'),
        );
        break;
      case 'Gameplay':
        p.append(
          slider('Half length', s.halfLength, 2, 10, 1, (v) => set('halfLength', v), (v) => v + ' min'),
          slider('Referee strictness', s.strictness, 0.5, 1.6, 0.1, (v) => set('strictness', v), (v) => v < 0.8 ? 'Lenient' : v > 1.2 ? 'Strict' : 'Normal'),
          toggle('Offside', s.offside, (v) => set('offside', v)),
          h('p.dim', { style: { fontSize: '12px' } }, ctx.inMatch ? 'Gameplay rule changes apply from the next match.' : ''),
        );
        break;
      case 'Difficulty':
        p.append(
          segmented(t('Difficulty'), DIFFICULTIES.map((d) => ({ v: d, l: d })), s.difficulty, (v) => set('difficulty', v)),
          h('p.dim', { style: { fontSize: '12px' } }, 'Difficulty changes AI decision-making, not player speed: reaction time, pressing intensity and numbers, defensive shape discipline, passing-lane reading, shot selection, attacking runs, execution accuracy and goalkeeper reactions.'),
          ctx.inMatch ? h('p.dim', null, 'Applies from the next match.') : '',
        );
        break;
      case 'Language':
        p.append(segmented(t('Language'), [{ v: 'en', l: 'English' }, { v: 'es', l: 'Español' }, { v: 'pt', l: 'Português' }, { v: 'fr', l: 'Français' }], s.language, (v) => { set('language', v as any); appBus.emit('languageChanged'); renderTabs(); render(); }),
          h('p.dim', { style: { fontSize: '12px' } }, 'Menus and HUD labels are translated; generated commentary and player names stay in English.'));
        break;
      case 'Data':
        p.append(
          h('p', null, 'Saves are stored on this device with checksums and an automatic backup copy. Export them to a file to keep a manual backup or move to another device.'),
          h('div.btn-row', { style: { justifyContent: 'flex-start' } },
            h('button.btn', { onclick: () => { saves.exportAll(['settings', 'profile', 'world', 'customPlayer', 'career1', 'career2', 'career3']); } }, 'Export saves'),
            h('button.btn', { onclick: () => {
              const inp = h('input', { type: 'file', accept: '.json,application/json' }) as HTMLInputElement;
              inp.onchange = async () => { const f = inp.files?.[0]; if (!f) return; const res = await saves.importFile(f); const n = res.imported.length; if (n > 0) { toast(`Imported ${n} save slots — reloading`, 'good'); setTimeout(() => location.reload(), 900); } else toast('Import failed: invalid file', 'bad'); };
              inp.click();
            } }, 'Import saves'),
            h('button.btn.warn', { onclick: () => confirmDialog('Reset settings', 'Restore all settings to defaults?', () => { settings.data = { ...DEFAULT_SETTINGS }; settings.save(); appBus.emit('controlsChanged'); render(); toast('Settings reset'); }) }, 'Reset settings')),
        );
        break;
    }
  };
  renderTabs();
  render();
  return root;
}
