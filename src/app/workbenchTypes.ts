export type MainModule = 'eis' | 'pulse' | 'cc' | 'kinetics' | 'cross';

export interface NotifyOptions {
  actionLabel?: string;
  onAction?: () => void;
  durationMs?: number;
}
