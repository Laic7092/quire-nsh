// Shared flow-layout session services used by both reading views: cache keys,
// bounded LRU layout caches and the batched offscreen text-measurement queue.
// Keeping these here means scrolling and paging request measurements and
// invalidate layouts in exactly the same way.

import { signal, type Accessor } from "nsh";
import { annotationSignature, type BookAnnotation } from "./annotations";
import type { MeasureRequest, TextMeasure } from "./flowlayout";
import type { ReaderSettings } from "./types";

/** A bounded LRU cache keyed by a layout signature. */
export class LayoutCache<T> {
  private readonly entries = new Map<string, T>();

  constructor(private readonly limit: number) {}

  size(): number {
    return this.entries.size;
  }

  has(key: string): boolean {
    return this.entries.has(key);
  }

  get(key: string): T | undefined {
    const value = this.entries.get(key);
    if (value === undefined) return undefined;
    this.entries.delete(key);
    this.entries.set(key, value);
    return value;
  }

  set(key: string, value: T): void {
    if (this.entries.has(key)) this.entries.delete(key);
    this.entries.set(key, value);
    while (this.entries.size > this.limit) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }

  delete(key: string): void {
    this.entries.delete(key);
  }

  clear(): void {
    this.entries.clear();
  }
}

/** The typography and theme settings that change a chapter's layout. */
export function flowSettingsSignature(settings: ReaderSettings): string {
  return `${settings.fontSize}/${settings.lineHeight}/${settings.pageMargin}/${settings.paragraphSpacing}/${settings.fontFamily ?? "book"}/${settings.theme}`;
}

export interface FlowCacheKeyInput {
  /** Identity of the chapter or segment plus a fingerprint of its content. */
  documentKey: string;
  chapter: number;
  width: number;
  height: number;
  settings: ReaderSettings;
  annotations: readonly BookAnnotation[];
  fontRevision: number;
}

/** One cache key for a laid-out chapter or segment. */
export function flowCacheKey(input: FlowCacheKeyInput): string {
  return [
    input.documentKey,
    input.width,
    input.height,
    flowSettingsSignature(input.settings),
    annotationSignature(input.annotations, input.chapter),
    input.fontRevision,
  ].join("|");
}

export type MeasureResultListener = (id: string, result: TextMeasure) => void;

/** Receives text measurement requests; resolves null when cancelled. */
export interface FlowMeasureSink {
  measure(
    requests: readonly MeasureRequest[],
    onResult?: MeasureResultListener,
  ): Promise<Map<string, TextMeasure> | null>;
}

export interface FlowMeasurer extends FlowMeasureSink {
  /** Version of the current measurement batch, for the offscreen pass key. */
  readonly version: Accessor<number>;
  /** Requests currently in the offscreen measurement pass. */
  readonly requests: Accessor<readonly MeasureRequest[]>;
  report(version: number | string, id: string, result: TextMeasure): void;
  /** Cancels the active job and every queued one, resolving them with null. */
  cancel(): void;
}

interface MeasureJob {
  requests: readonly MeasureRequest[];
  onResult?: MeasureResultListener;
  resolve: (results: Map<string, TextMeasure> | null) => void;
}

interface ActiveJob extends MeasureJob {
  version: number;
  results: Map<string, TextMeasure>;
  queue: MeasureRequest[];
  expected: Set<string>;
}

/** Text blocks measured in parallel per batch; keeps the number of hidden
    native text views bounded even for very long chapters. */
const MEASURE_BATCH_SIZE = 24;

/**
 * Creates a reactive measurer for one reading view. Jobs run in order and
 * each one is split into small batches; the view only renders a single
 * `<MeasurePass>` driven by `version`/`requests` and forwards reports to
 * `report`. Cancelling resolves every outstanding job with null.
 */
export function createFlowMeasurer(batchSize = MEASURE_BATCH_SIZE): FlowMeasurer {
  const versionSig = signal(0);
  const requestsSig = signal<readonly MeasureRequest[]>([]);
  let nextVersion = 1;
  let running: ActiveJob | null = null;
  let jobs: MeasureJob[] = [];

  function finish(results: Map<string, TextMeasure> | null): void {
    const job = running;
    if (!job) return;
    running = null;
    requestsSig.set([]);
    job.resolve(results);
  }

  function startBatch(): void {
    const job = running;
    if (!job) return;
    if (job.queue.length === 0) {
      const results = job.results;
      finish(results);
      pump();
      return;
    }
    const batch = job.queue.splice(0, batchSize);
    job.expected = new Set(batch.map((request) => request.id));
    requestsSig.set(batch);
  }

  function pump(): void {
    if (running) return;
    while (jobs.length > 0) {
      const job = jobs.shift()!;
      if (job.requests.length === 0) {
        job.resolve(new Map());
        continue;
      }
      const active: ActiveJob = {
        ...job,
        version: nextVersion++,
        results: new Map(),
        queue: [...job.requests],
        expected: new Set(),
      };
      running = active;
      versionSig.set(active.version);
      startBatch();
      return;
    }
  }

  function measure(
    requests: readonly MeasureRequest[],
    onResult?: MeasureResultListener,
  ): Promise<Map<string, TextMeasure> | null> {
    return new Promise((resolve) => {
      jobs.push({ requests, onResult, resolve });
      pump();
    });
  }

  function report(version: number | string, id: string, result: TextMeasure): void {
    const job = running;
    if (!job || job.version !== Number(version)) return;
    if (!job.expected.has(id)) return;
    job.results.set(id, result);
    job.expected.delete(id);
    try {
      job.onResult?.(id, result);
    } finally {
      if (job.expected.size === 0) {
        if (job.queue.length > 0) startBatch();
        else {
          const results = job.results;
          finish(results);
          pump();
        }
      }
    }
  }

  function cancel(): void {
    const queued = jobs;
    jobs = [];
    for (const job of queued) job.resolve(null);
    if (running) {
      const job = running;
      running = null;
      requestsSig.set([]);
      job.resolve(null);
    }
  }

  return {
    version: versionSig,
    requests: requestsSig,
    measure,
    report,
    cancel,
  };
}
