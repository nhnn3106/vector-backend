-- fresh-db-bootstrap: Flyway runs before Hibernate (ddl-auto=update), but V2+
-- alter/reference tables that only Hibernate creates. On an empty database,
-- create the minimal shape V1–V13 rely on; Hibernate adds the remaining
-- columns afterwards. Columns that later migrations ADD (loyalty_voucher_*,
-- tracking_token, fee_policy_id, pickup_progress) must not appear here.
--
-- Existing databases were baselined at version 0, so Flyway treats this file
-- as already covered by the baseline and never runs it there.

CREATE TABLE IF NOT EXISTS orders (
    id uuid PRIMARY KEY,
    status varchar(255)
);

CREATE TABLE IF NOT EXISTS shipment_units (
    id uuid PRIMARY KEY,
    status varchar(255) NOT NULL
);
