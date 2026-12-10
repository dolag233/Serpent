import type { KeyboardEvent, ReactNode } from "react";
import { useMemo, useState } from "react";

import {
  APP_SETTINGS_CATEGORIES,
  type AppSettingsCategoryId,
} from "./app-settings-sections";
import { searchAppSettings, type SettingsSearchHit } from "./app-settings-search";
import type { PluginSettingsNavEntry } from "./plugin-settings-detail";
import { useEscapeLayer } from "./escape-layer-stack";
import { Icon } from "./Icons";
import { iconActionAttrs } from "./icon-action-attrs";
import { useT } from "./i18n";

export type AppSettingsNavigationProps = {
  activeCategory: AppSettingsCategoryId | null;
  activePluginSettingsId: string | null;
  pluginSettingsEntries: readonly PluginSettingsNavEntry[];
  onSelectCategory: (category: AppSettingsCategoryId, sectionId?: string) => void;
  onSelectPluginSettings: (pluginId: string) => void;
};

/** Keyboard-accessible category rail with global keyword search for Settings Center. */
export function AppSettingsNavigation({
  activeCategory,
  activePluginSettingsId,
  pluginSettingsEntries,
  onSelectCategory,
  onSelectPluginSettings,
}: AppSettingsNavigationProps): ReactNode {
  const t = useT();
  const [searchQuery, setSearchQuery] = useState("");
  const [pluginSettingsExpanded, setPluginSettingsExpanded] = useState(
    () => activePluginSettingsId !== null,
  );

  const isPluginSettingsExpanded =
    pluginSettingsExpanded || activePluginSettingsId !== null;

  useEscapeLayer(searchQuery !== "", "inline-capture", () => {
    setSearchQuery("");
  });

  const trimmedQuery = searchQuery.trim();
  const searchHits = useMemo(
    () => searchAppSettings(trimmedQuery, t, pluginSettingsEntries),
    [pluginSettingsEntries, t, trimmedQuery],
  );

  function activateHit(hit: SettingsSearchHit): void {
    if (hit.kind === "plugin") {
      setPluginSettingsExpanded(true);
      onSelectPluginSettings(hit.pluginId);
      return;
    }
    onSelectCategory(hit.categoryId, hit.sectionId);
  }

  function handleSearchKeyDown(event: KeyboardEvent<HTMLInputElement>): void {
    if (event.key === "Escape" && searchQuery !== "") {
      event.preventDefault();
      event.stopPropagation();
      setSearchQuery("");
      return;
    }
    if (event.key === "Enter" && searchHits.length > 0) {
      event.preventDefault();
      activateHit(searchHits[0]!);
    }
  }

  function handleKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (activeCategory === null) return;
    const currentIndex = APP_SETTINGS_CATEGORIES.findIndex(
      (category) => category.id === activeCategory,
    );
    let nextIndex: number | null = null;
    if (event.key === "ArrowDown" || event.key === "ArrowRight") {
      nextIndex = (currentIndex + 1) % APP_SETTINGS_CATEGORIES.length;
    } else if (event.key === "ArrowUp" || event.key === "ArrowLeft") {
      nextIndex =
        (currentIndex - 1 + APP_SETTINGS_CATEGORIES.length) %
        APP_SETTINGS_CATEGORIES.length;
    } else if (event.key === "Home") {
      nextIndex = 0;
    } else if (event.key === "End") {
      nextIndex = APP_SETTINGS_CATEGORIES.length - 1;
    }
    if (nextIndex === null) return;
    event.preventDefault();
    const next = APP_SETTINGS_CATEGORIES[nextIndex]!;
    onSelectCategory(next.id);
    document.getElementById(`app-settings-tab-${next.id}`)?.focus();
  }

  return (
    <nav aria-label={t("settings.categoriesLabel")} className="app-settings-nav">
      <div className="app-settings-search-wrap">
        <span aria-hidden="true" className="app-settings-search-icon">
          <Icon name="search" size={14} />
        </span>
        <input
          aria-label={t("settings.searchPlaceholder")}
          className="app-settings-search-input"
          onChange={(event) => setSearchQuery(event.target.value)}
          onKeyDown={handleSearchKeyDown}
          placeholder={t("settings.searchPlaceholder")}
          type="search"
          value={searchQuery}
        />
        {searchQuery !== "" ? (
          <button
            className="app-settings-search-clear"
            onClick={() => setSearchQuery("")}
            type="button"
            {...iconActionAttrs(t("settings.searchClear"))}
          >
            <Icon name="close" size={12} />
          </button>
        ) : null}
      </div>

      {trimmedQuery !== "" ? (
        <div className="app-settings-search-results" role="list">
          {searchHits.length === 0 ? (
            <p className="app-settings-search-empty">{t("settings.searchEmpty")}</p>
          ) : (
            searchHits.map((hit) => {
              const selected =
                hit.kind === "plugin"
                  ? activePluginSettingsId === hit.pluginId
                  : activePluginSettingsId === null && hit.categoryId === activeCategory;
              const categoryMeta =
                hit.kind === "category"
                  ? APP_SETTINGS_CATEGORIES.find((item) => item.id === hit.categoryId)
                  : undefined;
              return (
                <button
                  className={`app-settings-nav-item app-settings-search-hit${selected ? " is-active" : ""}`}
                  key={hit.id}
                  onClick={() => activateHit(hit)}
                  role="listitem"
                  type="button"
                >
                  <Icon
                    name={hit.kind === "plugin" ? "sliders" : (categoryMeta?.icon ?? "settings")}
                    size={15}
                  />
                  <span className="app-settings-search-hit-copy">
                    <span className="app-settings-nav-label-text">{hit.title}</span>
                    {hit.subtitle ? (
                      <span className="app-settings-search-hit-sub">{hit.subtitle}</span>
                    ) : null}
                  </span>
                </button>
              );
            })
          )}
        </div>
      ) : (
        <>
          <div className="app-settings-nav-list" role="tablist">
            {APP_SETTINGS_CATEGORIES.map((category) => {
              const selected = activePluginSettingsId === null && category.id === activeCategory;
              return (
                <button
                  aria-controls={`app-settings-page-${category.id}`}
                  aria-selected={selected}
                  className={`app-settings-nav-item${category.id === "semantic-search" ? " app-settings-nav-item--experimental" : ""}${selected ? " is-active" : ""}`}
                  id={`app-settings-tab-${category.id}`}
                  key={category.id}
                  onClick={() => onSelectCategory(category.id)}
                  onKeyDown={handleKeyDown}
                  role="tab"
                  tabIndex={selected ? 0 : -1}
                  type="button"
                >
                  <Icon name={category.icon} size={16} />
                  <span className="app-settings-nav-label">
                    <span className="app-settings-nav-label-text">{t(category.labelKey)}</span>
                    {category.id === "semantic-search" ? (
                      <span className="app-settings-experimental-badge">
                        {t("settings.experimental")}
                      </span>
                    ) : null}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="app-settings-nav-plugin-settings">
            <button
              aria-expanded={isPluginSettingsExpanded}
              className="app-settings-nav-item app-settings-nav-plugin-settings-toggle"
              onClick={() => setPluginSettingsExpanded((value) => !value)}
              type="button"
            >
              <Icon name="sliders" size={16} />
              <span>{t("settings.categoryPluginSettings")}</span>
              <span
                aria-hidden="true"
                className={`app-settings-nav-chevron${isPluginSettingsExpanded ? " is-expanded" : ""}`}
              >
                <Icon name="chevron-right" size={14} />
              </span>
            </button>
            {isPluginSettingsExpanded ? (
              <div className="app-settings-nav-plugin-settings-list" role="list">
                {pluginSettingsEntries.length === 0 ? (
                  <p className="app-settings-nav-plugin-settings-empty">
                    {t("settings.pluginSettingsNavEmpty")}
                  </p>
                ) : (
                  pluginSettingsEntries.map((entry) => {
                    const selected = activePluginSettingsId === entry.pluginId;
                    return (
                      <button
                        className={`app-settings-nav-item app-settings-nav-plugin-settings-item${selected ? " is-active" : ""}`}
                        key={entry.pluginId}
                        onClick={() => {
                          setPluginSettingsExpanded(true);
                          onSelectPluginSettings(entry.pluginId);
                        }}
                        role="listitem"
                        type="button"
                      >
                        <span>{entry.name}</span>
                      </button>
                    );
                  })
                )}
              </div>
            ) : null}
          </div>
        </>
      )}
    </nav>
  );
}
