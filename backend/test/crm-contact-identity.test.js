'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  inTransaction,
  releaseConnection,
  withAdvisoryLocks,
} = require('../services/crm-contact-identity');

function createLockConnection(sharedLocks) {
  const held = new Map();
  return {
    async query(sql, [name]) {
      let state = sharedLocks.get(name);
      if (!state) {
        state = { busy: false, waiters: [] };
        sharedLocks.set(name, state);
      }
      if (/GET_LOCK/.test(sql)) {
        while (state.busy) await new Promise((resolve) => state.waiters.push(resolve));
        state.busy = true;
        held.set(name, state);
        return [[{ acquired: 1 }]];
      }
      if (/RELEASE_LOCK/.test(sql)) {
        const acquired = held.get(name);
        if (!acquired) return [[{ released: 0 }]];
        held.delete(name);
        acquired.busy = false;
        acquired.waiters.shift()?.();
        return [[{ released: 1 }]];
      }
      throw new Error(`Unexpected advisory-lock query: ${sql}`);
    },
  };
}

test('advisory locks serialize concurrent CRM operations with the same identity', async () => {
  const sharedLocks = new Map();
  const firstConnection = createLockConnection(sharedLocks);
  const secondConnection = createLockConnection(sharedLocks);
  let activeOperations = 0;
  let peakOperations = 0;
  const operation = (connection) => withAdvisoryLocks(connection, ['activity:1:CALL:2099-01-01:7'], async () => {
    activeOperations += 1;
    peakOperations = Math.max(peakOperations, activeOperations);
    await new Promise((resolve) => setTimeout(resolve, 5));
    activeOperations -= 1;
  });

  await Promise.all([operation(firstConnection), operation(secondConnection)]);
  assert.equal(peakOperations, 1);
});

test('advisory locks are released before a pooled connection is returned', async () => {
  const events = [];
  const connection = {
    async query(sql, [name]) {
      events.push([sql.includes('GET_LOCK') ? 'acquire' : 'release', name]);
      return [[{ [sql.includes('GET_LOCK') ? 'acquired' : 'released']: 1 }]];
    },
    release() { events.push(['connection-release']); },
  };

  const result = await withAdvisoryLocks(connection, ['identity:one'], async () => 'saved');
  releaseConnection(connection);

  assert.equal(result, 'saved');
  assert.deepEqual(events.map(([action]) => action), ['acquire', 'release', 'connection-release']);
});

test('failed lock release discards the connection without changing a committed result', async () => {
  const events = [];
  const originalConsoleError = console.error;
  console.error = () => {};
  const connection = {
    async query(sql) {
      if (sql.includes('GET_LOCK')) return [[{ acquired: 1 }]];
      throw new Error('release query failed');
    },
    release() { events.push('release'); },
    destroy() { events.push('destroy'); },
  };

  try {
    const result = await withAdvisoryLocks(connection, ['identity:one'], async () => 'committed');
    releaseConnection(connection);
    assert.equal(result, 'committed');
  } finally {
    console.error = originalConsoleError;
  }

  assert.deepEqual(events, ['destroy']);
});

test('lock release is attempted after callback exceptions and discards an unsafe connection', async () => {
  const events = [];
  const operationError = new Error('operation failed');
  const connection = {
    async query(sql) {
      events.push(sql.includes('GET_LOCK') ? 'acquire' : 'release');
      if (sql.includes('GET_LOCK')) return [[{ acquired: 1 }]];
      throw new Error('release query failed');
    },
    release() { events.push('connection-release'); },
    destroy() { events.push('destroy'); },
  };

  await assert.rejects(
    withAdvisoryLocks(connection, ['identity:one'], async () => { throw operationError; }),
    (error) => error instanceof AggregateError && error.errors[0] === operationError,
  );
  releaseConnection(connection);

  assert.deepEqual(events, ['acquire', 'release', 'destroy']);
});

test('partial lock acquisition releases earlier locks before returning the connection', async () => {
  const events = [];
  let acquisitions = 0;
  const connection = {
    async query(sql, [name]) {
      if (sql.includes('GET_LOCK')) {
        acquisitions += 1;
        events.push(['acquire', name]);
        return [[{ acquired: acquisitions === 1 ? 1 : 0 }]];
      }
      events.push(['release', name]);
      return [[{ released: 1 }]];
    },
    release() { events.push(['connection-release']); },
    destroy() { events.push(['destroy']); },
  };

  await assert.rejects(
    withAdvisoryLocks(connection, ['identity:one', 'identity:two'], async () => assert.fail('callback must not run')),
    (error) => error.status === 503,
  );
  releaseConnection(connection);

  assert.equal(events.filter(([action]) => action === 'acquire').length, 2);
  assert.equal(events.filter(([action]) => action === 'release').length, 1);
  assert.equal(events.at(-1)[0], 'connection-release');
  assert.equal(events.some(([action]) => action === 'destroy'), false);
});

test('transactions commit once and roll back callback failures', async () => {
  const successEvents = [];
  const successfulConnection = {
    async beginTransaction() { successEvents.push('begin'); },
    async commit() { successEvents.push('commit'); },
    async rollback() { successEvents.push('rollback'); },
  };

  assert.equal(await inTransaction(successfulConnection, async () => 'result'), 'result');
  assert.deepEqual(successEvents, ['begin', 'commit']);

  const failureEvents = [];
  const failingConnection = {
    async beginTransaction() { failureEvents.push('begin'); },
    async commit() { failureEvents.push('commit'); },
    async rollback() { failureEvents.push('rollback'); },
  };
  const failure = new Error('transaction callback failed');

  await assert.rejects(inTransaction(failingConnection, async () => { throw failure; }), failure);
  assert.deepEqual(failureEvents, ['begin', 'rollback']);
});
