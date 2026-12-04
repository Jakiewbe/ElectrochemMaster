import { useRef } from 'react';
import {
  Activity, BatteryCharging, FlaskConical, FolderOpen, GitCompareArrows,
  Layers, Monitor, Moon, PanelLeftClose, PanelLeftOpen, Save, Sun, Waves,
} from 'lucide-react';
import type { MainModule } from '../app/workbenchTypes';
import { SlidingIndicator, useSlidingIndicator } from '../components/ui/motionPrimitives';
import type { PlotSurfaceMode, ThemeMode } from '../theme';

export interface NavigationRailProps {
  activeModule: MainModule;
  isRailCollapsed: boolean;
  themeMode: ThemeMode;
  plotSurface: PlotSurfaceMode;
  plotSurfacePinned: boolean;
  eisCount: number;
  pulseCount: number;
  ccCount: number;
  kineticsCount?: number;
  readyModalCount: number;
  isSavingProject: boolean;
  hasAnyWorkbenchData: boolean;
  onSwitchModule: (next: MainModule) => void;
  onToggleRailCollapsed: () => void;
  onSelectThemeMode: (mode: ThemeMode, unpinPlotSurface?: boolean) => void;
  onCycleThemeMode: () => void;
  onTogglePlotSurface: () => void;
  onUnpinPlotSurface: () => void;
  onOpenProject: () => void;
  onSaveProject: () => void;
}

export function NavigationRail({
  activeModule,
  isRailCollapsed,
  themeMode,
  plotSurface,
  plotSurfacePinned,
  eisCount, pulseCount, ccCount, kineticsCount = 0, readyModalCount,
  isSavingProject, hasAnyWorkbenchData, onSwitchModule, onToggleRailCollapsed,
  onSelectThemeMode, onCycleThemeMode, onTogglePlotSurface, onUnpinPlotSurface,
  onOpenProject, onSaveProject,
}: NavigationRailProps) {
  const railNavRef = useRef<HTMLDivElement | null>(null);
  const themeSwitchRef = useRef<HTMLDivElement | null>(null);

  const railIndicator = useSlidingIndicator(railNavRef, activeModule, [
    isRailCollapsed, eisCount, pulseCount, ccCount, kineticsCount,
  ]);
  const themeIndicator = useSlidingIndicator(themeSwitchRef, themeMode, [isRailCollapsed]);

  return (
    <nav className={`ecm-rail ${isRailCollapsed ? 'is-collapsed' : ''}`} aria-label="电化学工作台主导航">
      <div className="ecm-rail__header">
        <button
          type="button"
          className="ecm-rail__brand"
          onClick={() => onSwitchModule('eis')}
          title="ElectrochemMaster (Ctrl+1)"
        >
          <span className="ecm-rail__logo">
            <Layers size={18} strokeWidth={1.5} />
          </span>
          <span className="ecm-rail__brand-copy">
            <strong>ElectrochemMaster</strong>
          </span>
        </button>
        <button
          type="button"
          className="ecm-rail__collapse-btn"
          onClick={onToggleRailCollapsed}
          title={isRailCollapsed ? '展开左侧主导航栏 (Ctrl+B)' : '收起左侧主导航栏 (Ctrl+B)'}
          aria-label={isRailCollapsed ? '展开主导航栏' : '收起主导航栏'}
          aria-expanded={!isRailCollapsed}
        >
          <i className="ecm-icon-box" aria-hidden="true">
            {isRailCollapsed ? <PanelLeftOpen size={18} strokeWidth={1.5} /> : <PanelLeftClose size={18} strokeWidth={1.5} />}
          </i>
        </button>
      </div>

      <div className="ecm-rail__group ecm-has-sliding-pill" ref={railNavRef}>
        <SlidingIndicator metrics={railIndicator} className="ecm-sliding-pill--rail" />
        <span className="ecm-rail__section-title">实验工作台</span>
        <button
          type="button"
          data-tab-key="eis"
          className={`ecm-rail__item ${activeModule === 'eis' ? 'is-active' : ''}`}
          onClick={() => onSwitchModule('eis')}
          aria-label="交流阻抗 EIS / DRT"
          aria-current={activeModule === 'eis' ? 'page' : undefined}
          title="交流阻抗 EIS / DRT (Ctrl+1)"
        >
          <i className="ecm-icon-box" aria-hidden="true"><Waves size={18} strokeWidth={1.5} /></i>
          <span>交流阻抗 EIS / DRT</span>
          {eisCount > 0 && <b className="ecm-rail__badge">{eisCount}</b>}
        </button>

        <button
          type="button"
          data-tab-key="pulse"
          className={`ecm-rail__item ${activeModule === 'pulse' ? 'is-active' : ''}`}
          onClick={() => onSwitchModule('pulse')}
          aria-label="脉冲动力学 GITT / DCR"
          aria-current={activeModule === 'pulse' ? 'page' : undefined}
          title="脉冲动力学 GITT / DCR (Ctrl+2)"
        >
          <i className="ecm-icon-box" aria-hidden="true"><Activity size={18} strokeWidth={1.5} /></i>
          <span>脉冲动力学 GITT / DCR</span>
          {pulseCount > 0 && <b className="ecm-rail__badge">{pulseCount}</b>}
        </button>

        <button
          type="button"
          data-tab-key="cc"
          className={`ecm-rail__item ${activeModule === 'cc' ? 'is-active' : ''}`}
          onClick={() => onSwitchModule('cc')}
          aria-label="恒流充放电拼接 CC"
          aria-current={activeModule === 'cc' ? 'page' : undefined}
          title="恒流充放电拼接 CC (Ctrl+3)"
        >
          <i className="ecm-icon-box" aria-hidden="true"><BatteryCharging size={18} strokeWidth={1.5} /></i>
          <span>恒流充放电拼接 CC</span>
          {ccCount > 0 && <b className="ecm-rail__badge">{ccCount}</b>}
        </button>

        <button
          type="button"
          data-tab-key="kinetics"
          className={`ecm-rail__item ${activeModule === 'kinetics' ? 'is-active' : ''}`}
          onClick={() => onSwitchModule('kinetics')}
          aria-label="循环与伏安动力学"
          aria-current={activeModule === 'kinetics' ? 'page' : undefined}
          title="循环充放电 / 多扫速 CV / 迁移数 t+ / 平面 PITT (Ctrl+4)"
        >
          <i className="ecm-icon-box" aria-hidden="true"><FlaskConical size={18} strokeWidth={1.5} /></i>
          <span>循环与伏安动力学</span>
          {kineticsCount > 0 && <b className="ecm-rail__badge">{kineticsCount}</b>}
        </button>

        <span className="ecm-rail__section-title" style={{ marginTop: 12 }}>
          多模态联动
        </span>
        <button
          type="button"
          data-tab-key="cross"
          className={`ecm-rail__item ${activeModule === 'cross' ? 'is-active' : ''}`}
          onClick={() => onSwitchModule('cross')}
          aria-label="跨表征动力学联合"
          aria-current={activeModule === 'cross' ? 'page' : undefined}
          title="跨表征动力学联合 (Ctrl+5)"
        >
          <i className="ecm-icon-box" aria-hidden="true"><GitCompareArrows size={18} strokeWidth={1.5} /></i>
          <span>跨表征动力学联合</span>
          {readyModalCount > 0 && (
            <b className="ecm-rail__badge" title={`已就绪 ${readyModalCount}/4 类实验模态`}>
              {readyModalCount}/4
            </b>
          )}
        </button>
      </div>

      <div className="ecm-rail__footer">
        <div
          className="ecm-theme-switch ecm-has-sliding-pill"
          ref={themeSwitchRef}
          role="group"
          aria-label="界面外观模式"
        >
          <SlidingIndicator metrics={themeIndicator} />
          <button
            type="button"
            data-tab-key="system"
            className={themeMode === 'system' ? 'is-active' : ''}
            onClick={() => onSelectThemeMode('system', true)}
            aria-pressed={themeMode === 'system'}
            title="外观与图谱底色跟随系统"
          >
            <Monitor size={14} strokeWidth={1.5} />
            自动
          </button>
          <button
            type="button"
            data-tab-key="light"
            className={themeMode === 'light' ? 'is-active' : ''}
            onClick={() => onSelectThemeMode('light')}
            aria-pressed={themeMode === 'light'}
            title="切换浅色实验纸面外观"
          >
            <Sun size={14} strokeWidth={1.5} />
            浅色
          </button>
          <button
            type="button"
            data-tab-key="dark"
            className={themeMode === 'dark' ? 'is-active' : ''}
            onClick={() => onSelectThemeMode('dark')}
            aria-pressed={themeMode === 'dark'}
            title="切换深色仪器外观"
          >
            <Moon size={14} strokeWidth={1.5} />
            深色
          </button>
        </div>

        {isRailCollapsed && (
          <button
            type="button"
            className="ecm-btn ecm-btn--ghost ecm-theme-cycle-btn"
            onClick={onCycleThemeMode}
            aria-label={`界面外观：${themeMode === 'system' ? '跟随系统' : themeMode === 'light' ? '浅色' : '深色'}`}
            title={`外观模式：${themeMode === 'system' ? '跟随系统' : themeMode === 'light' ? '浅色' : '深色'}（点击切换）`}
          >
            <i className="ecm-icon-box" aria-hidden="true">
              {themeMode === 'system' ? (
                <Monitor size={18} strokeWidth={1.5} />
              ) : themeMode === 'light' ? (
                <Sun size={18} strokeWidth={1.5} />
              ) : (
                <Moon size={18} strokeWidth={1.5} />
              )}
            </i>
          </button>
        )}

        <button
          type="button"
          className="ecm-btn ecm-btn--ghost"
          onClick={onTogglePlotSurface}
          aria-pressed={plotSurface === 'paper'}
          aria-label={plotSurface === 'paper' ? '图谱底色：白底论文' : '图谱底色：深色仪器'}
          title={
            plotSurface === 'instrument'
              ? '图谱底色：深色仪器（点击切换白底论文预览；点击外观「自动」恢复跟随）'
              : '图谱底色：白底论文（点击切换深色仪器；点击外观「自动」恢复跟随）'
          }
        >
          <i className="ecm-icon-box" aria-hidden="true">
            {plotSurface === 'paper' ? (
              <Sun size={18} strokeWidth={1.5} />
            ) : (
              <Moon size={18} strokeWidth={1.5} />
            )}
          </i>
          <span>
            {plotSurface === 'paper' ? '图谱：白底论文' : '图谱：深色仪器'}
            {plotSurfacePinned ? ' (固定)' : ''}
          </span>
        </button>
        {plotSurfacePinned && !isRailCollapsed && (
          <button
            type="button"
            className="ecm-chip-btn"
            style={{ justifyContent: 'center' }}
            onClick={onUnpinPlotSurface}
            title="解除固定，恢复图谱底色自动跟随浅色/深色外观"
          >
            恢复图谱随外观联动
          </button>
        )}

        <button
          type="button"
          className="ecm-btn ecm-btn--ghost"
          onClick={onOpenProject}
          aria-label="打开工程"
          title="打开已保存的 .ecproject / .pulselab / .gittdcr 工程"
        >
          <i className="ecm-icon-box" aria-hidden="true">
            <FolderOpen size={18} strokeWidth={1.5} />
          </i>
          <span>打开工程</span>
        </button>

        <button
          type="button"
          className="ecm-btn ecm-btn--ghost"
          onClick={onSaveProject}
          disabled={isSavingProject || !hasAnyWorkbenchData}
          aria-label={isSavingProject ? '保存中…' : '保存工程'}
          title={
            !hasAnyWorkbenchData
              ? '请先在任意工作台导入实验数据后再保存工程'
              : '保存全工作台工程为 .ecproject (Ctrl+S)'
          }
        >
          <i className="ecm-icon-box" aria-hidden="true">
            <Save size={18} strokeWidth={1.5} />
          </i>
          <span>{isSavingProject ? '保存中…' : '保存工程'}</span>
        </button>

        <div className="ecm-rail__meta">
          <span>离线本地计算 · 各模块独立导出</span>
        </div>
      </div>
    </nav>
  );
}
