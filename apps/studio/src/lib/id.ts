import { AtomsError } from "./errors";

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-";

/** 本地实体 id：21 位 URL 安全随机串。 */
export function newId(length = 21): string {
  if (!Number.isInteger(length) || length < 1) {
    throw new AtomsError("INVALID_ID_LENGTH", `id 长度必须是不小于 1 的整数：${length}`);
  }
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  let id = "";
  for (const byte of bytes) id += ALPHABET[byte % ALPHABET.length];
  return id;
}
