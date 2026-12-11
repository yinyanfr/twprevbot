export type BilibiliCommandRunner = (
  file: string,
  args: string[],
) => Promise<{ stdout: string; stderr: string }>;

type ProbeStream = {
  codec_type?: string;
  width?: number;
  height?: number;
  duration?: string;
  sample_aspect_ratio?: string;
  tags?: { rotate?: string };
  side_data_list?: Array<{ rotation?: number }>;
  disposition?: { attached_pic?: number };
};

export function bilibiliDisplayDimensions(stream: ProbeStream): {
  width: number;
  height: number;
} {
  const width = stream.width ?? 0;
  const height = stream.height ?? 0;
  if (
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0
  ) {
    throw new Error("Bilibili video has invalid dimensions");
  }
  const [num, den] = (stream.sample_aspect_ratio ?? "1:1")
    .split(":")
    .map(Number);
  const sar =
    num && den && Number.isFinite(num / den) && num > 0 && den > 0
      ? num / den
      : 1;
  const rawRotation =
    stream.side_data_list?.find((side) => side.rotation !== undefined)
      ?.rotation ?? Number(stream.tags?.rotate ?? 0);
  const rotation = Number.isFinite(rawRotation) ? rawRotation : 0;
  const radians = (rotation * Math.PI) / 180;
  // Account for display matrix rotation AND non-square pixels. Dimensions in
  // Telegram describe the displayed frame, not the encoded storage rectangle.
  return {
    width: Math.max(
      1,
      Math.round(
        Math.abs(width * sar * Math.cos(radians)) +
          Math.abs(height * Math.sin(radians)),
      ),
    ),
    height: Math.max(
      1,
      Math.round(
        Math.abs(width * sar * Math.sin(radians)) +
          Math.abs(height * Math.cos(radians)),
      ),
    ),
  };
}

export async function probeBilibiliVideo(
  path: string,
  run: BilibiliCommandRunner,
  ffprobePath = "ffprobe",
  requireAudio = false,
): Promise<{ width: number; height: number; duration?: number }> {
  const { stdout } = await run(ffprobePath, [
    "-v",
    "error",
    "-show_streams",
    "-show_format",
    "-of",
    "json",
    path,
  ]);
  const info = JSON.parse(stdout) as {
    streams?: ProbeStream[];
    format?: { duration?: string };
  };
  const video = info.streams?.find(
    (stream) =>
      stream.codec_type === "video" && stream.disposition?.attached_pic !== 1,
  );
  if (
    video === undefined ||
    (requireAudio && !info.streams?.some((s) => s.codec_type === "audio"))
  ) {
    throw new Error("Prepared Bilibili video is missing expected tracks");
  }
  const duration = Number(info.format?.duration ?? video.duration);
  return {
    ...bilibiliDisplayDimensions(video),
    ...(Number.isFinite(duration) && duration > 0
      ? { duration: Math.ceil(duration) }
      : {}),
  };
}
