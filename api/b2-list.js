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
    // Metadata lookup is best-effort
  }
  return map;
}

async function fetchHfInfoJson(hfDataset, hfToken, fileName) {
  try {
    const encodedPath = fileName.split("/").map(encodeURIComponent).join("/");
    const res = await fetch(`https://huggingface.co/datasets/${hfDataset}/resolve/main/${encodedPath}`, {
      headers: { Authorization: `Bearer ${hfToken}` },
      cache: "no-store",
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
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

function groupFiles(fileNames) {
  const seriesMap = {};
  for (const name of fileNames) {
    const parts = name.split("/");
    if (parts.length < 2) continue;
    const seriesId = parts[0];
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
  return Object.entries(seriesMap).filter(([, v]) => v.episodes.length > 0);
}

/**
 * Lists all series folders and .mp4 episodes from Hugging Face (when HF_TOKEN is set)
 * or falls back to Backblaze B2.
 */
module.exports = async function handler(req, res) {
  const proto = req.headers["x-forwarded-proto"] || "https";
  const host = req.headers["x-forwarded-host"] || req.headers.host;
  const baseUrl = `${proto}://${host}`;

  const hfToken = process.env.HF_TOKEN;
  const hfDataset = process.env.HF_DATASET || "Slycut/slycut-videos";
  const metaPromise = fetchDramaMetadataMap();

  if (hfToken) {
    try {
      const treeRes = await fetch(
        `https://huggingface.co/api/datasets/${hfDataset}/tree/main?recursive=true`,
        { headers: { Authorization: `Bearer ${hfToken}` }, cache: "no-store" }
      );
      if (!treeRes.ok) {
        return res.status(502).json({ error: `HF tree failed (${treeRes.status})` });
      }
      const tree = await treeRes.json();
      const fileNames = (Array.isArray(tree) ? tree : [])
        .filter((item) => item && item.type === "file" && item.path)
        .map((item) => item.path);

      const entries = groupFiles(fileNames);
      const [metaMap, ...infoResults] = await Promise.all([
        metaPromise,
        ...entries.map(([, v]) =>
          v.infoFile ? fetchHfInfoJson(hfDataset, hfToken, v.infoFile) : Promise.resolve(null)
        ),
      ]);

      const allSeries = entries.map(([id, entry], idx) => {
        entry.episodes.sort();
        const info = infoResults[idx] || {};
        const apiMeta = metaMap[id] || {};
        const hfCoverUrl = entry.coverFile
          ? `${baseUrl}/api/b2?file=${encodeURIComponent(entry.coverFile)}`
          : "";

        return {
          seriesId: id,
          title: info.title || apiMeta.title || `Drama ${id}`,
          cover: hfCoverUrl || info.cover || apiMeta.cover || "",
          description: info.description || apiMeta.description || "",
          categories: Array.isArray(info.categories) && info.categories.length > 0
            ? info.categories
            : (apiMeta.categories || []),
          episodes: entry.episodes.map((fileName, epIdx) => ({
            episodeNumber: epIdx + 1,
            videoUrl: `${baseUrl}/api/b2?file=${encodeURIComponent(fileName)}`,
          })),
        };
      });

      return res.status(200).json({ series: allSeries });
    } catch (err) {
      return res.status(502).json({ error: err.message || "Failed to list HF files" });
    }
  }

  // Fallback to Backblaze B2
  const accounts = getB2Accounts();
  if (accounts.length === 0) {
    return res.status(500).json({ error: "Storage keys not configured" });
  }

  try {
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
      const entries = groupFiles(files.map((f) => f.fileName || ""));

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
