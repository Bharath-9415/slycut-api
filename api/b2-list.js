const { getB2Accounts, authorizeB2 } = require("./_b2");

const METADATA_BASE = "https://dramabox-rest-api-node-roan.vercel.app/api/home";
const COVER_EXTENSIONS = [".jpg", ".jpeg", ".png", ".webp"];

async function fetchDramaMetadataMap() {
  const map = {};
  try {
    const pages = [1, 2];
    const responses = await Promise.allSettled(
      pages.map((p) => fetch(`${METADATA_BASE}?page=${p}&size=100&lang=en`))
    );
    for (const res of responses) {
      if (res.status !== "fulfilled" || !res.value.ok) continue;
      const json = await res.value.json();
      const items = Array.isArray(json.data) ? json.data : [];
      for (const item of items) {
        if (!item || !item.id) continue;
        const id = String(item.id);
        const tags = Array.isArray(item.tags)
          ? item.tags.map((t) => t.tagEnName || t.tagName).filter(Boolean)
          : [];
        map[id] = {
          title: item.name || "",
          cover: item.cover || "",
          description: item.introduction || "",
          categories: tags.slice(0, 3),
        };
      }
    }
  } catch {
    // Metadata lookup is best-effort; fallback to info.json or folder ID
  }
  return map;
}

async function fetchB2InfoJson(auth, bucket, fileName) {
  try {
    const encodedPath = fileName.split("/").map(encodeURIComponent).join("/");
    const res = await fetch(`${auth.downloadUrl}/file/${bucket}/${encodedPath}`, {
      headers: { Authorization: auth.authorizationToken },
      cache: "no-store",
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

/**
 * Lists all series folders and .mp4 episodes across all configured B2 accounts.
 * Reads optional <folder>/info.json and <folder>/cover.* files, and falls back
 * to DramaBox /api/home metadata for numeric series IDs.
 */
module.exports = async function handler(req, res) {
  const accounts = getB2Accounts();
  if (accounts.length === 0) {
    return res.status(500).json({ error: "B2 keys not configured" });
  }

  const proto = req.headers["x-forwarded-proto"] || "https";
  const host = req.headers["x-forwarded-host"] || req.headers.host;
  const baseUrl = `${proto}://${host}`;

  try {
    const metaPromise = fetchDramaMetadataMap();
    const allSeries = [];

    for (const account of accounts) {
      const auth = await authorizeB2(account);
      const listRes = await fetch(`${auth.apiUrl}/b2api/v2/b2_list_file_names`, {
        method: "POST",
        headers: {
          Authorization: auth.authorizationToken,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          bucketId: auth.allowed.bucketId,
          maxFileCount: 1000,
        }),
      });

      if (!listRes.ok) continue;
      const { files = [] } = await listRes.json();

      const seriesMap = {};
      for (const f of files) {
        const name = f.fileName || "";
        const parts = name.split("/");
        const seriesId = parts.length > 1 ? parts[0] : "default";
        const baseName = parts[parts.length - 1].toLowerCase();

        if (!seriesMap[seriesId]) {
          seriesMap[seriesId] = { episodes: [], infoFile: null, coverFile: null };
        }
        if (baseName.endsWith(".mp4")) {
          seriesMap[seriesId].episodes.push(name);
        } else if (baseName === "info.json") {
          seriesMap[seriesId].infoFile = name;
        } else if (COVER_EXTENSIONS.some((ext) => baseName === `cover${ext}`)) {
          seriesMap[seriesId].coverFile = name;
        }
      }

      const entries = Object.entries(seriesMap).filter(([, v]) => v.episodes.length > 0);
      const [metaMap, ...infoResults] = await Promise.all([
        metaPromise,
        ...entries.map(([, v]) =>
          v.infoFile ? fetchB2InfoJson(auth, account.bucket, v.infoFile) : Promise.resolve(null)
        ),
      ]);

      entries.forEach(([id, entry], idx) => {
        entry.episodes.sort();
        const info = infoResults[idx] || {};
        const apiMeta = metaMap[id] || {};
        const b2CoverUrl = entry.coverFile
          ? `${baseUrl}/api/b2?account=${encodeURIComponent(account.id)}&file=${encodeURIComponent(entry.coverFile)}`
          : "";

        allSeries.push({
          seriesId: id,
          title: info.title || apiMeta.title || `Drama ${id}`,
          cover: b2CoverUrl || info.cover || apiMeta.cover || "",
          description: info.description || apiMeta.description || "",
          categories: Array.isArray(info.categories) && info.categories.length > 0
            ? info.categories
            : (apiMeta.categories || []),
          episodes: entry.episodes.map((fileName, epIdx) => ({
            episodeNumber: epIdx + 1,
            videoUrl: `${baseUrl}/api/b2?account=${encodeURIComponent(account.id)}&file=${encodeURIComponent(fileName)}`,
          })),
        });
      });
    }

    return res.status(200).json({ series: allSeries });
  } catch (err) {
    return res.status(502).json({ error: err.message || "Failed to list B2 files" });
  }
};
