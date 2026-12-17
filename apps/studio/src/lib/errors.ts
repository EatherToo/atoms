// 带 code 的错误：Studio 侧所有失败路径统一抛它，不抛字符串（02 §8）。
export class AtomsError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "AtomsError";
    this.code = code;
  }
}
