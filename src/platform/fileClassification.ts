import { invoke } from '@tauri-apps/api/core';
import type { ClassifiedFile, FileDomain } from '../eis/types';

const ASCII_DECODER = new TextDecoder('utf-8', { fatal: false });

export function decodeHeaderPreview(headerBytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(headerBytes);
  } catch {
    try {
      return new TextDecoder('gb18030').decode(headerBytes);
    } catch {
      return ASCII_DECODER.decode(headerBytes);
    }
  }
}

function hasEisHeaderMarkers(lowerHead: string): boolean {
  return (
    lowerHead.includes('freq/hz') ||
    lowerHead.includes('|z|') ||
    lowerHead.includes("z'") ||
    lowerHead.includes('re(z)')
  );
}

function hasPulseHeaderMarkers(lowerHead: string): boolean {
  return (
    lowerHead.includes('step type') ||
    lowerHead.includes('step_type') ||
    lowerHead.includes('step_index') ||
    lowerHead.includes('step index') ||
    lowerHead.includes('工步类型') ||
    lowerHead.includes('工步号') ||
    lowerHead.includes('cc_dchg') ||
    lowerHead.includes('cc_chg') ||
    lowerHead.includes('dchg') ||
    lowerHead.includes('rest') ||
    lowerHead.includes('total time') ||
    lowerHead.includes('总时间') ||
    lowerHead.includes('voltage(v)') ||
    lowerHead.includes('电压(v)') ||
    lowerHead.includes('current(ma)') ||
    lowerHead.includes('电流(ma)') ||
    lowerHead.includes('current(a)') ||
    lowerHead.includes('电流(a)') ||
    lowerHead.includes('time/s') ||
    lowerHead.includes('time(s)') ||
    lowerHead.includes('time (s)') ||
    lowerHead.includes('test_time') ||
    lowerHead.includes('step time') ||
    lowerHead.includes('step_time') ||
    lowerHead.includes('ewe/v') ||
    lowerHead.includes('ecell/v') ||
    lowerHead.includes('<i/ma>') ||
    lowerHead.includes('<i>/ma') ||
    lowerHead.includes('i/ma') ||
    lowerHead.includes('i/ua') ||
    lowerHead.includes('i/a') ||
    lowerHead.includes('voltage/v') ||
    lowerHead.includes('voltage (v)') ||
    lowerHead.includes('current/ma') ||
    lowerHead.includes('current/a') ||
    lowerHead.includes('q charge') ||
    lowerHead.includes('q discharge') ||
    lowerHead.includes('工步时间') ||
    lowerHead.includes('测试时间')
  );
}

const ASCII_ENCODER = new TextEncoder();
const BYTES_CP = ASCII_ENCODER.encode('CP');
const BYTES_CHRONOPOTENTIOMETRY = ASCII_ENCODER.encode('Chronopotentiometry');
const BYTES_ISTEP = ASCII_ENCODER.encode('ISTEP');
const BYTES_MULTI_CURRENT_STEPS = ASCII_ENCODER.encode('Multi-Current Steps');
const BYTES_IMP = ASCII_ENCODER.encode('IMP');

function bytesMatchAt(haystack: Uint8Array, offset: number, needle: Uint8Array): boolean {
  if (offset < 0 || offset + needle.length > haystack.length) return false;
  for (let i = 0; i < needle.length; i += 1) {
    if (haystack[offset + i] !== needle[i]) return false;
  }
  return true;
}

function bytesContain(haystack: Uint8Array, needle: Uint8Array): boolean {
  if (needle.length === 0 || haystack.length < needle.length) return false;
  const limit = haystack.length - needle.length;
  for (let i = 0; i <= limit; i += 1) {
    if (bytesMatchAt(haystack, i, needle)) return true;
  }
  return false;
}

function isSupportedCcBinHeader(headerBytes: Uint8Array): boolean {
  if (headerBytes.length < 96) return false;
  const head96 = headerBytes.subarray(0, 96);
  const isCp =
    bytesMatchAt(head96, 8, BYTES_CP) && bytesContain(head96, BYTES_CHRONOPOTENTIOMETRY);
  const isIstep =
    bytesMatchAt(head96, 8, BYTES_ISTEP) && bytesContain(head96, BYTES_MULTI_CURRENT_STEPS);
  return isCp || isIstep;
}

function isChiEisBinHeader(headerBytes: Uint8Array): boolean {
  if (headerBytes.length < 64) return false;
  const maxStart = Math.min(31, headerBytes.length - 3);
  for (let i = 0; i <= maxStart; i += 1) {
    if (bytesMatchAt(headerBytes, i, BYTES_IMP)) {
      return true;
    }
  }
  return false;
}

export function classifyFileHeader(fileName: string, headerBytes: Uint8Array): FileDomain {
  const lower = fileName.toLowerCase();
  if (
    lower.endsWith('.ndax') ||
    lower.endsWith('.ndc') ||
    lower.endsWith('.cex') ||
    lower.endsWith('.xlsx')
  ) {
    return 'pulse';
  }
  if (
    lower.endsWith('.pulselab') ||
    lower.endsWith('.ecproject') ||
    lower.endsWith('.ecmaster') ||
    lower.endsWith('.gittdcr') ||
    lower.endsWith('.json')
  ) {
    return 'project';
  }
  if (lower.endsWith('.bin')) {
    if (isSupportedCcBinHeader(headerBytes)) {
      return 'cc';
    }
    if (isChiEisBinHeader(headerBytes)) {
      return 'eis';
    }
    return 'unknown';
  }
  if (lower.endsWith('.mpt')) {
    const headStr = decodeHeaderPreview(headerBytes.subarray(0, 65536)).toLowerCase();
    return hasEisHeaderMarkers(headStr) ||
      headStr.includes('potentio electrochemical impedance') ||
      headStr.includes('galvano electrochemical impedance')
      ? 'eis'
      : 'pulse';
  }
  if (lower.endsWith('.txt') || lower.endsWith('.csv') || lower.endsWith('.tsv')) {
    const headStr = decodeHeaderPreview(headerBytes.subarray(0, 65536)).toLowerCase();
    if (!hasEisHeaderMarkers(headStr) && hasPulseHeaderMarkers(headStr)) {
      return 'pulse';
    }
    return 'eis';
  }
  return 'unknown';
}

export async function classifyNativePaths(paths: string[]): Promise<ClassifiedFile[]> {
  return invoke<ClassifiedFile[]>('classify_paths_cmd', { paths });
}
