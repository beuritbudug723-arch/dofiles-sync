/**
 * Read-only XVideos metadata normalization test.
 * Does not contact the Worker and never changes D1.
 */
import xvideos from "@rodrigogs/xvideos";

function clean(value, max = 500) {
  return String(value ?? "").replace(/[\r\n\t]+/g, " ").trim().slice(0, max);
}

function normalize(item) {
  const rawId = clean(item?.videoId, 120);
  // The library returns IDs in the form "video.<id>".
  const id = rawId.replace(/^video\./i, "");
  const sourceUrl = clean(item?.url, 1000);
  const thumbnail = clean(item?.thumbnailUrl, 1000);
  const title = clean(item?.title, 300);
  const duration = clean(item?.duration, 50);

  let sourceUrlOk = false;
  let thumbnailOk = false;
  try {
    const u = new URL(sourceUrl);
    sourceUrlOk = u.protocol === "https:" &&
      u.hostname === "www.xvideos.com" &&
      u.pathname.includes("/video." + id + "/");
  } catch {}
  try {
    const u = new URL(thumbnail);
    thumbnailOk = u.protocol === "https:" &&
      /(^|\.)xvideos-cdn\.com$/i.test(u.hostname);
  } catch {}

  const idOk = /^[a-zA-Z0-9_-]+$/.test(id) && id.length > 0;
  const embedUrl = idOk ? `https://www.xvideos.com/embedframe/${id}` : "";

  return {
    rawId,
    id,
    idOk,
    titlePresent: title.length > 0,
    duration,
    thumbnailHost: (() => { try { return new URL(thumbnail).hostname; } catch { return ""; } })(),
    thumbnailOk,
    sourceHost: (() => { try { return new URL(sourceUrl).hostname; } catch { return ""; } })(),
    sourceUrlOk,
    candidateEmbedUrl: embedUrl,
    metadataValid: idOk && title.length > 0 && thumbnailOk && sourceUrlOk
  };
}

async function main() {
  xvideos.configure({ minRequestIntervalMs: 1500 });
  const page = await xvideos.videos.fresh({ page: 1 });

  if (!Array.isArray(page.videos)) {
    throw new Error("Response tidak memiliki array videos.");
  }

  const normalized = page.videos.map(normalize);
  const valid = normalized.filter((v) => v.metadataValid);

  console.log(JSON.stringify({
    success: valid.length > 0,
    mode: "READ_ONLY_NORMALIZATION_TEST",
    fetched: page.videos.length,
    valid: valid.length,
    invalid: page.videos.length - valid.length,
    hasNextPage: page.hasNext(),
    samples: normalized.slice(0, 3)
  }, null, 2));

  if (valid.length === 0) {
    throw new Error("Metadata belum lolos validasi; D1 tetap tidak disentuh.");
  }
}

main().catch((error) => {
  console.error("XVIDEOS NORMALIZATION TEST FAILED:", error?.message || String(error));
  process.exit(1);
});
