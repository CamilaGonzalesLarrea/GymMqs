'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHmac, randomUUID } = require('node:crypto');
const { once } = require('node:events');
const express = require('express');
const CrmReportsService = require('../services/crm-reports.service');
const createCrmReportsRoutes = require('../routes/crm-reports.routes');
const { errorHandler } = require('../middlewares/errors');

const REPORT_PERIOD = { from: '2026-09-01', to: '2026-09-30' };

function fakeReportDb(handler) {
  const calls = [];
  return {
    calls,
    async query(sql, params = []) {
      calls.push({ sql, params });
      return handler(sql, params);
    },
  };
}

function genericReportDb() {
  return fakeReportDb((sql) => {
    if (/SELECT COUNT\(\*\) AS total/.test(sql)) return [[{ total: 0 }]];
    if (/AS converted/.test(sql)) {
      return [[{ converted: 0, linked_customers: 0, won_opportunities: 0 }]];
    }
    if (/AS sample_count/.test(sql)) return [[{ sample_count: 0, average_days: null }]];
    if (/AS scheduled_total/.test(sql)) {
      return [[{ scheduled_total: 0, completed: 0, pending: 0, overdue: 0, cancelled: 0 }]];
    }
    if (/COUNT\(DISTINCT COALESCE/.test(sql)) return [[{ total: 0 }]];
    if (/SELECT DISTINCT u\.id_user/.test(sql)) return [[]];
    return [[]];
  });
}

function dateInBolivia(offsetDays = 0) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/La_Paz',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const values = Object.fromEntries(parts
    .filter(({ type }) => type !== 'literal')
    .map(({ type, value }) => [type, value]));
  const date = new Date(Date.UTC(Number(values.year), Number(values.month) - 1, Number(values.day) + offsetDays));
  return date.toISOString().slice(0, 10);
}

function makeToken(userId) {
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
  const signature = createHmac('sha256', process.env.JWT_SECRET).update(body).digest('base64url');
  return `${body}.${signature}`;
}

async function withReportsServer(db, callback) {
  const app = express();
  app.use('/api/erp/crm/reports', createCrmReportsRoutes(db));
  app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const request = async (path, token, method = 'GET') => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/erp/crm/reports${path}`, {
      method,
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    const text = await response.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = text;
    }
    return { status: response.status, data };
  };
  try {
    await callback(request);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test('prospect report validates filters, scopes ownership, paginates, and parameterizes values', async () => {
  const db = fakeReportDb((sql) => {
    if (/SELECT COUNT\(\*\) AS total/.test(sql)) return [[{ total: 1 }]];
    if (/SELECT p\.prospect_id/.test(sql)) {
      return [[{
        prospect_id: 4,
        prospect_name: 'Ana Pérez',
        contact_source: 'WHATSAPP',
        status: 'NEW',
        responsible_name: 'recepcion',
        created_at: '2026-09-10 12:00:00',
      }]];
    }
    throw new Error('Consulta de prospectos inesperada');
  });
  const service = new CrmReportsService(db);
  const data = await service.getReport('prospects', {
    ...REPORT_PERIOD,
    status: 'NEW',
    page: '2',
    limit: '10',
  }, 7, 'OWN');

  assert.equal(data.total, 1);
  assert.equal(data.page, 2);
  assert.equal(data.rows[0].prospect_name, 'Ana Pérez');
  assert.equal(data.responsibleId, 7);
  const listCall = db.calls.find(({ sql }) => /SELECT p\.prospect_id/.test(sql));
  assert.match(listCall.sql, /p\.assigned_user_id = \?/);
  assert.deepEqual(listCall.params, [
    '2026-09-01 00:00:00',
    '2026-09-30 23:59:59',
    'NEW',
    7,
    10,
    10,
  ]);
  await assert.rejects(
    service.getReport('prospects', { ...REPORT_PERIOD, assigned_user_id: '8' }, 7, 'OWN'),
    (error) => error.status === 403,
  );
  await assert.rejects(
    service.getReport('prospects', { from: '2026-09-01' }, 7, 'OWN'),
    (error) => error.status === 400,
  );
});

test('opportunity report filters stage and date without multiplying plans or opportunities', async () => {
  const db = fakeReportDb((sql) => {
    if (/SELECT COUNT\(\*\) AS total/.test(sql)) return [[{ total: 1 }]];
    if (/SELECT o\.opportunity_id/.test(sql)) {
      return [[{
        opportunity_id: 5,
        prospect_name: 'Ana Pérez',
        plan_name: 'Plan mensual',
        stage: 'WON',
        estimated_amount: '100.00',
        closed_at: '2026-09-15 17:00:00',
      }]];
    }
    throw new Error('Consulta de oportunidades inesperada');
  });
  const data = await new CrmReportsService(db).getReport('opportunities', {
    ...REPORT_PERIOD,
    stage: 'WON',
    assigned_user_id: '12',
  }, 7, 'ALL');
  const listCall = db.calls.find(({ sql }) => /SELECT o\.opportunity_id/.test(sql));

  assert.equal(data.rows[0].estimated_amount, '100.00');
  assert.match(listCall.sql, /JOIN membership_plans plan/);
  assert.doesNotMatch(listCall.sql, /JOIN payments|JOIN crm_opportunity_history/);
  assert.deepEqual(listCall.params, [
    '2026-09-01 00:00:00',
    '2026-09-30 23:59:59',
    'WON',
    12,
    15,
    0,
  ]);
});

test('activity report separates overdue from future pending and applies scheduled-date filters', async () => {
  const db = fakeReportDb((sql) => {
    if (/SELECT COUNT\(\*\) AS total/.test(sql)) return [[{ total: 1 }]];
    if (/SELECT a\.activity_id/.test(sql)) {
      return [[{
        activity_id: 9,
        prospect_name: 'Ana Pérez',
        subject: 'Confirmar visita',
        activity_type: 'CALL',
        status: 'PENDING',
        display_status: 'OVERDUE',
      }]];
    }
    throw new Error('Consulta de actividades inesperada');
  });
  const data = await new CrmReportsService(db).getReport('activities', {
    ...REPORT_PERIOD,
    status: 'OVERDUE',
    activity_type: 'CALL',
  }, 7, 'OWN');
  const countCall = db.calls.find(({ sql }) => /SELECT COUNT\(\*\) AS total/.test(sql));
  const listCall = db.calls.find(({ sql }) => /SELECT a\.activity_id/.test(sql));

  assert.equal(data.rows[0].display_status, 'OVERDUE');
  assert.match(countCall.sql, /a\.status = 'PENDING' AND a\.scheduled_at < \?/);
  assert.match(listCall.sql, /CASE WHEN a\.status = 'PENDING' AND a\.scheduled_at < \?/);
  assert.match(listCall.sql, /ORDER BY a\.scheduled_at DESC/);
  assert.equal(listCall.params[0], listCall.params[3]);
  assert.deepEqual(listCall.params.slice(4, 6), ['CALL', 7]);
  await assert.rejects(
    new CrmReportsService(genericReportDb()).getReport('activities', { status: 'INVALID' }, 7, 'OWN'),
    (error) => error.status === 400,
  );
});

test('activity report accepts future scheduled-date ranges in Bolivia', async () => {
  const futureDate = dateInBolivia(2);
  const db = fakeReportDb((sql) => (
    /SELECT COUNT\(\*\) AS total/.test(sql) ? [[{ total: 0 }]] : [[]]
  ));
  const data = await new CrmReportsService(db).getReport('activities', {
    from: futureDate,
    to: futureDate,
  }, 7, 'OWN');

  assert.equal(data.total, 0);
  assert.deepEqual(db.calls[0].params, [
    `${futureDate} 00:00:00`,
    `${futureDate} 23:59:59`,
    7,
  ]);
});

test('conversion report reads the real audit timestamp and aggregates linked customers and wins once per prospect', async () => {
  const db = fakeReportDb((sql) => {
    if (/AS converted/.test(sql)) {
      return [[{ converted: 2, linked_customers: 2, won_opportunities: 1 }]];
    }
    if (/SELECT p\.prospect_id/.test(sql)) {
      return [[{
        prospect_id: 12,
        prospect_name: 'Ana Pérez',
        customer_id: 81,
        customer_name: 'Ana Pérez',
        conversion_date: '2026-09-15 18:00:00',
        won_opportunities: 1,
      }]];
    }
    throw new Error('Consulta de conversiones inesperada');
  });
  const data = await new CrmReportsService(db).getReport('conversions', REPORT_PERIOD, 7, 'OWN');
  const listCall = db.calls.find(({ sql }) => /SELECT p\.prospect_id/.test(sql));

  assert.equal(data.summary.convertedProspects, 2);
  assert.equal(data.summary.linkedCustomers, 2);
  assert.equal(data.summary.wonOpportunities, 1);
  assert.equal(data.rows[0].conversion_date, '2026-09-15 18:00:00');
  assert.match(listCall.sql, /action = 'PROSPECT_CONVERTED'/);
  assert.match(listCall.sql, /MIN\(creationDate\) AS conversion_date/);
  assert.match(listCall.sql, /LEFT JOIN customers/);
  assert.match(listCall.sql, /won\.stage = 'WON'/);
  assert.match(listCall.sql, /LEFT JOIN \(\s*SELECT won\.prospect_id,\s*COUNT\(\*\) AS won_opportunities/);
  assert.doesNotMatch(listCall.sql, /SELECT COUNT\(\*\) FROM crm_opportunities/);
  assert.match(listCall.sql, /p\.created_at >= \?/);
  assert.doesNotMatch(listCall.sql, /p\.created_at AS conversion_date/);
});

test('loss reasons report percentages use all lost opportunities in the selected closure period', async () => {
  const db = fakeReportDb((sql) => {
    if (/FROM \(\s*SELECT COALESCE/.test(sql)) return [[{ total: 2 }]];
    if (/SELECT COUNT\(\*\) AS total/.test(sql)) return [[{ total: 4 }]];
    if (/SELECT COALESCE\(NULLIF\(TRIM/.test(sql)) {
      return [[
        { reason: 'Horario', quantity: 3 },
        { reason: 'Precio', quantity: 1 },
      ]];
    }
    throw new Error('Consulta de motivos inesperada');
  });
  const data = await new CrmReportsService(db).getReport('loss-reasons', REPORT_PERIOD, 7, 'ALL');

  assert.equal(data.summary.totalLost, 4);
  assert.deepEqual(data.rows.map(({ percentage }) => percentage), [75, 25]);
  assert.ok(db.calls.every(({ sql }) => /o\.closed_at/.test(sql)));
  assert.ok(db.calls.every(({ sql }) => !/COUNT\(DISTINCT COALESCE/.test(sql)));
});

test('cycle durations use opportunity history and conversion audit dates, excluding unverified intervals', async () => {
  const db = fakeReportDb((sql) => {
    if (/FROM crm_opportunities o/.test(sql) && /AS average_days/.test(sql)) {
      return [[{ sample_count: 2, average_days: '5.5' }]];
    }
    if (/FROM crm_prospects p/.test(sql) && /AS average_days/.test(sql)) {
      return [[{ sample_count: 1, average_days: '3.25' }]];
    }
    throw new Error('Consulta de ciclos inesperada');
  });
  const data = await new CrmReportsService(db).getReport('commercial-cycle', REPORT_PERIOD, 7, 'OWN');

  assert.deepEqual(data.rows.map(({ average_days, sample_count }) => [average_days, sample_count]), [
    [5.5, 2],
    [3.25, 1],
  ]);
  assert.match(db.calls[0].sql, /MIN\(changed_at\) AS started_at/);
  assert.match(db.calls[0].sql, /o\.closed_at >= created\.started_at/);
  assert.match(db.calls[1].sql, /action = 'PROSPECT_CONVERTED'/);
  assert.match(db.calls[1].sql, /DATE_ADD\(p\.created_at, INTERVAL 4 HOUR\)/);
});

test('activity compliance counts statuses and defines its denominator without dividing by zero', async () => {
  const db = fakeReportDb((sql) => {
    if (/AS scheduled_total/.test(sql)) {
      return [[{ scheduled_total: 8, completed: 3, pending: 4, overdue: 2, cancelled: 1 }]];
    }
    throw new Error('Consulta de cumplimiento inesperada');
  });
  const data = await new CrmReportsService(db).getReport('activity-compliance', REPORT_PERIOD, 7, 'OWN');
  assert.equal(data.summary.scheduledTotal, 8);
  assert.equal(data.summary.complianceRate, 42.9);
  assert.equal(data.summary.complianceDenominator, 7);
  assert.equal(data.rows[2].quantity, 2);
  const zeroDb = fakeReportDb((sql) => {
    if (/AS scheduled_total/.test(sql)) {
      return [[{ scheduled_total: 0, completed: 0, pending: 0, overdue: 0, cancelled: 0 }]];
    }
    throw new Error('Consulta de cumplimiento inesperada');
  });
  assert.equal((await new CrmReportsService(zeroDb).getReport('activity-compliance', {}, 7, 'OWN')).summary.complianceRate, 0);
});

test('report options preserve inactive assigned users and empty reports return stable pagination', async () => {
  const db = fakeReportDb((sql) => {
    if (/SELECT DISTINCT u\.id_user/.test(sql)) {
      return [[{ id_user: 3, username: 'inactivo', status: 'INACTIVE' }]];
    }
    if (/SELECT COUNT\(\*\) AS total/.test(sql)) return [[{ total: 0 }]];
    if (/SELECT p\.prospect_id/.test(sql)) return [[]];
    throw new Error('Consulta inesperada');
  });
  const service = new CrmReportsService(db);
  assert.deepEqual(await service.getOptions(7, 'OWN'), { responsibleUsers: [] });
  const options = await service.getOptions(7, 'ALL');
  assert.deepEqual(options.responsibleUsers, [{ id: 3, username: 'inactivo', active: false }]);
  const empty = await service.getReport('prospects', {}, 7, 'OWN');
  assert.deepEqual(empty.rows, []);
  assert.equal(empty.pages, 1);
  await assert.rejects(service.getReport('unknown', {}, 7, 'ALL'), (error) => error.status === 400);
});

test('report endpoints require JWT and existing CRM report permissions and remain read-only', async () => {
  const originalSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = 'crm-reports-test-secret-at-least-32-bytes';
  let permissions = ['CRM_REPORTS_OWN'];
  let role = 'Recepcionista';
  let failReports = false;
  const reportsDb = genericReportDb();
  const db = {
    async query(sql, params = []) {
      if (/FROM users AS u/.test(sql)) {
        return [[{
          id_user: 7,
          username: role.toLowerCase(),
          user_status: 'ACTIVE',
          id_role: role === 'Director' ? 3 : 2,
          role,
          role_status: 'ACTIVE',
        }]];
      }
      if (/erp_role_permissions/.test(sql)) return [permissions.map((permission_code) => ({ permission_code }))];
      if (failReports && /FROM crm_prospects p/.test(sql)) throw new Error('private database detail');
      return reportsDb.query(sql, params);
    },
  };
  try {
    await withReportsServer(db, async (request) => {
      assert.equal((await request('/prospects')).status, 401);
      assert.equal((await request('/prospects', makeToken(7))).status, 200);
      permissions = [];
      assert.equal((await request('/options', makeToken(7))).status, 403);
      role = 'Director';
      permissions = ['CRM_REPORTS_ALL'];
      assert.equal((await request('/options', makeToken(7))).status, 200);
      assert.equal((await request('/prospects', makeToken(7))).status, 200);
      assert.equal((await request('/prospects', makeToken(7), 'POST')).status, 404);
      failReports = true;
      const failedReport = await request('/prospects', makeToken(7));
      assert.equal(failedReport.status, 500);
      assert.doesNotMatch(JSON.stringify(failedReport.data), /private database detail/);
    });
  } finally {
    if (originalSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = originalSecret;
  }
});

test('XLSX exports all six reports with typed cells, styles, filters, and formula-safe user text', async () => {
  const { REPORT_COLUMNS, REPORT_FILE_NAMES } = await import('../../frontend/src/pages/crmReportColumns.js');
  const { buildCrmReportWorkbook, toExcelDate } = await import('../../frontend/src/pages/crmReportExcel.js');
  const ExcelJS = require('../../frontend/node_modules/exceljs');
  const reportTypes = [
    'prospects',
    'opportunities',
    'activities',
    'conversions',
    'loss-reasons',
    'activity-compliance',
  ];
  assert.equal(REPORT_FILE_NAMES.prospects, 'MQS_Reporte_Prospectos.xlsx');
  assert.equal(REPORT_FILE_NAMES.opportunities, 'MQS_Reporte_Oportunidades.xlsx');
  assert.equal(REPORT_FILE_NAMES.activities, 'MQS_Reporte_Actividades.xlsx');
  assert.equal(REPORT_FILE_NAMES.conversions, 'MQS_Reporte_Conversiones.xlsx');
  assert.equal(REPORT_FILE_NAMES['loss-reasons'], 'MQS_Reporte_Motivos_Perdida.xlsx');
  assert.equal(REPORT_FILE_NAMES['activity-compliance'], 'MQS_Reporte_Cumplimiento.xlsx');
  const row = {
    prospect_name: '=HYPERLINK("https://example.test")',
    contact_source: 'WHATSAPP',
    status: 'CONVERTED',
    responsible_name: 'Ana Pérez',
    created_at: '2026-09-10 19:59:00',
    plan_name: 'Plan mensual',
    stage: 'WON',
    estimated_amount: '123.45',
    closed_at: '2026-09-11 02:00:00',
    subject: 'Seguimiento',
    activity_type: 'CALL',
    scheduled_at: '2026-09-10 20:00:00',
    display_status: 'COMPLETED',
    result: 'OTHER',
    result_detail: '@SUM(1,2)',
    customer_name: 'Ana Pérez',
    conversion_date: '2026-09-11 02:00:00',
    won_opportunities: 1,
    reason: '=HYPERLINK("https://example.test")',
    quantity: 42.5,
    unit: '%',
    percentage: 42.5,
    metric: '=HYPERLINK("https://example.test")',
  };
  assert.deepEqual(Object.keys(REPORT_FILE_NAMES).sort(), reportTypes.slice().sort());
  assert.equal(toExcelDate('2026-09-10 19:59:00').getTime(), Date.UTC(2026, 8, 10, 19, 59));
  assert.equal(toExcelDate('2026-01-01 02:00:00', 'utc').getTime(), Date.UTC(2025, 11, 31, 22));

  for (const reportType of reportTypes) {
    const bytes = await buildCrmReportWorkbook({
      title: reportType,
      columns: REPORT_COLUMNS[reportType],
      rows: [row, row],
      period: 'Del 01/09/2026 al 30/09/2026',
      filters: 'Responsable: Ana Pérez',
      generatedAt: new Date('2026-09-30T12:00:00Z'),
    });
    const binary = Buffer.from(bytes);
    assert.equal(binary.subarray(0, 2).toString(), 'PK');
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(binary);
    const worksheet = workbook.getWorksheet('Reporte');

    assert.equal(worksheet.getCell('A1').value, 'GIMNASIO MQS');
    assert.equal(worksheet.getCell('B1').fill.fgColor.argb, 'FF9E001B');
    assert.equal(worksheet.getCell('A2').value, reportType);
    assert.equal(worksheet.getCell('A4').value, 'Periodo');
    assert.equal(worksheet.getCell('B4').value, 'Del 01/09/2026 al 30/09/2026');
    assert.ok(worksheet.getCell('B3').value instanceof Date);
    assert.equal(worksheet.getCell('A6').value, REPORT_COLUMNS[reportType][0].label);
    assert.match(worksheet.autoFilter, /^A6:/);
    assert.equal(worksheet.views[0].state, 'frozen');
    assert.equal(worksheet.getCell('A6').font.bold, true);
    assert.equal(worksheet.getCell('A6').fill.fgColor.argb, 'FF252525');
    const formulaColumn = REPORT_COLUMNS[reportType].findIndex((column) => (
      String(column.value(row)).startsWith('=')
    ));
    assert.ok(formulaColumn >= 0);
    const formulaCell = worksheet.getCell(7, formulaColumn + 1);
    assert.equal(formulaCell.type, ExcelJS.ValueType.String);
    assert.match(formulaCell.value, /^=HYPERLINK/);
    assert.equal(formulaCell.formula, undefined);
    assert.equal(worksheet.getCell('A8').fill.fgColor.argb, 'FFF5F5F5');
    if (reportType === 'prospects') {
      assert.equal(worksheet.getCell('C7').fill.fgColor.argb, 'FFE7F3E8');
    }
  }

  const opportunities = new ExcelJS.Workbook();
  await opportunities.xlsx.load(Buffer.from(await buildCrmReportWorkbook({
    title: 'Oportunidades',
    columns: REPORT_COLUMNS.opportunities,
    rows: [row],
    period: 'Todo el periodo',
    filters: 'Sin filtros adicionales',
  })));
  const opportunitySheet = opportunities.getWorksheet('Reporte');
  assert.equal(opportunitySheet.getCell('E7').value, 123.45);
  assert.equal(opportunitySheet.getCell('E7').numFmt, '"Bs" #,##0.00');
  assert.ok(opportunitySheet.getCell('F7').value instanceof Date);

  const losses = new ExcelJS.Workbook();
  await losses.xlsx.load(Buffer.from(await buildCrmReportWorkbook({
    title: 'Motivos de pérdida',
    columns: REPORT_COLUMNS['loss-reasons'],
    rows: [row],
    period: 'Todo el periodo',
    filters: 'Sin filtros adicionales',
  })));
  assert.equal(losses.getWorksheet('Reporte').getCell('C7').value, 0.425);
  assert.equal(losses.getWorksheet('Reporte').getCell('C7').numFmt, '0.0%');

  const compliance = new ExcelJS.Workbook();
  await compliance.xlsx.load(Buffer.from(await buildCrmReportWorkbook({
    title: 'Cumplimiento de actividades',
    columns: REPORT_COLUMNS['activity-compliance'],
    rows: [row],
    period: 'Todo el periodo',
    filters: 'Sin filtros adicionales',
  })));
  assert.equal(compliance.getWorksheet('Reporte').getCell('B7').value, 0.425);
  assert.equal(compliance.getWorksheet('Reporte').getCell('B7').numFmt, '0.0%');
});
