import { describe, expect, it } from 'vitest';
import {
  BIOLOGIC_MPT_PARSER_PROFILE_ID,
  isBiologicMptBytes,
  normalizeBiologicMpt,
  parseBiologicMpt,
} from './mpt';
import {
  buildNewareDcrEvents,
  buildNewareGittPulses,
  classifyNewareProfile,
} from '../neware/events';
import { analyzeDcrEventV1 } from '../../science/dcr/analyze';
import { createCf1MaterialPreset } from '../../science/material';

function encodeLatin1(text: string): Uint8Array {
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i += 1) {
    bytes[i] = text.charCodeAt(i) & 0xff;
  }
  return bytes;
}

describe('BioLogic EC-Lab .mpt adapter', () => {
  it('parses EC-Lab GITT file with active mass, comma decimals, millisecond precision, and Ns segmentation', async () => {
    const header = [
      'EC-Lab ASCII FILE',
      'Nb header lines : 9',
      'Device : VMP3',
      'Mass of active material : 2,50 mg',
      'Electrode surface area : 1,131 cm2',
      'I Range : 10 mA',
      'Comments : LCO GITT test',
      '',
      'mode\tox/red\tNs\ttime/s\tEwe/V\t<I>/mA\tTemperature/°C\tQ charge/mA.h\tQ discharge/mA.h',
    ];
    const rows = [
      '3\t0\t0\t0,000\t3,850\t0,000\t25,1\t0,000\t0,000',
      '3\t0\t0\t300,000\t3,851\t0,000\t25,1\t0,000\t0,000',
      '1\t0\t1\t300,000\t3,820\t-0,500\t25,2\t0,000\t0,000',
      '1\t0\t1\t300,125\t3,815\t-0,500\t25,2\t0,000\t0,000017',
      '1\t0\t1\t900,000\t3,720\t-0,500\t25,3\t0,000\t0,0833',
      '3\t0\t2\t900,000\t3,745\t0,000\t25,2\t0,000\t0,0833',
      '3\t0\t2\t4500,000\t3,780\t0,000\t25,1\t0,000\t0,0833',
    ];
    const mptBytes = encodeLatin1([...header, ...rows].join('\r\n'));
    expect(isBiologicMptBytes(mptBytes)).toBe(true);

    const dataset = await normalizeBiologicMpt(mptBytes, 'lco_gitt.mpt');
    expect(dataset.metadata.parserProfileId).toBe(BIOLOGIC_MPT_PARSER_PROFILE_ID);
    expect(dataset.metadata.activeMassMg).toBeCloseTo(2.5, 6);
    expect(dataset.metadata.currentRangeMa).toBe(10);
    expect(dataset.metadata.instrumentId).toBe('VMP3');
    expect(dataset.metadata.remark).toContain('LCO GITT test');
    expect(dataset.metadata.sourceTimeResolutionNs).toBe(1_000_000n);
    expect(dataset.rows).toHaveLength(7);

    // Millisecond fractional precision preserved without rounding error
    expect(dataset.rows[3].elapsedTimeTicks).toBe(300_125n);
    expect(dataset.rows[3].stepElapsedTimeTicks).toBe(125n);
    expect(dataset.rows[3].elapsedTimeS).toBeCloseTo(300.125, 9);
    expect(dataset.rows[3].currentA).toBeCloseTo(-0.0005, 9);
    expect(dataset.rows[3].temperatureC).toBeCloseTo(25.2, 6);
    expect(dataset.rows[3].analysisStepId).toBe('biologic-step-1');
    expect(dataset.rows[5].analysisStepId).toBe('biologic-step-2');

    const cls = classifyNewareProfile(dataset);
    expect(cls.analysisKind).toBe('gitt');
    const pulses = buildNewareGittPulses(dataset, {
      ...createCf1MaterialPreset(),
      materialPresetId: 'NCM811_TEST',
      materialFamily: 'layered_insertion',
      displayName: 'NCM811',
    }, 1.2);
    expect(pulses).toHaveLength(1);
    expect(pulses[0].pulseRows).toHaveLength(3);
  });

  it('splits steps on current polarity transitions even when Ns stays constant, and supports single-pulse DCIR', async () => {
    const content = [
      'EC-Lab ASCII FILE',
      'Nb header lines : 5',
      'Mass of active material : 0.004 g',
      'I Range : 1 A',
      'time/s\tEcell/V\tI/A\tNs\t(Q-Qo)/mA.h',
      '0.0\t3.600\t0.0\t0\t0.0',
      '10.0\t3.600\t0.0\t0\t0.0',
      '10.0\t3.550\t-0.5\t0\t0.0',
      '15.0\t3.520\t-0.5\t0\t-0.694',
      '20.0\t3.500\t-0.5\t0\t-1.389',
      '20.0\t3.540\t0.0\t0\t-1.389',
      '60.0\t3.580\t0.0\t0\t-1.389',
    ].join('\n');
    const dataset = await normalizeBiologicMpt(new TextEncoder().encode(content), 'single_pulse_dcir.mpt');
    expect(dataset.metadata.activeMassMg).toBeCloseTo(4.0, 6);
    expect(dataset.metadata.currentRangeMa).toBe(1000);
    expect(dataset.metadata.sourceTimeResolutionNs).toBe(1_000_000_000n);
    expect(dataset.rows.map((r) => r.analysisStepId)).toEqual([
      'biologic-step-0',
      'biologic-step-0',
      'biologic-step-1',
      'biologic-step-1',
      'biologic-step-1',
      'biologic-step-2',
      'biologic-step-2',
    ]);
    expect(dataset.rows[4].dischargeCapacityAh).toBeCloseTo(1.389e-3, 9);

    const cls = classifyNewareProfile(dataset);
    expect(cls.analysisKind).toBe('dcr');
    expect(cls.dcrProtocolKind).toBe('single_pulse');
    const events = buildNewareDcrEvents(dataset);
    expect(events).toHaveLength(1);
    expect(events[0].ocvBaselineV).toBeCloseTo(3.6, 6);
  });

  it('rejects files without EC-Lab header or missing required columns', () => {
    expect(() => parseBiologicMpt(new TextEncoder().encode('Freq/Hz\tRe(Z)/Ohm\n100\t1.2'))).toThrow(
      'biologic_mpt_signature_invalid',
    );

    const eisMpt = [
      'EC-Lab ASCII FILE',
      'Nb header lines : 3',
      'freq/Hz\tRe(Z)/Ohm\t-Im(Z)/Ohm',
      '1000\t1.2\t0.3',
    ].join('\n');
    expect(() => parseBiologicMpt(new TextEncoder().encode(eisMpt))).toThrow(
      'biologic_mpt_missing_time_column',
    );

    const noCurrentMpt = [
      'EC-Lab ASCII FILE',
      'Nb header lines : 3',
      'time/s\tEwe/V',
      '0.0\t3.2',
    ].join('\n');
    expect(() => parseBiologicMpt(new TextEncoder().encode(noCurrentMpt))).toThrow(
      'biologic_mpt_missing_current_column',
    );
  });

  it('sets stepElapsedTimeTicks to null on unrecorded 1s gap and withholds DCR_1s, while anchoring when t_step/s is present', async () => {
    const gapMpt = [
      'EC-Lab ASCII FILE',
      'Nb header lines : 4',
      'I Range : 1 A',
      'time/s\tEwe/V\t<I>/mA\tNs',
      '0.0\t3.600\t0.0\t0',
      '10.0\t3.600\t0.0\t0',
      '11.0\t3.500\t-1000.0\t1',
      '15.0\t3.450\t-1000.0\t1',
      '20.0\t3.420\t-1000.0\t1',
      '21.0\t3.520\t0.0\t2',
      '60.0\t3.560\t0.0\t2',
    ].join('\n');
    const gapDataset = await normalizeBiologicMpt(new TextEncoder().encode(gapMpt), 'unrecorded_gap.mpt');
    expect(gapDataset.rows[2].stepElapsedTimeTicks).toBeNull();
    expect(gapDataset.rows[3].stepElapsedTimeTicks).toBeNull();
    expect(gapDataset.rows[4].stepElapsedTimeTicks).toBeNull();

    const [gapEvent] = buildNewareDcrEvents(gapDataset);
    expect(gapEvent.config.transitionLatencyKnown).toBe(false);
    expect(gapEvent.config.transitionTimeBasis).toBe('first_post_record');

    const gapResults = analyzeDcrEventV1(gapEvent);
    const dcr1sGap = gapResults.find((r) => r.requestedMetric === 'DCR_1s');
    expect(dcr1sGap?.calculationState).toBe('not_computable');
    expect(dcr1sGap?.resistanceOhm).toBeNull();
    expect(dcr1sGap?.qcCodes).toEqual(
      expect.arrayContaining(['target_sample_absent', 'transition_latency_exceeds_tolerance']),
    );

    const stepTimeMpt = [
      'EC-Lab ASCII FILE',
      'Nb header lines : 4',
      'I Range : 1 A',
      'time/s\tt_step/s\tEwe/V\t<I>/mA\tNs',
      '0.0\t0.0\t3.600\t0.0\t0',
      '60.0\t60.0\t3.600\t0.0\t0',
      '61.0\t1.0\t3.500\t-1000.0\t1',
      '65.0\t5.0\t3.450\t-1000.0\t1',
      '70.0\t10.0\t3.420\t-1000.0\t1',
      '71.0\t1.0\t3.520\t0.0\t2',
      '120.0\t50.0\t3.560\t0.0\t2',
    ].join('\n');
    const anchoredDataset = await normalizeBiologicMpt(new TextEncoder().encode(stepTimeMpt), 'anchored_step.mpt');
    expect(anchoredDataset.rows[2].stepElapsedTimeTicks).toBe(1n);
    const [anchoredEvent] = buildNewareDcrEvents(anchoredDataset);
    expect(anchoredEvent.config.transitionLatencyKnown).toBe(true);
    expect(anchoredEvent.config.transitionTimeBasis).toBe('step_boundary_tick');

    const dcr1sAnchored = analyzeDcrEventV1(anchoredEvent).find((r) => r.requestedMetric === 'DCR_1s');
    expect(dcr1sAnchored?.calculationState).toBe('computed');
    expect(dcr1sAnchored?.resistanceOhm).toBeCloseTo(0.10, 12);
  });

  it('keeps EC-Lab mode=3 OCV rows as rest despite +2 nA leakage and splits on t_step/s reset', async () => {
    const content = [
      'EC-Lab ASCII FILE',
      'Nb header lines : 4',
      'I Range : 1 mA',
      'mode\ttime/s\tt_step/s\tEwe/V\t<I>/mA\tNs',
      '3\t0.0\t0.0\t3.800\t0.000002\t0',
      '3\t60.0\t60.0\t3.801\t0.000002\t0',
      '1\t60.0\t0.0\t3.760\t-0.100\t0',
      '1\t90.0\t30.0\t3.720\t-0.100\t0',
      '1\t90.0\t0.0\t3.640\t-0.200\t0',
      '1\t120.0\t30.0\t3.580\t-0.200\t0',
    ].join('\n');
    const dataset = await normalizeBiologicMpt(new TextEncoder().encode(content), 'ocv_leakage_and_step_reset.mpt');
    expect(dataset.rows[0].canonicalStepType).toBe('rest');
    expect(dataset.rows[1].canonicalStepType).toBe('rest');
    expect(dataset.rows[2].analysisStepId).toBe('biologic-step-1');
    expect(dataset.rows[4].analysisStepId).toBe('biologic-step-2');
  });
});
