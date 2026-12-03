import { describe, expect, test } from 'vitest';
import { describeCsv, parseCsvHead } from './genericImport';

describe('generic CSV preview', () => {
  test('parses quoted fields, CRLF, a BOM and tabs, dropping a cut-off last row', () => {
    const { records } = parseCsvHead('\uFEFFid,"note, quoted",start\r\n1,"a ""b""\nc",2031-01-01\r\n2,cut', 10, true);
    expect(records).toEqual([
      ['id', 'note, quoted', 'start'],
      ['1', 'a "b"\nc', '2031-01-01'],
    ]);
    expect(parseCsvHead('time\tvalue\n1\t2', 10, false)).toEqual({
      delimiter: '\t',
      records: [
        ['time', 'value'],
        ['1', '2'],
      ],
    });
  });

  test('a start column is activities; a time column wide resources, with types and header units', () => {
    const activities = describeCsv([['ID', 'Type', 'Start', 'end', 'target']]);
    expect(activities).toMatchObject({
      mode: 'activities',
      problem: '',
      roles: { end: 'end', id: 'ID', start: 'Start', type: 'Type' },
    });

    const resources = describeCsv([
      ['time', 'Power (W)', 'mode', 'on'],
      ['t1', '1', 'IDLE', 'true'],
      ['t2', '1.5', '', 'false'],
      ['t3', 'gap', 'BUSY', 'TRUE'],
    ]);
    expect(resources.mode).toBe('resources');
    expect(resources.resources).toEqual([
      { key: 'Power (W)', name: 'Power', type: 'real', units: 'W' },
      { key: 'mode', name: 'mode', type: 'string', units: '' },
      { key: 'on', name: 'on', type: 'boolean', units: '' },
    ]);
  });

  test('a long table has one resource per name; unrecognized headers need a mapping', () => {
    const long = describeCsv([
      ['Data Timestamp', 'name', 'Data Value'],
      ['t1', 'a', '1'],
      ['t1', 'b', 'ON'],
    ]);
    expect(long.longForm).toBe(true);
    expect(long.resources.map(({ key, type }) => [key, type])).toEqual([
      ['a', 'integer'],
      ['b', 'string'],
    ]);

    const unknown = [
      ['When', 'What'],
      ['x', 'y'],
    ];
    expect(describeCsv(unknown).problem).toMatch(/No start column/);
    expect(describeCsv(unknown, { columns: { start: 'When', type: 'What' } })).toMatchObject({
      mode: 'activities',
      problem: '',
    });
  });
});
