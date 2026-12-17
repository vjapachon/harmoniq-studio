import EssentiaWorker from '../workers/essentia.worker?worker';
import { EssentiaAnalysisResult, ScanOptionsConfig } from '../types/audio';
import {
  analyzeMonoWithEssentia,
  formatEssentiaError,
  runEssentiaSelfTestCore,
} from './essentiaCore';
import type { WorkerOutboundMessage } from '../workers/essentia.worker';

export function getHardwareThreads(): number {
  if (typeof navigator !== 'undefined' && navigator.hardwareConcurrency) {
    return navigator.hardwareConcurrency;
  }
  return 4;
}

export function getOptimalWorkerCount(requested?: number): number {
  const hw = getHardwareThreads();
  if (requested && requested > 0) {
    return Math.min(8, Math.max(1, requested));
  }
  return Math.min(8, Math.max(2, Math.floor(hw * 0.75)));
}

interface WorkerSlot {
  id: number;
  worker: Worker;
  busy: boolean;
  currentJob: QueuedJob | null;
}

interface QueuedJob {
  id: string;
  mono: Float32Array;
  sampleRate: number;
  fullDuration: number;
  options: ScanOptionsConfig;
  onProgress?: (pct: number, stage: string) => void;
  onLog?: (msg: string) => void;
  resolve: (res: EssentiaAnalysisResult) => void;
  reject: (err: Error) => void;
}

class EssentiaWorkerPool {
  private slots: WorkerSlot[] = [];
  private queue: QueuedJob[] = [];
  private maxSize = getOptimalWorkerCount();
  private workersDisabled = false;
  private nextSlotId = 1;

  setPoolSize(requested?: number) {
    this.maxSize = getOptimalWorkerCount(requested);
  }

  getActivePoolSize(): number {
    return this.maxSize;
  }

  private spawnSlot(): WorkerSlot | null {
    if (this.workersDisabled || typeof Worker === 'undefined') return null;
    try {
      const worker = new EssentiaWorker();
      const slot: WorkerSlot = {
        id: this.nextSlotId++,
        worker,
        busy: false,
        currentJob: null,
      };

      worker.onmessage = (event: MessageEvent<WorkerOutboundMessage>) => {
        const msg = event.data;
        const job = slot.currentJob;
        if (!msg || !job || msg.id !== job.id) return;

        if (msg.type === 'progress') {
          job.onProgress?.(msg.pct, msg.stage);
        } else if (msg.type === 'log') {
          job.onLog?.(`[W#${slot.id}] ${msg.message}`);
        } else if (msg.type === 'result') {
          slot.busy = false;
          slot.currentJob = null;
          job.resolve(msg.result);
          this.pump();
        } else if (msg.type === 'error') {
          slot.busy = false;
          slot.currentJob = null;
          job.reject(new Error(msg.error));
          this.pump();
        }
      };

      worker.onerror = (ev: ErrorEvent) => {
        const job = slot.currentJob;
        slot.busy = false;
        slot.currentJob = null;
        // Remove broken slot so next task spawns a clean worker
        try {
          worker.terminate();
        } catch {
          // ignore
        }
        this.slots = this.slots.filter((s) => s.id !== slot.id);

        if (job) {
          job.reject(
            new Error(`[Worker #${slot.id} Crash] ${ev.message || 'Unhandled worker error'}`)
          );
        }
        this.pump();
      };

      this.slots.push(slot);
      return slot;
    } catch {
      this.workersDisabled = true;
      return null;
    }
  }

  private pump() {
    while (this.queue.length > 0) {
      let idle = this.slots.find((s) => !s.busy);
      if (!idle && this.slots.length < this.maxSize) {
        idle = this.spawnSlot() || undefined;
      }
      if (!idle) break;

      const job = this.queue.shift();
      if (!job) break;

      idle.busy = true;
      idle.currentJob = job;
      job.onLog?.(`Dispatched to Essentia Web Worker #${idle.id} (zero-copy buffer transfer)`);

      try {
        idle.worker.postMessage(
          {
            id: job.id,
            type: 'analyze',
            mono: job.mono,
            sampleRate: job.sampleRate,
            fullDuration: job.fullDuration,
            options: job.options,
          },
          [job.mono.buffer]
        );
      } catch (err) {
        idle.busy = false;
        idle.currentJob = null;
        job.reject(formatEssentiaError(err, `Worker #${idle.id} postMessage`));
      }
    }
  }

  analyze(
    mono: Float32Array,
    sampleRate: number,
    fullDuration: number,
    options: ScanOptionsConfig,
    onProgress?: (pct: number, stage: string) => void,
    onLog?: (msg: string) => void
  ): Promise<EssentiaAnalysisResult> {
    this.setPoolSize(options.threads);

    if (this.workersDisabled || typeof Worker === 'undefined') {
      onLog?.('Web Workers unavailable, running Essentia on main thread');
      return analyzeMonoWithEssentia(mono, sampleRate, fullDuration, options, onProgress, onLog);
    }

    // Ensure a worker can actually spawn before queuing
    if (this.slots.length === 0) {
      const first = this.spawnSlot();
      if (!first) {
        onLog?.('Web Worker creation failed, falling back to main thread');
        return analyzeMonoWithEssentia(mono, sampleRate, fullDuration, options, onProgress, onLog);
      }
    }

    return new Promise<EssentiaAnalysisResult>((resolve, reject) => {
      this.queue.push({
        id: crypto.randomUUID(),
        mono,
        sampleRate,
        fullDuration,
        options,
        onProgress,
        onLog,
        resolve,
        reject,
      });
      this.pump();
    });
  }

  async runSelfTest(requestedThreads?: number): Promise<{ ok: boolean; logs: string[] }> {
    const hw = getHardwareThreads();
    const targetThreads = getOptimalWorkerCount(requestedThreads);
    const logs: string[] = [
      `CPU hardwareConcurrency=${hw}, active Essentia Worker pool size=${targetThreads}`,
    ];

    if (typeof Worker === 'undefined' || this.workersDisabled) {
      const mainRes = await runEssentiaSelfTestCore('MainThread');
      return { ok: mainRes.ok, logs: [...logs, ...mainRes.logs] };
    }

    try {
      const testWorker = new EssentiaWorker();
      const workerRes = await new Promise<{ ok: boolean; logs: string[] }>((resolve) => {
        const timer = setTimeout(() => {
          testWorker.terminate();
          resolve({
            ok: false,
            logs: ['[Worker #1] Timed out after 10s waiting for Web Worker WASM response'],
          });
        }, 10000);

        testWorker.onmessage = (ev: MessageEvent<WorkerOutboundMessage>) => {
          if (ev.data?.type === 'selftest-result') {
            clearTimeout(timer);
            testWorker.terminate();
            resolve({ ok: ev.data.ok, logs: ev.data.logs });
          }
        };

        testWorker.onerror = (ev: ErrorEvent) => {
          clearTimeout(timer);
          testWorker.terminate();
          resolve({
            ok: false,
            logs: [`[Worker #1] Worker ErrorEvent: ${ev.message || 'Failed to load worker script'}`],
          });
        };

        testWorker.postMessage({
          id: 'selftest',
          type: 'selftest',
          workerIndex: 1,
        });
      });

      return { ok: workerRes.ok, logs: [...logs, ...workerRes.logs] };
    } catch (err) {
      logs.push(`Worker spawn error: ${err instanceof Error ? err.message : String(err)}`);
      const mainRes = await runEssentiaSelfTestCore('MainThread Fallback');
      return { ok: mainRes.ok, logs: [...logs, ...mainRes.logs] };
    }
  }
}

export const essentiaWorkerPool = new EssentiaWorkerPool();
