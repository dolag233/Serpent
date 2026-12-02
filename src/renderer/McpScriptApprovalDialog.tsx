import { useState } from "react";

import type {
  McpScriptApprovalDecision,
  McpScriptApprovalPrompt,
} from "../shared/mcp-script-approval";
import { Icon } from "./Icons";
import { useT } from "./i18n";
import { iconActionAttrs } from "./icon-action-attrs";
import { DialogShell } from "./ui/patterns";

function translateCapability(
  capability: string,
  t: (key: string, params?: Record<string, string | number>) => string,
): string {
  const key = `automation.capabilities.${capability}`;
  const translated = t(key);
  return translated === key ? capability : translated;
}

export function McpScriptApprovalDialog({
  request,
  onDecide,
}: {
  request: McpScriptApprovalPrompt | null;
  onDecide: (decision: McpScriptApprovalDecision) => void;
}) {
  const t = useT();
  const [collapsedRequestId, setCollapsedRequestId] = useState<string | null>(null);

  if (!request) return null;

  const codeExpanded = collapsedRequestId !== request.requestId;
  const trimmedDescription = request.description?.trim();

  return (
    <div className="dialog-backdrop" role="presentation">
      <DialogShell
        className="create-dialog confirmation-dialog mcp-script-approval-dialog"
        dialogId="mcp-script-approval-dialog"
        footer={(
          <div className="dialog-actions">
            <button
              className="secondary-button"
              data-dialog-initial-focus="true"
              onClick={() => onDecide("deny")}
              type="button"
            >
              {t("automation.scriptApproval.deny")}
            </button>
            <button
              className="primary-button"
              onClick={() => onDecide("approve")}
              type="button"
            >
              {t("automation.scriptApproval.approve")}
            </button>
          </div>
        )}
        headerActions={(
          <button
            className="dialog-close"
            onClick={() => onDecide("deny")}
            type="button"
            {...iconActionAttrs(t("common.close"))}
          >
            <Icon name="close" size={16} />
          </button>
        )}
        onRequestClose={() => onDecide("deny")}
        style={{ padding: 0 }}
        title={t("automation.scriptApproval.title")}
      >
        <div className="mcp-script-approval-meta">
          <span className="mcp-script-approval-pill">
            {t("automation.scriptApproval.requestedBy", { client: request.clientName })}
          </span>
          <span className="mcp-script-approval-pill">
            {t("automation.scriptApproval.targetLibrary", { library: request.libraryName })}
          </span>
        </div>

        {trimmedDescription ? (
          <div className="mcp-script-approval-section">
            <div className="mcp-script-approval-label">
              {t("automation.scriptApproval.descriptionLabel")}
            </div>
            <p className="dialog-body-copy mcp-script-approval-description">
              {trimmedDescription}
            </p>
          </div>
        ) : null}

        <div className="mcp-script-approval-section">
          <div className="mcp-script-approval-label">
            {t("automation.scriptApproval.permissionsLabel")}
          </div>
          {request.capabilities.length === 0 ? (
            <p className="dialog-body-copy mcp-script-approval-readonly">
              {t("automation.scriptApproval.readOnlyPermission")}
            </p>
          ) : (
            <div className="mcp-script-approval-caps">
              {request.capabilities.map((cap) => (
                <span
                  className="mcp-script-approval-cap"
                  key={cap}
                >
                  {translateCapability(cap, t)}
                </span>
              ))}
            </div>
          )}
        </div>

        <div className="mcp-script-approval-section">
          <div className="mcp-script-approval-code-header">
            <span className="mcp-script-approval-label">
              {t("automation.scriptApproval.codeLabel")}
            </span>
            <button
              aria-expanded={codeExpanded}
              className="secondary-button mcp-script-approval-toggle"
              onClick={() => setCollapsedRequestId((prev) => (prev === request.requestId ? null : request.requestId))}
              type="button"
            >
              {codeExpanded
                ? t("automation.scriptApproval.hideCode")
                : t("automation.scriptApproval.showCode")}
            </button>
          </div>
          {codeExpanded ? (
            <pre className="mcp-script-approval-code">{request.source}</pre>
          ) : null}
        </div>
      </DialogShell>
    </div>
  );
}
