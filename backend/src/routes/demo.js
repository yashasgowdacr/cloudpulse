const express = require('express');
const jwt = require('jsonwebtoken');
const { sendNotification } = require('../services/notificationService');

const router = express.Router();
const azureRouter = express.Router();
const DEMO_USER_ID = '00000000-0000-4000-8000-000000000001';
const DEMO_CONNECTION_ID = '00000000-0000-4000-8000-000000000002';
const DEMO_NOTIFICATION_EMAIL = 'utkarshv12.01@gmail.com';

function demoGate(req, res, next) {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) return next();
  try {
    const decoded = jwt.verify(header.slice(7).trim(), process.env.JWT_SECRET);
    if (decoded.demo === true && decoded.sub === DEMO_USER_ID) {
      req.user = {
        id: DEMO_USER_ID,
        name: 'CloudPulse User',
        email: 'user@cloudpulse.app',
        role: 'ADMIN',
        status: 'ACTIVE',
        isDemo: true
      };
      return next();
    }
  } catch (error) {
    // Let the normal authentication middleware produce the canonical 401.
  }
  return next();
}

function demoOnly(req, res, next) {
  return req.user?.isDemo ? next() : next('router');
}

const connection = {
  id: DEMO_CONNECTION_ID,
  connectionName: 'Primary Cloud Subscription',
  subscriptionId: '00000000-0000-4000-8000-000000000003',
  tenantId: '00000000-0000-4000-8000-000000000004',
  clientId: '00000000-0000-4000-8000-000000000005',
  provider: 'AZURE',
  status: 'ACTIVE'
};

const demoPolicy = {
  idleCpuThreshold: 5,
  monitoringWindowMinutes: 30,
  autoShutdown: true,
  scheduledShutdownEnabled: true,
  scheduledShutdownTime: '22:00',
  scheduledStartEnabled: true,
  scheduledStartTime: '08:00',
  scheduleTimezone: 'UTC',
  scheduleDays: '1,2,3,4,5'
};

function createInitialVms() {
  return [
    {
      id: 'vm-web-01',
      name: 'web-production-01',
      vmName: 'web-production-01',
      resourceGroup: 'rg-production',
      location: 'East US',
      vmSize: 'Standard_D2s_v5',
      size: 'Standard_D2s_v5',
      powerState: 'running',
      status: 'running',
      averageCpuPercentage: 18.4,
      baseCpuPercentage: 18.4,
      isProtected: true,
      protectionReason: 'Production workload',
      policyExplanation: 'Protected: Production workload',
      provider: 'AZURE',
      connectionId: DEMO_CONNECTION_ID
    },
    {
      id: 'vm-api-01',
      name: 'api-staging-01',
      vmName: 'api-staging-01',
      resourceGroup: 'rg-staging',
      location: 'East US',
      vmSize: 'Standard_B2s',
      size: 'Standard_B2s',
      powerState: 'running',
      status: 'running',
      averageCpuPercentage: 3.1,
      baseCpuPercentage: 3.1,
      isProtected: false,
      policyExplanation: 'Active: Eligible for ON / OFF / Deallocate actions',
      provider: 'AZURE',
      connectionId: DEMO_CONNECTION_ID
    },
    {
      id: 'vm-worker-01',
      name: 'worker-dev-01',
      vmName: 'worker-dev-01',
      resourceGroup: 'rg-development',
      location: 'Central US',
      vmSize: 'Standard_B2s',
      size: 'Standard_B2s',
      powerState: 'deallocated',
      status: 'deallocated',
      averageCpuPercentage: 0,
      baseCpuPercentage: 4.2,
      isProtected: false,
      policyExplanation: 'Active: Eligible for ON / OFF / Deallocate actions',
      provider: 'AZURE',
      connectionId: DEMO_CONNECTION_ID
    }
  ];
}

function createInitialActions() {
  return [
    {
      id: 'action-1',
      vmName: 'worker-dev-01',
      action: 'DEALLOCATE',
      status: 'SUCCESS',
      cpuAverage: 1.8,
      reason: 'Idle development VM',
      createdAt: '2026-11-24T10:30:00.000Z',
      timestamp: '2026-11-24T10:30:00.000Z'
    },
    {
      id: 'action-2',
      vmName: 'api-staging-01',
      action: 'EVALUATE',
      status: 'SKIPPED',
      cpuAverage: 3.1,
      reason: 'Monitoring window not met',
      createdAt: '2026-11-23T08:15:00.000Z',
      timestamp: '2026-11-23T08:15:00.000Z'
    }
  ];
}

let vms = createInitialVms();
let actions = createInitialActions();
let notificationPreferences = {
  deallocationNotifications: true,
  optimizationNotifications: true
};
let actionCounter = 3;

function resetDemoState() {
  vms = createInitialVms();
  actions = createInitialActions();
  notificationPreferences = {
    deallocationNotifications: true,
    optimizationNotifications: true
  };
  actionCounter = 3;
}

function serializeVm(vm) {
  const { baseCpuPercentage, ...publicVm } = vm;
  return { ...publicVm };
}

function findDemoVm(resourceGroup, vmName) {
  const rgLower = String(resourceGroup || '').trim().toLowerCase();
  const vmLower = String(vmName || '').trim().toLowerCase();
  return vms.find(
    (v) => v.resourceGroup.toLowerCase() === rgLower && v.name.toLowerCase() === vmLower
  ) || null;
}

function recordDemoAction({ vmName, action, status, cpuAverage = null, reason }) {
  const timestamp = new Date().toISOString();
  const entry = {
    id: `action-${actionCounter++}`,
    vmName,
    action,
    status,
    cpuAverage,
    reason,
    createdAt: timestamp,
    timestamp
  };
  actions.unshift(entry);
  return entry;
}

async function dispatchDemoEmail({ vmName, action, status, cpuAverage, reason, timestamp }) {
  if (!notificationPreferences.deallocationNotifications) {
    return {
      recipient: DEMO_NOTIFICATION_EMAIL,
      sent: false,
      skipped: true,
      reason: 'NOTIFICATIONS_DISABLED'
    };
  }

  try {
    const result = await sendNotification({
      recipientEmail: DEMO_NOTIFICATION_EMAIL,
      overrideRecipient: true,
      vmName,
      action,
      status,
      cpuAverage,
      reason,
      timestamp
    });

    return {
      recipient: DEMO_NOTIFICATION_EMAIL,
      sent: Boolean(result && result.success),
      provider: result?.provider || null,
      messageId: result?.messageId || null,
      reason: result?.reason || result?.error || null
    };
  } catch (err) {
    console.error('[DEMO-NOTIFICATION] Error dispatching email:', err.message);
    return {
      recipient: DEMO_NOTIFICATION_EMAIL,
      sent: false,
      provider: null,
      reason: err.message
    };
  }
}

function formatEmailNotice(emailNotification) {
  if (emailNotification.sent) {
    return ` Email alert sent to ${DEMO_NOTIFICATION_EMAIL}.`;
  }
  if (emailNotification.skipped) {
    return ' (Email alerts are currently disabled in Settings.)';
  }
  const providerPrefix = emailNotification.provider ? `${emailNotification.provider}: ` : '';
  return ` (Email alert target: ${DEMO_NOTIFICATION_EMAIL}; ${providerPrefix}${emailNotification.reason || 'email transport unconfigured'}.)`;
}

const DEMO_TRANSITION_CONFIG = {
  START: {
    action: 'START',
    nextState: 'running',
    alreadyInStates: ['running'],
    allowProtected: true,
    skipReason: (vm) => `Start skipped: Virtual machine '${vm.name}' is already ${vm.powerState}.`,
    successReason: (vm) => `Virtual machine '${vm.name}' was powered ON (started) in resource group '${vm.resourceGroup}'.`
  },
  STOP: {
    action: 'STOP',
    nextState: 'stopped',
    alreadyInStates: ['stopped', 'deallocated'],
    allowProtected: false,
    blockedReason: 'Power off blocked: Virtual machine is in a production environment.',
    skipReason: (vm) => `Power off skipped: Virtual machine '${vm.name}' is already ${vm.powerState}.`,
    successReason: (vm) => `Virtual machine '${vm.name}' was powered OFF (stopped) in resource group '${vm.resourceGroup}'.`
  },
  DEALLOCATE: {
    action: 'DEALLOCATE',
    nextState: 'deallocated',
    alreadyInStates: ['deallocated'],
    allowProtected: false,
    blockedReason: 'Shutdown blocked: Virtual machine is in a production environment.',
    skipReason: (vm) => `Deallocation skipped: Virtual machine '${vm.name}' is already ${vm.powerState}.`,
    successReason: (vm, source) => source === 'optimization-scan'
      ? `Idle virtual machine '${vm.name}' was automatically deallocated in resource group '${vm.resourceGroup}'.`
      : `Virtual machine '${vm.name}' was successfully deallocated in resource group '${vm.resourceGroup}'.`
  }
};

async function executeDemoVmTransition(vm, targetAction, { source = 'manual' } = {}) {
  const cfg = DEMO_TRANSITION_CONFIG[targetAction];
  if (!cfg) {
    throw new Error(`Unsupported demo VM transition: ${targetAction}`);
  }

  if (!cfg.allowProtected && vm.isProtected) {
    const reason = cfg.blockedReason;
    recordDemoAction({ vmName: vm.name, action: cfg.action, status: 'BLOCKED', cpuAverage: null, reason });
    return {
      vmName: vm.name,
      action: cfg.action,
      executed: false,
      allowed: false,
      status: 'BLOCKED',
      reason
    };
  }

  if (cfg.alreadyInStates.includes(vm.powerState)) {
    const reason = cfg.skipReason(vm);
    recordDemoAction({ vmName: vm.name, action: cfg.action, status: 'SKIPPED', cpuAverage: null, reason });
    return {
      vmName: vm.name,
      action: cfg.action,
      executed: false,
      allowed: false,
      status: 'SKIPPED',
      reason
    };
  }

  const prevCpu = vm.powerState === 'running' ? vm.averageCpuPercentage : null;
  vm.powerState = cfg.nextState;
  vm.status = cfg.nextState;
  vm.averageCpuPercentage = cfg.nextState === 'running' ? (vm.baseCpuPercentage ?? 4.2) : 0;

  const baseReason = cfg.successReason(vm, source);
  const actionEntry = recordDemoAction({
    vmName: vm.name,
    action: cfg.action,
    status: 'SUCCESS',
    cpuAverage: prevCpu,
    reason: baseReason
  });

  const emailNotification = await dispatchDemoEmail({
    vmName: vm.name,
    action: cfg.action,
    status: 'SUCCESS',
    cpuAverage: prevCpu,
    reason: baseReason,
    timestamp: actionEntry.timestamp
  });

  const fullReason = `${baseReason}${formatEmailNotice(emailNotification)}`;
  actionEntry.reason = fullReason;

  return {
    vmName: vm.name,
    action: cfg.action,
    executed: true,
    allowed: true,
    status: cfg.nextState,
    message: fullReason,
    reason: fullReason,
    emailNotification
  };
}

async function handleSingleDemoVmAction(req, res, targetAction) {
  const { resourceGroup, vmName } = req.params;
  const vm = findDemoVm(resourceGroup, vmName);

  if (!vm) {
    return res.status(404).json({
      error: 'VM_NOT_FOUND',
      message: `Virtual machine '${vmName}' was not found in resource group '${resourceGroup}'.`
    });
  }

  const result = await executeDemoVmTransition(vm, targetAction);
  return res.json(result);
}

async function handleBulkDemoVmAction(req, res, targetAction) {
  const items = req.body && req.body.vms;
  if (!Array.isArray(items) || items.length === 0 || items.length > 25) {
    return res.status(400).json({
      error: 'VM_BATCH_INVALID',
      message: 'Provide between 1 and 25 virtual machines.'
    });
  }

  const results = {
    success: [],
    skipped: [],
    protected: [],
    failed: [],
    emailNotifications: []
  };

  for (const item of items) {
    const { resourceGroup, vmName } = item || {};
    if (!resourceGroup || !vmName) {
      results.failed.push({ resourceGroup, vmName, status: 'FAILED', reason: 'Missing resourceGroup or vmName' });
      continue;
    }

    const vm = findDemoVm(resourceGroup, vmName);
    if (!vm) {
      results.failed.push({ resourceGroup, vmName, status: 'FAILED', reason: 'Virtual machine not found' });
      continue;
    }

    const outcome = await executeDemoVmTransition(vm, targetAction);
    if (outcome.executed) {
      results.success.push({ vmName: vm.name, resourceGroup: vm.resourceGroup, status: outcome.status, reason: outcome.reason });
      if (outcome.emailNotification) {
        results.emailNotifications.push({ vmName: vm.name, ...outcome.emailNotification });
      }
    } else if (outcome.status === 'BLOCKED') {
      results.protected.push({ vmName: vm.name, resourceGroup: vm.resourceGroup, status: 'PROTECTED', reason: outcome.reason });
    } else {
      results.skipped.push({ vmName: vm.name, resourceGroup: vm.resourceGroup, status: 'SKIPPED', reason: outcome.reason });
    }
  }

  return res.json(results);
}

async function runDemoOptimizationScan() {
  let eligible = 0;
  let protectedCount = 0;
  let skipped = 0;
  const results = [];

  for (const vm of vms) {
    if (vm.isProtected) {
      protectedCount++;
      continue;
    }
    if (vm.powerState !== 'running') {
      skipped++;
      continue;
    }
    if (vm.averageCpuPercentage < demoPolicy.idleCpuThreshold && demoPolicy.autoShutdown) {
      eligible++;
      const outcome = await executeDemoVmTransition(vm, 'DEALLOCATE', { source: 'optimization-scan' });
      results.push(outcome);
    } else {
      skipped++;
    }
  }

  return {
    status: 'SUCCESS',
    message: 'Optimization scan completed.',
    scanned: vms.length,
    eligible,
    protected: protectedCount,
    skipped,
    results
  };
}

function escapeCsvCell(value) {
  const str = value === null || value === undefined ? '' : String(value);
  if (/[",\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function ok(data) { return (req, res) => res.json(data); }
router.use(demoGate, demoOnly);

router.get('/api/azure-connections', ok({ count: 1, connections: [connection] }));
router.get('/api/azure-connections/:id', (req, res) => req.params.id === DEMO_CONNECTION_ID ? res.json({ connection }) : res.status(404).json({ error: 'Azure connection not found' }));
router.post('/api/azure-connections', (req, res) => res.status(403).json({ error: 'Connections are read-only for this account.' }));
router.delete('/api/azure-connections/:id', (req, res) => res.status(403).json({ error: 'Connections are read-only for this account.' }));

router.get('/api/cloud/providers', ok({ providers: [
  { provider: 'AZURE', displayName: 'Microsoft Azure', capabilities: { discovery: true, metrics: true, lifecycle: true, cost: true } },
  { provider: 'AWS', displayName: 'Amazon Web Services', capabilities: { discovery: true, metrics: true, lifecycle: true, cost: false } },
  { provider: 'GCP', displayName: 'Google Cloud Platform', capabilities: { discovery: true, metrics: true, lifecycle: true, cost: false } }
] }));
router.get('/api/cloud/connections', ok({ connections: [connection] }));
router.get('/api/cloud/vms', (req, res) => res.json({ count: vms.length, vms: vms.map(serializeVm) }));
router.post('/api/cloud/connections', (req, res) => res.status(403).json({ error: 'Connections are read-only for this account.' }));
router.delete('/api/cloud/connections/:id', (req, res) => res.status(403).json({ error: 'Connections are read-only for this account.' }));

router.get('/api/cost/month-to-date', ok({ totalCost: 1842.67, currency: 'USD', timeframe: 'MonthToDate', source: 'Cloud billing data', isStale: false }));
router.get('/api/cost/resource/:resourceGroup/:resourceName', (req, res) => res.json({ resourceGroup: req.params.resourceGroup, resourceName: req.params.resourceName, totalCost: 412.28, currency: 'USD', timeframe: 'MonthToDate', dataFound: true, source: 'Cloud billing data', isStale: false }));
router.get('/api/cost/vm-price/:resourceGroup/:vmName', (req, res) => {
  const vm = findDemoVm(req.params.resourceGroup, req.params.vmName);
  const hourlyPrice = vm?.vmSize === 'Standard_D2s_v5' ? 0.096 : 0.0416;
  return res.json({
    vmSize: vm?.vmSize || 'Standard_B2s',
    region: vm?.location || 'East US',
    hourlyPrice,
    currency: 'USD',
    priceUnit: '1 Hour',
    dataFound: true,
    source: 'Cloud pricing data'
  });
});
router.get('/api/cost/savings/:resourceGroup/:vmName', (req, res) => {
  const vm = findDemoVm(req.params.resourceGroup, req.params.vmName);
  const target = vm || vms[1];
  const hourlyPrice = target.vmSize === 'Standard_D2s_v5' ? 0.096 : 0.0416;
  const isStopped = target.powerState === 'stopped' || target.powerState === 'deallocated';
  const isIdle = !isStopped && target.averageCpuPercentage < demoPolicy.idleCpuThreshold;
  return res.json({
    vmName: target.name,
    resourceGroup: target.resourceGroup,
    vmSize: target.vmSize,
    region: target.location,
    hourlyPrice,
    currency: 'USD',
    isStopped,
    idle: isIdle,
    cpuAverage: isStopped ? null : target.averageCpuPercentage,
    potentialHourlySavings: isIdle ? hourlyPrice : 0,
    potential30MinuteSavings: isIdle ? Number((hourlyPrice / 2).toFixed(4)) : 0,
    isEstimate: true,
    source: 'Cloud pricing data',
    reason: isStopped
      ? `Virtual machine '${target.name}' is currently ${target.powerState}. Compute charges are paused.`
      : isIdle
        ? `Average CPU (${target.averageCpuPercentage}%) is below the ${demoPolicy.idleCpuThreshold}% threshold.`
        : `Average CPU (${target.averageCpuPercentage}%) is at or above the ${demoPolicy.idleCpuThreshold}% threshold.`
  });
});

router.get('/api/dashboard/kpis', (req, res) => {
  const activeVmCount = vms.filter((v) => v.powerState === 'running').length;
  const idleVmCount = vms.filter((v) => v.powerState === 'running' && v.averageCpuPercentage < demoPolicy.idleCpuThreshold).length;
  const protectedVmCount = vms.filter((v) => v.isProtected).length;
  const totalOptimizationActions = actions.filter((a) => a.status === 'SUCCESS').length;
  return res.json({
    kpis: {
      actualMonthToDateCost: 1842.67,
      estimatedProjectedCost: 2211.20,
      potentialMonthlySavings: 318.44,
      estimatedAvoidedCost: 126.75,
      currency: 'USD',
      activeVmCount,
      idleVmCount,
      protectedVmCount,
      totalOptimizationActions
    },
    labels: {
      actual: 'ACTUAL BILLED',
      estimated: 'ESTIMATED PROJECTED',
      potential: 'POTENTIAL SAVINGS',
      avoided: 'ESTIMATED AVOIDED COST'
    }
  });
});

router.get('/api/dashboard/trends', ok({
  dailyTrends: [
    { date: '2026-11-20', cost: 244.12, currency: 'USD' },
    { date: '2026-11-21', cost: 251.44, currency: 'USD' },
    { date: '2026-11-22', cost: 238.91, currency: 'USD' },
    { date: '2026-11-23', cost: 269.12, currency: 'USD' },
    { date: '2026-11-24', cost: 281.37, currency: 'USD' },
    { date: '2026-11-25', cost: 276.88, currency: 'USD' }
  ],
  byResourceGroup: [
    { resourceGroup: 'rg-production', cost: 1034.18, currency: 'USD' },
    { resourceGroup: 'rg-staging', cost: 512.49, currency: 'USD' },
    { resourceGroup: 'rg-platform', cost: 296.00, currency: 'USD' }
  ]
}));
router.get('/api/dashboard/savings-analytics', ok({ totalSavings: 318.44, monthlySavings: 318.44, savingsByDay: [{ date: '2026-11-24', amount: 12.48 }], currency: 'USD' }));
router.get('/api/actions', (req, res) => res.json({ count: actions.length, actions }));
router.get('/api/actions/:vmName', (req, res) => {
  const targetLower = req.params.vmName.toLowerCase();
  const matched = actions.filter((a) => a.vmName.toLowerCase() === targetLower);
  return res.json({ vmName: req.params.vmName, count: matched.length, actions: matched });
});
router.get('/api/anomalies', ok({ count: 1, anomalies: [{ id: 'anomaly-1', resourceName: 'web-production-01', actualCost: 412.28, expectedCost: 300, deviationPercentage: 37.43, severity: 'MEDIUM', status: 'OPEN', reason: 'Cost above expected daily trend' }] }));
router.post('/api/anomalies/:id/acknowledge', ok({ message: 'Cost anomaly acknowledged successfully.' }));

router.get('/api/budgets', ok({ count: 1, budgets: [{ id: 'budget-1', name: 'Monthly cloud budget', subscriptionId: connection.subscriptionId, monthlyAmount: 3000, currency: 'USD', warningThresholdPct: 80, criticalThresholdPct: 100, currentSpend: 1842.67, utilizationPct: 61.42, status: 'ON_TRACK' }] }));
router.get('/api/budgets/:id', ok({ budget: { id: 'budget-1', name: 'Monthly cloud budget', subscriptionId: connection.subscriptionId, monthlyAmount: 3000, currency: 'USD', warningThresholdPct: 80, criticalThresholdPct: 100 } }));
router.post('/api/budgets', (req, res) => res.status(403).json({ error: 'This account is read-only.' }));
router.put('/api/budgets/:id', (req, res) => res.status(403).json({ error: 'This account is read-only.' }));
router.delete('/api/budgets/:id', (req, res) => res.status(403).json({ error: 'This account is read-only.' }));

router.get('/api/settings', (req, res) => res.json({
  user: {
    id: DEMO_USER_ID,
    name: 'CloudPulse User',
    email: 'user@cloudpulse.app',
    role: 'ADMIN',
    status: 'ACTIVE',
    isDemo: true
  },
  notifications: { ...notificationPreferences },
  notificationRecipient: DEMO_NOTIFICATION_EMAIL,
  exclusionTagsCount: 1
}));
router.get('/api/settings/notifications', (req, res) => res.json({
  preferences: { ...notificationPreferences },
  recipient: DEMO_NOTIFICATION_EMAIL
}));
router.get('/api/settings/exclusion-tags', ok({ tags: [{ id: 'tag-1', tagKey: 'Environment', tagValue: 'production', createdAt: '2026-11-01T00:00:00.000Z' }] }));
router.patch('/api/settings/password', (req, res) => res.status(403).json({ error: 'Password changes are unavailable for this account.' }));
router.patch('/api/settings/notifications', (req, res) => {
  const { deallocationNotifications, optimizationNotifications } = req.body || {};
  if (deallocationNotifications !== undefined && typeof deallocationNotifications !== 'boolean') {
    return res.status(400).json({ error: 'NOTIFICATION_PREFS_UPDATE_FAILURE', message: 'deallocationNotifications must be a boolean' });
  }
  if (optimizationNotifications !== undefined && typeof optimizationNotifications !== 'boolean') {
    return res.status(400).json({ error: 'NOTIFICATION_PREFS_UPDATE_FAILURE', message: 'optimizationNotifications must be a boolean' });
  }
  if (deallocationNotifications !== undefined) {
    notificationPreferences.deallocationNotifications = deallocationNotifications;
  }
  if (optimizationNotifications !== undefined) {
    notificationPreferences.optimizationNotifications = optimizationNotifications;
  }
  return res.json({
    message: 'Notification preferences updated successfully.',
    preferences: { ...notificationPreferences },
    recipient: DEMO_NOTIFICATION_EMAIL
  });
});
router.post('/api/settings/exclusion-tags', (req, res) => res.status(403).json({ error: 'This account is read-only.' }));
router.delete('/api/settings/exclusion-tags/:id', (req, res) => res.status(403).json({ error: 'This account is read-only.' }));

router.get('/api/optimization-policy', ok({ policy: { ...demoPolicy } }));
router.get('/api/optimization-policy/scopes', ok({ scopes: [{ id: 'scope-1', scopeType: 'RESOURCE_GROUP', scopeValue: 'rg-development', idleCpuThreshold: 5, monitoringWindowMinutes: 30, autoShutdown: true, priority: 50 }] }));
router.post('/api/optimization-policy/resolve', ok({ isProtected: false, autoShutdown: true, explanation: 'Policy allows shutdown for idle non-production resources.', sourceScope: 'rg-development' }));
router.put('/api/optimization-policy', (req, res) => res.status(403).json({ error: 'This account is read-only.' }));
router.post('/api/optimization-policy/scopes', (req, res) => res.status(403).json({ error: 'This account is read-only.' }));
router.put('/api/optimization-policy/scopes/:id', (req, res) => res.status(403).json({ error: 'This account is read-only.' }));
router.delete('/api/optimization-policy/scopes/:id', (req, res) => res.status(403).json({ error: 'This account is read-only.' }));

router.post('/api/optimization/run-now', async (req, res) => {
  const summary = await runDemoOptimizationScan();
  return res.json(summary);
});
router.get('/api/scheduler/run-now', async (req, res) => {
  const summary = await runDemoOptimizationScan();
  return res.json(summary);
});
router.post('/api/scheduler/run-now', async (req, res) => {
  const summary = await runDemoOptimizationScan();
  return res.json(summary);
});
router.get('/api/notifications/test', async (req, res) => {
  const timestamp = new Date().toISOString();
  const result = await sendNotification({
    recipientEmail: DEMO_NOTIFICATION_EMAIL,
    overrideRecipient: true,
    vmName: 'demo-test-vm',
    action: 'START',
    status: 'SUCCESS',
    cpuAverage: null,
    reason: 'Manual demo test notification triggered via /api/notifications/test',
    timestamp
  });

  if (result.success) {
    return res.json({
      success: true,
      provider: result.provider || 'email-service',
      message: `Test email notification sent successfully via ${result.provider || 'email service'} to ${DEMO_NOTIFICATION_EMAIL}.`,
      messageId: result.messageId,
      recipient: DEMO_NOTIFICATION_EMAIL,
      timestamp
    });
  }

  return res.status(500).json({
    status: 'FAILED',
    message: `Failed to send test email notification: ${result.error || result.reason}`,
    recipient: DEMO_NOTIFICATION_EMAIL
  });
});

router.get('/api/admin/metrics', (req, res) => res.json({
  metrics: {
    totalTenants: 1,
    activeTenants: 1,
    totalAzureConnections: 1,
    totalOptimizationActions: actions.length,
    successfulDeallocations: actions.filter((a) => a.action === 'DEALLOCATE' && a.status === 'SUCCESS').length,
    totalEstimatedAvoidedCost: 318.44,
    currency: 'USD'
  }
}));
router.get('/api/export/vms', (req, res) => {
  const header = 'VM Name,Resource Group,Location,Power State';
  const rows = vms.map((v) => [v.name, v.resourceGroup, v.location, v.powerState].map(escapeCsvCell).join(','));
  return res.type('text/csv').send(`${[header, ...rows].join('\n')}\n`);
});
router.get('/api/export/actions', (req, res) => {
  const header = 'Timestamp (UTC),VM Name,Action,Status,CPU Average (%),Connection,Reason / Details';
  const rows = actions.map((a) => [
    a.createdAt,
    a.vmName,
    a.action,
    a.status,
    a.cpuAverage ?? '',
    connection.connectionName,
    a.reason
  ].map(escapeCsvCell).join(','));
  return res.type('text/csv').send(`${[header, ...rows].join('\n')}\n`);
});
router.get('/api/export/costs', (req, res) => res.type('text/csv').send('Date,Resource,Cost,Currency\n2026-11-25,api-staging-01,1842.67,USD\n'));

azureRouter.use(demoGate, demoOnly);
azureRouter.get('/vms', (req, res) => res.json({ count: vms.length, vms: vms.map(serializeVm) }));
azureRouter.get('/vms/:resourceGroup/:vmName/metrics', (req, res) => {
  const vm = findDemoVm(req.params.resourceGroup, req.params.vmName) || vms[1];
  const avg = vm.powerState === 'running' ? vm.averageCpuPercentage : 0;
  return res.json({
    resourceGroup: vm.resourceGroup,
    vmName: vm.name,
    metricName: 'Percentage CPU',
    timespan: 'PT30M',
    averageCpuPercentage: avg,
    dataPointsCount: vm.powerState === 'running' ? 6 : 0,
    dataPoints: vm.powerState === 'running' ? [avg - 0.3, avg + 0.3, avg, avg - 0.1, avg + 0.1, avg].map((n) => Number(Math.max(0, n).toFixed(2))) : []
  });
});
azureRouter.get('/vms/:resourceGroup/:vmName/idle', (req, res) => {
  const vm = findDemoVm(req.params.resourceGroup, req.params.vmName) || vms[1];
  const isRunning = vm.powerState === 'running';
  const idle = isRunning && vm.averageCpuPercentage < demoPolicy.idleCpuThreshold;
  return res.json({
    vmName: vm.name,
    idle,
    cpuAverage: isRunning ? vm.averageCpuPercentage : null,
    threshold: demoPolicy.idleCpuThreshold,
    monitoringWindowMinutes: demoPolicy.monitoringWindowMinutes,
    reason: isRunning
      ? (idle ? 'Average CPU is below the configured threshold.' : 'Average CPU is at or above the configured threshold.')
      : `VM is currently ${vm.powerState}.`
  });
});
azureRouter.get('/vms/:resourceGroup/:vmName/policy', (req, res) => {
  const vm = findDemoVm(req.params.resourceGroup, req.params.vmName) || vms[1];
  return res.json({
    allowed: !vm.isProtected,
    autoShutdown: demoPolicy.autoShutdown,
    reason: vm.isProtected ? 'VM is protected as a production workload.' : 'VM is eligible for non-production lifecycle actions.'
  });
});
azureRouter.post('/vms/:resourceGroup/:vmName/shutdown', (req, res) => handleSingleDemoVmAction(req, res, 'DEALLOCATE'));
azureRouter.post('/vms/:resourceGroup/:vmName/stop', (req, res) => handleSingleDemoVmAction(req, res, 'STOP'));
azureRouter.post('/vms/:resourceGroup/:vmName/start', (req, res) => handleSingleDemoVmAction(req, res, 'START'));
azureRouter.post('/vms/bulk/deallocate', (req, res) => handleBulkDemoVmAction(req, res, 'DEALLOCATE'));
azureRouter.post('/vms/bulk/stop', (req, res) => handleBulkDemoVmAction(req, res, 'STOP'));
azureRouter.post('/vms/bulk/start', (req, res) => handleBulkDemoVmAction(req, res, 'START'));

module.exports = {
  router,
  azureRouter,
  DEMO_USER_ID,
  DEMO_NOTIFICATION_EMAIL,
  resetDemoState
};
