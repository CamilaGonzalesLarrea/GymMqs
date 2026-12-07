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
      if (/INSERT INTO crm_opportunities/.test(sql)) {
        saved.push({ sql, params });
        return [{ insertId: 41 }];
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
