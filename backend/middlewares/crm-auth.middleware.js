'use strict';

const CRM_PERMISSIONS = Object.freeze({
  PROSPECTS_READ: 'CRM_PROSPECTS_READ',
  PROSPECTS_WRITE: 'CRM_PROSPECTS_WRITE',
  PROSPECTS_CONVERT: 'CRM_PROSPECTS_CONVERT',

  OPPORTUNITIES_READ: 'CRM_OPPORTUNITIES_READ',
  OPPORTUNITIES_WRITE: 'CRM_OPPORTUNITIES_WRITE',

  ACTIVITIES_READ: 'CRM_ACTIVITIES_READ',
  ACTIVITIES_WRITE: 'CRM_ACTIVITIES_WRITE',

  REPORTS_OWN: 'CRM_REPORTS_OWN',
  REPORTS_ALL: 'CRM_REPORTS_ALL',
});

function createCrmPermissionMiddleware(db) {
  if (!db || typeof db.query !== 'function') {
    throw new TypeError('Se requiere una conexión MySQL');
  }

  const validCodes = new Set(
    Object.values(CRM_PERMISSIONS)
  );

  return function requireCrmPermission(...requiredCodes) {

    if (
      !requiredCodes.length ||
      requiredCodes.some(code => !validCodes.has(code))
    ) {
      throw new TypeError('Permiso CRM inválido');
    }

    return async function checkCrmPermission(req, res, next) {

      delete req.crmAccess;

      // La identidad debe haber sido verificada previamente.
      if (
        req.auth?.verified !== true ||
        !Number.isSafeInteger(req.auth.id_user) ||
        !Number.isSafeInteger(req.auth.id_role)
      ) {
        return res.status(401).json({
          message: 'Debes iniciar sesión nuevamente',
          statusCode: 401,
        });
      }

      try {

        // Consultar los permisos actuales del usuario en MySQL.
        const [rows] = await db.query(
          `SELECT rp.permission_code
           FROM users u

           JOIN roles r
             ON r.id_role = u.id_role

           JOIN erp_role_permissions rp
             ON rp.id_role = r.id_role

           JOIN erp_permissions p
             ON p.permission_code = rp.permission_code

           WHERE u.id_user = ?
             AND r.id_role = ?
             AND u.status = 'ACTIVE'
             AND r.status = 'ACTIVE'
             AND p.module_name = 'CRM'`,

          [req.auth.id_user, req.auth.id_role]
        );

        const permissions = rows.map(
          row => row.permission_code
        );

        const authorized = requiredCodes.some(
          code => permissions.includes(code)
        );

        if (!authorized) {
          return res.status(403).json({
            message: 'No tienes permiso para esta operación del CRM',
            statusCode: 403,
          });
        }

        // Guardar los permisos verificados para el controlador.
        req.crmAccess = {
          permissions,

          reportScope: permissions.includes(
            CRM_PERMISSIONS.REPORTS_ALL
          )
            ? 'ALL'
            : 'OWN',
        };

        return next();

      } catch (error) {
        return next(error);
      }
    };
  };
}

module.exports = {
  CRM_PERMISSIONS,
  createCrmPermissionMiddleware,
};