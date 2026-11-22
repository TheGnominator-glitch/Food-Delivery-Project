-- Schema change 007: the pin is the only address (FR1, FR6, FR23, FR28, FR33).
-- A typed address could disagree with the pin, and turning text into a pin is unreliable for Colombian
-- addresses (and the free geocoder forbids sending personal data), so the text is removed: users keep
-- address_lat/address_lng (schema change 006) and orders keep delivery_lat/delivery_lng.
-- The typed addresses already stored are deleted with their columns; this cannot be undone.
-- Run once as C##foodie with F5 (Run Script), after 006, on every database created before this change
-- (the PC and the laptop). New databases get it from foodie_schema.sql and skip this file.
ALTER TABLE users DROP COLUMN address;
ALTER TABLE orders DROP COLUMN delivery_address;
