import { PluginSettingTab, Setting } from 'obsidian';
import { DEFAULT_SCOPE } from './domain/scope';
import { DEFAULT_LIMITS } from './domain/scheduler';
import type { PluginSettings, ScopeConfig } from './domain/types';
import type Reweave from './main';

function strings(value: unknown, fallback: string[]) {
  return Array.isArray(value) && value.every(v => typeof v === 'string') ? value : fallback;
}

function limit(value: unknown, fallback: number) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : fallback;
}

export function loadSettings(data: unknown): PluginSettings {
  const settings = data && typeof data === 'object' ? data : {};
  const scope = 'scope' in settings && settings.scope && typeof settings.scope === 'object' ? settings.scope : {};
  return {
    dailyNewLimit: limit('dailyNewLimit' in settings && settings.dailyNewLimit, DEFAULT_LIMITS.dailyNewLimit),
    dailyReviewLimit: limit('dailyReviewLimit' in settings && settings.dailyReviewLimit, DEFAULT_LIMITS.dailyReviewLimit),
    scope: {
      tags: strings('tags' in scope && scope.tags, DEFAULT_SCOPE.tags),
      folders: strings('folders' in scope && scope.folders, []),
      excludeFolders: strings('excludeFolders' in scope && scope.excludeFolders, []),
    },
    autoplayAudio: 'autoplayAudio' in settings && settings.autoplayAudio === true,
    showPronunciation: !('showPronunciation' in settings) || settings.showPronunciation !== false,
  };
}

export class ReweaveSettingsTab extends PluginSettingTab {
  constructor(private reweave: Reweave) {
    super(reweave.app, reweave);
  }

  display() {
    const { containerEl } = this;
    const { settings } = this.reweave;
    containerEl.empty();
    containerEl.addClass('reweave-settings');
    const list = (key: keyof ScopeConfig, name: string) =>
      new Setting(containerEl).setName(name).setDesc('One per line. Leave empty for no restriction.')
        .addTextArea(field => field.setValue(settings.scope[key].join('\n')).onChange(async value => {
          settings.scope[key] = value.split('\n').map(item => item.trim()).filter(Boolean);
          await this.reweave.saveData(settings);
        }));
    list('tags', 'Required tags (any)');
    list('folders', 'Included folders');
    list('excludeFolders', 'Excluded folders');
    const daily = (key: keyof typeof DEFAULT_LIMITS, name: string) =>
      new Setting(containerEl).setName(name).setDesc('Resets at midnight UTC. Set to 0 to disable.')
        .addText(field => field.setValue(String(settings[key])).onChange(async value => {
          if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) return;
          settings[key] = Number(value);
          await this.reweave.saveData(settings);
        }));
    daily('dailyNewLimit', 'Daily new exercises');
    daily('dailyReviewLimit', 'Daily ratings including new exercises');
    const toggle = (key: 'autoplayAudio' | 'showPronunciation', name: string) =>
      new Setting(containerEl).setName(name).addToggle(field =>
        field.setValue(settings[key]).onChange(async value => {
          settings[key] = value;
          await this.reweave.saveData(settings);
        }));
    toggle('autoplayAudio', 'Play audio on reveal');
    toggle('showPronunciation', 'Show pronunciation on recognition fronts');
  }
}
