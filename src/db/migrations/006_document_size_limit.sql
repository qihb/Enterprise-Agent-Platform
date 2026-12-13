ALTER TABLE eap.documents DROP CONSTRAINT documents_size_bytes_check;
ALTER TABLE eap.documents ADD CONSTRAINT documents_size_bytes_check CHECK (size_bytes BETWEEN 5 AND 104857600);
