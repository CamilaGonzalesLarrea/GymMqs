'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const CrmOpportunitiesService = require('../services/crm-opportunities.service');

test('opportunity create uses the active plan price and starts in NEW', async () => {
  const saved = [];
  const connection = {
    async beginTransaction() {},
    async commit() {},
    async rollback() {},
    release() {},
    async query(sql, params) {
      if (/GET_LOCK/.test(sql)) return [[{ acquired: 1 }]];
      if (/RELEASE_LOCK/.test(sql)) return [[{ released: 1 }]];
      if (/FROM crm_prospects/.test(sql)) return [[{ prospect_id: 3, status: 'NEW' }]];
      if (/FROM membership_plans/.test(sql)) return [[{ id_plan: 2, price: '150.50' }]];
      if (/FROM users u/.test(sql)) return [[{ allowed: 1 }]];
      if (/SELECT opportunity_id/.test(sql)) return [[]];
      if (/INSERT INTO crm_opportunities/.test(sql)) {
        saved.push({ sql, params });
        return [{ insertId: 41 }];
      }
      if (/FROM crm_opportunities o/.test(sql) && /WHERE o.opportunity_id/.test(sql)) {
        return [[{
          opportunity_id: 41, prospect_id: 3, plan_id: 2, assigned_user_id: 7,
          stage: 'NEW', estimated_amount: '150.50',
        }]];
      }
      return [{ affectedRows: 1 }];
    },
  };
  const db = {
    async getConnection() { return connection; },
    async query(sql, params) {
      if (/FROM crm_prospects/.test(sql)) return [[{ prospect_id: 3, status: 'NEW' }]];
      if (/FROM membership_plans/.test(sql)) return [[{ id_plan: 2, price: '150.50' }]];
      if (/FROM users u/.test(sql)) return [[{ allowed: 1 }]];
      if (/SELECT opportunity_id/.test(sql)) return [[]];
      if (/FROM crm_opportunities o/.test(sql) && /WHERE o.opportunity_id/.test(sql)) {
        return [[{
          opportunity_id: 41, prospect_id: 3, plan_id: 2, assigned_user_id: 7,
          stage: 'NEW', estimated_amount: '150.50',
        }]];
      }
      throw new Error(`Unexpected query: ${sql} ${JSON.stringify(params)}`);
    },
  };

  const result = await new CrmOpportunitiesService(db).create({
    prospect_id: 3,
    plan_id: 2,
    assigned_user_id: 7,
    estimated_amount: 999,
    notes: 'Interes en el plan',
  }, 7);

  assert.equal(result.stage, 'NEW');
  assert.equal(saved[0].params[3], '150.50');
  assert.equal(saved[0].params[4], 'Interes en el plan');
});

test('lost close requires a reason and preserves the opportunity in a transaction', async () => {
  const writes = [];
  const connection = {
    async beginTransaction() {},
    async commit() {},
    async rollback() {},
    release() {},
    async query(sql, params) {
      if (/FROM crm_opportunities o/.test(sql) && /WHERE o.opportunity_id/.test(sql)) {
        return [[{ opportunity_id: 12, stage: 'LOST', loss_reason: 'Sin presupuesto' }]];
      }
      if (/SELECT opportunity_id, stage/.test(sql)) return [[{ opportunity_id: 12, stage: 'CONTACTED' }]];
      writes.push(sql);
      return [{ affectedRows: 1 }];
    },
  };
  const db = {
    async getConnection() { return connection; },
    async query(sql) {
      if (/FROM crm_opportunities o/.test(sql) && /WHERE o.opportunity_id/.test(sql)) {
        return [[{ opportunity_id: 12, stage: 'LOST', loss_reason: 'Sin presupuesto' }]];
      }
      return [[]];
    },
  };
  const service = new CrmOpportunitiesService(db);

  await assert.rejects(
    service.closeLost(12, { loss_reason: '   ' }, 7),
    (error) => error.status === 400,
  );
  assert.equal(writes.length, 0);

  const result = await service.closeLost(12, { loss_reason: 'Sin presupuesto' }, 7);
  assert.equal(result.stage, 'LOST');
  assert.equal(writes.some((sql) => /UPDATE crm_opportunities/.test(sql)), true);
  assert.equal(writes.some((sql) => /INSERT INTO crm_opportunity_history/.test(sql)), true);
});

test('won close rejects a pending membership and does not change the stage', async () => {
  let rolledBack = false;
  const connection = {
    async beginTransaction() {},
    async commit() {},
    async rollback() { rolledBack = true; },
    release() {},
    async query(sql) {
      if (/GET_LOCK/.test(sql)) return [[{ acquired: 1 }]];
      if (/RELEASE_LOCK/.test(sql)) return [[{ released: 1 }]];
      if (/FROM crm_opportunities o/.test(sql) && /WHERE o.opportunity_id/.test(sql)) {
        return [[{
          opportunity_id: 20, stage: 'ENROLLMENT_PENDING',
          prospect_id: 4, plan_id: 2, customer_id: 9,
        }]];
      }
      if (/FROM memberships m/.test(sql)) {
        return [[{
          id_membership: 30, id_customer: 9, id_plan: 2,
          status: 'PENDING', start_date: '2026-12-08', end_date: '2027-01-07',
        }]];
      }
      return [[]];
    },
  };
  const db = { async getConnection() { return connection; }, async query() { return [[]]; } };

  await assert.rejects(
    new CrmOpportunitiesService(db).closeWon(20, { membership_id: 30 }, 7),
    (error) => error.status === 400 && /pendiente de pago/.test(error.message),
  );
  assert.equal(rolledBack, true);
});

test('won close accepts a paid, currently valid membership from a deactivated plan', async () => {
  const date = (offset) => {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/La_Paz',
      year: 'numeric', month: '2-digit', day: '2-digit',
    }).formatToParts(new Date(Date.now() + offset * 86400000));
    const values = Object.fromEntries(parts.filter((part) => part.type !== 'literal').map((part) => [part.type, part.value]));
    return `${values.year}-${values.month}-${values.day}`;
  };
  let committed = false;
  const connection = {
    async beginTransaction() {},
    async commit() { committed = true; },
    async rollback() {},
    release() {},
    async query(sql) {
      if (/GET_LOCK/.test(sql)) return [[{ acquired: 1 }]];
      if (/RELEASE_LOCK/.test(sql)) return [[{ released: 1 }]];
      if (/LEFT JOIN memberships/.test(sql)) {
        return [[{ opportunity_id: 20, stage: 'WON', membership_status: 'ACTIVE', payment_status: 'REGISTERED', sale_reversed: 0 }]];
      }
      if (/FROM crm_opportunities o/.test(sql)) return [[{
        opportunity_id: 20, stage: 'ENROLLMENT_PENDING', customer_id: 9,
        plan_id: 2, prospect_status: 'NEW',
      }]];
      if (/FROM memberships m/.test(sql)) return [[{
        id_membership: 30, id_customer: 9, id_plan: 2, status: 'ACTIVE',
        start_date: date(-1), end_date: date(1),
      }]];
      if (/FROM customers/.test(sql)) return [[{ id_customer: 9, status: 'ACTIVE' }]];
      if (/FROM membership_plans/.test(sql)) return [[{ id_plan: 2, status: 'INACTIVE' }]];
      if (/FROM payments/.test(sql)) return [[{ id_payment: 40, status: 'REGISTERED' }]];
      if (/SELECT opportunity_id FROM crm_opportunities/.test(sql)) return [[]];
      return [{ affectedRows: 1 }];
    },
  };
  const db = { async getConnection() { return connection; }, async query() { return [[]]; } };
  const result = await new CrmOpportunitiesService(db).closeWon(20, { membership_id: 30 }, 7);
  assert.equal(result.stage, 'WON');
  assert.equal(result.payment_status, 'REGISTERED');
  assert.equal(committed, true);
});

test('won close rejects discarded prospects, mismatched members, expired dates and cancelled payments', async () => {
  const date = (offset) => {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/La_Paz',
      year: 'numeric', month: '2-digit', day: '2-digit',
    }).formatToParts(new Date(Date.now() + offset * 86400000));
    const values = Object.fromEntries(parts.filter((part) => part.type !== 'literal').map((part) => [part.type, part.value]));
    return `${values.year}-${values.month}-${values.day}`;
  };
  const cases = [
    { prospect_status: 'DISCARDED', message: /prospecto descartado/ },
    { id_customer: 88, message: /pertenece a otro cliente/ },
    { id_plan: 88, message: /corresponde a otro plan/ },
    { membership_status: 'CANCELLED', message: /anulada, cancelada o vencida/ },
    { end_date: date(-1), message: /fecha de vigencia/ },
    { payment_status: 'CANCELLED', message: /anulado o no es válido/ },
  ];
  for (const testCase of cases) {
    const connection = {
      async beginTransaction() {},
      async commit() {},
      async rollback() {},
      release() {},
      async query(sql) {
        if (/GET_LOCK/.test(sql)) return [[{ acquired: 1 }]];
        if (/RELEASE_LOCK/.test(sql)) return [[{ released: 1 }]];
        if (/LEFT JOIN memberships/.test(sql)) return [[{ opportunity_id: 20, stage: 'WON' }]];
        if (/FROM crm_opportunities o/.test(sql)) return [[{
          opportunity_id: 20, stage: 'ENROLLMENT_PENDING', customer_id: 9,
          plan_id: 2, prospect_status: testCase.prospect_status || 'NEW',
        }]];
        if (/FROM memberships m/.test(sql)) return [[{
          id_membership: 30, id_customer: testCase.id_customer || 9,
          id_plan: testCase.id_plan || 2, status: testCase.membership_status || 'ACTIVE',
          start_date: date(-1), end_date: testCase.end_date || date(1),
        }]];
        if (/FROM customers/.test(sql)) return [[{ id_customer: 9, status: 'ACTIVE' }]];
        if (/FROM membership_plans/.test(sql)) return [[{ id_plan: 2, status: 'INACTIVE' }]];
        if (/FROM payments/.test(sql)) return [[{ id_payment: 40, status: testCase.payment_status || 'REGISTERED' }]];
        if (/SELECT opportunity_id FROM crm_opportunities/.test(sql)) return [[]];
        return [{ affectedRows: 1 }];
      },
    };
    const db = { async getConnection() { return connection; }, async query() { return [[]]; } };
    await assert.rejects(
      new CrmOpportunitiesService(db).closeWon(20, { membership_id: 30 }, 7),
      (error) => error.status === 400 && testCase.message.test(error.message),
    );
  }
});

test('opportunity detail exposes current payment annulment separately from its won history', async () => {
  let executedSql = '';
  const db = {
    async getConnection() { throw new Error('No requiere transacción'); },
    async query(sql) {
      executedSql = sql;
      return [[{
        opportunity_id: 20,
        stage: 'WON',
        closed_at: '2026-01-10 12:00:00',
        payment_status: 'CANCELLED',
        sale_reversed: 1,
        membership_status: 'CANCELLED',
      }]];
    },
  };
  const opportunity = await new CrmOpportunitiesService(db).getById(20);
  assert.equal(opportunity.stage, 'WON');
  assert.equal(opportunity.payment_status, 'CANCELLED');
  assert.equal(opportunity.sale_reversed, 1);
  assert.equal(opportunity.closed_at, '2026-01-10 12:00:00');
  assert.match(executedSql, /LEFT JOIN payments pay ON pay\.id_membership = m\.id_membership/);
});

test('natural membership expiry remains distinct from an annulled payment', async () => {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/La_Paz',
    year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date(Date.now() - 86400000));
  const values = Object.fromEntries(parts.filter((part) => part.type !== 'literal').map((part) => [part.type, part.value]));
  const db = {
    async getConnection() { throw new Error('No requiere transacción'); },
    async query() {
      return [[{
        opportunity_id: 21,
        stage: 'WON',
        membership_status: 'ACTIVE',
        membership_start_date: '2020-01-01',
        membership_end_date: `${values.year}-${values.month}-${values.day}`,
        payment_status: 'REGISTERED',
        sale_reversed: 0,
      }]];
    },
  };
  const opportunity = await new CrmOpportunitiesService(db).getById(21);
  assert.equal(opportunity.membership_effective_status, 'EXPIRED');
  assert.equal(opportunity.payment_status, 'REGISTERED');
  assert.equal(opportunity.sale_reversed, 0);
});
