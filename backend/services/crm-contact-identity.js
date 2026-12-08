'use strict';

const { createHash } = require('node:crypto');
const { HttpError } = require('../middlewares/errors');

const discardedConnections = new WeakSet();

function normalizePhone(value) {
  return String(value || '').replace(/[^0-9+]/g, '').replace(/^\+/, '').replace(/^591/, '');
}

function normalizeEmail(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function normalizeName(value) {
  return typeof value === 'string'
    ? value.normalize('NFC').replace(/\p{Zs}+/gu, ' ').trim().toLowerCase()
    : '';
}

function contactsMatch(left, right) {
  const phone = normalizePhone(left.phone);
  const email = normalizeEmail(left.email);
  return Boolean(
    (phone && phone === normalizePhone(right.phone)) ||
    (email && email === normalizeEmail(right.email)),
  );
}

async function findContactMatches(executor, phone, email, exclusions = {}) {
  const [prospects] = await executor.query(`
    SELECT prospect_id, first_name, last_name, phone, email
    FROM crm_prospects
    WHERE phone IS NOT NULL OR email IS NOT NULL
  `);
  const [customers] = await executor.query(`
    SELECT id_customer, first_name, last_name, phone, email
    FROM customers
    WHERE phone IS NOT NULL OR email IS NOT NULL
  `);
  const candidate = { phone, email };
  return {
    prospects: prospects.filter((row) =>
      Number(row.prospect_id) !== Number(exclusions.prospectId) &&
      contactsMatch(candidate, row)),
    customers: customers.filter((row) =>
      Number(row.id_customer) !== Number(exclusions.customerId) &&
      contactsMatch(candidate, row)),
  };
}

function lockNames(contacts) {
  const identities = new Set();
  for (const contact of contacts) {
    const phone = normalizePhone(contact.phone);
    const email = normalizeEmail(contact.email);
    if (phone) identities.add(`phone:${phone}`);
    if (email) identities.add(`email:${email}`);
  }
  return [...identities].sort();
}

async function withAdvisoryLocks(connection, identities, callback) {
  const names = [...new Set(identities)].sort().map((identity) =>
    `gymcrm:${createHash('sha256').update(identity).digest('hex').slice(0, 57)}`);
  const acquired = [];
  let operationError;
  try {
    for (const name of names) {
      const [rows] = await connection.query('SELECT GET_LOCK(?, 10) AS acquired', [name]);
      if (Number(rows?.[0]?.acquired) !== 1) {
        throw new HttpError(503, 'No se pudo validar la unicidad de los datos de contacto. Inténtalo nuevamente.');
      }
      acquired.push(name);
    }
    return await callback();
  } catch (error) {
    operationError = error;
    throw error;
  } finally {
    const releaseErrors = [];
    for (const name of acquired.reverse()) {
      try {
        const [rows] = await connection.query('SELECT RELEASE_LOCK(?) AS released', [name]);
        if (Number(rows?.[0]?.released) !== 1) {
          throw new Error('No se pudo liberar un bloqueo de identidad CRM');
        }
      } catch (error) {
        releaseErrors.push(error);
      }
    }
    if (releaseErrors.length) {
      try {
        discardConnection(connection);
      } catch (error) {
        releaseErrors.push(error);
      }
      if (operationError) {
        throw new AggregateError([operationError, ...releaseErrors], 'Falló la operación o la liberación de bloqueos CRM');
      }
      console.error('No se pudieron liberar bloqueos advisory del CRM; la operación ya pudo haberse confirmado.', ...releaseErrors);
    }
  }
}

function discardConnection(connection) {
  if (discardedConnections.has(connection)) return;
  discardedConnections.add(connection);
  if (typeof connection.destroy !== 'function') {
    throw new Error('No se puede descartar de forma segura una conexión con bloqueos CRM sin confirmar');
  }
  connection.destroy();
}

function releaseConnection(connection) {
  if (!discardedConnections.has(connection)) connection.release();
}

async function withContactLocks(connection, contacts, callback) {
  const names = lockNames(Array.isArray(contacts) ? contacts : [contacts]);
  return withAdvisoryLocks(connection, names, callback);
}

async function inTransaction(connection, callback) {
  let started = false;
  let committed = false;
  try {
    await connection.beginTransaction();
    started = true;
    const result = await callback();
    await connection.commit();
    committed = true;
    return result;
  } catch (error) {
    if (started && !committed) {
      try {
        await connection.rollback();
      } catch (rollbackError) {
        throw new AggregateError([error, rollbackError], 'Falló la operación CRM y su rollback');
      }
    }
    throw error;
  }
}

module.exports = {
  contactsMatch,
  findContactMatches,
  inTransaction,
  normalizeEmail,
  normalizeName,
  normalizePhone,
  releaseConnection,
  withAdvisoryLocks,
  withContactLocks,
};
