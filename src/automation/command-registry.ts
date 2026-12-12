import type { z } from 'zod';
import type { WorkerCommand, WorkerRequest } from '../shared/protocol/requests';
import { workerResultSchema, type WorkerResult } from '../shared/protocol/responses';
import {
  AUTOMATION_API_VERSION,
  AUTOMATION_DEFAULT_PAGE_SIZE,
  AUTOMATION_MAX_PAGE_SIZE,
  automationCapabilityRegistry,
  automationCapabilitySchema,
  automationCriticalOperationRegistry,
  automationSourceSchema,
  getAutomationCapabilityDefinition,
  type AutomationApprovalPolicy,
  type AutomationAtomicity,
  type AutomationCapability,
  type AutomationCapabilityDefinition,
  type AutomationCriticalOperationDefinition,
  type AutomationCriticalOperationId,
  type AutomationFileOperationPlanProof,
  type AutomationHistoryDescriptor,
  type AutomationHistoryGroup,
  type AutomationHistoryPolicy,
  type AutomationImpact,
  type AutomationLibraryContext,
  type AutomationMcpMetadata,
  type AutomationRiskTier,
  type AutomationSource,
} from './registry/capabilities-and-helpers';
import {
  domainACommandDescriptors,
  domainACommandInputSchemas,
  domainACommandResultSchemas,
} from './registry/domain-a-library-folder-commands';
import {
  domainB1CommandDescriptors,
  domainB1CommandInputSchemas,
  domainB1CommandResultSchemas,
} from './registry/domain-b1-asset-commands';
import {
  domainB2CommandDescriptors,
  domainB2CommandInputSchemas,
  domainB2CommandResultSchemas,
} from './registry/domain-b2-org-commands';
import {
  domainCCommandDescriptors,
  domainCCommandInputSchemas,
  domainCCommandResultSchemas,
} from './registry/domain-c-ai-media-desktop-commands';

export {
  AUTOMATION_API_VERSION,
  AUTOMATION_DEFAULT_PAGE_SIZE,
  AUTOMATION_MAX_PAGE_SIZE,
  automationCapabilityRegistry,
  automationCapabilitySchema,
  automationCriticalOperationRegistry,
  automationSourceSchema,
  getAutomationCapabilityDefinition,
  type AutomationApprovalPolicy,
  type AutomationAtomicity,
  type AutomationCapability,
  type AutomationCapabilityDefinition,
  type AutomationCriticalOperationDefinition,
  type AutomationCriticalOperationId,
  type AutomationFileOperationPlanProof,
  type AutomationHistoryDescriptor,
  type AutomationHistoryGroup,
  type AutomationHistoryPolicy,
  type AutomationImpact,
  type AutomationLibraryContext,
  type AutomationMcpMetadata,
  type AutomationRiskTier,
  type AutomationSource,
};
export { generateAutomationTypeDeclaration } from './registry/type-declaration-generator';

export const automationCommandInputSchemas = {
  ...domainACommandInputSchemas,
  ...domainB1CommandInputSchemas,
  ...domainB2CommandInputSchemas,
  ...domainCCommandInputSchemas,
} as const;

export const automationCommandResultSchemas = {
  ...domainACommandResultSchemas,
  ...domainB1CommandResultSchemas,
  ...domainB2CommandResultSchemas,
  ...domainCCommandResultSchemas,
} as const;

export type AutomationCommandId = keyof typeof automationCommandInputSchemas;
export type AutomationCommandInput<Id extends AutomationCommandId> = z.infer<
  (typeof automationCommandInputSchemas)[Id]
>;
export type AutomationCommandResult<Id extends AutomationCommandId> = z.infer<
  (typeof automationCommandResultSchemas)[Id]
>;

export interface AutomationCommandDescriptor<Id extends AutomationCommandId = AutomationCommandId> {
  commandId: Id;
  apiVersion: typeof AUTOMATION_API_VERSION;
  summary: string;
  deprecated: false;
  inputSchema: (typeof automationCommandInputSchemas)[Id];
  resultSchema: (typeof automationCommandResultSchemas)[Id];
  workerResultSchema: z.ZodType;
  requiredCapabilities: readonly AutomationCapability[];
  allowedSources: readonly AutomationSource[];
  impact: AutomationImpact;
  targetScope: 'library' | 'asset' | 'asset-set' | 'job-set';
  supportsBatch: boolean;
  supportsDryRun: boolean;
  supportsIdempotencyKey: boolean;
  supportsCancellation: boolean;
  supportsDetach: boolean;
  /** @deprecated Use `history.policy`; retained for older host descriptions. */
  supportsUndo: boolean;
  history?: AutomationHistoryDescriptor;
  atomicity: AutomationAtomicity;
  approvalPolicy: AutomationApprovalPolicy;
  criticalOperation?: boolean;
  mcp: AutomationMcpMetadata;
  libraryContext?: AutomationLibraryContext;
  hostCapabilities?: readonly ('desktop-ui')[];
  toWorkerCommand(
    libraryId: string,
    input: AutomationCommandInput<Id>,
    plan?: AutomationFileOperationPlanProof,
  ): WorkerCommand;
  projectResult(
    result: WorkerResult,
    libraryId: string,
    input: AutomationCommandInput<Id>,
  ): AutomationCommandResult<Id> | undefined;
}

export const automationCommandRegistry: readonly AutomationCommandDescriptor[] = [
  ...domainACommandDescriptors,
  ...domainB1CommandDescriptors,
  ...domainB2CommandDescriptors,
  ...domainCCommandDescriptors,
] as unknown as readonly AutomationCommandDescriptor[];

const descriptorsById = new Map<string, AutomationCommandDescriptor>(
  automationCommandRegistry.map((descriptor) => [descriptor.commandId, descriptor]),
);

if (descriptorsById.size !== automationCommandRegistry.length) {
  throw new Error('Automation command registry contains duplicate command IDs.');
}

export function getAutomationCommandDescriptor(commandId: string): AutomationCommandDescriptor | undefined {
  return descriptorsById.get(commandId);
}

export interface AutomationCommandPermissionMetadata {
  riskTier: AutomationRiskTier;
  requiresPlan: boolean;
  requiresCriticalConfirmation: boolean;
  requestableCapabilities: readonly AutomationCapability[];
  canPersist: boolean;
}

export function getAutomationCommandPermissionMetadata(
  descriptor: AutomationCommandDescriptor,
): AutomationCommandPermissionMetadata {
  const riskTier: AutomationRiskTier = descriptor.criticalOperation === true
    ? 'critical'
    : descriptor.impact === 'read' ? 'safe' : 'controlled';
  const requestableCapabilities = riskTier === 'critical'
    ? []
    : descriptor.requiredCapabilities.filter((capability) => {
      const definition = getAutomationCapabilityDefinition(capability);
      return definition?.defaultPolicy === 'ask';
    });
  return {
    riskTier,
    requiresPlan: descriptor.approvalPolicy === 'plan',
    requiresCriticalConfirmation: descriptor.criticalOperation === true,
    requestableCapabilities,
    canPersist: riskTier === 'controlled'
      && requestableCapabilities.every((capability) => getAutomationCapabilityDefinition(capability)?.canPersist === true),
  };
}

export function describeAutomationCommands(): {
  apiVersion: typeof AUTOMATION_API_VERSION;
  commands: Array<{
    commandId: AutomationCommandId;
    summary: string;
    deprecated: false;
    inputSchema: object;
    resultSchema: object;
    requiredCapabilities: readonly AutomationCapability[];
    allowedSources: readonly AutomationSource[];
    impact: AutomationImpact;
    riskTier: AutomationRiskTier;
    requestableCapabilities: readonly AutomationCapability[];
    canPersist: boolean;
    requiresCriticalConfirmation: boolean;
    targetScope: AutomationCommandDescriptor['targetScope'];
    supportsBatch: boolean;
    supportsDryRun: boolean;
    supportsIdempotencyKey: boolean;
    supportsCancellation: boolean;
    supportsDetach: boolean;
    supportsUndo: boolean;
    history: AutomationHistoryDescriptor;
    atomicity: AutomationAtomicity;
    approvalPolicy: AutomationApprovalPolicy;
    mcp: AutomationMcpMetadata;
  }>;
} {
  return {
    apiVersion: AUTOMATION_API_VERSION,
    commands: automationCommandRegistry.map((descriptor) => ({
      commandId: descriptor.commandId,
      summary: descriptor.summary,
      deprecated: descriptor.deprecated,
      inputSchema: descriptor.inputSchema.toJSONSchema(),
      resultSchema: descriptor.resultSchema.toJSONSchema(),
      requiredCapabilities: descriptor.requiredCapabilities,
      allowedSources: descriptor.allowedSources,
      impact: descriptor.impact,
      ...getAutomationCommandPermissionMetadata(descriptor),
      targetScope: descriptor.targetScope,
      supportsBatch: descriptor.supportsBatch,
      supportsDryRun: descriptor.supportsDryRun,
      supportsIdempotencyKey: descriptor.supportsIdempotencyKey,
      supportsCancellation: descriptor.supportsCancellation,
      supportsDetach: descriptor.supportsDetach,
      supportsUndo: descriptor.history?.policy === 'reversible' || descriptor.supportsUndo,
      history: descriptor.history ?? { policy: 'none' },
      atomicity: descriptor.atomicity,
      approvalPolicy: descriptor.approvalPolicy,
      mcp: descriptor.mcp,
    })),
  };
}

export function makeAutomationWorkerRequest(
  requestId: string,
  command: WorkerCommand,
): WorkerRequest {
  return { requestId, command, dispatch: 'automation-readonly' };
}

export const automationWorkerResultSchema = workerResultSchema;
