const { encryptSecret, decryptSecret } = require('../utils/crypto');

const ARM_SCOPE = 'https://management.azure.com/user_impersonation';
const tokenCache = new Map();

function oauthClientId() {
  const value = process.env.AZURE_OAUTH_CLIENT_ID;
  if (!value) throw new Error('AZURE_OAUTH_CLIENT_ID is not configured');
  return value;
}

async function requestToken({ tenantId, refreshToken }) {
  const params = new URLSearchParams({
    client_id: oauthClientId(),
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
    scope: `${ARM_SCOPE} offline_access openid profile`
  });
  if (process.env.AZURE_OAUTH_CLIENT_SECRET) params.set('client_secret', process.env.AZURE_OAUTH_CLIENT_SECRET);

  const response = await fetch(`https://login.microsoftonline.com/${encodeURIComponent(tenantId)}/oauth2/v2.0/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: params
  });
  const body = await response.json();
  if (!response.ok || !body.access_token) {
    throw new Error(`Azure OAuth token refresh failed: ${body.error_description || body.error || response.status}`);
  }
  return body;
}

class AzureOAuthCredential {
  constructor(row, db) {
    this.row = row;
    this.db = db;
  }

  async getToken() {
    const cached = tokenCache.get(this.row.id);
    if (cached && cached.expiresOnTimestamp > Date.now() + 120000) return cached;

    const refreshToken = decryptSecret({
      ciphertext: this.row.encrypted_client_secret,
      iv: this.row.iv,
      authTag: this.row.auth_tag
    });
    const token = await requestToken({ tenantId: this.row.tenant_id, refreshToken });
    const accessToken = {
      token: token.access_token,
      expiresOnTimestamp: Date.now() + (Number(token.expires_in || 3600) * 1000)
    };
    tokenCache.set(this.row.id, accessToken);

    if (token.refresh_token) {
      const encrypted = encryptSecret(token.refresh_token);
      await this.db.query(
        `UPDATE azure_connections
         SET encrypted_client_secret = $1, iv = $2, auth_tag = $3, updated_at = CURRENT_TIMESTAMP
         WHERE id = $4`,
        [encrypted.ciphertext, encrypted.iv, encrypted.authTag, this.row.id]
      );
      this.row.encrypted_client_secret = encrypted.ciphertext;
      this.row.iv = encrypted.iv;
      this.row.auth_tag = encrypted.authTag;
    }
    return accessToken;
  }
}

module.exports = { AzureOAuthCredential, ARM_SCOPE };
