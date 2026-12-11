import { useState } from "react";
import { Icon } from "./Icons";
import { iconActionAttrs } from "./icon-action-attrs";
import { useLocale, useT } from "./i18n";
import { displayAiJobFailure } from "./ai-job-error-message";
import { DialogShell } from "./ui/patterns";
import { Tooltip } from "./ui/primitives/Tooltip";
import {
  formatPluginJobError,
  formatPluginJobProgressMessage,
  formatPluginJobProgressSummary,
  getPluginJobDisplayProgress,
} from "./plugin-job-display";
import type { MediaJobStatus, AiJobStatus, PluginJobStatus } from "../shared/library-api";
import type { EmbeddingIndexSnapshot } from "../shared/embedding/profile";
import { isEmbeddingServiceSelectionId } from "../shared/embedding/http-service";
import { embeddingServiceTextOnly, type EmbeddingModality } from "../shared/embedding/modalities";
import { embeddingIndexCopyKey, embeddingIndexJobsVisible } from "./semantic-index-copy";

export type MediaJobsCategoryFilter = "all" | "import" | "ai" | "sync" | "plugin";

export interface UnifiedImportJobSummary {
  readonly active: boolean;
  readonly phase: string;
  readonly done: number;
  readonly total: number;
  readonly currentFile?: string | null;
  readonly error?: string | null;
  readonly onCancel?: () => void;
}

export interface UnifiedSyncJobSummary {
  readonly status: "idle" | "syncing" | "pending" | "failed" | "succeeded";
  readonly progress?: number;
  readonly detail?: string | null;
  readonly error?: string | null;
  readonly onCancel?: () => void;
  readonly onRetry?: () => void;
}

function formatMediaJobKind(kind: string, locale: string): string {
  if (locale.startsWith("zh")) {
    const map: Record<string, string> = {
      generate_thumbnail: "生成缩略图",
      thumbnail: "生成缩略图",
      extract_palette: "提取色卡",
      extract_metadata: "提取元信息",
      generate_preview: "生成预览",
      transcode_preview: "转码预览",
    };
    if (map[kind]) return map[kind];
  }
  return kind.replace("generate_", "").replaceAll("_", " ");
}

function formatMediaJobStatus(status: string, locale: string): string {
  if (locale.startsWith("zh")) {
    const map: Record<string, string> = {
      queued: "排队中",
      running: "运行中",
      paused: "已暂停",
      succeeded: "已完成",
      failed: "失败",
      cancelled: "已取消",
      interrupted: "已中断",
    };
    if (map[status]) return map[status];
  }
  return status;
}

function formatMediaJobDetail(
  errorDetail: string | null | undefined,
  errorCode: string | null | undefined,
  progress: number,
  locale: string,
): string {
  const raw = errorDetail ?? errorCode;
  if (raw) {
    if (raw === "SOURCE_DIRECT") {
      return locale.startsWith("zh") ? "直接读取原图" : "Direct source";
    }
    return raw;
  }
  return `${Math.round(progress * 100)}%`;
}

function embeddingModelLabel(
  modelId: string,
  t: ReturnType<typeof useT>,
): string {
  if (modelId === "embeddinggemma-2-compact") return t("settings.semanticSearch.modelCompact");
  if (modelId === "embeddinggemma-2-quality") return t("settings.semanticSearch.modelQuality");
  if (modelId === "embeddinggemma-2-balanced") return t("settings.semanticSearch.modelBalanced");
  return t("settings.semanticSearch.customModel");
}

function MediaJobAssetLabel({
  assetName,
  fallback,
}: {
  assetName: string | null | undefined;
  fallback: string;
}) {
  const label = assetName ?? fallback;
  const content = (
    <span className="media-jobs-grid-cell media-jobs-asset-name">
      {label}
    </span>
  );

  return assetName ? <Tooltip label={assetName}>{content}</Tooltip> : content;
}

export interface MediaJobsDialogProps {
  open: boolean;
  mediaJobs: MediaJobStatus | null;
  mediaJobsLoading: boolean;
  aiJobs: AiJobStatus | null;
  embeddingIndex?: { modelId: string; snapshot: EmbeddingIndexSnapshot; modalities?: readonly EmbeddingModality[] } | null;
  pluginJobs: PluginJobStatus | null;
  importJob?: UnifiedImportJobSummary | null;
  syncJob?: UnifiedSyncJobSummary | null;
  onClose: () => void;
  onControlMediaJobs: (
    action: "pause" | "resume" | "cancel" | "retry",
    jobIds?: string[],
  ) => void;
  onLoadMoreMediaJobs?: () => void;
  onControlAiJobs: (
    action: "pause" | "resume" | "cancel" | "retry",
    jobIds?: string[],
  ) => void;
  onCancelPluginJob?: (jobId: string) => void;
  /** Reveal main-process log (Serpent-iokf). */
  onRevealAppLog?: () => void;
  /** Open the in-app, recent diagnostics view. */
  onViewAppLog?: () => void;
}

export function MediaJobsDialog({
  open,
  mediaJobs,
  mediaJobsLoading,
  aiJobs,
  embeddingIndex,
  pluginJobs,
  importJob = null,
  syncJob = null,
  onClose,
  onControlMediaJobs,
  onLoadMoreMediaJobs,
  onControlAiJobs,
  onCancelPluginJob,
  onRevealAppLog,
  onViewAppLog,
}: MediaJobsDialogProps) {
  const t = useT();
  const { locale } = useLocale();
  const [category, setCategory] = useState<MediaJobsCategoryFilter>("all");
  if (!open) return null;

  const importActiveCount =
    (importJob?.active ? 1 : 0) +
    (mediaJobs ? mediaJobs.queued + mediaJobs.running : 0);
  const aiActiveCount =
    (aiJobs ? aiJobs.queued + aiJobs.running : 0) +
    (embeddingIndex && embeddingIndexJobsVisible(embeddingIndex.snapshot) ? 1 : 0);
  const syncActiveCount =
    syncJob && (syncJob.status === "syncing" || syncJob.status === "pending") ? 1 : 0;
  const pluginActiveCount = pluginJobs ? pluginJobs.queued + pluginJobs.running : 0;

  const showImport = category === "all" || category === "import";
  const showAi = category === "all" || category === "ai";
  const showSync = category === "all" || category === "sync";
  const showPlugin = category === "all" || category === "plugin";

  const categories: readonly {
    id: MediaJobsCategoryFilter;
    label: string;
    activeCount: number;
  }[] = [
    {
      id: "all",
      label: t("dialog.mediaJobs.tabAll"),
      activeCount: importActiveCount + aiActiveCount + syncActiveCount + pluginActiveCount,
    },
    { id: "import", label: t("dialog.mediaJobs.tabImport"), activeCount: importActiveCount },
    { id: "ai", label: t("dialog.mediaJobs.tabAi"), activeCount: aiActiveCount },
    { id: "sync", label: t("dialog.mediaJobs.tabSync"), activeCount: syncActiveCount },
    { id: "plugin", label: t("dialog.mediaJobs.tabPlugin"), activeCount: pluginActiveCount },
  ];

  return (
    <div className="dialog-backdrop" role="presentation">
      <DialogShell
        className="create-dialog create-dialog-wide media-jobs-unified-dialog"
        dialogId="media-jobs-dialog"
        headerActions={
          <button
            className="dialog-close"
            onClick={onClose}
            type="button"
            {...iconActionAttrs(t("dialog.mediaJobs.closeAria"))}
          >
            <Icon name="close" size={16} />
          </button>
        }
        onRequestClose={onClose}
        style={{ padding: 0 }}
        title={t("dialog.mediaJobs.title")}
      >
        <div className="media-jobs-tabs" role="tablist" aria-label={t("dialog.mediaJobs.title")}>
          {categories.map((tab) => (
            <button
              aria-selected={category === tab.id}
              className={`media-jobs-tab${category === tab.id ? " is-active" : ""}`}
              key={tab.id}
              onClick={() => setCategory(tab.id)}
              role="tab"
              type="button"
            >
              <span>{tab.label}</span>
              {tab.activeCount > 0 ? (
                <span className="media-jobs-tab-count">{tab.activeCount}</span>
              ) : null}
            </button>
          ))}
        </div>

        {mediaJobsLoading && !mediaJobs && !importJob && !aiJobs && !syncJob && !pluginJobs ? (
          <p className="field-help">{t("dialog.mediaJobs.loading")}</p>
        ) : (
          <div className="media-jobs-unified-body">
            {showImport && (
              <section className="media-jobs-section">
                <h3 className="media-jobs-section-title">
                  {t("dialog.mediaJobs.importSection")}
                </h3>
                {importJob && importJob.active ? (
                  <div className="media-jobs-inline-card">
                    <div className="media-jobs-inline-card-row">
                      <span>
                        {t("dialog.mediaJobs.importProgress", {
                          phase: importJob.phase,
                          done: importJob.done,
                          total: importJob.total,
                        })}
                        {importJob.currentFile ? ` · ${importJob.currentFile}` : ""}
                      </span>
                      {importJob.onCancel ? (
                        <button
                          className="secondary-button"
                          onClick={importJob.onCancel}
                          type="button"
                        >
                          {t("jobsBanner.stopTask")}
                        </button>
                      ) : null}
                    </div>
                    <div className="task-progress-track">
                      {importJob.total > 0 ? (
                        <div
                          className="task-progress-fill"
                          style={{
                            width: `${Math.max(0, Math.min(1, importJob.done / importJob.total)) * 100}%`,
                          }}
                        />
                      ) : (
                        <div className="task-progress-indeterminate" />
                      )}
                    </div>
                  </div>
                ) : null}
                {mediaJobs ? (
                  <>
                    <p className="field-help">
                      {t("dialog.mediaJobs.summary", {
                        queued: mediaJobs.queued,
                        running: mediaJobs.running,
                        paused: mediaJobs.paused,
                        failed: mediaJobs.failed,
                        completed: mediaJobs.succeeded,
                      })}
                    </p>
                    <div className="media-jobs-toolbar">
                      <button
                        className="secondary-button"
                        disabled={mediaJobs.queuePaused ?? false}
                        onClick={() => void onControlMediaJobs("pause")}
                        type="button"
                      >
                        {t("dialog.mediaJobs.pauseAll")}
                      </button>
                      <button
                        className="secondary-button"
                        disabled={!mediaJobs.queuePaused && mediaJobs.paused === 0}
                        onClick={() => void onControlMediaJobs("resume")}
                        type="button"
                      >
                        {t("dialog.mediaJobs.resumePaused")}
                      </button>
                      <button
                        className="secondary-button"
                        disabled={
                          mediaJobs.queued +
                            mediaJobs.running +
                            mediaJobs.paused ===
                          0
                        }
                        onClick={() => void onControlMediaJobs("cancel")}
                        type="button"
                      >
                        {t("dialog.mediaJobs.cancelIncomplete")}
                      </button>
                      <button
                        className="secondary-button"
                        disabled={mediaJobs.failed === 0}
                        onClick={() =>
                          void onControlMediaJobs(
                            "retry",
                            mediaJobs.jobs
                              .filter((job) => job.status === "failed")
                              .map((job) => job.jobId),
                          )
                        }
                        type="button"
                      >
                        {t("dialog.mediaJobs.retryFailed")}
                      </button>
                    </div>
                    <div
                      className="media-jobs-list"
                      style={{ maxHeight: 260, overflow: "auto" }}
                    >
                      {mediaJobs.jobs.length ? (
                        mediaJobs.jobs.map((job) => (
                          <div
                            className="media-jobs-row"
                            key={job.jobId}
                            style={{ padding: "6px 2px" }}
                          >
                            <div
                              className="media-jobs-grid"
                              style={{
                                display: "grid",
                                gap: 8,
                                gridTemplateColumns:
                                  "minmax(0, 1.4fr) minmax(0, 1.2fr) 90px minmax(0, 2fr)",
                              }}
                            >
                              <MediaJobAssetLabel
                                assetName={job.assetName}
                                fallback={t("dialog.mediaJobs.libraryScope")}
                              />
                              <span className="media-jobs-grid-cell">
                                {formatMediaJobKind(job.kind, locale)}
                              </span>
                              <span className="media-jobs-grid-cell media-jobs-status-cell">
                                {formatMediaJobStatus(job.status, locale)}
                              </span>
                              <span
                                className="media-jobs-grid-cell"
                                data-hover-tip={job.errorCode ?? undefined}
                              >
                                {formatMediaJobDetail(
                                  job.errorDetail,
                                  job.errorCode,
                                  job.progress,
                                  locale,
                                )}
                              </span>
                            </div>
                            {job.status === "running" && (
                              <div className="task-progress-track">
                                <div
                                  className="task-progress-fill"
                                  style={{
                                    width: `${Math.max(0, Math.min(1, job.progress)) * 100}%`,
                                  }}
                                />
                              </div>
                            )}
                          </div>
                        ))
                      ) : (
                        <p className="field-help">{t("dialog.mediaJobs.empty")}</p>
                      )}
                      {mediaJobs.hasMore === true ? (
                        <div className="media-jobs-toolbar" style={{ padding: "8px 2px" }}>
                          <button
                            className="secondary-button"
                            onClick={() => onLoadMoreMediaJobs?.()}
                            type="button"
                          >
                            {t("dialog.mediaJobs.loadMore")}
                          </button>
                        </div>
                      ) : null}
                    </div>
                  </>
                ) : (
                  <p className="field-help">{t("dialog.mediaJobs.empty")}</p>
                )}
              </section>
            )}

            {showAi && (
              <>
                {embeddingIndex && embeddingIndexJobsVisible(embeddingIndex.snapshot) ? (
                  <section className="media-jobs-section media-jobs-embedding-section">
                    <h3 className="media-jobs-section-title">
                      {t("dialog.mediaJobs.embeddingSection")}
                    </h3>
                    <p className="field-help">
                      {embeddingModelLabel(embeddingIndex.modelId, t)}
                      {" · "}
                      {t(embeddingIndexCopyKey(embeddingIndex.snapshot, {
                        textOnly: isEmbeddingServiceSelectionId(embeddingIndex.modelId)
                          && embeddingServiceTextOnly(embeddingIndex.modalities),
                      }), {
                        done: embeddingIndex.snapshot.done,
                        total: embeddingIndex.snapshot.total,
                        failed: embeddingIndex.snapshot.failedCount,
                      })}
                    </p>
                    <div className="task-progress-track">
                      {embeddingIndex.snapshot.phase === "starting" || embeddingIndex.snapshot.total <= 0 ? (
                        <div className="task-progress-indeterminate" />
                      ) : (
                        <div
                          className="task-progress-fill"
                          style={{
                            width: `${Math.max(
                              0,
                              Math.min(
                                1,
                                embeddingIndex.snapshot.done / embeddingIndex.snapshot.total,
                              ),
                            ) * 100}%`,
                          }}
                        />
                      )}
                    </div>
                  </section>
                ) : null}
                <section className="media-jobs-section">
                  <h3 className="media-jobs-section-title">
                    {t("dialog.mediaJobs.aiSection")}
                  </h3>
                  {aiJobs ? (
                    <>
                      <p className="field-help">
                        {t("dialog.mediaJobs.summary", {
                          queued: aiJobs.queued,
                          running: aiJobs.running,
                          paused: aiJobs.paused,
                          failed: aiJobs.failed,
                          completed: aiJobs.succeeded,
                        })}
                      </p>
                      <div className="media-jobs-toolbar">
                        <button
                          className="secondary-button"
                          disabled={aiJobs.queued + aiJobs.running === 0}
                          onClick={() => void onControlAiJobs("pause")}
                          type="button"
                        >
                          {t("dialog.mediaJobs.pauseAi")}
                        </button>
                        <button
                          className="secondary-button"
                          disabled={aiJobs.paused === 0}
                          onClick={() => void onControlAiJobs("resume")}
                          type="button"
                        >
                          {t("dialog.mediaJobs.resumeAi")}
                        </button>
                        <button
                          className="secondary-button"
                          disabled={
                            aiJobs.queued + aiJobs.running + aiJobs.paused === 0
                          }
                          onClick={() => void onControlAiJobs("cancel")}
                          type="button"
                        >
                          {t("dialog.mediaJobs.cancelAi")}
                        </button>
                        <button
                          className="secondary-button"
                          disabled={aiJobs.failed === 0}
                          onClick={() =>
                            void onControlAiJobs(
                              "retry",
                              aiJobs.jobs
                                .filter((job) => job.status === "failed")
                                .map((job) => job.jobId),
                            )
                          }
                          type="button"
                        >
                          {t("dialog.mediaJobs.retryAiFailed")}
                        </button>
                        {onRevealAppLog && (
                          <button
                            className="secondary-button"
                            onClick={() => onRevealAppLog()}
                            type="button"
                          >
                            {t("dialog.mediaJobs.revealLog")}
                          </button>
                        )}
                        {onViewAppLog && (
                          <button
                            className="secondary-button"
                            onClick={() => onViewAppLog()}
                            type="button"
                          >
                            {t("dialog.mediaJobs.viewLog")}
                          </button>
                        )}
                      </div>
                      <div style={{ maxHeight: 180, overflow: "auto" }}>
                        {aiJobs.jobs.length > 0 ? (
                          aiJobs.jobs.map((job) => (
                            <div
                              key={job.jobId}
                              style={{ padding: "5px 2px" }}
                            >
                              <div
                                className="media-jobs-grid"
                                style={{
                                  display: "grid",
                                  gap: 8,
                                  gridTemplateColumns:
                                    "minmax(0, 1.4fr) minmax(0, 1.2fr) 90px minmax(0, 2fr)",
                                }}
                              >
                                <MediaJobAssetLabel
                                  assetName={job.assetName}
                                  fallback={t("dialog.mediaJobs.libraryScope")}
                                />
                                <span className="media-jobs-grid-cell">{job.kind}</span>
                                <strong className="media-jobs-grid-cell">{job.status}</strong>
                                <span
                                  className="media-jobs-grid-cell"
                                  data-hover-tip={job.errorCode ?? undefined}
                                >
                                  {displayAiJobFailure(job.errorCode, job.errorDetail, locale) || "—"}
                                </span>
                              </div>
                              {job.status === "running" && (
                                <div className="task-progress-track">
                                  <div className="task-progress-indeterminate" />
                                </div>
                              )}
                            </div>
                          ))
                        ) : (
                          <p className="field-help">{t("dialog.mediaJobs.empty")}</p>
                        )}
                      </div>
                    </>
                  ) : (
                    <p className="field-help">{t("dialog.mediaJobs.empty")}</p>
                  )}
                </section>
              </>
            )}

            {showSync && (
              <section className="media-jobs-section">
                <h3 className="media-jobs-section-title">
                  {t("dialog.mediaJobs.syncSection")}
                </h3>
                {syncJob && syncJob.status !== "idle" ? (
                  <div className="media-jobs-inline-card">
                    <div className="media-jobs-inline-card-row">
                      <span>
                        <strong>{t(`dialog.mediaJobs.syncStatus.${syncJob.status}`)}</strong>
                        {syncJob.detail ? ` · ${syncJob.detail}` : ""}
                      </span>
                      <span className="media-jobs-inline-card-actions">
                        {syncJob.status === "failed" && syncJob.onRetry ? (
                          <button
                            className="secondary-button"
                            onClick={syncJob.onRetry}
                            type="button"
                          >
                            {t("action.retry")}
                          </button>
                        ) : null}
                        {syncJob.status === "syncing" && syncJob.onCancel ? (
                          <button
                            className="secondary-button"
                            onClick={syncJob.onCancel}
                            type="button"
                          >
                            {t("jobsBanner.stopTask")}
                          </button>
                        ) : null}
                      </span>
                    </div>
                    {syncJob.error ? (
                      <p className="field-help is-error">{syncJob.error}</p>
                    ) : null}
                    {syncJob.status === "syncing" ? (
                      <div className="task-progress-track">
                        {typeof syncJob.progress === "number" ? (
                          <div
                            className="task-progress-fill"
                            style={{
                              width: `${Math.max(0, Math.min(1, syncJob.progress)) * 100}%`,
                            }}
                          />
                        ) : (
                          <div className="task-progress-indeterminate" />
                        )}
                      </div>
                    ) : null}
                  </div>
                ) : (
                  <p className="field-help">{t("dialog.mediaJobs.syncEmpty")}</p>
                )}
              </section>
            )}

            {showPlugin && (
              <section className="media-jobs-section">
                <h3 className="media-jobs-section-title">
                  {t("dialog.mediaJobs.pluginSection")}
                </h3>
                {pluginJobs ? (
                  <>
                    <p className="field-help">
                      {t("dialog.mediaJobs.pluginSummary", {
                        queued: pluginJobs.queued,
                        running: pluginJobs.running,
                        paused: pluginJobs.paused,
                        failed: pluginJobs.failed,
                        interrupted: pluginJobs.interrupted,
                        completed: pluginJobs.succeeded,
                      })}
                    </p>
                    <div style={{ maxHeight: 180, overflow: "auto" }}>
                      {pluginJobs.jobs.length ? (
                        pluginJobs.jobs.map((job) => {
                          const progressSummary = formatPluginJobProgressSummary(job);
                          const progressMessage = formatPluginJobProgressMessage(job);
                          const progress = getPluginJobDisplayProgress(job);
                          return (
                            <div
                              key={job.jobId}
                              style={{ padding: "5px 2px" }}
                            >
                              <div
                                className="media-jobs-grid"
                                style={{
                                  display: "grid",
                                  gap: 8,
                                  gridTemplateColumns:
                                    "minmax(140px, 1.3fr) minmax(80px, 0.8fr) 84px minmax(120px, 1.3fr) auto",
                                  alignItems: "center",
                                }}
                              >
                                <span data-hover-tip={job.ownerPluginId}>
                                  {job.ownerPluginId}
                                </span>
                                <span data-hover-tip={job.pluginHandlerId}>
                                  {job.pluginHandlerId}
                                </span>
                                <strong>
                                  {t(`dialog.mediaJobs.pluginJobStatus.${job.status}`)}
                                </strong>
                                <span data-hover-tip={job.errorCode ?? undefined}>
                                  {formatPluginJobError(job.errorDetail, job.errorCode) ||
                                    progressSummary}
                                </span>
                                {(job.status === "running" || job.status === "queued") &&
                                onCancelPluginJob ? (
                                  <button
                                    className="secondary-button"
                                    onClick={() => onCancelPluginJob(job.jobId)}
                                    type="button"
                                  >
                                    {t("jobsBanner.stopTask")}
                                  </button>
                                ) : (
                                  <span />
                                )}
                              </div>
                              {progressMessage && (
                                <div
                                  className="plugin-job-progress-message"
                                  data-hover-tip={progressMessage}
                                >
                                  {progressMessage}
                                </div>
                              )}
                              {(job.status === "running" || job.status === "paused") && (
                                <div className="task-progress-track">
                                  <div
                                    className="task-progress-fill"
                                    style={{
                                      width: `${progress * 100}%`,
                                    }}
                                  />
                                </div>
                              )}
                            </div>
                          );
                        })
                      ) : (
                        <p className="field-help">
                          {t("dialog.mediaJobs.pluginEmpty")}
                        </p>
                      )}
                    </div>
                  </>
                ) : (
                  <p className="field-help">{t("dialog.mediaJobs.pluginEmpty")}</p>
                )}
              </section>
            )}
          </div>
        )}
      </DialogShell>
    </div>
  );
}
