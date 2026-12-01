// Pruebas de la API por HTTP (node:test), con los tres perfiles: admin,
// veterinario y dueño.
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

// RUT válido al azar, lejos de los provisorios (70000000+ y 80000000+).
function rutAlAzar() {
  const numero = Math.floor(10_000_000 + Math.random() * 50_000_000);
  return `${numero}-${digitoVerificador(numero)}`;
}

const passwordAlAzar = () => `clave-${Math.random().toString(36).slice(2)}`;

// Fecha en Chile desplazada n días, "AAAA-MM-DD".
function fechaChile(dias = 0) {
  const d = new Date(Date.now() + dias * 86_400_000);
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Santiago",
  }).format(d);
}

// Instante futuro al azar (sin choques entre ejecuciones de la prueba).
let minutosCita = Math.floor(Math.random() * 1000) * 60 * 24;
function fechaCitaFutura() {
  minutosCita += 60;
  return new Date(Date.now() + (7 * 1440 + minutosCita) * 60_000).toISOString();
}

const tokens = {};
const ids = {};

// Crea un dueño con su cuenta (como admin) y devuelve { id, rut, password }.
async function crearDueno(datos = {}) {
  const rut = rutAlAzar();
  const password = passwordAlAzar();
  const { status, datos: creado } = await llamar("POST", "/api/duenos", {
    token: tokens.admin,
    body: { nombre: "Dueño de prueba", ...datos, rut, password },
  });
  assert.equal(status, 201, creado?.error);
  return { id: creado.id, rut, password };
}

async function crearVeterinario() {
  const rut = rutAlAzar();
  const password = passwordAlAzar();
  const { status, datos } = await llamar("POST", "/api/veterinarios", {
    token: tokens.admin,
    body: { nombre: "Veterinario de prueba", especialidad: "General", rut, password },
  });
  assert.equal(status, 201, datos?.error);
  return { id: datos.id, rut, password };
}

async function crearMascota(duenoId, nombre = "Mascota de prueba") {
  const { status, datos } = await llamar("POST", "/api/mascotas", {
    token: tokens.admin,
    body: { dueno_id: duenoId, nombre },
  });
  assert.equal(status, 201, datos?.error);
  return datos.id;
}

async function crearCita(mascotaId, veterinarioId) {
  const { status, datos } = await llamar("POST", "/api/citas", {
    token: tokens.admin,
    body: {
      mascota_id: mascotaId,
      veterinario_id: veterinarioId,
      fecha_hora: fechaCitaFutura(),
      duracion_minutos: 30,
      motivo: "Control",
    },
  });
  assert.equal(status, 201, datos?.error);
  return datos.id;
}

async function get(token, ruta) {
  const { status, datos } = await llamar("GET", ruta, { token });
  assert.equal(status, 200, `GET ${ruta}: ${datos?.error}`);
  return datos;
}

// Crea dueño + mascota + cita con el veterinario 1 (como admin) y un
// registro preventivo que vence en 10 días (como veterinario 1).
async function registroQueVence(dueno) {
  const d = await crearDueno(dueno);
  const mascotaId = await crearMascota(d.id, "Prueba");
  await crearCita(mascotaId, ids.vet1);
  const r = await llamar("POST", `/api/mascotas/${mascotaId}/preventivos`, {
    token: tokens.vet1,
    body: { tipo: "vacuna", fecha: fechaChile(-1), proxima_fecha: fechaChile(10) },
  });
  assert.equal(r.status, 201, r.datos?.error);
  return { registroId: r.datos.id, dueno: d, mascotaId };
}

async function avisosDe(registroId) {
  const avisos = await get(tokens.admin, "/api/avisos");
  return avisos.filter((a) => a.registro_id === registroId);
}

// ---------------------------------------------------------------------
// Preparación
//   dueño A con mascota A, atendida por el veterinario 1
//   dueño B con mascota B, atendida por el veterinario 2
// ---------------------------------------------------------------------

const cuentas = {};

before(async () => {
  tokens.admin = await login(ADMIN_RUT, ADMIN_PASSWORD);

  cuentas.vet1 = await crearVeterinario();
  cuentas.vet2 = await crearVeterinario();
  cuentas.duenoA = await crearDueno({ nombre: "Dueño A" });
  cuentas.duenoB = await crearDueno({ nombre: "Dueño B" });

  for (const [nombre, cuenta] of Object.entries(cuentas)) {
    tokens[nombre] = await login(cuenta.rut, cuenta.password);
  }

  ids.vet1 = cuentas.vet1.id;
  ids.vet2 = cuentas.vet2.id;
  ids.duenoA = cuentas.duenoA.id;
  ids.duenoB = cuentas.duenoB.id;
  ids.mascotaA = await crearMascota(ids.duenoA, "Mascota A");
  ids.mascotaB = await crearMascota(ids.duenoB, "Mascota B");
  ids.citaA = await crearCita(ids.mascotaA, ids.vet1);
  ids.citaB = await crearCita(ids.mascotaB, ids.vet2);
});

// ---------------------------------------------------------------------
// Sin sesión no se accede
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
    ["PATCH", "/api/usuarios/1/rut"],
    ["PATCH", "/api/usuarios/1/password"],
    ["GET", "/api/respaldo"],
    ["POST", "/api/restaurar"],
    ["POST", "/api/logout"],
    ["GET", "/api/duenos/1/resumen-eliminacion"],
    ["GET", "/api/veterinarios/1/resumen-eliminacion"],
    ["POST", "/api/duenos/1/eliminar"],
    ["POST", "/api/veterinarios/1/eliminar"],
    ["POST", "/api/usuarios/1/eliminar"],
  ];

  for (const [metodo, ruta] of rutas) {
    // fetch no permite cuerpo en un GET.
    const body = metodo === "GET" ? undefined : {};

    const sinToken = await llamar(metodo, ruta, { body });
    assert.equal(sinToken.status, 401, `${metodo} ${ruta} sin token`);

    const tokenFalso = await llamar(metodo, ruta, {
      token: "0".repeat(64),
      body,
    });
    assert.equal(tokenFalso.status, 401, `${metodo} ${ruta} con token falso`);
  }
});

// ---------------------------------------------------------------------
// Dueño: solo lo suyo
// ---------------------------------------------------------------------

test("el dueño A no ve nada del dueño B (listas filtradas y 404)", async () => {
  const t = tokens.duenoA;

  const duenos = await get(t, "/api/duenos");
  assert.deepEqual(
    duenos.map((d) => d.id),
    [ids.duenoA],
  );

  const mascotas = await get(t, "/api/mascotas");
  assert.deepEqual(
    mascotas.map((m) => m.id),
    [ids.mascotaA],
  );

  // Todas las citas de sus mascotas (pasadas y futuras), ninguna ajena.
  const citas = await get(t, "/api/citas");
  assert.ok(citas.some((c) => c.id === ids.citaA));
  assert.ok(citas.every((c) => c.mascota_id === ids.mascotaA));

  const avisos = await get(t, "/api/avisos");
  assert.ok(avisos.every((a) => a.mascota_id === ids.mascotaA));

  // La ficha de una mascota ajena responde igual que una inexistente.
  for (const ruta of [
    `/api/mascotas/${ids.mascotaB}/antecedentes`,
    `/api/mascotas/${ids.mascotaB}/preventivos`,
    "/api/mascotas/999999999/antecedentes",
  ]) {
    const { status } = await llamar("GET", ruta, { token: t });
    assert.equal(status, 404, ruta);
  }

  // Lo de su mascota sí lo ve.
  for (const ruta of [
    `/api/mascotas/${ids.mascotaA}/antecedentes`,
    `/api/mascotas/${ids.mascotaA}/preventivos`,
  ]) {
    await get(t, ruta);
  }

  // Ni usuarios, ni veterinarios, ni respaldo.
  for (const ruta of ["/api/usuarios", "/api/veterinarios", "/api/respaldo"]) {
    const { status } = await llamar("GET", ruta, { token: t });
    assert.equal(status, 403, ruta);
  }
});

test("el dueño no puede escribir nada (403)", async () => {
  const t = tokens.duenoA;
  const casos = [
    ["POST", "/api/duenos", { nombre: "X", rut: rutAlAzar(), password: "12345678" }],
    ["PUT", `/api/duenos/${ids.duenoA}`, { nombre: "Cambiado" }],
    ["POST", "/api/mascotas", { dueno_id: ids.duenoA, nombre: "X" }],
    ["PUT", `/api/mascotas/${ids.mascotaA}`, { dueno_id: ids.duenoA, nombre: "X" }],
    [
      "POST",
      "/api/citas",
      {
        mascota_id: ids.mascotaA,
        veterinario_id: ids.vet1,
        fecha_hora: fechaCitaFutura(),
        motivo: "X",
      },
    ],
    ["PATCH", `/api/citas/${ids.citaA}/cancelar`, {}],
    ["PATCH", `/api/citas/${ids.citaA}/estado`, { estado: "completada" }],
    ["POST", `/api/mascotas/${ids.mascotaA}/antecedentes`, { nota: "X" }],
    [
      "POST",
      `/api/mascotas/${ids.mascotaA}/preventivos`,
      { tipo: "vacuna", fecha: fechaChile(-1), proxima_fecha: fechaChile(30) },
    ],
    ["POST", "/api/avisos/generar", {}],
    ["PATCH", "/api/avisos/1/resultado", { resultado: "confirmado" }],
    ["POST", "/api/veterinarios", {}],
    ["POST", "/api/usuarios", {}],
    ["PATCH", "/api/usuarios/1/rut", { rut: rutAlAzar() }],
    ["PATCH", "/api/usuarios/1/password", { password: "otra-clave-123" }],
    ["POST", "/api/restaurar", {}],
  ];

  for (const [metodo, ruta, body] of casos) {
    const { status } = await llamar(metodo, ruta, { token: t, body });
    assert.equal(status, 403, `${metodo} ${ruta}`);
  }

  // Nada cambió.
  const [yo] = await get(t, "/api/duenos");
  assert.equal(yo.nombre, "Dueño A");
});

// ---------------------------------------------------------------------
// Veterinario: sus citas y sus pacientes
// ---------------------------------------------------------------------

test("el veterinario ve solo sus citas, sus pacientes y sus dueños", async () => {
  const t = tokens.vet1;

  const citas = await get(t, "/api/citas");
  assert.ok(citas.some((c) => c.id === ids.citaA));
  assert.ok(citas.every((c) => c.veterinario_id === ids.vet1));

  const mascotas = await get(t, "/api/mascotas");
  assert.ok(mascotas.some((m) => m.id === ids.mascotaA));
  assert.ok(!mascotas.some((m) => m.id === ids.mascotaB));

  const duenos = await get(t, "/api/duenos");
  assert.ok(duenos.some((d) => d.id === ids.duenoA));
  assert.ok(!duenos.some((d) => d.id === ids.duenoB));

  // Ficha de un paciente ajeno: 404 al leer y al escribir.
  const ajenos = [
    ["GET", `/api/mascotas/${ids.mascotaB}/antecedentes`, undefined],
    ["GET", `/api/mascotas/${ids.mascotaB}/preventivos`, undefined],
    ["POST", `/api/mascotas/${ids.mascotaB}/antecedentes`, { nota: "No" }],
    [
      "POST",
      `/api/mascotas/${ids.mascotaB}/preventivos`,
      { tipo: "vacuna", fecha: fechaChile(-1), proxima_fecha: fechaChile(30) },
    ],
  ];
  for (const [metodo, ruta, body] of ajenos) {
    const { status } = await llamar(metodo, ruta, { token: t, body });
    assert.equal(status, 404, `${metodo} ${ruta}`);
  }

  // Sin vencimientos ni usuarios.
  for (const ruta of ["/api/avisos", "/api/usuarios", "/api/veterinarios"]) {
    const { status } = await llamar("GET", ruta, { token: t });
    assert.equal(status, 403, ruta);
  }
});

test("el veterinario escribe antecedentes y registros de sus pacientes", async () => {
  const nota = await llamar("POST", `/api/mascotas/${ids.mascotaA}/antecedentes`, {
    token: tokens.vet1,
    body: { nota: "Nota de prueba" },
  });
  assert.equal(nota.status, 201, nota.datos?.error);

  const registro = await llamar("POST", `/api/mascotas/${ids.mascotaA}/preventivos`, {
    token: tokens.vet1,
    body: { tipo: "vacuna", fecha: fechaChile(-1), proxima_fecha: fechaChile(60) },
  });
  assert.equal(registro.status, 201, registro.datos?.error);

  // El dueño lo ve en su ficha, sin el RUT del veterinario.
  const antecedentes = await get(
    tokens.duenoA,
    `/api/mascotas/${ids.mascotaA}/antecedentes`,
  );
  assert.ok(antecedentes.some((a) => a.nota === "Nota de prueba"));
  assert.ok(antecedentes.every((a) => a.autor_rut === undefined));

  const preventivos = await get(
    tokens.duenoA,
    `/api/mascotas/${ids.mascotaA}/preventivos`,
  );
  assert.ok(preventivos.some((r) => r.id === registro.datos.id));
  assert.ok(preventivos.every((r) => r.profesional_rut === undefined));
});

test("el veterinario no crea citas ni modifica dueños ni mascotas (403)", async () => {
  const t = tokens.vet1;
  const casos = [
    [
      "POST",
      "/api/citas",
      {
        mascota_id: ids.mascotaA,
        veterinario_id: ids.vet1,
        fecha_hora: fechaCitaFutura(),
        duracion_minutos: 30,
        motivo: "Prueba",
      },
    ],
    ["PATCH", `/api/citas/${ids.citaA}/cancelar`, {}],
    ["PATCH", `/api/citas/${ids.citaA}/estado`, { estado: "completada" }],
    ["POST", "/api/duenos", { nombre: "X", rut: rutAlAzar(), password: "12345678" }],
    ["PUT", `/api/duenos/${ids.duenoA}`, { nombre: "X" }],
    ["POST", "/api/mascotas", { dueno_id: ids.duenoA, nombre: "X" }],
    ["PUT", `/api/mascotas/${ids.mascotaA}`, { dueno_id: ids.duenoA, nombre: "X" }],
  ];
  for (const [metodo, ruta, body] of casos) {
    const { status } = await llamar(metodo, ruta, { token: t, body });
    assert.equal(status, 403, `${metodo} ${ruta}`);
  }
});

// ---------------------------------------------------------------------
// Admin
// ---------------------------------------------------------------------

test("el admin lee pero no escribe antecedentes ni registros preventivos", async () => {
  const t = tokens.admin;
  await get(t, `/api/mascotas/${ids.mascotaB}/antecedentes`);
  await get(t, `/api/mascotas/${ids.mascotaB}/preventivos`);

  const casos = [
    ["POST", `/api/mascotas/${ids.mascotaA}/antecedentes`, { nota: "No" }],
    [
      "POST",
      `/api/mascotas/${ids.mascotaA}/preventivos`,
      { tipo: "vacuna", fecha: fechaChile(-1), proxima_fecha: fechaChile(30) },
    ],
  ];
  for (const [metodo, ruta, body] of casos) {
    const { status } = await llamar(metodo, ruta, { token: t, body });
    assert.equal(status, 403, `${metodo} ${ruta}`);
  }
});

test("el alta exige RUT válido y no deja nada a medias si el RUT ya existe", async () => {
  const t = tokens.admin;
  const antes = (await get(t, "/api/duenos")).length;

  const dvMalo = await llamar("POST", "/api/duenos", {
    token: t,
    body: { nombre: "RUT malo", rut: "12345678-9", password: "12345678" },
  });
  assert.equal(dvMalo.status, 400);

  const repetido = await llamar("POST", "/api/duenos", {
    token: t,
    body: { nombre: "RUT repetido", rut: cuentas.duenoA.rut, password: "12345678" },
  });
  assert.equal(repetido.status, 409);

  const vetRepetido = await llamar("POST", "/api/veterinarios", {
    token: t,
    body: {
      nombre: "RUT repetido",
      especialidad: "General",
      rut: cuentas.duenoA.rut,
      password: "12345678",
    },
  });
  assert.equal(vetRepetido.status, 409);

  assert.equal((await get(t, "/api/duenos")).length, antes);
});

test("el admin cambia el RUT y la contraseña de un usuario", async () => {
  const t = tokens.admin;
  const dueno = await crearDueno({ nombre: "Dueño C" });

  const usuario = (await get(t, "/api/usuarios")).find(
    (u) => u.rut === dueno.rut,
  );
  assert.equal(usuario.tipo, "dueno");
  assert.equal(usuario.nombre, "Dueño C");
  assert.equal(usuario.dueno_id, dueno.id);
  assert.equal(usuario.password_hash, undefined);

  // RUT con puntos y k minúscula: se normaliza.
  let numero;
  do {
    numero = Math.floor(10_000_000 + Math.random() * 50_000_000);
  } while (digitoVerificador(numero) !== "K");
  const conPuntos = `${String(numero).replace(/\B(?=(\d{3})+$)/g, ".")}-k`;
  const nuevoRut = `${numero}-K`;

  const cambio = await llamar("PATCH", `/api/usuarios/${usuario.id}/rut`, {
    token: t,
    body: { rut: conPuntos },
  });
  assert.equal(cambio.status, 200, cambio.datos?.error);
  assert.equal(cambio.datos.rut, nuevoRut);

  const clave = await llamar("PATCH", `/api/usuarios/${usuario.id}/password`, {
    token: t,
    body: { password: "clave-nueva-123" },
  });
  assert.equal(clave.status, 200, clave.datos?.error);

  const actualizado = (await get(t, "/api/usuarios")).find(
    (u) => u.id === usuario.id,
  );
  assert.equal(actualizado.rut, nuevoRut);
  assert.equal(actualizado.rut_provisorio, false);

  const token = await login(nuevoRut, "clave-nueva-123");
  const mascotas = await get(token, "/api/mascotas");
  assert.deepEqual(mascotas, []);

  const noExiste = await llamar("PATCH", "/api/usuarios/999999999/password", {
    token: t,
    body: { password: "clave-nueva-123" },
  });
  assert.equal(noExiste.status, 404);
});

// ---------------------------------------------------------------------
// Avisos sin duplicados y solo con contacto autorizado
// ---------------------------------------------------------------------

test("generar avisos dos veces (y en paralelo) no duplica", async () => {
  const { registroId, dueno } = await registroQueVence({
    nombre: "Dueño que autoriza",
    telefono: "912345678",
    acepta_avisos: true,
  });

  for (let i = 0; i < 2; i++) {
    const { status } = await llamar("POST", "/api/avisos/generar", {
      token: tokens.admin,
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

  // El admin lo gestiona; el dueño ve estado y resultado, sin el RUT del
  // responsable.
  const gestion = await llamar("PATCH", `/api/avisos/${avisos[0].id}/resultado`, {
    token: tokens.admin,
    body: { resultado: "confirmado" },
  });
  assert.equal(gestion.status, 200, gestion.datos?.error);

  const tokenDueno = await login(dueno.rut, dueno.password);
  const propios = await get(tokenDueno, "/api/avisos");
  assert.equal(propios.length, 1);
  assert.equal(propios[0].estado, "gestionado");
  assert.equal(propios[0].resultado, "confirmado");
  assert.equal(propios[0].responsable_rut, undefined);
  assert.equal(propios[0].responsable_id, undefined);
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
    token: tokens.admin,
  });
  assert.equal(status, 200);

  assert.equal((await avisosDe(sinAutorizacion.registroId)).length, 0);
  assert.equal((await avisosDe(sinContacto.registroId)).length, 0);
});

// ---------------------------------------------------------------------
// Eliminación de dueños, veterinarios y administradores
// ---------------------------------------------------------------------

const eliminar = (token, ruta, password) =>
  llamar("POST", ruta, { token, body: password === undefined ? {} : { password } });

// Dueño con dos mascotas; la primera con una cita con un veterinario
// nuevo, que le escribe un antecedente y un registro preventivo.
async function escenarioEliminacion() {
  const vet = await crearVeterinario();
  const tokenVet = await login(vet.rut, vet.password);
  const dueno = await crearDueno({ nombre: "Dueño a eliminar" });
  const tokenDueno = await login(dueno.rut, dueno.password);
  const mascota1 = await crearMascota(dueno.id, "Primera");
  const mascota2 = await crearMascota(dueno.id, "Segunda");
  const cita = await crearCita(mascota1, vet.id);

  const nota = await llamar("POST", `/api/mascotas/${mascota1}/antecedentes`, {
    token: tokenVet,
    body: { nota: "Nota que sobrevive a su autor" },
  });
  assert.equal(nota.status, 201, nota.datos?.error);

  const registro = await llamar("POST", `/api/mascotas/${mascota1}/preventivos`, {
    token: tokenVet,
    body: { tipo: "vacuna", fecha: fechaChile(-1), proxima_fecha: fechaChile(90) },
  });
  assert.equal(registro.status, 201, registro.datos?.error);

  return {
    vet,
    tokenVet,
    dueno,
    tokenDueno,
    mascota1,
    mascota2,
    cita,
    notaId: nota.datos.id,
    registroId: registro.datos.id,
  };
}

test("con contraseña incorrecta, o sin ser admin, no se elimina nada", async () => {
  const e = await escenarioEliminacion();
  const rutas = [
    `/api/duenos/${e.dueno.id}/eliminar`,
    `/api/veterinarios/${e.vet.id}/eliminar`,
  ];

  for (const ruta of rutas) {
    const mala = await eliminar(tokens.admin, ruta, "no-es-mi-clave");
    assert.equal(mala.status, 403, ruta);
    assert.match(mala.datos.error, /contraseña/i);

    const sinClave = await eliminar(tokens.admin, ruta);
    assert.equal(sinClave.status, 400, ruta);
  }

  // Veterinario y dueño: 403 aunque manden una contraseña (la del admin
  // o la suya).
  for (const [token, propia] of [
    [tokens.vet1, cuentas.vet1.password],
    [tokens.duenoA, cuentas.duenoA.password],
  ]) {
    for (const ruta of [...rutas, "/api/usuarios/1/eliminar"]) {
      for (const password of [ADMIN_PASSWORD, propia]) {
        const { status } = await eliminar(token, ruta, password);
        assert.equal(status, 403, ruta);
      }
    }
    for (const ruta of [
      `/api/duenos/${e.dueno.id}/resumen-eliminacion`,
      `/api/veterinarios/${e.vet.id}/resumen-eliminacion`,
    ]) {
      const { status } = await llamar("GET", ruta, { token });
      assert.equal(status, 403, ruta);
    }
  }

  // Todo sigue en su lugar y las sesiones siguen activas.
  assert.ok((await get(tokens.admin, "/api/duenos")).some((d) => d.id === e.dueno.id));
  assert.ok(
    (await get(tokens.admin, "/api/veterinarios")).some((v) => v.id === e.vet.id),
  );
  assert.ok((await get(tokens.admin, "/api/citas")).some((c) => c.id === e.cita));
  await get(e.tokenDueno, "/api/mascotas");
  await get(e.tokenVet, "/api/citas");
});

test("eliminar un dueño borra en cascada sus mascotas, citas, historial y cuenta", async () => {
  const e = await escenarioEliminacion();
  const t = tokens.admin;

  const resumen = await get(t, `/api/duenos/${e.dueno.id}/resumen-eliminacion`);
  assert.equal(resumen.rut, e.dueno.rut);
  assert.equal(resumen.mascotas, 2);
  assert.equal(resumen.citas, 1);
  assert.equal(resumen.antecedentes, 1);
  assert.equal(resumen.registros_preventivos, 1);

  const r = await eliminar(t, `/api/duenos/${e.dueno.id}/eliminar`, ADMIN_PASSWORD);
  assert.equal(r.status, 200, r.datos?.error);
  assert.equal(r.datos.eliminado.mascotas, 2);
  assert.equal(r.datos.eliminado.citas, 1);
  assert.equal(r.datos.eliminado.antecedentes, 1);
  assert.equal(r.datos.eliminado.registros_preventivos, 1);
  assert.equal(r.datos.eliminado.cuentas, 1);

  assert.ok(!(await get(t, "/api/duenos")).some((d) => d.id === e.dueno.id));
  const mascotas = await get(t, "/api/mascotas");
  assert.ok(!mascotas.some((m) => [e.mascota1, e.mascota2].includes(m.id)));
  assert.ok(!(await get(t, "/api/citas")).some((c) => c.id === e.cita));
  assert.ok(!(await get(t, "/api/usuarios")).some((u) => u.rut === e.dueno.rut));
  const ficha = await llamar("GET", `/api/mascotas/${e.mascota1}/antecedentes`, {
    token: t,
  });
  assert.equal(ficha.status, 404);

  // Su sesión deja de funcionar y ya no puede entrar.
  const sesion = await llamar("GET", "/api/mascotas", { token: e.tokenDueno });
  assert.equal(sesion.status, 401);
  const entrar = await llamar("POST", "/api/login", {
    body: { rut: e.dueno.rut, password: e.dueno.password },
  });
  assert.equal(entrar.status, 401);

  // El veterinario sigue existiendo.
  await get(e.tokenVet, "/api/citas");

  // Ya no existe: 404.
  const otraVez = await eliminar(t, `/api/duenos/${e.dueno.id}/eliminar`, ADMIN_PASSWORD);
  assert.equal(otraVez.status, 404);
  const resumenOtraVez = await llamar(
    "GET",
    `/api/duenos/${e.dueno.id}/resumen-eliminacion`,
    { token: t },
  );
  assert.equal(resumenOtraVez.status, 404);
});

test("eliminar un veterinario borra sus citas y conserva lo que escribió, sin autor", async () => {
  const e = await escenarioEliminacion();
  const t = tokens.admin;

  const resumen = await get(t, `/api/veterinarios/${e.vet.id}/resumen-eliminacion`);
  assert.equal(resumen.rut, e.vet.rut);
  assert.equal(resumen.citas, 1);

  const r = await eliminar(t, `/api/veterinarios/${e.vet.id}/eliminar`, ADMIN_PASSWORD);
  assert.equal(r.status, 200, r.datos?.error);
  assert.equal(r.datos.eliminado.citas, 1);
  assert.equal(r.datos.eliminado.cuentas, 1);
  assert.equal(r.datos.eliminado.antecedentes_conservados, 1);
  assert.equal(r.datos.eliminado.registros_conservados, 1);

  assert.ok(!(await get(t, "/api/veterinarios")).some((v) => v.id === e.vet.id));
  assert.ok(!(await get(t, "/api/citas")).some((c) => c.id === e.cita));

  // El antecedente y el registro siguen ahí, con autor NULL.
  const antecedentes = await get(t, `/api/mascotas/${e.mascota1}/antecedentes`);
  const nota = antecedentes.find((a) => a.id === e.notaId);
  assert.ok(nota, "el antecedente se conserva");
  assert.equal(nota.autor_id, null);
  assert.equal(nota.autor_rut, null);

  const preventivos = await get(t, `/api/mascotas/${e.mascota1}/preventivos`);
  const registro = preventivos.find((p) => p.id === e.registroId);
  assert.ok(registro, "el registro preventivo se conserva");
  assert.equal(registro.profesional_id, null);
  assert.equal(registro.profesional_rut, null);

  // El dueño sigue viendo su historial (sin datos del autor).
  const propios = await get(e.tokenDueno, `/api/mascotas/${e.mascota1}/antecedentes`);
  assert.ok(propios.some((a) => a.id === e.notaId));

  // La sesión del veterinario eliminado deja de funcionar.
  const sesion = await llamar("GET", "/api/citas", { token: e.tokenVet });
  assert.equal(sesion.status, 401);

  const otraVez = await eliminar(t, `/api/veterinarios/${e.vet.id}/eliminar`, ADMIN_PASSWORD);
  assert.equal(otraVez.status, 404);
});

test("un admin no se elimina a sí mismo ni elimina cuentas que no son admin", async () => {
  const t = tokens.admin;

  const entrada = await llamar("POST", "/api/login", {
    body: { rut: ADMIN_RUT, password: ADMIN_PASSWORD },
  });
  assert.equal(entrada.status, 200);
  const miId = entrada.datos.id;

  // A sí mismo: 400, aunque la contraseña sea correcta. Como quien
  // elimina siempre es un admin distinto del eliminado, esto también
  // impide dejar la base sin administradores (la base lo vuelve a
  // comprobar en sp_eliminar_usuario_admin).
  const yo = await eliminar(t, `/api/usuarios/${miId}/eliminar`, ADMIN_PASSWORD);
  assert.equal(yo.status, 400);
  await get(t, "/api/usuarios");

  // Una cuenta de dueño no se borra por esta ruta (404) y sigue existiendo.
  const usuarioDueno = (await get(t, "/api/usuarios")).find(
    (u) => u.rut === cuentas.duenoB.rut,
  );
  const noAdmin = await eliminar(
    t,
    `/api/usuarios/${usuarioDueno.id}/eliminar`,
    ADMIN_PASSWORD,
  );
  assert.equal(noAdmin.status, 404);
  await get(tokens.duenoB, "/api/mascotas");

  const noExiste = await eliminar(t, "/api/usuarios/999999999/eliminar", ADMIN_PASSWORD);
  assert.equal(noExiste.status, 404);
});

test("un admin elimina a otro admin y la sesión del eliminado deja de funcionar", async () => {
  const t = tokens.admin;
  const rut = rutAlAzar();
  const password = passwordAlAzar();

  const creado = await llamar("POST", "/api/usuarios", {
    token: t,
    body: { rut, password },
  });
  assert.equal(creado.status, 201, creado.datos?.error);
  const tokenOtro = await login(rut, password);

  // El otro admin no puede eliminar a nadie con una contraseña ajena.
  const ajena = await eliminar(
    tokenOtro,
    `/api/usuarios/${creado.datos.id}/eliminar`,
    ADMIN_PASSWORD,
  );
  assert.equal(ajena.status, 400, "a sí mismo, aun con otra contraseña");

  const mala = await eliminar(t, `/api/usuarios/${creado.datos.id}/eliminar`, password);
  assert.equal(mala.status, 403, "la contraseña es la del admin que elimina");

  const r = await eliminar(t, `/api/usuarios/${creado.datos.id}/eliminar`, ADMIN_PASSWORD);
  assert.equal(r.status, 200, r.datos?.error);
  assert.equal(r.datos.eliminado.cuentas, 1);

  const sesion = await llamar("GET", "/api/usuarios", { token: tokenOtro });
  assert.equal(sesion.status, 401);
  assert.ok(!(await get(t, "/api/usuarios")).some((u) => u.id === creado.datos.id));
});

// ---------------------------------------------------------------------
// La restauración conserva registros, usuarios y vínculos
// (va al final: borra todas las sesiones)
// ---------------------------------------------------------------------

test("el respaldo se restaura sin perder registros, usuarios ni vínculos", async () => {
  const antes = await llamar("GET", "/api/respaldo", { token: tokens.admin });
  assert.equal(antes.status, 200);
  assert.equal(antes.datos.version, 2);
  assert.ok(antes.datos.usuarios.length >= 5);

  const formato1 = await llamar("POST", "/api/restaurar", {
    token: tokens.admin,
    body: { confirmar: "RESTAURAR", respaldo: { ...antes.datos, version: 1 } },
  });
  assert.equal(formato1.status, 400);
  assert.match(formato1.datos.error, /formato 1/);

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

  // Y conservan su vínculo: cada perfil sigue viendo solo lo suyo.
  const tokenA = await login(cuentas.duenoA.rut, cuentas.duenoA.password);
  assert.deepEqual(
    (await get(tokenA, "/api/mascotas")).map((m) => m.id),
    [ids.mascotaA],
  );

  const tokenVet = await login(cuentas.vet1.rut, cuentas.vet1.password);
  const citasVet = await get(tokenVet, "/api/citas");
  assert.ok(citasVet.length > 0);
  assert.ok(citasVet.every((c) => c.veterinario_id === ids.vet1));
});
