import type { AnalysisVersionsV1, CanonicalRowV1, CanonicalSourceV1 } from './contracts';
import { compareCanonicalTimes } from './time';

const SHA256_INITIAL = new Uint32Array([
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab,
  0x5be0cd19,
]);

const SHA256_ROUND_CONSTANTS = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4,
  0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe,
  0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f,
  0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7,
  0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc,
  0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
  0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116,
  0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
  0xc67178f2,
]);

const HEX_BYTE_TABLE = Array.from({ length: 256 }, (_, byte) =>
  byte.toString(16).padStart(2, '0'),
);

function rotateRight(value: number, count: number): number {
  return (value >>> count) | (value << (32 - count));
}

class Sha256 {
  private readonly hash = new Uint32Array(SHA256_INITIAL);
  private readonly words = new Uint32Array(64);
  private readonly block = new Uint8Array(64);
  private blockLength = 0;
  private totalBytes = 0;

  update(input: Uint8Array): void {
    this.totalBytes += input.byteLength;
    let offset = 0;
    if (this.blockLength > 0) {
      const take = Math.min(64 - this.blockLength, input.byteLength);
      this.block.set(input.subarray(0, take), this.blockLength);
      this.blockLength += take;
      offset = take;
      if (this.blockLength < 64) return;
      this.compress(this.block, 0);
      this.blockLength = 0;
    }
    for (; offset + 64 <= input.byteLength; offset += 64) this.compress(input, offset);
    if (offset < input.byteLength) {
      this.block.set(input.subarray(offset));
      this.blockLength = input.byteLength - offset;
    }
  }

  digestHex(): string {
    const bitLength = BigInt(this.totalBytes) * 8n;
    const paddingLength = (this.blockLength < 56 ? 56 : 120) - this.blockLength;
    const trailer = new Uint8Array(paddingLength + 8);
    trailer[0] = 0x80;
    for (let index = 0; index < 8; index += 1) {
      trailer[trailer.length - 1 - index] = Number((bitLength >> BigInt(index * 8)) & 0xffn);
    }
    this.update(trailer);

    let out = '';
    for (let i = 0; i < 8; i += 1) {
      const v = this.hash[i];
      out +=
        HEX_BYTE_TABLE[(v >>> 24) & 0xff] +
        HEX_BYTE_TABLE[(v >>> 16) & 0xff] +
        HEX_BYTE_TABLE[(v >>> 8) & 0xff] +
        HEX_BYTE_TABLE[v & 0xff];
    }
    return out;
  }

  private compress(input: Uint8Array, offset: number): void {
    const { hash, words } = this;
    for (let index = 0; index < 16; index += 1) {
      const byte = offset + index * 4;
      words[index] =
        ((input[byte] << 24) |
          (input[byte + 1] << 16) |
          (input[byte + 2] << 8) |
          input[byte + 3]) >>>
        0;
    }
    for (let index = 16; index < 64; index += 1) {
      const w15 = words[index - 15];
      const w2 = words[index - 2];
      const s0 = rotateRight(w15, 7) ^ rotateRight(w15, 18) ^ (w15 >>> 3);
      const s1 = rotateRight(w2, 17) ^ rotateRight(w2, 19) ^ (w2 >>> 10);
      words[index] = (words[index - 16] + s0 + words[index - 7] + s1) >>> 0;
    }

    let a = hash[0];
    let b = hash[1];
    let c = hash[2];
    let d = hash[3];
    let e = hash[4];
    let f = hash[5];
    let g = hash[6];
    let h = hash[7];

    for (let index = 0; index < 64; index += 1) {
      const upperSigma1 = rotateRight(e, 6) ^ rotateRight(e, 11) ^ rotateRight(e, 25);
      const choice = (e & f) ^ (~e & g);
      const temp1 = (h + upperSigma1 + choice + SHA256_ROUND_CONSTANTS[index] + words[index]) >>> 0;
      const upperSigma0 = rotateRight(a, 2) ^ rotateRight(a, 13) ^ rotateRight(a, 22);
      const majority = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (upperSigma0 + majority) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    hash[0] = (hash[0] + a) >>> 0;
    hash[1] = (hash[1] + b) >>> 0;
    hash[2] = (hash[2] + c) >>> 0;
    hash[3] = (hash[3] + d) >>> 0;
    hash[4] = (hash[4] + e) >>> 0;
    hash[5] = (hash[5] + f) >>> 0;
    hash[6] = (hash[6] + g) >>> 0;
    hash[7] = (hash[7] + h) >>> 0;
  }
}

const utf8Encoder = new TextEncoder();
const SMALL_UTF8_SCRATCH = new Uint8Array(4096);

export function sha256Hex(input: string | Uint8Array): string {
  const hasher = new Sha256();
  if (typeof input === 'string') {
    if (input.length <= 1024 && typeof utf8Encoder.encodeInto === 'function') {
      const { written } = utf8Encoder.encodeInto(input, SMALL_UTF8_SCRATCH);
      hasher.update(SMALL_UTF8_SCRATCH.subarray(0, written));
    } else {
      hasher.update(utf8Encoder.encode(input));
    }
  } else {
    hasher.update(input);
  }
  return hasher.digestHex();
}

/**
 * True iff every code unit is printable 7-bit ASCII without `"` or `\`.
 * For such strings, Unicode NFC is an identity and JSON escaping is `"<value>"`.
 */
function isPlainSafeAscii(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const c = value.charCodeAt(i);
    if (c < 0x20 || c > 0x7e || c === 0x22 || c === 0x5c) {
      return false;
    }
  }
  return true;
}

function canonicalNumber(value: number): string {
  if (!Number.isFinite(value)) throw new TypeError('Canonical JSON does not permit NaN or Infinity');
  return Object.is(value, -0) ? '0' : JSON.stringify(value);
}

function canonicalString(value: string): string {
  if (isPlainSafeAscii(value)) return `"${value}"`;
  return JSON.stringify(value.normalize('NFC'));
}

function canonicalPrimitive(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') return canonicalNumber(value);
  if (typeof value === 'bigint') return `"${value.toString()}"`;
  if (typeof value === 'string') return canonicalString(value);
  return canonicalizeScientificJson(value);
}

function writeCanonical(value: unknown, seen: Set<object>, emit: (fragment: string) => void): void {
  if (value === null || value === undefined) return emit('null');
  if (typeof value === 'boolean') return emit(value ? 'true' : 'false');
  if (typeof value === 'number') return emit(canonicalNumber(value));
  if (typeof value === 'bigint') return emit(`"${value.toString()}"`);
  if (typeof value === 'string') return emit(canonicalString(value));
  if (typeof value !== 'object') throw new TypeError(`Unsupported canonical JSON value: ${typeof value}`);

  if (seen.has(value)) throw new TypeError('Canonical JSON does not permit cyclic values');
  seen.add(value);

  try {
    if (Array.isArray(value)) {
      emit('[');
      for (let index = 0; index < value.length; index += 1) {
        if (index > 0) emit(',');
        writeCanonical(value[index], seen, emit);
      }
      emit(']');
      return;
    }

    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      throw new TypeError('Canonical JSON only accepts arrays and plain objects');
    }

    const record = value as Record<string, unknown>;
    const rawKeys = Object.keys(record);
    let allSafeAscii = true;
    let alreadySorted = true;
    for (let i = 0; i < rawKeys.length; i += 1) {
      const k = rawKeys[i];
      if (!isPlainSafeAscii(k)) {
        allSafeAscii = false;
        break;
      }
      if (i > 0 && rawKeys[i - 1] >= k) {
        alreadySorted = false;
      }
    }

    if (allSafeAscii) {
      if (!alreadySorted) rawKeys.sort();
      emit('{');
      for (let i = 0; i < rawKeys.length; i += 1) {
        const k = rawKeys[i];
        emit(i > 0 ? `,"${k}":` : `"${k}":`);
        writeCanonical(record[k], seen, emit);
      }
      emit('}');
      return;
    }

    const entries = rawKeys.map((key) => ({
      key: key.normalize('NFC'),
      value: record[key],
    }));
    entries.sort((left, right) => (left.key < right.key ? -1 : left.key > right.key ? 1 : 0));

    for (let index = 1; index < entries.length; index += 1) {
      if (entries[index - 1].key === entries[index].key) {
        throw new TypeError(`Object keys collide after NFC normalization: ${entries[index].key}`);
      }
    }

    emit('{');
    for (let index = 0; index < entries.length; index += 1) {
      const entry = entries[index];
      emit(index > 0 ? `,${canonicalString(entry.key)}:` : `${canonicalString(entry.key)}:`);
      writeCanonical(entry.value, seen, emit);
    }
    emit('}');
  } finally {
    seen.delete(value);
  }
}

/** RFC 8785/JCS-compatible JSON with the project additions: NFC strings and bigint decimal strings. */
export function canonicalizeScientificJson(value: unknown): string {
  const fragments: string[] = [];
  writeCanonical(value, new Set<object>(), (fragment) => fragments.push(fragment));
  return fragments.join('');
}

const HASH_CHUNK_CHARS = 1 << 16;

/**
 * Hashes the same bytes as `sha256Hex(canonicalizeScientificJson(value))`, but
 * streams them so results larger than the engine's maximum string length
 * (raw GITT rows, per-row SOC trajectories) can still be identified.
 */
export function hashCanonicalValue(value: unknown): string {
  const hasher = new Sha256();
  let pending = '';
  writeCanonical(value, new Set<object>(), (fragment) => {
    pending += fragment;
    if (pending.length >= HASH_CHUNK_CHARS) {
      hasher.update(utf8Encoder.encode(pending));
      pending = '';
    }
  });
  if (pending.length > 0) hasher.update(utf8Encoder.encode(pending));
  return hasher.digestHex();
}

export function createSourceRecordIdentity(
  source: Pick<CanonicalSourceV1, 'sourceSheet' | 'sourceRowIndex' | 'sourceRecordSequence'>,
): string {
  if (
    (source.sourceRecordSequence === null || typeof source.sourceRecordSequence === 'bigint') &&
    (source.sourceRowIndex === null || typeof source.sourceRowIndex === 'bigint') &&
    (source.sourceSheet === null || typeof source.sourceSheet === 'string')
  ) {
    const seq =
      source.sourceRecordSequence === null ? 'null' : `"${source.sourceRecordSequence.toString()}"`;
    const rowIdx =
      source.sourceRowIndex === null ? 'null' : `"${source.sourceRowIndex.toString()}"`;
    const sheet = source.sourceSheet === null ? 'null' : canonicalString(source.sourceSheet);
    return `{"sourceRecordSequence":${seq},"sourceRowIndex":${rowIdx},"sourceSheet":${sheet}}`;
  }
  return canonicalizeScientificJson({
    sourceRecordSequence: source.sourceRecordSequence,
    sourceRowIndex: source.sourceRowIndex,
    sourceSheet: source.sourceSheet,
  });
}

export function createRowId(
  source: Pick<
    CanonicalSourceV1,
    | 'sourceFileHash'
    | 'channelId'
    | 'sourceStream'
    | 'sourceSheet'
    | 'sourceRowIndex'
    | 'sourceRecordSequence'
  >,
): string {
  const channelId = source.channelId ?? '';
  if (source.sourceFileHash.includes('\0')) {
    throw new TypeError('sourceFileHash cannot contain a NUL character');
  }
  if (channelId.includes('\0')) {
    throw new TypeError('channelId cannot contain a NUL character');
  }
  if (source.sourceStream.includes('\0')) {
    throw new TypeError('sourceStream cannot contain a NUL character');
  }
  const sourceRecordIdentity = createSourceRecordIdentity(source);
  return sha256Hex(
    `source-row-v1\0${source.sourceFileHash}\0${channelId}\0${source.sourceStream}\0${sourceRecordIdentity}`,
  );
}

function compareCanonicalRowOrder(left: CanonicalRowV1, right: CanonicalRowV1): number {
  const timeComparison = compareCanonicalTimes(left, right);
  if (timeComparison !== 0) return timeComparison;
  return left.rowId < right.rowId ? -1 : left.rowId > right.rowId ? 1 : 0;
}

function serializeCanonicalScientificRow(row: CanonicalRowV1): string {
  return (
    `{"analysisStepId":${canonicalPrimitive(row.analysisStepId)}` +
    `,"canonicalStepType":${canonicalPrimitive(row.canonicalStepType)}` +
    `,"chargeCapacityAh":${canonicalPrimitive(row.chargeCapacityAh)}` +
    `,"currentA":${canonicalPrimitive(row.currentA)}` +
    `,"dischargeCapacityAh":${canonicalPrimitive(row.dischargeCapacityAh)}` +
    `,"elapsedTimeTicks":${canonicalPrimitive(row.elapsedTimeTicks)}` +
    `,"netCapacityAh":${canonicalPrimitive(row.netCapacityAh)}` +
    `,"recordSequence":${canonicalPrimitive(row.recordSequence)}` +
    `,"rowId":${canonicalPrimitive(row.rowId)}` +
    `,"stepElapsedTimeTicks":${canonicalPrimitive(row.stepElapsedTimeTicks)}` +
    `,"temperatureC":${canonicalPrimitive(row.temperatureC)}` +
    `,"timeResolutionNs":${canonicalPrimitive(row.timeResolutionNs)}` +
    `,"vendorStepId":${canonicalPrimitive(row.vendorStepId)}` +
    `,"vendorStepType":${canonicalPrimitive(row.vendorStepType)}` +
    `,"voltageV":${canonicalPrimitive(row.voltageV)}}`
  );
}

export function hashCanonicalDataset(rows: readonly CanonicalRowV1[]): string {
  let alreadySorted = true;
  for (let i = 1; i < rows.length; i += 1) {
    if (compareCanonicalRowOrder(rows[i - 1], rows[i]) > 0) {
      alreadySorted = false;
      break;
    }
  }
  const orderedRows = alreadySorted ? rows : [...rows].sort(compareCanonicalRowOrder);

  const hasher = new Sha256();
  let pending = '{"rows":[';
  for (let i = 0; i < orderedRows.length; i += 1) {
    if (i > 0) pending += ',';
    pending += serializeCanonicalScientificRow(orderedRows[i]);
    if (pending.length >= HASH_CHUNK_CHARS) {
      hasher.update(utf8Encoder.encode(pending));
      pending = '';
    }
  }
  pending += '],"schema":"canonical-dataset-v1"}';
  hasher.update(utf8Encoder.encode(pending));
  return hasher.digestHex();
}

export type NormalizationReceiptHashInput = {
  sourceFileHash: string;
  parserVersion: string;
  vendorProfileId: string;
  vendorProfileVersion: string;
  unitEvidence: unknown;
  signEvidence: unknown;
  timeEvidence: unknown;
  capacityEvidence: unknown;
  resolutionEvidence?: unknown;
};

export function hashNormalizationReceipt(receipt: NormalizationReceiptHashInput): string {
  return hashCanonicalValue({ schema: 'normalization-receipt-v1', ...receipt });
}

export function hashAnalysisConfig(config: unknown): string {
  return hashCanonicalValue({ schema: 'analysis-config-v1', config });
}

export type AnalysisInputHashInput = {
  canonicalDatasetHash: string;
  configHash: string;
  versions: AnalysisVersionsV1;
  datasetProgramContext?: unknown;
  stepCurrentRangeMaByStepId?: Record<string, number>;
};

/**
 * App build identity belongs in a manifest for provenance, but must never
 * change a reproducible scientific analysis identity. Keep this projection
 * explicit rather than relying on callers to omit build metadata.
 */
export function scientificVersionIdentity(
  versions: AnalysisVersionsV1,
): Omit<AnalysisVersionsV1, 'appVersion' | 'buildCommit'> {
  return {
    scientificContractVersion: versions.scientificContractVersion,
    canonicalSchemaVersion: versions.canonicalSchemaVersion,
    parserVersion: versions.parserVersion,
    vendorProfileId: versions.vendorProfileId,
    vendorProfileVersion: versions.vendorProfileVersion,
    stepSegmentationVersion: versions.stepSegmentationVersion,
    socContractVersion: versions.socContractVersion,
    algorithmId: versions.algorithmId,
    algorithmVersion: versions.algorithmVersion,
    qcPolicyId: versions.qcPolicyId,
    materialPresetId: versions.materialPresetId,
    uncertaintyModelVersion: versions.uncertaintyModelVersion,
    manifestSchemaVersion: versions.manifestSchemaVersion,
    oraclePackVersion: versions.oraclePackVersion,
  };
}

export function hashAnalysisInput(input: AnalysisInputHashInput): string {
  return hashCanonicalValue({
    schema: 'analysis-input-v2',
    canonicalDatasetHash: input.canonicalDatasetHash,
    configHash: input.configHash,
    scientificVersions: scientificVersionIdentity(input.versions),
    ...(input.datasetProgramContext !== undefined
      ? { datasetProgramContext: input.datasetProgramContext }
      : {}),
    ...(input.stepCurrentRangeMaByStepId !== undefined
      ? { stepCurrentRangeMaByStepId: input.stepCurrentRangeMaByStepId }
      : {}),
  });
}

export function hashScientificResult(result: unknown): string {
  return hashCanonicalValue({ schema: 'scientific-result-v1', result });
}
