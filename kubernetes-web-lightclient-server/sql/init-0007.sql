-- metadata.value was declared INTEGER in older databases; the shared auth
-- initializer stores the database-managed JWT signing key as a UUID (TEXT).
-- SQLite tolerated the mismatch through dynamic typing, Postgres did not.
-- Rebuild the table with TEXT affinity (portable to both dialects).
DROP TABLE IF EXISTS metadata_value_text;
CREATE TABLE metadata_value_text (
    type VARCHAR(100) NOT NULL,
    value TEXT NOT NULL,
    dateCreated VARCHAR(100) NOT NULL
);
INSERT INTO metadata_value_text (type, value, dateCreated)
    SELECT type, value, dateCreated FROM metadata;
DROP TABLE metadata;
ALTER TABLE metadata_value_text RENAME TO metadata;
