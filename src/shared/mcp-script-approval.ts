import { z } from 'zod';

import { automationScriptCapabilitySchema } from './automation-script-api';

export const MCP_SCRIPT_APPROVAL_PROMPT_CHANNEL = 'serpent:mcp:script-approval-prompt' as const;
export const MCP_SCRIPT_APPROVAL_RESPOND_CHANNEL = 'serpent:mcp:script-approval-respond' as const;

export const mcpScriptApprovalDecisionSchema = z.enum(['deny', 'approve']);
export type McpScriptApprovalDecision = z.infer<typeof mcpScriptApprovalDecisionSchema>;

/** Main → renderer prompt asking the desktop user to approve an MCP script run. */
export const mcpScriptApprovalPromptSchema = z.strictObject({
  requestId: z.string().uuid(),
  clientName: z.string().min(1).max(128),
  libraryId: z.string().min(1).max(255),
  libraryName: z.string().min(1).max(255),
  description: z.string().max(500).optional(),
  source: z.string().min(1).max(64 * 1024),
  capabilities: z.array(automationScriptCapabilitySchema).max(64),
});
export type McpScriptApprovalPrompt = z.infer<typeof mcpScriptApprovalPromptSchema>;

export const mcpScriptApprovalRespondSchema = z.strictObject({
  requestId: z.string().uuid(),
  decision: mcpScriptApprovalDecisionSchema,
});
export type McpScriptApprovalRespond = z.infer<typeof mcpScriptApprovalRespondSchema>;
