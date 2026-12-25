/**
 * Safe, read-only XVideos metadata connectivity test.
 * Fetches one public listing page and prints up to 10 metadata records.
 * Never sends data to the DOFILES Worker or changes D1.
 */
import xvideos from "@rodrigogs/xvideos";

function clean(value, max = 240) {
  return String(value ?? "").replace(/[\r\n\t]+/g, " ").trim().slice(0, max);
}

async function main() {
  xvideos.configure({ minRequestIntervalMs: 1500 });
  const page = await xvideos.videos.fresh({ page: 1 });
  if (!Array.isArray(page.videos)) {
    throw new Error("Format daftar video tidak dikenali.");
  }

  const videos = page.videos.slice(0, 10).map((item) => {
    const id = clean(item.videoId, 80);
    const url = clean(item.url, 1000);
    const thumbnail = clean(item.thumbnailUrl, 2000);

    if (!id || !/^[0-9]+$/.test(id)) return null;
    if (!/^https:\/\/www\.xvideos\.com\//i.test(url)) return null;
    if (!/^https:\/\//i.test(thumbnail)) return null;

    return {
      id,
      title: clean(item.title),
      duration: clean(item.duration),
      thumbnail,
      embed_url: `https://www.xvideos.com/embedframe/${id}`
    };
  }).filter(Boolean);

  console.log(JSON.stringify({
    success: videos.length > 0,
    mode: "READ_ONLY_TEST",
    fetched: page.videos.length,
    valid: videos.length,
    hasNextPage: typeof page.hasNext === "function" ? page.hasNext() : null,
    videos
  }, null, 2));

  if (videos.length === 0) {
    throw new Error("Tidak ada data video valid; D1 tetap tidak disentuh.");
  }
}

main().catch((error) => {
  console.error("XVIDEOS TEST FAILED:", error?.message || String(error));
  process.exit(1);
});
