-- =====================================================================
-- migracion-perfiles.sql
-- Pasa una base con los roles antiguos (admin, recepcion, veterinario,
-- cliente) a los tres perfiles actuales: admin, veterinario y dueno.
--
-- Requisito: la base ya tiene aplicada migracion-funcionalidades.sql
-- (o fue creada con un schema.sql que ya incluía sesiones, antecedentes,
-- registros preventivos, avisos y respaldo).
--
-- Es idempotente: se puede ejecutar más de una vez sin error y sin
-- duplicar nada. Todo corre en una sola transacción: si algo falla, no
-- se aplica ningún cambio.
--
-- Qué hace con los datos:
--   1. Los usuarios 'recepcion' pasan a 'admin' (conservan su autoría).
--   2. Los usuarios 'cliente' se eliminan (no tienen dueño asociado).
--   3. Cada usuario 'veterinario' sin vínculo recibe un registro nuevo en
--      veterinarios ("Veterinario <RUT>", especialidad "General").
--   4. Cada veterinario y cada dueño sin cuenta recibe una con RUT
--      PROVISORIO (70000000 + id / 80000000 + id, con dígito verificador
--      correcto), rut_provisorio = true y contraseña "Provisoria123"
--      (en texto plano; el login la convierte a hash en el primer ingreso).
--   5. Recién entonces se aplican los CHECK de tipo y de vínculo.
-- =====================================================================

BEGIN;

-- =====================================================================
-- ETAPA 1 · PERFILES EN LA TABLA USUARIOS
-- =====================================================================

-- ---------------------------------------------------------------------
-- Función auxiliar: dígito verificador del RUT (módulo 11)
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION rut_digito_verificador(p_numero INTEGER)
RETURNS TEXT
LANGUAGE plpgsql
IMMUTABLE
STRICT
AS $$
DECLARE
    v_numero INTEGER := p_numero;
    v_suma   INTEGER := 0;
    v_factor INTEGER := 2;
    v_resto  INTEGER;
BEGIN
    WHILE v_numero > 0 LOOP
        v_suma := v_suma + (v_numero % 10) * v_factor;
        v_numero := v_numero / 10;
        v_factor := CASE WHEN v_factor = 7 THEN 2 ELSE v_factor + 1 END;
    END LOOP;

    v_resto := 11 - (v_suma % 11);

    RETURN CASE v_resto
               WHEN 11 THEN '0'
               WHEN 10 THEN 'K'
               ELSE v_resto::TEXT
           END;
END;
$$;

-- ---------------------------------------------------------------------
-- Columnas nuevas y sus claves
-- ---------------------------------------------------------------------
ALTER TABLE usuarios
    ADD COLUMN IF NOT EXISTS dueno_id INTEGER,
    ADD COLUMN IF NOT EXISTS veterinario_id INTEGER,
    ADD COLUMN IF NOT EXISTS rut_provisorio BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE usuarios
    DROP CONSTRAINT IF EXISTS usuarios_dueno_id_fkey,
    DROP CONSTRAINT IF EXISTS usuarios_dueno_id_key,
    DROP CONSTRAINT IF EXISTS usuarios_veterinario_id_fkey,
    DROP CONSTRAINT IF EXISTS usuarios_veterinario_id_key;

ALTER TABLE usuarios
    ADD CONSTRAINT usuarios_dueno_id_key UNIQUE (dueno_id),
    ADD CONSTRAINT usuarios_dueno_id_fkey
        FOREIGN KEY (dueno_id) REFERENCES duenos (id) ON DELETE RESTRICT,
    ADD CONSTRAINT usuarios_veterinario_id_key UNIQUE (veterinario_id),
    ADD CONSTRAINT usuarios_veterinario_id_fkey
        FOREIGN KEY (veterinario_id) REFERENCES veterinarios (id)
        ON DELETE RESTRICT;

-- Los CHECK de tipo y de vínculo se quitan mientras se migran los datos
-- y se vuelven a poner al final (paso 5).
ALTER TABLE usuarios
    DROP CONSTRAINT IF EXISTS usuarios_tipo_check,
    DROP CONSTRAINT IF EXISTS usuarios_vinculo_check;

-- ---------------------------------------------------------------------
-- 1. Recepción pasa a admin
-- ---------------------------------------------------------------------
UPDATE usuarios
SET tipo = 'admin'
WHERE tipo = 'recepcion';

-- ---------------------------------------------------------------------
-- 2. Se eliminan los clientes (sus sesiones se borran en cascada)
-- ---------------------------------------------------------------------
DELETE FROM usuarios
WHERE tipo = 'cliente';

-- ---------------------------------------------------------------------
-- 3. Usuarios veterinario sin vínculo: se les crea su veterinario
-- ---------------------------------------------------------------------
DO $$
DECLARE
    v_usuario RECORD;
    v_veterinario_id INTEGER;
BEGIN
    FOR v_usuario IN
        SELECT id, rut
        FROM usuarios
        WHERE tipo = 'veterinario'
          AND veterinario_id IS NULL
        ORDER BY id
    LOOP
        INSERT INTO veterinarios (nombre, especialidad)
        VALUES ('Veterinario ' || v_usuario.rut, 'General')
        RETURNING id INTO v_veterinario_id;

        UPDATE usuarios
        SET veterinario_id = v_veterinario_id
        WHERE id = v_usuario.id;
    END LOOP;
END;
$$;

-- ---------------------------------------------------------------------
-- 4. Veterinarios y dueños sin cuenta: cuenta con RUT provisorio
-- ---------------------------------------------------------------------
INSERT INTO usuarios (tipo, rut, password_hash, veterinario_id, rut_provisorio)
SELECT 'veterinario',
       (70000000 + v.id)::TEXT || '-' || rut_digito_verificador(70000000 + v.id),
       'Provisoria123',
       v.id,
       true
FROM veterinarios v
WHERE NOT EXISTS (
    SELECT 1
    FROM usuarios u
    WHERE u.veterinario_id = v.id
)
ORDER BY v.id;

INSERT INTO usuarios (tipo, rut, password_hash, dueno_id, rut_provisorio)
SELECT 'dueno',
       (80000000 + d.id)::TEXT || '-' || rut_digito_verificador(80000000 + d.id),
       'Provisoria123',
       d.id,
       true
FROM duenos d
WHERE NOT EXISTS (
    SELECT 1
    FROM usuarios u
    WHERE u.dueno_id = d.id
)
ORDER BY d.id;

-- ---------------------------------------------------------------------
-- 5. CHECK de tipo y de coherencia del vínculo
-- ---------------------------------------------------------------------
ALTER TABLE usuarios
    ADD CONSTRAINT usuarios_tipo_check
    CHECK (tipo IN ('admin', 'veterinario', 'dueno'));

ALTER TABLE usuarios
    ADD CONSTRAINT usuarios_vinculo_check
    CHECK ((tipo = 'dueno'
            AND dueno_id IS NOT NULL AND veterinario_id IS NULL)
        OR (tipo = 'veterinario'
            AND veterinario_id IS NOT NULL AND dueno_id IS NULL)
        OR (tipo = 'admin'
            AND dueno_id IS NULL AND veterinario_id IS NULL));

-- ---------------------------------------------------------------------
-- Respaldo versión 2 y restauración con usuarios vinculados
-- ---------------------------------------------------------------------
CREATE OR REPLACE PROCEDURE sp_respaldo(
    INOUT p_datos JSONB
)
LANGUAGE plpgsql
AS $$
BEGIN
    p_datos := jsonb_build_object(
        'version', 2,
        'generado_en', now(),
        'duenos', COALESCE((SELECT jsonb_agg(to_jsonb(t) ORDER BY t.id)
                         FROM duenos t), '[]'::jsonb),
        'veterinarios', COALESCE((SELECT jsonb_agg(to_jsonb(t) ORDER BY t.id)
                         FROM veterinarios t), '[]'::jsonb),
        'mascotas', COALESCE((SELECT jsonb_agg(to_jsonb(t) ORDER BY t.id)
                         FROM mascotas t), '[]'::jsonb),
        'citas', COALESCE((SELECT jsonb_agg(to_jsonb(t) ORDER BY t.id)
                         FROM citas t), '[]'::jsonb),
        'usuarios', COALESCE((SELECT jsonb_agg(to_jsonb(t) ORDER BY t.id)
                         FROM usuarios t), '[]'::jsonb),
        'antecedentes', COALESCE((SELECT jsonb_agg(to_jsonb(t) ORDER BY t.id)
                         FROM antecedentes t), '[]'::jsonb),
        'registros_preventivos', COALESCE((SELECT jsonb_agg(to_jsonb(t) ORDER BY t.id)
                         FROM registros_preventivos t), '[]'::jsonb),
        'avisos', COALESCE((SELECT jsonb_agg(to_jsonb(t) ORDER BY t.id)
                         FROM avisos t), '[]'::jsonb)
    );
END;
$$;

-- Reemplaza TODOS los datos por los del respaldo. Corre dentro de la
-- transacción de quien lo llama: ante cualquier error no queda nada a
-- medias. Conserva los id, reajusta las secuencias y borra las
-- sesiones. Devuelve en p_resumen cuántas filas restauró por tabla.

CREATE OR REPLACE PROCEDURE sp_restaurar(
    IN p_datos JSONB,
    INOUT p_resumen JSONB
)
LANGUAGE plpgsql
AS $$
DECLARE
    v_tabla TEXT;
    v_filas INTEGER;
BEGIN
    -- 1. Validar la estructura.
    IF jsonb_typeof(p_datos) IS DISTINCT FROM 'object' THEN
        RAISE EXCEPTION 'El archivo no es un respaldo compatible.'
            USING ERRCODE = 'check_violation';
    END IF;

    IF (p_datos ->> 'version') = '1' THEN
        RAISE EXCEPTION 'El respaldo es del formato 1 (anterior a los perfiles admin, veterinario y dueño) y no se puede restaurar. Genera un respaldo nuevo.'
            USING ERRCODE = 'check_violation';
    END IF;

    IF (p_datos ->> 'version') IS DISTINCT FROM '2' THEN
        RAISE EXCEPTION 'El archivo no es un respaldo compatible.'
            USING ERRCODE = 'check_violation';
    END IF;

    FOREACH v_tabla IN ARRAY ARRAY['usuarios', 'duenos', 'veterinarios', 'mascotas', 'citas', 'antecedentes', 'registros_preventivos', 'avisos'] LOOP
        IF jsonb_typeof(p_datos -> v_tabla) IS DISTINCT FROM 'array' THEN
            RAISE EXCEPTION 'El respaldo no tiene la estructura esperada (falta la tabla %).', v_tabla
                USING ERRCODE = 'check_violation';
        END IF;
    END LOOP;

    -- Sin un administrador nadie podría volver a entrar.
    IF NOT EXISTS (
        SELECT 1
        FROM jsonb_array_elements(p_datos -> 'usuarios') u
        WHERE u ->> 'tipo' = 'admin'
    ) THEN
        RAISE EXCEPTION 'El respaldo no tiene ningún usuario administrador.'
            USING ERRCODE = 'check_violation';
    END IF;

    -- 2. Vaciar las tablas (y las sesiones).
    TRUNCATE avisos, registros_preventivos, antecedentes, sesiones, citas,
             mascotas, duenos, veterinarios, usuarios
        RESTART IDENTITY;

    -- 3. Insertar respetando las claves foráneas y conservando los id.
    --    usuarios va después de duenos y veterinarios (dueno_id y
    --    veterinario_id apuntan a ellas).
    p_resumen := '{}'::jsonb;

    INSERT INTO duenos (id, nombre, telefono, correo, creado_en, acepta_avisos)
    OVERRIDING SYSTEM VALUE
    SELECT id, nombre, telefono, correo, creado_en, acepta_avisos
    FROM jsonb_populate_recordset(NULL::duenos, p_datos -> 'duenos');
    GET DIAGNOSTICS v_filas = ROW_COUNT;
    p_resumen := p_resumen || jsonb_build_object('duenos', v_filas);

    INSERT INTO veterinarios (id, nombre, especialidad)
    OVERRIDING SYSTEM VALUE
    SELECT id, nombre, especialidad
    FROM jsonb_populate_recordset(NULL::veterinarios, p_datos -> 'veterinarios');
    GET DIAGNOSTICS v_filas = ROW_COUNT;
    p_resumen := p_resumen || jsonb_build_object('veterinarios', v_filas);

    INSERT INTO usuarios (id, tipo, rut, password_hash, creado_en,
                          dueno_id, veterinario_id, rut_provisorio)
    OVERRIDING SYSTEM VALUE
    SELECT id, tipo, rut, password_hash, creado_en,
           dueno_id, veterinario_id, COALESCE(rut_provisorio, false)
    FROM jsonb_populate_recordset(NULL::usuarios, p_datos -> 'usuarios');
    GET DIAGNOSTICS v_filas = ROW_COUNT;
    p_resumen := p_resumen || jsonb_build_object('usuarios', v_filas);

    INSERT INTO mascotas (id, dueno_id, nombre, especie, raza, fecha_nacimiento, creado_en)
    OVERRIDING SYSTEM VALUE
    SELECT id, dueno_id, nombre, especie, raza, fecha_nacimiento, creado_en
    FROM jsonb_populate_recordset(NULL::mascotas, p_datos -> 'mascotas');
    GET DIAGNOSTICS v_filas = ROW_COUNT;
    p_resumen := p_resumen || jsonb_build_object('mascotas', v_filas);

    INSERT INTO citas (id, mascota_id, veterinario_id, fecha_hora, duracion_minutos, motivo, estado, creada_en, actualizada_en)
    OVERRIDING SYSTEM VALUE
    SELECT id, mascota_id, veterinario_id, fecha_hora, duracion_minutos, motivo, estado, creada_en, actualizada_en
    FROM jsonb_populate_recordset(NULL::citas, p_datos -> 'citas');
    GET DIAGNOSTICS v_filas = ROW_COUNT;
    p_resumen := p_resumen || jsonb_build_object('citas', v_filas);

    INSERT INTO antecedentes (id, mascota_id, autor_id, nota, creado_en)
    OVERRIDING SYSTEM VALUE
    SELECT id, mascota_id, autor_id, nota, creado_en
    FROM jsonb_populate_recordset(NULL::antecedentes, p_datos -> 'antecedentes');
    GET DIAGNOSTICS v_filas = ROW_COUNT;
    p_resumen := p_resumen || jsonb_build_object('antecedentes', v_filas);

    INSERT INTO registros_preventivos (id, mascota_id, tipo, fecha, profesional_id, proxima_fecha, creado_en)
    OVERRIDING SYSTEM VALUE
    SELECT id, mascota_id, tipo, fecha, profesional_id, proxima_fecha, creado_en
    FROM jsonb_populate_recordset(NULL::registros_preventivos, p_datos -> 'registros_preventivos');
    GET DIAGNOSTICS v_filas = ROW_COUNT;
    p_resumen := p_resumen || jsonb_build_object('registros_preventivos', v_filas);

    INSERT INTO avisos (id, registro_id, estado, resultado, responsable_id, gestionado_en, fecha_revision, creado_en)
    OVERRIDING SYSTEM VALUE
    SELECT id, registro_id, estado, resultado, responsable_id, gestionado_en, fecha_revision, creado_en
    FROM jsonb_populate_recordset(NULL::avisos, p_datos -> 'avisos');
    GET DIAGNOSTICS v_filas = ROW_COUNT;
    p_resumen := p_resumen || jsonb_build_object('avisos', v_filas);

    -- El trigger de citas pone actualizada_en = now(); se repone el
    -- valor original (esta actualización no dispara el trigger).
    UPDATE citas c
    SET actualizada_en = r.actualizada_en
    FROM jsonb_populate_recordset(NULL::citas, p_datos -> 'citas') r
    WHERE c.id = r.id
      AND r.actualizada_en IS NOT NULL;

    -- 4. Reajustar las secuencias al id máximo de cada tabla.
    FOREACH v_tabla IN ARRAY ARRAY['usuarios', 'duenos', 'veterinarios', 'mascotas', 'citas', 'antecedentes', 'registros_preventivos', 'avisos'] LOOP
        EXECUTE format(
            'SELECT setval(pg_get_serial_sequence(%L, ''id''),
                           COALESCE((SELECT max(id) FROM %I), 0) + 1,
                           false)',
            'public.' || v_tabla,
            v_tabla
        );
    END LOOP;
END;
$$;

-- =====================================================================
-- ETAPA 2 · ALTAS CON CUENTA Y ADMINISTRACIÓN DE USUARIOS
-- =====================================================================
-- sp_crud_usuarios y sp_crud_sesiones conservan su firma (solo cambian
-- las columnas que devuelven y la operación U de usuarios).
-- sp_alta_dueno y sp_alta_veterinario son nuevos: crean la persona y su
-- cuenta en la misma transacción.

CREATE OR REPLACE PROCEDURE sp_crud_usuarios(
    IN p_operacion CHAR(1),
    INOUT p_id INTEGER,
    IN p_tipo TEXT,
    IN p_rut TEXT,
    IN p_password_hash TEXT,
    INOUT p_resultado REFCURSOR
)
LANGUAGE plpgsql
AS $$
BEGIN
    CASE UPPER(p_operacion)

        WHEN 'C' THEN
            INSERT INTO usuarios (tipo, rut, password_hash)
            VALUES (p_tipo, p_rut, p_password_hash)
            RETURNING id INTO p_id;

        WHEN 'R' THEN
            OPEN p_resultado FOR
                SELECT u.id,
                       u.tipo,
                       u.rut,
                       u.rut_provisorio,
                       u.dueno_id,
                       u.veterinario_id,
                       COALESCE(d.nombre, v.nombre) AS nombre,
                       u.creado_en
                FROM usuarios u
                LEFT JOIN duenos d
                    ON d.id = u.dueno_id
                LEFT JOIN veterinarios v
                    ON v.id = u.veterinario_id
                WHERE p_id IS NULL OR u.id = p_id
                ORDER BY u.tipo, COALESCE(d.nombre, v.nombre), u.rut;

        WHEN 'L' THEN
            OPEN p_resultado FOR
                SELECT u.id,
                       u.tipo,
                       u.rut,
                       u.password_hash,
                       u.dueno_id,
                       u.veterinario_id,
                       COALESCE(d.nombre, v.nombre) AS nombre
                FROM usuarios u
                LEFT JOIN duenos d
                    ON d.id = u.dueno_id
                LEFT JOIN veterinarios v
                    ON v.id = u.veterinario_id
                WHERE upper(u.rut) = upper(p_rut);

        WHEN 'U' THEN
            UPDATE usuarios
            SET rut = COALESCE(p_rut, rut),
                rut_provisorio = CASE
                                     WHEN p_rut IS NOT NULL THEN false
                                     ELSE rut_provisorio
                                 END,
                password_hash = COALESCE(p_password_hash, password_hash)
            WHERE id = p_id;

            IF NOT FOUND THEN
                RAISE EXCEPTION 'Usuario no encontrado.'
                    USING ERRCODE = 'no_data_found';
            END IF;

        WHEN 'D' THEN
            DELETE FROM usuarios
            WHERE id = p_id;

        ELSE
            RAISE EXCEPTION 'Operación no válida: %', p_operacion;

    END CASE;
END;
$$;

CREATE OR REPLACE PROCEDURE sp_alta_dueno(
    INOUT p_id INTEGER,
    IN p_nombre TEXT,
    IN p_telefono TEXT,
    IN p_correo TEXT,
    IN p_acepta_avisos BOOLEAN,
    IN p_rut TEXT,
    IN p_password_hash TEXT,
    INOUT p_usuario_id INTEGER
)
LANGUAGE plpgsql
AS $$
BEGIN
    INSERT INTO duenos (nombre, telefono, correo, acepta_avisos)
    VALUES (p_nombre, p_telefono, p_correo, COALESCE(p_acepta_avisos, false))
    RETURNING id INTO p_id;

    INSERT INTO usuarios (tipo, rut, password_hash, dueno_id)
    VALUES ('dueno', p_rut, p_password_hash, p_id)
    RETURNING id INTO p_usuario_id;
END;
$$;

CREATE OR REPLACE PROCEDURE sp_alta_veterinario(
    INOUT p_id INTEGER,
    IN p_nombre TEXT,
    IN p_especialidad TEXT,
    IN p_rut TEXT,
    IN p_password_hash TEXT,
    INOUT p_usuario_id INTEGER
)
LANGUAGE plpgsql
AS $$
BEGIN
    INSERT INTO veterinarios (nombre, especialidad)
    VALUES (p_nombre, p_especialidad)
    RETURNING id INTO p_id;

    INSERT INTO usuarios (tipo, rut, password_hash, veterinario_id)
    VALUES ('veterinario', p_rut, p_password_hash, p_id)
    RETURNING id INTO p_usuario_id;
END;
$$;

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
                SELECT u.id, u.tipo, u.rut, u.dueno_id, u.veterinario_id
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
