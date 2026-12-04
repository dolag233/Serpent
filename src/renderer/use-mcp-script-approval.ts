import { useCallback, useEffect, useRef, useState } from "react";

import type { SerpentShellApi } from "../shared/external-url";
import type {
  McpScriptApprovalDecision,
  McpScriptApprovalPrompt,
} from "../shared/mcp-script-approval";

export function useMcpScriptApproval(
  shell: SerpentShellApi | undefined,
): {
  request: McpScriptApprovalPrompt | null;
  decide: (decision: McpScriptApprovalDecision) => void;
} {
  const [request, setRequest] = useState<McpScriptApprovalPrompt | null>(null);
  const submittedId = useRef<string | null>(null);

  useEffect(() => {
    if (!shell) return;
    return shell.onMcpScriptApprovalPrompt((payload) => {
      submittedId.current = null;
      setRequest(payload);
    });
  }, [shell]);

  const decide = useCallback(
    (decision: McpScriptApprovalDecision) => {
      if (!request || !shell || submittedId.current === request.requestId) return;
      submittedId.current = request.requestId;
      setRequest(null);
      void shell.respondMcpScriptApproval(request.requestId, decision);
    },
    [request, shell],
  );

  return { request, decide };
}
