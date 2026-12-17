import {
  AtomsDbError,
  validateManifest,
  type NormalizedManifest,
} from "@atoms/app-runtime/engine";
import { AppError } from "./errors.js";

/** Validate an incoming manifest (PUT) and turn engine errors into MANIFEST_INVALID. */
export function validateManifestForRelease(input: unknown): NormalizedManifest {
  try {
    return validateManifest(input);
  } catch (error) {
    if (error instanceof AtomsDbError) {
      throw new AppError(400, "MANIFEST_INVALID", error.message);
    }
    throw error;
  }
}

/** Parse a manifest stored in D1. Stored manifests should always be valid. */
export function parseStoredManifest(raw: string): NormalizedManifest {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new AppError(500, "INTERNAL_ERROR", "stored manifest is invalid");
  }
  try {
    return validateManifest(parsed);
  } catch (error) {
    if (error instanceof AtomsDbError) {
      throw new AppError(500, "INTERNAL_ERROR", "stored manifest is invalid");
    }
    throw error;
  }
}
