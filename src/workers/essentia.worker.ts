import { ScanOptionsConfig } from '../types/audio';
import {
  analyzeMonoWithEssentia,
  formatEssentiaError,
  runEssentiaSelfTestCore,
} from '../services/essentiaCore';

export type WorkerInboundMessage =
  | {
      id: string;
      type: 'analyze';
      mono: Float32Array;
      sampleRate: number;
      fullDuration: number;
      options: ScanOptionsConfig;
    }
  | {
      id: string;
      type: 'selftest';
      workerIndex: number;
    };

export type WorkerOutboundMessage =
  | { id: string; type: 'progress'; pct: number; stage: string }
  | { id: string; type: 'log'; message: string }
  | { id: string; type: 'result'; result: Awaited<ReturnType<typeof analyzeMonoWithEssentia>> }
  | { id: string; type: 'selftest-result'; ok: boolean; logs: string[] }
  | { id: string; type: 'error'; error: string };

self.onmessage = async (event: MessageEvent<WorkerInboundMessage>) => {
  const msg = event.data;
  if (!msg) return;

  if (msg.type === 'selftest') {
    const res = await runEssentiaSelfTestCore(`Worker #${msg.workerIndex}`);
    self.postMessage({
      id: msg.id,
      type: 'selftest-result',
      ok: res.ok,
      logs: res.logs,
    } satisfies WorkerOutboundMessage);
    return;
  }

  if (msg.type === 'analyze') {
    try {
      const result = await analyzeMonoWithEssentia(
        msg.mono,
        msg.sampleRate,
        msg.fullDuration,
        msg.options,
        (pct, stage) => {
          self.postMessage({
            id: msg.id,
            type: 'progress',
            pct,
            stage,
          } satisfies WorkerOutboundMessage);
        },
        (line) => {
          self.postMessage({
            id: msg.id,
            type: 'log',
            message: line,
          } satisfies WorkerOutboundMessage);
        }
      );

      self.postMessage({
        id: msg.id,
        type: 'result',
        result,
      } satisfies WorkerOutboundMessage);
    } catch (err) {
      const formatted = formatEssentiaError(err, 'Essentia Worker');
      self.postMessage({
        id: msg.id,
        type: 'error',
        error: formatted.message,
      } satisfies WorkerOutboundMessage);
    }
  }
};
