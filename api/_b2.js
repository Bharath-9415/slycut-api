/**
 * Shared Backblaze B2 configuration and authorization helper.
 * Supports scaling across multiple 10 GB free B2 accounts via B2_ACCOUNTS JSON,
 * or a single account via B2_KEY_ID, B2_APP_KEY, and B2_BUCKET.
 */
function getB2Accounts() {
  const multiRaw = process.env.B2_ACCOUNTS;
  if (multiRaw && multiRaw.trim()) {
    try {
      const parsed = JSON.parse(multiRaw);
      if (Array.isArray(parsed)) {
        return parsed
          .filter((a) => a && a.keyId && a.appKey && a.bucket)
          .map((a, idx) => ({
            id: String(a.id || idx),
            keyId: String(a.keyId),
            appKey: String(a.appKey),
            bucket: String(a.bucket),
          }));
      }
    } catch {
      // Fall through to single-account env vars if B2_ACCOUNTS is invalid JSON
    }
  }

  const keyId = process.env.B2_KEY_ID;
  const appKey = process.env.B2_APP_KEY;
  const bucket = process.env.B2_BUCKET || "slycut-videos-1";
  if (keyId && appKey) {
    return [{ id: "0", keyId, appKey, bucket }];
  }
  return [];
}

async function authorizeB2(account) {
  const basicAuth = Buffer.from(`${account.keyId}:${account.appKey}`).toString("base64");
  const res = await fetch("https://api.backblazeb2.com/b2api/v2/b2_authorize_account", {
    headers: { Authorization: `Basic ${basicAuth}` },
    cache: "no-store",
  });
  if (!res.ok) {
    throw new Error(`B2 auth failed (${res.status}) for account ${account.id}`);
  }
  return res.json();
}

module.exports = { getB2Accounts, authorizeB2 };
