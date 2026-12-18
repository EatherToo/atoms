import { AtomsError } from "./errors";

const blocked = /^(?:node_modules|dist|\.git|__proto__|constructor|prototype)$/i;
const encoder = new TextEncoder();

export function sourceEntries(files: Record<string, string>): [string, string][] {
  const paths = Object.keys(files).sort();
  if (paths.length === 0 || paths.length > 500) {
    throw new AtomsError("INVALID_SOURCE_COUNT", "工程应有 1 到 500 个文件");
  }
  const keys = new Set(paths.map(path => path.normalize("NFC").toLowerCase()));
  if (keys.size !== paths.length) throw new AtomsError("INVALID_SOURCE_PATH", "工程文件名冲突");
  let bytes = 0;
  return paths.map(path => {
    const parts = path.split("/");
    const key = path.normalize("NFC").toLowerCase();
    if (encoder.encode(path).byteLength > 1024 || /[\\:\x00-\x1f]/.test(path) ||
        parts.some(part => !part || /[. ]$/.test(part) || blocked.test(part)) ||
        key.split("/").some((_, i, parts) => keys.has(parts.slice(0, i).join("/")))) {
      throw new AtomsError("INVALID_SOURCE_PATH", `不允许的工程路径：${path}`);
    }
    const text = files[path];
    if (typeof text !== "string") throw new AtomsError("INVALID_SOURCE", "工程文件必须是文本");
    bytes += encoder.encode(text).length;
    if (bytes > 5 * 1024 * 1024) throw new AtomsError("SOURCE_TOO_LARGE", "工程超过 5 MiB");
    return [path, text];
  });
}
