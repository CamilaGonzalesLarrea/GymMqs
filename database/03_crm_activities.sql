USE gym_mqs;

START TRANSACTION;

ALTER TABLE crm_activities
    MODIFY COLUMN activity_type ENUM(
        'CALL',
        'VISIT',
        'MESSAGE',
        'TASK',
        'WHATSAPP',
        'EMAIL',
        'GYM_VISIT',
        'FOLLOW_UP',
        'OTHER'
    ) NOT NULL,
    ADD COLUMN subject VARCHAR(255) DEFAULT NULL AFTER opportunity_id,
    ADD COLUMN completed_by INT DEFAULT NULL AFTER completed_at,
    ADD COLUMN result_detail TEXT DEFAULT NULL AFTER result,
    ADD COLUMN cancellation_reason TEXT DEFAULT NULL AFTER notes,
    ADD INDEX idx_crm_activity_subject (subject);

ALTER TABLE crm_activities
    ADD CONSTRAINT fk_crm_activity_completed_by
        FOREIGN KEY (completed_by) REFERENCES users(id_user);

ALTER TABLE crm_activity_history
    ADD COLUMN previous_status VARCHAR(20) DEFAULT NULL AFTER new_date,
    ADD COLUMN new_status VARCHAR(20) DEFAULT NULL AFTER previous_status,
    ADD COLUMN previous_assigned_user_id INT DEFAULT NULL AFTER new_status,
    ADD COLUMN new_assigned_user_id INT DEFAULT NULL AFTER previous_assigned_user_id,
    ADD COLUMN previous_subject VARCHAR(255) DEFAULT NULL AFTER new_assigned_user_id,
    ADD COLUMN new_subject VARCHAR(255) DEFAULT NULL AFTER previous_subject,
    ADD COLUMN previous_result TEXT DEFAULT NULL AFTER new_subject,
    ADD COLUMN new_result TEXT DEFAULT NULL AFTER previous_result,
    ADD COLUMN follow_up_activity_id INT DEFAULT NULL AFTER new_result,
    ADD INDEX idx_crm_activity_history_follow_up (follow_up_activity_id);

ALTER TABLE crm_activity_history
    ADD CONSTRAINT fk_crm_activity_history_follow_up
        FOREIGN KEY (follow_up_activity_id) REFERENCES crm_activities(activity_id);

COMMIT;
