import { open } from 'node:fs/promises';
import { IMAGE_LIMITS, imageFromBytes } from '../images.js';
import type { ImageOptions, ImagePart } from '../images.js';
import { SDKError } from '../contracts.js';

/** Explicit caller-selected local file; model-facing reads must apply workspace path policy first. */
export async function imageFromFile(path: string, options: ImageOptions & { signal?: AbortSignal } = {}): Promise<ImagePart> {
  options.signal?.throwIfAborted();
  const file = await open(path, 'r');
  try {
    const info = await file.stat();
    if (!info.isFile()) throw new SDKError('INVALID_IMAGE_FILE', 'Image input must be a regular file');
    if (info.size > IMAGE_LIMITS.maxImageBytes) throw new SDKError('IMAGE_LIMIT', 'Image file size limit exceeded');
    const bytes = new Uint8Array(info.size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      options.signal?.throwIfAborted();
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, null);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset !== info.size) throw new SDKError('IMAGE_FILE_CHANGED', 'Image file changed during the bounded read');
    options.signal?.throwIfAborted();
    return imageFromBytes(bytes.subarray(0, offset), undefined, {
      ...(options.detail !== undefined ? { detail: options.detail } : {}),
      ...(options.alt !== undefined ? { alt: options.alt } : {})
    });
  } finally { await file.close(); }
}
