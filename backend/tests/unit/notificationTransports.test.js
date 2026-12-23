const mockSendMail = jest.fn();
const mockCreateTransport = jest.fn(() => ({ sendMail: mockSendMail }));

jest.mock('nodemailer', () => ({
  createTransport: mockCreateTransport
}));

const mockGmailSend = jest.fn();

jest.mock('googleapis', () => ({
  google: {
    auth: {
      OAuth2: jest.fn().mockImplementation(() => ({
        setCredentials: jest.fn()
      }))
    },
    gmail: jest.fn(() => ({
      users: {
        messages: {
          send: mockGmailSend
        }
      }
    }))
  }
}));

jest.mock('../../src/db', () => ({
  query: jest.fn()
}));

const { sendNotification, getSmtpConfig, formatTransportError } = require('../../src/services/notificationService');

const ENV_KEYS = [
  'RESEND_API_KEY',
  'RESEND_FROM_EMAIL',
  'BREVO_API_KEY',
  'BREVO_SENDER_EMAIL',
  'EMAIL_WEBHOOK_URL',
  'EMAIL_WEBHOOK_SECRET',
  'GMAIL_APP_PASSWORD',
  'SMTP_PASS',
  'SMTP_USER',
  'SMTP_HOST',
  'SMTP_PORT',
  'SMTP_SECURE',
  'GOOGLE_CLIENT_ID',
  'GOOGLE_CLIENT_SECRET',
  'GOOGLE_REFRESH_TOKEN',
  'GMAIL_SENDER_EMAIL'
];

describe('Notification Multi-Transport & Fallback Unit Tests', () => {
  const originalEnv = {};
  const originalFetch = global.fetch;

  beforeAll(() => {
    for (const key of ENV_KEYS) {
      originalEnv[key] = process.env[key];
    }
  });

  beforeEach(() => {
    jest.clearAllMocks();
    for (const key of ENV_KEYS) {
      delete process.env[key];
    }
    process.env.GMAIL_SENDER_EMAIL = 'cloudpulse.project@gmail.com';
    global.fetch = jest.fn();
  });

  afterAll(() => {
    global.fetch = originalFetch;
    for (const key of ENV_KEYS) {
      if (originalEnv[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = originalEnv[key];
      }
    }
  });

  it('returns EMAIL_TRANSPORT_UNCONFIGURED when no transport env vars are set', async () => {
    const res = await sendNotification({
      recipientEmail: 'utkarshv12.01@gmail.com',
      overrideRecipient: true,
      vmName: 'api-staging-01',
      action: 'DEALLOCATE',
      status: 'SUCCESS',
      reason: 'Test'
    });

    expect(res).toEqual({ success: false, reason: 'EMAIL_TRANSPORT_UNCONFIGURED' });
    expect(global.fetch).not.toHaveBeenCalled();
    expect(mockCreateTransport).not.toHaveBeenCalled();
    expect(mockGmailSend).not.toHaveBeenCalled();
  });

  it('sends via Resend HTTPS API when RESEND_API_KEY is configured', async () => {
    process.env.RESEND_API_KEY = 're_test_123';
    global.fetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ id: 're_msg_001' })
    });

    const res = await sendNotification({
      recipientEmail: 'utkarshv12.01@gmail.com',
      overrideRecipient: true,
      vmName: 'worker-dev-01',
      action: 'START',
      status: 'SUCCESS',
      reason: 'Started VM'
    });

    expect(res).toEqual({ success: true, provider: 'resend', messageId: 're_msg_001' });
    expect(global.fetch).toHaveBeenCalledWith(
      'https://api.resend.com/emails',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          Authorization: 'Bearer re_test_123'
        })
      })
    );
    const body = JSON.parse(global.fetch.mock.calls[0][1].body);
    expect(body.to).toEqual(['utkarshv12.01@gmail.com']);
    expect(body.subject).toContain('VM Start SUCCESS: worker-dev-01');
  });

  it('sends via Brevo HTTPS API when BREVO_API_KEY is configured', async () => {
    process.env.BREVO_API_KEY = 'xkeysib_test_456';
    global.fetch.mockResolvedValueOnce({
      ok: true,
      status: 201,
      text: async () => JSON.stringify({ messageId: '<brevo-1@smtp-relay>' })
    });

    const res = await sendNotification({
      recipientEmail: 'utkarshv12.01@gmail.com',
      overrideRecipient: true,
      vmName: 'api-staging-01',
      action: 'STOP',
      status: 'SUCCESS',
      reason: 'Stopped VM'
    });

    expect(res).toEqual({ success: true, provider: 'brevo', messageId: '<brevo-1@smtp-relay>' });
    expect(global.fetch).toHaveBeenCalledWith(
      'https://api.brevo.com/v3/smtp/email',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          'api-key': 'xkeysib_test_456'
        })
      })
    );
    const body = JSON.parse(global.fetch.mock.calls[0][1].body);
    expect(body.to).toEqual([{ email: 'utkarshv12.01@gmail.com' }]);
    expect(body.subject).toContain('VM Power Off SUCCESS: api-staging-01');
  });

  it('sends via Webhook HTTPS endpoint and rejects Google login redirect', async () => {
    process.env.EMAIL_WEBHOOK_URL = 'https://script.google.com/macros/s/demo/exec';
    process.env.EMAIL_WEBHOOK_SECRET = 'sec-123';

    global.fetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      url: 'https://accounts.google.com/v3/signin',
      text: async () => '<html>Sign in</html>'
    });

    const failedRes = await sendNotification({
      recipientEmail: 'utkarshv12.01@gmail.com',
      overrideRecipient: true,
      vmName: 'api-staging-01',
      action: 'DEALLOCATE',
      status: 'SUCCESS',
      reason: 'Test'
    });

    expect(failedRes.success).toBe(false);
    expect(failedRes.provider).toBe('webhook');
    expect(failedRes.error).toContain('Anyone');

    global.fetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      url: 'https://script.googleusercontent.com/macros/echo',
      text: async () => JSON.stringify({ ok: true, messageId: 'gas-1' })
    });

    const okRes = await sendNotification({
      recipientEmail: 'utkarshv12.01@gmail.com',
      overrideRecipient: true,
      vmName: 'api-staging-01',
      action: 'DEALLOCATE',
      status: 'SUCCESS',
      reason: 'Test'
    });

    expect(okRes).toEqual({ success: true, provider: 'webhook', messageId: 'gas-1' });
    expect(global.fetch.mock.calls[1][1].headers['x-webhook-secret']).toBe('sec-123');
  });

  it('strips spaces from GMAIL_APP_PASSWORD and sends via Nodemailer SMTP', async () => {
    process.env.GMAIL_APP_PASSWORD = 'abcd efgh ijkl mnop';
    mockSendMail.mockResolvedValueOnce({ messageId: '<smtp-msg-1@gmail.com>' });

    const smtpCfg = getSmtpConfig('cloudpulse.project@gmail.com');
    expect(smtpCfg.transportOptions.auth.pass).toBe('abcdefghijklmnop');
    expect(smtpCfg.transportOptions.service).toBe('gmail');

    const res = await sendNotification({
      recipientEmail: 'utkarshv12.01@gmail.com',
      overrideRecipient: true,
      vmName: 'api-staging-01',
      action: 'DEALLOCATE',
      status: 'SUCCESS',
      reason: 'Deallocated VM'
    });

    expect(res).toEqual({ success: true, provider: 'smtp', messageId: '<smtp-msg-1@gmail.com>' });
    expect(mockCreateTransport).toHaveBeenCalledTimes(1);
    expect(mockSendMail).toHaveBeenCalledWith(expect.objectContaining({
      to: 'utkarshv12.01@gmail.com'
    }));
  });

  it('falls back to the next configured transport if primary transport fails', async () => {
    process.env.RESEND_API_KEY = 're_test_sandbox';
    process.env.GMAIL_APP_PASSWORD = 'abcdefghijklmnop';

    global.fetch.mockResolvedValueOnce({
      ok: false,
      status: 403,
      text: async () => JSON.stringify({ message: 'Testing emails can only be sent to your own email address' })
    });
    mockSendMail.mockResolvedValueOnce({ messageId: '<fallback-smtp-id>' });

    const res = await sendNotification({
      recipientEmail: 'utkarshv12.01@gmail.com',
      overrideRecipient: true,
      vmName: 'worker-dev-01',
      action: 'START',
      status: 'SUCCESS',
      reason: 'Started VM'
    });

    expect(res).toEqual({ success: true, provider: 'smtp', messageId: '<fallback-smtp-id>' });
    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(mockSendMail).toHaveBeenCalledTimes(1);
  });

  it('turns Gmail invalid_grant into a safe remediation message', () => {
    expect(formatTransportError({ code: 'invalid_grant', message: 'invalid_grant' }, 'gmail-api'))
      .toBe('Gmail OAuth refresh token is invalid or revoked. Generate a new token with scripts/generate-gmail-token.js and update GOOGLE_REFRESH_TOKEN.');
  });

  it('does not rewrite unrelated Gmail errors', () => {
    expect(formatTransportError(new Error('Gmail quota exceeded'), 'gmail-api'))
      .toBe('Gmail quota exceeded');
  });
});
