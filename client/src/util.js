// ---------------------------------------------------------------------
// Constantes
// ---------------------------------------------------------------------
export const NUEVO = "__nuevo__";
export const especies = ["Perro", "Gato", "Ave", "Conejo", "Otro"];
export const duraciones = [15, 30, 45, 60];
export const ESTADOS_ACTIVOS = ["programada", "confirmada", "en_curso"];
export const etiquetaEstado = {
  programada: "Programada",
  confirmada: "Confirmada",
  en_curso: "En curso",
  completada: "Completada",
  cancelada: "Cancelada",
  no_asistio: "No asistió",
};

export const etiquetaRol = {
  admin: "Administrador",
  veterinario: "Veterinario",
  dueno: "Dueño",
};

// ---------------------------------------------------------------------
// RUT
// ---------------------------------------------------------------------
// Sin puntos ni espacios, K en mayúscula y con guion antes del dígito
// verificador ("12.345.678-k" -> "12345678-K").
export function normalizarRut(valor) {
  const limpio = valor.replace(/[.\s]/g, "").toUpperCase();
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

// Recibe el RUT ya normalizado.
export function rutValido(rut) {
  const partes = /^(\d{7,8})-([\dK])$/.exec(rut);
  return Boolean(partes) && digitoVerificador(partes[1]) === partes[2];
}

export const ERROR_RUT =
  "RUT no válido. Escríbelo con guion y dígito verificador, por ejemplo 12345678-5.";
export const LARGO_MINIMO_PASSWORD = 8;
export const ERROR_PASSWORD = `La contraseña debe tener al menos ${LARGO_MINIMO_PASSWORD} caracteres.`;

// RUT y contraseña inicial de una cuenta nueva.
export function validarCuenta({ rut, password }) {
  const errores = {};
  if (!rutValido(normalizarRut(rut))) errores.rut = ERROR_RUT;
  if (password.length < LARGO_MINIMO_PASSWORD) errores.password = ERROR_PASSWORD;
  return errores;
}

// ---------------------------------------------------------------------
// Validación
// ---------------------------------------------------------------------
export const limpiarTelefono = (t) => t.replace(/[\s()-]/g, "");
export const telefonoValido = (t) =>
  /^\+\d{11}$|^\d{9}$/.test(limpiarTelefono(t));
export const correoValido = (c) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(c.trim());

export function validarDueno({ telefono, correo }) {
  const errores = {};
  if (telefono.trim() && !telefonoValido(telefono)) {
    errores.telefono =
      "Usa +56 seguido de 9 dígitos (+56912345678) o 9 dígitos (912345678).";
  }
  if (correo.trim() && !correoValido(correo)) {
    errores.correo = "Escribe un correo válido, por ejemplo nombre@dominio.cl.";
  }
  return errores;
}

export function validarVeterinario({ nombre, especialidad }) {
  const errores = {};
  if (!nombre.trim()) {
    errores.nombre = "Escribe el nombre del veterinario.";
  }
  if (!especialidad.trim()) {
    errores.especialidad = "Escribe la especialidad del veterinario.";
  }
  return errores;
}

// ---------------------------------------------------------------------
// Fechas
// ---------------------------------------------------------------------
export const dia = (iso) =>
  new Date(iso).toLocaleDateString("es-CL", {
    weekday: "long",
    day: "numeric",
    month: "long",
  });

export const hora = (iso) =>
  new Date(iso).toLocaleTimeString("es-CL", {
    hour: "2-digit",
    minute: "2-digit",
  });

export const rangoHoras = (c) => {
  const inicio = new Date(c.fecha_hora);
  const fin = new Date(inicio.getTime() + c.duracion_minutos * 60000);
  return `${hora(inicio)} – ${hora(fin)}`;
};

export const inicioDeHoy = () => {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d.toISOString();
};

export function minLocal() {
  const d = new Date();
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  return d.toISOString().slice(0, 16);
}

export const fechaHora = (iso) =>
  new Date(iso).toLocaleString("es-CL", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });

// Fecha de hoy en la zona del navegador, "AAAA-MM-DD".
export function hoyLocal() {
  const d = new Date();
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  return d.toISOString().slice(0, 10);
}

// "AAAA-MM-DD" -> "DD-MM-AAAA".
export const fechaCorta = (s) => (s ? s.split("-").reverse().join("-") : "");

export const etiquetaPreventivo = {
  vacuna: "Vacuna",
  desparasitacion: "Desparasitación",
};

export const etiquetaEstadoAviso = {
  pendiente: "Pendiente",
  gestionado: "Gestionado",
  cerrado: "Cerrado",
};

export const etiquetaResultado = {
  confirmado: "Confirmado",
  sin_respuesta: "Sin respuesta",
  rechazado: "Rechazado",
};
