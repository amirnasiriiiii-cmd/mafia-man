CREATE TABLE IF NOT EXISTS mafiaman.appwrite_export_batches (
  id text PRIMARY KEY,
  project_id text NOT NULL,
  database_id text NOT NULL,
  exported_at timestamptz NOT NULL,
  manifest jsonb NOT NULL,
  imported_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS mafiaman.appwrite_export_users (
  batch_id text NOT NULL REFERENCES mafiaman.appwrite_export_batches(id) ON DELETE CASCADE,
  user_id text NOT NULL,
  payload jsonb NOT NULL,
  PRIMARY KEY(batch_id,user_id)
);

CREATE TABLE IF NOT EXISTS mafiaman.appwrite_export_tables (
  batch_id text NOT NULL REFERENCES mafiaman.appwrite_export_batches(id) ON DELETE CASCADE,
  table_id text NOT NULL,
  payload jsonb NOT NULL,
  PRIMARY KEY(batch_id,table_id)
);

CREATE TABLE IF NOT EXISTS mafiaman.appwrite_export_columns (
  batch_id text NOT NULL REFERENCES mafiaman.appwrite_export_batches(id) ON DELETE CASCADE,
  table_id text NOT NULL,
  column_id text NOT NULL,
  payload jsonb NOT NULL,
  PRIMARY KEY(batch_id,table_id,column_id),
  FOREIGN KEY(batch_id,table_id) REFERENCES mafiaman.appwrite_export_tables(batch_id,table_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS mafiaman.appwrite_export_indexes (
  batch_id text NOT NULL REFERENCES mafiaman.appwrite_export_batches(id) ON DELETE CASCADE,
  table_id text NOT NULL,
  index_id text NOT NULL,
  payload jsonb NOT NULL,
  PRIMARY KEY(batch_id,table_id,index_id),
  FOREIGN KEY(batch_id,table_id) REFERENCES mafiaman.appwrite_export_tables(batch_id,table_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS mafiaman.appwrite_export_rows (
  batch_id text NOT NULL REFERENCES mafiaman.appwrite_export_batches(id) ON DELETE CASCADE,
  table_id text NOT NULL,
  row_id text NOT NULL,
  payload jsonb NOT NULL,
  PRIMARY KEY(batch_id,table_id,row_id),
  FOREIGN KEY(batch_id,table_id) REFERENCES mafiaman.appwrite_export_tables(batch_id,table_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS mafiaman.appwrite_export_buckets (
  batch_id text NOT NULL REFERENCES mafiaman.appwrite_export_batches(id) ON DELETE CASCADE,
  bucket_id text NOT NULL,
  payload jsonb NOT NULL,
  PRIMARY KEY(batch_id,bucket_id)
);

CREATE TABLE IF NOT EXISTS mafiaman.appwrite_export_files (
  batch_id text NOT NULL,
  bucket_id text NOT NULL,
  file_id text NOT NULL,
  payload jsonb NOT NULL,
  backup_relative_path text,
  byte_size bigint NOT NULL DEFAULT 0,
  sha256 text,
  PRIMARY KEY(batch_id,bucket_id,file_id),
  FOREIGN KEY(batch_id,bucket_id) REFERENCES mafiaman.appwrite_export_buckets(batch_id,bucket_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS appwrite_export_rows_table_idx
  ON mafiaman.appwrite_export_rows(batch_id,table_id);
CREATE INDEX IF NOT EXISTS appwrite_export_users_user_idx
  ON mafiaman.appwrite_export_users(user_id);
CREATE INDEX IF NOT EXISTS appwrite_export_files_batch_idx
  ON mafiaman.appwrite_export_files(batch_id);
