-- Schema change 006: the address gets its point on the map (FR1, FR6, FR28).
-- Signup and the Account page save the address text together with a pin, and Checkout starts there.
-- Both stay empty for accounts created before this change, until the user sets the pin on the Account page.
-- Run once as C##foodie with F5 (Run Script) on every database created before this change (the PC and
-- the laptop). New databases get it from foodie_schema.sql and skip this file.
ALTER TABLE users ADD (
    address_lat NUMBER(9,6),
    address_lng NUMBER(9,6),
    CONSTRAINT users_address_point_check CHECK (
        (address_lat IS NULL AND address_lng IS NULL)
        OR (address_lat BETWEEN -90 AND 90 AND address_lng BETWEEN -180 AND 180))
);
