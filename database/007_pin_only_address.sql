-- Schema change 007: the pin is the only address (FR1, FR6, FR23, FR28, FR33).
-- A typed address could disagree with the pin, and turning text into a pin is unreliable for Colombian addresses (and the free geocoder forbids sending personal data), so the text is removed: users keep address_lat/address_lng and orders keep delivery_lat/delivery_lng.
ALTER TABLE users DROP COLUMN address;
ALTER TABLE orders DROP COLUMN delivery_address;