import { RotateCcw } from 'lucide-react';
import { fmtCrossVal, type CrossModalEisPoint } from './crossModalExport';

export interface CrossModalCoordinateTableProps {
  eisPoints: readonly CrossModalEisPoint[];
  hasFittedEis: boolean;
  hasManualOverrides: boolean;
  voltageOverrides: Record<string, string>;
  tempOverrides: Record<string, string>;
  onChangeVoltageOverride: (key: string, value: string) => void;
  onChangeTempOverride: (key: string, value: string) => void;
  onClearManualOverrides: () => void;
  onJumpToEis: () => void;
}

export function CrossModalCoordinateTable({
  eisPoints,
  hasFittedEis,
  hasManualOverrides,
  voltageOverrides,
  tempOverrides,
  onChangeVoltageOverride,
  onChangeTempOverride,
  onClearManualOverrides,
  onJumpToEis,
}: CrossModalCoordinateTableProps) {
  return (
    <div className="ecm-section-box">
      <div className="ecm-section-head" style={{ flexWrap: 'wrap' }}>
        <strong>EIS 谱图电位 E(V) 与温度 T(°C) 坐标映射表</strong>
        <div className="ecm-row-gap">
          {hasManualOverrides && (
            <button type="button" className="ecm-chip-btn" onClick={onClearManualOverrides}>
              <span aria-hidden="true" style={{ width: 24, height: 24, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}>
                <RotateCcw size={18} strokeWidth={1.5} />
              </span>
              清空手动覆盖
            </button>
          )}
          {eisPoints.length > 0 && !hasFittedEis && (
            <button type="button" className="ecm-chip-btn is-active" onClick={onJumpToEis}>
              前往执行批量拟合
            </button>
          )}
        </div>
      </div>
      {eisPoints.length === 0 ? (
        <p className="ecm-diag-note">尚未加载 EIS 谱图。</p>
      ) : (
        <div className="ecm-table-scroll">
          <table className="ecm-data-table">
            <thead>
              <tr>
                <th className="is-num">#</th>
                <th>文件名</th>
                <th>电位 E / V</th>
                <th>温度 T / °C</th>
                <th className="is-num">Rs / Ω</th>
                <th className="is-num">Rsei / Ω</th>
                <th className="is-num">Rct / Ω</th>
              </tr>
            </thead>
            <tbody>
              {eisPoints.map((p) => (
                <tr key={p.key}>
                  <td className="is-num">{p.idx + 1}</td>
                  <td title={p.fileName}>
                    <span>{p.shortLabel}</span>
                    {p.isDirty && (
                      <span
                        className="ecm-mini-pill is-warn"
                        style={{ marginLeft: 8 }}
                        title="谱图拟合条件已变更，建议回 EIS 重新拟合"
                      >
                        参数待重算
                      </span>
                    )}
                  </td>
                  <td>
                    <input
                      type="text"
                      className="ecm-inline-input"
                      style={{ width: 56 }}
                      placeholder={p.voltageV !== null ? String(p.voltageV) : '电压'}
                      value={
                        voltageOverrides[p.key] ?? (p.voltageV !== null ? String(p.voltageV) : '')
                      }
                      onChange={(e) => onChangeVoltageOverride(p.key, e.target.value)}
                    />
                  </td>
                  <td>
                    <input
                      type="text"
                      className="ecm-inline-input"
                      style={{ width: 56 }}
                      placeholder={p.temperatureC !== null ? String(p.temperatureC) : '温度'}
                      value={
                        tempOverrides[p.key] ??
                        (p.temperatureC !== null ? String(p.temperatureC) : '')
                      }
                      onChange={(e) => onChangeTempOverride(p.key, e.target.value)}
                    />
                  </td>
                  <td className="is-num">{fmtCrossVal(p.fit?.parameters.Rs, 4)}</td>
                  <td className="is-num">{fmtCrossVal(p.fit?.parameters.Rsei, 4)}</td>
                  <td className="is-num">{fmtCrossVal(p.fit?.parameters.Rct, 4)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
