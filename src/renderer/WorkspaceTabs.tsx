import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent,
  type KeyboardEvent,
} from "react";
import { Icon, type IconName } from "./Icons";
import { AppearanceGlyph } from "./AppearanceGlyph";
import type { EntityAppearance } from "../shared/entity-appearance";
import { useT } from "./i18n";
import { isImeKeyboardEvent } from "./ime-safe-dismiss";
import { useEscapeLayer } from "./escape-layer-stack";
import { PortaledPopover } from "./PortaledPopover";
import {
  horizontalScrollDeltaFromWheel,
  nextTabStripScrollLeft,
} from "./workspace-tab-strip-scroll";
import { workspaceTabWidthScale } from "./workspace-tabs";
import { WorkspaceTabOutline } from "./WorkspaceTabOutline";
import "./workspace-tabs.css";

export interface WorkspaceTabItem {
  id: string;
  title: string;
  /** Hover text; a folder tab names its location instead of repeating its label. */
  tip?: string;
  icon: IconName;
  appearance?: EntityAppearance | null;
  linkedBadge?: "link" | "link-off" | null;
}

export interface WorkspaceTabsProps {
  tabs: readonly WorkspaceTabItem[];
  activeTabId: string;
  disabled?: boolean;
  canReopenClosedTab?: boolean;
  onSelect: (id: string) => void;
  onAdd: () => void;
  onClose: (id: string) => void;
  onReopenClosed?: () => void;
  /** Drops the dragged tab at its final index in the strip. */
  onReorder: (id: string, toIndex: number) => void;
  onContextMenu: (id: string, position: { x: number; y: number }) => void;
}

export function WorkspaceTabs({
  tabs,
  activeTabId,
  disabled = false,
  canReopenClosedTab = false,
  onSelect,
  onAdd,
  onClose,
  onReopenClosed,
  onReorder,
  onContextMenu,
}: WorkspaceTabsProps) {
  const t = useT();
  const listRef = useRef<HTMLDivElement>(null);
  const buttonsRef = useRef(new Map<string, HTMLButtonElement>());
  const restoreFocusRef = useRef(false);
  const overflowAnchorRef = useRef<HTMLDivElement>(null);
  const overflowSearchRef = useRef<HTMLInputElement>(null);
  const overflowMenuId = useId();
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [overflowing, setOverflowing] = useState(false);
  const [allTabsOpen, setAllTabsOpen] = useState(false);
  const [tabSearchQuery, setTabSearchQuery] = useState("");
  const canClose = tabs.length > 1;

  useEscapeLayer(allTabsOpen, "popover", () => {
    setAllTabsOpen(false);
  });

  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const updateOverflow = () => {
      setOverflowing(tabs.length > 1 && list.scrollWidth > list.clientWidth + 8);
    };
    updateOverflow();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(updateOverflow);
    observer.observe(list);
    return () => observer.disconnect();
  }, [tabs.length]);

  useEffect(() => {
    if (!allTabsOpen) {
      const timer = setTimeout(() => setTabSearchQuery(""), 0);
      return () => clearTimeout(timer);
    }
    const raf = requestAnimationFrame(() => {
      overflowSearchRef.current?.focus();
    });
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (overflowAnchorRef.current?.contains(target as Node)) return;
      if (
        target instanceof Element &&
        target.closest('[data-workspace-all-tabs-popover="true"]') !== null
      ) {
        return;
      }
      setAllTabsOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      cancelAnimationFrame(raf);
      document.removeEventListener("pointerdown", onPointerDown);
    };
  }, [allTabsOpen]);

  const filteredTabs = useMemo(() => {
    const query = tabSearchQuery.trim().toLowerCase();
    if (!query) return tabs;
    return tabs.filter(
      (tab) =>
        tab.title.toLowerCase().includes(query) ||
        (tab.tip && tab.tip.toLowerCase().includes(query)),
    );
  }, [tabSearchQuery, tabs]);

  useEffect(() => {
    const list = listRef.current;
    const button = buttonsRef.current.get(activeTabId);
    if (!list || !button) return;
    if (restoreFocusRef.current) {
      button.focus({ preventScroll: true });
      restoreFocusRef.current = false;
    }
    const keepVisible = () => {
      const item = button.parentElement;
      if (!item) return;
      // Scroll only this strip: scrollIntoView can also move the workspace.
      const left = item.offsetLeft;
      const right = left + item.offsetWidth;
      if (left < list.scrollLeft || item.offsetWidth >= list.clientWidth) {
        list.scrollLeft = left;
      } else if (right > list.scrollLeft + list.clientWidth) {
        list.scrollLeft = right - list.clientWidth;
      }
    };
    keepVisible();
    const observer = new ResizeObserver(keepVisible);
    observer.observe(list);
    return () => observer.disconnect();
  }, [activeTabId, tabs.length]);

  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const onWheel = (event: WheelEvent) => {
      if (list.scrollWidth <= list.clientWidth) return;
      const delta = horizontalScrollDeltaFromWheel(event, list.clientWidth);
      if (delta == null || delta === 0) return;
      event.preventDefault();
      list.scrollLeft = nextTabStripScrollLeft(
        list.scrollLeft,
        list.scrollWidth,
        list.clientWidth,
        delta,
      );
    };
    list.addEventListener("wheel", onWheel, { passive: false });
    return () => list.removeEventListener("wheel", onWheel);
  }, []);

  function closeTab(id: string) {
    restoreFocusRef.current = true;
    onClose(id);
  }

  /** Live reorder: the hovered half of a tab decides which side the drag lands on. */
  function handleDragOver(
    event: DragEvent<HTMLDivElement>,
    index: number,
  ) {
    if (disabled || !draggingId) return;
    if (draggingId === tabs[index]?.id) return;
    const fromIndex = tabs.findIndex((tab) => tab.id === draggingId);
    if (fromIndex < 0) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    const rect = event.currentTarget.getBoundingClientRect();
    const target = index + (event.clientX > rect.left + rect.width / 2 ? 1 : 0);
    const toIndex = target > fromIndex ? target - 1 : target;
    if (toIndex !== fromIndex) onReorder(draggingId, toIndex);
  }

  function acceptTabDragOver(event: DragEvent<HTMLDivElement>) {
    if (disabled || !draggingId) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
  }

  function handleKey(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    if (disabled || event.altKey || event.ctrlKey || event.metaKey) return;
    const tab = tabs[index];
    if (!tab) return;
    const id = tab.id;
    if (event.key === "Delete") {
      event.preventDefault();
      event.stopPropagation();
      if (canClose) closeTab(id);
      return;
    }
    if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
      event.preventDefault();
      event.stopPropagation();
      const rect = event.currentTarget.getBoundingClientRect();
      onContextMenu(id, { x: rect.left, y: rect.bottom });
      return;
    }
    const target = event.key === "ArrowRight" ? (index + 1) % tabs.length
      : event.key === "ArrowLeft" ? (index + tabs.length - 1) % tabs.length
      : event.key === "Home" ? 0
      : event.key === "End" ? tabs.length - 1 : -1;
    if (target < 0) return;
    event.preventDefault();
    event.stopPropagation();
    const targetTab = tabs[target];
    if (!targetTab) return;
    onSelect(targetTab.id);
    buttonsRef.current.get(targetTab.id)?.focus();
  }

  const showAllTabsTrigger = tabs.length > 1 && (overflowing || tabs.length > 4);

  useEffect(() => {
    if ((showAllTabsTrigger && !disabled) || !allTabsOpen) return undefined;
    const timer = setTimeout(() => setAllTabsOpen(false), 0);
    return () => clearTimeout(timer);
  }, [allTabsOpen, disabled, showAllTabsTrigger]);

  return (
    <div
      className="workspace-tabs"
      style={{
        "--workspace-tab-width-scale": `${workspaceTabWidthScale(tabs.length)}`,
      } as CSSProperties}
      onDragOver={acceptTabDragOver}
      onDrop={(event) => {
        if (!draggingId) return;
        event.preventDefault();
        setDraggingId(null);
      }}
    >
      <div className="workspace-tabs-list" role="tablist" aria-label={t("tabs.label")} ref={listRef}>
        {tabs.map((tab, index) => (
          <div
            className={`workspace-tab${tab.id === activeTabId ? " is-active" : ""}`}
            key={tab.id}
            draggable={!disabled}
            onDragStart={(event) => {
              if (disabled) {
                event.preventDefault();
                return;
              }
              setDraggingId(tab.id);
              event.dataTransfer.effectAllowed = "move";
              event.dataTransfer.setData("text/plain", tab.id);
            }}
            onDragOver={(event) => handleDragOver(event, index)}
            onDragEnd={() => setDraggingId(null)}
            onContextMenu={(event) => {
              event.preventDefault();
              if (!disabled) onContextMenu(tab.id, { x: event.clientX, y: event.clientY });
            }}
          >
            {tab.id === activeTabId ? <WorkspaceTabOutline /> : null}
            <button
              className="workspace-tab-select"
              type="button"
              role="tab"
              aria-selected={tab.id === activeTabId}
              aria-label={tab.title}
              tabIndex={tab.id === activeTabId ? 0 : -1}
              disabled={disabled}
              data-hover-tip={tab.tip ?? tab.title}
              ref={(node) => {
                if (node) buttonsRef.current.set(tab.id, node);
                else buttonsRef.current.delete(tab.id);
              }}
              onClick={() => onSelect(tab.id)}
              onKeyDown={(event) => handleKey(event, index)}
            >
              <AppearanceGlyph
                appearance={tab.appearance}
                fallback={tab.icon}
                linkedBadge={tab.linkedBadge}
                size={16}
              />
              <span className="workspace-tab-title">{tab.title}</span>
            </button>
            {canClose ? (
              <button
                className="workspace-tab-close"
                type="button"
                disabled={disabled}
                aria-label={t("tabs.closeNamed", { name: tab.title })}
                data-hover-tip={t("tabs.close")}
                onClick={() => closeTab(tab.id)}
              >
                <Icon name="close" size={12} />
              </button>
            ) : null}
          </div>
        ))}
      </div>
      {showAllTabsTrigger ? (
        <div className="workspace-tabs-overflow" ref={overflowAnchorRef}>
          <button
            aria-controls={overflowMenuId}
            aria-expanded={allTabsOpen}
            aria-haspopup="menu"
            aria-label={t("tabs.allTabs")}
            className={`workspace-tab-all-btn${allTabsOpen ? " is-active" : ""}`}
            data-hover-tip={t("tabs.allTabsCount", { count: tabs.length })}
            disabled={disabled}
            onClick={() => setAllTabsOpen((value) => !value)}
            type="button"
          >
            <Icon name="more-vertical" size={13} />
          </button>
          {allTabsOpen ? (
            <PortaledPopover
              anchorRef={overflowAnchorRef}
              className="workspace-all-tabs-popover"
              data-workspace-all-tabs-popover="true"
              id={overflowMenuId}
              role="dialog"
            >
              <div className="workspace-all-tabs-header">
                <span className="workspace-all-tabs-title">
                  {t("tabs.allTabsCount", { count: tabs.length })}
                </span>
              </div>
              <div className="workspace-all-tabs-search-wrap">
                <input
                  aria-label={t("tabs.searchPlaceholder")}
                  className="workspace-all-tabs-search"
                  onChange={(event) => setTabSearchQuery(event.target.value)}
                  onKeyDown={(event) => {
                    if (isImeKeyboardEvent(event)) return;
                    if (event.key === "Escape") {
                      event.preventDefault();
                      setAllTabsOpen(false);
                    }
                  }}
                  placeholder={t("tabs.searchPlaceholder")}
                  ref={overflowSearchRef}
                  type="text"
                  value={tabSearchQuery}
                />
              </div>
              <div className="workspace-all-tabs-list" role="menu">
                {filteredTabs.length > 0 ? (
                  filteredTabs.map((tab) => {
                    const isActive = tab.id === activeTabId;
                    return (
                      <div
                        className={`workspace-all-tabs-row${isActive ? " is-active" : ""}`}
                        key={tab.id}
                      >
                        <button
                          className="workspace-all-tabs-select"
                          onClick={() => {
                            onSelect(tab.id);
                            setAllTabsOpen(false);
                          }}
                          role="menuitem"
                          type="button"
                        >
                          <AppearanceGlyph
                            appearance={tab.appearance}
                            fallback={tab.icon}
                            linkedBadge={tab.linkedBadge}
                            size={13}
                          />
                          <span className="workspace-all-tabs-label">{tab.title}</span>
                          {isActive ? (
                            <span aria-hidden="true" className="workspace-all-tabs-active-dot" />
                          ) : null}
                        </button>
                        {canClose ? (
                          <button
                            aria-label={t("tabs.closeNamed", { name: tab.title })}
                            className="workspace-all-tabs-close"
                            onClick={(event) => {
                              event.stopPropagation();
                              closeTab(tab.id);
                            }}
                            type="button"
                          >
                            <Icon name="close" size={12} />
                          </button>
                        ) : null}
                      </div>
                    );
                  })
                ) : (
                  <p className="workspace-all-tabs-empty">{t("tabs.noMatchingTabs")}</p>
                )}
              </div>
              {canReopenClosedTab && onReopenClosed ? (
                <div className="workspace-all-tabs-footer">
                  <button
                    className="workspace-all-tabs-reopen"
                    onClick={() => {
                      onReopenClosed();
                      setAllTabsOpen(false);
                    }}
                    type="button"
                  >
                    <Icon name="undo" size={13} />
                    <span>{t("tabs.reopenClosed")}</span>
                  </button>
                </div>
              ) : null}
            </PortaledPopover>
          ) : null}
        </div>
      ) : null}
      <button
        className="workspace-tab-add"
        type="button"
        disabled={disabled}
        aria-label={t("tabs.add")}
        data-hover-tip={t("tabs.add")}
        onClick={() => {
          restoreFocusRef.current = true;
          onAdd();
        }}
      >
        <Icon name="plus" size={16} />
      </button>
    </div>
  );
}
