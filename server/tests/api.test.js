// Pruebas de la API por HTTP (node:test).
//
// IMPORTANTE: crean datos y RESTAURAN un respaldo. Ejecútalas solo contra
// una API conectada a una base de PRUEBAS, nunca contra producción.
//
//   TEST_API_URL=http://localhost:3001 \
//   TEST_ADMIN_RUT=11111111-1 TEST_ADMIN_PASSWORD=... npm test

import { before, test } from "node:test";
import assert from "node:assert/strict";

const API = process.env.TEST_API_URL?.replace(/\/+$/, "");
const ADMIN_RUT = process.env.TEST_ADMIN_RUT;
const ADMIN_PASSWORD = process.env.TEST_ADMIN_PASSWORD;

const faltantes = [
  ["TEST_API_URL", API],
  ["TEST_ADMIN_RUT", ADMIN_RUT],
  ["TEST_ADMIN_PASSWORD", ADMIN_PASSWORD],
]
  .filter(([, valor]) => !valor)
  .map(([nombre]) => nombre);

if (faltantes.length) {
  console.error(
    `\nPruebas canceladas: falta definir ${faltantes.join(", ")}.\n` +
      "TEST_API_URL debe apuntar a una API conectada a una base de " +
      "PRUEBAS: estas pruebas crean datos y restauran un respaldo. " +
      "Nunca las ejecutes contra producción.\n",
  );
  process.exit(1);
}

// ---------------------------------------------------------------------
// Utilidades
// ---------------------------------------------------------------------

async function llamar(metodo, ruta, { token, body } = {}) {
  const res = await fetch(`${API}${ruta}`, {
    method: metodo,
    headers: {
      "Content-Type": "application/json",
      ...(token && { Authorization: `Bearer ${token}` }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let datos = null;
  try {
    datos = await res.json();
  } catch {
    // Respuesta sin JSON.
  }
  return { status: res.status, datos };
}

async function login(rut, password) {
  const { status, datos } = await llamar("POST", "/api/login", {
    body: { rut, password },
  });
  assert.equal(status, 200, `login de ${rut}: ${datos?.error}`);
  assert.equal(datos.password_hash, undefined, "nunca devuelve el hash");
  return datos.token;
}

const rutAlAzar = () =>
  `${Math.floor(10_000_000 + Math.random() * 89_999_999)}-${Math.floor(Math.random() * 10)}`;

// Fecha en Chile desplazada n días, "AAAA-MM-DD".
function fechaChile(dias = 0) {
  const d = new Date(Date.now() + dias * 86_400_000);
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Santiago",
  }).format(d);
}

// Crea dueño + mascota (como recepción) y un registro preventivo que
// vence en 10 días (como veterinario). Devuelve el id del registro.
async function registroQueVence(dueno) {
  const d = await llamar("POST", "/api/duenos", { token: tokens.recepcion, body: dueno });
  assert.equal(d.status, 201, d.datos?.error);
  const m = await llamar("POST", "/api/mascotas", {
    token: tokens.recepcion,
    body: { dueno_id: d.datos.id, nombre: "Prueba" },
  });
  assert.equal(m.status, 201, m.datos?.error);
  const r = await llamar("POST", `/api/mascotas/${m.datos.id}/preventivos`, {
    token: tokens.veterinario,
    body: { tipo: "vacuna", fecha: fechaChile(-1), proxima_fecha: fechaChile(10) },
  });
  assert.equal(r.status, 201, r.datos?.error);
  return r.datos.id;
}

async function avisosDe(registroId) {
  const { status, datos } = await llamar("GET", "/api/avisos", {
    token: tokens.recepcion,
  });
  assert.equal(status, 200);
  return datos.filter((a) => a.registro_id === registroId);
}

const tokens = {};
let mascotaId;

// ---------------------------------------------------------------------
// Preparación: usuarios de cada rol y una mascota
// ---------------------------------------------------------------------

before(async () => {
  tokens.admin = await login(ADMIN_RUT, ADMIN_PASSWORD);

  for (const tipo of ["recepcion", "veterinario"]) {
    const rut = rutAlAzar();
    const password = `clave-${Math.random().toString(36).slice(2)}`;
    const { status, datos } = await llamar("POST", "/api/usuarios", {
      token: tokens.admin,
      body: { tipo, rut, password },
    });
    assert.equal(status, 201, datos?.error);
    tokens[tipo] = await login(rut, password);
  }

  const d = await llamar("POST", "/api/duenos", {
    token: tokens.recepcion,
    body: { nombre: "Dueño de prueba" },
  });
  assert.equal(d.status, 201, d.datos?.error);
  const m = await llamar("POST", "/api/mascotas", {
    token: tokens.recepcion,
    body: { dueno_id: d.datos.id, nombre: "Mascota de prueba" },
  });
  assert.equal(m.status, 201, m.datos?.error);
  mascotaId = m.datos.id;
});

// ---------------------------------------------------------------------
// SWVS-5 · Sin sesión no se accede
// ---------------------------------------------------------------------

test("sin sesión, todas las rutas responden 401", async () => {
  const rutas = [
    ["GET", "/api/veterinarios"],
    ["POST", "/api/veterinarios"],
    ["GET", "/api/duenos"],
    ["POST", "/api/duenos"],
    ["PUT", "/api/duenos/1"],
    ["GET", "/api/mascotas"],
    ["POST", "/api/mascotas"],
    ["PUT", "/api/mascotas/1"],
    ["GET", "/api/mascotas/1/antecedentes"],
    ["POST", "/api/mascotas/1/antecedentes"],
    ["GET", "/api/mascotas/1/preventivos"],
    ["POST", "/api/mascotas/1/preventivos"],
    ["GET", "/api/citas"],
    ["POST", "/api/citas"],
    ["PATCH", "/api/citas/1/cancelar"],
    ["PATCH", "/api/citas/1/estado"],
    ["GET", "/api/avisos"],
    ["POST", "/api/avisos/generar"],
    ["PATCH", "/api/avisos/1/resultado"],
    ["GET", "/api/usuarios"],
    ["POST", "/api/usuarios"],
    ["GET", "/api/respaldo"],
    ["POST", "/api/restaurar"],
    ["POST", "/api/logout"],
  ];

  for (const [metodo, ruta] of rutas) {
    const sinToken = await llamar(metodo, ruta, { body: {} });
    assert.equal(sinToken.status, 401, `${metodo} ${ruta} sin token`);

    const tokenFalso = await llamar(metodo, ruta, {
      token: "0".repeat(64),
      body: {},
    });
    assert.equal(tokenFalso.status, 401, `${metodo} ${ruta} con token falso`);
  }
});

// ---------------------------------------------------------------------
// SWVS-5 · Recepción no modifica ni ve datos clínicos
// ---------------------------------------------------------------------

test("recepción no puede escribir ni ver antecedentes ni preventivos (403)", async () => {
  const token = tokens.recepcion;
  const casos = [
    ["GET", `/api/mascotas/${mascotaId}/antecedentes`, undefined],
    ["POST", `/api/mascotas/${mascotaId}/antecedentes`, { nota: "No debería guardarse" }],
    ["GET", `/api/mascotas/${mascotaId}/preventivos`, undefined],
    [
      "POST",
      `/api/mascotas/${mascotaId}/preventivos`,
      { tipo: "vacuna", fecha: fechaChile(-1), proxima_fecha: fechaChile(30) },
    ],
  ];
  for (const [metodo, ruta, body] of casos) {
    const { status } = await llamar(metodo, ruta, { token, body });
    assert.equal(status, 403, `${metodo} ${ruta}`);
  }

  // El veterinario sí puede (control de que la ruta existe).
  const vet = await llamar("POST", `/api/mascotas/${mascotaId}/antecedentes`, {
    token: tokens.veterinario,
    body: { nota: "Nota de prueba" },
  });
  assert.equal(vet.status, 201);
});

test("veterinario no puede crear citas (403)", async () => {
  const { status } = await llamar("POST", "/api/citas", {
    token: tokens.veterinario,
    body: {
      mascota_id: mascotaId,
      veterinario_id: 1,
      fecha_hora: new Date(Date.now() + 7 * 86_400_000).toISOString(),
      duracion_minutos: 30,
      motivo: "Prueba",
    },
  });
  assert.equal(status, 403);
});

// ---------------------------------------------------------------------
// SWVS-9 · Avisos sin duplicados y solo con contacto autorizado
// ---------------------------------------------------------------------

test("generar avisos dos veces (y en paralelo) no duplica", async () => {
  const registroId = await registroQueVence({
    nombre: "Dueño que autoriza",
    telefono: "912345678",
    acepta_avisos: true,
  });

  for (let i = 0; i < 2; i++) {
    const { status } = await llamar("POST", "/api/avisos/generar", {
      token: tokens.recepcion,
    });
    assert.equal(status, 200);
  }
  await Promise.all(
    [1, 2, 3].map(() =>
      llamar("POST", "/api/avisos/generar", { token: tokens.admin }),
    ),
  );

  const avisos = await avisosDe(registroId);
  assert.equal(avisos.length, 1);
  assert.equal(avisos[0].estado, "pendiente");
});

test("un dueño sin autorización o sin contacto no genera aviso", async () => {
  const sinAutorizacion = await registroQueVence({
    nombre: "Dueño que no autoriza",
    telefono: "987654321",
    acepta_avisos: false,
  });
  const sinContacto = await registroQueVence({
    nombre: "Dueño sin contacto",
    acepta_avisos: true,
  });

  const { status } = await llamar("POST", "/api/avisos/generar", {
    token: tokens.recepcion,
  });
  assert.equal(status, 200);

  assert.equal((await avisosDe(sinAutorizacion)).length, 0);
  assert.equal((await avisosDe(sinContacto)).length, 0);
});

// ---------------------------------------------------------------------
// SWVS-11 · La restauración conserva registros y usuarios
// (va al final: borra todas las sesiones)
// ---------------------------------------------------------------------

test("el respaldo se restaura sin perder registros ni usuarios", async () => {
  const antes = await llamar("GET", "/api/respaldo", { token: tokens.admin });
  assert.equal(antes.status, 200);
  assert.ok(antes.datos.usuarios.length >= 3);

  const sinConfirmar = await llamar("POST", "/api/restaurar", {
    token: tokens.admin,
    body: { respaldo: antes.datos },
  });
  assert.equal(sinConfirmar.status, 400);

  const restaurar = await llamar("POST", "/api/restaurar", {
    token: tokens.admin,
    body: { confirmar: "RESTAURAR", respaldo: antes.datos },
  });
  assert.equal(restaurar.status, 200, restaurar.datos?.error);

  // La restauración cierra todas las sesiones.
  const sesionVieja = await llamar("GET", "/api/citas", { token: tokens.admin });
  assert.equal(sesionVieja.status, 401);

  // Los usuarios (y sus contraseñas) siguen funcionando.
  const token = await login(ADMIN_RUT, ADMIN_PASSWORD);
  const despues = await llamar("GET", "/api/respaldo", { token });
  assert.equal(despues.status, 200);

  for (const tabla of [
    "duenos",
    "veterinarios",
    "mascotas",
    "citas",
    "usuarios",
    "antecedentes",
    "registros_preventivos",
    "avisos",
  ]) {
    assert.deepEqual(despues.datos[tabla], antes.datos[tabla], tabla);
  }
});
