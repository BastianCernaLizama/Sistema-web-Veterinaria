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

-- =====================================================================
-- ETAPA 2 · DUEÑOS Y MASCOTAS: EDICIÓN Y BÚSQUEDA
-- =====================================================================

ALTER TABLE duenos
    ADD COLUMN IF NOT EXISTS acepta_avisos BOOLEAN NOT NULL DEFAULT false;

-- Cambian las firmas (acepta_avisos y búsqueda): se borran las antiguas.
DROP PROCEDURE IF EXISTS sp_crud_duenos(CHAR, INTEGER, TEXT, TEXT, TEXT, REFCURSOR);
DROP PROCEDURE IF EXISTS sp_crud_mascotas(CHAR, INTEGER, INTEGER, TEXT, TEXT, TEXT, DATE, REFCURSOR);

CREATE OR REPLACE PROCEDURE sp_crud_duenos(
    IN p_operacion CHAR(1),
    INOUT p_id INTEGER,
    IN p_nombre TEXT,
    IN p_telefono TEXT,
    IN p_correo TEXT,
    IN p_acepta_avisos BOOLEAN,
    IN p_busqueda TEXT,
    INOUT p_resultado REFCURSOR
)
LANGUAGE plpgsql
AS $$
DECLARE
    -- Texto a buscar (opcional), en minúsculas. NULL = sin filtro.
    v_busqueda TEXT := lower(NULLIF(btrim(p_busqueda), ''));
BEGIN
    CASE UPPER(p_operacion)

        WHEN 'C' THEN
            INSERT INTO duenos (nombre, telefono, correo, acepta_avisos)
            VALUES (p_nombre, p_telefono, p_correo,
                    COALESCE(p_acepta_avisos, false))
            RETURNING id INTO p_id;

        -- Busca sin distinguir mayúsculas en el nombre, correo o
        -- teléfono del dueño, o en el nombre de alguna de sus mascotas.
        WHEN 'R' THEN
            OPEN p_resultado FOR
                SELECT d.*
                FROM duenos d
                WHERE (p_id IS NULL OR d.id = p_id)
                  AND (v_busqueda IS NULL
                       OR strpos(lower(d.nombre), v_busqueda) > 0
                       OR strpos(lower(COALESCE(d.correo, '')), v_busqueda) > 0
                       OR strpos(lower(COALESCE(d.telefono, '')), v_busqueda) > 0
                       OR EXISTS (
                           SELECT 1
                           FROM mascotas m
                           WHERE m.dueno_id = d.id
                             AND strpos(lower(m.nombre), v_busqueda) > 0
                       ))
                ORDER BY d.nombre;

        WHEN 'U' THEN
            UPDATE duenos
            SET nombre = p_nombre,
                telefono = p_telefono,
                correo = p_correo,
                acepta_avisos = COALESCE(p_acepta_avisos, acepta_avisos)
            WHERE id = p_id;

            IF NOT FOUND THEN
                RAISE EXCEPTION 'Dueño no encontrado.'
                    USING ERRCODE = 'no_data_found';
            END IF;

        WHEN 'D' THEN
            DELETE FROM duenos
            WHERE id = p_id;

        ELSE
            RAISE EXCEPTION 'Operación no válida: %', p_operacion;

    END CASE;
END;
$$;

CREATE OR REPLACE PROCEDURE sp_crud_mascotas(
    IN p_operacion CHAR(1),
    INOUT p_id INTEGER,
    IN p_dueno_id INTEGER,
    IN p_nombre TEXT,
    IN p_especie TEXT,
    IN p_raza TEXT,
    IN p_fecha_nacimiento DATE,
    IN p_busqueda TEXT,
    INOUT p_resultado REFCURSOR
)
LANGUAGE plpgsql
AS $$
DECLARE
    -- Texto a buscar (opcional), en minúsculas. NULL = sin filtro.
    v_busqueda TEXT := lower(NULLIF(btrim(p_busqueda), ''));
BEGIN
    CASE UPPER(p_operacion)

        WHEN 'C' THEN
            INSERT INTO mascotas (
                dueno_id,
                nombre,
                especie,
                raza,
                fecha_nacimiento
            )
            VALUES (
                p_dueno_id,
                p_nombre,
                p_especie,
                p_raza,
                p_fecha_nacimiento
            )
            RETURNING id INTO p_id;

        -- Busca sin distinguir mayúsculas en el nombre de la mascota o en
        -- el nombre, correo o teléfono de su dueño.
        WHEN 'R' THEN
            OPEN p_resultado FOR
                SELECT m.*, d.nombre AS dueno
                FROM mascotas m
                JOIN duenos d
                    ON d.id = m.dueno_id
                WHERE (p_id IS NULL OR m.id = p_id)
                  AND (v_busqueda IS NULL
                       OR strpos(lower(m.nombre), v_busqueda) > 0
                       OR strpos(lower(d.nombre), v_busqueda) > 0
                       OR strpos(lower(COALESCE(d.correo, '')), v_busqueda) > 0
                       OR strpos(lower(COALESCE(d.telefono, '')), v_busqueda) > 0)
                ORDER BY m.nombre;

        WHEN 'U' THEN
            UPDATE mascotas
            SET dueno_id = p_dueno_id,
                nombre = p_nombre,
                especie = p_especie,
                raza = p_raza,
                fecha_nacimiento = p_fecha_nacimiento
            WHERE id = p_id;

            IF NOT FOUND THEN
                RAISE EXCEPTION 'Mascota no encontrada.'
                    USING ERRCODE = 'no_data_found';
            END IF;

        WHEN 'D' THEN
            DELETE FROM mascotas
            WHERE id = p_id;

        ELSE
            RAISE EXCEPTION 'Operación no válida: %', p_operacion;

    END CASE;
END;
$$;

-- =====================================================================
-- ETAPA 3 · ANTECEDENTES
-- =====================================================================

-- =========================================================
-- ANTECEDENTES (historial clínico de la mascota)
-- =========================================================
-- Solo el veterinario agrega notas. No se editan ni se borran: el
-- historial se conserva completo, con autor y fecha.
CREATE TABLE IF NOT EXISTS antecedentes (
    id          INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    mascota_id  INTEGER     NOT NULL
                            REFERENCES mascotas (id)
                            ON DELETE RESTRICT
                            ON UPDATE CASCADE,
    autor_id    INTEGER     NOT NULL
                            REFERENCES usuarios (id)
                            ON DELETE RESTRICT,
    nota        TEXT        NOT NULL
                            CHECK (char_length(btrim(nota)) > 0),
    creado_en   TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Historial de una mascota, del más reciente al más antiguo.
CREATE INDEX IF NOT EXISTS antecedentes_mascota_idx
    ON antecedentes (mascota_id, creado_en DESC);

-- Cubre la FK autor_id.
CREATE INDEX IF NOT EXISTS antecedentes_autor_idx
    ON antecedentes (autor_id);

-- =========================================================
-- PROCEDIMIENTO CRUD: ANTECEDENTES
-- =========================================================
-- Operaciones:
--   C  agregar una nota
--   R  listar (por mascota y/o id), más reciente primero, con el RUT
--      del autor
-- No hay U ni D a propósito.

CREATE OR REPLACE PROCEDURE sp_crud_antecedentes(
    IN p_operacion CHAR(1),
    INOUT p_id INTEGER,
    IN p_mascota_id INTEGER,
    IN p_autor_id INTEGER,
    IN p_nota TEXT,
    INOUT p_resultado REFCURSOR
)
LANGUAGE plpgsql
AS $$
BEGIN
    CASE UPPER(p_operacion)

        WHEN 'C' THEN
            INSERT INTO antecedentes (mascota_id, autor_id, nota)
            VALUES (p_mascota_id, p_autor_id, p_nota)
            RETURNING id INTO p_id;

        WHEN 'R' THEN
            OPEN p_resultado FOR
                SELECT a.id,
                       a.mascota_id,
                       a.nota,
                       a.creado_en,
                       a.autor_id,
                       u.rut AS autor_rut
                FROM antecedentes a
                JOIN usuarios u
                    ON u.id = a.autor_id
                WHERE (p_id IS NULL OR a.id = p_id)
                  AND (p_mascota_id IS NULL OR a.mascota_id = p_mascota_id)
                ORDER BY a.creado_en DESC, a.id DESC;

        ELSE
            RAISE EXCEPTION 'Operación no válida: %', p_operacion;

    END CASE;
END;
$$;

-- =====================================================================
-- ETAPA 4 · VACUNAS Y DESPARASITACIÓN
-- =====================================================================

-- =========================================================
-- REGISTROS PREVENTIVOS (vacunas y desparasitación)
-- =========================================================
CREATE TABLE IF NOT EXISTS registros_preventivos (
    id              INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    mascota_id      INTEGER     NOT NULL
                                REFERENCES mascotas (id)
                                ON DELETE RESTRICT
                                ON UPDATE CASCADE,
    tipo            TEXT        NOT NULL
                                CHECK (tipo IN ('vacuna', 'desparasitacion')),
    -- Fecha en que se aplicó. No puede ser futura (ver trigger).
    fecha           DATE        NOT NULL,
    profesional_id  INTEGER     NOT NULL
                                REFERENCES usuarios (id)
                                ON DELETE RESTRICT,
    -- Fecha de la próxima dosis: origina los avisos de vencimiento.
    proxima_fecha   DATE        NOT NULL,
    creado_en       TIMESTAMPTZ NOT NULL DEFAULT now(),

    CONSTRAINT registros_preventivos_proxima_posterior
        CHECK (proxima_fecha > fecha)
);

-- Registros de una mascota, del más reciente al más antiguo.
CREATE INDEX IF NOT EXISTS registros_preventivos_mascota_idx
    ON registros_preventivos (mascota_id, fecha DESC);

-- Búsqueda de vencimientos próximos para generar avisos.
CREATE INDEX IF NOT EXISTS registros_preventivos_proxima_idx
    ON registros_preventivos (proxima_fecha);

-- Cubre la FK profesional_id.
CREATE INDEX IF NOT EXISTS registros_preventivos_profesional_idx
    ON registros_preventivos (profesional_id);

-- La fecha de aplicación no puede ser futura. Se valida con un trigger
-- porque un CHECK debe ser inmutable y la fecha de hoy no lo es.
-- "Hoy" es la fecha de Chile, sin depender de la zona horaria de la
-- base (UTC en Supabase).
CREATE OR REPLACE FUNCTION registros_preventivos_validar_fecha()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    IF NEW.fecha > (now() AT TIME ZONE 'America/Santiago')::date THEN
        RAISE EXCEPTION 'La fecha de aplicación no puede ser futura.'
            USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS registros_preventivos_validar_fecha_trg
    ON registros_preventivos;

CREATE TRIGGER registros_preventivos_validar_fecha_trg
    BEFORE INSERT OR UPDATE OF fecha
    ON registros_preventivos
    FOR EACH ROW
    EXECUTE FUNCTION registros_preventivos_validar_fecha();

-- =========================================================
-- PROCEDIMIENTO CRUD: REGISTROS PREVENTIVOS
-- =========================================================
-- Operaciones:
--   C  agregar un registro
--   R  listar (por mascota y/o id), más reciente primero, con el RUT
--      del profesional

CREATE OR REPLACE PROCEDURE sp_crud_registros_preventivos(
    IN p_operacion CHAR(1),
    INOUT p_id INTEGER,
    IN p_mascota_id INTEGER,
    IN p_tipo TEXT,
    IN p_fecha DATE,
    IN p_profesional_id INTEGER,
    IN p_proxima_fecha DATE,
    INOUT p_resultado REFCURSOR
)
LANGUAGE plpgsql
AS $$
BEGIN
    CASE UPPER(p_operacion)

        WHEN 'C' THEN
            INSERT INTO registros_preventivos (
                mascota_id,
                tipo,
                fecha,
                profesional_id,
                proxima_fecha
            )
            VALUES (
                p_mascota_id,
                p_tipo,
                p_fecha,
                p_profesional_id,
                p_proxima_fecha
            )
            RETURNING id INTO p_id;

        WHEN 'R' THEN
            OPEN p_resultado FOR
                SELECT r.id,
                       r.mascota_id,
                       r.tipo,
                       r.fecha,
                       r.proxima_fecha,
                       r.profesional_id,
                       u.rut AS profesional_rut,
                       r.creado_en
                FROM registros_preventivos r
                JOIN usuarios u
                    ON u.id = r.profesional_id
                WHERE (p_id IS NULL OR r.id = p_id)
                  AND (p_mascota_id IS NULL OR r.mascota_id = p_mascota_id)
                ORDER BY r.fecha DESC, r.id DESC;

        ELSE
            RAISE EXCEPTION 'Operación no válida: %', p_operacion;

    END CASE;
END;
$$;

-- =====================================================================
-- ETAPA 5 · AVISOS Y VENCIMIENTOS
-- =====================================================================

-- =========================================================
-- AVISOS DE VENCIMIENTO
-- =========================================================
-- Un aviso por registro preventivo (registro_id UNIQUE): generar avisos
-- varias veces, o en paralelo, nunca los duplica.
--   pendiente   por gestionar (también tras "sin_respuesta", hasta la
--               fecha de revisión)
--   gestionado  el dueño confirmó
--   cerrado     el dueño rechazó
CREATE TABLE IF NOT EXISTS avisos (
    id              INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    registro_id     INTEGER     NOT NULL UNIQUE
                                REFERENCES registros_preventivos (id)
                                ON DELETE RESTRICT,
    estado          TEXT        NOT NULL DEFAULT 'pendiente'
                                CHECK (estado IN ('pendiente',
                                                  'gestionado',
                                                  'cerrado')),
    resultado       TEXT
                                CHECK (resultado IN ('confirmado',
                                                     'sin_respuesta',
                                                     'rechazado')),
    responsable_id  INTEGER
                                REFERENCES usuarios (id)
                                ON DELETE RESTRICT,
    gestionado_en   TIMESTAMPTZ,
    fecha_revision  DATE,
    creado_en       TIMESTAMPTZ NOT NULL DEFAULT now(),

    -- Toda gestión registra responsable y fecha.
    CONSTRAINT avisos_gestion_con_responsable
        CHECK (resultado IS NULL
               OR (responsable_id IS NOT NULL AND gestionado_en IS NOT NULL)),
    -- "sin_respuesta" exige una fecha de revisión.
    CONSTRAINT avisos_sin_respuesta_con_revision
        CHECK (resultado IS DISTINCT FROM 'sin_respuesta'
               OR fecha_revision IS NOT NULL)
);

-- Filtrar avisos por estado.
CREATE INDEX IF NOT EXISTS avisos_estado_idx
    ON avisos (estado);

-- Cubre la FK responsable_id.
CREATE INDEX IF NOT EXISTS avisos_responsable_idx
    ON avisos (responsable_id);

-- =========================================================
-- PROCEDIMIENTO: GENERAR AVISOS
-- =========================================================
-- Crea un aviso por cada registro preventivo que vence en los próximos
-- 30 días (o ya venció), si el dueño autorizó avisos y tiene teléfono o
-- correo. ON CONFLICT evita duplicados en reintentos o ejecuciones
-- simultáneas. Devuelve en p_creados cuántos avisos nuevos creó.

CREATE OR REPLACE PROCEDURE sp_generar_avisos(
    INOUT p_creados INTEGER
)
LANGUAGE plpgsql
AS $$
BEGIN
    INSERT INTO avisos (registro_id)
    SELECT r.id
    FROM registros_preventivos r
    JOIN mascotas m
        ON m.id = r.mascota_id
    JOIN duenos d
        ON d.id = m.dueno_id
    WHERE r.proxima_fecha <= (now() AT TIME ZONE 'America/Santiago')::date + 30
      AND d.acepta_avisos
      AND (NULLIF(btrim(d.telefono), '') IS NOT NULL
           OR NULLIF(btrim(d.correo), '') IS NOT NULL)
    ON CONFLICT (registro_id) DO NOTHING;

    GET DIAGNOSTICS p_creados = ROW_COUNT;
END;
$$;

-- =========================================================
-- PROCEDIMIENTO CRUD: AVISOS
-- =========================================================
-- Operaciones:
--   R  listar (o leer por id) con mascota, dueño, contacto, tipo,
--      próxima fecha, estado, resultado, responsable y fecha
--   U  registrar el resultado de la gestión de un aviso pendiente:
--        confirmado     -> gestionado
--        sin_respuesta  -> sigue pendiente; exige fecha de revisión futura
--        rechazado      -> cerrado
-- Los avisos se crean solo con sp_generar_avisos.

CREATE OR REPLACE PROCEDURE sp_crud_avisos(
    IN p_operacion CHAR(1),
    INOUT p_id INTEGER,
    IN p_resultado_gestion TEXT,
    IN p_responsable_id INTEGER,
    IN p_fecha_revision DATE,
    INOUT p_resultado REFCURSOR
)
LANGUAGE plpgsql
AS $$
DECLARE
    v_estado TEXT;
BEGIN
    CASE UPPER(p_operacion)

        WHEN 'R' THEN
            OPEN p_resultado FOR
                SELECT a.id,
                       a.registro_id,
                       a.estado,
                       a.resultado,
                       a.fecha_revision,
                       a.gestionado_en,
                       a.creado_en,
                       a.responsable_id,
                       u.rut AS responsable_rut,
                       r.tipo,
                       r.proxima_fecha,
                       m.id AS mascota_id,
                       m.nombre AS mascota,
                       d.id AS dueno_id,
                       d.nombre AS dueno,
                       d.telefono,
                       d.correo
                FROM avisos a
                JOIN registros_preventivos r
                    ON r.id = a.registro_id
                JOIN mascotas m
                    ON m.id = r.mascota_id
                JOIN duenos d
                    ON d.id = m.dueno_id
                LEFT JOIN usuarios u
                    ON u.id = a.responsable_id
                WHERE p_id IS NULL OR a.id = p_id
                ORDER BY (a.estado = 'pendiente') DESC,
                         r.proxima_fecha,
                         a.id;

        WHEN 'U' THEN
            SELECT estado
            INTO v_estado
            FROM avisos
            WHERE id = p_id
            FOR UPDATE;

            IF NOT FOUND THEN
                RAISE EXCEPTION 'Aviso no encontrado.'
                    USING ERRCODE = 'no_data_found';
            END IF;

            IF v_estado <> 'pendiente' THEN
                RAISE EXCEPTION 'Este aviso ya fue gestionado.'
                    USING ERRCODE = 'check_violation';
            END IF;

            IF p_resultado_gestion IS NULL
               OR p_resultado_gestion NOT IN ('confirmado',
                                              'sin_respuesta',
                                              'rechazado') THEN
                RAISE EXCEPTION 'El resultado del aviso no es válido.'
                    USING ERRCODE = 'check_violation';
            END IF;

            IF p_resultado_gestion = 'sin_respuesta'
               AND (p_fecha_revision IS NULL
                    OR p_fecha_revision
                       <= (now() AT TIME ZONE 'America/Santiago')::date) THEN
                RAISE EXCEPTION 'La fecha de revisión debe ser futura.'
                    USING ERRCODE = 'check_violation';
            END IF;

            UPDATE avisos
            SET resultado = p_resultado_gestion,
                estado = CASE p_resultado_gestion
                             WHEN 'confirmado' THEN 'gestionado'
                             WHEN 'sin_respuesta' THEN 'pendiente'
                             WHEN 'rechazado' THEN 'cerrado'
                         END,
                fecha_revision = CASE
                                     WHEN p_resultado_gestion = 'sin_respuesta'
                                     THEN p_fecha_revision
                                 END,
                responsable_id = p_responsable_id,
                gestionado_en = now()
            WHERE id = p_id;

        ELSE
            RAISE EXCEPTION 'Operación no válida: %', p_operacion;

    END CASE;
END;
$$;

-- =====================================================================
-- ETAPA 6 · RESPALDO Y RESTAURACIÓN
-- =====================================================================

-- =========================================================
-- RESPALDO Y RESTAURACIÓN
-- =========================================================
-- El respaldo es un JSON con version, generado_en y el contenido de
-- cada tabla. Incluye usuarios con su tipo y hash de contraseña, para
-- conservar los permisos. Las sesiones no se respaldan.

CREATE OR REPLACE PROCEDURE sp_respaldo(
    INOUT p_datos JSONB
)
LANGUAGE plpgsql
AS $$
BEGIN
    p_datos := jsonb_build_object(
        'version', 1,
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
    IF jsonb_typeof(p_datos) IS DISTINCT FROM 'object'
       OR (p_datos ->> 'version') IS DISTINCT FROM '1' THEN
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
    p_resumen := '{}'::jsonb;

    INSERT INTO usuarios (id, tipo, rut, password_hash, creado_en)
    OVERRIDING SYSTEM VALUE
    SELECT id, tipo, rut, password_hash, creado_en
    FROM jsonb_populate_recordset(NULL::usuarios, p_datos -> 'usuarios');
    GET DIAGNOSTICS v_filas = ROW_COUNT;
    p_resumen := p_resumen || jsonb_build_object('usuarios', v_filas);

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

COMMIT;
