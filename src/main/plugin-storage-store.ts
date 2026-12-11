import { randomUUID } from 'node:crypto';
import {
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import path from 'node:path';

import { z } from 'zod';

import { pluginIdSchema } from '../plugins/plugin-manifest';
import { PLUGIN_LIBRARY_DATA_DIRECTORY } from '../plugins/plugin-package';
import { resolvePluginDataDirectory } from '../plugins/plugin-data-directory';

const STORAGE_FILE_VERSION = 1 as const;
const MAX_STORAGE_FILE_BYTES = 64 * 1024;
const MAX_KEYS = 256;
export const MAX_PLUGIN_DOCUMENT_BYTES = 64 * 1024 * 1024;
export const MAX_PLUGIN_DOCUMENTS = 256;
const storageKeySchema = z.string().min(1).max(128).regex(/^[a-z0-9][a-z0-9._-]{0,126}[a-z0-9]$/u);
const documentIdSchema = z.string().min(1).max(128).regex(/^[a-z0-9](?:[a-z0-9._-]{0,126}[a-z0-9])?$/u);
const storageValueSchema = z.union([
  z.null(),
  z.boolean(),
  z.number().finite(),
  z.string().max(8_192),
  z.array(z.unknown()).max(256),
  z.record(z.string().max(128), z.unknown()),
]);

const storageDocumentSchema = z.strictObject({
  version: z.literal(STORAGE_FILE_VERSION),
  pluginId: pluginIdSchema,
  values: z.record(storageKeySchema, storageValueSchema).refine(
    (value) => Object.keys(value).length <= MAX_KEYS,
    { message: `A plugin storage document can contain at most ${MAX_KEYS} keys.` },
  ),
});

export type PluginStorageScope = 'library' | 'user';
export type PluginDataDirectory = { path: string; scope: PluginStorageScope };
export type PluginStorageValue = z.infer<typeof storageValueSchema>;
export type PluginStorageDocument = z.infer<typeof storageDocumentSchema>;

export class PluginStorageStoreError extends Error {
  constructor(
    readonly code:
      | 'PLUGIN_STORAGE_INVALID'
      | 'PLUGIN_STORAGE_KEY_INVALID'
      | 'PLUGIN_STORAGE_VALUE_INVALID'
      | 'PLUGIN_STORAGE_PERMISSION',
    message: string,
  ) {
    super(message);
    this.name = 'PluginStorageStoreError';
  }
}

/**
 * Namespaced KV storage for plugins. Library scope lives under `.serpent/` so it
 * can sync with the library; user scope stays in userData and never syncs.
 * Secrets must not use this store.
 */
export class PluginStorageStore {
  constructor(private readonly userDataDirectory: string) {}

  async get(input: {
    scope: PluginStorageScope;
    pluginId: string;
    libraryId: string;
    libraryDirectory: string;
    key: string;
  }): Promise<PluginStorageValue | null> {
    const key = this.#parseKey(input.key);
    const document = await this.#read(input);
    return document.values[key] ?? null;
  }

  async set(input: {
    scope: PluginStorageScope;
    pluginId: string;
    libraryId: string;
    libraryDirectory: string;
    key: string;
    value: unknown;
  }): Promise<void> {
    const key = this.#parseKey(input.key);
    const value = this.#parseValue(input.value);
    const document = await this.#read(input);
    document.values[key] = value;
    await this.#write(input, document);
  }

  async delete(input: {
    scope: PluginStorageScope;
    pluginId: string;
    libraryId: string;
    libraryDirectory: string;
    key: string;
  }): Promise<boolean> {
    const key = this.#parseKey(input.key);
    const document = await this.#read(input);
    if (!(key in document.values)) return false;
    delete document.values[key];
    await this.#write(input, document);
    return true;
  }

  async listKeys(input: {
    scope: PluginStorageScope;
    pluginId: string;
    libraryId: string;
    libraryDirectory: string;
  }): Promise<string[]> {
    const document = await this.#read(input);
    return Object.keys(document.values).sort();
  }

  async readDocument(input: {
    scope: PluginStorageScope;
    pluginId: string;
    libraryDirectory: string;
    documentId: string;
  }): Promise<unknown | null> {
    const documentId = this.#parseDocumentId(input.documentId);
    const documentPath = this.#documentPathFor(input.scope, input.pluginId, input.libraryDirectory, documentId);
    try {
      const raw = await readFile(documentPath, 'utf8');
      if (Buffer.byteLength(raw, 'utf8') > MAX_PLUGIN_DOCUMENT_BYTES) {
        throw new PluginStorageStoreError('PLUGIN_STORAGE_INVALID', 'Plugin document exceeds the size limit.');
      }
      return JSON.parse(raw);
    } catch (error) {
      if (error instanceof PluginStorageStoreError) throw error;
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return null;
      }
      throw new PluginStorageStoreError('PLUGIN_STORAGE_INVALID', 'Plugin document could not be read.');
    }
  }

  async writeDocument(input: {
    scope: PluginStorageScope;
    pluginId: string;
    libraryDirectory: string;
    documentId: string;
    value: unknown;
  }): Promise<void> {
    const documentId = this.#parseDocumentId(input.documentId);
    const serialized = this.#serializeDocument(input.value);
    const documentPath = this.#documentPathFor(input.scope, input.pluginId, input.libraryDirectory, documentId);
    const existing = await this.listDocuments({
      scope: input.scope,
      pluginId: input.pluginId,
      libraryDirectory: input.libraryDirectory,
    });
    if (!existing.includes(documentId) && existing.length >= MAX_PLUGIN_DOCUMENTS) {
      throw new PluginStorageStoreError(
        'PLUGIN_STORAGE_INVALID',
        `A plugin can store at most ${MAX_PLUGIN_DOCUMENTS} structured documents.`,
      );
    }
    await mkdir(path.dirname(documentPath), { recursive: true });
    const stagingPath = `${documentPath}.staging-${randomUUID()}`;
    try {
      await writeFile(stagingPath, serialized, { encoding: 'utf8', mode: 0o600 });
      await rename(stagingPath, documentPath);
    } finally {
      await rm(stagingPath, { force: true });
    }
  }

  async deleteDocument(input: {
    scope: PluginStorageScope;
    pluginId: string;
    libraryDirectory: string;
    documentId: string;
  }): Promise<boolean> {
    const documentId = this.#parseDocumentId(input.documentId);
    const documentPath = this.#documentPathFor(input.scope, input.pluginId, input.libraryDirectory, documentId);
    try {
      await rm(documentPath);
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
      throw new PluginStorageStoreError('PLUGIN_STORAGE_INVALID', 'Plugin document could not be deleted.');
    }
  }

  async listDocuments(input: {
    scope: PluginStorageScope;
    pluginId: string;
    libraryDirectory: string;
  }): Promise<string[]> {
    const documentsDirectory = this.#documentsDirectoryFor(input.scope, input.pluginId, input.libraryDirectory);
    try {
      const entries = await readdir(documentsDirectory, { withFileTypes: true });
      const ids: string[] = [];
      for (const entry of entries) {
        if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
        const candidate = entry.name.slice(0, -'.json'.length);
        if (documentIdSchema.safeParse(candidate).success) {
          ids.push(candidate);
        }
      }
      return ids.sort();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw new PluginStorageStoreError('PLUGIN_STORAGE_INVALID', 'Plugin documents could not be listed.');
    }
  }

  async execute(input: {
    operation:
      | 'get'
      | 'set'
      | 'delete'
      | 'list'
      | 'get-directory'
      | 'read-document'
      | 'write-document'
      | 'delete-document'
      | 'list-documents';
    scope?: PluginStorageScope;
    pluginId: string;
    libraryId: string;
    libraryDirectory: string;
    key?: string;
    documentId?: string;
    value?: unknown;
    permissions: readonly string[];
  }): Promise<unknown> {
    if (input.operation === 'get-directory') {
      if (!input.permissions.includes('data.files')) {
        throw new PluginStorageStoreError(
          'PLUGIN_STORAGE_PERMISSION',
          'This plugin did not declare the data.files permission.',
        );
      }
      return await this.getDirectory({
        scope: input.scope ?? 'library',
        pluginId: input.pluginId,
        libraryDirectory: input.libraryDirectory,
      });
    }
    const needsWrite = input.operation === 'set'
      || input.operation === 'delete'
      || input.operation === 'write-document'
      || input.operation === 'delete-document';
    const required = needsWrite ? 'storage.write' : 'storage.read';
    if (!input.permissions.includes(required)) {
      throw new PluginStorageStoreError(
        'PLUGIN_STORAGE_PERMISSION',
        `This plugin did not declare the ${required} permission.`,
      );
    }
    const scope = input.scope ?? 'library';
    if (input.operation === 'list') {
      return { keys: await this.listKeys({ ...input, scope }) };
    }
    if (input.operation === 'list-documents') {
      return { documents: await this.listDocuments({ ...input, scope }) };
    }
    if (input.operation === 'read-document' || input.operation === 'write-document' || input.operation === 'delete-document') {
      const targetId = input.documentId ?? input.key;
      if (targetId === undefined) {
        throw new PluginStorageStoreError('PLUGIN_STORAGE_KEY_INVALID', 'This document operation requires a documentId.');
      }
      if (input.operation === 'read-document') {
        return { value: await this.readDocument({ ...input, scope, documentId: targetId }) };
      }
      if (input.operation === 'delete-document') {
        return { deleted: await this.deleteDocument({ ...input, scope, documentId: targetId }) };
      }
      await this.writeDocument({ ...input, scope, documentId: targetId, value: input.value });
      return { ok: true };
    }
    if (input.key === undefined) {
      throw new PluginStorageStoreError('PLUGIN_STORAGE_KEY_INVALID', 'This storage operation requires a key.');
    }
    if (input.operation === 'get') {
      return { value: await this.get({ ...input, scope, key: input.key }) };
    }
    if (input.operation === 'delete') {
      return { deleted: await this.delete({ ...input, scope, key: input.key }) };
    }
    await this.set({ ...input, scope, key: input.key, value: input.value });
    return { ok: true };
  }

  async getDirectory(input: {
    scope: PluginStorageScope;
    pluginId: string;
    libraryDirectory: string;
  }): Promise<PluginDataDirectory> {
    const pluginId = pluginIdSchema.parse(input.pluginId);
    const directory = resolvePluginDataDirectory({
      scope: input.scope,
      pluginId,
      userDataDirectory: this.userDataDirectory,
      libraryDirectory: input.scope === 'library' ? input.libraryDirectory : null,
    });
    return { path: directory, scope: input.scope };
  }

  #parseKey(key: string): string {
    const parsed = storageKeySchema.safeParse(key);
    if (!parsed.success) {
      throw new PluginStorageStoreError('PLUGIN_STORAGE_KEY_INVALID', 'Plugin storage keys must be short lowercase identifiers.');
    }
    return parsed.data;
  }

  #parseDocumentId(documentId: string): string {
    const parsed = documentIdSchema.safeParse(documentId);
    if (!parsed.success) {
      throw new PluginStorageStoreError('PLUGIN_STORAGE_KEY_INVALID', 'Plugin document IDs must be short lowercase identifiers.');
    }
    return parsed.data;
  }

  #serializeDocument(value: unknown): string {
    if (value === undefined) {
      throw new PluginStorageStoreError('PLUGIN_STORAGE_VALUE_INVALID', 'Plugin document value must be JSON-safe.');
    }
    let contents: string;
    try {
      const encoded = JSON.stringify(value, null, 2);
      if (encoded === undefined) {
        throw new PluginStorageStoreError('PLUGIN_STORAGE_VALUE_INVALID', 'Plugin document value must be JSON-safe.');
      }
      contents = `${encoded}\n`;
    } catch (error) {
      if (error instanceof PluginStorageStoreError) throw error;
      throw new PluginStorageStoreError('PLUGIN_STORAGE_VALUE_INVALID', 'Plugin document value must be JSON-safe.');
    }
    if (Buffer.byteLength(contents, 'utf8') > MAX_PLUGIN_DOCUMENT_BYTES) {
      throw new PluginStorageStoreError('PLUGIN_STORAGE_VALUE_INVALID', 'Plugin document exceeds the 4 MiB size limit.');
    }
    return contents;
  }

  #documentsDirectoryFor(
    scope: PluginStorageScope,
    pluginId: string,
    libraryDirectory: string,
  ): string {
    const baseDir = resolvePluginDataDirectory({
      scope,
      pluginId: pluginIdSchema.parse(pluginId),
      userDataDirectory: this.userDataDirectory,
      libraryDirectory: scope === 'library' ? libraryDirectory : null,
    });
    return path.join(baseDir, 'documents');
  }

  #documentPathFor(
    scope: PluginStorageScope,
    pluginId: string,
    libraryDirectory: string,
    documentId: string,
  ): string {
    return path.join(this.#documentsDirectoryFor(scope, pluginId, libraryDirectory), `${documentId}.json`);
  }

  #parseValue(value: unknown): PluginStorageValue {
    const parsed = storageValueSchema.safeParse(value);
    if (!parsed.success) {
      throw new PluginStorageStoreError(
        'PLUGIN_STORAGE_VALUE_INVALID',
        'Plugin storage values must be JSON-safe and within size limits.',
      );
    }
    return parsed.data;
  }

  async #read(input: {
    scope: PluginStorageScope;
    pluginId: string;
    libraryId: string;
    libraryDirectory: string;
  }): Promise<PluginStorageDocument> {
    const pluginId = pluginIdSchema.parse(input.pluginId);
    const storagePath = this.#pathFor(input.scope, pluginId, input);
    try {
      const raw = await readFile(storagePath, 'utf8');
      if (Buffer.byteLength(raw, 'utf8') > MAX_STORAGE_FILE_BYTES) {
        throw new PluginStorageStoreError('PLUGIN_STORAGE_INVALID', 'Plugin storage document exceeds the size limit.');
      }
      return storageDocumentSchema.parse(JSON.parse(raw));
    } catch (error) {
      if (error instanceof PluginStorageStoreError) throw error;
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return { version: STORAGE_FILE_VERSION, pluginId, values: {} };
      }
      throw new PluginStorageStoreError('PLUGIN_STORAGE_INVALID', 'Plugin storage document could not be read.');
    }
  }

  async #write(
    input: {
      scope: PluginStorageScope;
      pluginId: string;
      libraryId: string;
      libraryDirectory: string;
    },
    document: PluginStorageDocument,
  ): Promise<void> {
    const pluginId = pluginIdSchema.parse(input.pluginId);
    const next = storageDocumentSchema.parse({
      version: STORAGE_FILE_VERSION,
      pluginId,
      values: document.values,
    });
    const contents = `${JSON.stringify(next, null, 2)}\n`;
    if (Buffer.byteLength(contents, 'utf8') > MAX_STORAGE_FILE_BYTES) {
      throw new PluginStorageStoreError('PLUGIN_STORAGE_INVALID', 'Plugin storage document exceeds the size limit.');
    }
    const storagePath = this.#pathFor(input.scope, pluginId, input);
    await mkdir(path.dirname(storagePath), { recursive: true });
    const stagingPath = `${storagePath}.staging-${randomUUID()}`;
    try {
      await writeFile(stagingPath, contents, { encoding: 'utf8', mode: 0o600 });
      await rename(stagingPath, storagePath);
    } finally {
      await rm(stagingPath, { force: true });
    }
  }

  #pathFor(
    scope: PluginStorageScope,
    pluginId: string,
    input: { libraryId: string; libraryDirectory: string },
  ): string {
    if (scope === 'library') {
      return path.join(input.libraryDirectory, PLUGIN_LIBRARY_DATA_DIRECTORY, `${pluginId}.json`);
    }
    return path.join(this.userDataDirectory, 'plugin-storage', pluginId, 'user.json');
  }
}
