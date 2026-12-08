import type { PluginStorageOperation } from '../shared/plugin-runtime-utility-protocol';

/**
 * Storage IPC uses operation envelopes, but the public Guest API exposes the
 * value represented by each operation. Keep this projection at the runtime
 * boundary so restricted and unrestricted plugins observe the same contract.
 */
export function projectPluginStorageResult(
  operation: PluginStorageOperation,
  result: unknown,
): unknown {
  if (operation === 'get' || operation === 'read-document' || operation === 'asset-data-get') {
    if (result !== null && typeof result === 'object' && !Array.isArray(result)
      && Object.prototype.hasOwnProperty.call(result, 'value')) {
      return (result as { value: unknown }).value;
    }
    return result;
  }
  if (operation === 'set' || operation === 'write-document' || operation === 'asset-data-set') {
    return undefined;
  }
  if (operation === 'delete' || operation === 'delete-document' || operation === 'asset-data-delete') {
    if (result !== null && typeof result === 'object' && !Array.isArray(result)
      && Object.prototype.hasOwnProperty.call(result, 'deleted')) {
      return (result as { deleted: unknown }).deleted;
    }
    return result;
  }
  if (operation === 'list' || operation === 'asset-data-list') {
    if (result !== null && typeof result === 'object' && !Array.isArray(result)
      && Object.prototype.hasOwnProperty.call(result, 'keys')) {
      return (result as { keys: unknown }).keys;
    }
    return result;
  }
  if (operation === 'list-documents') {
    if (result !== null && typeof result === 'object' && !Array.isArray(result)
      && Object.prototype.hasOwnProperty.call(result, 'documents')) {
      return (result as { documents: unknown }).documents;
    }
    return result;
  }
  return result;
}
