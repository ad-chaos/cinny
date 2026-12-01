/**
 * Parses search operators out of a search term, e.g.
 * `simd parser in:hcsw from:@vortex:example.org after:01-08-2026 before:15-10-2026`.
 *
 * - `in:` / `from:` take a room / user (name, alias or id); quote values containing spaces.
 *   `in:all` searches every joined room instead of just the current space.
 * - `before:` / `after:` take a `DD-MM-YYYY` date (`/` or `.` also work) in local time.
 *   Both are exclusive: `before:15-10-2026` ends at the start of 15 Oct,
 *   `after:15-10-2026` starts after 15 Oct.
 * - Operators may repeat; repeated `in:` / `from:` values are combined (any of them).
 */

export type SearchOperatorKey = 'in' | 'from' | 'before' | 'after';

export type SearchOperator = {
  key: SearchOperatorKey;
  value: string;
  /** The operator exactly as written in the term, for removing it again. */
  raw: string;
  /** Why the operator's value is invalid, if it is. */
  error?: string;
};

export type SearchQuery = {
  /** The term with all operators removed. */
  text: string;
  /** All operators, in the order written; invalid ones carry an `error`. */
  operators: SearchOperator[];
  in: string[];
  from: string[];
  /** Only messages sent before this timestamp (ms, exclusive). */
  before?: number;
  /** Only messages sent at or after this timestamp (ms). */
  after?: number;
  /** Problems with operator values, for showing to the user. */
  errors: string[];
};

const OPERATOR_REGEX = /(^|\s)((in|from|before|after):(?:"([^"]*)"|(\S+)))/gi;

/** Parses `DD-MM-YYYY` (or with `/` or `.`) as midnight local time. */
export const parseSearchDate = (value: string): Date | undefined => {
  const match = value.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/);
  if (!match) return undefined;
  const [, d, m, y] = match.map(Number);
  const date = new Date(y, m - 1, d);
  // Reject overflowing dates such as 31-02-2026.
  if (date.getFullYear() !== y || date.getMonth() !== m - 1 || date.getDate() !== d) {
    return undefined;
  }
  return date;
};

export const parseSearchQuery = (term: string): SearchQuery => {
  const query: SearchQuery = { text: '', operators: [], in: [], from: [], errors: [] };

  const text = term.replace(OPERATOR_REGEX, (_match, _space, raw: string, rawKey, quoted, bare) => {
    const key = rawKey.toLowerCase() as SearchOperatorKey;
    const value: string = (quoted ?? bare ?? '').trim();
    const invalid = (error: string) => {
      query.errors.push(error);
      query.operators.push({ key, value, raw, error });
      return ' ';
    };
    if (!value) return invalid(`"${key}:" needs a value.`);

    if (key === 'in') query.in.push(value);
    else if (key === 'from') query.from.push(value);
    else {
      const date = parseSearchDate(value);
      if (!date) return invalid(`"${key}:${value}" is not a date. Use DD-MM-YYYY.`);
      if (key === 'before') {
        const ts = date.getTime();
        query.before = query.before === undefined ? ts : Math.min(query.before, ts);
      } else {
        const nextDay = new Date(date);
        nextDay.setDate(date.getDate() + 1);
        const ts = nextDay.getTime();
        query.after = query.after === undefined ? ts : Math.max(query.after, ts);
      }
    }
    query.operators.push({ key, value, raw });
    return ' ';
  });

  query.text = text.replace(/\s+/g, ' ').trim();
  if (query.before !== undefined && query.after !== undefined && query.after >= query.before) {
    query.errors.push('"after:" must be earlier than "before:".');
  }
  return query;
};

/** Where each operator appears in a piece of text. */
export const findOperators = (
  text: string
): { raw: string; start: number; end: number; incomplete: boolean }[] =>
  Array.from(text.matchAll(new RegExp(OPERATOR_REGEX.source, 'gi'))).map((match) => {
    const start = (match.index ?? 0) + match[1].length;
    return {
      raw: match[2],
      start,
      end: start + match[2].length,
      // An opening quote without its closing quote yet, e.g. `in:"fun` on the way to `in:"fun talk"`.
      incomplete: match[4] === undefined && (match[5] ?? '').startsWith('"'),
    };
  });

/** `in:` values that mean "every joined room". */
export const isEverywhere = (value: string): boolean => /^(all|everywhere)$/i.test(value);

/** Whether a timestamp falls inside the query's date range. */
export const inDateRange = (ts: number, range: { before?: number; after?: number }): boolean =>
  (range.before === undefined || ts < range.before) &&
  (range.after === undefined || ts >= range.after);
