import { saveBlobWithNativeDialog } from '../platform/nativeFiles';
import type { CCCurve, SpectrumData } from './types';

export interface ExtractedSpectrumCoords {
  shortLabel: string;
  sampleId: string;
  hasExplicitSampleId: boolean;
  voltageV: number | null;
  timeMin: number | null;
  temperatureC: number | null;
}

/**
 * Splits a filename stem on whitespace, underscores, and word-separator hyphens
 * while keeping leading minus signs intact on negative potentials/temperatures
 * (e.g. `Zn_S01_EIS_-0.05V` or `Zn--0.05V`).
 */
function tokenizeMetadataStem(stem: string): string[] {
  return stem
    .split(/[_\s]+/)
    .flatMap((chunk) => chunk.split(/(?<=[a-zA-Z0-9])-(?=[a-zA-Z0-9]|-)/))
    .filter(Boolean);
}

/**
 * Extract sample ID, potential (V), elapsed time (min), and temperature (°C)
 * from common electrochemistry file naming conventions, e.g.:
 * - `L_S01_EIS_4p20V.bin` -> sampleId="S01", voltageV=4.20
 * - `Zn_S01_EIS_-0.05V.bin` -> sampleId="S01", voltageV=-0.05
 * - `CFx_S02_EIS_T120M.txt` -> sampleId="S02", timeMin=120
 * - `NCM_25degC_3.85V.csv` -> temperatureC=25, voltageV=3.85
 */
export function extractSpectrumCoords(filePath: string): ExtractedSpectrumCoords {
  const fileName = filePath.replace(/^.*[\\/]/, '');
  const stem = fileName.replace(/\.[^.]+$/, '');
  const tokens = tokenizeMetadataStem(stem);

  let voltageV: number | null = null;
  let timeMin: number | null = null;
  let temperatureC: number | null = null;
  let sampleId = tokens[0] ?? stem;

  // Sample token like S01, S02, Cell1, C1
  const sampleTok = tokens.find((t) => /^(?:S\d+|Cell\d+|C\d+)$/i.test(t));
  if (sampleTok) {
    sampleId = sampleTok.toUpperCase();
  }

  for (const tok of tokens) {
    // Voltage: 4p00V, 3p65V, 4.20V, -0.05V, -0p05V
    const vm = /^(-?\d+(?:[p.]\d+)?)V$/i.exec(tok);
    if (vm && voltageV === null) {
      const parsed = Number(vm[1].replace(/p/i, '.'));
      if (Number.isFinite(parsed) && parsed >= -5 && parsed <= 10) {
        voltageV = parsed;
        continue;
      }
    }

    // Time: T20M, T100M, 50min, 2.5h
    const tm = /^T?(\d+(?:[p.]\d+)?)(M|MIN|H|HR|S)$/i.exec(tok);
    if (tm && timeMin === null) {
      const raw = Number(tm[1].replace(/p/i, '.'));
      const unit = tm[2].toUpperCase();
      if (Number.isFinite(raw)) {
        timeMin = unit.startsWith('H') ? raw * 60 : unit === 'S' ? raw / 60 : raw;
        continue;
      }
    }

    // Temperature: 25C, -10C, 25degC
    const cm = /^(-?\d+(?:\.\d+)?)(?:deg)?C$/i.exec(tok);
    if (cm && temperatureC === null) {
      const parsed = Number(cm[1]);
      if (Number.isFinite(parsed) && parsed >= -80 && parsed <= 150) {
        temperatureC = parsed;
      }
    }
  }

  const lastTok = tokens[tokens.length - 1] ?? stem;
  const shortLabel =
    voltageV !== null
      ? `${voltageV.toFixed(2)}V`
      : timeMin !== null
        ? `${Number(timeMin.toFixed(1))}m`
        : lastTok;

  return {
    shortLabel,
    sampleId,
    hasExplicitSampleId: sampleTok !== undefined,
    voltageV,
    timeMin,
    temperatureC,
  };
}

// Complex arithmetic helpers for exact synthetic EIS demo generation
function cAdd(a: [number, number], b: [number, number]): [number, number] {
  return [a[0] + b[0], a[1] + b[1]];
}
function cRecip([re, im]: [number, number]): [number, number] {
  const d = re * re + im * im || 1e-30;
  return [re / d, -im / d];
}
function cDiv(a: [number, number], b: [number, number]): [number, number] {
  const r = cRecip(b);
  return [a[0] * r[0] - a[1] * r[1], a[0] * r[1] + a[1] * r[0]];
}
function zCpe(omega: number, q: number, n: number): [number, number] {
  const mag = q * Math.pow(omega, n);
  const angle = (n * Math.PI) / 2;
  return cRecip([mag * Math.cos(angle), mag * Math.sin(angle)]);
}
function zWo(omega: number, woR: number, woT: number, woP: number): [number, number] {
  // High/mid frequency asymptotic + finite-length transition
  const magX = Math.pow(omega * woT, woP);
  const angX = (woP * Math.PI) / 2;
  const xr = magX * Math.cos(angX);
  const xi = magX * Math.sin(angX);
  if (magX > 12) {
    return cDiv([woR, 0], [xr, xi]);
  }
  const sinh2r = Math.sinh(2 * xr);
  const sin2i = Math.sin(2 * xi);
  const denomTanh = Math.cosh(2 * xr) + Math.cos(2 * xi) || 1e-30;
  const tr = sinh2r / denomTanh;
  const ti = sin2i / denomTanh;
  const xTanh: [number, number] = [xr * tr - xi * ti, xr * ti + xi * tr];
  return cDiv([woR, 0], xTanh);
}

/**
 * Generate a realistic 5-stage Operando EIS sequence (`S01`: 3.10V -> 2.30V)
 * and matching 4-segment CC discharge curve for instant interactive exploration.
 */
export function buildOperandoDemoBundle(): {
  spectra: SpectrumData[];
  ccCurves: CCCurve[];
} {
  const stages = [
    { v: '3p10V', rs: 4.2, rsei: 8.5, q1: 1.2e-5, n1: 0.91, rct: 62.0, q2: 2.2e-4, n2: 0.84, wor: 18, wot: 0.35 },
    { v: '2p90V', rs: 4.4, rsei: 10.2, q1: 1.3e-5, n1: 0.90, rct: 45.0, q2: 2.5e-4, n2: 0.85, wor: 16, wot: 0.32 },
    { v: '2p70V', rs: 4.6, rsei: 11.8, q1: 1.4e-5, n1: 0.89, rct: 31.5, q2: 2.8e-4, n2: 0.86, wor: 15, wot: 0.30 },
    { v: '2p50V', rs: 4.9, rsei: 13.4, q1: 1.4e-5, n1: 0.89, rct: 28.0, q2: 3.1e-4, n2: 0.86, wor: 17, wot: 0.34 },
    { v: '2p30V', rs: 5.3, rsei: 15.6, q1: 1.5e-5, n1: 0.88, rct: 39.0, q2: 3.4e-4, n2: 0.84, wor: 22, wot: 0.42 },
  ];

  const freqs: number[] = [];
  for (let i = 0; i < 46; i++) {
    freqs.push(Math.pow(10, 5 - i * 0.15)); // 100 kHz down to ~0.018 Hz
  }

  const spectra: SpectrumData[] = stages.map((st, idx) => {
    const z_real_ohm: number[] = [];
    const z_imag_ohm: number[] = [];
    const z_mod_ohm: number[] = [];
    const phase_deg: number[] = [];

    for (const f of freqs) {
      const w = 2 * Math.PI * f;
      const zc1 = zCpe(w, st.q1, st.n1);
      const arc1 = cRecip(cAdd(cRecip([st.rsei, 0]), cRecip(zc1)));
      const zc2 = zCpe(w, st.q2, st.n2);
      const branch2 = cAdd([st.rct, 0], zWo(w, st.wor, st.wot, 0.5));
      const arc2 = cRecip(cAdd(cRecip(zc2), cRecip(branch2)));
      const tot = cAdd([st.rs, 0], cAdd(arc1, arc2));
      z_real_ohm.push(tot[0]);
      z_imag_ohm.push(tot[1]);
      z_mod_ohm.push(Math.hypot(tot[0], tot[1]));
      phase_deg.push((Math.atan2(tot[1], tot[0]) * 180) / Math.PI);
    }

    return {
      metadata: {
        file_path: `Demo_S01_EIS_${st.v}.txt`,
        technique: 'A.C. Impedance',
        instrument_model: 'CHI660F (Demo)',
        acquired_at: `2026-11-18T10:0${idx}:00`,
        note: 'Operando CFx/Li demo spectrum',
        header: {},
        source_format: 'txt',
      },
      freq_hz: freqs,
      z_real_ohm,
      z_imag_ohm,
      z_mod_ohm,
      phase_deg,
    };
  });

  // Build matching 4-segment CC discharge curve (3.10 -> 2.90 -> 2.70 -> 2.50 -> 2.30 V)
  const segTargets = [
    { vStart: 3.10, vEnd: 2.90, name: 'Demo_S01_CC_2p90V.bin', target: 2.9 },
    { vStart: 2.90, vEnd: 2.70, name: 'Demo_S01_CC_2p70V.bin', target: 2.7 },
    { vStart: 2.70, vEnd: 2.50, name: 'Demo_S01_CC_2p50V.bin', target: 2.5 },
    { vStart: 2.50, vEnd: 2.30, name: 'Demo_S01_CC_2p30V.bin', target: 2.3 },
  ];

  const total_time_s: number[] = [];
  const segment_time_s: number[] = [];
  const voltage_v: number[] = [];
  const segment_index: number[] = [];
  const source_file: string[] = [];
  let offset = 0;

  const segments = segTargets.map((sg, sIdx) => {
    const pts = 60;
    const dt = 15; // 15s per point -> 15 min per segment
    const vArr: number[] = [];
    for (let i = 0; i < pts; i++) {
      const frac = i / (pts - 1);
      // Slight initial polarization dip + smooth plateau curve
      const dip = 0.018 * (1 - Math.exp(-frac * 7));
      const v = sg.vStart - dip + (sg.vEnd - (sg.vStart - dip)) * Math.pow(frac, 0.92);
      vArr.push(v);
      const t = i * dt;
      total_time_s.push(offset + t);
      segment_time_s.push(t);
      voltage_v.push(v);
      segment_index.push(sIdx + 1);
      source_file.push(sg.name);
    }
    offset += pts * dt;
    return {
      source_path: sg.name,
      source_name: sg.name,
      sample_id: 'S01',
      target_voltage_v: sg.target,
      mode: 'discharge',
      sample_interval_s: dt,
      voltage_v: vArr,
      current_sign_raw: 1,
      sequence_key: null,
    };
  });

  const ccCurves: CCCurve[] = [
    {
      sample_id: 'S01',
      mode: 'discharge',
      segments,
      total_time_s,
      segment_time_s,
      voltage_v,
      segment_index,
      source_file,
    },
  ];

  return { spectra, ccCurves };
}

/**
 * Serialize a live `<svg>` element into a standalone dark-backed vector SVG file
 * ready for Illustrator, Inkscape, or Origin.
 */
export interface ChartExportOptions {
  /** 'dark' keeps workbench dark theme; 'light' produces white-background publication style. */
  theme?: 'dark' | 'light';
  /** 'svg' vector file or rasterized high-DPI 'png'. */
  format?: 'svg' | 'png';
  /** Copy 300 DPI PNG directly to system clipboard instead of opening Save dialog. */
  copyToClipboard?: boolean;
  /** Rasterization scale factor for PNG / Clipboard (default 3.125 ≈ 300 DPI). */
  dpiScale?: number;
}

function applyLightPublicationTheme(clone: SVGSVGElement): void {
  const allElements = Array.from(clone.querySelectorAll('*'));
  for (const el of allElements) {
    const stroke = el.getAttribute('stroke');
    if (stroke) {
      const s = stroke.replace(/\s+/g, '').toLowerCase();
      if (s === '#293445') {
        el.setAttribute('stroke', '#1E293B');
        el.setAttribute('stroke-width', '1.25');
      } else if (s.startsWith('rgba(255,255,255,')) {
        el.setAttribute('stroke', 'rgba(15,23,42,0.11)');
      } else if (s === '#0c0f14' || s === '#0b0e13') {
        el.setAttribute('stroke', '#FFFFFF');
      } else if (s === '#6cd4e2' || s === '#8ce4f0') {
        el.setAttribute('stroke', '#0284C7');
      }
    }
    const fill = el.getAttribute('fill');
    if (fill) {
      const f = fill.replace(/\s+/g, '').toLowerCase();
      if (f === '#6cd4e2' || f === '#8ce4f0') {
        el.setAttribute('fill', '#0284C7');
      } else if (f === '#6f8096' || f === '#8a99ad' || f === '#c6d2e1' || f === '#e6ecf2') {
        el.setAttribute('fill', '#1E293B');
      } else if (f === '#151c27' || f === '#121720') {
        el.setAttribute('fill', '#F8FAFC');
      }
    }
  }
}

async function rasterizeSvgToPngBlob(
  svgXml: string,
  width: number,
  height: number,
  dpiScale: number,
  bgColor: string,
): Promise<Blob> {
  const svgBlob = new Blob([svgXml], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(svgBlob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error('SVG 光栅化渲染失败'));
      image.src = url;
    });
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(width * dpiScale);
    canvas.height = Math.round(height * dpiScale);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('无法初始化 2D Canvas 上下文');
    ctx.fillStyle = bgColor;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const pngBlob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob((b) => resolve(b), 'image/png'),
    );
    if (!pngBlob) throw new Error('PNG 编码失败');
    return pngBlob;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * Serialize a live `<svg>` element into a standalone dark-backed or publication white-backed
 * SVG / 300-DPI PNG file, or copy a 300-DPI PNG directly to the system clipboard.
 */
export async function exportSvgChart(
  svgEl: SVGSVGElement | null,
  suggestedStem: string,
  options: ChartExportOptions = {},
): Promise<string | null> {
  if (!svgEl) return null;
  const theme = options.theme ?? 'dark';
  const format = options.format ?? 'svg';
  const dpiScale = options.dpiScale ?? 3.125;

  const clone = svgEl.cloneNode(true) as SVGSVGElement;
  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');

  if (theme === 'light') {
    applyLightPublicationTheme(clone);
  }

  const styleEl = document.createElementNS('http://www.w3.org/2000/svg', 'style');
  styleEl.textContent =
    theme === 'light'
      ? `
    text { font-family: "Arial", "Microsoft YaHei UI", sans-serif; }
    .ecm-axis-tick { fill: #1e293b; font-family: "Arial", "Microsoft YaHei UI", sans-serif; font-size: 11px; }
    .ecm-axis-label { fill: #0F172A; font-family: "Arial", "Microsoft YaHei UI", sans-serif; font-size: 12px; font-weight: 700; }
  `
      : `
    text { font-family: "Arial", "Microsoft YaHei UI", sans-serif; }
    .ecm-axis-tick { fill: #9fb0c4; font-family: "Arial", "Microsoft YaHei UI", sans-serif; font-size: 11px; }
    .ecm-axis-label { fill: #d6e1ec; font-family: "Arial", "Microsoft YaHei UI", sans-serif; font-size: 12px; font-weight: 700; }
  `;
  clone.insertBefore(styleEl, clone.firstChild);

  const vb = clone.getAttribute('viewBox')?.split(/\s+/).map(Number);
  const width = vb && vb.length === 4 && vb[2] > 0 ? vb[2] : 640;
  const height = vb && vb.length === 4 && vb[3] > 0 ? vb[3] : 380;
  const bgColor = theme === 'light' ? '#FFFFFF' : '#121720';

  if (vb && vb.length === 4) {
    clone.setAttribute('width', String(vb[2]));
    clone.setAttribute('height', String(vb[3]));
    const bg = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    bg.setAttribute('x', String(vb[0]));
    bg.setAttribute('y', String(vb[1]));
    bg.setAttribute('width', String(vb[2]));
    bg.setAttribute('height', String(vb[3]));
    bg.setAttribute('fill', bgColor);
    bg.setAttribute('rx', theme === 'light' ? '0' : '6');
    clone.insertBefore(bg, styleEl.nextSibling);
  }

  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n${new XMLSerializer().serializeToString(clone)}`;

  if (options.copyToClipboard) {
    const pngBlob = await rasterizeSvgToPngBlob(xml, width, height, dpiScale, bgColor);
    if (
      typeof navigator !== 'undefined' &&
      navigator.clipboard?.write &&
      typeof ClipboardItem !== 'undefined'
    ) {
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': pngBlob })]);
      return '已复制 300 DPI 高清图像至剪贴板';
    }
    const saved = await saveBlobWithNativeDialog(
      `${suggestedStem}_${theme}_300dpi.png`,
      pngBlob,
      'PNG Image',
    );
    return saved;
  }

  if (format === 'png') {
    const pngBlob = await rasterizeSvgToPngBlob(xml, width, height, dpiScale, bgColor);
    const suffix = theme === 'light' ? '_pub_300dpi' : '_dark_300dpi';
    return saveBlobWithNativeDialog(`${suggestedStem}${suffix}.png`, pngBlob, 'PNG Image');
  }

  const blob = new Blob([xml], { type: 'image/svg+xml;charset=utf-8' });
  const suffix = theme === 'light' ? '_pub' : '';
  return saveBlobWithNativeDialog(`${suggestedStem}${suffix}.svg`, blob, 'SVG Vector Image');
}
