export type CallKind = 'api' | 'opencli' | 'larkcli';
export function countCall(kind: CallKind): void;
export function callStatsEnv(): Record<string, string>;
export function withCallStats<T>(
  database: string,
  runId: string,
  action: () => Promise<T>,
): Promise<T>;
export function useWorkerCallStats(): void;
