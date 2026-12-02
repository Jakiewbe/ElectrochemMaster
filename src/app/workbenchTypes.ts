export type MainModule = 'eis' | 'pulse' | 'cc' | 'cross';

export interface NotifyOptions {
  actionLabel?: string;
  onAction?: () => void;
  durationMs?: number;
}
