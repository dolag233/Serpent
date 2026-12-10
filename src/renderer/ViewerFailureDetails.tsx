import { useState } from "react";

import { useT } from "./i18n";

export function ViewerFailureDetails({
  errorCode,
  reason,
}: {
  errorCode?: string | null;
  reason?: string | null;
}) {
  const t = useT();
  const detailsKey = `${errorCode ?? ""}\u0000${reason ?? ""}`;
  const [copyResult, setCopyResult] = useState<{
    key: string;
    status: "copied" | "failed";
  } | null>(null);
  const copyStatus = copyResult?.key === detailsKey ? copyResult.status : null;
  const lines = [
    errorCode ? `${t("preview.failureCode")}: ${errorCode}` : null,
    reason ? `${t("preview.failureReason")}: ${reason}` : null,
  ].filter((line): line is string => Boolean(line));
  if (lines.length === 0) return null;

  const details = lines.join("\n");
  const copyDetails = async () => {
    if (!navigator.clipboard?.writeText) {
      setCopyResult({ key: detailsKey, status: "failed" });
      return;
    }
    try {
      await navigator.clipboard.writeText(details);
      setCopyResult({ key: detailsKey, status: "copied" });
    } catch {
      setCopyResult({ key: detailsKey, status: "failed" });
    }
  };

  return (
    <details className="preview-failure-details">
      <summary>{t("preview.failureDetails")}</summary>
      <pre>{details}</pre>
      <button onClick={() => void copyDetails()} type="button">
        {t("preview.copyFailureDetails")}
      </button>
      {copyStatus ? (
        <span aria-live="polite" role="status">
          {t(
            copyStatus === "copied"
              ? "preview.failureDetailsCopied"
              : "preview.failureDetailsCopyFailed",
          )}
        </span>
      ) : null}
    </details>
  );
}
