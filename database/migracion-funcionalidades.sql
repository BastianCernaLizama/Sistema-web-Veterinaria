-- =====================================================================
-- migracion-funcionalidades.sql
-- Lleva una base creada con la versión anterior de schema.sql al estado
-- actual (roles y sesiones, pacientes, antecedentes, registros
-- preventivos, avisos y respaldo).
--
-- Es idempotente: se puede ejecutar más de una vez sin error y sin
-- duplicar nada. Todo corre en una sola transacción: si algo falla, no
-- se aplica ningún cambio.
-- =====================================================================

BEGIN;

-- =====================================================================
-- ETAPA 1 · ROLES Y SESIONES
-- =====================================================================

-- Nuevos roles. "cliente" se conserva solo para no romper filas antiguas.
ALTER TABLE usuarios
    DROP CONSTRAINT IF EXISTS usuarios_tipo_check;

ALTER TABLE usuarios
    ADD CONSTRAINT usuarios_tipo_check
    CHECK (tipo IN ('admin', 'recepcion', 'veterinario', 'cliente'));

CREATE TABLE IF NOT EXISTS sesiones (
    id          INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    token_hash  TEXT        NOT NULL UNIQUE
                            CHECK (token_hash ~ '^[0-9a-f]{64}$'),
    usuario_id  INTEGER     NOT NULL
                            REFERENCES usuarios (id)
                            ON DELETE CASCADE,
    creada_en   TIMESTAMPTZ NOT NULL DEFAULT now(),
    expira_en   TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS sesiones_usuario_idx
    ON sesiones (usuario_id);

CREATE OR REPLACE PROCEDURE sp_crud_sesiones(
    IN p_operacion CHAR(1),
    INOUT p_id INTEGER,
    IN p_token_hash TEXT,
    IN p_usuario_id INTEGER,
    INOUT p_resultado REFCURSOR
)
LANGUAGE plpgsql
AS $$
BEGIN
    CASE UPPER(p_operacion)

        WHEN 'C' THEN
            DELETE FROM sesiones
            WHERE expira_en <= now();

            INSERT INTO sesiones (token_hash, usuario_id, expira_en)
            VALUES (p_token_hash, p_usuario_id, now() + interval '8 hours')
            RETURNING id INTO p_id;

        WHEN 'L' THEN
            OPEN p_resultado FOR
                SELECT u.id, u.tipo, u.rut
                FROM sesiones s
                JOIN usuarios u
                    ON u.id = s.usuario_id
                WHERE s.token_hash = p_token_hash
                  AND s.expira_en > now();

        WHEN 'D' THEN
            DELETE FROM sesiones
            WHERE token_hash = p_token_hash;

        ELSE
            RAISE EXCEPTION 'Operación no válida: %', p_operacion;

    END CASE;
END;
$$;

COMMIT;
