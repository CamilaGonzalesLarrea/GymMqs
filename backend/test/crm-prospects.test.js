'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHmac, randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { createApp } = require('../app');
const CrmProspectsService = require('../services/crm-prospects.service');

function createDb() {
  const saved = [];
  const queries = [];
  const prospect = {
    prospect_id: 1,
    first_name: 'Camila',
    last_name: 'Gonzales',
    phone: '7654321',
    email: null,
    contact_source: 'IN_PERSON',
    assigned_user_id: 7,
    status: 'NEW',
  };
  const connection = {
    async beginTransaction() {},
    async commit() {},
    async rollback() {},
    release() {},
    async query(sql, params) {
      if (/GET_LOCK/.test(sql)) return [[{ acquired: 1 }]];
      if (/RELEASE_LOCK/.test(sql)) return [[{ released: 1 }]];
      if (/SELECT phone, email, status, customer_id FROM crm_prospects/.test(sql)) {
        return [[{ phone: prospect.phone, email: prospect.email, status: prospect.status, customer_id: prospect.customer_id || null }]];
      }
      if (/SELECT p\.\*/.test(sql)) return [[prospect]];
      if (/FROM users u/.test(sql)) return [[{ allowed: 1 }]];
      if (/FROM crm_prospects/.test(sql) || /FROM customers/.test(sql)) return [[]];
      if (/INSERT INTO crm_prospects/.test(sql)) {
        saved.push(params);
        return [{ insertId: 1 }];
      }
      if (/UPDATE crm_prospects/.test(sql)) {
        saved.push(params);
        return [{ affectedRows: 1 }];
      }
      return [{ affectedRows: 1 }];
    },
  };
  return {
    saved,
    queries,
    async query(sql) {
      queries.push(sql);
      if (/SELECT p\.\*/.test(sql)) return [[prospect]];
      if (/FROM users u JOIN roles r/.test(sql)) return [[{ allowed: 1 }]];
      if (/FROM crm_prospects/.test(sql) || /FROM customers/.test(sql)) return [[]];
      throw new Error(`Unexpected query: ${sql}`);
    },
    async getConnection() {
      return connection;
    },
  };
}

function validBody(names = {}) {
  return {
    first_name: 'Camila',
    last_name: 'Gonzales',
    phone: '7654321',
    contact_source: 'IN_PERSON',
    assigned_user_id: 7,
    ...names,
  };
}

test('prospect creation accepts composed, accented and Unicode names and trims edges', async () => {
  for (const names of [
    { first_name: ' María José ', last_name: ' De la Cruz ' },
    { first_name: 'Muñoz', last_name: 'Pérez-García' },
    { first_name: 'Ana', last_name: "O'Connor" },
    { first_name: 'Ana', last_name: 'D’Angelo' },
  ]) {
    const db = createDb();
    await new CrmProspectsService(db).create(validBody(names), 3);
    assert.equal(db.saved[0][0], names.first_name.trim());
    assert.equal(db.saved[0][1], names.last_name.trim());
  }
});

test('prospect creation rejects invalid names with descriptive 400 errors', async () => {
  const invalidCases = [
    [{ first_name: '12345' }, 'El nombre solo debe contener letras y separadores válidos.'],
    [{ first_name: 'Camila123' }, 'El nombre solo debe contener letras y separadores válidos.'],
    [{ last_name: 'Gonzales456' }, 'El apellido solo debe contener letras y separadores válidos.'],
    [{ first_name: '@Camila' }, 'El nombre solo debe contener letras y separadores válidos.'],
    [{ last_name: 'Juan#' }, 'El apellido solo debe contener letras y separadores válidos.'],
    [{ first_name: '12María' }, 'El nombre solo debe contener letras y separadores válidos.'],
    [{ first_name: '   ' }, 'El nombre es obligatorio.'],
    [{ last_name: '' }, 'El apellido es obligatorio.'],
    [{ first_name: 'Ana\nMaría' }, 'El nombre solo debe contener letras y separadores válidos.'],
    [{ last_name: 'A'.repeat(51) }, 'El apellido supera la longitud máxima permitida.'],
  ];

  for (const [names, message] of invalidCases) {
    const db = createDb();
    await assert.rejects(
      new CrmProspectsService(db).create(validBody(names), 3),
      (error) => error.status === 400 && error.message === message,
    );
    assert.equal(db.queries.length, 0);
  }
});

test('prospect updates reject invalid names and accept valid normalized names', async () => {
  const invalidDb = createDb();
  const invalidService = new CrmProspectsService(invalidDb);
  invalidService.getById = async () => ({ ...validBody(), prospect_id: 1, status: 'NEW' });
  await assert.rejects(
    invalidService.update(1, { last_name: 'Gonzales456' }, 3),
    (error) => error.status === 400 && error.message === 'El apellido solo debe contener letras y separadores válidos.',
  );
  assert.equal(invalidDb.queries.length, 0);

  const db = createDb();
  const service = new CrmProspectsService(db);
  service.getById = async () => ({ ...validBody(), prospect_id: 1, status: 'NEW' });
  await service.update(1, { first_name: ' María José ', last_name: 'Pérez-García' }, 3);
  assert.equal(db.saved[0][0], 'María José');
  assert.equal(db.saved[0][1], 'Pérez-García');
});

test('CRM API rejects invalid names on direct create and update requests with HTTP 400', async () => {
  const secret = 'crm-test-secret-with-at-least-32-bytes';
  const previousSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = secret;
  const now = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ typ: 'JWT', alg: 'HS256' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({
    sub: '7',
    iss: 'gym-mqs-api',
    aud: 'gym-mqs-web',
    iat: now,
    exp: now + 3600,
    jti: randomUUID(),
  })).toString('base64url');
  const unsigned = `${header}.${payload}`;
  const token = `${unsigned}.${createHmac('sha256', secret).update(unsigned).digest('base64url')}`;
  const db = {
    async getConnection() {
      throw new Error('Invalid names must be rejected before opening a transaction');
    },
    async query(sql) {
      if (/INNER JOIN roles AS r/.test(sql)) {
        return [[{ id_user: 7, username: 'test', user_status: 'ACTIVE', id_role: 2, role: 'Recepcionista', role_status: 'ACTIVE' }]];
      }
      if (/SELECT rp\.permission_code/.test(sql)) return [[{ permission_code: 'CRM_PROSPECTS_WRITE' }]];
      if (/SELECT p\.\*/.test(sql)) {
        return [[{
          prospect_id: 1, first_name: 'Camila', last_name: 'Gonzales', phone: '7654321',
          contact_source: 'IN_PERSON', assigned_user_id: 7, status: 'NEW',
        }]];
      }
      throw new Error(`Unexpected query: ${sql}`);
    },
  };
  const server = createApp(db).listen(0, '127.0.0.1');

  try {
    await once(server, 'listening');
    const request = async (method, path, body) => {
      const response = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      });
      return { status: response.status, data: await response.json() };
    };

    const create = await request('POST', '/api/erp/crm/prospects', validBody({ first_name: 'Camila123' }));
    assert.equal(create.status, 400);
    assert.equal(create.data.message, 'El nombre solo debe contener letras y separadores válidos.');

    const update = await request('PATCH', '/api/erp/crm/prospects/1', { last_name: 'Gonzales456' });
    assert.equal(update.status, 400);
    assert.equal(update.data.message, 'El apellido solo debe contener letras y separadores válidos.');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    if (previousSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previousSecret;
  }
});

test('create-and-link conversion creates, links and audits in one transaction', async () => {
  let committed = false;
  let rolledBack = false;
  let insertParams = null;
  const prospect = {
    prospect_id: 1,
    first_name: 'Camila',
    last_name: 'Gonzales',
    phone: '7654321',
    email: null,
    status: 'NEW',
    customer_id: null,
  };
  const connection = {
    async beginTransaction() {},
    async commit() { committed = true; },
    async rollback() { rolledBack = true; },
    release() {},
    async query(sql, params) {
      if (/GET_LOCK/.test(sql)) return [[{ acquired: 1 }]];
      if (/RELEASE_LOCK/.test(sql)) return [[{ released: 1 }]];
      if (/FROM crm_prospects\s*\n\s*WHERE prospect_id/.test(sql) || /FROM crm_prospects/.test(sql) && /FOR UPDATE/.test(sql)) {
        return [[prospect]];
      }
      if (/SELECT p\.\*/.test(sql)) return [[prospect]];
      if (/FROM crm_prospects/.test(sql) || /FROM customers/.test(sql)) return [[]];
      if (/INSERT INTO customers/.test(sql)) {
        insertParams = params;
        return [{ insertId: 25 }];
      }
      if (/UPDATE crm_prospects/.test(sql)) return [{ affectedRows: 1 }];
      if (/INSERT INTO audit_logs/.test(sql)) return [{ insertId: 1 }];
      throw new Error(`Unexpected transaction query: ${sql}`);
    },
  };
  const db = {
    async getConnection() { return connection; },
    async query(sql) {
      if (/p\.\*/.test(sql)) return [[prospect]];
      if (/FROM users u/.test(sql) && /CRM_PROSPECTS_CONVERT/.test(sql)) return [[{ allowed: 1 }]];
      throw new Error(`Unexpected service query: ${sql}`);
    },
  };
  db.query = async (sql) => {
    if (/FROM users u/.test(sql) && /permission_code/.test(sql)) return [[{ allowed: 1 }]];
    if (/SELECT p\.\*/.test(sql) || /p\.\*/.test(sql)) return [[prospect]];
    throw new Error(`Unexpected service query: ${sql}`);
  };
  db.getConnection = async () => connection;

  const service = new CrmProspectsService(db);
  const result = await service.convert(1, {
    create_customer: true,
    first_name: 'Camila',
    last_name: 'Gonzales',
    phone: '7654321',
    email: null,
  }, 7);
  assert.equal(result.prospect_id, 1);
  assert.equal(committed, true);
  assert.equal(rolledBack, false);
  assert.deepEqual(insertParams, ['Camila', 'Gonzales', '7654321', null]);
});

test('create-and-link conversion rejects duplicate customers and rolls back', async () => {
  let rolledBack = false;
  const connection = {
    async beginTransaction() {},
    async commit() {},
    async rollback() { rolledBack = true; },
    release() {},
    async query(sql) {
      if (/GET_LOCK/.test(sql)) return [[{ acquired: 1 }]];
      if (/RELEASE_LOCK/.test(sql)) return [[{ released: 1 }]];
      if (/FROM crm_prospects/.test(sql) && /FOR UPDATE/.test(sql)) {
        return [[{ prospect_id: 1, first_name: 'Camila', last_name: 'Gonzales', phone: '7654321', email: null, status: 'NEW', customer_id: null }]];
      }
      if (/FROM crm_prospects/.test(sql)) return [[]];
      if (/FROM customers/.test(sql)) {
        return [[{ id_customer: 8, first_name: 'Camila', last_name: 'Gonzales', phone: '7654321', email: null }]];
      }
      throw new Error(`Unexpected transaction query: ${sql}`);
    },
  };
  const db = {
    async getConnection() { return connection; },
    async query(sql) {
      if (/FROM users u/.test(sql) && /permission_code/.test(sql)) return [[{ allowed: 1 }]];
      if (/SELECT p\.\*/.test(sql)) return [[{ prospect_id: 1, first_name: 'Camila', last_name: 'Gonzales', phone: '7654321', email: null, status: 'NEW', customer_id: null }]];
      throw new Error(`Unexpected service query: ${sql}`);
    },
  };
  await assert.rejects(
    new CrmProspectsService(db).convert(1, {
      create_customer: true,
      first_name: 'Camila',
      last_name: 'Gonzales',
      phone: '7654321',
      email: null,
    }, 7),
    (error) => error.status === 409 && /teléfono o correo/.test(error.message),
  );
  assert.equal(rolledBack, true);
});

test('converted prospects cannot be discarded and discarded prospects cannot be converted', async () => {
  const service = new CrmProspectsService({
    async query() { return [[]]; },
    async getConnection() { throw new Error('No debe abrir una transacción'); },
  });
  service.hasPermission = async () => true;
  service.getById = async () => ({
    ...validBody(),
    prospect_id: 1,
    status: 'CONVERTED',
    customer_id: 25,
    discard_reason: null,
  });
  await assert.rejects(
    service.update(1, { status: 'DISCARDED', discard_reason: 'Duplicado' }, 7),
    (error) => error.status === 400 && /no puede descartarse/.test(error.message),
  );
  service.getById = async () => ({
    ...validBody(),
    prospect_id: 1,
    status: 'DISCARDED',
    customer_id: null,
  });
  await assert.rejects(
    service.convert(1, { create_customer: true, first_name: 'Camila', last_name: 'Gonzales', phone: '7654321' }, 7),
    (error) => error.status === 409 && /prospecto descartado/.test(error.message),
  );
  service.getById = async () => ({ ...validBody(), prospect_id: 1, status: 'NEW', customer_id: null });
  await assert.rejects(
    service.update(1, { status: 'CONVERTED' }, 7),
    (error) => error.status === 400 && /opción de conversión/.test(error.message),
  );
});

test('matching a customer by name requires explicit confirmation and preserves contact review', async () => {
  const prospect = {
    prospect_id: 1,
    first_name: 'Camila',
    last_name: 'Gonzales',
    phone: '7654321',
    email: null,
    status: 'NEW',
    customer_id: null,
  };
  const customer = {
    id_customer: 25,
    first_name: 'Camila',
    last_name: 'Gonzales',
    phone: '7123456',
    email: 'camila@example.test',
  };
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
      if (/FROM crm_prospects/.test(sql) && /WHERE prospect_id =/.test(sql)) return [[prospect]];
      if (/FROM customers/.test(sql) && /id_customer =/.test(sql)) return [[customer]];
      if (/FROM crm_prospects/.test(sql) && /customer_id =/.test(sql)) return [[]];
      if (/FROM crm_prospects/.test(sql) || /FROM customers/.test(sql)) return [[]];
      if (/UPDATE crm_prospects/.test(sql) || /INSERT INTO audit_logs/.test(sql)) return [{ affectedRows: 1 }];
      throw new Error(`Unexpected transaction query: ${sql}`);
    },
  };
  const db = {
    async getConnection() { return connection; },
    async query(sql) {
      if (/FROM users u/.test(sql)) return [[{ allowed: 1 }]];
      if (/FROM customers/.test(sql)) return [[customer]];
      return [[]];
    },
  };
  const service = new CrmProspectsService(db);
  service.getById = async () => prospect;

  await assert.rejects(
    service.convert(1, { customer_id: 25 }, 7),
    (error) => error.status === 409 && /Confirma expresamente/.test(error.message),
  );
  assert.equal(rolledBack, true);
  assert.equal(committed, false);

  rolledBack = false;
  const result = await service.convert(1, { customer_id: 25, confirm_name_match: true }, 7);
  assert.equal(result.prospect_id, 1);
  assert.equal(committed, true);
  assert.equal(rolledBack, false);
});

test('customer match search returns normalized name matches with reviewable contact fields', async () => {
  const prospect = {
    prospect_id: 1,
    first_name: 'Camila',
    last_name: 'Gonzales',
    phone: '7654321',
    email: null,
  };
  const candidate = {
    id_customer: 25,
    first_name: ' camila ',
    last_name: 'Gonzales',
    phone: '7123456',
    email: 'camila@example.test',
  };
  const db = {
    async query(sql) {
      if (/SELECT p\.\*/.test(sql)) return [[prospect]];
      if (/FROM customers/.test(sql) && /LOWER\(TRIM/.test(sql)) return [[candidate]];
      return [[]];
    },
  };
  const service = new CrmProspectsService(db);
  service.getById = async () => prospect;
  const matches = await service.customerMatches(1);
  assert.equal(matches.length, 1);
  assert.equal(matches[0].match_type, 'name');
  assert.equal(matches[0].id, candidate.id_customer);
  assert.equal(matches[0].phone, candidate.phone);
  assert.equal(matches[0].email, candidate.email);
});

test('a concurrent conversion cannot be overwritten by a stale prospect update', async () => {
  let rolledBack = false;
  let updated = false;
  const connection = {
    async beginTransaction() {},
    async commit() {},
    async rollback() { rolledBack = true; },
    release() {},
    async query(sql) {
      if (/GET_LOCK/.test(sql)) return [[{ acquired: 1 }]];
      if (/RELEASE_LOCK/.test(sql)) return [[{ released: 1 }]];
      if (/SELECT phone, email, status, customer_id FROM crm_prospects/.test(sql)) {
        return [[{ phone: '7654321', email: null, status: 'CONVERTED', customer_id: 25 }]];
      }
      if (/UPDATE crm_prospects/.test(sql)) updated = true;
      return [[]];
    },
  };
  const db = { async getConnection() { return connection; }, async query() { return [[]]; } };
  const service = new CrmProspectsService(db);
  service.getById = async () => ({
    ...validBody(),
    prospect_id: 1,
    status: 'NEW',
    customer_id: null,
  });
  await assert.rejects(
    service.update(1, { status: 'DISCARDED', discard_reason: 'No corresponde' }, 7),
    (error) => error.status === 409 && /cambiaron/.test(error.message),
  );
  assert.equal(rolledBack, true);
  assert.equal(updated, false);
});
