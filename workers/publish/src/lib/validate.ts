import {
  AtomsDbError,
  MAX_INITIAL_DATA_BYTES,
  isPlainObject,
  uniqueKeysOf,
  validateRecord,
  type NormalizedManifest,
} from "@atoms/app-runtime/engine";
import { AppError } from "./errors.js";

export {
  AtomsDbError,
  applyInc,
  applyQuery,
  assertCollectionName,
  assertFieldName,
  isPlainObject,
  uniqueKeysOf,
  validateManifest,
  validatePatch,
  validateQuery,
  validateRecord,
  valueKey,
} from "@atoms/app-runtime/engine";

function seedError(message: string): never {
  throw new AppError(400, "SEED_DATA_INVALID", message);
}

/**
 * Validate `initialData` against the engine validator and the manifest:
 * collections must be declared, row counts bounded by maxRows, records by
 * validateRecord (field names/depth/4KB), unique keys unique, total JSON 300KB.
 */
export function validateInitialData(
  input: unknown,
  manifest: NormalizedManifest,
): Record<string, Record<string, unknown>[]> {
  if (input === undefined || input === null) return {};
  if (!isPlainObject(input)) seedError("initialData 必须是对象");

  const cleaned: Record<string, Record<string, unknown>[]> = {};
  for (const collection of Object.keys(input)) {
    const spec = Object.prototype.hasOwnProperty.call(manifest.collections, collection)
      ? manifest.collections[collection]
      : undefined;
    if (!spec) seedError(`initialData 含未声明集合：${collection}`);
    const rows = input[collection];
    if (!Array.isArray(rows)) seedError(`initialData 集合 ${collection} 必须是数组`);
    if (rows.length > spec.maxRows) {
      seedError(`initialData 集合 ${collection} 超过 maxRows`);
    }

    const records: Record<string, unknown>[] = [];
    const seen = new Set<string>();
    for (const row of rows) {
      let record: Record<string, unknown>;
      try {
        record = validateRecord(row);
      } catch (error) {
        if (error instanceof AtomsDbError) seedError(error.message);
        throw error;
      }
      for (const key of uniqueKeysOf(record, spec.unique)) {
        const combined = `${key.fields}\u0000${key.value}`;
        if (seen.has(combined)) {
          seedError(`initialData 集合 ${collection} 存在重复唯一键`);
        }
        seen.add(combined);
      }
      records.push(record);
    }
    cleaned[collection] = records;
  }

  const totalBytes = new TextEncoder().encode(JSON.stringify(cleaned)).length;
  if (totalBytes > MAX_INITIAL_DATA_BYTES) seedError("initialData 总量超过上限");
  return cleaned;
}
