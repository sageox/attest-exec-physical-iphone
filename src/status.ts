/**
 * Reads `iphone_status` into fields. iphone-control returns it as text only
 * (its structured status data is not part of the MCP result), worded in the
 * viewer process's language: English or Chinese, from `IPHONE_CONTROL_LANG`
 * or the Mac's locale. Both wordings are read; anything else stays null
 * rather than guessed.
 */
import type { IphoneStatusRaw } from "./schema.js";

// Each label in both languages, as iphone-control 0.3 prints it
// (crates/ictl-daemon/src/tools/mod.rs, `status`).
const LABELS = {
  wda: ["WDA ready", "WDA 就绪"],
  locked: ["Locked", "锁屏"],
  app: ["Foreground app", "前台 App"],
  screen: ["Screen", "屏幕"],
  daemon: ["Daemon", "守护进程"],
} as const;

function field(lines: readonly string[], labels: readonly string[]): string | null {
  for (const line of lines)
    for (const label of labels)
      if (line.startsWith(`${label}: `)) return line.slice(label.length + 2).trim();
  return null;
}

function lockState(value: string | null): boolean | null {
  if (value === null) return null;
  if (value.startsWith("unlocked") || value.startsWith("未锁屏")) return false;
  // "possibly locked" counts as locked: an action may land on the lock screen.
  if (
    /^(possibly )?locked/.test(value) ||
    value.startsWith("已锁屏") ||
    value.startsWith("可能已锁屏")
  )
    return true;
  return null;
}

export function parseStatus(text: string): Omit<IphoneStatusRaw, "text"> {
  const lines = text.split(/\r?\n/);
  const wda = field(lines, LABELS.wda);
  const screen = field(lines, LABELS.screen)?.match(/^(\d+(?:\.\d+)?)x(\d+(?:\.\d+)?)/) ?? null;
  // The daemon line appends links and handoffs after " · "; the state is first.
  const daemon = field(lines, LABELS.daemon)?.split(" · ")[0]?.trim() ?? null;
  return {
    daemon: daemon === "" ? null : daemon,
    wdaReady: wda === "True" ? true : wda === "False" ? false : null,
    locked: lockState(field(lines, LABELS.locked)),
    foregroundApp: field(lines, LABELS.app),
    screen: screen ? { width: Number(screen[1]), height: Number(screen[2]) } : null,
  };
}
