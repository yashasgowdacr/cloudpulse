process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test_jwt_secret_min_32_characters_long_12345';
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'test_jwt_refresh_secret_min_32_characters_12345';
process.env.ENCRYPTION_KEY = process.env.ENCRYPTION_KEY || '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
process.env.GOOGLE_CLIENT_ID = 'test-google-client-id';
process.env.GOOGLE_CLIENT_SECRET = 'test-google-client-secret';
process.env.GOOGLE_REFRESH_TOKEN = 'test-google-refresh-token';
process.env.GMAIL_SENDER_EMAIL = 'cloudpulse.project@gmail.com';
process.env.NOTIFICATION_RECIPIENT_EMAIL = 'cloudpulse.project@gmail.com';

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

const jwt = require('jsonwebtoken');
const request = require('supertest');
const db = require('../../src/db');
const app = require('../../src/app');
const { resetDemoState, DEMO_USER_ID, DEMO_NOTIFICATION_EMAIL } = require('../../src/routes/demo');
const { sendNotification } = require('../../src/services/notificationService');

function decodeRawMime(rawBase64Url) {
  const base64 = rawBase64Url.replace(/-/g, '+').replace(/_/g, '/');
  return Buffer.from(base64, 'base64').toString('utf8');
}

describe('Demo Account Email Notifications (VM ON, OFF, and Deallocate)', () => {
  let demoToken;

  beforeEach(async () => {
    jest.clearAllMocks();
    resetDemoState();

    mockGmailSend.mockResolvedValue({ data: { id: 'mock-gmail-msg-id' } });
    db.query.mockResolvedValue({ rows: [] });

    const loginRes = await request(app)
      .post('/api/auth/login')
      .send({ email: 'demo', password: 'demo' });

    expect(loginRes.status).toBe(200);
    expect(loginRes.body.user.isDemo).toBe(true);
    demoToken = loginRes.body.accessToken;
  });

  it('sends email to utkarshv12.01@gmail.com when demo VM is turned ON (started)', async () => {
    const res = await request(app)
      .post('/azure/vms/rg-development/worker-dev-01/start')
      .set('Authorization', `Bearer ${demoToken}`);

    expect(res.status).toBe(200);
    expect(res.body.executed).toBe(true);
    expect(res.body.action).toBe('START');
    expect(res.body.status).toBe('running');
    expect(res.body.emailNotification).toMatchObject({
      recipient: DEMO_NOTIFICATION_EMAIL,
      sent: true,
      messageId: 'mock-gmail-msg-id'
    });

    expect(mockGmailSend).toHaveBeenCalledTimes(1);
    const raw = mockGmailSend.mock.calls[0][0].requestBody.raw;
    const mime = decodeRawMime(raw);
    expect(mime).toContain(`To: ${DEMO_NOTIFICATION_EMAIL}`);
    expect(mime).toContain('Action: START');
    expect(mime).toContain('Target VM: worker-dev-01');

    // Starting again while already running should skip and not send a duplicate email
    const secondRes = await request(app)
      .post('/azure/vms/rg-development/worker-dev-01/start')
      .set('Authorization', `Bearer ${demoToken}`);

    expect(secondRes.status).toBe(200);
    expect(secondRes.body.executed).toBe(false);
    expect(secondRes.body.status).toBe('SKIPPED');
    expect(mockGmailSend).toHaveBeenCalledTimes(1);
  });

  it('sends email to utkarshv12.01@gmail.com when demo VM is turned OFF (stopped)', async () => {
    const res = await request(app)
      .post('/azure/vms/rg-staging/api-staging-01/stop')
      .set('Authorization', `Bearer ${demoToken}`);

    expect(res.status).toBe(200);
    expect(res.body.executed).toBe(true);
    expect(res.body.action).toBe('STOP');
    expect(res.body.status).toBe('stopped');
    expect(res.body.emailNotification).toMatchObject({
      recipient: DEMO_NOTIFICATION_EMAIL,
      sent: true
    });

    expect(mockGmailSend).toHaveBeenCalledTimes(1);
    const raw = mockGmailSend.mock.calls[0][0].requestBody.raw;
    const mime = decodeRawMime(raw);
    expect(mime).toContain(`To: ${DEMO_NOTIFICATION_EMAIL}`);
    expect(mime).toContain('Action: STOP');
    expect(mime).toContain('Target VM: api-staging-01');
  });

  it('sends email to utkarshv12.01@gmail.com when demo VM is deallocated from running or stopped', async () => {
    // 1. Deallocate running VM
    const deallocRes = await request(app)
      .post('/azure/vms/rg-staging/api-staging-01/shutdown')
      .set('Authorization', `Bearer ${demoToken}`);

    expect(deallocRes.status).toBe(200);
    expect(deallocRes.body.executed).toBe(true);
    expect(deallocRes.body.action).toBe('DEALLOCATE');
    expect(deallocRes.body.status).toBe('deallocated');
    expect(deallocRes.body.emailNotification).toMatchObject({
      recipient: DEMO_NOTIFICATION_EMAIL,
      sent: true
    });

    // 2. Turn worker-dev-01 ON, then OFF, then DEALLOCATE
    await request(app)
      .post('/azure/vms/rg-development/worker-dev-01/start')
      .set('Authorization', `Bearer ${demoToken}`);
    await request(app)
      .post('/azure/vms/rg-development/worker-dev-01/stop')
      .set('Authorization', `Bearer ${demoToken}`);
    const deallocStoppedRes = await request(app)
      .post('/azure/vms/rg-development/worker-dev-01/shutdown')
      .set('Authorization', `Bearer ${demoToken}`);

    expect(deallocStoppedRes.status).toBe(200);
    expect(deallocStoppedRes.body.executed).toBe(true);
    expect(deallocStoppedRes.body.status).toBe('deallocated');

    // Total emails: api-staging-01 DEALLOCATE + worker-dev-01 START + STOP + DEALLOCATE = 4
    expect(mockGmailSend).toHaveBeenCalledTimes(4);
    for (const call of mockGmailSend.mock.calls) {
      const mime = decodeRawMime(call[0].requestBody.raw);
      expect(mime).toContain(`To: ${DEMO_NOTIFICATION_EMAIL}`);
    }
  });

  it('does not allow stopping or deallocating protected production VM and sends no email', async () => {
    const stopRes = await request(app)
      .post('/azure/vms/rg-production/web-production-01/stop')
      .set('Authorization', `Bearer ${demoToken}`);
    const shutdownRes = await request(app)
      .post('/azure/vms/rg-production/web-production-01/shutdown')
      .set('Authorization', `Bearer ${demoToken}`);

    expect(stopRes.status).toBe(200);
    expect(stopRes.body.executed).toBe(false);
    expect(stopRes.body.status).toBe('BLOCKED');

    expect(shutdownRes.status).toBe(200);
    expect(shutdownRes.body.executed).toBe(false);
    expect(shutdownRes.body.status).toBe('BLOCKED');

    expect(mockGmailSend).not.toHaveBeenCalled();
  });

  it('supports bulk start, bulk stop, and bulk deallocate with email alerts in demo account', async () => {
    const bulkStartRes = await request(app)
      .post('/azure/vms/bulk/start')
      .set('Authorization', `Bearer ${demoToken}`)
      .send({
        vms: [
          { resourceGroup: 'rg-development', vmName: 'worker-dev-01' },
          { resourceGroup: 'rg-staging', vmName: 'api-staging-01' }
        ]
      });

    expect(bulkStartRes.status).toBe(200);
    expect(bulkStartRes.body.success).toHaveLength(1);
    expect(bulkStartRes.body.skipped).toHaveLength(1);

    const bulkStopRes = await request(app)
      .post('/azure/vms/bulk/stop')
      .set('Authorization', `Bearer ${demoToken}`)
      .send({
        vms: [
          { resourceGroup: 'rg-production', vmName: 'web-production-01' },
          { resourceGroup: 'rg-staging', vmName: 'api-staging-01' }
        ]
      });

    expect(bulkStopRes.status).toBe(200);
    expect(bulkStopRes.body.protected).toHaveLength(1);
    expect(bulkStopRes.body.success).toHaveLength(1);

    const bulkDeallocRes = await request(app)
      .post('/azure/vms/bulk/deallocate')
      .set('Authorization', `Bearer ${demoToken}`)
      .send({
        vms: [
          { resourceGroup: 'rg-development', vmName: 'worker-dev-01' },
          { resourceGroup: 'rg-staging', vmName: 'api-staging-01' }
        ]
      });

    expect(bulkDeallocRes.status).toBe(200);
    expect(bulkDeallocRes.body.success).toHaveLength(2);
    expect(mockGmailSend).toHaveBeenCalledTimes(4);
  });

  it('sends email on demo optimization scan deallocate and test notification endpoint', async () => {
    const optRes = await request(app)
      .post('/api/optimization/run-now')
      .set('Authorization', `Bearer ${demoToken}`);

    expect(optRes.status).toBe(200);
    expect(optRes.body.eligible).toBe(1);
    expect(mockGmailSend).toHaveBeenCalledTimes(1);

    const testRes = await request(app)
      .get('/api/notifications/test')
      .set('Authorization', `Bearer ${demoToken}`);

    expect(testRes.status).toBe(200);
    expect(testRes.body.recipient).toBe(DEMO_NOTIFICATION_EMAIL);
    expect(mockGmailSend).toHaveBeenCalledTimes(2);
  });

  it('respects demo notification preferences toggle in settings', async () => {
    const patchRes = await request(app)
      .patch('/api/settings/notifications')
      .set('Authorization', `Bearer ${demoToken}`)
      .send({ deallocationNotifications: false });

    expect(patchRes.status).toBe(200);
    expect(patchRes.body.preferences.deallocationNotifications).toBe(false);

    const stopRes = await request(app)
      .post('/azure/vms/rg-staging/api-staging-01/stop')
      .set('Authorization', `Bearer ${demoToken}`);

    expect(stopRes.status).toBe(200);
    expect(stopRes.body.executed).toBe(true);
    expect(stopRes.body.emailNotification.skipped).toBe(true);
    expect(mockGmailSend).not.toHaveBeenCalled();
  });

  it('keeps non-demo accounts completely isolated from demo routes and demo recipient email', async () => {
    const nonDemoUserId = '99999999-9999-4999-8999-999999999999';
    const nonDemoToken = jwt.sign({ sub: nonDemoUserId, role: 'ADMIN' }, process.env.JWT_SECRET);

    db.query.mockImplementation(async (sql, params) => {
      if (typeof sql === 'string' && sql.includes('FROM users WHERE id = $1')) {
        if (params && params[0] === nonDemoUserId) {
          return {
            rows: [{
              id: nonDemoUserId,
              name: 'Regular Admin',
              email: 'admin@example.com',
              role: 'ADMIN',
              status: 'ACTIVE'
            }]
          };
        }
        return { rows: [] };
      }
      return { rows: [] };
    });

    // Non-demo request to /api/notifications/test hits real optimizationRouter -> sends to NOTIFICATION_RECIPIENT, NOT utkarshv12.01@gmail.com
    const res = await request(app)
      .get('/api/notifications/test')
      .set('Authorization', `Bearer ${nonDemoToken}`);

    expect(res.status).toBe(200);
    expect(mockGmailSend).toHaveBeenCalledTimes(1);
    const mime = decodeRawMime(mockGmailSend.mock.calls[0][0].requestBody.raw);
    expect(mime).toContain('To: cloudpulse.project@gmail.com');
    expect(mime).not.toContain(DEMO_NOTIFICATION_EMAIL);

    // Direct call without overrideRecipient also preserves default NOTIFICATION_RECIPIENT
    await sendNotification({
      recipientEmail: 'utkarshv12.01@gmail.com',
      vmName: 'regular-vm',
      action: 'DEALLOCATE',
      status: 'SUCCESS',
      cpuAverage: 1.5,
      reason: 'Regular user action',
      timestamp: new Date().toISOString()
    });
    const secondMime = decodeRawMime(mockGmailSend.mock.calls[1][0].requestBody.raw);
    expect(secondMime).toContain('To: cloudpulse.project@gmail.com');
    expect(secondMime).not.toContain(DEMO_NOTIFICATION_EMAIL);

    // Forging demo user id without demo: true claim must NOT enter demo router
    const forgedToken = jwt.sign({ sub: DEMO_USER_ID, role: 'ADMIN' }, process.env.JWT_SECRET);
    const forgedRes = await request(app)
      .post('/azure/vms/rg-development/worker-dev-01/start')
      .set('Authorization', `Bearer ${forgedToken}`);
    expect(forgedRes.status).toBe(401);
  });
});
