const COVER_EXTENSIONS = [".jpg", ".jpeg", ".png", ".webp"];

async function fetchHfInfoJson(hfDataset, hfToken, fileName) {
  try {
    const encodedPath = fileName.split("/").map(encodeURIComponent).join("/");
    const res = await fetch(`https://huggingface.co/datasets/${hfDataset}/resolve/main/${encodedPath}`, {
      headers: { Authorization: `Bearer ${hfToken}` },
      cache: "no-store",
    });
    return res.ok ? await res.json() : null;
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
 * Lists all series folders, covers, info.json, and .mp4 episodes exclusively from Hugging Face.
 */
module.exports = async function handler(req, res) {
  const hfToken = process.env.HF_TOKEN;
  const hfDataset = process.env.HF_DATASET || "Slycut/slycut-videos";
  if (!hfToken) {
    return res.status(500).json({ error: "HF_TOKEN not configured" });
  }

  const proto = req.headers["x-forwarded-proto"] || "https";
  const host = req.headers["x-forwarded-host"] || req.headers.host;
  const baseUrl = `${proto}://${host}`;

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
    const infoResults = await Promise.all(
      entries.map(([, v]) =>
        v.infoFile ? fetchHfInfoJson(hfDataset, hfToken, v.infoFile) : Promise.resolve(null)
      )
    );

    const series = entries.map(([id, entry], idx) => {
      entry.episodes.sort();
      const info = infoResults[idx] || {};
      const hfCoverUrl = entry.coverFile
        ? `${baseUrl}/api/b2?file=${encodeURIComponent(entry.coverFile)}`
        : "";

      return {
        seriesId: id,
        title: info.title || `Drama ${id}`,
        cover: hfCoverUrl || info.cover || "",
        description: info.description || "",
        categories: Array.isArray(info.categories) ? info.categories : [],
        episodes: entry.episodes.map((fileName, epIdx) => ({
          episodeNumber: epIdx + 1,
          videoUrl: `${baseUrl}/api/b2?file=${encodeURIComponent(fileName)}`,
        })),
      };
    });

    return res.status(200).json({ series });
  } catch (err) {
    return res.status(502).json({ error: err.message || "Failed to list HF files" });
  }
};
