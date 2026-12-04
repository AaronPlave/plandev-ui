import { describe, expect, test } from 'vitest';
import { compareActivities, describeComparison, formatDelta, type ComparedActivity } from './analysisCompare';

const predicted: ComparedActivity = {
  endMs: Date.parse('2026-05-27T18:10:00Z'),
  key: 'ALO_1$1ALLOCATION',
  name: 'ALLOCATION',
  parameters: { ANT: '34', PASS: '0147' },
  sourceIdentity: 'imported:110',
  startMs: Date.parse('2026-05-27T14:10:00Z'),
  type: 'ALLOCATION',
};

describe('compareActivities', () => {
  test('a late start with the same end: start later, duration shorter by the same amount', () => {
    const observed = {
      ...predicted,
      key: 'ASRUN_0147',
      sourceIdentity: 'imported:300',
      startMs: predicted.startMs + 450_000,
    };
    const result = compareActivities(predicted, observed);
    expect(result.startDeltaMs).toBe(450_000);
    expect(result.endDeltaMs).toBe(0);
    expect(result.durationDeltaMs).toBe(-450_000);
    expect(result.interval).toEqual({ kind: 'overlap', ms: 4 * 36e5 - 450_000 });
    expect(result.sameSource).toBe(false);
    expect(result.parameters.every(parameter => parameter.status === 'same')).toBe(true);
    expect(result.notes).toEqual([]);
  });

  test('conflicting and one-sided parameters are reported as such', () => {
    const observed = { ...predicted, parameters: { ANT: '36', SC_ID: '159' } };
    expect(compareActivities(predicted, observed).parameters.map(({ name, status }) => [name, status])).toEqual([
      ['ANT', 'differs'],
      ['PASS', 'onlyA'],
      ['SC_ID', 'onlyB'],
    ]);
  });

  test('records that do not overlap and share nothing say so', () => {
    const other = { ...predicted, endMs: predicted.endMs! + 864e5, parameters: {}, startMs: predicted.startMs + 864e5 };
    const result = compareActivities(predicted, other);
    expect(result.interval).toEqual({ kind: 'gap', ms: 20 * 36e5 });
    expect(result.notes).toHaveLength(3); // same record identity, no overlap, no shared parameter
  });

  test('a record with no end compares starts only', () => {
    const result = compareActivities(predicted, { ...predicted, endMs: null, key: 'directive 4' });
    expect(result.endDeltaMs).toBeNull();
    expect(result.durationDeltaMs).toBeNull();
    expect(result.notes[0]).toMatch(/no end/);
  });

  test('an end the source wrote before its start is not compared as a zero-length interval', () => {
    // As the PEF adapter stores it: drawn at the start, with the file's value kept.
    const invalid = { ...predicted, endInvalid: '2026-147T13:04:04.675', endMs: null };
    const result = compareActivities(invalid, { ...predicted, key: 'ASRUN', sourceIdentity: 'imported:218' });
    expect(result.endDeltaMs).toBeNull();
    expect(result.durationDeltaMs).toBeNull();
    expect(result.interval).toBeNull();
    expect(result.notes[0]).toContain("A's end in its source (2026-147T13:04:04.675) is before its start");
    expect(
      describeComparison({ ...invalid, sourceLabel: 'PEF' }, { ...predicted, sourceLabel: 'As-run' }, result),
    ).toContain('start 0s; end and duration unavailable.');
  });
});

test('an unknown end is not compared as a zero-length interval', () => {
  const unknown = { ...predicted, endMs: null, endUnknown: true as const };
  const result = compareActivities({ ...predicted, key: 'ASRUN', sourceIdentity: 'imported:218' }, unknown);
  expect([result.endDeltaMs, result.durationDeltaMs, result.interval]).toEqual([null, null, null]);
  expect(result.notes).toContain("B's end is unknown in its source: end, duration and overlap are unavailable.");
});

test('formatDelta', () => {
  expect(formatDelta(450_000)).toBe('+7m 30s');
  expect(formatDelta(-25 * 60_000)).toBe('−25m');
  expect(formatDelta(0)).toBe('0s');
  expect(formatDelta(1500)).toBe('+1s 500ms');
});

test('describeComparison states the computed differences', () => {
  const a = { ...predicted, sourceLabel: 'PEF' };
  const b = {
    ...predicted,
    key: 'ASRUN',
    parameters: { ANT: '36', PASS: '0147' },
    sourceLabel: 'As-run',
    startMs: predicted.startMs + 450_000,
  };
  const text = describeComparison(a, b, compareActivities(a, b));
  expect(text).toContain('start +7m 30s, end 0s, duration −7m 30s');
  expect(text).toContain('Same in both: PASS.');
  expect(text).toContain('Different: ANT ("34" vs "36").');
});
