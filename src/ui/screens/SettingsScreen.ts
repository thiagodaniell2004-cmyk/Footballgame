import { settingsPanel } from '../SettingsPanel';
import { t } from '../i18n';
import { screen } from './common';

export function settingsScreen(): HTMLElement {
  return screen(t('Settings'), settingsPanel({ inMatch: false }));
}
