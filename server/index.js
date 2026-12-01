import "dotenv/config";
import express from "express";
import cors from "cors";
import pg from "pg";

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
app.use(express.json());

const CURSOR = "api_cursor";

// ---------------------------------------------------------
// MANEJO DE ERRORES
// ---------------------------------------------------------

const h = (fn) => (req, res) =>
  fn(req, res).catch((e) => {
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
    sp_crud_duenos: ["char(1)", "integer", "text", "text", "text", "refcursor"],

    sp_crud_veterinarios: ["char(1)", "integer", "text", "text", "refcursor"],

    sp_crud_mascotas: [
      "char(1)",
      "integer",
      "integer",
      "text",
      "text",
      "text",
      "date",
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
// VETERINARIOS
// ---------------------------------------------------------

app.get(
  "/api/veterinarios",
  h(async (_req, res) => {
    const rows = await ejecutarProcedimiento(
      "sp_crud_veterinarios",
      ["R", null, null, null, CURSOR],
      true,
    );

    res.json(rows);
  }),
);

app.post(
  "/api/veterinarios",
  h(async (req, res) => {
    const { nombre, especialidad } = req.body;

    if (!nombre || !nombre.trim() || !especialidad || !especialidad.trim()) {
      return res.status(400).json({
        error: "El nombre y la especialidad del veterinario son obligatorios.",
      });
    }

    const resultado = await ejecutarProcedimiento("sp_crud_veterinarios", [
      "C",
      null,
      nombre.trim(),
      especialidad.trim(),
      null,
    ]);

    res.status(201).json({
      id: resultado.p_id,
      nombre: nombre.trim(),
      especialidad: especialidad.trim(),
    });
  }),
);

// ---------------------------------------------------------
// DUEÑOS
// ---------------------------------------------------------

app.get(
  "/api/duenos",
  h(async (_req, res) => {
    const rows = await ejecutarProcedimiento(
      "sp_crud_duenos",
      ["R", null, null, null, null, CURSOR],
      true,
    );

    res.json(rows);
  }),
);

app.post(
  "/api/duenos",
  h(async (req, res) => {
    const { nombre, telefono, correo } = req.body;

    if (!nombre || !nombre.trim()) {
      return res.status(400).json({
        error: "El nombre del dueño es obligatorio.",
      });
    }

    const resultado = await ejecutarProcedimiento("sp_crud_duenos", [
      "C",
      null,
      nombre.trim(),
      telefono || null,
      correo || null,
      null,
    ]);

    res.status(201).json({
      id: resultado.p_id,
      nombre: nombre.trim(),
      telefono: telefono || null,
      correo: correo || null,
    });
  }),
);

// ---------------------------------------------------------
// MASCOTAS
// ---------------------------------------------------------

app.get(
  "/api/mascotas",
  h(async (_req, res) => {
    const rows = await ejecutarProcedimiento(
      "sp_crud_mascotas",
      ["R", null, null, null, null, null, null, CURSOR],
      true,
    );

    res.json(rows);
  }),
);

app.post(
  "/api/mascotas",
  h(async (req, res) => {
    const { dueno_id, nombre, especie, raza, fecha_nacimiento } = req.body;

    if (!dueno_id || !nombre || !nombre.trim()) {
      return res.status(400).json({
        error: "El dueño y el nombre de la mascota son obligatorios.",
      });
    }

    const resultado = await ejecutarProcedimiento("sp_crud_mascotas", [
      "C",
      null,
      Number(dueno_id),
      nombre.trim(),
      especie || "Perro",
      raza || null,
      fecha_nacimiento || null,
      null,
    ]);

    res.status(201).json({
      id: resultado.p_id,
      dueno_id: Number(dueno_id),
      nombre: nombre.trim(),
      especie: especie || "Perro",
      raza: raza || null,
      fecha_nacimiento: fecha_nacimiento || null,
    });
  }),
);

// ---------------------------------------------------------
// CITAS
// ---------------------------------------------------------

app.get(
  "/api/citas",
  h(async (req, res) => {
    const rows = await ejecutarProcedimiento(
      "sp_crud_citas",
      ["R", null, null, null, null, null, null, null, CURSOR],
      true,
    );

    // React envía el inicio del día mediante el parámetro "desde".
    // Se incluyen las citas de hoy y las futuras, incluso si ya
    // comenzaron, para poder marcar la asistencia.
    const desde = req.query.desde ? new Date(req.query.desde) : new Date();

    if (Number.isNaN(desde.getTime())) {
      return res.status(400).json({
        error: "La fecha de consulta no es válida.",
      });
    }

    const filtradas = rows.filter((cita) => new Date(cita.fecha_hora) >= desde);

    res.json(filtradas);
  }),
);

app.post(
  "/api/citas",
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
  h(async (req, res) => {
    const id = Number(req.params.id);

    // Primero obtenemos los datos actuales de la cita.
    const citas = await ejecutarProcedimiento(
      "sp_crud_citas",
      ["R", id, null, null, null, null, null, null, CURSOR],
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
    ]);

    res.json({ ok: true });
  }),
);

// ---------------------------------------------------------
// ACTUALIZAR ESTADO DE LA CITA (ASISTENCIA)
// ---------------------------------------------------------

app.patch(
  "/api/citas/:id/estado",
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
      ["R", id, null, null, null, null, null, null, CURSOR],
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
    ]);

    res.json({ ok: true, estado });
  }),
);

// ---------------------------------------------------------
// USUARIOS Y LOGIN
// ---------------------------------------------------------

// Crear usuario (solo para pruebas o para un admin que registra clientes)
app.post(
  "/api/usuarios",
  h(async (req, res) => {
    const { tipo, rut, password } = req.body;

    if (!["admin", "cliente"].includes(tipo)) {
      return res
        .status(400)
        .json({ error: "El tipo debe ser admin o cliente." });
    }
    if (!rut || !password) {
      return res
        .status(400)
        .json({ error: "RUT y contraseña son obligatorios." });
    }

    const resultado = await ejecutarProcedimiento("sp_crud_usuarios", [
      "C",
      null,
      tipo,
      rut.trim(),
      password,
      null,
    ]);

    res.status(201).json({ id: resultado.p_id, tipo, rut: rut.trim() });
  }),
);
// Login
app.post(
  "/api/login",
  h(async (req, res) => {
    const { rut, password } = req.body;

    if (!rut || !password) {
      return res
        .status(400)
        .json({ error: "RUT y contraseña son obligatorios." });
    }

    const [usuario] = await ejecutarProcedimiento(
      "sp_crud_usuarios",
      ["L", null, null, rut.trim(), null, CURSOR],
      true,
    );

    if (!usuario || password !== usuario.password_hash) {
      return res.status(401).json({ error: "RUT o contraseña incorrectos." });
    }

    res.json({ id: usuario.id, tipo: usuario.tipo, rut: usuario.rut });
  }),
);

// ---------------------------------------------------------
// INICIAR SERVIDOR
// ---------------------------------------------------------

const port = process.env.PORT || 3001;

app.listen(port, () => {
  console.log(`API en http://localhost:${port}`);
});
