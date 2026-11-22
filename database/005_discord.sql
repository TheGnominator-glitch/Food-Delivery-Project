-- Schema change 005: notifications move from email to Discord (FR4, FR24, FR27, FR34-FR36, NFR8, NFR9).
--   users: the opt-in is renamed notify_opt_in, and the linked Discord account is stored (its ID, and
--          its username to show on the Account page); both stay empty until the user connects
--   notification_queue: when the last attempt was and why it failed (NFR8), and a 'cancelled' status
--          for messages of users who opted out before they were sent (NFR9)
-- Run once as C##foodie with F5 (Run Script) on every database created before this change (the PC and
-- the laptop). New databases get all of this from foodie_schema.sql and skip this file.
ALTER TABLE users RENAME COLUMN email_opt_in TO notify_opt_in;
ALTER TABLE users ADD (discord_user_id VARCHAR2(20), discord_username VARCHAR2(100));

ALTER TABLE notification_queue ADD (last_attempt_at DATE, last_error VARCHAR2(400));

-- The old status rule was written without a name, so Oracle named it itself: find it and replace it
BEGIN
  FOR c IN (SELECT constraint_name FROM user_constraints
            WHERE table_name = 'NOTIFICATION_QUEUE' AND constraint_type = 'C'
              AND UPPER(search_condition_vc) LIKE 'STATUS IN%') LOOP
    EXECUTE IMMEDIATE 'ALTER TABLE notification_queue DROP CONSTRAINT ' || c.constraint_name;
  END LOOP;
END;
/
ALTER TABLE notification_queue ADD CONSTRAINT notification_queue_status_check
    CHECK (status IN ('pending','sent','failed','cancelled'));
