const FIELD_SEPARATOR = "\u001f";
const ESCAPED_SEPARATOR = "\u001e";

export function valueKey(fields: string[], record: Record<string, unknown>): string {
  return fields
    .map((field) => {
      const value = record[field];
      if (value === null || value === undefined) return "";
      return String(value).replaceAll(FIELD_SEPARATOR, ESCAPED_SEPARATOR);
    })
    .join(FIELD_SEPARATOR);
}

export function uniqueKeysOf(
  record: Record<string, unknown>,
  specs: string[][],
): { fields: string; value: string }[] {
  return specs.map((fields) => ({
    fields: fields.join(","),
    value: valueKey(fields, record),
  }));
}
