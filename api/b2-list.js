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

async function fetchFolderFiles(hfDataset, hfToken, folder) {
  try {
    const res = await fetch(
      `https://huggingface.co/api/datasets/${hfDataset}/tree/main/${encodeURIComponent(folder)}`,
      { headers: { Authorization: `Bearer ${hfToken}` }, cache: "no-store" }
    );
    if (!res.ok) return [];
    const items = await res.json();
    return (Array.isArray(items) ? items : [])
      .filter((item) => item && item.type === "file" && item.path)
      .map((item) => item.path);
  } catch {
    return [];
  }
}

/**
 * Lists all series folders, covers, info.json, and .mp4 episodes from Hugging Face
 * without hitting the 1,000-file recursive tree limit.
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
    const rootRes = await fetch(
      `https://huggingface.co/api/datasets/${hfDataset}/tree/main`,
      { headers: { Authorization: `Bearer ${hfToken}` }, cache: "no-store" }
    );

    if (!rootRes.ok) {
      return res.status(502).json({ error: `HF root tree failed (${rootRes.status})` });
    }

    const rootItems = await rootRes.json();
    const folders = (Array.isArray(rootItems) ? rootItems : [])
      .filter((item) => item && item.type === "directory" && item.path)
      .map((item) => item.path);

    const folderFileLists = await Promise.all(
      folders.map((folder) => fetchFolderFiles(hfDataset, hfToken, folder))
    );

    const entries = [];
    for (let i = 0; i < folders.length; i++) {
      const id = folders[i];
      const files = folderFileLists[i];
      const episodes = [];
      let infoFile = null;
      let coverFile = null;

      for (const name of files) {
        const baseName = name.split("/").pop().toLowerCase();
        if (baseName.endsWith(".mp4")) {
          episodes.push(name);
        } else if (baseName === "info.json") {
          infoFile = name;
        } else if (COVER_EXTENSIONS.some((ext) => baseName === `cover${ext}`)) {
          coverFile = name;
        }
      }

      if (episodes.length > 0) {
        episodes.sort();
        entries.push({ id, episodes, infoFile, coverFile });
      }
    }

    const infoResults = await Promise.all(
      entries.map((e) =>
        e.infoFile ? fetchHfInfoJson(hfDataset, hfToken, e.infoFile) : Promise.resolve(null)
      )
    );

    const series = entries.map((entry, idx) => {
      const info = infoResults[idx] || {};
      const hfCoverUrl = entry.coverFile
        ? `${baseUrl}/api/b2?file=${encodeURIComponent(entry.coverFile)}`
        : "";

      return {
        seriesId: entry.id,
        title: info.title || `Drama ${entry.id}`,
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
