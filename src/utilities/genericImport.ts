/**
 * A preview of a generic CSV / TSV import, read from the file's first rows the way the ingest worker's generic_csv
 * adapter reads the whole file (plandev docs/sources/GENERIC_FORMATS.md). Only for showing what the import will do
 * and building its adapter config: the worker decides.
 */

export type GenericRole = 'category' | 'duration' | 'end' | 'id' | 'name' | 'start' | 'time' | 'type' | 'value';
export type GenericMode = 'activities' | 'resources';
export type GenericValueType = 'boolean' | 'integer' | 'real' | 'string';

export type GenericResourceConfig = {
  interpolation?: 'constant' | 'linear';
  name?: string;
  type?: GenericValueType;
  units?: string;
};

export type GenericCsvConfig = {
  columns?: Partial<Record<GenericRole, string>>;
  interpolation?: 'constant' | 'linear';
  mode?: GenericMode;
  resources?: Record<string, GenericResourceConfig>;
};

export type GenericCsvPreview = {
  header: string[];
  /** Long tables (time, name, value) have one resource per name, so they are listed from the rows seen. */
  longForm: boolean;
  mode: GenericMode | null;
  problem: string;
  resources: { key: string; name: string; type: GenericValueType; units: string }[];
  /** Columns with a role; for activities, the others are parameters. */
  roles: Partial<Record<GenericRole, string>>;
  rows: string[][];
};

const ALIASES: Record<string, GenericRole> = {};
const ROLE_NAMES: Record<GenericRole, string[]> = {
  category: ['category', 'group', 'subsystem'],
  duration: ['duration', 'duration (s)', 'duration (sec)', 'duration (min)'],
  end: ['end', 'end time', 'stop', 'tend', 'tend assigned'],
  id: ['id', 'activity id', 'key'],
  name: ['name', 'activity name', 'resource'],
  start: ['start', 'start time', 'begin', 'tstart', 'tstart assigned'],
  time: ['time', 'timestamp', 'data timestamp', 'datetime', 'date time', 'utc', 'time utc', 'scet'],
  type: ['type', 'activity type'],
  value: ['value', 'data value'],
};
for (const [role, names] of Object.entries(ROLE_NAMES)) {
  for (const name of names) {
    ALIASES[name] = role as GenericRole;
  }
}

function normalize(header: string): string {
  return header
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, ' ');
}

/** RFC 4180 records from the start of a file (the last, possibly cut-off, record is dropped when `partial`). */
export function parseCsvHead(
  text: string,
  maxRows: number,
  partial: boolean,
): { delimiter: string; records: string[][] } {
  const body = text.replace(/^\uFEFF/, '');
  const firstLine = body.slice(0, body.search(/\r?\n|$/));
  const delimiter = firstLine.includes('\t') && !firstLine.includes(',') ? '\t' : ',';
  const records: string[][] = [];
  let record: string[] = [];
  let field = '';
  let quoted = false;
  let wasQuoted = false;
  let i = 0;
  const endField = () => {
    record.push(wasQuoted ? field : field.trim());
    field = '';
    wasQuoted = false;
  };
  for (; i < body.length && records.length <= maxRows; i++) {
    const c = body[i];
    if (quoted) {
      if (c === '"' && body[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') {
        quoted = false;
      } else {
        field += c;
      }
    } else if (c === '"' && field === '' && !wasQuoted) {
      quoted = wasQuoted = true;
    } else if (c === delimiter) {
      endField();
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && body[i + 1] === '\n') {
        i++;
      }
      endField();
      if (record.length > 1 || record[0] !== '') {
        records.push(record);
      }
      record = [];
    } else {
      field += c;
    }
  }
  if (!partial && i >= body.length && (field !== '' || record.length)) {
    endField();
    records.push(record);
  }
  return { delimiter, records: records.slice(0, maxRows + 1) };
}

const HEADER_UNITS = /^(.*\S)\s*[([]([^()[\]]+)[)\]]\s*$/;

function valueType(values: string[]): GenericValueType {
  const seen = values.map(v => v.trim()).filter(v => v !== '' && !/^(null|gap)$/i.test(v));
  if (seen.length && seen.every(v => /^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$|^[-+]?(nan|inf|infinity)$/i.test(v))) {
    return seen.every(v => /^-?\d+$/.test(v)) ? 'integer' : 'real';
  }
  if (seen.length && seen.every(v => /^(true|false)$/i.test(v))) {
    return 'boolean';
  }
  return 'string';
}

/** What the adapter would make of the table, with the config's mode and columns applied. */
export function describeCsv(records: string[][], config: GenericCsvConfig = {}): GenericCsvPreview {
  const [header = [], ...rows] = records;
  const roles: Partial<Record<GenericRole, string>> = {};
  for (const [role, column] of Object.entries(config.columns ?? {})) {
    if (column && header.includes(column)) {
      roles[role as GenericRole] = column;
    }
  }
  for (const column of header) {
    const role = ALIASES[normalize(column)];
    if (role && !roles[role] && !Object.values(roles).includes(column)) {
      roles[role] = column;
    }
  }
  const mode: GenericMode | null = config.mode ?? (roles.start ? 'activities' : roles.time ? 'resources' : null);
  const longForm = mode === 'resources' && !!roles.name && !!roles.value;
  let problem = '';
  if (!header.length) {
    problem = 'The file is empty.';
  } else if (!mode) {
    problem = 'No start column (activities) or time column (resources) was recognized: choose them below.';
  } else if (mode === 'activities' && !roles.start) {
    problem = 'Choose the start column.';
  } else if (mode === 'activities' && !roles.type && !roles.name) {
    problem = 'Choose the type or name column.';
  } else if (mode === 'resources' && !roles.time) {
    problem = 'Choose the time column.';
  }
  const column = (key: string) => rows.map(row => row[header.indexOf(key)] ?? '');
  let resources: GenericCsvPreview['resources'] = [];
  if (mode === 'resources' && longForm && roles.name && roles.value) {
    const names = [...new Set(column(roles.name).filter(Boolean))];
    resources = names.map(key => ({
      key,
      name: key,
      type: valueType(
        rows
          .filter(row => row[header.indexOf(roles.name!)] === key)
          .map(row => row[header.indexOf(roles.value!)] ?? ''),
      ),
      units: '',
    }));
  } else if (mode === 'resources') {
    resources = header
      .filter(key => key !== roles.time)
      .map(key => {
        const units = HEADER_UNITS.exec(key);
        return { key, name: units?.[1] ?? key, type: valueType(column(key)), units: units?.[2].trim() ?? '' };
      });
  }
  return { header, longForm, mode, problem, resources, roles, rows };
}

/** Whether a file is read by the generic CSV adapter (by its name: the worker probes the content). */
export function isCsvFile(name: string): boolean {
  return /\.(csv|tsv)$/i.test(name);
}
