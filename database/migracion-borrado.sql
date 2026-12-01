-- =====================================================================
-- migracion-borrado.sql
-- Permite al administrador eliminar dueños, veterinarios y
-- administradores (borrado en cascada e irreversible).
--
-- Requisito: la base ya tiene aplicadas migracion-funcionalidades.sql y
-- migracion-perfiles.sql (o fue creada con un schema.sql que ya incluía
-- los perfiles admin, veterinario y dueño).
--
-- Es idempotente: se puede ejecutar más de una vez sin error. Todo corre
-- en una sola transacción: si algo falla, no se aplica ningún cambio.
--
-- Qué hace:
--   1. antecedentes.autor_id, registros_preventivos.profesional_id y
--      avisos.responsable_id pasan a admitir NULL y a ON DELETE SET NULL:
--      el historial clínico sobrevive a la eliminación de su autor.
--   2. avisos_gestion_con_responsable exige solo la fecha de gestión (el
--      responsable puede quedar NULL si se elimina su cuenta).
--   3. sp_crud_antecedentes y sp_crud_registros_preventivos usan LEFT
--      JOIN para seguir listando las filas sin autor.
--   4. Crea sp_resumen_eliminacion, sp_eliminar_dueno,
--      sp_eliminar_veterinario y sp_eliminar_usuario_admin.
-- No borra ni modifica datos existentes.
-- =====================================================================

BEGIN;

-- ---------------------------------------------------------------------
-- 1. Autoría: NULL permitido y ON DELETE SET NULL
-- ---------------------------------------------------------------------
-- Se borran las FK actuales hacia usuarios de esas tres columnas, sea
-- cual sea su nombre, y se crean de nuevo con nombre fijo.
DO $$
DECLARE
    r RECORD;
BEGIN
    FOR r IN
        SELECT c.conname, c.conrelid::regclass AS tabla
        FROM pg_constraint c
        JOIN pg_attribute a
            ON a.attrelid = c.conrelid
           AND a.attnum = ANY (c.conkey)
        WHERE c.contype = 'f'
          AND c.confrelid = 'public.usuarios'::regclass
          AND ((c.conrelid = 'public.antecedentes'::regclass
                AND a.attname = 'autor_id')
            OR (c.conrelid = 'public.registros_preventivos'::regclass
                AND a.attname = 'profesional_id')
            OR (c.conrelid = 'public.avisos'::regclass
                AND a.attname = 'responsable_id'))
    LOOP
        EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', r.tabla, r.conname);
    END LOOP;
END;
$$;

ALTER TABLE antecedentes
    ALTER COLUMN autor_id DROP NOT NULL,
    ADD CONSTRAINT antecedentes_autor_id_fkey
        FOREIGN KEY (autor_id) REFERENCES usuarios (id) ON DELETE SET NULL;

ALTER TABLE registros_preventivos
    ALTER COLUMN profesional_id DROP NOT NULL,
    ADD CONSTRAINT registros_preventivos_profesional_id_fkey
        FOREIGN KEY (profesional_id) REFERENCES usuarios (id)
        ON DELETE SET NULL;

ALTER TABLE avisos
    ADD CONSTRAINT avisos_responsable_id_fkey
        FOREIGN KEY (responsable_id) REFERENCES usuarios (id)
        ON DELETE SET NULL;

-- ---------------------------------------------------------------------
-- 2. Gestión de avisos: basta la fecha
-- ---------------------------------------------------------------------
ALTER TABLE avisos
    DROP CONSTRAINT IF EXISTS avisos_gestion_con_responsable;

ALTER TABLE avisos
    ADD CONSTRAINT avisos_gestion_con_responsable
        CHECK (resultado IS NULL OR gestionado_en IS NOT NULL);

-- ---------------------------------------------------------------------
-- 3. Lecturas que toleran autor NULL (misma firma: CREATE OR REPLACE)
-- ---------------------------------------------------------------------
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
                LEFT JOIN usuarios u
                    ON u.id = a.autor_id
                WHERE (p_id IS NULL OR a.id = p_id)
                  AND (p_mascota_id IS NULL OR a.mascota_id = p_mascota_id)
                ORDER BY a.creado_en DESC, a.id DESC;

        ELSE
            RAISE EXCEPTION 'Operación no válida: %', p_operacion;

    END CASE;
END;
$$;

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
                LEFT JOIN usuarios u
                    ON u.id = r.profesional_id
                WHERE (p_id IS NULL OR r.id = p_id)
                  AND (p_mascota_id IS NULL OR r.mascota_id = p_mascota_id)
                ORDER BY r.fecha DESC, r.id DESC;

        ELSE
            RAISE EXCEPTION 'Operación no válida: %', p_operacion;

    END CASE;
END;
$$;

-- ---------------------------------------------------------------------
-- 4. Procedimientos de eliminación
-- ---------------------------------------------------------------------
-- =========================================================
-- ELIMINACIÓN DE DUEÑOS, VETERINARIOS Y ADMINISTRADORES
-- =========================================================
-- Borrado en cascada e IRREVERSIBLE (solo admin; la API pide además la
-- contraseña del admin). Cada procedimiento corre en la transacción de
-- quien lo llama: si algo falla no se borra nada. Si el id no existe
-- lanzan no_data_found (P0002). p_resumen devuelve cuántas filas se
-- eliminaron. Al borrar una cuenta se borran sus sesiones (ON DELETE
-- CASCADE en sesiones.usuario_id).
-- Los antecedentes, registros preventivos y avisos que el usuario
-- escribió o gestionó para OTRAS mascotas se conservan: autor_id,
-- profesional_id y responsable_id quedan en NULL (ON DELETE SET NULL).

-- Conteos para la confirmación, sin borrar nada.
--   p_tipo 'dueno'        nombre, rut, mascotas, citas, antecedentes,
--                         registros_preventivos y avisos que se borrarían
--   p_tipo 'veterinario'  nombre, rut, citas que se borrarían y
--                         antecedentes / registros que se conservarían
DROP PROCEDURE IF EXISTS sp_resumen_eliminacion(TEXT, INTEGER, JSONB);
CREATE PROCEDURE sp_resumen_eliminacion(
    IN p_tipo TEXT,
    IN p_id INTEGER,
    INOUT p_resumen JSONB
)
LANGUAGE plpgsql
AS $$
BEGIN
    p_resumen := NULL;

    IF p_tipo = 'dueno' THEN
        SELECT jsonb_build_object(
                   'nombre', d.nombre,
                   'rut', u.rut,
                   'mascotas', (SELECT count(*) FROM mascotas m
                                WHERE m.dueno_id = d.id),
                   'citas', (SELECT count(*) FROM citas c
                             JOIN mascotas m ON m.id = c.mascota_id
                             WHERE m.dueno_id = d.id),
                   'antecedentes', (SELECT count(*) FROM antecedentes a
                                    JOIN mascotas m ON m.id = a.mascota_id
                                    WHERE m.dueno_id = d.id),
                   'registros_preventivos',
                       (SELECT count(*) FROM registros_preventivos r
                        JOIN mascotas m ON m.id = r.mascota_id
                        WHERE m.dueno_id = d.id),
                   'avisos', (SELECT count(*) FROM avisos av
                              JOIN registros_preventivos r
                                  ON r.id = av.registro_id
                              JOIN mascotas m ON m.id = r.mascota_id
                              WHERE m.dueno_id = d.id)
               )
        INTO p_resumen
        FROM duenos d
        LEFT JOIN usuarios u
            ON u.dueno_id = d.id
        WHERE d.id = p_id;

    ELSIF p_tipo = 'veterinario' THEN
        SELECT jsonb_build_object(
                   'nombre', v.nombre,
                   'rut', u.rut,
                   'citas', (SELECT count(*) FROM citas c
                             WHERE c.veterinario_id = v.id),
                   'antecedentes_conservados',
                       (SELECT count(*) FROM antecedentes a
                        WHERE a.autor_id = u.id),
                   'registros_conservados',
                       (SELECT count(*) FROM registros_preventivos r
                        WHERE r.profesional_id = u.id)
               )
        INTO p_resumen
        FROM veterinarios v
        LEFT JOIN usuarios u
            ON u.veterinario_id = v.id
        WHERE v.id = p_id;

    ELSE
        RAISE EXCEPTION 'Tipo de eliminación no válido.'
            USING ERRCODE = 'check_violation';
    END IF;

    IF p_resumen IS NULL THEN
        RAISE EXCEPTION 'Registro no encontrado.'
            USING ERRCODE = 'no_data_found';
    END IF;
END;
$$;

-- Dueño: su cuenta, sus mascotas y, de cada mascota, sus citas,
-- antecedentes, registros preventivos y avisos.
DROP PROCEDURE IF EXISTS sp_eliminar_dueno(INTEGER, JSONB);
CREATE PROCEDURE sp_eliminar_dueno(
    IN p_id INTEGER,
    INOUT p_resumen JSONB
)
LANGUAGE plpgsql
AS $$
DECLARE
    v_avisos        INTEGER;
    v_registros     INTEGER;
    v_antecedentes  INTEGER;
    v_citas         INTEGER;
    v_mascotas      INTEGER;
    v_cuentas       INTEGER;
BEGIN
    -- Bloquea al dueño: nadie le agrega mascotas mientras se borra.
    PERFORM 1 FROM duenos WHERE id = p_id FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Dueño no encontrado.'
            USING ERRCODE = 'no_data_found';
    END IF;

    DELETE FROM avisos a
    USING registros_preventivos r, mascotas m
    WHERE a.registro_id = r.id
      AND r.mascota_id = m.id
      AND m.dueno_id = p_id;
    GET DIAGNOSTICS v_avisos = ROW_COUNT;

    DELETE FROM registros_preventivos r
    USING mascotas m
    WHERE r.mascota_id = m.id
      AND m.dueno_id = p_id;
    GET DIAGNOSTICS v_registros = ROW_COUNT;

    DELETE FROM antecedentes a
    USING mascotas m
    WHERE a.mascota_id = m.id
      AND m.dueno_id = p_id;
    GET DIAGNOSTICS v_antecedentes = ROW_COUNT;

    DELETE FROM citas c
    USING mascotas m
    WHERE c.mascota_id = m.id
      AND m.dueno_id = p_id;
    GET DIAGNOSTICS v_citas = ROW_COUNT;

    DELETE FROM mascotas
    WHERE dueno_id = p_id;
    GET DIAGNOSTICS v_mascotas = ROW_COUNT;

    -- Sus sesiones se borran en cascada.
    DELETE FROM usuarios
    WHERE dueno_id = p_id;
    GET DIAGNOSTICS v_cuentas = ROW_COUNT;

    DELETE FROM duenos
    WHERE id = p_id;

    p_resumen := jsonb_build_object(
        'mascotas', v_mascotas,
        'citas', v_citas,
        'antecedentes', v_antecedentes,
        'registros_preventivos', v_registros,
        'avisos', v_avisos,
        'cuentas', v_cuentas
    );
END;
$$;

-- Veterinario: su cuenta y todas sus citas. Los antecedentes y
-- registros que escribió se conservan con autor NULL.
DROP PROCEDURE IF EXISTS sp_eliminar_veterinario(INTEGER, JSONB);
CREATE PROCEDURE sp_eliminar_veterinario(
    IN p_id INTEGER,
    INOUT p_resumen JSONB
)
LANGUAGE plpgsql
AS $$
DECLARE
    v_antecedentes  INTEGER;
    v_registros     INTEGER;
    v_citas         INTEGER;
    v_cuentas       INTEGER;
BEGIN
    -- Bloquea al veterinario: nadie le agenda citas mientras se borra.
    PERFORM 1 FROM veterinarios WHERE id = p_id FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Veterinario no encontrado.'
            USING ERRCODE = 'no_data_found';
    END IF;

    SELECT count(*) INTO v_antecedentes
    FROM antecedentes a
    JOIN usuarios u ON u.id = a.autor_id
    WHERE u.veterinario_id = p_id;

    SELECT count(*) INTO v_registros
    FROM registros_preventivos r
    JOIN usuarios u ON u.id = r.profesional_id
    WHERE u.veterinario_id = p_id;

    -- Sus sesiones se borran en cascada; su autoría queda en NULL.
    DELETE FROM usuarios
    WHERE veterinario_id = p_id;
    GET DIAGNOSTICS v_cuentas = ROW_COUNT;

    DELETE FROM citas
    WHERE veterinario_id = p_id;
    GET DIAGNOSTICS v_citas = ROW_COUNT;

    DELETE FROM veterinarios
    WHERE id = p_id;

    p_resumen := jsonb_build_object(
        'citas', v_citas,
        'cuentas', v_cuentas,
        'antecedentes_conservados', v_antecedentes,
        'registros_conservados', v_registros
    );
END;
$$;

-- Administrador: solo su cuenta. Nunca el último administrador (nadie
-- podría volver a entrar). p_id es el id de usuarios y debe ser de
-- tipo admin.
DROP PROCEDURE IF EXISTS sp_eliminar_usuario_admin(INTEGER, JSONB);
CREATE PROCEDURE sp_eliminar_usuario_admin(
    IN p_id INTEGER,
    INOUT p_resumen JSONB
)
LANGUAGE plpgsql
AS $$
BEGIN
    -- Bloquea a todos los admin: dos borrados simultáneos no pueden
    -- dejar la base sin administradores.
    PERFORM 1 FROM usuarios WHERE tipo = 'admin' FOR UPDATE;

    IF NOT EXISTS (
        SELECT 1 FROM usuarios WHERE id = p_id AND tipo = 'admin'
    ) THEN
        RAISE EXCEPTION 'Administrador no encontrado.'
            USING ERRCODE = 'no_data_found';
    END IF;

    IF (SELECT count(*) FROM usuarios WHERE tipo = 'admin') <= 1 THEN
        RAISE EXCEPTION 'No se puede eliminar al último administrador.'
            USING ERRCODE = 'check_violation';
    END IF;

    -- Sus sesiones se borran en cascada; su autoría queda en NULL.
    DELETE FROM usuarios
    WHERE id = p_id;

    p_resumen := jsonb_build_object('cuentas', 1);
END;
$$;

COMMIT;
