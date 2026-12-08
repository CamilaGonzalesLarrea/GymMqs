'use strict';

const { BadRequestException, HttpError, NotFoundException } = require('../middlewares/errors');
const { CRM_PERMISSIONS } = require('../middlewares/crm-auth.middleware');
const {
  contactsMatch,
  findContactMatches,
  inTransaction,
  normalizeEmail,
  normalizeName,
  normalizePhone,
  releaseConnection,
  withContactLocks,
} = require('./crm-contact-identity');

const MAX_ID = 2147483647;
const PERSON_NAME_PATTERN = /^\p{L}+(?:[ '\u2019-]\p{L}+)*$/u;
const SOURCES = new Set(['IN_PERSON', 'PHONE', 'WHATSAPP', 'SOCIAL_MEDIA', 'REFERRAL', 'OTHER']);
const STATUSES = new Set(['NEW', 'IN_PROGRESS', 'CONVERTED', 'DISCARDED']);

function positiveId(value, label) {
  const raw = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : typeof value === 'string' ? value : '';
  if (!/^[1-9]\d*$/.test(raw)) throw new BadRequestException(`${label} debe ser un entero positivo`);
  const id = Number(raw);
  if (!Number.isSafeInteger(id) || id > MAX_ID) throw new BadRequestException(`${label} está fuera de rango`);
  return id;
}

function cleanText(value, label, max, required = false) {
  if (value === undefined || value === null) {
    if (required) throw new BadRequestException(`${label} es obligatorio`);
    return null;
  }
  if (typeof value !== 'string') throw new BadRequestException(`${label} debe ser texto válido`);
  const text = value.replace(/[\t\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (required && !text) throw new BadRequestException(`${label} es obligatorio`);
  if (text.length > max) throw new BadRequestException(`${label} no puede superar ${max} caracteres`);
  return text || null;
}

function cleanPersonName(value, label) {
  if (value === undefined || value === null) throw new BadRequestException(`${label} es obligatorio.`);
  if (typeof value !== 'string' || /\p{Cc}/u.test(value)) {
    throw new BadRequestException(`${label} solo debe contener letras y separadores válidos.`);
  }
  const name = value.normalize('NFC').replace(/\p{Zs}+/gu, ' ').trim();
  if (!name) throw new BadRequestException(`${label} es obligatorio.`);
  if ([...name].length > 50) throw new BadRequestException(`${label} supera la longitud máxima permitida.`);
  if (!PERSON_NAME_PATTERN.test(name)) {
    throw new BadRequestException(`${label} solo debe contener letras y separadores válidos.`);
  }
  return name;
}

function onlyFields(body, allowed) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new BadRequestException('El cuerpo de la solicitud no es válido');
  for (const key of Object.keys(body)) {
    if (!allowed.includes(key)) throw new BadRequestException(`Campo no permitido: ${key}`);
  }
}

class CrmProspectsService {
  constructor(db) {
    this.db = db;
  }

  async hasPermission(actorId, code) {
    const [rows] = await this.db.query(`
      SELECT 1
      FROM users u
      JOIN roles r ON r.id_role = u.id_role
      JOIN erp_role_permissions rp ON rp.id_role = r.id_role
      JOIN erp_permissions p ON p.permission_code = rp.permission_code
      WHERE u.id_user = ? AND u.status = 'ACTIVE' AND r.status = 'ACTIVE'
        AND p.permission_code = ? AND p.module_name = 'CRM'
      LIMIT 1
    `, [actorId, code]);
    return rows.length === 1;
  }

  async audit(executor, actorId, action, recordId, description) {
    await executor.query(`
      INSERT INTO audit_logs
        (id_user, module, action, table_name, record_id, creationDate, description)
      VALUES (?, 'CRM', ?, 'crm_prospects', ?, UTC_TIMESTAMP(), ?)
    `, [actorId, action, recordId, description]);
  }

  async getOptions() {
    const [plans] = await this.db.query(`
      SELECT id_plan, plan_name, price, duration_days
      FROM membership_plans
      WHERE status = 'ACTIVE'
      ORDER BY plan_name ASC, id_plan ASC
    `);
    const [users] = await this.db.query(`
      SELECT DISTINCT u.id_user, u.username
      FROM users u
      JOIN roles r ON r.id_role = u.id_role
      JOIN erp_role_permissions rp ON rp.id_role = r.id_role
      JOIN erp_permissions p ON p.permission_code = rp.permission_code
      WHERE u.status = 'ACTIVE' AND r.status = 'ACTIVE'
        AND p.module_name = 'CRM'
        AND p.permission_code = 'CRM_PROSPECTS_WRITE'
      ORDER BY u.username ASC
    `);
    return {
      plans,
      responsible_users: users,
      contact_sources: [
        { value: 'IN_PERSON', label: 'Presencial' },
        { value: 'PHONE', label: 'Llamada telefónica' },
        { value: 'WHATSAPP', label: 'WhatsApp' },
        { value: 'SOCIAL_MEDIA', label: 'Redes sociales' },
        { value: 'REFERRAL', label: 'Referencia' },
        { value: 'OTHER', label: 'Otros' },
      ],
      statuses: [
        { value: 'NEW', label: 'Nuevo' },
        { value: 'IN_PROGRESS', label: 'En seguimiento' },
        { value: 'CONVERTED', label: 'Convertido' },
        { value: 'DISCARDED', label: 'Descartado' },
      ],
    };
  }

  async findDuplicates(phone, email, excludedId = null, executor = this.db) {
    const matches = await findContactMatches(executor, phone, email, { prospectId: excludedId });
    return [
      ...matches.prospects.map((row) => ({ ...row, type: 'prospect', id: row.prospect_id })),
      ...matches.customers.map((row) => ({ ...row, type: 'customer', id: row.id_customer })),
    ];
  }

  async list(query = {}) {
    const page = positiveId(query.page || 1, 'La página');
    const limitRaw = positiveId(query.limit || 15, 'El límite');
    if (limitRaw > 100) throw new BadRequestException('El límite no puede superar 100');
    const conditions = [];
    const params = [];
    if (query.search) {
      const search = cleanText(query.search, 'La búsqueda', 100);
      conditions.push('(p.first_name LIKE ? OR p.last_name LIKE ? OR p.phone LIKE ? OR p.email LIKE ?)');
      const term = `%${search}%`;
      params.push(term, term, term, term);
    }
    if (query.status) {
      if (!STATUSES.has(query.status)) throw new BadRequestException('Estado de prospecto inválido');
      conditions.push('p.status = ?'); params.push(query.status);
    }
    if (query.interested_plan_id !== undefined && query.interested_plan_id !== '') {
      conditions.push('p.interested_plan_id = ?'); params.push(positiveId(query.interested_plan_id, 'El plan'));
    }
    if (query.assigned_user_id !== undefined && query.assigned_user_id !== '') {
      conditions.push('p.assigned_user_id = ?'); params.push(positiveId(query.assigned_user_id, 'El responsable'));
    }
    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const offset = (page - 1) * limitRaw;
    const [[countRow]] = await this.db.query(`SELECT COUNT(*) AS total FROM crm_prospects p ${where}`, params);
    const [statusRows] = await this.db.query(`
      SELECT p.status, COUNT(*) AS total
      FROM crm_prospects p
      ${where}
      GROUP BY p.status
    `, params);
    const [rows] = await this.db.query(`
      SELECT p.*, mp.plan_name,
        CONCAT(u.username) AS responsible_name
      FROM crm_prospects p
      LEFT JOIN membership_plans mp ON mp.id_plan = p.interested_plan_id
      JOIN users u ON u.id_user = p.assigned_user_id
      ${where}
      ORDER BY p.created_at DESC, p.prospect_id DESC
      LIMIT ? OFFSET ?
    `, [...params, limitRaw, offset]);
    const summary = { total: Number(countRow.total), NEW: 0, IN_PROGRESS: 0, CONVERTED: 0, DISCARDED: 0 };
    for (const row of statusRows) summary[row.status] = Number(row.total);
    return { items: rows, page, limit: limitRaw, total: summary.total, pages: Math.ceil(summary.total / limitRaw), summary };
  }

  async getById(id, executor = this.db) {
    const prospectId = positiveId(id, 'El prospecto');
    const [rows] = await executor.query(`
      SELECT p.*, mp.plan_name, u.username AS responsible_name,
        CONCAT(c.first_name, ' ', c.last_name) AS customer_name
      FROM crm_prospects p
      LEFT JOIN membership_plans mp ON mp.id_plan = p.interested_plan_id
      JOIN users u ON u.id_user = p.assigned_user_id
      LEFT JOIN customers c ON c.id_customer = p.customer_id
      WHERE p.prospect_id = ?
      LIMIT 1
    `, [prospectId]);
    if (!rows.length) throw new NotFoundException('Prospecto no encontrado');
    return rows[0];
  }

  async validateRelations(planId, userId, executor = this.db) {
    if (planId) {
      const [rows] = await executor.query(`SELECT id_plan FROM membership_plans WHERE id_plan = ? AND status = 'ACTIVE' LIMIT 1${executor === this.db ? '' : ' FOR UPDATE'}`, [planId]);
      if (!rows.length) throw new BadRequestException('El plan de membresía seleccionado no existe o está inactivo');
    }
    if (userId) {
      const [rows] = await executor.query(`
        SELECT 1 FROM users u JOIN roles r ON r.id_role = u.id_role
        JOIN erp_role_permissions rp ON rp.id_role = r.id_role
        JOIN erp_permissions p ON p.permission_code = rp.permission_code
        WHERE u.id_user = ? AND u.status = 'ACTIVE' AND r.status = 'ACTIVE'
          AND p.permission_code = 'CRM_PROSPECTS_WRITE'
        LIMIT 1${executor === this.db ? '' : ' FOR UPDATE'}
      `, [userId]);
      if (!rows.length) throw new BadRequestException('El responsable no tiene permiso para gestionar prospectos');
    }
  }

  async create(body, actorId) {
    onlyFields(body, ['first_name', 'last_name', 'phone', 'email', 'contact_source', 'interested_plan_id', 'assigned_user_id', 'status', 'notes']);
    const firstName = cleanPersonName(body.first_name, 'El nombre');
    const lastName = cleanPersonName(body.last_name, 'El apellido');
    const phone = cleanText(body.phone, 'El teléfono', 20, true);
    const email = cleanText(body.email, 'El correo electrónico', 100);
    if (!/^.{7,20}$/.test(phone) || !/^[0-9+\-() ]+$/.test(phone)) throw new BadRequestException('El teléfono no tiene un formato válido');
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new BadRequestException('El correo electrónico no es válido');
    if (!SOURCES.has(body.contact_source)) throw new BadRequestException('Origen de contacto inválido');
    const planId = body.interested_plan_id == null ? null : positiveId(body.interested_plan_id, 'El plan');
    const userId = positiveId(body.assigned_user_id, 'El responsable');
    const conn = await this.db.getConnection();
    try {
      return await withContactLocks(conn, { phone, email }, () =>
        inTransaction(conn, async () => {
          await this.validateRelations(planId, userId, conn);
          const matches = await this.findDuplicates(phone, email, null, conn);
          if (matches.length) {
            const types = [...new Set(matches.map((item) => item.type === 'customer' ? 'cliente' : 'prospecto'))].join(' y ');
            throw new BadRequestException(`Ya existe un ${types} registrado con el teléfono o correo ingresado`);
          }
          const [result] = await conn.query(`
            INSERT INTO crm_prospects
              (first_name, last_name, phone, email, contact_source, interested_plan_id,
               status, assigned_user_id, notes)
            VALUES (?, ?, ?, ?, ?, ?, 'NEW', ?, ?)
          `, [firstName, lastName, phone, email, body.contact_source, planId, userId, cleanText(body.notes, 'Las observaciones', 5000)]);
          await this.audit(conn, actorId, 'PROSPECT_CREATED', result.insertId, `Prospecto creado: ${firstName} ${lastName}`);
          return this.getById(result.insertId, conn);
        }));
    } catch (error) {
      throw error;
    } finally {
      releaseConnection(conn);
    }
  }

  async update(id, body, actorId) {
    const prospectId = positiveId(id, 'El prospecto');
    onlyFields(body, ['first_name', 'last_name', 'phone', 'email', 'contact_source', 'interested_plan_id', 'assigned_user_id', 'status', 'notes', 'discard_reason']);
    const current = await this.getById(prospectId);
    const firstName = body.first_name !== undefined ? cleanPersonName(body.first_name, 'El nombre') : current.first_name;
    const lastName = body.last_name !== undefined ? cleanPersonName(body.last_name, 'El apellido') : current.last_name;
    const phone = body.phone !== undefined ? cleanText(body.phone, 'El teléfono', 20, true) : current.phone;
    const email = body.email !== undefined ? cleanText(body.email, 'El correo electrónico', 100) : current.email;
    if (!/^.{7,20}$/.test(phone) || !/^[0-9+\-() ]+$/.test(phone)) throw new BadRequestException('El teléfono no tiene un formato válido');
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new BadRequestException('El correo electrónico no es válido');
    const source = body.contact_source !== undefined ? body.contact_source : current.contact_source;
    if (!SOURCES.has(source)) throw new BadRequestException('Origen de contacto inválido');
    const planId = body.interested_plan_id !== undefined ? (body.interested_plan_id == null ? null : positiveId(body.interested_plan_id, 'El plan')) : current.interested_plan_id;
    const userId = body.assigned_user_id !== undefined ? positiveId(body.assigned_user_id, 'El responsable') : current.assigned_user_id;
    const status = body.status !== undefined ? body.status : current.status;
    if (!STATUSES.has(status)) throw new BadRequestException('Estado de prospecto inválido');
    if (status === 'DISCARDED' && current.status !== 'DISCARDED' &&
        (current.status === 'CONVERTED' || current.customer_id != null)) {
      throw new BadRequestException('Un prospecto convertido o vinculado a un cliente no puede descartarse');
    }
    if (status === 'CONVERTED' && current.status !== 'CONVERTED') {
      throw new BadRequestException('Utiliza la opción de conversión para vincular al cliente');
    }
    const discardReason = body.discard_reason !== undefined ? cleanText(body.discard_reason, 'El motivo de descarte', 1000) : current.discard_reason;
    if (status === 'DISCARDED' && (!discardReason || !discardReason.trim())) throw new BadRequestException('El motivo es obligatorio al descartar un prospecto');
    const conn = await this.db.getConnection();
    try {
      return await withContactLocks(conn, [
        { phone: current.phone, email: current.email },
        { phone, email },
      ], () => inTransaction(conn, async () => {
        const [lockedRows] = await conn.query(`
          SELECT phone, email, status, customer_id FROM crm_prospects
          WHERE prospect_id = ? LIMIT 1 FOR UPDATE
        `, [prospectId]);
        if (!lockedRows.length) throw new NotFoundException('Prospecto no encontrado');
        if (normalizePhone(lockedRows[0].phone) !== normalizePhone(current.phone) ||
            normalizeEmail(lockedRows[0].email) !== normalizeEmail(current.email) ||
            lockedRows[0].status !== current.status ||
            Number(lockedRows[0].customer_id || 0) !== Number(current.customer_id || 0)) {
          throw new HttpError(409, 'Los datos del prospecto cambiaron. Recarga la ficha e inténtalo nuevamente');
        }
        if (status === 'DISCARDED' && lockedRows[0].status !== 'DISCARDED' &&
            (lockedRows[0].status === 'CONVERTED' || lockedRows[0].customer_id != null)) {
          throw new BadRequestException('Un prospecto convertido o vinculado a un cliente no puede descartarse');
        }
        await this.validateRelations(planId, userId, conn);
        const matches = await this.findDuplicates(phone, email, prospectId, conn);
        if (matches.length) throw new BadRequestException('Ya existe otro prospecto o cliente con el teléfono o correo ingresado');
        await conn.query(`
          UPDATE crm_prospects
          SET first_name=?, last_name=?, phone=?, email=?, contact_source=?,
              interested_plan_id=?, assigned_user_id=?, status=?, notes=?, discard_reason=?
          WHERE prospect_id=?
        `, [firstName, lastName, phone, email, source, planId, userId, status,
            body.notes !== undefined ? cleanText(body.notes, 'Las observaciones', 5000) : current.notes,
            status === 'DISCARDED' ? discardReason : null, prospectId]);
        await this.audit(conn, actorId, 'PROSPECT_UPDATED', prospectId, `Prospecto actualizado; estado: ${status}`);
        return this.getById(prospectId, conn);
      }));
    } catch (error) {
      throw error;
    } finally {
      releaseConnection(conn);
    }
  }

  async history(id) {
    const prospectId = positiveId(id, 'El prospecto');
    await this.getById(prospectId);
    const [rows] = await this.db.query(`
      SELECT a.id_user, u.username, a.action, a.description, a.creationDate
      FROM audit_logs a
      LEFT JOIN users u ON u.id_user = a.id_user
      WHERE a.table_name = 'crm_prospects' AND a.record_id = ?
      ORDER BY a.creationDate DESC
    `, [prospectId]);
    return rows;
  }

  async customerMatches(id) {
    const prospect = await this.getById(id);
    const contactMatches = await this.findDuplicates(prospect.phone, prospect.email);
    const matches = new Map(contactMatches
      .filter((item) => item.type === 'customer')
      .map((item) => [Number(item.id), { ...item, match_type: 'contact' }]));
    const [nameMatches] = await this.db.query(`
      SELECT id_customer, first_name, last_name, phone, email
      FROM customers
      WHERE LOWER(TRIM(first_name)) = LOWER(?) AND LOWER(TRIM(last_name)) = LOWER(?)
    `, [prospect.first_name, prospect.last_name]);
    for (const customer of nameMatches) {
      if (normalizeName(customer.first_name) === normalizeName(prospect.first_name) &&
          normalizeName(customer.last_name) === normalizeName(prospect.last_name) &&
          !matches.has(Number(customer.id_customer))) {
        matches.set(Number(customer.id_customer), {
          ...customer,
          id: customer.id_customer,
          type: 'customer',
          match_type: 'name',
        });
      }
    }
    return [...matches.values()];
  }

  async convert(id, body, actorId) {
    if (!await this.hasPermission(actorId, CRM_PERMISSIONS.PROSPECTS_CONVERT)) {
      throw new HttpError(403, 'No tienes permiso para convertir prospectos');
    }
    const prospectId = positiveId(id, 'El prospecto');
    const createCustomer = body?.create_customer === true;
    let customerId = null;
    let newCustomer = null;
    let customerSnapshot = null;
    if (createCustomer) {
      onlyFields(body, ['create_customer', 'first_name', 'last_name', 'phone', 'email']);
      const firstName = cleanPersonName(body.first_name, 'El nombre');
      const lastName = cleanPersonName(body.last_name, 'El apellido');
      const phone = cleanText(body.phone, 'El teléfono', 20, true);
      const email = cleanText(body.email, 'El correo electrónico', 100);
      if (!/^.{7,20}$/.test(phone) || !/^[0-9+\-() ]+$/.test(phone)) throw new BadRequestException('El teléfono no tiene un formato válido');
      if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new BadRequestException('El correo electrónico no es válido');
      newCustomer = { first_name: firstName, last_name: lastName, phone, email };
    } else {
      onlyFields(body, ['customer_id', 'confirm_name_match']);
      customerId = positiveId(body.customer_id, 'El cliente');
      const [customers] = await this.db.query(`
        SELECT id_customer, first_name, last_name, phone, email
        FROM customers WHERE id_customer = ? LIMIT 1
      `, [customerId]);
      if (!customers.length) throw new NotFoundException('Cliente no encontrado');
      customerSnapshot = customers[0];
    }
    const prospectSnapshot = await this.getById(prospectId);
    if (prospectSnapshot.status === 'DISCARDED') {
      throw new HttpError(409, 'No se puede convertir un prospecto descartado');
    }
    if (prospectSnapshot.customer_id || prospectSnapshot.status === 'CONVERTED') {
      throw new HttpError(409, 'El prospecto ya se encuentra vinculado o convertido');
    }
    const conn = await this.db.getConnection();
    try {
      const lockContacts = [
        { phone: prospectSnapshot.phone, email: prospectSnapshot.email },
        createCustomer ? newCustomer : customerSnapshot,
      ];
      return await withContactLocks(conn, lockContacts, () =>
        inTransaction(conn, async () => {
          const [prospectRows] = await conn.query(`
            SELECT prospect_id, first_name, last_name, phone, email, status, customer_id
            FROM crm_prospects
            WHERE prospect_id = ? LIMIT 1 FOR UPDATE
          `, [prospectId]);
          if (!prospectRows.length) throw new NotFoundException('Prospecto no encontrado');
          const prospect = prospectRows[0];
          if (prospect.status === 'DISCARDED') throw new HttpError(409, 'No se puede convertir un prospecto descartado');
          if (prospect.customer_id) throw new HttpError(409, 'El prospecto ya se encuentra vinculado a un cliente');
          if (prospect.status === 'CONVERTED') throw new HttpError(409, 'El prospecto ya se encuentra convertido');
          if (normalizePhone(prospect.phone) !== normalizePhone(prospectSnapshot.phone) ||
              normalizeEmail(prospect.email) !== normalizeEmail(prospectSnapshot.email) ||
              normalizeName(prospect.first_name) !== normalizeName(prospectSnapshot.first_name) ||
              normalizeName(prospect.last_name) !== normalizeName(prospectSnapshot.last_name)) {
            throw new HttpError(409, 'Los datos del prospecto cambiaron. Recarga la ficha e inténtalo nuevamente');
          }

          let finalCustomerId = customerId;
          if (createCustomer) {
            const matches = await findContactMatches(conn, newCustomer.phone, newCustomer.email, { prospectId });
            if (matches.customers.length || matches.prospects.length) {
              throw new HttpError(409, 'Ya existe un cliente o prospecto con el teléfono o correo ingresado. Revisa las coincidencias antes de continuar');
            }
            const [result] = await conn.query(`
              INSERT INTO customers
                (first_name, last_name, phone, email, birth_date, notes)
              VALUES (?, ?, ?, ?, NULL, NULL)
            `, [newCustomer.first_name, newCustomer.last_name, newCustomer.phone, newCustomer.email]);
            finalCustomerId = result.insertId;
          } else {
            const [customers] = await conn.query(`
              SELECT id_customer, first_name, last_name, phone, email
              FROM customers WHERE id_customer = ? LIMIT 1 FOR UPDATE
            `, [customerId]);
            if (!customers.length) throw new NotFoundException('Cliente no encontrado');
            const customer = customers[0];
            if (customer.phone !== customerSnapshot.phone || customer.email !== customerSnapshot.email) {
              throw new HttpError(409, 'Los datos del cliente cambiaron. Recarga las coincidencias e inténtalo nuevamente');
            }
            const contactMatch = contactsMatch(customer, prospect);
            const nameMatch = normalizeName(customer.first_name) === normalizeName(prospect.first_name) &&
              normalizeName(customer.last_name) === normalizeName(prospect.last_name);
            if (!contactMatch && !nameMatch) {
              throw new HttpError(409, 'Los datos de contacto y el nombre del cliente no coinciden con el prospecto');
            }
            if (!contactMatch && body.confirm_name_match !== true) {
              throw new HttpError(409, 'Confirma expresamente que el cliente con nombre coincidente es la persona correcta');
            }
            const duplicates = await findContactMatches(conn, prospect.phone, prospect.email, {
              prospectId,
              customerId,
            });
            if (duplicates.customers.length || duplicates.prospects.length) {
              throw new HttpError(409, 'El teléfono o correo coincide con otro registro. Revisa los datos antes de vincular');
            }
            const [linked] = await conn.query(`
              SELECT prospect_id FROM crm_prospects
              WHERE customer_id = ? AND prospect_id <> ? LIMIT 1 FOR UPDATE
            `, [customerId, prospectId]);
            if (linked.length) throw new HttpError(409, 'El cliente ya está vinculado a otro prospecto');
          }

          await conn.query("UPDATE crm_prospects SET customer_id = ?, status = 'CONVERTED', discard_reason = NULL WHERE prospect_id = ?", [finalCustomerId, prospectId]);
          await this.audit(conn, actorId, 'PROSPECT_CONVERTED', prospectId, createCustomer
            ? `Cliente nuevo #${finalCustomerId} creado y vinculado al prospecto`
            : `Prospecto vinculado al cliente #${finalCustomerId}`);
          return this.getById(prospectId, conn);
        }));
    } catch (error) {
      if (error?.code === 'ER_DUP_ENTRY') {
        throw new HttpError(409, 'Ya existe un registro con el teléfono o correo ingresado');
      }
      throw error;
    } finally {
      releaseConnection(conn);
    }
  }
}

module.exports = CrmProspectsService;
