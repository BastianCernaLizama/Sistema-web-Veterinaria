import "dotenv/config";
import crypto from "node:crypto";
import { promisify } from "node:util";
import express from "express";
import cors from "cors";
import pg from "pg";

const scrypt = promisify(crypto.scrypt);

// Las columnas DATE se devuelven como texto "AAAA-MM-DD", sin convertirlas
// a Date de JavaScript (eso las desplazaba según la zona horaria).
pg.types.setTypeParser(pg.types.builtins.DATE, (valor) => valor);

const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: {
    rejectUnauthorized: false,
  },
});

const app = express();

// CORS_ORIGIN: URL del cliente publicado (p. ej. https://mi-app.vercel.app).
// Se pueden indicar varias separadas por comas. Si no está definida, se
// permite cualquier origen (útil para desarrollo local).
const corsOrigin = process.env.CORS_ORIGIN
  ? process.env.CORS_ORIGIN.split(",").map((o) => o.trim().replace(/\/+$/, "")).filter(Boolean)
  : null;

app.use(cors(corsOrigin ? { origin: corsOrigin } : undefined));

const CURSOR = "api_cursor";

// ---------------------------------------------------------
// ROLES
// ---------------------------------------------------------

const ADMIN = "admin";
const VETERINARIO = "veterinario";
const DUENO = "dueno";

const TODOS = [ADMIN, VETERINARIO, DUENO];

// ---------------------------------------------------------
// MANEJO DE ERRORES
// ---------------------------------------------------------

const h = (fn) => (req, res, next) =>
  fn(req, res, next).catch((e) => {
    console.error(e);

    if (e.code === "23P01" || e.code === "23505") {
      return res.status(409).json({
        error: "Ese horario ya está ocupado o el dato ya existe.",
      });
    }

    if (e.code === "23503") {
      return res.status(400).json({
        error: "El registro relacionado no existe o está siendo utilizado.",
      });
    }

    if (e.code === "P0002") {
      return res.status(404).json({
        error: "Registro no encontrado.",
      });
    }

    // 23514: regla de validación de la base. Si viene de un RAISE propio
    // (sin nombre de restricción), su mensaje ya está escrito en español.
    if (e.code === "23514") {
      return res.status(400).json({
        error: e.constraint
          ? "Los datos no cumplen las reglas de validación."
          : e.message,
      });
    }

    // Fechas o números con formato no válido.
    if (["22007", "22008", "22P02", "22003"].includes(e.code)) {
      return res.status(400).json({
        error: "Algún dato tiene un formato no válido.",
      });
    }

    res.status(500).json({
      error: "Error del servidor",
    });
  });

// ---------------------------------------------------------
// FUNCIÓN GENERAL PARA EJECUTAR PROCEDIMIENTOS
// ---------------------------------------------------------

async function ejecutarProcedimiento(procedimiento, parametros, leer = false) {
  const client = await pool.connect();

  // Tipos explícitos para que PostgreSQL pueda resolver
  // correctamente los procedimientos almacenados.
  const tipos = {
    sp_crud_duenos: [
      "char(1)",
      "integer",
      "text",
      "text",
      "text",
      "boolean",
      "text",
      "integer", // p_filtro_dueno_id
      "integer", // p_filtro_veterinario_id
      "refcursor",
    ],

    sp_crud_veterinarios: ["char(1)", "integer", "text", "text", "refcursor"],

    sp_crud_mascotas: [
      "char(1)",
      "integer",
      "integer",
      "text",
      "text",
      "text",
      "date",
      "text",
      "integer", // p_filtro_dueno_id
      "integer", // p_filtro_veterinario_id
      "refcursor",
    ],

    sp_crud_citas: [
      "char(1)",
      "integer",
      "integer",
      "integer",
      "timestamptz",
      "integer",
      "text",
      "text",
      "integer", // p_filtro_dueno_id
      "integer", // p_filtro_veterinario_id
      "refcursor",
    ],

    sp_crud_usuarios: [
      "char(1)",
      "integer",
      "text",
      "text",
      "text",
      "refcursor",
    ],

    sp_alta_dueno: [
      "integer",
      "text",
      "text",
      "text",
      "boolean",
      "text",
      "text",
      "integer",
    ],

    sp_alta_veterinario: ["integer", "text", "text", "text", "text", "integer"],

    sp_crud_sesiones: ["char(1)", "integer", "text", "integer", "refcursor"],

    sp_crud_antecedentes: [
      "char(1)",
      "integer",
      "integer",
      "integer",
      "text",
      "refcursor",
    ],

    sp_crud_registros_preventivos: [
      "char(1)",
      "integer",
      "integer",
      "text",
      "date",
      "integer",
      "date",
      "refcursor",
    ],

    sp_generar_avisos: ["integer"],

    sp_respaldo: ["jsonb"],

    sp_restaurar: ["jsonb", "jsonb"],

    sp_crud_avisos: [
      "char(1)",
      "integer",
      "text",
      "integer",
      "date",
      "integer", // p_filtro_dueno_id
      "refcursor",
    ],

    sp_resumen_eliminacion: ["text", "integer", "jsonb"],

    sp_eliminar_dueno: ["integer", "jsonb"],

    sp_eliminar_veterinario: ["integer", "jsonb"],

    sp_eliminar_usuario_admin: ["integer", "jsonb"],
  };

  try {
    const firma = tipos[procedimiento];

    if (!firma || firma.length !== parametros.length) {
      throw new Error(`Firma incorrecta para ${procedimiento}`);
    }

    await client.query("BEGIN");

    const placeholders = firma
      .map((tipo, i) => `$${i + 1}::${tipo}`)
      .join(", ");

    const resultado = await client.query(
      `CALL public.${procedimiento}(${placeholders})`,
      parametros,
    );

    let datos;

    if (leer) {
      const consulta = await client.query(`FETCH ALL FROM "${CURSOR}"`);

      datos = consulta.rows;
    } else {
      datos = resultado.rows[0];
    }

    await client.query("COMMIT");

    return datos;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

// ---------------------------------------------------------
// CONTRASEÑAS Y TOKENS
// ---------------------------------------------------------

// Formato guardado: "scrypt$<sal hex>$<hash hex>".
async function hashPassword(password) {
  const sal = crypto.randomBytes(16).toString("hex");
  const hash = await scrypt(password, sal, 64);
  return `scrypt$${sal}$${hash.toString("hex")}`;
}

const sha256 = (texto) => crypto.createHash("sha256").update(texto).digest();

// Devuelve { ok, antigua }. "antigua" indica que lo guardado era una
// contraseña en texto plano (anterior a scrypt) que hay que rehashear.
async function verificarPassword(password, guardado) {
  if (guardado.startsWith("scrypt$")) {
    const [, sal, hashHex] = guardado.split("$");
    const esperado = Buffer.from(hashHex || "", "hex");

    if (!sal || esperado.length === 0) {
      return { ok: false, antigua: false };
    }

    const calculado = await scrypt(password, sal, esperado.length);

    return { ok: crypto.timingSafeEqual(esperado, calculado), antigua: false };
  }

  // Texto plano: se comparan los SHA-256 para que ambos buffers tengan
  // el mismo largo y la comparación sea de tiempo constante.
  return {
    ok: crypto.timingSafeEqual(sha256(password), sha256(guardado)),
    antigua: true,
  };
}

const hashToken = (token) => sha256(token).toString("hex");

// ---------------------------------------------------------
// SESIÓN Y PERMISOS
// ---------------------------------------------------------

// Todas las rutas /api exigen una sesión válida, salvo el login.
app.use(
  "/api",
  h(async (req, res, next) => {
    if (req.method === "POST" && req.path === "/login") return next();

    const coincide = /^Bearer ([0-9a-f]{64})$/.exec(
      req.get("authorization") || "",
    );

    if (!coincide) {
      return res.status(401).json({ error: "Debes iniciar sesión." });
    }

    const tokenHash = hashToken(coincide[1]);

    const [usuario] = await ejecutarProcedimiento(
      "sp_crud_sesiones",
      ["L", null, tokenHash, null, CURSOR],
      true,
    );

    if (!usuario) {
      return res
        .status(401)
        .json({ error: "Tu sesión expiró. Inicia sesión de nuevo." });
    }

    // La base ya exige este vínculo (usuarios_vinculo_check); se vuelve a
    // comprobar porque sin él el filtro por perfil quedaría vacío.
    const vinculoOk =
      usuario.tipo === ADMIN ||
      (usuario.tipo === DUENO && usuario.dueno_id) ||
      (usuario.tipo === VETERINARIO && usuario.veterinario_id);

    if (!vinculoOk) {
      return res
        .status(403)
        .json({ error: "Tu perfil no tiene acceso a esta aplicación." });
    }

    req.usuario = usuario;
    req.tokenHash = tokenHash;
    next();
  }),
);

// Filtro por perfil para las lecturas: [p_filtro_dueno_id,
// p_filtro_veterinario_id]. Sale SIEMPRE de la cuenta de la sesión,
// nunca de lo que mande el cliente. [null, null] = todo (admin).
function alcance(usuario) {
  switch (usuario.tipo) {
    case ADMIN:
      return [null, null];
    case DUENO:
      return [usuario.dueno_id, null];
    case VETERINARIO:
      return [null, usuario.veterinario_id];
    default:
      // Nunca debería ocurrir (la sesión ya validó el perfil). Ante la
      // duda, un filtro que no coincide con nada.
      return [0, 0];
  }
}

// Mascota visible para el usuario de la sesión, o null si no existe o
// no es suya (la ruta responde 404 en ambos casos).
async function mascotaVisible(usuario, id) {
  const rows = await ejecutarProcedimiento(
    "sp_crud_mascotas",
    ["R", id, null, null, null, null, null, null, ...alcance(usuario), CURSOR],
    true,
  );
  return rows[0] ?? null;
}

const mascotaNoEncontrada = (res) =>
  res.status(404).json({ error: "Mascota no encontrada." });

// Deja pasar solo a los roles indicados (403 para el resto).
const permitir =
  (...roles) =>
  (req, res, next) => {
    if (!roles.includes(req.usuario?.tipo)) {
      return res
        .status(403)
        .json({ error: "No tienes permiso para realizar esta acción." });
    }

    next();
  };

// El cuerpo JSON se lee después de validar la sesión. La restauración
// lee su propio cuerpo (más grande) solo después de validar el rol.
const leerJson = express.json();
app.use((req, res, next) =>
  req.path === "/api/restaurar" ? next() : leerJson(req, res, next),
);

// ---------------------------------------------------------
// VETERINARIOS
// ---------------------------------------------------------

// ---------------------------------------------------------
// VALIDACIÓN COMÚN
// ---------------------------------------------------------

const texto = (valor) => (typeof valor === "string" ? valor.trim() : "");

// RUT: sin puntos ni espacios, K en mayúscula y con guion antes del
// dígito verificador ("12.345.678-k" -> "12345678-K").
function normalizarRut(valor) {
  const limpio = texto(valor).replace(/[.\s]/g, "").toUpperCase();
  if (limpio.includes("-") || limpio.length < 2) return limpio;
  return `${limpio.slice(0, -1)}-${limpio.slice(-1)}`;
}

// Dígito verificador (módulo 11) de la parte numérica del RUT.
function digitoVerificador(numero) {
  let suma = 0;
  let factor = 2;
  for (const d of String(numero).split("").reverse()) {
    suma += Number(d) * factor;
    factor = factor === 7 ? 2 : factor + 1;
  }
  const resto = 11 - (suma % 11);
  return resto === 11 ? "0" : resto === 10 ? "K" : String(resto);
}

// RUT ya normalizado con formato 12345678-9 y dígito verificador correcto.
function rutValido(rut) {
  const partes = /^(\d{7,8})-([\dK])$/.exec(rut);
  return Boolean(partes) && digitoVerificador(partes[1]) === partes[2];
}

const ERROR_RUT =
  "El RUT no es válido. Escríbelo con guion y dígito verificador, por ejemplo 12345678-5.";

const LARGO_MINIMO_PASSWORD = 8;
const ERROR_PASSWORD = `La contraseña debe tener al menos ${LARGO_MINIMO_PASSWORD} caracteres.`;

const passwordValida = (password) =>
  typeof password === "string" && password.length >= LARGO_MINIMO_PASSWORD;

// RUT y contraseña inicial de una cuenta nueva. Devuelve { error } o
// { rut, passwordHash }.
async function leerCuenta(body) {
  const rut = normalizarRut(body.rut);

  if (!rutValido(rut)) return { error: ERROR_RUT };
  if (!passwordValida(body.password)) return { error: ERROR_PASSWORD };

  return { rut, passwordHash: await hashPassword(body.password) };
}

// ---------------------------------------------------------
// VETERINARIOS
// ---------------------------------------------------------

app.get(
  "/api/veterinarios",
  permitir(ADMIN),
  h(async (_req, res) => {
    const rows = await ejecutarProcedimiento(
      "sp_crud_veterinarios",
      ["R", null, null, null, CURSOR],
      true,
    );

    res.json(rows);
  }),
);

// Crea el veterinario y su cuenta en una sola transacción.
app.post(
  "/api/veterinarios",
  permitir(ADMIN),
  h(async (req, res) => {
    const nombre = texto(req.body.nombre);
    const especialidad = texto(req.body.especialidad);

    if (!nombre || !especialidad) {
      return res.status(400).json({
        error: "El nombre y la especialidad del veterinario son obligatorios.",
      });
    }

    const cuenta = await leerCuenta(req.body);

    if (cuenta.error) {
      return res.status(400).json({ error: cuenta.error });
    }

    const resultado = await ejecutarProcedimiento("sp_alta_veterinario", [
      null,
      nombre,
      especialidad,
      cuenta.rut,
      cuenta.passwordHash,
      null,
    ]);

    res.status(201).json({
      id: resultado.p_id,
      usuario_id: resultado.p_usuario_id,
      nombre,
      especialidad,
      rut: cuenta.rut,
    });
  }),
);

const FECHA_VALIDA = /^\d{4}-\d{2}-\d{2}$/;

// Id numérico de la URL (/api/.../:id). Devuelve null si no es válido.
function idDeRuta(req) {
  const id = Number(req.params.id);
  return Number.isInteger(id) && id > 0 ? id : null;
}

const idNoValido = (res) =>
  res.status(400).json({ error: "El identificador no es válido." });

// "AAAA-MM-DD" que además existe en el calendario (rechaza 2025-02-30).
function fechaValida(valor) {
  if (typeof valor !== "string" || !FECHA_VALIDA.test(valor)) return false;
  const d = new Date(`${valor}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === valor;
}

// Fecha de hoy en Chile, "AAAA-MM-DD" (el servidor puede estar en UTC).
const hoyChile = () =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "America/Santiago" }).format(
    new Date(),
  );

// ---------------------------------------------------------
// DUEÑOS
// ---------------------------------------------------------

const limpiarTelefono = (t) => t.replace(/[\s()-]/g, "");
const TELEFONO_VALIDO = /^\+\d{11}$|^\d{9}$/;
const CORREO_VALIDO = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

// Valida los datos de un dueño (alta y edición). Devuelve
// { error } o { datos } ya limpios.
function leerDueno(body) {
  const nombre = texto(body.nombre);
  const telefono = limpiarTelefono(texto(body.telefono));
  const correo = texto(body.correo);

  if (!nombre) {
    return { error: "El nombre del dueño es obligatorio." };
  }

  if (telefono && !TELEFONO_VALIDO.test(telefono)) {
    return {
      error:
        "El teléfono debe ser +56 seguido de 9 dígitos (+56912345678) o 9 dígitos (912345678).",
    };
  }

  if (correo && !CORREO_VALIDO.test(correo)) {
    return {
      error: "Escribe un correo válido, por ejemplo nombre@dominio.cl.",
    };
  }

  return {
    datos: {
      nombre,
      telefono: telefono || null,
      correo: correo || null,
      acepta_avisos: body.acepta_avisos === true,
    },
  };
}

// GET /api/duenos?q=texto busca por nombre, correo o teléfono del dueño
// o por el nombre de sus mascotas. Admin: todos. Veterinario: los dueños
// de sus pacientes. Dueño: solo él mismo.
app.get(
  "/api/duenos",
  permitir(...TODOS),
  h(async (req, res) => {
    const rows = await ejecutarProcedimiento(
      "sp_crud_duenos",
      [
        "R",
        null,
        null,
        null,
        null,
        null,
        texto(req.query.q) || null,
        ...alcance(req.usuario),
        CURSOR,
      ],
      true,
    );

    res.json(rows);
  }),
);

// Crea el dueño y su cuenta en una sola transacción.
app.post(
  "/api/duenos",
  permitir(ADMIN),
  h(async (req, res) => {
    const { error, datos } = leerDueno(req.body);

    if (error) {
      return res.status(400).json({ error });
    }

    const cuenta = await leerCuenta(req.body);

    if (cuenta.error) {
      return res.status(400).json({ error: cuenta.error });
    }

    const resultado = await ejecutarProcedimiento("sp_alta_dueno", [
      null,
      datos.nombre,
      datos.telefono,
      datos.correo,
      datos.acepta_avisos,
      cuenta.rut,
      cuenta.passwordHash,
      null,
    ]);

    res.status(201).json({
      id: resultado.p_id,
      usuario_id: resultado.p_usuario_id,
      rut: cuenta.rut,
      ...datos,
    });
  }),
);

app.put(
  "/api/duenos/:id",
  permitir(ADMIN),
  h(async (req, res) => {
    const id = idDeRuta(req);
    if (!id) return idNoValido(res);

    const { error, datos } = leerDueno(req.body);

    if (error) {
      return res.status(400).json({ error });
    }

    await ejecutarProcedimiento("sp_crud_duenos", [
      "U",
      id,
      datos.nombre,
      datos.telefono,
      datos.correo,
      datos.acepta_avisos,
      null,
      null,
      null,
      null,
    ]);

    res.json({ id, ...datos });
  }),
);

// ---------------------------------------------------------
// MASCOTAS
// ---------------------------------------------------------

// Valida los datos de una mascota (alta y edición).
function leerMascota(body) {
  const dueno_id = Number(body.dueno_id);
  const nombre = texto(body.nombre);
  const fecha_nacimiento = texto(body.fecha_nacimiento) || null;

  if (!Number.isInteger(dueno_id) || dueno_id <= 0 || !nombre) {
    return { error: "El dueño y el nombre de la mascota son obligatorios." };
  }

  if (fecha_nacimiento && !FECHA_VALIDA.test(fecha_nacimiento)) {
    return { error: "La fecha de nacimiento no es válida." };
  }

  return {
    datos: {
      dueno_id,
      nombre,
      especie: texto(body.especie) || "Perro",
      raza: texto(body.raza) || null,
      fecha_nacimiento,
    },
  };
}

// GET /api/mascotas?q=texto busca por nombre de la mascota o por nombre,
// correo o teléfono del dueño. Admin: todas. Veterinario: sus pacientes
// (mascotas con al menos una cita con él). Dueño: las suyas.
app.get(
  "/api/mascotas",
  permitir(...TODOS),
  h(async (req, res) => {
    const rows = await ejecutarProcedimiento(
      "sp_crud_mascotas",
      [
        "R",
        null,
        null,
        null,
        null,
        null,
        null,
        texto(req.query.q) || null,
        ...alcance(req.usuario),
        CURSOR,
      ],
      true,
    );

    res.json(rows);
  }),
);

app.post(
  "/api/mascotas",
  permitir(ADMIN),
  h(async (req, res) => {
    const { error, datos } = leerMascota(req.body);

    if (error) {
      return res.status(400).json({ error });
    }

    const resultado = await ejecutarProcedimiento("sp_crud_mascotas", [
      "C",
      null,
      datos.dueno_id,
      datos.nombre,
      datos.especie,
      datos.raza,
      datos.fecha_nacimiento,
      null,
      null,
      null,
      null,
    ]);

    res.status(201).json({ id: resultado.p_id, ...datos });
  }),
);

app.put(
  "/api/mascotas/:id",
  permitir(ADMIN),
  h(async (req, res) => {
    const id = idDeRuta(req);
    if (!id) return idNoValido(res);

    const { error, datos } = leerMascota(req.body);

    if (error) {
      return res.status(400).json({ error });
    }

    await ejecutarProcedimiento("sp_crud_mascotas", [
      "U",
      id,
      datos.dueno_id,
      datos.nombre,
      datos.especie,
      datos.raza,
      datos.fecha_nacimiento,
      null,
      null,
      null,
      null,
    ]);

    res.json({ id, ...datos });
  }),
);

// ---------------------------------------------------------
// ANTECEDENTES (datos clínicos)
// ---------------------------------------------------------

// Lectura: todos los perfiles, solo de mascotas visibles para el usuario
// (404 si no). Más reciente primero, con RUT del autor (al dueño no se
// le muestra el RUT del personal).
app.get(
  "/api/mascotas/:id/antecedentes",
  permitir(...TODOS),
  h(async (req, res) => {
    const id = idDeRuta(req);
    if (!id) return idNoValido(res);

    if (!(await mascotaVisible(req.usuario, id))) {
      return mascotaNoEncontrada(res);
    }

    const rows = await ejecutarProcedimiento(
      "sp_crud_antecedentes",
      ["R", null, id, null, null, CURSOR],
      true,
    );

    res.json(
      req.usuario.tipo === DUENO
        ? rows.map(({ autor_id, autor_rut, ...resto }) => resto)
        : rows,
    );
  }),
);

// Escritura: solo el veterinario y solo en sus pacientes (404 si no).
// El autor sale de la sesión.
app.post(
  "/api/mascotas/:id/antecedentes",
  permitir(VETERINARIO),
  h(async (req, res) => {
    const id = idDeRuta(req);
    if (!id) return idNoValido(res);

    if (!(await mascotaVisible(req.usuario, id))) {
      return mascotaNoEncontrada(res);
    }

    const nota = texto(req.body.nota);

    if (!nota) {
      return res.status(400).json({ error: "La nota no puede estar vacía." });
    }

    const resultado = await ejecutarProcedimiento("sp_crud_antecedentes", [
      "C",
      null,
      id,
      req.usuario.id,
      nota,
      null,
    ]);

    res.status(201).json({
      id: resultado.p_id,
      mascota_id: id,
      nota,
      autor_id: req.usuario.id,
      autor_rut: req.usuario.rut,
    });
  }),
);

// ---------------------------------------------------------
// REGISTROS PREVENTIVOS (vacunas y desparasitación)
// ---------------------------------------------------------

const TIPOS_PREVENTIVOS = ["vacuna", "desparasitacion"];

// Lectura: todos los perfiles, solo de mascotas visibles (404 si no).
app.get(
  "/api/mascotas/:id/preventivos",
  permitir(...TODOS),
  h(async (req, res) => {
    const id = idDeRuta(req);
    if (!id) return idNoValido(res);

    if (!(await mascotaVisible(req.usuario, id))) {
      return mascotaNoEncontrada(res);
    }

    const rows = await ejecutarProcedimiento(
      "sp_crud_registros_preventivos",
      ["R", null, id, null, null, null, null, CURSOR],
      true,
    );

    res.json(
      req.usuario.tipo === DUENO
        ? rows.map(({ profesional_id, profesional_rut, ...resto }) => resto)
        : rows,
    );
  }),
);

// Escritura: solo el veterinario y solo en sus pacientes (404 si no).
// El profesional sale de la sesión.
app.post(
  "/api/mascotas/:id/preventivos",
  permitir(VETERINARIO),
  h(async (req, res) => {
    const id = idDeRuta(req);
    if (!id) return idNoValido(res);

    if (!(await mascotaVisible(req.usuario, id))) {
      return mascotaNoEncontrada(res);
    }

    const { tipo, fecha, proxima_fecha } = req.body;

    if (!TIPOS_PREVENTIVOS.includes(tipo)) {
      return res
        .status(400)
        .json({ error: "El tipo debe ser vacuna o desparasitación." });
    }

    if (!fechaValida(fecha) || !fechaValida(proxima_fecha)) {
      return res.status(400).json({
        error: "Indica una fecha de aplicación y una próxima fecha válidas.",
      });
    }

    if (fecha > hoyChile()) {
      return res
        .status(400)
        .json({ error: "La fecha de aplicación no puede ser futura." });
    }

    if (proxima_fecha <= fecha) {
      return res.status(400).json({
        error: "La próxima fecha debe ser posterior a la fecha de aplicación.",
      });
    }

    const resultado = await ejecutarProcedimiento(
      "sp_crud_registros_preventivos",
      ["C", null, id, tipo, fecha, req.usuario.id, proxima_fecha, null],
    );

    res.status(201).json({
      id: resultado.p_id,
      mascota_id: id,
      tipo,
      fecha,
      proxima_fecha,
      profesional_id: req.usuario.id,
      profesional_rut: req.usuario.rut,
    });
  }),
);

// ---------------------------------------------------------
// AVISOS DE VENCIMIENTO
// ---------------------------------------------------------

const RESULTADOS_AVISO = ["confirmado", "sin_respuesta", "rechazado"];

// Crea los avisos de los registros que vencen en 30 días o menos (o ya
// vencieron). No duplica: es seguro ejecutarlo muchas veces.
async function generarAvisos() {
  const resultado = await ejecutarProcedimiento("sp_generar_avisos", [null]);
  return resultado.p_creados;
}

// Admin: todos. Dueño: los de sus mascotas, con estado, fecha y
// resultado, sin el responsable de la gestión.
const CAMPOS_AVISO_DUENO = [
  "id",
  "mascota_id",
  "mascota",
  "tipo",
  "proxima_fecha",
  "estado",
  "resultado",
  "fecha_revision",
  "gestionado_en",
  "creado_en",
];

app.get(
  "/api/avisos",
  permitir(ADMIN, DUENO),
  h(async (req, res) => {
    const [filtroDueno] = alcance(req.usuario);

    const rows = await ejecutarProcedimiento(
      "sp_crud_avisos",
      ["R", null, null, null, null, filtroDueno, CURSOR],
      true,
    );

    res.json(
      req.usuario.tipo === DUENO
        ? rows.map((a) =>
            Object.fromEntries(CAMPOS_AVISO_DUENO.map((k) => [k, a[k]])),
          )
        : rows,
    );
  }),
);

app.post(
  "/api/avisos/generar",
  permitir(ADMIN),
  h(async (_req, res) => {
    res.json({ creados: await generarAvisos() });
  }),
);

// Registra el resultado de la gestión. El responsable sale de la sesión.
app.patch(
  "/api/avisos/:id/resultado",
  permitir(ADMIN),
  h(async (req, res) => {
    const id = idDeRuta(req);
    if (!id) return idNoValido(res);

    const { resultado, fecha_revision } = req.body;

    if (!RESULTADOS_AVISO.includes(resultado)) {
      return res.status(400).json({
        error: "El resultado debe ser confirmado, sin respuesta o rechazado.",
      });
    }

    if (
      resultado === "sin_respuesta" &&
      (!fechaValida(fecha_revision) || fecha_revision <= hoyChile())
    ) {
      return res.status(400).json({
        error: "Indica una fecha de revisión futura.",
      });
    }

    await ejecutarProcedimiento("sp_crud_avisos", [
      "U",
      id,
      resultado,
      req.usuario.id,
      resultado === "sin_respuesta" ? fecha_revision : null,
      null,
      null,
    ]);

    const [aviso] = await ejecutarProcedimiento(
      "sp_crud_avisos",
      ["R", id, null, null, null, null, CURSOR],
      true,
    );

    res.json(aviso);
  }),
);

// ---------------------------------------------------------
// CITAS
// ---------------------------------------------------------

// Admin: todas. Veterinario: las suyas. Dueño: las de sus mascotas.
// ?desde=ISO deja solo las citas desde ese instante (la Agenda envía el
// inicio del día, para incluir las de hoy que ya comenzaron y poder
// marcar la asistencia). Sin "desde" se devuelven todas, pasadas y
// futuras.
app.get(
  "/api/citas",
  permitir(...TODOS),
  h(async (req, res) => {
    const desde = req.query.desde ? new Date(req.query.desde) : null;

    if (desde && Number.isNaN(desde.getTime())) {
      return res.status(400).json({
        error: "La fecha de consulta no es válida.",
      });
    }

    const rows = await ejecutarProcedimiento(
      "sp_crud_citas",
      [
        "R",
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        ...alcance(req.usuario),
        CURSOR,
      ],
      true,
    );

    res.json(
      desde ? rows.filter((cita) => new Date(cita.fecha_hora) >= desde) : rows,
    );
  }),
);

app.post(
  "/api/citas",
  permitir(ADMIN),
  h(async (req, res) => {
    const { mascota_id, veterinario_id, fecha_hora, duracion_minutos, motivo } =
      req.body;

    if (!mascota_id || !veterinario_id || !fecha_hora || !motivo) {
      return res.status(400).json({
        error: "Completa todos los campos obligatorios.",
      });
    }

    if (new Date(fecha_hora) < new Date()) {
      return res.status(400).json({
        error: "La fecha debe ser futura.",
      });
    }

    const resultado = await ejecutarProcedimiento("sp_crud_citas", [
      "C",
      null,
      Number(mascota_id),
      Number(veterinario_id),
      fecha_hora,
      Number(duracion_minutos || 30),
      motivo.trim(),
      "programada",
      null,
      null,
      null,
    ]);

    res.status(201).json({
      id: resultado.p_id,
      mascota_id: Number(mascota_id),
      veterinario_id: Number(veterinario_id),
      fecha_hora,
      duracion_minutos: Number(duracion_minutos || 30),
      motivo: motivo.trim(),
      estado: "programada",
    });
  }),
);

// ---------------------------------------------------------
// CANCELAR CITA
// ---------------------------------------------------------

app.patch(
  "/api/citas/:id/cancelar",
  permitir(ADMIN),
  h(async (req, res) => {
    const id = Number(req.params.id);

    // Primero obtenemos los datos actuales de la cita.
    const citas = await ejecutarProcedimiento(
      "sp_crud_citas",
      ["R", id, null, null, null, null, null, null, null, null, CURSOR],
      true,
    );

    const cita = citas[0];

    if (!cita) {
      return res.status(404).json({
        error: "Cita no encontrada.",
      });
    }

    // Actualizamos conservando los demás datos.
    await ejecutarProcedimiento("sp_crud_citas", [
      "U",
      id,
      cita.mascota_id,
      cita.veterinario_id,
      cita.fecha_hora,
      cita.duracion_minutos,
      cita.motivo,
      "cancelada",
      null,
      null,
      null,
    ]);

    res.json({ ok: true });
  }),
);

// ---------------------------------------------------------
// ACTUALIZAR ESTADO DE LA CITA (ASISTENCIA)
// ---------------------------------------------------------

app.patch(
  "/api/citas/:id/estado",
  permitir(ADMIN),
  h(async (req, res) => {
    const id = Number(req.params.id);
    const { estado } = req.body;

    const estadosPermitidos = ["completada", "no_asistio"];

    if (!estadosPermitidos.includes(estado)) {
      return res.status(400).json({
        error: "El estado indicado no es válido.",
      });
    }

    // Recuperamos la cita actual.
    const citas = await ejecutarProcedimiento(
      "sp_crud_citas",
      ["R", id, null, null, null, null, null, null, null, null, CURSOR],
      true,
    );

    const cita = citas[0];

    if (!cita) {
      return res.status(404).json({
        error: "Cita no encontrada.",
      });
    }

    // Actualizamos únicamente el estado, manteniendo los demás datos.
    await ejecutarProcedimiento("sp_crud_citas", [
      "U",
      id,
      cita.mascota_id,
      cita.veterinario_id,
      cita.fecha_hora,
      cita.duracion_minutos,
      cita.motivo,
      estado,
      null,
      null,
      null,
    ]);

    res.json({ ok: true, estado });
  }),
);

// ---------------------------------------------------------
// USUARIOS
// ---------------------------------------------------------

// Todas solo admin. Las cuentas de dueño y veterinario se crean junto
// con la persona (POST /api/duenos y POST /api/veterinarios).

// Lista con RUT, perfil, nombre de la persona y marca de RUT provisorio.
app.get(
  "/api/usuarios",
  permitir(ADMIN),
  h(async (_req, res) => {
    const rows = await ejecutarProcedimiento(
      "sp_crud_usuarios",
      ["R", null, null, null, null, CURSOR],
      true,
    );

    res.json(rows);
  }),
);

// Crea otro administrador.
app.post(
  "/api/usuarios",
  permitir(ADMIN),
  h(async (req, res) => {
    const cuenta = await leerCuenta(req.body);

    if (cuenta.error) {
      return res.status(400).json({ error: cuenta.error });
    }

    const resultado = await ejecutarProcedimiento("sp_crud_usuarios", [
      "C",
      null,
      ADMIN,
      cuenta.rut,
      cuenta.passwordHash,
      null,
    ]);

    res.status(201).json({ id: resultado.p_id, tipo: ADMIN, rut: cuenta.rut });
  }),
);

// Cambia el RUT de cualquier usuario; deja de ser provisorio.
app.patch(
  "/api/usuarios/:id/rut",
  permitir(ADMIN),
  h(async (req, res) => {
    const id = idDeRuta(req);
    if (!id) return idNoValido(res);

    const rut = normalizarRut(req.body.rut);

    if (!rutValido(rut)) {
      return res.status(400).json({ error: ERROR_RUT });
    }

    await ejecutarProcedimiento("sp_crud_usuarios", [
      "U",
      id,
      null,
      rut,
      null,
      null,
    ]);

    res.json({ id, rut, rut_provisorio: false });
  }),
);

// Asigna una contraseña nueva a cualquier usuario.
app.patch(
  "/api/usuarios/:id/password",
  permitir(ADMIN),
  h(async (req, res) => {
    const id = idDeRuta(req);
    if (!id) return idNoValido(res);

    if (!passwordValida(req.body.password)) {
      return res.status(400).json({ error: ERROR_PASSWORD });
    }

    await ejecutarProcedimiento("sp_crud_usuarios", [
      "U",
      id,
      null,
      null,
      await hashPassword(req.body.password),
      null,
    ]);

    res.json({ ok: true });
  }),
);

// ---------------------------------------------------------
// ELIMINAR DUEÑOS, VETERINARIOS Y ADMINISTRADORES (solo admin)
// ---------------------------------------------------------

// Borrado en cascada e irreversible. Va por POST con cuerpo JSON
// { password } (nunca en la URL): la contraseña es la del admin de la
// SESIÓN y se verifica igual que en el login. No se registra en logs.

// Responde 400/403 y devuelve false si la contraseña falta o no coincide.
async function confirmarPassword(req, res) {
  const password = req.body?.password;

  if (typeof password !== "string" || !password) {
    res.status(400).json({ error: "Ingresa tu contraseña para confirmar." });
    return false;
  }

  const [cuenta] = await ejecutarProcedimiento(
    "sp_crud_usuarios",
    ["L", null, null, req.usuario.rut, null, CURSOR],
    true,
  );

  const ok =
    cuenta?.id === req.usuario.id &&
    (await verificarPassword(password, cuenta.password_hash)).ok;

  if (!ok) {
    res
      .status(403)
      .json({ error: "La contraseña es incorrecta. No se eliminó nada." });
    return false;
  }

  return true;
}

// Conteos para la confirmación (no borra nada). tipo: "dueno" | "veterinario".
const rutaResumenEliminacion = (tipo) =>
  h(async (req, res) => {
    const id = idDeRuta(req);
    if (!id) return idNoValido(res);

    const { p_resumen } = await ejecutarProcedimiento(
      "sp_resumen_eliminacion",
      [tipo, id, null],
    );

    res.json(p_resumen);
  });

// Elimina con el procedimiento indicado y responde 200 con el resumen de
// lo eliminado. P0002 (no existe) -> 404 vía h().
const rutaEliminar = (procedimiento) =>
  h(async (req, res) => {
    const id = idDeRuta(req);
    if (!id) return idNoValido(res);

    if (procedimiento === "sp_eliminar_usuario_admin" && id === req.usuario.id) {
      return res
        .status(400)
        .json({ error: "No puedes eliminar tu propia cuenta." });
    }

    if (!(await confirmarPassword(req, res))) return;

    const { p_resumen } = await ejecutarProcedimiento(procedimiento, [
      id,
      null,
    ]);

    res.json({ ok: true, eliminado: p_resumen });
  });

app.get(
  "/api/duenos/:id/resumen-eliminacion",
  permitir(ADMIN),
  rutaResumenEliminacion("dueno"),
);

app.get(
  "/api/veterinarios/:id/resumen-eliminacion",
  permitir(ADMIN),
  rutaResumenEliminacion("veterinario"),
);

// Dueño: su cuenta, sus mascotas y sus citas, antecedentes, registros
// preventivos y avisos.
app.post(
  "/api/duenos/:id/eliminar",
  permitir(ADMIN),
  rutaEliminar("sp_eliminar_dueno"),
);

// Veterinario: su cuenta y sus citas. Lo que escribió queda sin autor.
app.post(
  "/api/veterinarios/:id/eliminar",
  permitir(ADMIN),
  rutaEliminar("sp_eliminar_veterinario"),
);

// Solo cuentas de tipo admin (otro tipo -> 404). Ni uno mismo ni el
// último administrador.
app.post(
  "/api/usuarios/:id/eliminar",
  permitir(ADMIN),
  rutaEliminar("sp_eliminar_usuario_admin"),
);

// ---------------------------------------------------------
// RESPALDO Y RESTAURACIÓN (solo admin)
// ---------------------------------------------------------

// Versión 2: usuarios con perfiles (dueno_id, veterinario_id,
// rut_provisorio). Debe coincidir con sp_respaldo.
const VERSION_RESPALDO = 2;

const TABLAS_RESPALDO = [
  "duenos",
  "veterinarios",
  "mascotas",
  "citas",
  "usuarios",
  "antecedentes",
  "registros_preventivos",
  "avisos",
];

app.get(
  "/api/respaldo",
  permitir(ADMIN),
  h(async (_req, res) => {
    const { p_datos } = await ejecutarProcedimiento("sp_respaldo", [null]);

    res.json(p_datos);
  }),
);

app.post(
  "/api/restaurar",
  permitir(ADMIN),
  express.json({ limit: "20mb" }),
  h(async (req, res) => {
    const { confirmar, respaldo } = req.body ?? {};

    if (confirmar !== "RESTAURAR") {
      return res.status(400).json({
        error: 'Para restaurar debes confirmar escribiendo "RESTAURAR".',
      });
    }

    if (respaldo?.version === 1) {
      return res.status(400).json({
        error:
          "El respaldo es del formato 1 (anterior a los perfiles admin, veterinario y dueño) y no se puede restaurar. Genera un respaldo nuevo.",
      });
    }

    const valido =
      respaldo &&
      typeof respaldo === "object" &&
      respaldo.version === VERSION_RESPALDO &&
      TABLAS_RESPALDO.every((t) => Array.isArray(respaldo[t]));

    if (!valido) {
      return res.status(400).json({
        error: "El archivo no tiene la estructura de un respaldo válido.",
      });
    }

    // Todo ocurre en una sola transacción: si algo falla, ROLLBACK.
    const { p_resumen } = await ejecutarProcedimiento("sp_restaurar", [
      JSON.stringify(respaldo),
      null,
    ]);

    res.json({ ok: true, restaurado: p_resumen });
  }),
);

// ---------------------------------------------------------
// LOGIN Y LOGOUT
// ---------------------------------------------------------

app.post(
  "/api/login",
  h(async (req, res) => {
    const { rut, password } = req.body ?? {};

    if (
      typeof rut !== "string" ||
      typeof password !== "string" ||
      !rut.trim() ||
      !password
    ) {
      return res
        .status(400)
        .json({ error: "RUT y contraseña son obligatorios." });
    }

    const [usuario] = await ejecutarProcedimiento(
      "sp_crud_usuarios",
      ["L", null, null, normalizarRut(rut), null, CURSOR],
      true,
    );

    if (!usuario) {
      // Se calcula un hash igual, para que el tiempo de respuesta no
      // delate si el RUT existe.
      await hashPassword(password);
      return res.status(401).json({ error: "RUT o contraseña incorrectos." });
    }

    const { ok, antigua } = await verificarPassword(
      password,
      usuario.password_hash,
    );

    if (!ok) {
      return res.status(401).json({ error: "RUT o contraseña incorrectos." });
    }

    // Contraseña en texto plano (antigua o provisoria): se guarda
    // hasheada. El RUT va en NULL para no cambiarlo ni quitarle la marca
    // de provisorio.
    if (antigua) {
      await ejecutarProcedimiento("sp_crud_usuarios", [
        "U",
        usuario.id,
        null,
        null,
        await hashPassword(password),
        null,
      ]);
    }

    const token = crypto.randomBytes(32).toString("hex");

    await ejecutarProcedimiento("sp_crud_sesiones", [
      "C",
      null,
      hashToken(token),
      usuario.id,
      null,
    ]);

    res.json({
      token,
      id: usuario.id,
      tipo: usuario.tipo,
      rut: usuario.rut,
      nombre: usuario.nombre,
    });
  }),
);

// Cualquier usuario con sesión puede cerrarla.
app.post(
  "/api/logout",
  h(async (req, res) => {
    await ejecutarProcedimiento("sp_crud_sesiones", [
      "D",
      null,
      req.tokenHash,
      null,
      null,
    ]);

    res.json({ ok: true });
  }),
);

// ---------------------------------------------------------
// INICIAR SERVIDOR
// ---------------------------------------------------------

// Errores del lector de JSON (cuerpo mal formado o demasiado grande).
app.use((err, _req, res, _next) => {
  // Un JSON mal formado no se registra completo: su mensaje y err.body
  // incluyen el texto recibido, que puede traer una contraseña.
  console.error(
    err.type === "entity.parse.failed" ? "Cuerpo JSON mal formado." : err,
  );

  res.status(err.status || 500).json({
    error:
      err.type === "entity.too.large"
        ? "El contenido enviado es demasiado grande."
        : err.status === 400
          ? "La solicitud no tiene un formato válido."
          : "Error del servidor",
  });
});

const port = process.env.PORT || 3001;

// Generación automática de avisos: al iniciar y luego cada 24 horas.
function generarAvisosProgramado() {
  generarAvisos()
    .then((creados) => console.log(`Avisos generados: ${creados}`))
    .catch((e) => console.error("No se pudieron generar los avisos:", e.message));
}

app.listen(port, () => {
  console.log(`API en http://localhost:${port}`);

  generarAvisosProgramado();
  setInterval(generarAvisosProgramado, 24 * 60 * 60 * 1000);
});
