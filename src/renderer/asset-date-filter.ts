export type AssetDateField = "created_at" | "modified_at";
export type AssetDatePreset =
  | "today"
  | "last_7_days"
  | "last_30_days"
  | "last_90_days"
  | "this_year"
  | "earlier"
  | "custom";

/** Date boundaries are ISO timestamps; maxExclusive is the first excluded instant. */
export type AssetDateFilterValue = {
  dateField: AssetDateField;
  preset: AssetDatePreset;
  min: string | null;
  maxExclusive: string | null;
  customStart?: string;
  customEnd?: string;
};

export type AssetDateFilterRange = {
  min: string | null;
  maxExclusive: string | null;
};

function startOfLocalDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

function nextLocalDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1);
}

function inputDateToLocalStart(value: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(year, month - 1, day);
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day
    ? date
    : null;
}

function dateInputValue(date: Date): string {
  const year = date.getFullYear().toString().padStart(4, "0");
  const month = (date.getMonth() + 1).toString().padStart(2, "0");
  const day = date.getDate().toString().padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function resolveAssetDateFilterRange(
  preset: AssetDatePreset,
  now = new Date(),
  customStart = "",
  customEnd = "",
): AssetDateFilterRange | null {
  const nowIso = now.toISOString();
  switch (preset) {
    case "today": {
      const min = startOfLocalDay(now);
      return { min: min.toISOString(), maxExclusive: nextLocalDay(now).toISOString() };
    }
    case "last_7_days":
    case "last_30_days":
    case "last_90_days": {
      const days = preset === "last_7_days" ? 7 : preset === "last_30_days" ? 30 : 90;
      return {
        min: new Date(now.getTime() - days * 24 * 60 * 60 * 1000).toISOString(),
        maxExclusive: nowIso,
      };
    }
    case "this_year": {
      const min = new Date(now.getFullYear(), 0, 1);
      return { min: min.toISOString(), maxExclusive: nowIso };
    }
    case "earlier":
      return {
        min: null,
        maxExclusive: new Date(now.getTime() - 90 * 24 * 60 * 60 * 1000).toISOString(),
      };
    case "custom": {
      const start = customStart ? inputDateToLocalStart(customStart) : null;
      const end = customEnd ? inputDateToLocalStart(customEnd) : null;
      if ((customStart && !start) || (customEnd && !end) || (!start && !end)) return null;
      if (start && end && start.getTime() > end.getTime()) return null;
      return {
        min: start?.toISOString() ?? null,
        maxExclusive: end ? nextLocalDay(end).toISOString() : null,
      };
    }
  }
}

export function createAssetDateFilterValue(input: {
  dateField: AssetDateField;
  preset: AssetDatePreset;
  now?: Date;
  customStart?: string;
  customEnd?: string;
}): AssetDateFilterValue | null {
  const customStart = input.customStart ?? "";
  const customEnd = input.customEnd ?? "";
  const range = resolveAssetDateFilterRange(
    input.preset,
    input.now,
    customStart,
    customEnd,
  );
  if (!range) return null;
  return {
    dateField: input.dateField,
    preset: input.preset,
    ...range,
    ...(input.preset === "custom"
      ? { customStart, customEnd }
      : {}),
  };
}

export function assetDateFilterDetail(value: AssetDateFilterValue): string {
  if (value.preset !== "custom") return value.preset;
  const start = value.customStart || "…";
  const end = value.customEnd || "…";
  return start === end ? start : `${start}–${end}`;
}

export function localDateInputValueForBoundary(value: string | null): string {
  if (!value) return "";
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? dateInputValue(date) : "";
}
