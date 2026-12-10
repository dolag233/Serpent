import { useState } from "react";

import { FilterPresetChips } from "./FilterPresetChips";
import {
  createAssetDateFilterValue,
  localDateInputValueForBoundary,
  type AssetDateField,
  type AssetDateFilterValue,
  type AssetDatePreset,
} from "./asset-date-filter";
import { useT } from "./i18n";
import { Select } from "./ui/primitives";

const DATE_PRESETS: readonly { id: Exclude<AssetDatePreset, "custom">; key: string }[] = [
  { id: "today", key: "filter.dateToday" },
  { id: "last_7_days", key: "filter.dateLast7Days" },
  { id: "last_30_days", key: "filter.dateLast30Days" },
  { id: "last_90_days", key: "filter.dateLast90Days" },
  { id: "this_year", key: "filter.dateThisYear" },
  { id: "earlier", key: "filter.dateEarlier" },
];

const DATE_PRESET_SENTINEL: Record<Exclude<AssetDatePreset, "custom">, { min: string; max: string }> = {
  today: { min: "@today", max: "" },
  last_7_days: { min: "@last-7-days", max: "" },
  last_30_days: { min: "@last-30-days", max: "" },
  last_90_days: { min: "@last-90-days", max: "" },
  this_year: { min: "@this-year", max: "" },
  earlier: { min: "@earlier", max: "" },
};

function selectedPreset(value: AssetDateFilterValue | null) {
  if (!value || value.preset === "custom") return [];
  return [DATE_PRESET_SENTINEL[value.preset]];
}

export function AssetDateFilterPopover(props: {
  disabled: boolean;
  value: AssetDateFilterValue | null;
  onChange: (value: AssetDateFilterValue | null) => void;
}) {
  const t = useT();
  const [localDateField, setLocalDateField] = useState<AssetDateField | null>(null);
  const dateField = props.value?.dateField ?? localDateField ?? "created_at";
  const currentCustomStart = props.value?.preset === "custom"
    ? props.value.customStart ?? ""
    : localDateInputValueForBoundary(props.value?.min ?? null);
  const currentCustomEnd = props.value?.preset === "custom"
    ? props.value.customEnd ?? ""
    : props.value?.maxExclusive
      ? localDateInputValueForBoundary(new Date(Date.parse(props.value.maxExclusive) - 1).toISOString())
      : "";

  const applyPreset = (preset: Exclude<AssetDatePreset, "custom">) => {
    const next = createAssetDateFilterValue({ dateField, preset });
    if (next) props.onChange(next);
  };

  const applyCustomRange = (customStart: string, customEnd: string) => {
    props.onChange(
      createAssetDateFilterValue({
        dateField,
        preset: "custom",
        customStart,
        customEnd,
      }),
    );
  };

  const presets = DATE_PRESETS.map((preset) => ({
    label: t(preset.key),
    range: DATE_PRESET_SENTINEL[preset.id],
  }));

  return (
    <div data-asset-date-filter="">
      <label>
        {t("filter.dateField")}
        <Select
          aria-label={t("filter.dateField")}
          className="text-field"
          disabled={props.disabled}
          onValueChange={(nextField) => {
            const nextDateField = nextField as AssetDateField;
            setLocalDateField(nextDateField);
            if (props.value) props.onChange({ ...props.value, dateField: nextDateField });
          }}
          options={[
            { value: "created_at", label: t("filter.dateAdded") },
            { value: "modified_at", label: t("filter.dateModified") },
          ]}
          value={dateField}
        />
      </label>
      <FilterPresetChips
        disabled={props.disabled}
        label={t("filter.datePresets")}
        onToggle={(range) => {
          const selected = selectedPreset(props.value)[0];
          const clicked = range.min;
          if (selected?.min === clicked) {
            props.onChange(null);
            return;
          }
          const preset = DATE_PRESETS.find((candidate) => DATE_PRESET_SENTINEL[candidate.id].min === clicked);
          if (preset) applyPreset(preset.id);
        }}
        presets={presets}
        selected={selectedPreset(props.value)}
      />
      <label>
        {t("filter.dateFrom")}
        <input
          aria-label={t("filter.dateFrom")}
          className="text-field"
          disabled={props.disabled}
          max={currentCustomEnd || undefined}
          onChange={(event) =>
            applyCustomRange(event.target.value, currentCustomEnd)
          }
          type="date"
          value={currentCustomStart}
        />
      </label>
      <label>
        {t("filter.dateTo")}
        <input
          aria-label={t("filter.dateTo")}
          className="text-field"
          min={currentCustomStart || undefined}
          disabled={props.disabled}
          onChange={(event) =>
            applyCustomRange(currentCustomStart, event.target.value)
          }
          type="date"
          value={currentCustomEnd}
        />
      </label>
    </div>
  );
}
