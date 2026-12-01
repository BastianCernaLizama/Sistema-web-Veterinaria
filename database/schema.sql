-- =====================================================================
-- schema.sql
-- Clínica veterinaria - instalación desde cero (greenfield)
-- Requisito: PostgreSQL 13+
-- =====================================================================

BEGIN;

-- ---------------------------------------------------------------------
-- Extensiones
-- ---------------------------------------------------------------------
-- btree_gist permite combinar igualdad (veterinario_id = ...) con
-- solapamiento de rangos (periodo && ...) dentro de una misma
-- restricción EXCLUDE USING GIST.
CREATE EXTENSION IF NOT EXISTS btree_gist;

-- ---------------------------------------------------------------------
-- Tabla: duenos
-- ---------------------------------------------------------------------
CREATE TABLE duenos (
    id          INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    nombre      TEXT        NOT NULL
                            CHECK (char_length(btrim(nombre)) > 0),
    telefono    TEXT,
    correo      TEXT
                            CONSTRAINT duenos_correo_formato
                            CHECK (correo IS NULL
                                   OR correo ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
    creado_en   TIMESTAMPTZ NOT NULL DEFAULT now(),
    -- El dueño autoriza recibir avisos de vencimientos.
    acepta_avisos BOOLEAN   NOT NULL DEFAULT false
);

-- Un correo no puede repetirse, sin distinguir mayúsculas.
CREATE UNIQUE INDEX duenos_correo_unico
    ON duenos (lower(correo))
    WHERE correo IS NOT NULL;

-- ---------------------------------------------------------------------
-- Tabla: veterinarios
-- ---------------------------------------------------------------------
CREATE TABLE veterinarios (
    id            INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    nombre        TEXT NOT NULL
                       CHECK (char_length(btrim(nombre)) > 0),
    especialidad  TEXT NOT NULL
                       CHECK (char_length(btrim(especialidad)) > 0)
);

-- ---------------------------------------------------------------------
-- Tabla: mascotas
-- ---------------------------------------------------------------------
CREATE TABLE mascotas (
    id                INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    dueno_id          INTEGER NOT NULL
                              REFERENCES duenos (id)
                              ON DELETE RESTRICT
                              ON UPDATE CASCADE,
    nombre            TEXT    NOT NULL
                              CHECK (char_length(btrim(nombre)) > 0),
    especie           TEXT    NOT NULL DEFAULT 'Perro'
                              CHECK (char_length(btrim(especie)) > 0),
    raza              TEXT,
    fecha_nacimiento  DATE,
    creado_en         TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------
-- Tabla: citas
-- ---------------------------------------------------------------------
CREATE TABLE citas (
    id                INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    mascota_id        INTEGER NOT NULL
                              REFERENCES mascotas (id)
                              ON DELETE RESTRICT
                              ON UPDATE CASCADE,
    veterinario_id    INTEGER NOT NULL
                              REFERENCES veterinarios (id)
                              ON DELETE RESTRICT
                              ON UPDATE CASCADE,
    fecha_hora        TIMESTAMPTZ NOT NULL,
    duracion_minutos  INTEGER NOT NULL DEFAULT 30
                              CHECK (duracion_minutos > 0),
    -- Intervalo [inicio, fin) de la cita. Lo mantiene el trigger
    -- citas_calcular_periodo_trg; no se debe escribir manualmente.
    periodo           TSTZRANGE NOT NULL,
    motivo            TEXT NOT NULL
                           CHECK (char_length(btrim(motivo)) > 0),
    estado            TEXT NOT NULL DEFAULT 'programada'
                           CHECK (estado IN (
                               'programada',
                               'confirmada',
                               'en_curso',
                               'completada',
                               'cancelada',
                               'no_asistio'
                           )),
    creada_en         TIMESTAMPTZ NOT NULL DEFAULT now(),
    actualizada_en    TIMESTAMPTZ NOT NULL DEFAULT now(),

    CONSTRAINT citas_sin_solapamiento_veterinario
        EXCLUDE USING gist (
            veterinario_id WITH =,
            periodo        WITH &&
        )
        WHERE (estado IN ('programada', 'confirmada', 'en_curso'))
);

-- ---------------------------------------------------------------------
-- Función y trigger: calcular el periodo de cada cita
-- ---------------------------------------------------------------------
-- Se usa un trigger porque PostgreSQL exige expresiones IMMUTABLE en
-- columnas generadas y en restricciones EXCLUDE. La suma
-- timestamptz + interval es STABLE (depende de la zona horaria), por lo
-- que no puede usarse directamente en esas expresiones.
CREATE OR REPLACE FUNCTION citas_calcular_periodo()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    NEW.periodo := tstzrange(
        NEW.fecha_hora,
        NEW.fecha_hora + make_interval(mins => NEW.duracion_minutos),
        '[)'
    );
    NEW.actualizada_en := now();
    RETURN NEW;
END;
$$;

CREATE TRIGGER citas_calcular_periodo_trg
    BEFORE INSERT OR UPDATE OF fecha_hora, duracion_minutos, estado
    ON citas
    FOR EACH ROW
    EXECUTE FUNCTION citas_calcular_periodo();

-- ---------------------------------------------------------------------
-- Índices
-- ---------------------------------------------------------------------
-- Mascotas de un dueño. Cubre la FK dueno_id.
CREATE INDEX mascotas_dueno_idx
    ON mascotas (dueno_id);

-- Citas en un rango de fechas/horas (agenda global del día, semana, etc.).
CREATE INDEX citas_fecha_hora_idx
    ON citas (fecha_hora);

-- Agenda de un veterinario ordenada por hora. Cubre la FK veterinario_id.
CREATE INDEX citas_agenda_veterinario_idx
    ON citas (veterinario_id, fecha_hora);

-- Historial de citas de una mascota. Cubre la FK mascota_id.
CREATE INDEX citas_mascota_fecha_idx
    ON citas (mascota_id, fecha_hora);

-- Filtrar por estado y, dentro de cada estado, ordenar por fecha.
CREATE INDEX citas_estado_fecha_idx
    ON citas (estado, fecha_hora);


-- =========================================================
-- FILTRO POR PERFIL EN LAS LECTURAS (operación R)
-- =========================================================
-- sp_crud_duenos, sp_crud_mascotas, sp_crud_citas y sp_crud_avisos
-- reciben p_filtro_dueno_id y/o p_filtro_veterinario_id. La API los
-- toma SIEMPRE de la cuenta de la sesión, nunca de lo que mande el
-- cliente. NULL = sin filtro (admin).
--   dueño        solo lo suyo: sus datos, sus mascotas, las citas y los
--                avisos de sus mascotas.
--   veterinario  sus citas; sus pacientes (mascotas con al menos una
--                cita con él, de cualquier fecha o estado) y los dueños
--                de esos pacientes.

-- =========================================================
-- PROCEDIMIENTO CRUD: DUEÑOS
-- =========================================================

CREATE PROCEDURE sp_crud_duenos(
    IN p_operacion CHAR(1),
    INOUT p_id INTEGER,
    IN p_nombre TEXT,
    IN p_telefono TEXT,
    IN p_correo TEXT,
    IN p_acepta_avisos BOOLEAN,
    IN p_busqueda TEXT,
    IN p_filtro_dueno_id INTEGER,
    IN p_filtro_veterinario_id INTEGER,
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
                  AND (p_filtro_dueno_id IS NULL OR d.id = p_filtro_dueno_id)
                  AND (p_filtro_veterinario_id IS NULL
                       OR EXISTS (
                           SELECT 1
                           FROM mascotas m
                           JOIN citas c
                               ON c.mascota_id = m.id
                           WHERE m.dueno_id = d.id
                             AND c.veterinario_id = p_filtro_veterinario_id
                       ))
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


-- =========================================================
-- PROCEDIMIENTO CRUD: VETERINARIOS
-- =========================================================

CREATE PROCEDURE sp_crud_veterinarios(
    IN p_operacion CHAR(1),
    INOUT p_id INTEGER,
    IN p_nombre TEXT,
    IN p_especialidad TEXT,
    INOUT p_resultado REFCURSOR
)
LANGUAGE plpgsql
AS $$
BEGIN
    CASE UPPER(p_operacion)

        WHEN 'C' THEN
            INSERT INTO veterinarios (nombre, especialidad)
            VALUES (p_nombre, p_especialidad)
            RETURNING id INTO p_id;

        WHEN 'R' THEN
            OPEN p_resultado FOR
                SELECT *
                FROM veterinarios
                WHERE p_id IS NULL OR id = p_id
                ORDER BY nombre;

        WHEN 'U' THEN
            UPDATE veterinarios
            SET nombre = p_nombre,
                especialidad = p_especialidad
            WHERE id = p_id;

        WHEN 'D' THEN
            DELETE FROM veterinarios
            WHERE id = p_id;

        ELSE
            RAISE EXCEPTION 'Operación no válida: %', p_operacion;

    END CASE;
END;
$$;


-- =========================================================
-- PROCEDIMIENTO CRUD: MASCOTAS
-- =========================================================

CREATE PROCEDURE sp_crud_mascotas(
    IN p_operacion CHAR(1),
    INOUT p_id INTEGER,
    IN p_dueno_id INTEGER,
    IN p_nombre TEXT,
    IN p_especie TEXT,
    IN p_raza TEXT,
    IN p_fecha_nacimiento DATE,
    IN p_busqueda TEXT,
    IN p_filtro_dueno_id INTEGER,
    IN p_filtro_veterinario_id INTEGER,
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
                  AND (p_filtro_dueno_id IS NULL OR m.dueno_id = p_filtro_dueno_id)
                  AND (p_filtro_veterinario_id IS NULL
                       OR EXISTS (
                           SELECT 1
                           FROM citas c
                           WHERE c.mascota_id = m.id
                             AND c.veterinario_id = p_filtro_veterinario_id
                       ))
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


-- =========================================================
-- PROCEDIMIENTO CRUD: CITAS
-- =========================================================

CREATE PROCEDURE sp_crud_citas(
    IN p_operacion CHAR(1),
    INOUT p_id INTEGER,
    IN p_mascota_id INTEGER,
    IN p_veterinario_id INTEGER,
    IN p_fecha_hora TIMESTAMPTZ,
    IN p_duracion_minutos INTEGER,
    IN p_motivo TEXT,
    IN p_estado TEXT,
    IN p_filtro_dueno_id INTEGER,
    IN p_filtro_veterinario_id INTEGER,
    INOUT p_resultado REFCURSOR
)
LANGUAGE plpgsql
AS $$
BEGIN
    CASE UPPER(p_operacion)

        WHEN 'C' THEN
            INSERT INTO citas (
                mascota_id,
                veterinario_id,
                fecha_hora,
                duracion_minutos,
                motivo,
                estado
            )
            VALUES (
                p_mascota_id,
                p_veterinario_id,
                p_fecha_hora,
                p_duracion_minutos,
                p_motivo,
                COALESCE(p_estado, 'programada')
            )
            RETURNING id INTO p_id;

        WHEN 'R' THEN
            OPEN p_resultado FOR
                SELECT
                    c.*,
                    v.nombre AS veterinario,
                    m.nombre AS mascota,
                    m.especie,
                    d.nombre AS dueno,
                    d.telefono
                FROM citas c
                JOIN veterinarios v
                    ON v.id = c.veterinario_id
                JOIN mascotas m
                    ON m.id = c.mascota_id
                JOIN duenos d
                    ON d.id = m.dueno_id
                WHERE (p_id IS NULL OR c.id = p_id)
                  AND (p_filtro_dueno_id IS NULL OR m.dueno_id = p_filtro_dueno_id)
                  AND (p_filtro_veterinario_id IS NULL
                       OR c.veterinario_id = p_filtro_veterinario_id)
                ORDER BY c.fecha_hora;

        WHEN 'U' THEN
            UPDATE citas
            SET mascota_id = p_mascota_id,
                veterinario_id = p_veterinario_id,
                fecha_hora = p_fecha_hora,
                duracion_minutos = p_duracion_minutos,
                motivo = p_motivo,
                estado = p_estado
            WHERE id = p_id;

        WHEN 'D' THEN
            DELETE FROM citas
            WHERE id = p_id;

        ELSE
            RAISE EXCEPTION 'Operación no válida: %', p_operacion;

    END CASE;
END;
$$;


-- =========================================================
-- RUT: DÍGITO VERIFICADOR
-- =========================================================
-- Calcula el dígito verificador (módulo 11) de la parte numérica de un
-- RUT: '0'..'9' o 'K'. Ej.: rut_digito_verificador(12345678) = '5'.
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

-- =========================================================
-- USUARIOS Y PERFILES
-- =========================================================
-- Perfiles:
--   admin        usuarios, respaldo, agenda, dueños, mascotas y avisos;
--                lee (pero no escribe) datos clínicos.
--   veterinario  sus citas y sus pacientes (mascotas con al menos una
--                cita con él); escribe antecedentes y registros
--                preventivos de esos pacientes.
--   dueno        solo lectura de sus datos, sus mascotas, sus citas,
--                su historial clínico y sus avisos.
-- Cada cuenta de dueño o veterinario está vinculada a una (y solo una)
-- persona: usuarios_vinculo_check obliga a esa coherencia.
-- rut_provisorio marca las cuentas creadas con un RUT generado por la
-- migración (70000000 + id / 80000000 + id) que el admin debe corregir.
-- password_hash guarda "scrypt$<sal>$<hash>". Las contraseñas en texto
-- plano (provisorias o antiguas) se convierten a scrypt en el login.
CREATE TABLE usuarios (
    id              INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    tipo            TEXT        NOT NULL
                                CONSTRAINT usuarios_tipo_check
                                CHECK (tipo IN ('admin', 'veterinario',
                                                'dueno')),
    rut             TEXT        NOT NULL
                                CHECK (rut ~ '^[0-9]{7,8}-[0-9Kk]$'),
    password_hash   TEXT        NOT NULL
                                CHECK (char_length(password_hash) > 0),
    creado_en       TIMESTAMPTZ NOT NULL DEFAULT now(),
    dueno_id        INTEGER
                                CONSTRAINT usuarios_dueno_id_key UNIQUE
                                CONSTRAINT usuarios_dueno_id_fkey
                                REFERENCES duenos (id)
                                ON DELETE RESTRICT,
    veterinario_id  INTEGER
                                CONSTRAINT usuarios_veterinario_id_key UNIQUE
                                CONSTRAINT usuarios_veterinario_id_fkey
                                REFERENCES veterinarios (id)
                                ON DELETE RESTRICT,
    rut_provisorio  BOOLEAN     NOT NULL DEFAULT false,

    CONSTRAINT usuarios_vinculo_check
        CHECK ((tipo = 'dueno'
                AND dueno_id IS NOT NULL AND veterinario_id IS NULL)
            OR (tipo = 'veterinario'
                AND veterinario_id IS NOT NULL AND dueno_id IS NULL)
            OR (tipo = 'admin'
                AND dueno_id IS NULL AND veterinario_id IS NULL))
);

-- ---------------------------------------------------------------------
-- Índices
-- ---------------------------------------------------------------------
-- Un RUT no puede repetirse, sin distinguir mayúsculas (k / K).
-- Este índice también sirve para buscar al usuario en el login.
CREATE UNIQUE INDEX usuarios_rut_unico
    ON usuarios (upper(rut));

-- Filtrar por tipo de usuario.
CREATE INDEX usuarios_tipo_idx
    ON usuarios (tipo);

-- =========================================================
-- PROCEDIMIENTO CRUD: USUARIOS
-- =========================================================
-- Operaciones:
--   C  crear usuario admin (las cuentas de dueño y veterinario se crean
--      junto con la persona: sp_alta_dueno y sp_alta_veterinario)
--   R  listar o leer usuario (sin password_hash), con el nombre de la
--      persona vinculada
--   L  buscar por RUT para el login (incluye password_hash)
--   U  cambiar RUT y/o contraseña; el valor NULL conserva el actual.
--      Si se indica un RUT, deja de ser provisorio. El tipo y el
--      vínculo no se cambian.
--   D  eliminar

CREATE PROCEDURE sp_crud_usuarios(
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


-- =========================================================
-- ALTAS CON CUENTA: DUEÑO Y VETERINARIO
-- =========================================================
-- Crean la persona y su cuenta de usuario en la misma transacción: si
-- el RUT ya existe (o falla cualquier otra regla) no queda nada creado.
-- p_id devuelve el id de la persona y p_usuario_id el de la cuenta.

CREATE PROCEDURE sp_alta_dueno(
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

CREATE PROCEDURE sp_alta_veterinario(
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


-- =========================================================
-- SESIONES
-- =========================================================
-- Se guarda solo el hash SHA-256 del token; el token en claro lo tiene
-- únicamente el navegador. Cada sesión dura 8 horas.
CREATE TABLE sesiones (
    id          INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    token_hash  TEXT        NOT NULL UNIQUE
                            CHECK (token_hash ~ '^[0-9a-f]{64}$'),
    usuario_id  INTEGER     NOT NULL
                            REFERENCES usuarios (id)
                            ON DELETE CASCADE,
    creada_en   TIMESTAMPTZ NOT NULL DEFAULT now(),
    expira_en   TIMESTAMPTZ NOT NULL
);

-- Cubre la FK usuario_id.
CREATE INDEX sesiones_usuario_idx
    ON sesiones (usuario_id);

-- =========================================================
-- PROCEDIMIENTO CRUD: SESIONES
-- =========================================================
-- Operaciones:
--   C  crear sesión (borra antes las vencidas)
--   L  buscar una sesión vigente por hash del token (devuelve el usuario)
--   D  cerrar sesión (borra por hash del token)

CREATE PROCEDURE sp_crud_sesiones(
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

-- =========================================================
-- ANTECEDENTES (historial clínico de la mascota)
-- =========================================================
-- Solo el veterinario agrega notas. No se editan ni se borran: el
-- historial se conserva completo, con autor y fecha. Si se elimina la
-- cuenta del autor, la nota se conserva con autor_id NULL ("autor
-- eliminado").
CREATE TABLE antecedentes (
    id          INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    mascota_id  INTEGER     NOT NULL
                            REFERENCES mascotas (id)
                            ON DELETE RESTRICT
                            ON UPDATE CASCADE,
    autor_id    INTEGER
                            CONSTRAINT antecedentes_autor_id_fkey
                            REFERENCES usuarios (id)
                            ON DELETE SET NULL,
    nota        TEXT        NOT NULL
                            CHECK (char_length(btrim(nota)) > 0),
    creado_en   TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Historial de una mascota, del más reciente al más antiguo.
CREATE INDEX antecedentes_mascota_idx
    ON antecedentes (mascota_id, creado_en DESC);

-- Cubre la FK autor_id.
CREATE INDEX antecedentes_autor_idx
    ON antecedentes (autor_id);

-- =========================================================
-- PROCEDIMIENTO CRUD: ANTECEDENTES
-- =========================================================
-- Operaciones:
--   C  agregar una nota
--   R  listar (por mascota y/o id), más reciente primero, con el RUT
--      del autor (NULL si su cuenta fue eliminada)
-- No hay U ni D a propósito.

CREATE PROCEDURE sp_crud_antecedentes(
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

-- =========================================================
-- REGISTROS PREVENTIVOS (vacunas y desparasitación)
-- =========================================================
CREATE TABLE registros_preventivos (
    id              INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    mascota_id      INTEGER     NOT NULL
                                REFERENCES mascotas (id)
                                ON DELETE RESTRICT
                                ON UPDATE CASCADE,
    tipo            TEXT        NOT NULL
                                CHECK (tipo IN ('vacuna', 'desparasitacion')),
    -- Fecha en que se aplicó. No puede ser futura (ver trigger).
    fecha           DATE        NOT NULL,
    -- NULL si se eliminó la cuenta del profesional (el registro se
    -- conserva).
    profesional_id  INTEGER
                                CONSTRAINT registros_preventivos_profesional_id_fkey
                                REFERENCES usuarios (id)
                                ON DELETE SET NULL,
    -- Fecha de la próxima dosis: origina los avisos de vencimiento.
    proxima_fecha   DATE        NOT NULL,
    creado_en       TIMESTAMPTZ NOT NULL DEFAULT now(),

    CONSTRAINT registros_preventivos_proxima_posterior
        CHECK (proxima_fecha > fecha)
);

-- Registros de una mascota, del más reciente al más antiguo.
CREATE INDEX registros_preventivos_mascota_idx
    ON registros_preventivos (mascota_id, fecha DESC);

-- Búsqueda de vencimientos próximos para generar avisos.
CREATE INDEX registros_preventivos_proxima_idx
    ON registros_preventivos (proxima_fecha);

-- Cubre la FK profesional_id.
CREATE INDEX registros_preventivos_profesional_idx
    ON registros_preventivos (profesional_id);

-- La fecha de aplicación no puede ser futura. Se valida con un trigger
-- porque un CHECK debe ser inmutable y la fecha de hoy no lo es.
-- "Hoy" es la fecha de Chile, sin depender de la zona horaria de la
-- base (UTC en Supabase).
CREATE FUNCTION registros_preventivos_validar_fecha()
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
--      del profesional (NULL si su cuenta fue eliminada)

CREATE PROCEDURE sp_crud_registros_preventivos(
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

-- =========================================================
-- AVISOS DE VENCIMIENTO
-- =========================================================
-- Un aviso por registro preventivo (registro_id UNIQUE): generar avisos
-- varias veces, o en paralelo, nunca los duplica.
--   pendiente   por gestionar (también tras "sin_respuesta", hasta la
--               fecha de revisión)
--   gestionado  el dueño confirmó
--   cerrado     el dueño rechazó
CREATE TABLE avisos (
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
    -- NULL si aún no se gestiona o si se eliminó la cuenta del
    -- responsable (la gestión se conserva).
    responsable_id  INTEGER
                                CONSTRAINT avisos_responsable_id_fkey
                                REFERENCES usuarios (id)
                                ON DELETE SET NULL,
    gestionado_en   TIMESTAMPTZ,
    fecha_revision  DATE,
    creado_en       TIMESTAMPTZ NOT NULL DEFAULT now(),

    -- Toda gestión registra la fecha. El responsable lo pone siempre
    -- sp_crud_avisos (U), pero puede quedar NULL si después se elimina
    -- su cuenta.
    CONSTRAINT avisos_gestion_con_responsable
        CHECK (resultado IS NULL OR gestionado_en IS NOT NULL),
    -- "sin_respuesta" exige una fecha de revisión.
    CONSTRAINT avisos_sin_respuesta_con_revision
        CHECK (resultado IS DISTINCT FROM 'sin_respuesta'
               OR fecha_revision IS NOT NULL)
);

-- Filtrar avisos por estado.
CREATE INDEX avisos_estado_idx
    ON avisos (estado);

-- Cubre la FK responsable_id.
CREATE INDEX avisos_responsable_idx
    ON avisos (responsable_id);

-- =========================================================
-- PROCEDIMIENTO: GENERAR AVISOS
-- =========================================================
-- Crea un aviso por cada registro preventivo que vence en los próximos
-- 30 días (o ya venció), si el dueño autorizó avisos y tiene teléfono o
-- correo. ON CONFLICT evita duplicados en reintentos o ejecuciones
-- simultáneas. Devuelve en p_creados cuántos avisos nuevos creó.

CREATE PROCEDURE sp_generar_avisos(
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

CREATE PROCEDURE sp_crud_avisos(
    IN p_operacion CHAR(1),
    INOUT p_id INTEGER,
    IN p_resultado_gestion TEXT,
    IN p_responsable_id INTEGER,
    IN p_fecha_revision DATE,
    IN p_filtro_dueno_id INTEGER,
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
                WHERE (p_id IS NULL OR a.id = p_id)
                  AND (p_filtro_dueno_id IS NULL OR d.id = p_filtro_dueno_id)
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

-- =========================================================
-- RESPALDO Y RESTAURACIÓN
-- =========================================================
-- El respaldo es un JSON con version, generado_en y el contenido de
-- cada tabla. Incluye usuarios con su tipo, hash de contraseña, vínculo
-- (dueno_id / veterinario_id) y rut_provisorio, para conservar los
-- perfiles. Las sesiones no se respaldan.
-- Versión 2: usuarios con perfiles. La versión 1 (anterior a los
-- perfiles) ya no se puede restaurar.

CREATE PROCEDURE sp_respaldo(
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

CREATE PROCEDURE sp_restaurar(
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

COMMIT;
