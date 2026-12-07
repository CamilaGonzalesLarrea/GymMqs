USE gym_mqs;

-- CRM GIMNASIO MQS
-- Implementación de la base de datos
-- Proyecto Final - Management Information System


-- 1. PROSPECTOS

CREATE TABLE crm_prospects (
    prospect_id INT NOT NULL AUTO_INCREMENT,
    first_name VARCHAR(50) NOT NULL,
    last_name VARCHAR(50) NOT NULL,
    phone VARCHAR(20) NOT NULL,
    email VARCHAR(100) DEFAULT NULL,

    contact_source ENUM(
        'IN_PERSON',
        'PHONE',
        'WHATSAPP',
        'SOCIAL_MEDIA',
        'REFERRAL',
        'OTHER'
    ) NOT NULL,

    interested_plan_id INT DEFAULT NULL,

    status ENUM(
        'NEW',
        'IN_PROGRESS',
        'CONVERTED',
        'DISCARDED'
    ) NOT NULL DEFAULT 'NEW',

    assigned_user_id INT NOT NULL,
    customer_id INT DEFAULT NULL,
    notes TEXT,
    discard_reason TEXT,

    created_at DATETIME NOT NULL
        DEFAULT CURRENT_TIMESTAMP,

    updated_at DATETIME NOT NULL
        DEFAULT CURRENT_TIMESTAMP
        ON UPDATE CURRENT_TIMESTAMP,

    PRIMARY KEY (prospect_id),

    UNIQUE KEY uq_crm_prospect_phone (phone),
    UNIQUE KEY uq_crm_prospect_email (email),
    UNIQUE KEY uq_crm_prospect_customer (customer_id),

    INDEX idx_crm_prospect_name (last_name, first_name),
    INDEX idx_crm_prospect_status (status),
    INDEX idx_crm_prospect_plan (interested_plan_id),
    INDEX idx_crm_prospect_responsible (assigned_user_id),
    INDEX idx_crm_prospect_created (created_at),

    CONSTRAINT fk_crm_prospect_plan
        FOREIGN KEY (interested_plan_id)
        REFERENCES membership_plans(id_plan),

    CONSTRAINT fk_crm_prospect_user
        FOREIGN KEY (assigned_user_id)
        REFERENCES users(id_user),

    CONSTRAINT fk_crm_prospect_customer
        FOREIGN KEY (customer_id)
        REFERENCES customers(id_customer),

    CONSTRAINT chk_crm_prospect_discard
        CHECK (
            status <> 'DISCARDED'
            OR (
                discard_reason IS NOT NULL
                AND CHAR_LENGTH(TRIM(discard_reason)) > 0
            )
        )

) ENGINE=InnoDB
DEFAULT CHARSET=utf8mb4;


-- 2. OPORTUNIDADES COMERCIALES

CREATE TABLE crm_opportunities (
    opportunity_id INT NOT NULL AUTO_INCREMENT,
    prospect_id INT NOT NULL,
    plan_id INT NOT NULL,
    assigned_user_id INT NOT NULL,

    stage ENUM(
        'NEW',
        'CONTACTED',
        'VISIT_SCHEDULED',
        'ENROLLMENT_PENDING',
        'WON',
        'LOST'
    ) NOT NULL DEFAULT 'NEW',

    estimated_amount DECIMAL(10,2) NOT NULL DEFAULT 0.00,

    membership_id INT DEFAULT NULL,
    notes TEXT,
    loss_reason TEXT,

    created_at DATETIME NOT NULL
        DEFAULT CURRENT_TIMESTAMP,

    updated_at DATETIME NOT NULL
        DEFAULT CURRENT_TIMESTAMP
        ON UPDATE CURRENT_TIMESTAMP,

    closed_at DATETIME DEFAULT NULL,

    PRIMARY KEY (opportunity_id),

    UNIQUE KEY uq_crm_opportunity_membership (membership_id),

    UNIQUE KEY uq_crm_opportunity_prospect (
        opportunity_id,
        prospect_id
    ),

    INDEX idx_crm_opportunity_prospect (prospect_id),
    INDEX idx_crm_opportunity_plan (plan_id),
    INDEX idx_crm_opportunity_stage (stage),
    INDEX idx_crm_opportunity_user (assigned_user_id),
    INDEX idx_crm_opportunity_created (created_at),
    INDEX idx_crm_opportunity_closed (closed_at),

    CONSTRAINT fk_crm_opportunity_prospect
        FOREIGN KEY (prospect_id)
        REFERENCES crm_prospects(prospect_id),

    CONSTRAINT fk_crm_opportunity_plan
        FOREIGN KEY (plan_id)
        REFERENCES membership_plans(id_plan),

    CONSTRAINT fk_crm_opportunity_user
        FOREIGN KEY (assigned_user_id)
        REFERENCES users(id_user),

    CONSTRAINT fk_crm_opportunity_membership
        FOREIGN KEY (membership_id)
        REFERENCES memberships(id_membership),

    CONSTRAINT chk_crm_opportunity_amount
        CHECK (estimated_amount >= 0),

    CONSTRAINT chk_crm_opportunity_loss
        CHECK (
            stage <> 'LOST'
            OR (
                loss_reason IS NOT NULL
                AND CHAR_LENGTH(TRIM(loss_reason)) > 0
            )
        ),

    CONSTRAINT chk_crm_opportunity_close
        CHECK (
            (
                stage IN ('WON', 'LOST')
                AND closed_at IS NOT NULL
            )
            OR
            (
                stage NOT IN ('WON', 'LOST')
                AND closed_at IS NULL
            )
        )

) ENGINE=InnoDB
DEFAULT CHARSET=utf8mb4;


-- 3. HISTORIAL DE OPORTUNIDADES

CREATE TABLE crm_opportunity_history (
    history_id INT NOT NULL AUTO_INCREMENT,
    opportunity_id INT NOT NULL,

    previous_stage ENUM(
        'NEW',
        'CONTACTED',
        'VISIT_SCHEDULED',
        'ENROLLMENT_PENDING',
        'WON',
        'LOST'
    ) DEFAULT NULL,

    new_stage ENUM(
        'NEW',
        'CONTACTED',
        'VISIT_SCHEDULED',
        'ENROLLMENT_PENDING',
        'WON',
        'LOST'
    ) NOT NULL,

    changed_by INT NOT NULL,

    changed_at DATETIME NOT NULL
        DEFAULT CURRENT_TIMESTAMP,

    change_reason TEXT,

    PRIMARY KEY (history_id),

    INDEX idx_crm_opp_history_date (
        opportunity_id,
        changed_at
    ),

    INDEX idx_crm_opp_history_user (changed_by),

    CONSTRAINT fk_crm_opp_history_opportunity
        FOREIGN KEY (opportunity_id)
        REFERENCES crm_opportunities(opportunity_id),

    CONSTRAINT fk_crm_opp_history_user
        FOREIGN KEY (changed_by)
        REFERENCES users(id_user)

) ENGINE=InnoDB
DEFAULT CHARSET=utf8mb4;


-- 4. AGENDA DE ACTIVIDADES COMERCIALES

CREATE TABLE crm_activities (
    activity_id INT NOT NULL AUTO_INCREMENT,
    prospect_id INT NOT NULL,
    opportunity_id INT DEFAULT NULL,

    activity_type ENUM(
        'CALL',
        'VISIT',
        'MESSAGE',
        'TASK'
    ) NOT NULL,

    scheduled_at DATETIME NOT NULL,
    assigned_user_id INT NOT NULL,

    status ENUM(
        'PENDING',
        'COMPLETED',
        'CANCELLED'
    ) NOT NULL DEFAULT 'PENDING',

    result TEXT,
    completed_at DATETIME DEFAULT NULL,
    notes TEXT,

    previous_activity_id INT DEFAULT NULL,

    created_at DATETIME NOT NULL
        DEFAULT CURRENT_TIMESTAMP,

    updated_at DATETIME NOT NULL
        DEFAULT CURRENT_TIMESTAMP
        ON UPDATE CURRENT_TIMESTAMP,

    PRIMARY KEY (activity_id),

    INDEX idx_crm_activity_prospect (prospect_id),
    INDEX idx_crm_activity_opportunity (opportunity_id),

    INDEX idx_crm_activity_agenda (
        status,
        scheduled_at
    ),

    INDEX idx_crm_activity_responsible (
        assigned_user_id,
        scheduled_at
    ),

    CONSTRAINT fk_crm_activity_prospect
        FOREIGN KEY (prospect_id)
        REFERENCES crm_prospects(prospect_id),

    CONSTRAINT fk_crm_activity_opportunity
        FOREIGN KEY (opportunity_id, prospect_id)
        REFERENCES crm_opportunities(
            opportunity_id,
            prospect_id
        ),

    CONSTRAINT fk_crm_activity_user
        FOREIGN KEY (assigned_user_id)
        REFERENCES users(id_user),

    CONSTRAINT fk_crm_activity_previous
        FOREIGN KEY (previous_activity_id)
        REFERENCES crm_activities(activity_id),

    CONSTRAINT chk_crm_activity_completed
        CHECK (
            (
                status = 'COMPLETED'
                AND completed_at IS NOT NULL
                AND result IS NOT NULL
                AND CHAR_LENGTH(TRIM(result)) > 0
            )
            OR
            (
                status <> 'COMPLETED'
                AND completed_at IS NULL
            )
        )

) ENGINE=InnoDB
DEFAULT CHARSET=utf8mb4;


-- 5. HISTORIAL DE ACTIVIDADES

CREATE TABLE crm_activity_history (
    activity_history_id INT NOT NULL AUTO_INCREMENT,
    activity_id INT NOT NULL,

    action_type ENUM(
        'CREATED',
        'RESCHEDULED',
        'CANCELLED',
        'UPDATED',
        'COMPLETED'
    ) NOT NULL,

    previous_date DATETIME DEFAULT NULL,
    new_date DATETIME DEFAULT NULL,
    reason TEXT,
    changed_by INT NOT NULL,

    changed_at DATETIME NOT NULL
        DEFAULT CURRENT_TIMESTAMP,

    PRIMARY KEY (activity_history_id),

    INDEX idx_crm_activity_history_date (
        activity_id,
        changed_at
    ),

    INDEX idx_crm_activity_history_user (changed_by),

    CONSTRAINT fk_crm_activity_history_activity
        FOREIGN KEY (activity_id)
        REFERENCES crm_activities(activity_id),

    CONSTRAINT fk_crm_activity_history_user
        FOREIGN KEY (changed_by)
        REFERENCES users(id_user)

) ENGINE=InnoDB
DEFAULT CHARSET=utf8mb4;