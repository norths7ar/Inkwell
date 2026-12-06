import { useEffect, useState } from "react";

import type { CoverPalette } from "./types";

const neutralPalette: CoverPalette = { color: "#292827", light: "#aaa69f" };
const paletteRequests = new Map<string, Promise<CoverPalette>>();

// Sample cover pixels at a fixed size, independently of scene rendering.
async function extractCoverPalette(coverUrl: string): Promise<CoverPalette> {
  const image = new Image();
  image.src = coverUrl;
  await image.decode();

  const canvas = document.createElement("canvas");
  canvas.width = 48;
  canvas.height = 72;
  const context = canvas.getContext("2d");
  if (!context) return neutralPalette;
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
  const buckets = new Map<string, { r: number; g: number; b: number; n: number; weight: number }>();
  for (let index = 0; index < data.length; index += 4) {
    const r = data[index] ?? 0;
    const g = data[index + 1] ?? 0;
    const b = data[index + 2] ?? 0;
    const brightness = (r + g + b) / 3;
    if (brightness < 28 || brightness > 232) continue;
    const key = `${r >> 5},${g >> 5},${b >> 5}`;
    const bucket = buckets.get(key) ?? { r: 0, g: 0, b: 0, n: 0, weight: 0 };
    bucket.r += r;
    bucket.g += g;
    bucket.b += b;
    bucket.n++;
    bucket.weight += 1 + (Math.max(r, g, b) - Math.min(r, g, b)) / 90;
    buckets.set(key, bucket);
  }

  const dominant = [...buckets.values()].sort((a, b) => b.weight - a.weight).slice(0, 4);
  const total = dominant.reduce((sum, bucket) => sum + bucket.n, 0) || 1;
  const channelNames = ["r", "g", "b"] as const;
  const channels = channelNames.map(
    (channel) => dominant.reduce((sum, bucket) => sum + bucket[channel], 0) / total,
  );
  return {
    color: `rgb(${channels.map((value) => Math.round(value * 0.32 + 10)).join(" ")})`,
    light: `rgb(${channels.map((value) => Math.round(value * 0.68 + 68)).join(" ")})`,
  };
}

export function getCoverPalette(coverUrl: string): Promise<CoverPalette> {
  const cached = paletteRequests.get(coverUrl);
  if (cached) return cached;

  const request = extractCoverPalette(coverUrl).catch(() => neutralPalette);
  paletteRequests.set(coverUrl, request);
  return request;
}

export function useCoverPalette(coverUrl?: string, palette?: CoverPalette): CoverPalette {
  const [sample, setSample] = useState<{ coverUrl: string; palette: CoverPalette }>();

  useEffect(() => {
    if (!coverUrl) return;
    let active = true;
    void getCoverPalette(coverUrl).then((result) => {
      if (active) setSample({ coverUrl, palette: result });
    });
    return () => {
      active = false;
    };
  }, [coverUrl]);

  if (!coverUrl) return palette ?? neutralPalette;
  return sample?.coverUrl === coverUrl ? sample.palette : neutralPalette;
}
