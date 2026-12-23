const { google } = require('googleapis');
const nodemailer = require('nodemailer');
const db = require('../db');

const NOTIFICATION_RECIPIENT = (process.env.NOTIFICATION_RECIPIENT_EMAIL || 'cloudpulse.project@gmail.com').replace(/['"\s]/g, '');
const HTTP_TIMEOUT_MS = 10000;
const SMTP_TIMEOUT_MS = 8000;

function cleanToken(value) {
  return String(value || '').replace(/["'\s]/g, '');
}

function cleanHeaderValue(value) {
  return String(value || '').trim().replace(/^["']|["']$/g, '');
}

/**
 * Converts provider errors into safe, actionable messages. In particular,
 * Google's invalid_grant response means the stored refresh token can no
 * longer be used with the configured OAuth client and must be regenerated.
 */
function formatTransportError(error, provider) {
  const rawMessage = error && error.message ? error.message : String(error || 'Unknown error');
  const oauthError = error && (error.code === 'invalid_grant' || error.response?.data?.error === 'invalid_grant')
    || /invalid_grant/i.test(rawMessage);

  if (provider === 'gmail-api' && oauthError) {
    return 'Gmail OAuth refresh token is invalid or revoked. Generate a new token with scripts/generate-gmail-token.js and update GOOGLE_REFRESH_TOKEN.';
  }

  return rawMessage;
}

/**
 * Safely masks email address for production logging (e.g. yashascr251@gmail.com -> y***1@gmail.com)
 */
function maskEmail(email) {
  if (!email || typeof email !== 'string' || !email.includes('@')) return 'unknown';
  const [name, domain] = email.split('@');
  if (name.length <= 2) return `${name.charAt(0)}***@${domain}`;
  return `${name.charAt(0)}***${name.charAt(name.length - 1)}@${domain}`;
}

/**
 * Creates an authenticated Gmail API client using OAuth 2.0 refresh token.
 */
function getGmailClient() {
  const clientId = cleanToken(process.env.GOOGLE_CLIENT_ID);
  const clientSecret = cleanToken(process.env.GOOGLE_CLIENT_SECRET);
  const redirectUri = cleanToken(process.env.GOOGLE_REDIRECT_URI || 'http://localhost:3000/oauth2callback');
  const refreshToken = cleanToken(process.env.GOOGLE_REFRESH_TOKEN);

  if (!clientId || !clientSecret || !refreshToken) {
    return null;
  }

  const oauth2Client = new google.auth.OAuth2(clientId, clientSecret, redirectUri);
  oauth2Client.setCredentials({ refresh_token: refreshToken });

  return google.gmail({ version: 'v1', auth: oauth2Client });
}

/**
 * Creates a Nodemailer SMTP transporter when Gmail App Password or SMTP credentials are set.
 */
function getSmtpConfig(defaultSenderEmail) {
  const pass = cleanToken(process.env.GMAIL_APP_PASSWORD || process.env.SMTP_PASS);
  if (!pass) return null;

  const user = cleanToken(process.env.SMTP_USER) || defaultSenderEmail;
  const host = cleanHeaderValue(process.env.SMTP_HOST);
  const port = parseInt(process.env.SMTP_PORT || '465', 10);
  const secure = process.env.SMTP_SECURE !== undefined
    ? cleanToken(process.env.SMTP_SECURE).toLowerCase() === 'true'
    : port === 465;

  const transportOptions = host
    ? { host, port, secure, auth: { user, pass } }
    : { service: 'gmail', auth: { user, pass } };

  return {
    user,
    transportOptions: {
      ...transportOptions,
      connectionTimeout: SMTP_TIMEOUT_MS,
      greetingTimeout: SMTP_TIMEOUT_MS,
      socketTimeout: SMTP_TIMEOUT_MS + 2000
    }
  };
}

/**
 * Constructs a MIME/RFC 2822 formatted email string and encodes it as base64url.
 */
function createMimeMessage({ from, to, subject, text, html }) {
  const utf8Subject = `=?utf-8?B?${Buffer.from(subject).toString('base64')}?=`;
  const messageParts = [
    `From: ${from}`,
    `To: ${to}`,
    `Subject: ${utf8Subject}`,
    `MIME-Version: 1.0`,
    `Content-Type: multipart/alternative; boundary="cloudpulse_boundary"`,
    ``,
    `--cloudpulse_boundary`,
    `Content-Type: text/plain; charset=utf-8`,
    `Content-Transfer-Encoding: 7bit`,
    ``,
    text || '',
    ``,
    `--cloudpulse_boundary`,
    `Content-Type: text/html; charset=utf-8`,
    `Content-Transfer-Encoding: 7bit`,
    ``,
    html || text || '',
    ``,
    `--cloudpulse_boundary--`
  ];

  const mimeString = messageParts.join('\r\n');
  return Buffer.from(mimeString)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

async function postJson(url, headers, payload) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), HTTP_TIMEOUT_MS);

  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...headers
      },
      body: JSON.stringify(payload),
      signal: controller.signal
    });

    const contentType = response.headers?.get ? (response.headers.get('content-type') || '') : '';
    const rawText = typeof response.text === 'function' ? await response.text() : '';
    let parsed = null;
    if (rawText) {
      try {
        parsed = JSON.parse(rawText);
      } catch (parseErr) {
        parsed = null;
      }
    }

    return {
      ok: response.ok,
      status: response.status,
      url: response.url || url,
      contentType,
      rawText,
      data: parsed
    };
  } finally {
    clearTimeout(timeoutId);
  }
}

async function sendViaResend({ toEmail, subject, text, html }) {
  const apiKey = cleanToken(process.env.RESEND_API_KEY);
  if (!apiKey) return null;

  const from = cleanHeaderValue(process.env.RESEND_FROM_EMAIL) || 'CloudPulse <onboarding@resend.dev>';
  const res = await postJson(
    'https://api.resend.com/emails',
    { Authorization: `Bearer ${apiKey}` },
    { from, to: [toEmail], subject, text, html }
  );

  if (res.ok) {
    return { success: true, provider: 'resend', messageId: res.data?.id || 'resend-sent' };
  }

  const errMsg = res.data?.message || res.data?.error || res.rawText || `HTTP ${res.status}`;
  return { success: false, provider: 'resend', error: errMsg };
}

async function sendViaBrevo({ fromEmail, toEmail, subject, text, html }) {
  const apiKey = cleanToken(process.env.BREVO_API_KEY);
  if (!apiKey) return null;

  const senderEmail = cleanToken(process.env.BREVO_SENDER_EMAIL) || fromEmail;
  const res = await postJson(
    'https://api.brevo.com/v3/smtp/email',
    { 'api-key': apiKey },
    {
      sender: { name: 'CloudPulse', email: senderEmail },
      to: [{ email: toEmail }],
      subject,
      textContent: text,
      htmlContent: html
    }
  );

  if (res.ok) {
    return { success: true, provider: 'brevo', messageId: res.data?.messageId || 'brevo-sent' };
  }

  const errMsg = res.data?.message || res.data?.code || res.rawText || `HTTP ${res.status}`;
  return { success: false, provider: 'brevo', error: errMsg };
}

async function sendViaWebhook({ fromEmail, toEmail, subject, text, html }) {
  const webhookUrl = cleanHeaderValue(process.env.EMAIL_WEBHOOK_URL);
  if (!webhookUrl) return null;

  const headers = {};
  const secret = cleanHeaderValue(process.env.EMAIL_WEBHOOK_SECRET);
  if (secret) {
    headers['x-webhook-secret'] = secret;
  }

  const res = await postJson(webhookUrl, headers, {
    from: fromEmail,
    to: toEmail,
    subject,
    text,
    html
  });

  if (res.url && res.url.includes('accounts.google.com')) {
    return {
      success: false,
      provider: 'webhook',
      error: 'Webhook redirected to Google sign-in; ensure Apps Script Web App access is set to Anyone.'
    };
  }

  if (res.data && (res.data.success === false || res.data.ok === false || res.data.error)) {
    return {
      success: false,
      provider: 'webhook',
      error: res.data.error || res.data.message || 'Webhook returned failure payload'
    };
  }

  if (res.ok) {
    return { success: true, provider: 'webhook', messageId: res.data?.messageId || 'webhook-sent' };
  }

  const errMsg = res.data?.message || res.rawText || `HTTP ${res.status}`;
  return { success: false, provider: 'webhook', error: errMsg };
}

async function sendViaSmtp({ fromEmail, toEmail, subject, text, html }) {
  const smtp = getSmtpConfig(fromEmail);
  if (!smtp) return null;

  const transporter = nodemailer.createTransport(smtp.transportOptions);
  const info = await transporter.sendMail({
    from: `CloudPulse <${smtp.user}>`,
    to: toEmail,
    subject,
    text,
    html
  });

  return { success: true, provider: 'smtp', messageId: info?.messageId || 'smtp-sent' };
}

async function sendViaGmailApi({ fromEmail, toEmail, subject, text, html }) {
  const gmail = getGmailClient();
  if (!gmail) return null;

  const encodedMessage = createMimeMessage({
    from: `CloudPulse <${fromEmail}>`,
    to: toEmail,
    subject,
    text,
    html
  });

  const response = await gmail.users.messages.send({
    userId: 'me',
    requestBody: { raw: encodedMessage }
  });

  return { success: true, provider: 'gmail-api', messageId: response.data.id };
}

/**
 * Dispatches an email using configured transports with automatic fallback:
 *   1. Resend HTTP API (RESEND_API_KEY) - HTTPS port 443
 *   2. Brevo HTTP API (BREVO_API_KEY) - HTTPS port 443
 *   3. Email Webhook (EMAIL_WEBHOOK_URL, e.g. Apps Script) - HTTPS port 443
 *   4. Gmail/SMTP via Nodemailer (GMAIL_APP_PASSWORD / SMTP_PASS)
 *   5. Gmail API OAuth 2.0 (GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET / GOOGLE_REFRESH_TOKEN)
 */
async function deliverEmail({ fromEmail, toEmail, subject, text, html, contextLabel }) {
  const attempts = [
    { name: 'resend', fn: () => sendViaResend({ toEmail, subject, text, html }) },
    { name: 'brevo', fn: () => sendViaBrevo({ fromEmail, toEmail, subject, text, html }) },
    { name: 'webhook', fn: () => sendViaWebhook({ fromEmail, toEmail, subject, text, html }) },
    { name: 'smtp', fn: () => sendViaSmtp({ fromEmail, toEmail, subject, text, html }) },
    { name: 'gmail-api', fn: () => sendViaGmailApi({ fromEmail, toEmail, subject, text, html }) }
  ];

  let anyConfigured = false;
  let lastFailure = null;

  for (const attempt of attempts) {
    try {
      const outcome = await attempt.fn();
      if (outcome === null) {
        continue;
      }
      anyConfigured = true;
      if (outcome.success) {
        console.log(`[NOTIFICATION] ${attempt.name} send succeeded | ${contextLabel} | MessageId: ${outcome.messageId}`);
        return outcome;
      }
      lastFailure = outcome;
      console.error(`[NOTIFICATION] ${attempt.name} send failed | ${contextLabel} | Error: ${outcome.error}`);
    } catch (err) {
      anyConfigured = true;
      const errorMessage = formatTransportError(err, attempt.name);
      lastFailure = { success: false, provider: attempt.name, error: errorMessage };
      console.error(`[NOTIFICATION] ${attempt.name} send failed | ${contextLabel} | Error: ${errorMessage}`);
    }
  }

  if (!anyConfigured) {
    console.log('[NOTIFICATION] Skipped: No email transport configured (set RESEND_API_KEY, BREVO_API_KEY, EMAIL_WEBHOOK_URL, GMAIL_APP_PASSWORD, or Google OAuth credentials).');
    return { success: false, reason: 'EMAIL_TRANSPORT_UNCONFIGURED' };
  }

  return lastFailure || { success: false, reason: 'EMAIL_DELIVERY_FAILED' };
}

/**
 * Unified, safe notification dispatch function across configured email transports.
 * Always constructs subject and body in outer scope before attempting delivery.
 */
async function sendNotification({ recipientEmail, overrideRecipient = false, vmName, action, status, cpuAverage, reason, timestamp }) {
  recipientEmail = (overrideRecipient && recipientEmail)
    ? cleanToken(recipientEmail)
    : NOTIFICATION_RECIPIENT;
  if (!recipientEmail) {
    console.log(`[NOTIFICATION] Skipped: No recipient email address provided for VM '${vmName}'.`);
    return { success: false, reason: 'NO_RECIPIENT' };
  }

  const senderEmail = cleanToken(process.env.GMAIL_SENDER_EMAIL || 'cloudpulse.project@gmail.com');

  // 1. Explicit Subject Construction (Guaranteed in Scope)
  const normalizedAction = String(action || 'DEALLOCATE').toUpperCase();
  const actionTitle =
    normalizedAction === 'START' || normalizedAction === 'ON'
      ? 'VM Start'
      : normalizedAction === 'STOP' || normalizedAction === 'OFF' || normalizedAction === 'POWER_OFF'
        ? 'VM Power Off'
        : 'VM Deallocation';
  const subject = `[CloudPulse Alert] Azure ${actionTitle} ${status}: ${vmName}`;

  // 2. Explicit Body Construction
  const cpuStr = cpuAverage !== null && cpuAverage !== undefined ? `${cpuAverage}%` : 'N/A';
  const formattedTime = timestamp ? new Date(timestamp).toUTCString() : new Date().toUTCString();

  const textContent = [
    `CloudPulse Azure Optimization Alert`,
    `========================================`,
    `Target VM: ${vmName}`,
    `Action: ${action}`,
    `Status: ${status}`,
    `CPU Average: ${cpuStr}`,
    `Reason: ${reason || 'N/A'}`,
    `Timestamp: ${formattedTime}`,
    `========================================`
  ].join('\n');

  const htmlContent = `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px; border: 1px solid #e0e0e0; border-radius: 8px;">
      <h2 style="color: #0f172a; margin-top: 0;">CloudPulse Azure Optimization Alert</h2>
      <hr style="border: 0; border-top: 1px solid #e2e8f0; margin: 15px 0;" />
      <table style="width: 100%; border-collapse: collapse; text-align: left;">
        <tr><td style="padding: 8px 0; color: #64748b; font-weight: bold;">Target VM:</td><td style="padding: 8px 0; color: #0f172a;">${vmName}</td></tr>
        <tr><td style="padding: 8px 0; color: #64748b; font-weight: bold;">Action:</td><td style="padding: 8px 0; color: #0f172a;">${action}</td></tr>
        <tr><td style="padding: 8px 0; color: #64748b; font-weight: bold;">Status:</td><td style="padding: 8px 0; color: ${status === 'SUCCESS' ? '#16a34a' : '#dc2626'}; font-weight: bold;">${status}</td></tr>
        <tr><td style="padding: 8px 0; color: #64748b; font-weight: bold;">CPU Average:</td><td style="padding: 8px 0; color: #0f172a;">${cpuStr}</td></tr>
        <tr><td style="padding: 8px 0; color: #64748b; font-weight: bold;">Reason:</td><td style="padding: 8px 0; color: #0f172a;">${reason || 'N/A'}</td></tr>
        <tr><td style="padding: 8px 0; color: #64748b; font-weight: bold;">Timestamp:</td><td style="padding: 8px 0; color: #0f172a;">${formattedTime}</td></tr>
      </table>
      <hr style="border: 0; border-top: 1px solid #e2e8f0; margin: 15px 0;" />
      <p style="font-size: 12px; color: #94a3b8; margin-bottom: 0;">This email was sent automatically by CloudPulse SaaS Azure Optimization Service.</p>
    </div>
  `;

  const maskedRecipient = maskEmail(recipientEmail);
  console.log(`[NOTIFICATION] Preparing notification | VM: ${vmName} | Action: ${action} | Status: ${status} | Recipient: ${maskedRecipient}`);

  return deliverEmail({
    fromEmail: senderEmail,
    toEmail: recipientEmail,
    subject,
    text: textContent,
    html: htmlContent,
    contextLabel: `VM: ${vmName}`
  });
}

async function sendDeallocationNotification(actionRecord) {
  // Only dispatch email for SUCCESS or FAILED action outcomes
  const isSuccess = actionRecord.status === 'SUCCESS';
  const isFailure = actionRecord.status === 'FAILED';
  if (!isSuccess && !isFailure) {
    return;
  }

  // Check user notification preferences if userId is present
  if (actionRecord.userId) {
    try {
      const prefRes = await db.query(
        `SELECT deallocation_notifications FROM user_notification_preferences WHERE user_id = $1`,
        [actionRecord.userId]
      );
      if (prefRes.rows.length > 0 && prefRes.rows[0].deallocation_notifications === false) {
        console.log(`[NOTIFICATION] Skipped: User '${actionRecord.userId}' has disabled deallocation notifications.`);
        return;
      }
    } catch (prefErr) {
      console.error('[NOTIFICATION] Error checking user notification preferences:', prefErr.message);
    }
  }

  let recipientEmail = actionRecord.recipientEmail || actionRecord.userEmail || null;

  // Resolve customer email securely from database if not attached
  if (!recipientEmail && actionRecord.userId) {
    try {
      const userRes = await db.query(
        `SELECT email FROM users WHERE id = $1 AND status = 'ACTIVE'`,
        [actionRecord.userId]
      );
      if (userRes.rows.length > 0) {
        recipientEmail = userRes.rows[0].email;
      }
    } catch (dbErr) {
      console.error('[NOTIFICATION] Error resolving customer email from database:', dbErr.message);
    }
  }

  if (!recipientEmail) {
    console.log(`[NOTIFICATION] Skipped: Customer recipient email could not be resolved for VM '${actionRecord.vmName}'.`);
    return;
  }

  await sendNotification({
    recipientEmail,
    vmName: actionRecord.vmName,
    action: actionRecord.action || 'DEALLOCATE',
    status: actionRecord.status,
    cpuAverage: actionRecord.cpuAverage,
    reason: actionRecord.reason,
    timestamp: actionRecord.timestamp
  });
}

/**
 * Sends a budget threshold alert notification.
 */
async function sendBudgetAlertNotification({ recipientEmail, budgetName, subscriptionId, resourceGroup, currentSpend, budgetLimit, thresholdPct, currency = 'INR' }) {
  recipientEmail = NOTIFICATION_RECIPIENT;
  if (!recipientEmail) return { success: false, reason: 'NO_RECIPIENT' };

  const senderEmail = cleanToken(process.env.GMAIL_SENDER_EMAIL || 'cloudpulse.project@gmail.com');
  const subject = `[CloudPulse Alert] Budget Threshold Exceeded: ${budgetName} (${thresholdPct}%)`;
  const textContent = [
    `CloudPulse Budget Alert`,
    `========================================`,
    `Budget Name: ${budgetName}`,
    `Subscription: ${subscriptionId}`,
    resourceGroup ? `Resource Group: ${resourceGroup}` : '',
    `Current Month Spend: ₹${currentSpend} (${currency})`,
    `Configured Budget Limit: ₹${budgetLimit} (${currency})`,
    `Threshold Crossed: ${thresholdPct}%`,
    `Timestamp: ${new Date().toUTCString()}`,
    `========================================`
  ].filter(Boolean).join('\n');

  const htmlContent = `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px; border: 1px solid #e2e8f0; border-radius: 8px;">
      <h2 style="color: #e11d48; margin-top: 0;">CloudPulse Budget Alert</h2>
      <p style="font-size: 15px; color: #334155;">A configured budget threshold has been exceeded for your account.</p>
      <div style="background-color: #f8fafc; padding: 15px; border-radius: 6px; margin: 20px 0;">
        <p style="margin: 6px 0;"><strong>Budget:</strong> ${budgetName}</p>
        <p style="margin: 6px 0;"><strong>Subscription:</strong> ${subscriptionId}</p>
        ${resourceGroup ? `<p style="margin: 6px 0;"><strong>Resource Group:</strong> ${resourceGroup}</p>` : ''}
        <p style="margin: 6px 0;"><strong>Current Spend:</strong> ₹${currentSpend} (${currency})</p>
        <p style="margin: 6px 0;"><strong>Budget Limit:</strong> ₹${budgetLimit} (${currency})</p>
        <p style="margin: 6px 0; color: #e11d48; font-weight: bold;"><strong>Threshold Crossed:</strong> ${thresholdPct}%</p>
      </div>
      <p style="font-size: 12px; color: #94a3b8; margin-top: 20px;">Sent automatically by CloudPulse Cloud Governance Platform.</p>
    </div>
  `;

  return deliverEmail({
    fromEmail: senderEmail,
    toEmail: recipientEmail,
    subject,
    text: textContent,
    html: htmlContent,
    contextLabel: `Budget: ${budgetName} (${maskEmail(recipientEmail)})`
  });
}

function verifyGmailConfiguration() {
  const sender = cleanToken(process.env.GMAIL_SENDER_EMAIL || 'cloudpulse.project@gmail.com');
  const configured = [];

  if (cleanToken(process.env.RESEND_API_KEY)) configured.push('Resend');
  if (cleanToken(process.env.BREVO_API_KEY)) configured.push('Brevo');
  if (cleanHeaderValue(process.env.EMAIL_WEBHOOK_URL)) configured.push('Webhook');
  if (getSmtpConfig(sender)) configured.push('SMTP');
  if (getGmailClient()) configured.push('Gmail OAuth');

  if (configured.length === 0) {
    console.log('[STARTUP-DIAGNOSTICS] Email transport unconfigured | Set RESEND_API_KEY, BREVO_API_KEY, EMAIL_WEBHOOK_URL, GMAIL_APP_PASSWORD, or Google OAuth credentials');
    return;
  }

  console.log(`[STARTUP-DIAGNOSTICS] Email notification transport(s) initialized: ${configured.join(', ')} | Sender: ${sender}`);
}

module.exports = {
  maskEmail,
  getGmailClient,
  getSmtpConfig,
  createMimeMessage,
  formatTransportError,
  sendNotification,
  sendDeallocationNotification,
  sendBudgetAlertNotification,
  verifyGmailConfiguration
};
