const { BadRequestException, NotFoundException } = require('../middlewares/errors');
const { LessThanOrEqual, MoreThanOrEqual, Not } = require('../repositories/mysql.repository');
const {
  findContactMatches,
  inTransaction,
  withContactLocks,
} = require('./crm-contact-identity');

class CustomersService {
  constructor(customerRepository) {
    this.customerRepository = customerRepository;
  }

  // =====================================================
  // LISTAR CLIENTES
  // =====================================================

  findAll() {
    return this.customerRepository.find({
      order: {
        id_customer: 'ASC',
      },
    });
  }

  // =====================================================
  // NORMALIZACIÓN DE DATOS
  // =====================================================

  normalizeText(value) {
    if (typeof value !== 'string') {
      throw new BadRequestException('El nombre y apellido deben ser texto válido');
    }
    return value.trim().replace(/\s+/g, ' ');
  }

  normalizePhone(value) {
    if (typeof value !== 'string') {
      throw new BadRequestException('El teléfono debe ser texto válido');
    }
    return value.trim().replace(/\s+/g, '');
  }

  // =====================================================
  // VALIDACIONES BÁSICAS
  // =====================================================

          validateRequiredData(
    firstName        ,
    lastName        ,
    phone        ,
  ) {
    if (!firstName || firstName.length < 2) {
      throw new BadRequestException(
        'El nombre debe tener al menos 2 caracteres',
      );
    }

    if (!lastName || lastName.length < 2) {
      throw new BadRequestException(
        'El apellido debe tener al menos 2 caracteres',
      );
    }

    if (!phone) {
      throw new BadRequestException(
        'El teléfono es obligatorio',
      );
    }

    if (!/^[0-9+\-()]+$/.test(phone)) {
      throw new BadRequestException(
        'El teléfono contiene caracteres no válidos',
      );
    }

    if (phone.length < 7 || phone.length > 20) {
      throw new BadRequestException(
        'El teléfono debe tener entre 7 y 20 caracteres',
      );
    }
  }

  // =====================================================
  // DETECTAR DUPLICADOS
  // =====================================================

  async validateDuplicates(phone, excludedCustomerId, email, executor) {
    const [linkedProspects] = excludedCustomerId
      ? await executor.query('SELECT prospect_id FROM crm_prospects WHERE customer_id = ? LIMIT 1', [excludedCustomerId])
      : [[]];
    const matches = await findContactMatches(executor, phone, email, {
      customerId: excludedCustomerId,
      prospectId: linkedProspects[0]?.prospect_id,
    });
    const duplicate = matches.customers[0] || matches.prospects[0];
    if (duplicate) {
      throw new BadRequestException(
        `Ya existe un registro con el teléfono o correo ingresado${duplicate.first_name ? `: ${duplicate.first_name} ${duplicate.last_name}` : ''}`,
      );
    }
  }

  // =====================================================
  // CREAR CLIENTE
  // =====================================================

  async create(
    createCustomerDto                   ,
  ) {
    const firstName = this.normalizeText(
      createCustomerDto.first_name,
    );

    const lastName = this.normalizeText(
      createCustomerDto.last_name,
    );

    const phone = this.normalizePhone(
      createCustomerDto.phone,
    );
    const email = createCustomerDto.email == null
      ? null
      : typeof createCustomerDto.email === 'string'
        ? createCustomerDto.email.trim() || null
        : null;

    if (createCustomerDto.email != null && typeof createCustomerDto.email !== 'string') {
      throw new BadRequestException('El correo electrónico debe ser texto válido');
    }
    if (createCustomerDto.notes != null && typeof createCustomerDto.notes !== 'string') {
      throw new BadRequestException('Las observaciones deben ser texto válido');
    }

    this.validateRequiredData(
      firstName,
      lastName,
      phone,
    );

    const customer =
      this.customerRepository.create({
        ...createCustomerDto,

        first_name: firstName,
        last_name: lastName,
        phone,

        email,

        birth_date:
          createCustomerDto.birth_date ||
          null,

        notes:
          createCustomerDto.notes?.trim() ||
          null,
      });

    try {
      return await this.customerRepository.withConnection((connection) =>
        withContactLocks(connection, { phone, email }, () =>
          inTransaction(connection, async () => {
            await this.validateDuplicates(phone, undefined, email, connection);
            return this.customerRepository.save(customer, connection);
          })));
    } catch (error) {
      if (error && typeof error === 'object') {
        const databaseError = error;

        if (
          databaseError.code ===
          'ER_DUP_ENTRY'
        ) {
          throw new BadRequestException(
            'Ya existe un cliente con alguno de los datos únicos ingresados',
          );
        }
      }

      throw error;
    }
  }

  // =====================================================
  // ACTUALIZAR CLIENTE
  // =====================================================

  async update(
    id        ,
    updateCustomerDto                   ,
  ) {
    const customer =
      await this.customerRepository.findOne({
        where: {
          id_customer: id,
        },
      });

    if (!customer) {
      throw new NotFoundException(
        'Cliente no encontrado',
      );
    }

    const firstName = this.normalizeText(
      updateCustomerDto.first_name ??
        customer.first_name,
    );

    const lastName = this.normalizeText(
      updateCustomerDto.last_name ??
        customer.last_name,
    );

    const phone = this.normalizePhone(
      updateCustomerDto.phone ??
        customer.phone,
    );

    this.validateRequiredData(
      firstName,
      lastName,
      phone,
    );

    const email = updateCustomerDto.email === undefined
      ? customer.email
      : updateCustomerDto.email == null
        ? null
        : typeof updateCustomerDto.email === 'string'
          ? updateCustomerDto.email.trim() || null
          : null;
    if (updateCustomerDto.email != null && updateCustomerDto.email !== undefined &&
        typeof updateCustomerDto.email !== 'string') {
      throw new BadRequestException('El correo electrónico debe ser texto válido');
    }
    if (updateCustomerDto.notes != null && typeof updateCustomerDto.notes !== 'string') {
      throw new BadRequestException('Las observaciones deben ser texto válido');
    }

    try {
      return await this.customerRepository.withConnection((connection) =>
        withContactLocks(connection, [
          { phone: customer.phone, email: customer.email },
          { phone, email },
        ], () =>
          inTransaction(connection, async () => {
            const current = await this.customerRepository.findOne({
              where: { id_customer: id },
            }, connection);
            if (!current) throw new NotFoundException('Cliente no encontrado');
            if (current.phone !== customer.phone || current.email !== customer.email) {
              throw new BadRequestException('Los datos del cliente cambiaron. Recarga la ficha e inténtalo nuevamente');
            }
            await this.validateDuplicates(phone, id, email, connection);
            current.first_name = firstName;
            current.last_name = lastName;
            current.phone = phone;
            current.email = email;
            if (updateCustomerDto.birth_date !== undefined) {
              current.birth_date = updateCustomerDto.birth_date || null;
            }
            if (updateCustomerDto.notes !== undefined) {
              current.notes = updateCustomerDto.notes?.trim() || null;
            }
            return this.customerRepository.save(current, connection);
          })));
    } catch (error) {
      if (error && typeof error === 'object') {
        const databaseError = error;

        if (
          databaseError.code ===
          'ER_DUP_ENTRY'
        ) {
          throw new BadRequestException(
            'Ya existe otro cliente con alguno de los datos únicos ingresados',
          );
        }
      }

      throw error;
    }
  }

  // =====================================================
  // CAMBIAR ESTADO
  // =====================================================

  async changeStatus(
    id        ,
    status                       ,
  ) {
    const customer =
      await this.customerRepository.findOne({
        where: {
          id_customer: id,
        },
      });

    if (!customer) {
      throw new NotFoundException(
        'Cliente no encontrado',
      );
    }

    if (
      status !== 'ACTIVE' &&
      status !== 'INACTIVE'
    ) {
      throw new BadRequestException(
        'Estado de cliente inválido',
      );
    }

    if (customer.status === status) {
      throw new BadRequestException(
        status === 'ACTIVE'
          ? 'El cliente ya se encuentra activo'
          : 'El cliente ya se encuentra inactivo',
      );
    }

    customer.status = status;

    return this.customerRepository.save(
      customer,
    );
  }
}
module.exports = CustomersService;
