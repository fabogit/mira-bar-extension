import * as vscode from 'vscode';
import { getConfig, otherOption, setConfigLog } from './config.js';
import { StatusBarMonitor } from './monitor.js';
import { SettingsPanel } from './settings/panel.js';
import { writeSetting } from './settings/schema.js';
import { createPlatformProvider } from './platform/factory.js';
import { DiskProvider } from './disk/disk_provider.js';
import { COMMAND_IDS } from './commands.js';
import { CPU_LAYOUTS, DISK_MULTI_DISPLAYS, LOAD_FORMATS, TOOLTIP_MODES } from './types.js';

// Layout: config.ts reads and validates the settings; monitor.ts owns the widgets and their schedule
// (per-section status bar and tooltip intervals); sections.ts renders texts and tooltips; format.ts
// holds the formatting helpers; settings/ is the settings panel. This file wires them to VS Code.

/** Configuration changes arrive in bursts (e.g. "Restore defaults" writes ~20 keys): apply them once. */
const CONFIG_CHANGE_DEBOUNCE_MS = 100;

let monitor: StatusBarMonitor | null = null;
let configChangeTimer: NodeJS.Timeout | null = null;

/**
 * Extension entry point invoked by VS Code when the extension is activated.
 *
 * @param context - Extension runtime context provided by VS Code.
 */
export function activate(context: vscode.ExtensionContext): void {
  const log = vscode.window.createOutputChannel('MiraBar', { log: true });
  context.subscriptions.push(log);
  log.info('Activated');
  setConfigLog(log); // invalid settings are reported once each, then fall back to their default

  const current = new StatusBarMonitor(createPlatformProvider(log), new DiskProvider(), log, getConfig());
  monitor = current;
  context.subscriptions.push(current, { dispose: () => SettingsPanel.disposeCurrent() });

  /**
   * Registers a command that flips one setting between two values and confirms the change. The value is
   * written where it is set (workspace folder, workspace or user settings), so the flip takes effect.
   */
  const registerToggle = <T extends string | boolean>(
    command: string,
    key: string,
    read: () => T,
    flip: (value: T) => T,
    message: (value: T) => string
  ): void => {
    context.subscriptions.push(
      vscode.commands.registerCommand(command, async () => {
        const next = flip(read());
        const scope = await writeSetting(key, next);
        vscode.window.showInformationMessage(`MiraBar: ${message(next)}${scope === 'user' ? '' : ` (${scope} settings)`}`);
      })
    );
  };

  context.subscriptions.push(
    // Also the click action of every metric widget.
    vscode.commands.registerCommand(COMMAND_IDS.refresh, () => current.refresh()),
    // Settings panel (intervals, sections, order, units); also the click action of the gear widget.
    vscode.commands.registerCommand(COMMAND_IDS.openSettings, () => SettingsPanel.show(process.platform))
  );
  registerToggle(
    COMMAND_IDS.toggleTooltipMode,
    'tooltip.mode',
    () => getConfig().tooltipMode,
    (v) => otherOption(TOOLTIP_MODES, v),
    (v) => `Tooltip mode set to ${v}`
  );
  registerToggle(
    COMMAND_IDS.toggleTooltipAutoRefresh,
    'tooltip.autoRefresh',
    () => getConfig().tooltipAutoRefresh,
    (v) => !v,
    (v) => `Static tooltip auto-refresh ${v ? 'on' : 'off'}`
  );
  registerToggle(
    COMMAND_IDS.toggleCpuLayout,
    'tooltip.cpuLayout',
    () => getConfig().cpuTooltipLayout,
    (v) => otherOption(CPU_LAYOUTS, v),
    (v) => `CPU layout set to ${v}`
  );
  registerToggle(
    COMMAND_IDS.toggleLoadFormat,
    'loadFormat',
    () => getConfig().loadFormat,
    (v) => otherOption(LOAD_FORMATS, v),
    (v) => `Load format set to ${v}`
  );
  registerToggle(
    COMMAND_IDS.toggleDiskMultiDisplay,
    'disk.multiDisplay',
    () => getConfig().diskMultiDisplay,
    (v) => otherOption(DISK_MULTI_DISPLAYS, v),
    (v) => `Multi-disk display set to ${v}`
  );

  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (!e.affectsConfiguration('mirabar')) {
        return;
      }
      if (configChangeTimer) {
        clearTimeout(configChangeTimer);
      }
      configChangeTimer = setTimeout(() => {
        configChangeTimer = null;
        if (monitor === current) {
          current.applyConfig(getConfig());
          SettingsPanel.notifyConfigChanged();
        }
      }, CONFIG_CHANGE_DEBOUNCE_MS);
    })
  );
}

/**
 * Cleans up when the extension is deactivated (VS Code also disposes `context.subscriptions`).
 */
export function deactivate(): void {
  if (configChangeTimer) {
    clearTimeout(configChangeTimer);
    configChangeTimer = null;
  }
  SettingsPanel.disposeCurrent();
  monitor?.dispose();
  monitor = null;
  setConfigLog(undefined);
}
