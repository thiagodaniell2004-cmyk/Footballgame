import './ui/styles.css';
import { app } from './game/App';
import { game } from './game/GameState';
import { settings } from './save/Settings';
import { restoreActiveCareer } from './career/CareerManager';
import { mainMenu } from './ui/screens/MainMenu';
import { quickMatchConfig } from './ui/screens/PlayScreens';

settings.load();
game.load();
restoreActiveCareer();
app.init(document.getElementById('game-canvas') as HTMLCanvasElement, document.getElementById('ui-root')!);
(window as any).__apex = { app, game, settings };

const params = new URLSearchParams(location.search);
app.home(mainMenu);
if (params.has('quick')) {
  // dev/test shortcut: jump straight into a match (?quick&home=t0&away=t1&skip)
  const cfg = quickMatchConfig(params.get('home') ?? 't0', params.get('away') ?? 't1', (params.get('mode') as any) ?? 'match');
  cfg.skipIntro = params.has('skip');
  if (params.has('ai')) cfg.humanTeam = -1;
  app.startMatch(cfg, () => app.home(mainMenu));
}
