// URL base de la API. En producción viene de VITE_API_URL (p. ej. la URL de
// Render). Si no está definida, se usan rutas relativas y el proxy de Vite.
const API_URL = (import.meta.env.VITE_API_URL || "").replace(/\/+$/, "");

// La sesión ({ token, id, tipo, rut, nombre }) vive en sessionStorage: se borra al
// cerrar la pestaña.
const CLAVE_SESION = "sesion";

export function leerSesion() {
  try {
    return JSON.parse(sessionStorage.getItem(CLAVE_SESION));
  } catch {
    return null;
  }
}

export function guardarSesion(sesion) {
  sessionStorage.setItem(CLAVE_SESION, JSON.stringify(sesion));
}

export function borrarSesion() {
  sessionStorage.removeItem(CLAVE_SESION);
}

export async function api(url, options = {}) {
  const sesion = leerSesion();
  const headers = { "Content-Type": "application/json" };
  if (sesion?.token) headers.Authorization = `Bearer ${sesion.token}`;

  const res = await fetch(`${API_URL}${url}`, {
    ...options,
    headers,
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    // Respuesta sin cuerpo JSON (por ejemplo, 204).
  }
  if (!res.ok) {
    // Sesión vencida o cerrada: se avisa a App para volver al login.
    if (res.status === 401 && sesion?.token) {
      borrarSesion();
      window.dispatchEvent(new Event("sesion-expirada"));
    }
    const err = new Error(data?.error || "Error en el servidor.");
    err.status = res.status;
    throw err;
  }
  return data;
}
