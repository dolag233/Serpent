import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

import { z } from "zod";

import {
  clampWindowBoundsToDisplays,
  windowLayoutSnapshotSchema,
  type ScreenWorkArea,
  type WindowBounds,
  type WindowLayoutSnapshot,
  type WindowPersistedRecord,
} from "../shared/multi-window";

const MULTI_WINDOW_SESSION_FILENAME = "multi-window-session.json";

const windowBoundsSchema = z.object({
  x: z.number().finite(),
  y: z.number().finite(),
  width: z.number().finite().min(100).max(16_384),
  height: z.number().finite().min(100).max(16_384),
});

const windowPersistedRecordSchema = z.object({
  windowSessionId: z.string().min(1).max(128),
  isPrimary: z.boolean(),
  bounds: windowBoundsSchema,
  maximized: z.boolean(),
  alwaysOnTop: z.boolean(),
  layout: windowLayoutSnapshotSchema.optional(),
});

const persistedMultiWindowSessionSchema = z.object({
  version: z.literal(1),
  windows: z.array(windowPersistedRecordSchema).max(32),
});

export interface PersistedMultiWindowSession {
  readonly version: 1;
  readonly windows: readonly WindowPersistedRecord[];
}

export interface StartupWindowSpec {
  readonly windowSessionId: string;
  readonly isPrimary: boolean;
  readonly bounds: WindowBounds;
  readonly hasExplicitPosition: boolean;
  readonly maximized: boolean;
  readonly alwaysOnTop: boolean;
  readonly layout?: WindowLayoutSnapshot;
}

export function multiWindowSessionFilePath(userDataPath: string): string {
  return path.join(userDataPath, MULTI_WINDOW_SESSION_FILENAME);
}

/**
 * Existing single-window E2E suites run with `SERPENT_E2E=1` and expect a
 * clean single default window on launch. Multi-window persistence E2E suites
 * opt in explicitly via `SERPENT_E2E_PERSIST_MULTI_WINDOW_SESSION=1`.
 */
export function isMultiWindowSessionPersistenceEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (
    env.SERPENT_E2E === "1" &&
    env.SERPENT_E2E_PERSIST_MULTI_WINDOW_SESSION !== "1"
  ) {
    return false;
  }
  return true;
}

export function readPersistedMultiWindowSession(
  filePath: string,
  options?: {
    readonly env?: NodeJS.ProcessEnv;
    readonly onError?: (error: unknown) => void;
  },
): PersistedMultiWindowSession | null {
  if (!isMultiWindowSessionPersistenceEnabled(options?.env)) {
    return null;
  }
  let raw: string;
  try {
    raw = readFileSync(filePath, "utf8");
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      (error as { code?: unknown }).code === "ENOENT"
    ) {
      return null;
    }
    options?.onError?.(error);
    return null;
  }

  try {
    const parsedJson: unknown = JSON.parse(raw);
    const parsed = persistedMultiWindowSessionSchema.safeParse(parsedJson);
    if (!parsed.success) {
      return null;
    }
    const seenSessionIds = new Set<string>();
    const deduped: WindowPersistedRecord[] = [];
    for (const record of parsed.data.windows) {
      if (seenSessionIds.has(record.windowSessionId)) continue;
      seenSessionIds.add(record.windowSessionId);
      deduped.push({
        windowSessionId: record.windowSessionId,
        isPrimary: record.isPrimary,
        bounds: {
          x: Math.round(record.bounds.x),
          y: Math.round(record.bounds.y),
          width: Math.round(record.bounds.width),
          height: Math.round(record.bounds.height),
        },
        maximized: record.maximized,
        alwaysOnTop: record.alwaysOnTop,
        ...(record.layout ? { layout: record.layout } : {}),
      });
    }
    return {
      version: 1,
      windows: deduped,
    };
  } catch (error) {
    options?.onError?.(error);
    return null;
  }
}

export function writePersistedMultiWindowSession(
  filePath: string,
  windows: readonly WindowPersistedRecord[],
  options?: {
    readonly env?: NodeJS.ProcessEnv;
    readonly onError?: (error: unknown) => void;
  },
): void {
  if (!isMultiWindowSessionPersistenceEnabled(options?.env)) {
    return;
  }
  const payload: PersistedMultiWindowSession = {
    version: 1,
    windows: windows.slice(0, 32).map((record) => ({
      windowSessionId: record.windowSessionId,
      isPrimary: record.isPrimary,
      bounds: {
        x: Math.round(record.bounds.x),
        y: Math.round(record.bounds.y),
        width: Math.round(record.bounds.width),
        height: Math.round(record.bounds.height),
      },
      maximized: Boolean(record.maximized),
      alwaysOnTop: Boolean(record.alwaysOnTop),
      ...(record.layout ? { layout: record.layout } : {}),
    })),
  };

  const directory = path.dirname(filePath);
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  try {
    mkdirSync(directory, { recursive: true });
    writeFileSync(tempPath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
    renameSync(tempPath, filePath);
  } catch (error) {
    try {
      rmSync(tempPath, { force: true });
    } catch {
      // Best-effort temp cleanup.
    }
    options?.onError?.(error);
  }
}

export function resolveStartupWindowSpecs(input: {
  readonly persisted: readonly WindowPersistedRecord[] | null | undefined;
  readonly displays: readonly ScreenWorkArea[];
  readonly primaryWorkArea: ScreenWorkArea;
  readonly defaultBounds: WindowBounds;
  readonly defaultHasExplicitPosition?: boolean;
  readonly minSize?: { readonly width: number; readonly height: number };
}): StartupWindowSpec[] {
  const {
    persisted,
    displays,
    primaryWorkArea,
    defaultBounds,
    defaultHasExplicitPosition = false,
    minSize = { width: 380, height: 280 },
  } = input;

  if (!persisted || persisted.length === 0) {
    const clampedDefault = clampWindowBoundsToDisplays(
      defaultBounds,
      displays,
      primaryWorkArea,
      minSize,
    );
    return [
      {
        windowSessionId: "primary",
        isPrimary: true,
        bounds: clampedDefault,
        hasExplicitPosition: defaultHasExplicitPosition,
        maximized: false,
        alwaysOnTop: false,
      },
    ];
  }

  let primaryAssigned = false;
  const normalized = persisted.map((record) => {
    const isPrimary = !primaryAssigned && record.isPrimary;
    if (isPrimary) primaryAssigned = true;
    return {
      ...record,
      isPrimary,
    };
  });

  if (!primaryAssigned && normalized.length > 0) {
    const preferredPrimaryIndex = normalized.findIndex(
      (record) => record.windowSessionId === "primary",
    );
    const targetIndex = preferredPrimaryIndex >= 0 ? preferredPrimaryIndex : 0;
    normalized[targetIndex] = {
      ...normalized[targetIndex]!,
      isPrimary: true,
    };
  }

  // Ensure the primary window is restored first so initial focus/menu state attaches cleanly.
  const ordered = [
    ...normalized.filter((record) => record.isPrimary),
    ...normalized.filter((record) => !record.isPrimary),
  ];

  return ordered.map((record) => ({
    windowSessionId: record.windowSessionId,
    isPrimary: record.isPrimary,
    bounds: clampWindowBoundsToDisplays(
      record.bounds,
      displays,
      primaryWorkArea,
      minSize,
    ),
    hasExplicitPosition: true,
    maximized: record.maximized,
    alwaysOnTop: record.alwaysOnTop,
    ...(record.layout ? { layout: record.layout } : {}),
  }));
}
