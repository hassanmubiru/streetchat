/**
 * Row casting helpers. The PostgreSQL wire protocol returns all values as
 * text (or null), so explicit casts are applied at the persistence boundary.
 * With `noUncheckedIndexedAccess` enabled, index access yields `undefined`,
 * which is normalized to `null` by every cast.
 */

type Raw = string | null | undefined;

export const cast = {
  text(v: Raw): string | null {
    return v ?? null;
  },
  textOrEmpty(v: Raw): string {
    return v ?? '';
  },
  int(v: Raw): number | null {
    if (v === null || v === undefined) return null;
    const n = Number(v);
    return Number.isNaN(n) ? null : n;
  },
  intOrZero(v: Raw): number {
    return cast.int(v) ?? 0;
  },
  float(v: Raw): number | null {
    if (v === null || v === undefined) return null;
    const n = Number(v);
    return Number.isNaN(n) ? null : n;
  },
  bool(v: Raw): boolean | null {
    if (v === null || v === undefined) return null;
    return v === 't' || v === 'true' || v === '1';
  },
  boolOrFalse(v: Raw): boolean {
    return cast.bool(v) ?? false;
  },
  date(v: Raw): Date | null {
    if (v === null || v === undefined) return null;
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? null : d;
  },
  json<T = unknown>(v: Raw): T | null {
    if (v === null || v === undefined) return null;
    try {
      return JSON.parse(v) as T;
    } catch {
      return null;
    }
  },
  jsonOrEmpty<T = Record<string, unknown>>(v: Raw): T {
    return (cast.json(v) ?? {}) as T;
  },
};

/**
 * Map a raw wire row to a typed object using a per-column cast map. Defs keys
 * are the typed object's property names (camelCase); each is matched against
 * the row by both its exact name and its snake_case form (e.g. `passwordHash`
 * resolves the `password_hash` column). Columns without a cast fall through as
 * raw text under their original column name.
 */
export function mapRow<T extends object>(
  row: Record<string, string | null>,
  defs: Partial<Record<keyof T, (v: Raw) => unknown>>,
): T {
  const out: Record<string, unknown> = {};
  for (const [col, raw] of Object.entries(row)) {
    const key = defs[col as keyof T] !== undefined ? col : snakeToCamel(col);
    const fn = defs[key as keyof T];
    out[key] = fn ? fn(raw) : raw;
  }
  return out as T;
}

export function mapRows<T extends object>(
  rows: Record<string, string | null>[],
  defs: Partial<Record<keyof T, (v: Raw) => unknown>>,
): T[] {
  return rows.map((r) => mapRow<T>(r, defs));
}

/**
 * Render a JS array as a PostgreSQL array literal (the wire driver passes
 * parameters as plain text, so `['a','b']` must become `{a,b}`).
 */
export function pgArray(values: readonly unknown[]): string {
  return `{${values
    .map((v) => {
      const s = String(v);
      if (s.includes('"') || s.includes('\\') || s.includes(',') || s.includes('{') || s.includes('}')) {
        return `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
      }
      return s;
    })
    .join(',')}}`;
}

/** Convert `created_at` → `createdAt`. */
export function snakeToCamel(col: string): string {
  return col.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());
}
