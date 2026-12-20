import { useState, type ReactNode } from "react";
import { Icon } from "./Icons";
import { useT } from "./i18n";

export type BackgroundJobCategory = "import" | "ai" | "sync" | "plugin";

export interface BackgroundJobBannerItem {
  readonly id: string;
  readonly category: BackgroundJobCategory;
  readonly title: string;
  readonly detail?: string;
  /** 0..1 when determinate; undefined for indeterminate progress. */
  readonly progress?: number;
  readonly status: "running" | "queued" | "failed" | "succeeded" | "interrupted";
  readonly onStop?: () => void;
  readonly onRetry?: () => void;
}

export interface FoldedJobsBannerSummary {
  readonly count: number;
  readonly isFolded: boolean;
  readonly combinedProgress: number | undefined;
  readonly hasStoppable: boolean;
  readonly primaryJob: BackgroundJobBannerItem | null;
}

/**
 * Pure summary helper for the understated native top background-jobs bar.
 * Multiple concurrent jobs fold into a single bar with combined progress.
 */
export function summarizeBackgroundJobsBanner(
  items: readonly BackgroundJobBannerItem[],
): FoldedJobsBannerSummary {
  if (items.length === 0) {
    return {
      count: 0,
      isFolded: false,
      combinedProgress: undefined,
      hasStoppable: false,
      primaryJob: null,
    };
  }
  const determinate = items
    .map((item) => item.progress)
    .filter((value): value is number => typeof value === "number" && Number.isFinite(value));
  const combinedProgress =
    determinate.length > 0
      ? Math.max(
          0,
          Math.min(
            1,
            determinate.reduce((sum, v) => sum + v, 0) / determinate.length,
          ),
        )
      : undefined;
  return {
    count: items.length,
    isFolded: items.length > 1,
    combinedProgress,
    hasStoppable: items.some((item) => item.onStop !== undefined),
    primaryJob: items[0] ?? null,
  };
}

export interface UnifiedJobsProgressBannerProps {
  readonly items: readonly BackgroundJobBannerItem[];
  readonly onCollapse: () => void;
  readonly onOpenDetails: () => void;
  readonly onStopAll?: () => void;
}

/**
 * Understated native white/gray top progress bar for background jobs.
 * - Folds 2+ concurrent jobs into one clean row with expandable breakdown.
 * - Clearly separates 「收起」 (hide banner while jobs continue) from
 *   「停止任务」 (actually cancel active jobs).
 */
export function UnifiedJobsProgressBanner({
  items,
  onCollapse,
  onOpenDetails,
  onStopAll,
}: UnifiedJobsProgressBannerProps): ReactNode {
  const t = useT();
  const [expanded, setExpanded] = useState(false);
  const summary = summarizeBackgroundJobsBanner(items);
  if (summary.count === 0 || !summary.primaryJob) return null;

  const singleSync = !summary.isFolded && summary.primaryJob.category === "sync";
  const overall = t("shell.syncCounts.overall");
  const percent = (ratio: number | undefined, sync: boolean) => {
    if (ratio === undefined) return undefined;
    const rounded = Math.round(ratio * 100);
    return sync && ratio < 1 ? Math.min(99, rounded) : rounded;
  };
  const progressPct = percent(summary.combinedProgress, singleSync);

  const headline = summary.isFolded
    ? t("jobsBanner.foldedCount", { count: summary.count })
    : summary.primaryJob.title;

  const subtext = summary.isFolded
    ? items.map((item) => item.title).slice(0, 2).join(" · ")
    : summary.primaryJob.detail;

  return (
    <div className="unified-jobs-banner" role="status">
      <div className="unified-jobs-banner-row">
        <div className="unified-jobs-banner-main">
          <div className="unified-jobs-banner-headline">
            <span className="unified-jobs-dot" aria-hidden="true" />
            <span className="unified-jobs-title">{headline}</span>
            {subtext ? (
              <span className="unified-jobs-detail" data-hover-tip={subtext}>
                {subtext}
              </span>
            ) : null}
            {progressPct !== undefined ? (
              <span className="unified-jobs-percent">{singleSync ? `${overall} ` : ""}{progressPct}%</span>
            ) : null}
          </div>
          <div
            aria-label={singleSync ? overall : undefined}
            aria-valuemax={100}
            aria-valuemin={0}
            aria-valuenow={progressPct}
            className="unified-jobs-track"
            role="progressbar"
          >
            {progressPct !== undefined ? (
              <div
                className="unified-jobs-fill"
                style={{ width: `${progressPct}%` }}
              />
            ) : (
              <div className="unified-jobs-indeterminate" />
            )}
          </div>
        </div>
        <div className="unified-jobs-banner-actions">
          {summary.isFolded ? (
            <button
              aria-expanded={expanded}
              className="unified-jobs-btn"
              onClick={() => setExpanded((value) => !value)}
              type="button"
            >
              <Icon name={expanded ? "chevron" : "chevron-right"} size={12} />
              <span>{expanded ? t("jobsBanner.hideList") : t("jobsBanner.expandList")}</span>
            </button>
          ) : null}
          <button
            className="unified-jobs-btn"
            onClick={onOpenDetails}
            type="button"
          >
            <span>{t("jobsBanner.details")}</span>
          </button>
          <button
            className="unified-jobs-btn"
            data-hover-tip={t("jobsBanner.collapseHint")}
            onClick={onCollapse}
            type="button"
          >
            <span>{t("jobsBanner.collapse")}</span>
          </button>
          {summary.hasStoppable && onStopAll ? (
            <>
              <span className="unified-jobs-divider" aria-hidden="true" />
              <button
                className="unified-jobs-btn is-stop"
                data-hover-tip={t("jobsBanner.stopHint")}
                onClick={onStopAll}
                type="button"
              >
                <Icon name="stop" size={12} />
                <span>{t("jobsBanner.stopTask")}</span>
              </button>
            </>
          ) : null}
        </div>
      </div>
      {summary.isFolded && expanded ? (
        <div className="unified-jobs-expanded-list">
          {items.map((item) => {
            const pct = percent(item.progress, item.category === "sync");
            return (
              <div className="unified-jobs-subrow" key={item.id}>
                <span className="unified-jobs-subrow-title">{item.title}</span>
                {item.detail ? (
                  <span className="unified-jobs-subrow-detail" data-hover-tip={item.detail}>
                    {item.detail}
                  </span>
                ) : null}
                {pct !== undefined ? (
                  <span className="unified-jobs-percent">{item.category === "sync" ? `${overall} ` : ""}{pct}%</span>
                ) : null}
                {item.onStop ? (
                  <button
                    className="unified-jobs-btn is-stop is-compact"
                    onClick={item.onStop}
                    type="button"
                  >
                    <Icon name="stop" size={11} />
                    <span>{t("jobsBanner.stopTask")}</span>
                  </button>
                ) : null}
              </div>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
