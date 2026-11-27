import { describe, expect, it } from 'vitest';
import { TextReader, Uint8ArrayWriter, ZipWriter } from '@zip.js/zip.js';
import { normalizeAnyPulseFile } from './normalizeAnyPulseFile';
import { BIOLOGIC_MPT_PARSER_PROFILE_ID } from './biologic/mpt';
import { LAND_CEX_PARSER_PROFILE_ID } from './land/cex';
import { CYCLER_TABULAR_PARSER_PROFILE_ID } from './tabular/cyclerTabular';

function syntheticCexBytes(): Uint8Array {
  const bytes = new Uint8Array(0x140);
  bytes.set([0x10, 0x11, 0x09, 0x88, 0x01, 0x00, 0x04, 0x00], 0);
  bytes[0x18] = 6;
  bytes.set([0xcc, 0xcc, 0xff, 0xff, 0x22], 0x100);
  bytes[0x109] = 5;
  bytes.set([0xcc, 0xcc, 0xff, 0xff, 0x33], 0x130);
  const view = new DataView(bytes.buffer);
  view.setUint32(0x110, 100, true);
  view.setUint16(0x114, 16000, true);
  view.setInt16(0x116, 0, true);
  view.setUint32(0x120, 200, true);
  view.setUint16(0x124, 15500, true);
  view.setInt16(0x126, -100, true);
  return bytes;
}

async function syntheticXlsxBytes(): Promise<Uint8Array> {
  const writer = new ZipWriter(new Uint8ArrayWriter(), {
    compressionMethod: 0,
    useWebWorkers: false,
    useCompressionStream: false,
  });
  await writer.add(
    'xl/workbook.xml',
    new TextReader(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Data" sheetId="1" r:id="rId1"/></sheets></workbook>',
    ),
  );
  await writer.add(
    'xl/_rels/workbook.xml.rels',
    new TextReader(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
    ),
  );
  await writer.add(
    'xl/worksheets/sheet1.xml',
    new TextReader(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>' +
        '<row r="1"><c r="A1" t="inlineStr"><is><t>Total Time(s)</t></is></c><c r="B1" t="inlineStr"><is><t>Voltage(V)</t></is></c><c r="C1" t="inlineStr"><is><t>Current(mA)</t></is></c></row>' +
        '<row r="2"><c r="A2"><v>0</v></c><c r="B2"><v>3.5</v></c><c r="C2"><v>0</v></c></row>' +
        '<row r="3"><c r="A3"><v>10</v></c><c r="B3"><v>3.4</v></c><c r="C3"><v>-5</v></c></row>' +
        '</sheetData></worksheet>',
    ),
  );
  return writer.close();
}

describe('normalizeAnyPulseFile unified dispatcher', () => {
  it('routes .cex, .mpt, .csv, .xlsx, and EC-Lab-magic .txt files to their adapters', async () => {
    const cex = await normalizeAnyPulseFile(syntheticCexBytes(), 'test.cex');
    expect(cex.metadata.parserProfileId).toBe(LAND_CEX_PARSER_PROFILE_ID);

    const mptContent = new TextEncoder().encode(
      'EC-Lab ASCII FILE\nNb header lines : 3\ntime/s\tEwe/V\t<I>/mA\n0.0\t3.5\t0.0\n1.0\t3.4\t-1.0\n',
    );
    const mpt = await normalizeAnyPulseFile(mptContent, 'test.mpt');
    expect(mpt.metadata.parserProfileId).toBe(BIOLOGIC_MPT_PARSER_PROFILE_ID);

    // Renamed .txt with EC-Lab magic still routes to BioLogic parser
    const mptAsTxt = await normalizeAnyPulseFile(mptContent, 'renamed_eclab.txt');
    expect(mptAsTxt.metadata.parserProfileId).toBe(BIOLOGIC_MPT_PARSER_PROFILE_ID);

    const csvContent = new TextEncoder().encode('Total Time(s),Voltage(V),Current(mA)\n0,3.5,0\n10,3.4,-1\n');
    const csv = await normalizeAnyPulseFile(csvContent, 'test.csv');
    expect(csv.metadata.parserProfileId).toBe(CYCLER_TABULAR_PARSER_PROFILE_ID);

    const xlsx = await normalizeAnyPulseFile(await syntheticXlsxBytes(), 'test.xlsx');
    expect(xlsx.metadata.parserProfileId).toBe(CYCLER_TABULAR_PARSER_PROFILE_ID);
  });
});
