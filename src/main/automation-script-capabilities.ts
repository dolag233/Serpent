import ts from 'typescript';

import {
  automationCapabilityRegistry,
  getAutomationCommandDescriptor,
  type AutomationCapability,
} from '../automation/command-registry';
import {
  automationScriptCapabilitySchema,
  automationScriptCommandIdSchema,
  type AutomationScriptCapability,
  type AutomationScriptCommandId,
} from '../shared/automation-script-api';
import { SERPENT_SCRIPT_GUEST_COMMANDS } from '../scripting/serpent-guest-api';

const NON_CRITICAL_CAPABILITIES = new Set<AutomationCapability>(
  automationCapabilityRegistry
    .filter((entry) => entry.riskTier === 'safe' || entry.riskTier === 'controlled')
    .map((entry) => entry.capability),
);

const SCRIPT_ALLOWED_CAPABILITY_SET: ReadonlySet<AutomationScriptCapability> = (() => {
  const allowed = new Set<AutomationScriptCapability>();
  for (const capability of automationScriptCapabilitySchema.options) {
    if (NON_CRITICAL_CAPABILITIES.has(capability)) {
      allowed.add(capability);
    }
  }
  return allowed;
})();

export const SCRIPT_ALLOWED_CAPABILITIES: readonly AutomationScriptCapability[] =
  [...SCRIPT_ALLOWED_CAPABILITY_SET].sort();

export function isScriptAllowedCapability(
  capability: string,
): capability is AutomationScriptCapability {
  return SCRIPT_ALLOWED_CAPABILITY_SET.has(capability as AutomationScriptCapability);
}

export function validateScriptAllowedCapabilities(
  capabilities: readonly string[],
): { ok: true; capabilities: AutomationScriptCapability[] } | { ok: false; rejected: string[] } {
  const rejected: string[] = [];
  const accepted = new Set<AutomationScriptCapability>();
  for (const capability of capabilities) {
    if (isScriptAllowedCapability(capability)) {
      accepted.add(capability);
    } else {
      rejected.push(capability);
    }
  }
  if (rejected.length > 0) {
    return { ok: false, rejected: [...new Set(rejected)].sort() };
  }
  return { ok: true, capabilities: [...accepted].sort() };
}

export function filterScriptAllowedCapabilities(
  capabilities: readonly string[],
): AutomationScriptCapability[] {
  const accepted = new Set<AutomationScriptCapability>();
  for (const capability of capabilities) {
    if (isScriptAllowedCapability(capability)) {
      accepted.add(capability);
    }
  }
  return [...accepted].sort();
}

const GUEST_PATH_TO_COMMAND_ID = new Map<string, AutomationScriptCommandId>([
  ...SERPENT_SCRIPT_GUEST_COMMANDS
    .filter((entry) => automationScriptCommandIdSchema.safeParse(entry.commandId).success)
    .map((entry) => [entry.path, entry.commandId as AutomationScriptCommandId] as const),
  ['jobs.media.list', 'media.jobs.list'],
  ['jobs.media.pause', 'media.jobs.pause'],
  ['jobs.media.resume', 'media.jobs.resume'],
  ['jobs.media.cancel', 'media.jobs.cancel'],
  ['jobs.media.retry', 'media.jobs.retry'],
  ['jobs.media.retryArtifact', 'media.retry-artifact'],
  ['jobs.ai.status', 'ai.jobs.status'],
  ['jobs.ai.enqueue', 'ai.enqueue'],
  ['jobs.ai.pause', 'ai.jobs.pause'],
  ['jobs.ai.resume', 'ai.jobs.resume'],
  ['jobs.ai.cancel', 'ai.jobs.cancel'],
  ['jobs.ai.retry', 'ai.jobs.retry'],
  ['jobs.semantic.status', 'semantic.index.status'],
  ['jobs.semantic.pause', 'semantic.index.pause'],
  ['jobs.semantic.rebuild', 'semantic.index.rebuild'],
]);

function extractPropertyChain(node: ts.PropertyAccessExpression): string[] {
  const chain: string[] = [];
  let current: ts.Expression = node;
  while (ts.isPropertyAccessExpression(current)) {
    chain.unshift(current.name.text);
    current = current.expression;
  }
  if (ts.isIdentifier(current)) {
    chain.unshift(current.text);
  }
  return chain;
}

/**
 * Statically inspect a Serpent script's AST for `serpent.<namespace>.<method>`
 * calls to derive the minimal capability set to show the user for approval.
 */
export function inferScriptCapabilities(source: string): AutomationScriptCapability[] {
  const sourceFile = ts.createSourceFile(
    'script.serpent.ts',
    source,
    ts.ScriptTarget.ES2022,
    true,
    ts.ScriptKind.TS,
  );
  const discovered = new Set<AutomationScriptCapability>();

  const addCommandCapabilities = (commandId: AutomationScriptCommandId): void => {
    const descriptor = getAutomationCommandDescriptor(commandId);
    if (!descriptor || !descriptor.allowedSources.includes('script')) return;
    for (const capability of descriptor.requiredCapabilities) {
      if (isScriptAllowedCapability(capability)) {
        discovered.add(capability);
      }
    }
  };

  const visit = (node: ts.Node): void => {
    if (ts.isPropertyAccessExpression(node)) {
      const chain = extractPropertyChain(node);
      if (chain[0] === 'serpent' && chain.length >= 3) {
        const twoPart = `${chain[1]}.${chain[2]}`;
        const directCommand = GUEST_PATH_TO_COMMAND_ID.get(twoPart);
        if (directCommand !== undefined) {
          addCommandCapabilities(directCommand);
        }
        if (chain.length >= 4) {
          const threePart = `${chain[1]}.${chain[2]}.${chain[3]}`;
          const nestedCommand = GUEST_PATH_TO_COMMAND_ID.get(threePart);
          if (nestedCommand !== undefined) {
            addCommandCapabilities(nestedCommand);
          }
        }
      } else if (chain.length === 3 && chain[0] !== 'serpent') {
        // Handle `const lib = serpent.forLibrary(...); lib.assets.search(...)`.
        const scopedCommand = GUEST_PATH_TO_COMMAND_ID.get(`${chain[1]}.${chain[2]}`);
        if (scopedCommand !== undefined) {
          addCommandCapabilities(scopedCommand);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);

  return [...discovered].sort();
}
