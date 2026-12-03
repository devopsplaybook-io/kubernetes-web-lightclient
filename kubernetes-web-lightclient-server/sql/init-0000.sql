CREATE TABLE IF NOT EXISTS metadata (
    type VARCHAR(100) NOT NULL,
    -- TEXT, not INTEGER: the shared auth initializer stores the
    -- database-managed JWT signing key (a UUID) in metadata.value.
    value TEXT  NOT NULL,
    dateCreated VARCHAR(100) NOT NULL
)