import { BlobReader, TextWriter, Uint8ArrayWriter, ZipReader } from '@zip.js/zip.js';
import { describe, expect, it, vi } from 'vitest';
import { createXlsxWorkbook } from './xlsx';

describe('safe XLSX export', () => {
  it('does not depend on Response.blob when the WebView stream collector cancels without a reason', async () => {
    const collect = vi.spyOn(Response.prototype, 'blob').mockImplementation(function (this: Response) {
      const reader = this.body!.getReader();
      return (async () => {
        await reader.read();
        await reader.read();
        await reader.cancel();
        throw undefined;
      })();
    });
    let blob: Blob;
    try {
      blob = await createXlsxWorkbook([{ name: '数据', columns: ['x', 'y'], rows: [{ x: 1, y: 2.5 }] }]);
      expect(collect).not.toHaveBeenCalled();
    } finally {
      collect.mockRestore();
    }
    const reader = new ZipReader(new BlobReader(blob), { useWebWorkers: false });
    try {
      const entry = (await reader.getEntries()).find((item) => item.filename === 'xl/worksheets/sheet1.xml');
      if (!entry || entry.directory) throw new Error('missing_worksheet');
      const bytes = await entry.getData(new Uint8ArrayWriter(), { checkSignature: true });
      expect(new TextDecoder().decode(bytes)).toContain('<v>2.5</v>');
    } finally {
      await reader.close();
    }
  });

  it('writes a minimal OpenXML workbook with inline strings and numeric cells', async () => {
    const blob = await createXlsxWorkbook([
      {
        name: 'Results',
        columns: ['metric', 'value', 'qcCodes'],
        rows: [{ metric: '=DCR_first_sample', value: 56.42250934378531, qcCodes: ['review', 'latency_unknown'] }],
      },
      {
        name: 'Manifest',
        columns: ['key', 'value'],
        rows: [{ key: 'algorithmId', value: 'DCR_TWO_CURRENT_TERMINAL_V1' }],
      },
      {
        name: 'Gaps',
        columns: ['x', 'y'],
        rows: [{ x: null, y: 1 }, { x: 2, y: null }],
      },
    ]);
    const reader = new ZipReader(new BlobReader(blob));
    const entries = await reader.getEntries();
    expect(entries.map((entry) => entry.filename)).toEqual(expect.arrayContaining([
      '[Content_Types].xml',
      'xl/workbook.xml',
      'xl/worksheets/sheet1.xml',
      'xl/worksheets/sheet2.xml',
    ]));
    const sheet = entries.find((entry) => entry.filename === 'xl/worksheets/sheet1.xml');
    expect(sheet).toBeDefined();
    if (!sheet || sheet.directory || !('getData' in sheet)) {
      throw new Error('sheet1.xml was not a readable ZIP entry');
    }
    const xml = await sheet.getData(new TextWriter());
    expect(xml).toContain('=DCR_first_sample');
    expect(xml).toContain('<v>56.42250934378531</v>');
    expect(xml).toContain('<dimension ref="A1:C2"/>');
    expect(xml).not.toContain('<f>');
    await reader.close();
  });

  it('leaves separator and padding cells truly empty for plotting programs', async () => {
    const blob = await createXlsxWorkbook([{
      name: 'Gaps',
      columns: ['x', 'y'],
      rows: [{ x: null, y: 1 }, { x: 2, y: null }],
    }]);
    const reader = new ZipReader(new BlobReader(blob));
    const entries = await reader.getEntries();
    const sheet = entries.find((entry) => entry.filename === 'xl/worksheets/sheet1.xml');
    expect(sheet).toBeDefined();
    if (!sheet || sheet.directory || !('getData' in sheet)) {
      throw new Error('gap sheet was not readable');
    }
    const xml = await sheet.getData(new TextWriter());
    expect(xml).not.toContain('r="A2"');
    expect(xml).not.toContain('r="B3"');
    expect(xml).toContain('r="B2"');
    expect(xml).toContain('r="A3"');
    await reader.close();
  });

  it('exports a multi-chunk worksheet above 10 MiB with complete rows and valid CRC', async () => {
    const count = 40_000;
    const blob = await createXlsxWorkbook([{
      name: '大文件 原始点', columns: ['Time', 'Voltage', 'Note'],
      rows: Array.from({ length: count }, (_, index) => ({ Time: index, Voltage: 3.1 - index / 1_000_000, Note: 'μ测试'.repeat(32) })),
    }]);
    expect(blob.size).toBeGreaterThan(10 * 1024 * 1024);
    expect(blob.type).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    const reader = new ZipReader(new BlobReader(blob), { useWebWorkers: false });
    try {
      const entries = await reader.getEntries();
      expect(entries.every((entry) => entry.compressionMethod === 0)).toBe(true);
      for (const entry of entries) {
        if (entry.directory) throw new Error('unexpected_zip_directory');
        const bytes = await entry.getData(new Uint8ArrayWriter(), { checkSignature: true });
        if (entry.filename === 'xl/worksheets/sheet1.xml') {
          const xml = new TextDecoder().decode(bytes);
          expect(xml.match(/<row /g)).toHaveLength(count + 1);
          expect(xml).toContain('<v>39999</v>');
          expect(xml).toContain('<v>3.060001</v>');
          expect(xml).toContain('μ测试');
        }
      }
    } finally {
      await reader.close();
    }
  });
});
