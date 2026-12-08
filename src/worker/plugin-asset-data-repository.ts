import { z } from 'zod';

import { pluginIdSchema } from '../plugins/plugin-manifest';

type SqlConnection = {
  prepare(sql: string): {
    get(...params: unknown[]): unknown;
    run(...params: unknown[]): { changes: number };
    all(...params: unknown[]): unknown[];
  };
};

export const PLUGIN_ASSET_DATA_MAX_VALUE_BYTES = 256 * 1024;
export const PLUGIN_ASSET_DATA_MAX_KEYS_PER_ASSET = 128;

export const pluginAssetDataKeySchema = z.string().min(1).max(128).regex(
  /^[a-z0-9](?:[a-z0-9._-]{0,126}[a-z0-9])?$/u,
  'Plugin asset data keys must use lowercase letters, numbers, dots, hyphens, and underscores.',
);

export const PLUGIN_ASSET_DATA_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS plugin_asset_data (
    library_id TEXT NOT NULL,
    asset_id TEXT NOT NULL REFERENCES assets(asset_id) ON DELETE CASCADE,
    plugin_id TEXT NOT NULL,
    data_key TEXT NOT NULL,
    value_json TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (library_id, asset_id, plugin_id, data_key)
  );
  CREATE INDEX IF NOT EXISTS plugin_asset_data_lookup
    ON plugin_asset_data(library_id, plugin_id, asset_id);
`;

export function ensurePluginAssetDataSchema(connection: { exec(sql: string): void }): void {
  connection.exec(PLUGIN_ASSET_DATA_SCHEMA_SQL);
}

export class PluginAssetDataError extends Error {
  constructor(
    readonly code:
      | 'ASSET_NOT_FOUND'
      | 'KEY_INVALID'
      | 'VALUE_INVALID'
      | 'KEY_LIMIT_EXCEEDED',
    message: string,
  ) {
    super(message);
    this.name = 'PluginAssetDataError';
  }
}

function parseKey(key: string): string {
  const parsed = pluginAssetDataKeySchema.safeParse(key);
  if (!parsed.success) {
    throw new PluginAssetDataError('KEY_INVALID', 'Plugin asset data keys must be short lowercase identifiers.');
  }
  return parsed.data;
}

function serializeValue(value: unknown): string {
  if (value === undefined) {
    throw new PluginAssetDataError('VALUE_INVALID', 'Plugin asset data value must be JSON-serializable.');
  }
  let serialized: string | undefined;
  try {
    serialized = JSON.stringify(value);
  } catch {
    throw new PluginAssetDataError('VALUE_INVALID', 'Plugin asset data value must be JSON-serializable.');
  }
  if (serialized === undefined) {
    throw new PluginAssetDataError('VALUE_INVALID', 'Plugin asset data value must be JSON-serializable.');
  }
  if (Buffer.byteLength(serialized, 'utf8') > PLUGIN_ASSET_DATA_MAX_VALUE_BYTES) {
    throw new PluginAssetDataError(
      'VALUE_INVALID',
      `Plugin asset data value exceeds the ${PLUGIN_ASSET_DATA_MAX_VALUE_BYTES} byte limit.`,
    );
  }
  return serialized;
}

export function getPluginAssetData(
  connection: SqlConnection,
  input: {
    libraryId: string;
    assetId: string;
    pluginId: string;
    key: string;
  },
): { value: unknown | null; updatedAt: string | null } {
  const pluginId = pluginIdSchema.parse(input.pluginId);
  const key = parseKey(input.key);
  const row = connection.prepare(
    `SELECT value_json AS valueJson, updated_at AS updatedAt
       FROM plugin_asset_data
      WHERE library_id = ? AND asset_id = ? AND plugin_id = ? AND data_key = ?`,
  ).get(input.libraryId, input.assetId, pluginId, key) as
    | { valueJson: string; updatedAt: string }
    | undefined;
  if (row === undefined) {
    return { value: null, updatedAt: null };
  }
  try {
    return { value: JSON.parse(row.valueJson), updatedAt: row.updatedAt };
  } catch {
    throw new PluginAssetDataError('VALUE_INVALID', 'Stored plugin asset data could not be decoded.');
  }
}

export function setPluginAssetData(
  connection: SqlConnection,
  input: {
    libraryId: string;
    assetId: string;
    pluginId: string;
    key: string;
    value: unknown;
  },
): { ok: true; updatedAt: string } {
  const pluginId = pluginIdSchema.parse(input.pluginId);
  const key = parseKey(input.key);
  const valueJson = serializeValue(input.value);
  const assetRow = connection.prepare(
    'SELECT asset_id AS assetId FROM assets WHERE asset_id = ?',
  ).get(input.assetId) as { assetId: string } | undefined;
  if (assetRow === undefined) {
    throw new PluginAssetDataError('ASSET_NOT_FOUND', `Asset ${input.assetId} was not found.`);
  }
  const existingRow = connection.prepare(
    `SELECT 1 AS present
       FROM plugin_asset_data
      WHERE library_id = ? AND asset_id = ? AND plugin_id = ? AND data_key = ?`,
  ).get(input.libraryId, input.assetId, pluginId, key) as { present: number } | undefined;
  if (existingRow === undefined) {
    const countRow = connection.prepare(
      `SELECT COUNT(*) AS count
         FROM plugin_asset_data
        WHERE library_id = ? AND asset_id = ? AND plugin_id = ?`,
    ).get(input.libraryId, input.assetId, pluginId) as { count: number };
    if (countRow.count >= PLUGIN_ASSET_DATA_MAX_KEYS_PER_ASSET) {
      throw new PluginAssetDataError(
        'KEY_LIMIT_EXCEEDED',
        `At most ${PLUGIN_ASSET_DATA_MAX_KEYS_PER_ASSET} plugin data keys are allowed per asset.`,
      );
    }
  }
  const updatedAt = new Date().toISOString();
  connection.prepare(
    `INSERT INTO plugin_asset_data (
       library_id, asset_id, plugin_id, data_key, value_json, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(library_id, asset_id, plugin_id, data_key)
     DO UPDATE SET
       value_json = excluded.value_json,
       updated_at = excluded.updated_at`,
  ).run(input.libraryId, input.assetId, pluginId, key, valueJson, updatedAt);
  return { ok: true, updatedAt };
}

export function deletePluginAssetData(
  connection: SqlConnection,
  input: {
    libraryId: string;
    assetId: string;
    pluginId: string;
    key: string;
  },
): { deleted: boolean } {
  const pluginId = pluginIdSchema.parse(input.pluginId);
  const key = parseKey(input.key);
  const result = connection.prepare(
    `DELETE FROM plugin_asset_data
      WHERE library_id = ? AND asset_id = ? AND plugin_id = ? AND data_key = ?`,
  ).run(input.libraryId, input.assetId, pluginId, key);
  return { deleted: result.changes > 0 };
}

export function listPluginAssetDataKeys(
  connection: SqlConnection,
  input: {
    libraryId: string;
    assetId: string;
    pluginId: string;
  },
): { keys: string[] } {
  const pluginId = pluginIdSchema.parse(input.pluginId);
  const rows = connection.prepare(
    `SELECT data_key AS dataKey
       FROM plugin_asset_data
      WHERE library_id = ? AND asset_id = ? AND plugin_id = ?
      ORDER BY data_key ASC`,
  ).all(input.libraryId, input.assetId, pluginId) as Array<{ dataKey: string }>;
  return { keys: rows.map((row) => row.dataKey) };
}
