import { assertJson, SDKError } from './contracts.js';
import { MAX_MESSAGE_BYTES, MAX_STRUCTURED_PAYLOAD_BYTES } from './payload-limits.js';

import type { ImageMediaType, ImageOptions, ImagePart, TextPart, MessagePart, MessageContent } from './content-types.js';
export type { ImageMediaType, ImageOptions, ImagePart, TextPart, MessagePart, MessageContent } from './content-types.js';
export const IMAGE_LIMITS = Object.freeze({
  maxImageBytes: 4 * 1024 * 1024,
  maxTotalImageBytesPerMessage: 8 * 1024 * 1024,
  maxTotalImageBytesPerRequest: 16 * 1024 * 1024,
  maxImagesPerMessage: 10,
  maxImagesPerRequest: 20,
  maxPartsPerMessage: 128,
  maxTextBytes: 1_048_576,
  maxMessageBytes: MAX_MESSAGE_BYTES,
  maxRequestBytes: MAX_STRUCTURED_PAYLOAD_BYTES,
  maxJournalCommandBytes: MAX_STRUCTURED_PAYLOAD_BYTES
});
const supported = new Set<ImageMediaType>(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
const imageError = (message: string) => new SDKError('INVALID_IMAGE', message);
function checkedOptions(options: ImageOptions): ImageOptions {
  if (options.detail !== undefined && !['auto', 'low', 'high'].includes(options.detail)) throw imageError('Invalid image detail hint');
  if (options.alt !== undefined && (typeof options.alt !== 'string' || options.alt.length > 1024)) throw imageError('Invalid image alternative text');
  return { ...(options.detail !== undefined ? { detail: options.detail } : {}), ...(options.alt !== undefined ? { alt: options.alt } : {}) };
}
function detectMediaType(bytes: Uint8Array): ImageMediaType {
  const prefix = (...values: number[]) => values.every((value, i) => bytes[i] === value);
  if (prefix(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png';
  if (prefix(0xff, 0xd8, 0xff)) return 'image/jpeg';
  if (bytes.length >= 6 && ['GIF87a', 'GIF89a'].includes(String.fromCharCode(...bytes.subarray(0, 6)))) return 'image/gif';
  if (bytes.length >= 12 && prefix(0x52, 0x49, 0x46, 0x46) && String.fromCharCode(...bytes.subarray(8, 12)) === 'WEBP') return 'image/webp';
  throw imageError('Unsupported image format or signature');
}
function encodeBytes(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(binary);
}
function decodeBase64(data: string): Uint8Array {
  if (typeof data !== 'string' || !data || data.length % 4 !== 0 || /[^A-Za-z0-9+/=]/.test(data)) throw imageError('Image data must be canonical base64');
  if (data.length > Math.ceil(IMAGE_LIMITS.maxImageBytes / 3) * 4) throw new SDKError('IMAGE_LIMIT', 'Image size limit exceeded');
  let decoded: string;
  try { decoded = atob(data); if (btoa(decoded) !== data) throw new Error('Noncanonical'); }
  catch { throw imageError('Image data must be canonical base64'); }
  if (decoded.length > IMAGE_LIMITS.maxImageBytes) throw new SDKError('IMAGE_LIMIT', 'Image size limit exceeded');
  return Uint8Array.from(decoded, char => char.charCodeAt(0));
}
export function imageFromBase64(data: string, mediaType: ImageMediaType, options: ImageOptions = {}): ImagePart {
  if (!supported.has(mediaType)) throw imageError('Unsupported image MIME type');
  const bytes = decodeBase64(data);
  if (detectMediaType(bytes) !== mediaType) throw imageError('Image MIME type does not match the file signature');
  return { type: 'image', source: { type: 'base64', mediaType, data }, ...checkedOptions(options) };
}
export function imageFromBytes(bytes: Uint8Array, mediaType?: ImageMediaType, options: ImageOptions = {}): ImagePart {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength > IMAGE_LIMITS.maxImageBytes) throw new SDKError('IMAGE_LIMIT', 'Invalid or oversized image bytes');
  const detected = detectMediaType(bytes);
  if (mediaType !== undefined && mediaType !== detected) throw imageError('Image MIME type does not match the file signature');
  return { type: 'image', source: { type: 'base64', mediaType: detected, data: encodeBytes(bytes) }, ...checkedOptions(options) };
}
export function imageFromDataUrl(url: string, options: ImageOptions = {}): ImagePart {
  if (typeof url !== 'string' || url.length > Math.ceil(IMAGE_LIMITS.maxImageBytes / 3) * 4 + 100) throw new SDKError('IMAGE_LIMIT', 'Image data URL size limit exceeded');
  const comma = url.indexOf(',');
  const header = url.slice(0, comma);
  if (comma < 0 || !/^data:image\/(?:png|jpeg|gif|webp);base64$/.test(header)) throw imageError('Expected a supported image base64 data URL');
  return imageFromBase64(url.slice(comma + 1), header.slice(5, -7) as ImageMediaType, options);
}
export function imageFromUrl(url: string, options: ImageOptions = {}): ImagePart {
  if (typeof url !== 'string' || url.length > 8192 || /[\u0000-\u0020]/.test(url)) throw imageError('Invalid image URL');
  let parsed: URL;
  try { parsed = new URL(url); } catch { throw imageError('Invalid image URL'); }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) throw imageError('Image URLs must use HTTPS without embedded credentials; convert local Blob/data URLs to base64 first');
  return { type: 'image', source: { type: 'url', url: parsed.href }, ...checkedOptions(options) };
}
export async function imageFromBlob(blob: Blob, options: ImageOptions = {}): Promise<ImagePart> {
  if (!(blob instanceof Blob) || blob.size > IMAGE_LIMITS.maxImageBytes) throw new SDKError('IMAGE_LIMIT', 'Invalid or oversized image Blob');
  const mime = blob.type && blob.type !== 'application/octet-stream' ? blob.type : undefined;
  if (mime !== undefined && !supported.has(mime as ImageMediaType)) throw imageError('Unsupported image MIME type');
  return imageFromBytes(new Uint8Array(await blob.arrayBuffer()), mime as ImageMediaType | undefined, options);
}
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw imageError('Expected an image content object');
  return value as Record<string, unknown>;
}
function normalizeImage(value: unknown): ImagePart {
  const part = object(value), source = object(part.source);
  if (part.type !== 'image' || Object.keys(part).some(key => !['type', 'source', 'detail', 'alt'].includes(key))) throw imageError('Invalid image content part');
  const options = checkedOptions({ ...(part.detail !== undefined ? { detail: part.detail as ImageOptions['detail'] & string } : {}), ...(part.alt !== undefined ? { alt: part.alt as string } : {}) });
  if (source.type === 'base64') {
    if (Object.keys(source).some(key => !['type', 'mediaType', 'data'].includes(key))) throw imageError('Invalid image source');
    return imageFromBase64(source.data as string, source.mediaType as ImageMediaType, options);
  }
  if (source.type === 'url') {
    if (Object.keys(source).some(key => !['type', 'url'].includes(key))) throw imageError('Invalid image source');
    return imageFromUrl(source.url as string, options);
  }
  throw imageError('Unsupported image source');
}
export function imageByteLength(image: ImagePart): number {
  if (image.source.type === 'url') return 0; // Remote bytes are fetched by the model provider, never implicitly by the SDK.
  const data = image.source.data;
  return data.length / 4 * 3 - (data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0);
}
export function normalizeMessageContent(value: unknown, role: string = 'user'): MessageContent {
  assertJson(value, IMAGE_LIMITS.maxMessageBytes);
  if (typeof value === 'string') {
    if (new TextEncoder().encode(value).length > IMAGE_LIMITS.maxTextBytes) throw new SDKError('TEXT_LIMIT', 'Message text size limit exceeded');
    return value;
  }
  if (!Array.isArray(value) || value.length > IMAGE_LIMITS.maxPartsPerMessage) throw imageError('Expected bounded text/image content parts');
  const parts: MessagePart[] = [];
  let count = 0, bytes = 0, textBytes = 0;
  for (const raw of value) {
    const part = object(raw);
    if (part.type === 'text' && typeof part.text === 'string' && Object.keys(part).every(key => ['type', 'text'].includes(key))) {
      textBytes += new TextEncoder().encode(part.text).length;
      parts.push({ type: 'text', text: part.text });
    } else if (part.type === 'image') {
      if (!['user', 'tool'].includes(role)) throw imageError(`Image content is unsupported for the ${role} role`);
      const image = normalizeImage(part);
      count++; bytes += imageByteLength(image); parts.push(image);
    } else throw imageError('Unsupported message content part');
  }
  if (count > IMAGE_LIMITS.maxImagesPerMessage || bytes > IMAGE_LIMITS.maxTotalImageBytesPerMessage) throw new SDKError('IMAGE_LIMIT', 'Message image count or decoded byte limit exceeded');
  if (textBytes > IMAGE_LIMITS.maxTextBytes) throw new SDKError('TEXT_LIMIT', 'Message text size limit exceeded');
  return parts;
}
export function contentParts(content: MessageContent): readonly MessagePart[] {
  return typeof content === 'string' ? (content ? [{ type: 'text', text: content }] : []) : content;
}
export function messageText(content: MessageContent): string {
  return typeof content === 'string' ? content : content.filter((part): part is TextPart => part.type === 'text').map(part => part.text).join('\n');
}
export function messageImages(content: MessageContent): ImagePart[] {
  return contentParts(content).filter((part): part is ImagePart => part.type === 'image');
}
export function normalizeImageArray(value: unknown): ImagePart[] {
  if (!Array.isArray(value) || value.some(part => !part || typeof part !== 'object' || part.type !== 'image')) throw imageError('Expected an array containing only image parts');
  return messageImages(normalizeMessageContent(value, 'tool'));
}
export function normalizeUserInput(value: unknown): { content: MessageContent; clientRequestId?: string } {
  assertJson(value, IMAGE_LIMITS.maxMessageBytes);
  const input = object(value);
  if (Object.keys(input).some(key => !['text', 'content', 'images', 'clientRequestId'].includes(key))) throw new SDKError('INVALID_INPUT', 'Unknown user input field');
  if (input.clientRequestId !== undefined && (typeof input.clientRequestId !== 'string' || !input.clientRequestId || input.clientRequestId.length > 128)) throw new SDKError('INVALID_INPUT', 'Invalid client request ID');
  let raw: unknown;
  if (Object.hasOwn(input, 'content')) {
    if (Object.hasOwn(input, 'text') || Object.hasOwn(input, 'images')) throw new SDKError('INVALID_INPUT', 'Use content or text/images, not both');
    if (!Array.isArray(input.content)) throw new SDKError('INVALID_INPUT', 'User content must be an array of parts');
    raw = input.content;
  } else {
    if (input.text !== undefined && typeof input.text !== 'string') throw new SDKError('INVALID_INPUT', 'Expected text');
    if (input.images !== undefined) {
      const images = normalizeImageArray(input.images);
      raw = [...(input.text ? [{ type: 'text', text: input.text }] : []), ...images];
    } else raw = input.text;
  }
  const content = normalizeMessageContent(raw);
  if (!messageText(content).trim() && !messageImages(content).length) throw new SDKError('INVALID_INPUT', 'Input is empty');
  return { content, ...(typeof input.clientRequestId === 'string' ? { clientRequestId: input.clientRequestId } : {}) };
}
export function validateImageMessages(messages: readonly { role: string; content: MessageContent }[], supportsImages?: boolean): void {
  let count = 0, bytes = 0;
  for (const message of messages) {
    const content = normalizeMessageContent(message.content, message.role);
    for (const image of messageImages(content)) { count++; bytes += imageByteLength(image); }
  }
  if (count && supportsImages === false) throw new SDKError('IMAGES_UNSUPPORTED', 'The selected model adapter does not support image/vision input');
  if (count > IMAGE_LIMITS.maxImagesPerRequest || bytes > IMAGE_LIMITS.maxTotalImageBytesPerRequest) throw new SDKError('IMAGE_LIMIT', 'Request image count or decoded byte limit exceeded');
}
