import { randomUUID } from 'node:crypto';
import type { FileBatchProgressEvent } from '../shared/protocol/responses';

export class FileBatchProgress {
  private readonly operationId = randomUUID();
  private lastSent = 0;
  private processed = 0;

  constructor(
    private readonly libraryId: string,
    private readonly kind: FileBatchProgressEvent['kind'],
    private readonly totalFiles: number,
    private readonly emit: (event: FileBatchProgressEvent) => void,
  ) {
    this.send('prepare');
  }

  advance(count = 1): void {
    this.processed += count;
    const now = Date.now();
    if (now - this.lastSent < 100 && this.processed < this.totalFiles) return;
    this.lastSent = now;
    this.send(this.processed === this.totalFiles ? 'saving' : 'run');
  }

  finish(success: boolean): void {
    if (success) this.processed = this.totalFiles;
    this.send(success ? 'complete' : 'failed');
  }

  private send(phase: FileBatchProgressEvent['phase']): void {
    if (this.totalFiles < 2) return;
    this.emit({
      type: 'asset.fileOperation.progress', operationId: this.operationId,
      libraryId: this.libraryId, kind: this.kind, phase,
      filesProcessed: this.processed, totalFiles: this.totalFiles,
    });
  }
}
