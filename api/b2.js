const { getB2Accounts, authorizeB2 } = require("./_b2");

/**
 * Generates a short-lived signed Backblaze B2 download URL and redirects (302) to it.
 * Query params: ?file=<path_in_bucket>&account=<optional_account_id>
 */
module.exports = async function handler(req, res) {
  const file = req.query.file;
  if (!file || typeof file !== "string") {
    return res.status(400).json({ error: "Missing ?file=" });
  }

  const accounts = getB2Accounts();
  if (accounts.length === 0) {
    return res.status(500).json({ error: "B2 keys not configured" });
  }

  const requestedId = typeof req.query.account === "string" ? req.query.account : accounts[0].id;
  const account = accounts.find((a) => a.id === requestedId) || accounts[0];

  try {
    const auth = await authorizeB2(account);
    const dlRes = await fetch(`${auth.apiUrl}/b2api/v2/b2_get_download_authorization`, {
      method: "POST",
      headers: {
        Authorization: auth.authorizationToken,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        bucketId: auth.allowed.bucketId,
        fileNamePrefix: file,
        validDurationInSeconds: 3600,
      }),
    });

    if (!dlRes.ok) {
      return res.status(502).json({ error: "B2 download auth failed" });
    }

    const dlAuth = await dlRes.json();
    const encodedPath = file.split("/").map(encodeURIComponent).join("/");
    const signedUrl = `${auth.downloadUrl}/file/${account.bucket}/${encodedPath}?Authorization=${dlAuth.authorizationToken}`;
    return res.redirect(302, signedUrl);
  } catch (err) {
    return res.status(502).json({ error: err.message || "B2 error" });
  }
};
