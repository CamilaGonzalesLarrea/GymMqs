'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const CrmActivitiesService = require('../services/crm-activities.service');
const { parseBoliviaDate } = CrmActivitiesService;

test('Bolivia date parsing accepts evening times and UTC day, month, and year rollovers', () => {
  for (const [input, expected] of [
    ['2026-03-15T00:00', '2026-03-15 00:00:00'],
    ['2026-03-15T19:59', '2026-03-15 19:59:00'],
    ['2026-03-15T20:00', '2026-03-15 20:00:00'],
    ['2026-03-15T23:59', '2026-03-15 23:59:00'],
    ['2026-01-31T23:59', '2026-01-31 23:59:00'],
    ['2026-12-31T23:59', '2026-12-31 23:59:00'],
  ]) {
    assert.equal(parseBoliviaDate(input, 'La fecha'), expected);
  }
});

test('Bolivia date parsing rejects nonexistent calendar dates and invalid times', () => {
  for (const input of [
    '2026-02-29T12:00',
    '2026-13-01T12:00',
    '2026-04-31T12:00',
    '2026-03-15T24:00',
    '2026-03-15T23:60',
    '0999-03-15T12:00',
  ]) {
    assert.throws(() => parseBoliviaDate(input, 'La fecha'), (error) => error.status === 400);
  }
});

test('agenda date filters accept the final minute of the selected date', async () => {
  const calls = [];
  const db = {
    async getConnection() {
      throw new Error('No debe abrir una transacción para consultar la agenda');
    },
    async query(sql, params = []) {
      calls.push({ sql, params });
      if (/SELECT COUNT\(\*\) AS total FROM crm_activities a/.test(sql)) return [[{ total: 0 }]];
      if (/SELECT a\.\*/.test(sql)) return [[]];
      if (/SELECT status, COUNT\(\*\) total FROM crm_activities/.test(sql)) return [[]];
      if (/SELECT COUNT\(\*\) total FROM crm_activities WHERE status/.test(sql)) return [[{ total: 0 }]];
      throw new Error(`Unexpected agenda query: ${sql}`);
    },
  };

  await new CrmActivitiesService(db).list({ from: '2026-12-31', to: '2026-12-31' });

  assert.deepEqual(calls[0].params, ['2026-12-31 00:00:00', '2026-12-31 23:59:59']);
  assert.match(calls[0].sql, /a\.scheduled_at >= \? AND a\.scheduled_at <= \?/);
});

test('activity creation validates required relations and creates history transactionally', async () => {
  let committed = false;
  let insertActivity = null;
  let insertHistory = null;
  const connection = {
    async beginTransaction() {},
    async commit() { committed = true; },
    async rollback() {},
    release() {},
    async query(sql, params) {
      if (/GET_LOCK/.test(sql)) return [[{ acquired: 1 }]];
      if (/RELEASE_LOCK/.test(sql)) return [[{ released: 1 }]];
      if (/FROM crm_prospects/.test(sql)) return [[{ prospect_id: 1, status: 'NEW' }]];
      if (/FROM crm_opportunities/.test(sql)) return [[{ opportunity_id: 2, stage: 'NEW' }]];
      if (/FROM users u/.test(sql)) return [[{ allowed: 1 }]];
      if (/SELECT activity_id FROM crm_activities/.test(sql)) return [[]];
      if (/SELECT \*/.test(sql) || /FROM crm_activities a/.test(sql)) {
        return [[{ activity_id: 10, prospect_id: 1, opportunity_id: 2, subject: 'Llamar al prospecto', activity_type: 'CALL', status: 'PENDING', assigned_user_id: 7, scheduled_at: '2099-01-01 10:00:00' }]];
      }
      if (/INSERT INTO crm_activities/.test(sql)) {
        insertActivity = params;
        return [{ insertId: 10 }];
      }
      if (/INSERT INTO crm_activity_history/.test(sql)) {
        insertHistory = params;
        return [{ insertId: 1 }];
      }
      throw new Error(`Unexpected transaction query: ${sql}`);
    },
  };
  const db = {
    async getConnection() { return connection; },
    async query(sql) {
      if (/SELECT 1 FROM users u/.test(sql) && /permission_code = \?/.test(sql)) return [[{ allowed: 1 }]];
      if (/FROM users u/.test(sql) && /CRM_ACTIVITIES_WRITE/.test(sql)) return [[{ allowed: 1 }]];
      if (/FROM crm_prospects/.test(sql)) return [[{ prospect_id: 1, status: 'NEW' }]];
      if (/FROM crm_opportunities/.test(sql)) return [[{ opportunity_id: 2 }]];
      if (/FROM users u JOIN roles/.test(sql)) return [[{ allowed: 1 }]];
      if (/SELECT activity_id FROM crm_activities/.test(sql)) return [[]];
      if (/FROM crm_activities a/.test(sql)) return [[{ activity_id: 10, prospect_id: 1, opportunity_id: 2, subject: 'Llamar al prospecto', activity_type: 'CALL', status: 'PENDING', assigned_user_id: 7, scheduled_at: '2099-01-01 10:00:00' }]];
      throw new Error(`Unexpected service query: ${sql}`);
    },
  };
  const service = new CrmActivitiesService(db);
  const result = await service.create({
    prospect_id: 1,
    opportunity_id: 2,
    activity_type: 'CALL',
    subject: 'Llamar al prospecto',
    scheduled_at: '2099-01-01T10:00',
    assigned_user_id: 7,
    notes: 'Seguimiento',
  }, 7);
  assert.equal(result.activity_id, 10);
  assert.equal(committed, true);
  assert.equal(insertActivity[0], 1);
  assert.equal(insertHistory[0], 10);
});

test('activity rejects past dates and mismatched opportunities', async () => {
  const db = {
    async getConnection() { throw new Error('No debe abrir transaccion'); },
    async query(sql) {
      if (/FROM users u/.test(sql) && /permission_code/.test(sql)) return [[{ allowed: 1 }]];
      if (/FROM crm_prospects/.test(sql)) return [[{ prospect_id: 1, status: 'NEW' }]];
      if (/FROM crm_opportunities/.test(sql)) return [[]];
      if (/FROM users u JOIN roles/.test(sql)) return [[{ allowed: 1 }]];
      throw new Error(`Unexpected query: ${sql}`);
    },
  };
  const service = new CrmActivitiesService(db);
  await assert.rejects(
    service.create({ prospect_id: 1, opportunity_id: 99, activity_type: 'CALL', subject: 'Prueba', scheduled_at: '2020-01-01T10:00', assigned_user_id: 7 }, 7),
    (error) => error.status === 400,
  );
});

test('activity can be created from a prospect without adding or linking an opportunity', async () => {
  let insertedActivity;
  const connection = {
    async beginTransaction() {},
    async commit() {},
    async rollback() {},
    release() {},
    async query(sql, params) {
      if (/GET_LOCK/.test(sql)) return [[{ acquired: 1 }]];
      if (/RELEASE_LOCK/.test(sql)) return [[{ released: 1 }]];
      if (/FROM crm_prospects/.test(sql)) return [[{ prospect_id: 4, status: 'NEW' }]];
      if (/FROM users u/.test(sql)) return [[{ allowed: 1 }]];
      if (/SELECT activity_id FROM crm_activities/.test(sql)) return [[]];
      if (/INSERT INTO crm_activities/.test(sql)) {
        insertedActivity = params;
        return [{ insertId: 12 }];
      }
      if (/INSERT INTO crm_activity_history/.test(sql)) return [{ insertId: 1 }];
      if (/FROM crm_activities a/.test(sql)) return [[{ activity_id: 12, prospect_id: 4, opportunity_id: null }]];
      throw new Error(`Unexpected transaction query: ${sql}`);
    },
  };
  const db = {
    async getConnection() { return connection; },
    async query(sql) {
      if (/SELECT 1 FROM users u/.test(sql)) return [[{ allowed: 1 }]];
      if (/FROM crm_prospects/.test(sql)) return [[{ prospect_id: 4, status: 'NEW' }]];
      if (/FROM users u JOIN roles/.test(sql)) return [[{ allowed: 1 }]];
      if (/SELECT activity_id FROM crm_activities/.test(sql)) return [[]];
      if (/FROM crm_activities a/.test(sql)) return [[{ activity_id: 12, prospect_id: 4, opportunity_id: null }]];
      throw new Error(`Unexpected service query: ${sql}`);
    },
  };
  const activity = await new CrmActivitiesService(db).create({
    prospect_id: 4,
    activity_type: 'CALL',
    subject: 'Llamar al prospecto',
    scheduled_at: '2099-01-01T10:00',
    assigned_user_id: 7,
  }, 7);
  assert.equal(insertedActivity[0], 4);
  assert.equal(insertedActivity[1], null);
  assert.equal(activity.opportunity_id, null);
});

test('completed and cancelled activities cannot be modified or cancelled again', async () => {
  for (const status of ['COMPLETED', 'CANCELLED']) {
    let rolledBack = false;
    const connection = {
      async beginTransaction() {},
      async commit() {},
      async rollback() { rolledBack = true; },
      release() {},
      async query() { return [[{ activity_id: 1, status }]]; },
    };
    const db = {
      async getConnection() { return connection; },
      async query() { return [[{ allowed: 1 }]]; },
    };
    await assert.rejects(
      new CrmActivitiesService(db).cancel(1, { reason: 'No corresponde' }, 7),
      (error) => error.status === 409,
    );
    assert.equal(rolledBack, true);
  }
});

test('activity form text helper safely handles absent and non-string optional values', async () => {
  const helperUrl = pathToFileURL(path.resolve(__dirname, '../../frontend/src/pages/crmActivityForm.js'));
  const { trimmed } = await import(helperUrl.href);
  assert.equal(trimmed(undefined), '');
  assert.equal(trimmed(null), '');
  assert.equal(trimmed(''), '');
  assert.equal(trimmed('  observaciones  '), 'observaciones');
  assert.equal(trimmed(42), '');
});

test('completion accepts omitted, null and empty optional values but requires a result', async () => {
  const updates = [];
  function makeService() {
    const connection = {
      async beginTransaction() {},
      async commit() {},
      async rollback() {},
      release() {},
      async query(sql, params) {
        if (/SELECT \* FROM crm_activities/.test(sql)) {
          return [[{ activity_id: 3, status: 'PENDING', result: null, scheduled_at: '2099-01-01 10:00:00' }]];
        }
        if (/UPDATE crm_activities/.test(sql)) {
          updates.push(params);
          return [{ affectedRows: 1 }];
        }
        if (/INSERT INTO crm_activity_history/.test(sql)) return [{ insertId: 1 }];
        if (/FROM crm_activities a/.test(sql)) return [[{ activity_id: 3, status: 'COMPLETED' }]];
        throw new Error(`Unexpected transaction query: ${sql}`);
      },
    };
    const db = {
      async getConnection() { return connection; },
      async query(sql) {
        if (/SELECT 1 FROM users u/.test(sql)) return [[{ allowed: 1 }]];
        if (/FROM crm_activities a/.test(sql)) return [[{ activity_id: 3, status: 'COMPLETED' }]];
        throw new Error(`Unexpected service query: ${sql}`);
      },
    };
    return new CrmActivitiesService(db);
  }

  const service = makeService();
  await service.complete(3, { result: 'REQUESTS_INFORMATION' }, 7);
  await service.complete(3, { result: 'REQUESTS_INFORMATION', result_detail: null, notes: '', completed_at: '' }, 7);
  assert.equal(updates.length, 2);
  assert.equal(updates[0][1], null);
  assert.equal(updates[0][2], null);
  assert.equal(updates[1][1], null);
  assert.equal(updates[1][2], null);
  await assert.rejects(service.complete(3, { notes: 'sin resultado' }, 7), (error) => error.status === 400);
});

test('completion requires detail only for Otro and rejects future realization time', async () => {
  const db = {
    async getConnection() { throw new Error('No debe abrir transaccion'); },
    async query(sql) {
      if (/SELECT 1 FROM users u/.test(sql)) return [[{ allowed: 1 }]];
      throw new Error(`Unexpected service query: ${sql}`);
    },
  };
  const service = new CrmActivitiesService(db);
  await assert.rejects(
    service.complete(3, { result: 'OTHER' }, 7),
    (error) => error.status === 400 && /descripci[oó]n del resultado/.test(error.message),
  );
  const future = new Date(Date.now() + 86400000);
  const dateParts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/La_Paz',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(future);
  const dateValues = Object.fromEntries(dateParts.filter((part) => part.type !== 'literal').map((part) => [part.type, part.value]));
  const parts = `${dateValues.year}-${dateValues.month}-${dateValues.day}T${dateValues.hour}:${dateValues.minute}`;
  await assert.rejects(
    service.complete(3, { result: 'REQUESTS_INFORMATION', completed_at: parts }, 7),
    (error) => error.status === 400 && /no puede estar en el futuro/.test(error.message),
  );
});

test('customer commercial history includes linked prospect activities and labels overdue items', async () => {
  let queriedCustomerId;
  const db = {
    async query(sql, params) {
      if (/WHERE p\.customer_id = \?/.test(sql)) {
        queriedCustomerId = params[0];
        return [[
          { activity_id: 1, subject: 'Llamada previa a inscripción', status: 'COMPLETED', scheduled_at: '2020-01-01 10:00:00' },
          { activity_id: 2, subject: 'Seguimiento pendiente', status: 'PENDING', scheduled_at: '2020-01-01 10:00:00' },
          { activity_id: 3, subject: 'Cancelada', status: 'CANCELLED', scheduled_at: '2020-01-01 10:00:00' },
        ]];
      }
      throw new Error(`Unexpected query: ${sql}`);
    },
    async getConnection() { throw new Error('No requiere transacción'); },
  };
  const activities = await new CrmActivitiesService(db).forCustomer(42);
  assert.equal(queriedCustomerId, 42);
  assert.equal(activities.length, 3);
  assert.equal(activities[0].display_status, 'COMPLETED');
  assert.equal(activities[1].display_status, 'OVERDUE');
  assert.equal(activities[2].display_status, 'CANCELLED');
});

test('reminders separate today, next 24 hours and overdue while excluding completed and cancelled activities', async () => {
  function boliviaDateTime(timestamp) {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/La_Paz',
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    }).formatToParts(new Date(timestamp));
    const values = Object.fromEntries(parts.filter((part) => part.type !== 'literal').map((part) => [part.type, part.value]));
    return `${values.year}-${values.month}-${values.day} ${values.hour}:${values.minute}:${values.second}`;
  }

  const fixtures = [
    { activity_id: 1, status: 'PENDING', scheduled_at: boliviaDateTime(Date.now() + 2 * 60 * 60 * 1000) },
    { activity_id: 2, status: 'PENDING', scheduled_at: boliviaDateTime(Date.now() - 60 * 60 * 1000) },
    { activity_id: 3, status: 'COMPLETED', scheduled_at: boliviaDateTime(Date.now() + 60 * 60 * 1000) },
    { activity_id: 4, status: 'CANCELLED', scheduled_at: boliviaDateTime(Date.now() + 60 * 60 * 1000) },
  ];
  const queryBounds = {};
  function matchingRows(sql, params) {
    const group = params.length === 1 ? 'overdue' :
      sql.includes('a.scheduled_at <= ?') ? 'next24h' : 'today';
    queryBounds[group] = params;
    return fixtures.filter((item) => {
      if (item.status !== 'PENDING') return false;
      if (group === 'overdue') return item.scheduled_at < params[0];
      return item.scheduled_at >= params[0] &&
        (group === 'today' ? item.scheduled_at < params[1] : item.scheduled_at <= params[1]);
    });
  }
  const db = {
    async query(sql, params) {
      if (/SELECT COUNT\(\*\) AS total FROM crm_activities/.test(sql)) {
        return [[{ total: matchingRows(sql, params).length }]];
      }
      if (/SELECT a\.activity_id/.test(sql)) return [matchingRows(sql, params)];
      throw new Error(`Unexpected reminder query: ${sql}`);
    },
    async getConnection() { throw new Error('No requiere transacción'); },
  };

  const reminders = await new CrmActivitiesService(db).reminders();
  assert.ok(queryBounds.today[1].endsWith('00:00:00'));
  assert.equal(queryBounds.next24h.length, 2);
  assert.match(queryBounds.overdue[0], /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
  assert.equal(reminders.next24h.items.some((item) => item.activity_id === 1), true);
  assert.deepEqual(reminders.overdue.items.map((item) => item.activity_id), [2]);
  assert.equal(reminders.overdue.items[0].display_status, 'OVERDUE');
  for (const group of Object.values(reminders)) {
    assert.equal(group.count, group.items.length);
    assert.ok(group.items.every((item) => item.status === 'PENDING'));
    assert.ok(group.items.every((item) => ![3, 4].includes(item.activity_id)));
  }
});

test('selecting a reminder discards prior agenda filters from the request', async () => {
  const helperUrl = pathToFileURL(path.resolve(__dirname, '../../frontend/src/pages/crmActivityFilters.js'));
  const { activityListParams } = await import(helperUrl.href);
  const filters = { search: 'Ana', status: 'COMPLETED', activity_type: 'CALL', assigned_user_id: '7', from: '2025-01-01', to: '2025-01-02' };
  assert.deepEqual(activityListParams(2, filters, 'today'), { page: 2, limit: 15, reminder: 'today' });
  assert.deepEqual(activityListParams(1, filters, ''), { page: 1, limit: 15, ...filters });
});

test('activity creation remains protected by CRM write permission', async () => {
  let openedConnection = false;
  const db = {
    async query(sql) {
      if (/SELECT 1 FROM users u/.test(sql)) return [[]];
      throw new Error(`Unexpected query: ${sql}`);
    },
    async getConnection() {
      openedConnection = true;
      throw new Error('No debe abrir transacción');
    },
  };
  await assert.rejects(
    new CrmActivitiesService(db).create({
      prospect_id: 1,
      activity_type: 'CALL',
      subject: 'Llamar',
      scheduled_at: '2099-01-01T10:00',
      assigned_user_id: 7,
    }, 7),
    (error) => error.status === 403,
  );
  assert.equal(openedConnection, false);
});

test('post-sale follow-ups are allowed on won opportunities and rejected on lost ones or inactive assignees', async () => {
  async function createFollowUp(stage, userAllowed = true) {
    let committed = false;
    let rolledBack = false;
    const connection = {
      async beginTransaction() {},
      async commit() { committed = true; },
      async rollback() { rolledBack = true; },
      release() {},
      async query(sql) {
        if (/GET_LOCK/.test(sql)) return [[{ acquired: 1 }]];
        if (/RELEASE_LOCK/.test(sql)) return [[{ released: 1 }]];
        if (/SELECT \* FROM crm_activities/.test(sql)) {
          return [[{ activity_id: 5, prospect_id: 1, opportunity_id: 2, status: 'COMPLETED' }]];
        }
        if (/FROM crm_prospects/.test(sql)) return [[{ prospect_id: 1, status: 'CONVERTED' }]];
        if (/FROM crm_opportunities/.test(sql)) return [[{ opportunity_id: 2, stage }]];
        if (/FROM users u/.test(sql)) return userAllowed ? [[{ allowed: 1 }]] : [[]];
        if (/SELECT activity_id FROM crm_activities/.test(sql)) return [[]];
        if (/INSERT INTO crm_activities/.test(sql)) return [{ insertId: 11 }];
        if (/INSERT INTO crm_activity_history/.test(sql)) return [{ insertId: 1 }];
        if (/FROM crm_activities a/.test(sql)) return [[{ activity_id: 11, status: 'PENDING', opportunity_id: 2 }]];
        throw new Error(`Unexpected follow-up query: ${sql}`);
      },
    };
    const db = {
      async getConnection() { return connection; },
      async query(sql) {
        if (/SELECT 1 FROM users u/.test(sql)) return [[{ allowed: 1 }]];
        throw new Error(`Unexpected service query: ${sql}`);
      },
    };
    const service = new CrmActivitiesService(db);
    try {
      const result = await service.followUp(5, {
        activity_type: 'CALL',
        subject: 'Confirmar inicio de entrenamiento',
        scheduled_at: '2099-01-01T10:00',
        assigned_user_id: 7,
      }, 7);
      return { result, committed, rolledBack };
    } catch (error) {
      return { error, committed, rolledBack };
    }
  }

  const won = await createFollowUp('WON');
  assert.equal(won.result.activity_id, 11);
  assert.equal(won.committed, true);
  const lost = await createFollowUp('LOST');
  assert.equal(lost.error.status, 400);
  assert.match(lost.error.message, /oportunidad perdida/);
  assert.equal(lost.committed, false);
  assert.equal(lost.rolledBack, true);
  const inactive = await createFollowUp('WON', false);
  assert.equal(inactive.error.status, 400);
  assert.match(inactive.error.message, /responsable no existe, está inactivo/);
  assert.equal(inactive.committed, false);
});

test('activity options expose won opportunities for posventa but omit lost and discarded records', async () => {
  let opportunitySql;
  const db = {
    async query(sql) {
      if (/FROM crm_prospects/.test(sql)) return [[]];
      if (/FROM crm_opportunities/.test(sql)) {
        opportunitySql = sql;
        return [[{ opportunity_id: 10, stage: 'WON' }]];
      }
      if (/FROM users u/.test(sql)) return [[]];
      throw new Error(`Unexpected options query: ${sql}`);
    },
    async getConnection() { throw new Error('No requiere transacción'); },
  };
  const options = await new CrmActivitiesService(db).getOptions();
  assert.match(opportunitySql, /o\.stage <> 'LOST'/);
  assert.match(opportunitySql, /p\.status <> 'DISCARDED'/);
  assert.deepEqual(options.opportunities.map((row) => row.stage), ['WON']);
});
