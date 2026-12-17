import { describe, expect, it } from 'vitest';
import {
  IMAGE_LIMITS, imageFromBase64, imageFromBlob, imageFromBytes, imageFromDataUrl, imageFromUrl,
  messageText, normalizeMessageContent, normalizeUserInput, validateImageMessages
} from './images.js';
import { PNG_BASE64, PNG_BYTES } from './testing-images.js';

describe('portable image messages', () => {
  it('keeps existing text inputs unchanged and accepts ordered text/image parts', () => {
    expect(normalizeUserInput({ text: 'hello' }).content).toBe('hello');
    const image = imageFromBase64(PNG_BASE64, 'image/png', { detail: 'high' });
    const input = { content: [{ type: 'text', text: 'before' }, image, { type: 'text', text: 'after' }] } as const;
    expect(normalizeUserInput(input).content).toEqual(input.content);
    expect(messageText(input.content)).toBe('before\nafter');
  });

  it('supports image-only input and text + image convenience input', () => {
    const image = imageFromUrl('https://images.example/photo.png');
    expect(normalizeUserInput({ images: [image] }).content).toEqual([image]);
    expect(normalizeUserInput({ text: 'describe', images: [image] }).content).toEqual([{ type: 'text', text: 'describe' }, image]);
    expect(() => normalizeUserInput({ text: '', images: [] })).toThrow();
    expect(() => normalizeUserInput({ content: [], text: 'ambiguous' } as never)).toThrow();
  });

  it('converts bytes, data URLs and Blob/File input into the same persistent representation', async () => {
    const expected = imageFromBase64(PNG_BASE64, 'image/png');
    expect(imageFromBytes(PNG_BYTES)).toEqual(expected);
    expect(imageFromDataUrl(`data:image/png;base64,${PNG_BASE64}`)).toEqual(expected);
    expect(await imageFromBlob(new Blob([PNG_BYTES], { type: 'image/png' }))).toEqual(expected);
    expect(await imageFromBlob(new File([PNG_BYTES], 'photo.png', { type: 'image/png' }))).toEqual(expected);
  });

  it('validates canonical base64, supported MIME types and actual file signatures', () => {
    for (const data of ['not base64!', '', 'a'.repeat(5)]) expect(() => imageFromBase64(data, 'image/png')).toThrow();
    expect(() => imageFromBase64(PNG_BASE64, 'image/jpeg')).toThrow(/MIME|format|signature/i);
    expect(() => imageFromBase64(btoa('<svg/>'), 'image/svg+xml' as never)).toThrow();
    expect(() => imageFromDataUrl(`data:text/html;base64,${PNG_BASE64}`)).toThrow();
    expect(() => normalizeMessageContent([{ type: 'image', source: { type: 'base64', mediaType: 'image/png', data: PNG_BASE64 }, detail: 'extreme' }] as never)).toThrow();
  });

  it('accepts HTTPS references without fetching them and rejects transient/credentialed URLs', () => {
    expect(imageFromUrl('https://cdn.example/image.png?signature=abc').source).toEqual({ type: 'url', url: 'https://cdn.example/image.png?signature=abc' });
    for (const url of ['blob:https://example/id', 'javascript:alert(1)', 'file:///tmp/a.png', 'data:image/png;base64,x', 'http://example/a.png', 'https://user:secret@example/a.png']) {
      expect(() => imageFromUrl(url)).toThrow();
    }
  });

  it('enforces decoded image size, image counts and bounded JSON before persisting input', () => {
    const large = new Uint8Array(IMAGE_LIMITS.maxImageBytes + 1);
    large.set(PNG_BYTES.subarray(0, 8));
    expect(() => imageFromBytes(large)).toThrow(/limit|large|size/i);
    const image = imageFromBase64(PNG_BASE64, 'image/png');
    expect(() => normalizeUserInput({ images: Array.from({ length: IMAGE_LIMITS.maxImagesPerMessage + 1 }, () => image) })).toThrow(/limit|many/i);
    expect(() => normalizeUserInput({ content: [{ type: 'audio', data: 'x' }] } as never)).toThrow();
  });

  it('does not allow images to become system instructions or mutate after normalization', () => {
    const image = imageFromBase64(PNG_BASE64, 'image/png');
    const normalized = normalizeUserInput({ images: [image] });
    image.source = { type: 'url', url: 'https://changed.example/a.png' };
    expect(normalized.content).toEqual([imageFromBase64(PNG_BASE64, 'image/png')]);
    expect(() => validateImageMessages([{ role: 'system', content: [image] }])).toThrow(/system|role/i);
    expect(() => validateImageMessages([{ role: 'user', content: [image] }], false)).toThrow(/image|vision/i);
  });
});
