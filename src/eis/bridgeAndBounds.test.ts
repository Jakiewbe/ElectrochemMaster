import { afterEach, describe, expect, it, vi } from 'vitest';
import { arrayMinMax, decimateTimeVoltagePath } from './arrayBounds';
import type { MatlabDrtResult } from './types';

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
}));

vi.mock('@tauri-apps/plugin-dialog', () => ({
  open: vi.fn(),
  save: vi.fn(),
}));

import { invoke } from '@tauri-apps/api/core';
import { save } from '@tauri-apps/plugin-dialog';
import { saveBlobWithNativeDialog } from '../platform/nativeFiles';
import { exportEisOriginOpju, exportPulseOriginOpju } from '../platform/originBridge';

describe('arrayBounds & large trace safety', () => {
  it('computes finite min/max on 160,000 elements without call-stack overflow', () => {
    const data = new Array<number>(160_000);
    for (let i = 0; i < data.length; i += 1) {
      data[i] = i === 500 ? Number.NaN : i === 999 ? Number.POSITIVE_INFINITY : i * 0.5 - 40_000;
    }
    const [lo, hi] = arrayMinMax(data);
    expect(lo).toBe(-40_000);
    expect(hi).toBe(159_999 * 0.5 - 40_000);
  });

  it('decimates a 60,000-point CC trace while preserving first and last samples', () => {
    const n = 60_000;
    const times = Array.from({ length: n }, (_, i) => i * 2);
    const volts = Array.from({ length: n }, (_, i) => 3.2 - (i / (n - 1)) * 1.4);
    const path = decimateTimeVoltagePath(times, volts, (tm) => tm, (v) => v * 100, 1200);
    const segments = path.split(' ');
    expect(segments.length).toBeLessThanOrEqual(1205);
    expect(segments[0]).toBe('M0.00,320.00');
    expect(segments.at(-1)).toBe(`L${((n - 1) * 2 / 60).toFixed(2)},180.00`);
  });
});

describe('saveBlobWithNativeDialog Tauri streaming & cancel contract', () => {
  const win = globalThis as unknown as { window?: Record<string, unknown> };
  const prevWindow = win.window;

  afterEach(() => {
    vi.clearAllMocks();
    if (prevWindow === undefined) {
      delete win.window;
    } else {
      win.window = prevWindow;
    }
  });

  it('returns null and writes zero bytes when the user cancels the native Save dialog', async () => {
    win.window = { __TAURI_INTERNALS__: {} };
    vi.mocked(save).mockResolvedValueOnce(null);

    const blob = new Blob([new Uint8Array([1, 2, 3, 4])]);
    const out = await saveBlobWithNativeDialog('report.xlsx', blob);

    expect(out).toBeNull();
    expect(invoke).not.toHaveBeenCalled();
  });

  it('streams multi-chunk blobs atomically via begin/append/finish commands', async () => {
    win.window = { __TAURI_INTERNALS__: {} };
    vi.mocked(save).mockResolvedValueOnce('D:\\out\\archive.pulselab');
    vi.mocked(invoke).mockImplementation(async (cmd, args) => {
      if (cmd === 'begin_atomic_file_write_cmd') return 'w-test-1';
      if (cmd === 'append_atomic_file_chunk_cmd') {
        return (args as Uint8Array).byteLength;
      }
      if (cmd === 'finish_atomic_file_write_cmd') return 'D:\\out\\archive.pulselab';
      return null;
    });

    const payload = Uint8Array.from({ length: 10_000 }, (_, i) => (i * 17 + 3) & 0xff);
    const blob = new Blob([payload]);
    const progress: Array<[number, number]> = [];
    const out = await saveBlobWithNativeDialog(
      'archive.pulselab',
      blob,
      'PulseLab',
      4096,
      (written, total) => progress.push([written, total]),
    );

    expect(out).toBe('D:\\out\\archive.pulselab');
    // begin + 3 raw chunks + finish = 5 calls
    expect(invoke).toHaveBeenCalledTimes(5);

    const calls = vi.mocked(invoke).mock.calls;
    expect(calls[0]).toEqual(['begin_atomic_file_write_cmd', { targetPath: 'D:\\out\\archive.pulselab' }]);
    expect(calls[1][0]).toBe('append_atomic_file_chunk_cmd');
    expect(calls[1][1]).toBeInstanceOf(Uint8Array);
    expect(calls[1][2]).toEqual({ headers: { 'x-write-id': 'w-test-1' } });
    expect(calls[4]).toEqual(['finish_atomic_file_write_cmd', { writeId: 'w-test-1' }]);

    const reconstructed = [calls[1][1], calls[2][1], calls[3][1]].flatMap((chunk) =>
      Array.from(chunk as Uint8Array),
    );
    expect(Uint8Array.from(reconstructed)).toEqual(payload);
    expect(progress).toEqual([
      [4096, 10_000],
      [8192, 10_000],
      [10_000, 10_000],
    ]);
  });

  it('aborts the staged temporary file when an intermediate chunk fails', async () => {
    win.window = { __TAURI_INTERNALS__: {} };
    vi.mocked(save).mockResolvedValueOnce('D:\\out\\broken.ecproject');
    vi.mocked(invoke).mockImplementation(async (cmd) => {
      if (cmd === 'begin_atomic_file_write_cmd') return 'w-test-2';
      if (cmd === 'append_atomic_file_chunk_cmd') {
        throw new Error('disk_full');
      }
      return null;
    });

    const blob = new Blob([new Uint8Array(6000)]);
    await expect(saveBlobWithNativeDialog('broken.ecproject', blob, 'Unified', 4096)).rejects.toThrow(
      'disk_full',
    );
    expect(invoke).toHaveBeenCalledWith('abort_atomic_file_write_cmd', { writeId: 'w-test-2' });
    expect(invoke).not.toHaveBeenCalledWith('finish_atomic_file_write_cmd', expect.anything());
  });

  it('matches Rust MatlabDrtResult snake_case serialization fields', () => {
    const rawFromRust: MatlabDrtResult = {
      command: '"C:\\MATLAB\\bin\\matlab.exe" -batch "run_drt"',
      return_code: 0,
      stdout: 'DRT completed',
      stderr: '',
      staging_dir: 'D:\\tmp\\staging',
      output_dir: 'D:\\tmp\\out',
      output_files: ['D:\\tmp\\out\\L_EIS_OCV_DRT.txt'],
      workbook_path: 'D:\\tmp\\out\\drt_matrix.xlsx',
      curves: [{ file_label: 'OCV', log10_tau: [-3, -2], tau_s: [1e-3, 1e-2], gamma_ohm: [1.2, 4.5] }],
    };
    expect(rawFromRust.return_code === 0).toBe(true);
    expect(rawFromRust.output_files).toHaveLength(1);
  });

  it('runs preflight_origin_export_cmd BEFORE opening the Save dialog and skips Save when Origin is missing', async () => {
    win.window = { __TAURI_INTERNALS__: {} };
    vi.mocked(invoke).mockImplementation(async (cmd) => {
      if (cmd === 'preflight_origin_export_cmd') {
        throw '未检测到本机安装的 OriginPro（需 Origin 2021 及以上版本）。';
      }
      return null;
    });

    await expect(exportPulseOriginOpju({ scope: 'gitt' }, 'Test_GITT')).rejects.toContain(
      '未检测到本机安装的 OriginPro',
    );
    expect(save).not.toHaveBeenCalled();

    await expect(exportEisOriginOpju([], [], [], 'Test_EIS')).rejects.toContain(
      '未检测到本机安装的 OriginPro',
    );
    expect(save).not.toHaveBeenCalled();
  });
});
