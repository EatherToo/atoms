/** Platform-neutral message content contracts; no validation/runtime imports. */
export type ImageMediaType =
  | "image/png"
  | "image/jpeg"
  | "image/gif"
  | "image/webp";
export interface ImageOptions {
  detail?: "auto" | "low" | "high";
  alt?: string;
}
export interface ImagePart extends ImageOptions {
  type: "image";
  source:
    | { type: "base64"; mediaType: ImageMediaType; data: string }
    | { type: "url"; url: string };
}
export interface TextPart {
  type: "text";
  text: string;
}
export type MessagePart = TextPart | ImagePart;
export type MessageContent = string | readonly MessagePart[];
