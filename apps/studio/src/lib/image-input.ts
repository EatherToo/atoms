import { AtomsError } from "./errors";
import { newId } from "./id";
import type { MessageImage } from "../store/types";

export const IMAGE_ACCEPT = "image/png,image/jpeg,image/gif,image/webp";
export const MAX_CHAT_IMAGES = 4;
export const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
export const MAX_TOTAL_IMAGE_BYTES = 8 * 1024 * 1024;

const SUPPORTED_MIME = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

export function isSupportedImageType(type: string): boolean {
  return SUPPORTED_MIME.has(type.toLowerCase());
}

export function imageDataUrlBytes(dataUrl: string): number {
  const comma = dataUrl.indexOf(",");
  if (comma < 0) return 0;
  const base64 = dataUrl.slice(comma + 1);
  const padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor((base64.length * 3) / 4) - padding);
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let index = 0; index < bytes.length; index += 8192) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 8192));
  }
  return btoa(binary);
}

async function fileBytes(file: File): Promise<Uint8Array> {
  if (typeof file.arrayBuffer === "function") return new Uint8Array(await file.arrayBuffer());
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
    reader.onerror = () => reject(new AtomsError("IMAGE_INVALID", "读取图片失败"));
    reader.readAsArrayBuffer(file);
  });
}

export function validateImageFile(file: File): string | null {
  if (!isSupportedImageType(file.type)) return "仅支持 PNG / JPEG / GIF / WebP 图片";
  if (file.size > MAX_IMAGE_BYTES) return "单张图片不能超过 4MB";
  return null;
}

export async function readImageFile(file: File): Promise<MessageImage> {
  const issue = validateImageFile(file);
  if (issue) throw new AtomsError("IMAGE_INVALID", issue);
  const bytes = await fileBytes(file);
  const mime = file.type.toLowerCase();
  const dataUrl = `data:${mime};base64,${bytesToBase64(bytes)}`;
  return { id: newId(), mime, dataUrl };
}

export function imageFilesFromClipboard(data: DataTransfer | null): File[] {
  if (!data) return [];
  const files: File[] = [];
  for (let index = 0; index < data.items.length; index += 1) {
    const item = data.items[index];
    if (!item || item.kind !== "file" || !item.type.startsWith("image/")) continue;
    const file = item.getAsFile();
    if (file) files.push(file);
  }
  if (files.length === 0 && data.files) {
    for (const file of Array.from(data.files)) {
      if (file.type.startsWith("image/")) files.push(file);
    }
  }
  return files;
}

export interface ImageBatchResult {
  images: MessageImage[];
  error?: string;
}

export function appendImageBatch(
  current: MessageImage[],
  incoming: MessageImage[],
  maxImages = MAX_CHAT_IMAGES,
): ImageBatchResult {
  const next = [...current];
  let totalBytes = next.reduce((sum, image) => sum + imageDataUrlBytes(image.dataUrl), 0);
  for (const image of incoming) {
    if (next.length >= maxImages) return { images: next, error: `最多添加 ${maxImages} 张图片` };
    const bytes = imageDataUrlBytes(image.dataUrl);
    if (totalBytes + bytes > MAX_TOTAL_IMAGE_BYTES) return { images: next, error: "图片总大小不能超过 8MB" };
    if (!next.some((item) => item.dataUrl === image.dataUrl)) {
      next.push(image);
      totalBytes += bytes;
    }
  }
  return { images: next };
}
