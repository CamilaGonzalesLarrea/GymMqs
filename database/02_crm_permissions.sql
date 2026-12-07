USE gym_mqs;

-- Ampliar los módulos permitidos sin eliminar los existentes.
ALTER TABLE erp_permissions
MODIFY COLUMN module_name ENUM(
    'MARKETING',
    'FINANCE',
    'DIRECTION',
    'SYSTEM',
    'CRM'
) NOT NULL;

START TRANSACTION;

-- Registrar los permisos del CRM.
INSERT INTO erp_permissions
    (permission_code, module_name, description)
VALUES
    ('CRM_PROSPECTS_READ', 'CRM', 'Consultar prospectos'),
    ('CRM_PROSPECTS_WRITE', 'CRM', 'Registrar y modificar prospectos'),
    ('CRM_PROSPECTS_CONVERT', 'CRM', 'Vincular prospectos con clientes'),
    ('CRM_OPPORTUNITIES_READ', 'CRM', 'Consultar oportunidades'),
    ('CRM_OPPORTUNITIES_WRITE', 'CRM', 'Gestionar oportunidades comerciales'),
    ('CRM_ACTIVITIES_READ', 'CRM', 'Consultar actividades comerciales'),
    ('CRM_ACTIVITIES_WRITE', 'CRM', 'Gestionar actividades comerciales'),
    ('CRM_REPORTS_OWN', 'CRM', 'Consultar indicadores propios'),
    ('CRM_REPORTS_ALL', 'CRM', 'Consultar indicadores generales');


-- =====================================================
-- ADMINISTRADOR
-- =====================================================

INSERT INTO erp_role_permissions (id_role, permission_code)
SELECT r.id_role, p.permission_code
FROM roles r
CROSS JOIN erp_permissions p
WHERE r.name = 'Administrador'
  AND r.status = 'ACTIVE'
  AND p.module_name = 'CRM';


-- =====================================================
-- RECEPCIONISTA
-- =====================================================

INSERT INTO erp_role_permissions (id_role, permission_code)
SELECT r.id_role, p.permission_code
FROM roles r
CROSS JOIN erp_permissions p
WHERE r.name = 'Recepcionista'
  AND r.status = 'ACTIVE'
  AND p.permission_code IN (
      'CRM_PROSPECTS_READ',
      'CRM_PROSPECTS_WRITE',
      'CRM_PROSPECTS_CONVERT',
      'CRM_OPPORTUNITIES_READ',
      'CRM_OPPORTUNITIES_WRITE',
      'CRM_ACTIVITIES_READ',
      'CRM_ACTIVITIES_WRITE',
      'CRM_REPORTS_OWN'
  );


-- =====================================================
-- DIRECTOR: SOLO LECTURA
-- =====================================================

INSERT INTO erp_role_permissions (id_role, permission_code)
SELECT r.id_role, p.permission_code
FROM roles r
CROSS JOIN erp_permissions p
WHERE r.name = 'Director'
  AND r.status = 'ACTIVE'
  AND p.permission_code IN (
      'CRM_PROSPECTS_READ',
      'CRM_OPPORTUNITIES_READ',
      'CRM_ACTIVITIES_READ',
      'CRM_REPORTS_OWN',
      'CRM_REPORTS_ALL'
  );

-- Entrenador no recibe permisos CRM.

COMMIT;