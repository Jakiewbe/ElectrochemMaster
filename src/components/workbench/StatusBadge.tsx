import { memo } from 'react';
import { AlertCircle, CheckCircle2, CircleSlash2, Clock3 } from 'lucide-react';
import type { CalculationState, QcStatus } from '../../science/contracts';

type StatusBadgeProps = {
  kind: 'calculation' | 'qc' | 'applicability' | 'approval';
  value:
    | CalculationState
    | QcStatus
    | 'supported'
    | 'limited'
    | 'unsupported'
    | 'provisional'
    | 'independent-qualified'
    | 'not-qualified'
    | 'included'
    | 'included_with_warnings'
    | 'excluded'
    | 'infeasible'
    | 'compatible'
    | 'post_protocol_cutoff'
    | 'excluded_cutoff_early'
    | 'incomplete_pulse'
    | 'insufficient_rest'
    | null;
};

const labels: Record<string, string> = {
  computed: '已计算',
  not_computable: '不可计算',
  not_requested: '未请求',
  valid: '通过',
  review: '需复核',
  rejected: '拒绝',
  supported: '适用性支持',
  limited: '模型受限',
  unsupported: '不支持',
  provisional: '经验协议口径',
  'independent-qualified': '独立逐行校验',
  'not-qualified': '未独立校验',
  included: '纳入主比较',
  included_with_warnings: '纳入但有警告',
  excluded: '不纳入主比较',
  infeasible: '不可计算',
  compatible: '协议匹配',
  excluded_cutoff_early: '1.5 V 早停',
  post_protocol_cutoff: '协议截止后数据',
  incomplete_pulse: '脉冲不完整',
  insufficient_rest: '静置不足',
  none: '无结果',
};

function toneFor(value: StatusBadgeProps['value']) {
  if (value === 'valid' || value === 'supported' || value === 'computed' || value === 'independent-qualified' || value === 'included' || value === 'compatible') return 'positive';
  if (value === 'review' || value === 'limited' || value === 'provisional' || value === 'included_with_warnings') return 'caution';
  if (value === 'rejected' || value === 'unsupported' || value === 'not_computable' || value === 'excluded' || value === 'infeasible' || value === 'excluded_cutoff_early' || value === 'post_protocol_cutoff' || value === 'incomplete_pulse' || value === 'insufficient_rest') return 'negative';
  return 'neutral';
}

function Icon({ value }: Pick<StatusBadgeProps, 'value'>) {
  const iconStyle = { width: 12, height: 12, flexShrink: 0 };
  if (value === 'valid' || value === 'supported' || value === 'computed' || value === 'independent-qualified' || value === 'included' || value === 'compatible') {
    return <CheckCircle2 aria-hidden="true" size={12} style={iconStyle} />;
  }
  if (value === 'review' || value === 'limited' || value === 'provisional' || value === 'included_with_warnings') {
    return <Clock3 aria-hidden="true" size={12} style={iconStyle} />;
  }
  if (value === 'rejected' || value === 'unsupported' || value === 'not_computable' || value === 'excluded' || value === 'infeasible' || value === 'excluded_cutoff_early' || value === 'post_protocol_cutoff' || value === 'incomplete_pulse' || value === 'insufficient_rest') {
    return <AlertCircle aria-hidden="true" size={12} style={iconStyle} />;
  }
  return <CircleSlash2 aria-hidden="true" size={12} style={iconStyle} />;
}

export const StatusBadge = memo(function StatusBadge({ kind, value }: StatusBadgeProps) {
  const normalized = value ?? 'none';
  const tone = toneFor(value);
  return (
    <span
      className={`status-badge product-state product-state--${tone} status-badge--${tone}`}
      data-kind={kind}
      style={{ gap: '5px', fontFamily: 'var(--ecm-font-sans, var(--sans))' }}
    >
      <Icon value={value} />
      <span>{labels[normalized] ?? normalized}</span>
    </span>
  );
});
