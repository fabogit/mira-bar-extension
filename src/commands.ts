/**
 * Command IDs of the extension: the single source of truth for registering the commands (extension.ts)
 * and for the commands the tooltips are allowed to run (monitor.ts, `enabledCommands`). Each ID must
 * also be declared under `contributes.commands` in package.json (checked by test/unit/monitor.test.ts).
 */
export const COMMAND_IDS = {
  refresh: 'mirabar.refresh',
  openSettings: 'mirabar.openSettings',
  toggleTooltipMode: 'mirabar.toggleTooltipMode',
  toggleTooltipAutoRefresh: 'mirabar.toggleTooltipAutoRefresh',
  toggleCpuLayout: 'mirabar.toggleCpuLayout',
  toggleLoadFormat: 'mirabar.toggleLoadFormat',
  toggleDiskMultiDisplay: 'mirabar.toggleDiskMultiDisplay',
} as const;

/**
 * Commands a tooltip link may run (`MarkdownString.isTrusted.enabledCommands`): all the extension's
 * commands and nothing else, so a `command:` link that gets into a tooltip from external text (a path,
 * a sensor label) cannot run a command of VS Code or of another extension.
 */
export const TOOLTIP_COMMANDS: readonly string[] = Object.values(COMMAND_IDS);
