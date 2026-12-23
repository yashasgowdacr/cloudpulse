const express = require('express');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const db = require('../db');
const { authenticateToken } = require('../middleware/auth');
const { encryptSecret } = require('../utils/crypto');
const { ARM_SCOPE } = require('../services/azureOAuthCredential');

const router = express.Router();
const GUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

function config() {
  const clientId = process.env.AZURE_OAUTH_CLIENT_ID;
  const redirectUri = process.env.AZURE_OAUTH_REDIRECT_URI;
  if (!clientId || !redirectUri) throw new Error('Azure OAuth is not configured. Set AZURE_OAUTH_CLIENT_ID and AZURE_OAUTH_REDIRECT_URI.');
  return { clientId, redirectUri, tenant: process.env.AZURE_OAUTH_TENANT_ID || 'organizations' };
}

function frontendUrl() {
  return (process.env.FRONTEND_URL || process.env.ALLOWED_ORIGINS?.split(',')[0] || 'http://localhost:5173').trim().replace(/\/$/, '');
}

router.get('/start', authenticateToken, (req, res) => {
  try {
    const { clientId, redirectUri, tenant } = config();
    const state = jwt.sign({ sub: req.user.id, purpose: 'azure-oauth', nonce: crypto.randomBytes(16).toString('hex') }, process.env.JWT_SECRET, { expiresIn: '10m' });
    const params = new URLSearchParams({
      client_id: clientId,
      response_type: 'code',
      redirect_uri: redirectUri,
      response_mode: 'query',
      scope: `${ARM_SCOPE} offline_access openid profile`,
      state,
      prompt: 'select_account'
    });
    return res.json({ authorizationUrl: `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/authorize?${params}` });
  } catch (error) {
    return res.status(503).json({ error: error.message });
  }
});

router.get('/callback', async (req, res) => {
  try {
    const { code, state, error, error_description: errorDescription } = req.query;
    if (error) return res.redirect(`${frontendUrl()}/azure?azureOAuth=error&message=${encodeURIComponent(errorDescription || error)}`);
    if (!code || !state) return res.redirect(`${frontendUrl()}/azure?azureOAuth=error&message=Missing%20OAuth%20response`);

    const decoded = jwt.verify(state, process.env.JWT_SECRET);
    if (decoded.purpose !== 'azure-oauth' || !decoded.sub) throw new Error('Invalid Azure OAuth state');
    const { clientId, redirectUri } = config();
    const tenant = process.env.AZURE_OAUTH_TENANT_ID || 'organizations';
    const params = new URLSearchParams({ client_id: clientId, grant_type: 'authorization_code', code, redirect_uri: redirectUri, scope: `${ARM_SCOPE} offline_access openid profile` });
    if (process.env.AZURE_OAUTH_CLIENT_SECRET) params.set('client_secret', process.env.AZURE_OAUTH_CLIENT_SECRET);
    const tokenResponse = await fetch(`https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: params });
    const tokens = await tokenResponse.json();
    if (!tokenResponse.ok || !tokens.access_token || !tokens.refresh_token) throw new Error(tokens.error_description || 'Azure did not return a refresh token. Ensure offline_access is enabled.');

    const subscriptionsResponse = await fetch('https://management.azure.com/subscriptions?api-version=2020-01-01', { headers: { Authorization: `Bearer ${tokens.access_token}` } });
    const subscriptions = await subscriptionsResponse.json();
    if (!subscriptionsResponse.ok || !subscriptions.value?.length) throw new Error('No Azure subscriptions were found for this account.');
    const subscription = subscriptions.value.find(item => GUID.test(item.subscriptionId || ''));
    if (!subscription) throw new Error('Azure returned no usable subscription.');

    const tenantId = (tokens.id_token ? JSON.parse(Buffer.from(tokens.id_token.split('.')[1], 'base64url').toString()).tid : null) || process.env.AZURE_OAUTH_TENANT_ID;
    if (!tenantId || !GUID.test(tenantId)) throw new Error('Could not determine the Azure tenant ID. Set AZURE_OAUTH_TENANT_ID to your tenant GUID.');
    const encrypted = encryptSecret(tokens.refresh_token);
    const name = subscription.displayName || 'Azure subscription';
    await db.query(
      `INSERT INTO azure_connections (user_id, connection_name, subscription_id, tenant_id, client_id, encrypted_client_secret, iv, auth_tag, auth_type, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'AZURE_OAUTH', 'ACTIVE')
       ON CONFLICT (user_id, subscription_id) DO UPDATE SET connection_name = EXCLUDED.connection_name, tenant_id = EXCLUDED.tenant_id, client_id = EXCLUDED.client_id, encrypted_client_secret = EXCLUDED.encrypted_client_secret, iv = EXCLUDED.iv, auth_tag = EXCLUDED.auth_tag, auth_type = 'AZURE_OAUTH', status = 'ACTIVE', updated_at = CURRENT_TIMESTAMP`,
      [decoded.sub, name, subscription.subscriptionId, tenantId, clientId, encrypted.ciphertext, encrypted.iv, encrypted.authTag]
    );
    return res.redirect(`${frontendUrl()}/azure?azureOAuth=success`);
  } catch (error) {
    console.error('[AZURE-OAUTH] Callback error:', error.message);
    return res.redirect(`${frontendUrl()}/azure?azureOAuth=error&message=${encodeURIComponent('Azure sign-in failed. ' + error.message)}`);
  }
});

module.exports = router;
