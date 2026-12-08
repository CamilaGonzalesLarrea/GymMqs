'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHmac, randomUUID } = require('node:crypto');
const { once } = require('node:events');
const express = require('express');
const createCrmDashboardRoutes = require('../routes/crm-dashboard.routes');
const { errorHandler } = require('../middlewares/errors');
const CrmDashboardService = require('../services/crm-dashboard.service');

const CUSTOM_PERIOD = { period: 'custom', from: '2026-09-01', to: '2026-09-30' };

function dashboardDb(overrides = {}) {
  const calls = [];
  const responses = {
    prospectRows: [{ registered: 10, converted: 3, contacted: 4 }],
    stageRows: [
      { stage: 'NEW', total: 2, open_count: 2, estimated_open_amount: '100.00' },
      { stage: 'CONTACTED', total: 1, open_count: 1, estimated_open_amount: '50.00' },
      { stage: 'WON', total: 3, open_count: 0, estimated_open_amount: '0.00' },
      { stage: 'LOST', total: 1, open_count: 0, estimated_open_amount: '0.00' },
    ],
    closedRows: [{ won: 2, lost: 1 }],
    salesRows: [{ valid_sales_amount: '45.50' }],
    activityRows: [{ pending: 7, overdue: 2, completed: 5 }],
    trendRows: [{ period: '2026-09-01', total: 2 }, { period: '2026-09-30', total: 1 }],
    upcomingRows: [{
      activity_id: 15,
      prospect_id: 8,
      prospect_name: 'Ana Pérez',
      subject: 'Llamar por los horarios',
      activity_type: 'CALL',
      scheduled_at: '2026-12-08 10:00:00',
      assigned_user_id: 7,
      responsible_name: 'recepcion',
      opportunity_id: 6,
      opportunity_stage: 'CONTACTED',
    }],
    userRows: [{ id_user: 7, username: 'recepcion', status: 'ACTIVE' }],
    earliestRows: [{ first_date: '2026-01-02' }],
    ...overrides,
  };

  return {
    calls,
    async query(sql, params = []) {
      calls.push({ sql, params });
      if (/SELECT DATE_FORMAT\(MIN\(p\.created_at\)/.test(sql)) return [responses.earliestRows];
      if (/SELECT COUNT\(\*\) AS registered/.test(sql)) return [responses.prospectRows];
      if (/SELECT o\.stage, COUNT\(\*\) AS total/.test(sql)) return [responses.stageRows];
      if (/AS won/.test(sql) && /AS lost/.test(sql)) return [responses.closedRows];
      if (/AS valid_sales_amount/.test(sql)) return [responses.salesRows];
      if (/AS pending/.test(sql) && /AS completed/.test(sql)) return [responses.activityRows];
      if (/AS period, COUNT\(\*\) AS total/.test(sql)) return [responses.trendRows];
      if (/FROM crm_activities a/.test(sql) && /ORDER BY a\.scheduled_at ASC/.test(sql)) return [responses.upcomingRows];
      if (/SELECT u\.id_user, u\.username, u\.status/.test(sql)) return [responses.userRows];
      throw new Error(`Consulta de dashboard inesperada: ${sql}`);
    },
  };
}

function makeToken(userId) {
  const secret = process.env.JWT_SECRET;
  const header = Buffer.from(JSON.stringify({ typ: 'JWT', alg: 'HS256' })).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const payload = Buffer.from(JSON.stringify({
    sub: String(userId),
    iss: 'gym-mqs-api',
    aud: 'gym-mqs-web',
    iat: now,
    exp: now + 600,
    jti: randomUUID(),
  })).toString('base64url');
  const body = `${header}.${payload}`;
  const signature = createHmac('sha256', secret).update(body).digest('base64url');
  return `${body}.${signature}`;
}

async function withDashboardServer(db, callback) {
  const app = express();
  app.use('/api/erp/crm/dashboard', createCrmDashboardRoutes(db));
  app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const request = async (method, authorization, query = '') => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/erp/crm/dashboard${query}`, {
      method,
      headers: authorization ? { Authorization: `Bearer ${authorization}` } : {},
    });
    const text = await response.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    return { status: response.status, data };
  };
  try {
    await callback(request);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test('CRM dashboard calculates cohort rates and zero-fills all opportunity stages', async () => {
  const db = dashboardDb();
  const data = await new CrmDashboardService(db).getDashboard(CUSTOM_PERIOD, 7, 'OWN');

  assert.equal(data.metrics.prospectsRegistered, 10);
  assert.equal(data.metrics.prospectsConverted, 3);
  assert.equal(data.metrics.conversionRate, 30);
  assert.equal(data.metrics.contactedProspects, 4);
  assert.equal(data.metrics.contactRate, 40);
  assert.equal(data.metrics.openOpportunities, 3);
  assert.equal(data.metrics.estimatedOpenAmount, 150);
  assert.equal(data.metrics.wonOpportunities, 2);
  assert.equal(data.metrics.lostOpportunities, 1);
  assert.equal(data.metrics.pendingActivities, 7);
  assert.equal(data.metrics.overdueActivities, 2);
  assert.equal(data.metrics.completedActivities, 5);
  assert.equal(data.metrics.validSalesAmount, 45.5);
  assert.equal(data.opportunitiesByStage.length, 6);
  assert.deepEqual(
    data.opportunitiesByStage.map(({ stage, total }) => [stage, total]),
    [['NEW', 2], ['CONTACTED', 1], ['VISIT_SCHEDULED', 0], ['ENROLLMENT_PENDING', 0], ['WON', 3], ['LOST', 1]],
  );
  assert.equal(data.prospectsTrend.length, 30);
  assert.equal(data.prospectsTrend[0].total, 2);
  assert.equal(data.prospectsTrend[1].total, 0);
  assert.equal(data.upcomingActivities[0].opportunity_id, 6);

  const prospectsCall = db.calls.find(({ sql }) => /AS registered/.test(sql));
  const prospectsSql = prospectsCall.sql;
  assert.match(prospectsSql, /EXISTS \(/);
  assert.match(prospectsSql, /a\.result IN \(\?, \?, \?, \?, \?\)/);
  assert.deepEqual(prospectsCall.params.slice(0, 5), [
    'INTERESTED',
    'REQUESTS_INFORMATION',
    'VISIT_COMPLETED',
    'NOT_CONTINUE',
    'ENROLLMENT_PENDING',
  ]);
  assert.doesNotMatch(prospectsSql, /NO_RESPONSE|'OTHER'/);
});

test('zero records produce zero rates, amounts, activity metrics, and stage counts', async () => {
  const db = dashboardDb({
    prospectRows: [{ registered: 0, converted: 0, contacted: 0 }],
    stageRows: [],
    closedRows: [{}],
    salesRows: [{}],
    activityRows: [{}],
    trendRows: [],
    upcomingRows: [],
  });
  const data = await new CrmDashboardService(db).getDashboard(CUSTOM_PERIOD, 7, 'OWN');

  assert.equal(data.metrics.conversionRate, 0);
  assert.equal(data.metrics.contactRate, 0);
  assert.equal(data.metrics.estimatedOpenAmount, 0);
  assert.equal(data.metrics.validSalesAmount, 0);
  assert.equal(data.metrics.pendingActivities, 0);
  assert.equal(data.metrics.overdueActivities, 0);
  assert.equal(data.metrics.completedActivities, 0);
  assert.ok(data.opportunitiesByStage.every((stage) => stage.total === 0));
  assert.ok(data.prospectsTrend.every((period) => period.total === 0));
  assert.deepEqual(data.upcomingActivities, []);
});

test('valid sales require a registered payment and aggregate once per opportunity, without membership expiry checks', async () => {
  const db = dashboardDb();
  const data = await new CrmDashboardService(db).getDashboard(CUSTOM_PERIOD, 7, 'OWN');
  const salesCall = db.calls.find(({ sql }) => /AS valid_sales_amount/.test(sql));
  const upcomingCall = db.calls.find(({ sql }) => /ORDER BY a\.scheduled_at ASC/.test(sql));

  assert.equal(data.metrics.validSalesAmount, 45.5);
  assert.match(salesCall.sql, /pay\.status = 'REGISTERED'/);
  assert.match(salesCall.sql, /GROUP BY o\.opportunity_id/);
  assert.match(salesCall.sql, /m\.id_customer = p\.customer_id/);
  assert.match(salesCall.sql, /m\.id_plan = o\.plan_id/);
  assert.doesNotMatch(salesCall.sql, /m\.status|m\.end_date/);
  assert.deepEqual(salesCall.params.slice(0, 2), ['2026-09-01 04:00:00', '2026-10-01 03:59:59']);
  assert.match(upcomingCall.sql, /a\.status = 'PENDING' AND a\.scheduled_at > \?/);
  assert.match(upcomingCall.sql, /ORDER BY a\.scheduled_at ASC/);
  assert.match(upcomingCall.sql, /LIMIT 8/);
});

test('responsible and period filters use each CRM record owner and the Bolivia timezone', async () => {
  const db = dashboardDb({ userRows: [] });
  const data = await new CrmDashboardService(db).getDashboard({
    ...CUSTOM_PERIOD,
    assigned_user_id: '19',
  }, 7, 'ALL');

  assert.equal(data.responsible.selectedId, 19);
  assert.equal(data.responsible.canFilter, true);
  assert.ok(db.calls.filter(({ sql }) => /assigned_user_id = \?/.test(sql)).length >= 5);
  assert.ok(db.calls.every(({ sql, params }) => !/assigned_user_id = \?/.test(sql) || params.includes(19)));
  assert.equal(data.period.timezone, 'America/La_Paz');

  await assert.rejects(
    new CrmDashboardService(dashboardDb()).getDashboard({ ...CUSTOM_PERIOD, assigned_user_id: '19' }, 7, 'OWN'),
    (error) => error.status === 403,
  );
});

test('all-period and preset ranges are resolved in Bolivia and custom dates are validated', async () => {
  const db = dashboardDb();
  const service = new CrmDashboardService(db);
  const today = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/La_Paz',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date()).filter((part) => part.type !== 'literal');
  const todayValues = Object.fromEntries(today.map((part) => [part.type, part.value]));
  const todayString = `${todayValues.year}-${todayValues.month}-${todayValues.day}`;
  const snapshot = await service.getDashboard({ period: 'today' }, 7, 'OWN');
  assert.equal(snapshot.period.from, todayString);
  assert.equal(snapshot.period.to, todayString);

  const allPeriod = await service.getDashboard({ period: 'all' }, 7, 'OWN');
  assert.equal(allPeriod.period.from, '2026-01-02');
  assert.equal(allPeriod.period.to, todayString);
  assert.equal(allPeriod.period.granularity, 'month');

  await assert.rejects(
    service.getDashboard({ period: 'custom', from: '2026-02-30', to: '2026-03-01' }, 7, 'OWN'),
    (error) => error.status === 400,
  );
  await assert.rejects(
    service.getDashboard({ period: 'custom', from: '2026-03-02', to: '2026-03-01' }, 7, 'OWN'),
    (error) => error.status === 400,
  );
  const monthBoundary = await service.getDashboard({
    period: 'custom',
    from: '2026-01-01',
    to: '2026-02-01',
  }, 7, 'OWN');
  assert.equal(monthBoundary.period.granularity, 'month');
  assert.deepEqual(monthBoundary.prospectsTrend.map(({ period }) => period), ['2026-01', '2026-02']);
});

test('dashboard endpoint requires JWT and current report permission and remains read-only', async () => {
  const originalSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = 'crm-dashboard-test-secret-at-least-32-bytes';
  let permissions = ['CRM_REPORTS_OWN'];
  const dataDb = dashboardDb();
  const db = {
    async query(sql, params = []) {
      if (/FROM users AS u/.test(sql)) {
        return [[{
          id_user: 7,
          username: 'recepcion',
          user_status: 'ACTIVE',
          id_role: 2,
          role: 'Recepcionista',
          role_status: 'ACTIVE',
        }]];
      }
      if (/FROM users u/.test(sql) && /erp_role_permissions/.test(sql)) {
        return [permissions.map((permission_code) => ({ permission_code }))];
      }
      return dataDb.query(sql, params);
    },
  };

  try {
    await withDashboardServer(db, async (request) => {
      assert.equal((await request('GET', null)).status, 401);
      assert.equal((await request('GET', makeToken(7))).status, 200);
      assert.equal((await request('POST', makeToken(7))).status, 404);
      permissions = ['CRM_REPORTS_ALL'];
      assert.equal((await request('GET', makeToken(7))).status, 200);
      assert.equal(dataDb.calls.some(({ sql }) => /SELECT u\.id_user, u\.username, u\.status/.test(sql)), true);
      permissions = [];
      assert.equal((await request('GET', makeToken(7))).status, 403);
    });
  } finally {
    if (originalSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = originalSecret;
  }
});

test('database failures do not expose internal details through the dashboard endpoint', async () => {
  const originalSecret = process.env.JWT_SECRET;
  const originalConsoleError = console.error;
  process.env.JWT_SECRET = 'crm-dashboard-test-secret-at-least-32-bytes';
  console.error = () => {};
  const db = {
    async query(sql) {
      if (/FROM users AS u/.test(sql)) {
        return [[{
          id_user: 7,
          username: 'admin',
          user_status: 'ACTIVE',
          id_role: 1,
          role: 'Administrador',
          role_status: 'ACTIVE',
        }]];
      }
      if (/erp_role_permissions/.test(sql)) {
        return [[{ permission_code: 'CRM_REPORTS_ALL' }]];
      }
      throw new Error('private mysql connection detail');
    },
  };

  try {
    await withDashboardServer(db, async (request) => {
      const response = await request('GET', makeToken(7));
      assert.equal(response.status, 500);
      assert.equal(response.data.message, 'Internal server error');
      assert.doesNotMatch(JSON.stringify(response.data), /private mysql connection detail/);
    });
  } finally {
    console.error = originalConsoleError;
    if (originalSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = originalSecret;
  }
});
