import type { PreviewPost } from "./preview.js";
import { buildTelegramPreview } from "./telegram-preview.js";

// Keep video captions small and split long descriptions, including text-only
// fallbacks when media preparation fails.
export function buildBilibiliSendPosts(post: PreviewPost): PreviewPost[] {
  const hasMedia = post.media.length > 0;
  if (buildTelegramPreview(post).text.length <= (hasMedia ? 1024 : 4096)) {
    return [post];
  }
  const result: PreviewPost[] = hasMedia ? [{ ...post, text: "" }] : [];
  const textPost = { ...post, media: [], text: "", cleanupPaths: [] };
  const chunkLimit = Math.min(
    3000,
    4096 - buildTelegramPreview(textPost).text.length,
  );
  const characters = Array.from(post.text);
  let chunk = "";
  for (const character of characters) {
    if (chunk.length + character.length > chunkLimit) {
      result.push({ ...textPost, text: chunk });
      chunk = "";
    }
    chunk += character;
  }
  if (chunk !== "") result.push({ ...textPost, text: chunk });
  return result;
}
