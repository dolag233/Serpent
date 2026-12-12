import { z } from "zod";

/**
 * Frameless Windows caption controls (Serpent-znex) + cross-platform window
 * state actions (fullscreen-toggle, always-on-top-toggle).
 *
 * Renderer draws min / max-restore / close / pin; Main owns BrowserWindow
 * actions. Requests are typed actions; maximize & always-on-top states are
 * returned and pushed as events. `fullscreen-toggle` is window fullscreen
 * (F11 / ⌃⌘F), not viewer element fullscreen.
 */

export const WINDOW_CONTROL_ACTIONS = [
  "minimize",
  "maximize-toggle",
  "fullscreen-toggle",
  "always-on-top-toggle",
  "close",
  "get-state",
  "steal-focus",
] as const;

export type WindowControlAction = (typeof WINDOW_CONTROL_ACTIONS)[number];

const windowControlRequestSchema = z.object({
  action: z.enum(WINDOW_CONTROL_ACTIONS),
});

export type WindowControlRequest = z.infer<typeof windowControlRequestSchema>;

export const WINDOW_CONTROL_ERROR_CODES = [
  "unauthorized_sender",
  "malformed_request",
  "no_window",
] as const;

export type WindowControlErrorCode =
  (typeof WINDOW_CONTROL_ERROR_CODES)[number];

export type WindowControlResult =
  | { ok: true; maximized: boolean; alwaysOnTop?: boolean }
  | { ok: false; code: WindowControlErrorCode };

export type WindowMaximizedStateEvent = {
  type: "shell.window.maximized";
  maximized: boolean;
};

export type WindowAlwaysOnTopStateEvent = {
  type: "shell.window.always-on-top";
  alwaysOnTop: boolean;
};

const windowControlResultSchema = z.discriminatedUnion("ok", [
  z.object({
    ok: z.literal(true),
    maximized: z.boolean(),
    alwaysOnTop: z.boolean().optional(),
  }),
  z.object({
    ok: z.literal(false),
    code: z.enum(WINDOW_CONTROL_ERROR_CODES),
  }),
]);

const windowMaximizedStateEventSchema = z.object({
  type: z.literal("shell.window.maximized"),
  maximized: z.boolean(),
});

const windowAlwaysOnTopStateEventSchema = z.object({
  type: z.literal("shell.window.always-on-top"),
  alwaysOnTop: z.boolean(),
});

export function parseWindowControlRequest(
  input: unknown,
): WindowControlRequest | null {
  const parsed = windowControlRequestSchema.safeParse(input);
  return parsed.success ? parsed.data : null;
}

export function parseWindowControlResult(
  input: unknown,
): WindowControlResult {
  const parsed = windowControlResultSchema.safeParse(input);
  if (parsed.success) return parsed.data;
  return { ok: false, code: "malformed_request" };
}

export function parseWindowMaximizedStateEvent(
  input: unknown,
): WindowMaximizedStateEvent | null {
  const parsed = windowMaximizedStateEventSchema.safeParse(input);
  return parsed.success ? parsed.data : null;
}

export function parseWindowAlwaysOnTopStateEvent(
  input: unknown,
): WindowAlwaysOnTopStateEvent | null {
  const parsed = windowAlwaysOnTopStateEventSchema.safeParse(input);
  return parsed.success ? parsed.data : null;
}

/**
 * Windows hides the menu bar for frameless shell unity (Serpent-znex).
 * Linux has no macOS-style global menu bar, so it follows the Windows shell:
 * the in-app main menu replaces the native GTK menu bar.
 */
export function shouldHideApplicationMenuBar(
  platform: NodeJS.Platform,
): boolean {
  return platform === "win32" || platform === "linux";
}

/**
 * Windows and Linux use a hidden (frameless) title bar with the app's own
 * custom title bar and caption buttons; macOS keeps hiddenInset traffic lights.
 */
export function shouldUseFramelessTitleBar(
  platform: NodeJS.Platform,
): boolean {
  return platform === "win32" || platform === "linux";
}

/**
 * Windows' custom close caption hides the last remaining visible window and
 * leaves the app in the tray. Secondary windows (when >= 2 visible windows
 * exist) close and destroy directly without hiding as background ghosts.
 */
export function shouldHideWindowOnClose(
  platform: NodeJS.Platform,
  visibleWindowCount = 1,
): boolean {
  return platform === "win32" && visibleWindowCount <= 1;
}
