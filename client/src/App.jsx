import { useEffect, useMemo, useState } from "react";

const NUEVO = "__nuevo__";
const especies = ["Perro", "Gato", "Ave", "Conejo", "Otro"];
const duraciones = [15, 30, 45, 60];
const ESTADOS_ACTIVOS = ["programada", "confirmada", "en_curso"];
const etiquetaEstado = {
  programada: "Programada",
  confirmada: "Confirmada",
  en_curso: "En curso",
  completada: "Completada",
  cancelada: "Cancelada",
  no_asistio: "No asistió",
};

const formVacio = {
  duenoId: "",
  dueno: { nombre: "", telefono: "", correo: "" },
  mascotaId: "",
  mascota: { nombre: "", especie: "Perro", raza: "", fecha_nacimiento: "" },
  veterinario_id: "",
  veterinario: { nombre: "", especialidad: "" },
  fecha_hora: "",
  duracion_minutos: 30,
  motivo: "",
};

// ---------------------------------------------------------------------
// Validación
// ---------------------------------------------------------------------
const limpiarTelefono = (t) => t.replace(/[\s()-]/g, "");
const telefonoValido = (t) => /^\+\d{11}$|^\d{9}$/.test(limpiarTelefono(t));
const correoValido = (c) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(c.trim());

function validarDueno({ telefono, correo }) {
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

function validarVeterinario({ nombre, especialidad }) {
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
const dia = (iso) =>
  new Date(iso).toLocaleDateString("es-CL", {
    weekday: "long",
    day: "numeric",
    month: "long",
  });

const hora = (iso) =>
  new Date(iso).toLocaleTimeString("es-CL", {
    hour: "2-digit",
    minute: "2-digit",
  });

const rangoHoras = (c) => {
  const inicio = new Date(c.fecha_hora);
  const fin = new Date(inicio.getTime() + c.duracion_minutos * 60000);
  return `${hora(inicio)} – ${hora(fin)}`;
};

const inicioDeHoy = () => {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d.toISOString();
};

function minLocal() {
  const d = new Date();
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  return d.toISOString().slice(0, 16);
}

// URL base de la API. En producción viene de VITE_API_URL (p. ej. la URL de
// Render). Si no está definida, se usan rutas relativas y el proxy de Vite.
const API_URL = (import.meta.env.VITE_API_URL || "").replace(/\/+$/, "");

async function api(url, options = {}) {
  const res = await fetch(`${API_URL}${url}`, {
    ...options,
    headers: { "Content-Type": "application/json" },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    // Respuesta sin cuerpo JSON (por ejemplo, 204).
  }
  if (!res.ok) {
    const err = new Error(data?.error || "Error en el servidor.");
    err.status = res.status;
    throw err;
  }
  return data;
}

// ---------------------------------------------------------------------
// Login
// ---------------------------------------------------------------------
function Login({ onLogin }) {
  const [rut, setRut] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [enviando, setEnviando] = useState(false);

  const entrar = async (e) => {
    e.preventDefault();
    setError("");
    setEnviando(true);
    try {
      const usuario = await api("/api/login", {
        method: "POST",
        body: { rut, password },
      });
      onLogin(usuario);
    } catch (err) {
      setError(err.message);
    } finally {
      setEnviando(false);
    }
  };

  return (
    <div className="page">
      <header>
        <h1>Clínica veterinaria</h1>
        <p>Inicia sesión para continuar</p>
      </header>
      <main>
        <form onSubmit={entrar} className="login">
          <h2>Iniciar sesión</h2>
          <label>
            RUT
            <input
              required
              placeholder="12345678-9"
              value={rut}
              onChange={(e) => setRut(e.target.value)}
              autoComplete="username"
            />
          </label>
          <label>
            Contraseña
            <input
              type="password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="current-password"
            />
          </label>
          {error && (
            <p className="msg error" role="alert">
              {error}
            </p>
          )}
          <button className="primario" type="submit" disabled={enviando}>
            {enviando ? "Entrando…" : "Entrar"}
          </button>
        </form>
      </main>
    </div>
  );
}

// ---------------------------------------------------------------------
// Vista del cliente: solo lectura de las citas
// ---------------------------------------------------------------------
function PanelCliente({ onSalir }) {
  const [citas, setCitas] = useState([]);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    api(`/api/citas?desde=${encodeURIComponent(inicioDeHoy())}`)
      .then((c) => setCitas(c))
      .catch(() => setError("No se pudieron cargar tus citas."))
      .finally(() => setCargando(false));
  }, []);

  const porDia = citas.reduce((acc, c) => {
    (acc[dia(c.fecha_hora)] ||= []).push(c);
    return acc;
  }, {});

  return (
    <div className="page">
      <header>
        <h1>Citas agendadas</h1>
        <p>
          <button className="link" onClick={onSalir}>
            Cerrar sesión
          </button>
        </p>
      </header>

      <main>
        <section aria-label="Citas" style={{ gridColumn: "1 / -1" }}>
          {cargando && <p className="vacio">Cargando citas…</p>}
          {error && (
            <p className="msg error" role="alert">
              {error}
            </p>
          )}
          {!cargando && !error && citas.length === 0 && (
            <p className="vacio">No hay citas agendadas.</p>
          )}
          {Object.entries(porDia).map(([d, lista]) => (
            <div className="dia" key={d}>
              <h2>{d}</h2>
              {lista.map((c) => (
                <article className="cita" key={c.id}>
                  <time>{rangoHoras(c)}</time>
                  <div className="info">
                    <strong>
                      {c.mascota} <span className="especie">{c.especie}</span>
                    </strong>
                    <span>{c.motivo}</span>
                    <span className="meta">
                      {c.veterinario} · {etiquetaEstado[c.estado] ?? c.estado}
                    </span>
                  </div>
                </article>
              ))}
            </div>
          ))}
        </section>
      </main>
    </div>
  );
}

// ---------------------------------------------------------------------
// Vista del admin: agenda completa
// ---------------------------------------------------------------------
function PanelAdmin({ onSalir }) {
  const [citas, setCitas] = useState([]);
  const [vets, setVets] = useState([]);
  const [duenos, setDuenos] = useState([]);
  const [mascotas, setMascotas] = useState([]);
  const [form, setForm] = useState(formVacio);
  const [errores, setErrores] = useState({});
  const [error, setError] = useState("");
  const [ok, setOk] = useState("");
  const [cargando, setCargando] = useState(true);
  const [enviando, setEnviando] = useState(false);

  const cargar = async () => {
    try {
      const [c, v, d, m] = await Promise.all([
        api(`/api/citas?desde=${encodeURIComponent(inicioDeHoy())}`),
        api("/api/veterinarios"),
        api("/api/duenos"),
        api("/api/mascotas"),
      ]);
      setCitas(c);
      setVets(v);
      setDuenos(d);
      setMascotas(m);
      setError("");
    } catch {
      setError(
        "No se pudo cargar la agenda. Revisa que el servidor y la base de datos estén funcionando.",
      );
    } finally {
      setCargando(false);
    }
  };

  useEffect(() => {
    cargar();
  }, []);

  const mascotasDelDueno = useMemo(
    () => mascotas.filter((m) => String(m.dueno_id) === String(form.duenoId)),
    [mascotas, form.duenoId],
  );

  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));

  const setDueno = (k) => (e) => {
    const valor = e.target.value;
    setForm((f) => ({ ...f, dueno: { ...f.dueno, [k]: valor } }));
    setErrores((er) => ({ ...er, [k]: undefined }));
  };

  const setMascota = (k) => (e) =>
    setForm((f) => ({ ...f, mascota: { ...f.mascota, [k]: e.target.value } }));

  const setVeterinario = (k) => (e) => {
    const valor = e.target.value;
    setForm((f) => ({
      ...f,
      veterinario: { ...f.veterinario, [k]: valor },
    }));
    setErrores((er) => ({ ...er, [k]: undefined }));
  };

  const cambiarDueno = (e) =>
    setForm((f) => ({ ...f, duenoId: e.target.value, mascotaId: "" }));

  const agendar = async (e) => {
    e.preventDefault();
    setError("");
    setOk("");

    const erroresNuevos = {
      ...(form.duenoId === NUEVO ? validarDueno(form.dueno) : {}),
      ...(form.veterinario_id === NUEVO
        ? validarVeterinario(form.veterinario)
        : {}),
    };
    if (Object.keys(erroresNuevos).length > 0) {
      setErrores(erroresNuevos);
      return;
    }
    setErrores({});
    setEnviando(true);

    let duenoId = form.duenoId;
    let mascotaId = form.mascotaId;
    let vetId = form.veterinario_id;

    try {
      // 1. Dueño nuevo.
      if (duenoId === NUEVO) {
        const d = form.dueno;
        const creado = await api("/api/duenos", {
          method: "POST",
          body: {
            nombre: d.nombre.trim(),
            telefono: d.telefono.trim() ? limpiarTelefono(d.telefono) : null,
            correo: d.correo.trim() || null,
          },
        });
        duenoId = String(creado.id);
        setForm((f) => ({ ...f, duenoId }));
      }

      // 2. Mascota nueva.
      let nombreMascota = "";
      if (mascotaId === NUEVO) {
        const m = form.mascota;
        const creada = await api("/api/mascotas", {
          method: "POST",
          body: {
            dueno_id: Number(duenoId),
            nombre: m.nombre.trim(),
            especie: m.especie,
            raza: m.raza.trim() || null,
            fecha_nacimiento: m.fecha_nacimiento || null,
          },
        });
        mascotaId = String(creada.id);
        nombreMascota = creada.nombre;
        setForm((f) => ({ ...f, mascotaId }));
      } else {
        nombreMascota =
          mascotas.find((m) => String(m.id) === String(mascotaId))?.nombre ??
          "";
      }

      // 3. Veterinario nuevo.
      if (vetId === NUEVO) {
        const v = form.veterinario;
        const creado = await api("/api/veterinarios", {
          method: "POST",
          body: {
            nombre: v.nombre.trim(),
            especialidad: v.especialidad.trim(),
          },
        });
        vetId = String(creado.id);
        setForm((f) => ({ ...f, veterinario_id: vetId }));
      }

      // 4. La cita.
      await api("/api/citas", {
        method: "POST",
        body: {
          mascota_id: Number(mascotaId),
          veterinario_id: Number(vetId),
          fecha_hora: new Date(form.fecha_hora).toISOString(),
          duracion_minutos: Number(form.duracion_minutos),
          motivo: form.motivo.trim(),
        },
      });

      setOk(`Cita agendada para ${nombreMascota}.`);
      setForm(formVacio);
      await cargar();
    } catch (err) {
      setError(
        err.status === 409
          ? "Ese veterinario ya tiene una cita que se cruza con ese horario. Elige otra hora."
          : err.message,
      );
      await cargar();
    } finally {
      setEnviando(false);
    }
  };

  const cancelar = async (c) => {
    if (!confirm(`¿Cancelar la cita de ${c.mascota}?`)) return;
    try {
      await api(`/api/citas/${c.id}/cancelar`, { method: "PATCH" });
      cargar();
    } catch (err) {
      setError(err.message);
    }
  };

  const marcarAsistencia = async (c, asistio) => {
    try {
      await api(`/api/citas/${c.id}/estado`, {
        method: "PATCH",
        body: { estado: asistio ? "completada" : "no_asistio" },
      });
      cargar();
    } catch (err) {
      setError(err.message);
    }
  };

  const porDia = citas.reduce((acc, c) => {
    (acc[dia(c.fecha_hora)] ||= []).push(c);
    return acc;
  }, {});

  const nuevoDueno = form.duenoId === NUEVO;
  const nuevaMascota = form.mascotaId === NUEVO;
  const nuevoVeterinario = form.veterinario_id === NUEVO;

  return (
    <div className="page">
      <header>
        <h1>Agenda de la clínica</h1>
        <p>
          {citas.length}{" "}
          {citas.length === 1
            ? "cita de hoy en adelante"
            : "citas de hoy en adelante"}{" "}
          ·{" "}
          <button className="link" onClick={onSalir}>
            Cerrar sesión
          </button>
        </p>
      </header>

      <main>
        <section aria-label="Agenda">
          {cargando && <p className="vacio">Cargando citas…</p>}
          {!cargando && citas.length === 0 && (
            <p className="vacio">
              No hay citas para hoy ni próximas. Agenda la primera con el
              formulario.
            </p>
          )}
          {Object.entries(porDia).map(([d, lista]) => (
            <div className="dia" key={d}>
              <h2>{d}</h2>
              {lista.map((c) => {
                const yaEmpezo = new Date(c.fecha_hora) <= new Date();
                const puedeMarcar = yaEmpezo && c.estado !== "cancelada";
                return (
                  <article className="cita" key={c.id}>
                    <time>{rangoHoras(c)}</time>
                    <div className="info">
                      <strong>
                        {c.mascota} <span className="especie">{c.especie}</span>
                      </strong>
                      <span>{c.motivo}</span>
                      <span className="meta">
                        Dueño: {c.dueno}
                        {c.telefono && `, ${c.telefono}`} · {c.veterinario} ·{" "}
                        {etiquetaEstado[c.estado] ?? c.estado}
                      </span>
                      {puedeMarcar && (
                        <label className="asistencia">
                          <input
                            type="checkbox"
                            checked={c.estado === "completada"}
                            onChange={(e) =>
                              marcarAsistencia(c, e.target.checked)
                            }
                          />
                          Asistió a la cita
                        </label>
                      )}
                    </div>
                    {ESTADOS_ACTIVOS.includes(c.estado) && (
                      <button className="link" onClick={() => cancelar(c)}>
                        Cancelar
                      </button>
                    )}
                  </article>
                );
              })}
            </div>
          ))}
        </section>

        <aside>
          <form onSubmit={agendar} noValidate>
            <h2>Agendar cita</h2>

            <label>
              Dueño
              <select required value={form.duenoId} onChange={cambiarDueno}>
                <option value="">Elige un dueño</option>
                {duenos.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.nombre}
                  </option>
                ))}
                <option value={NUEVO}>+ Nuevo dueño</option>
              </select>
            </label>

            {nuevoDueno && (
              <fieldset>
                <legend>Datos del nuevo dueño</legend>
                <label>
                  Nombre
                  <input
                    required
                    value={form.dueno.nombre}
                    onChange={setDueno("nombre")}
                  />
                </label>
                <label>
                  Teléfono
                  <input
                    type="tel"
                    placeholder="+56912345678 o 912345678"
                    value={form.dueno.telefono}
                    onChange={setDueno("telefono")}
                    aria-invalid={Boolean(errores.telefono)}
                    aria-describedby={
                      errores.telefono ? "err-telefono" : undefined
                    }
                  />
                  {errores.telefono && (
                    <span id="err-telefono" className="campo-error">
                      {errores.telefono}
                    </span>
                  )}
                </label>
                <label>
                  Correo
                  <input
                    type="email"
                    placeholder="nombre@dominio.cl"
                    value={form.dueno.correo}
                    onChange={setDueno("correo")}
                    aria-invalid={Boolean(errores.correo)}
                    aria-describedby={errores.correo ? "err-correo" : undefined}
                  />
                  {errores.correo && (
                    <span id="err-correo" className="campo-error">
                      {errores.correo}
                    </span>
                  )}
                </label>
              </fieldset>
            )}

            {form.duenoId && (
              <label>
                Mascota
                <select
                  required
                  value={form.mascotaId}
                  onChange={set("mascotaId")}
                >
                  <option value="">Elige una mascota</option>
                  {mascotasDelDueno.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.nombre} · {m.especie}
                    </option>
                  ))}
                  <option value={NUEVO}>+ Nueva mascota</option>
                </select>
              </label>
            )}

            {nuevaMascota && (
              <fieldset>
                <legend>Datos de la nueva mascota</legend>
                <label>
                  Nombre
                  <input
                    required
                    value={form.mascota.nombre}
                    onChange={setMascota("nombre")}
                  />
                </label>
                <label>
                  Especie
                  <select
                    value={form.mascota.especie}
                    onChange={setMascota("especie")}
                  >
                    {especies.map((s) => (
                      <option key={s}>{s}</option>
                    ))}
                  </select>
                </label>
                <label>
                  Raza
                  <input
                    value={form.mascota.raza}
                    onChange={setMascota("raza")}
                  />
                </label>
                <label>
                  Fecha de nacimiento
                  <input
                    type="date"
                    value={form.mascota.fecha_nacimiento}
                    onChange={setMascota("fecha_nacimiento")}
                  />
                </label>
              </fieldset>
            )}

            <label>
              Motivo de la consulta
              <input
                required
                value={form.motivo}
                onChange={set("motivo")}
                placeholder="Vacuna, control, herida…"
              />
            </label>

            <label>
              Veterinario
              <select
                required
                value={form.veterinario_id}
                onChange={set("veterinario_id")}
              >
                <option value="">Elige uno</option>
                {vets.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.nombre} · {v.especialidad}
                  </option>
                ))}
                <option value={NUEVO}>+ Nuevo veterinario</option>
              </select>
            </label>

            {nuevoVeterinario && (
              <fieldset>
                <legend>Datos del nuevo veterinario</legend>
                <label>
                  Nombre
                  <input
                    required
                    value={form.veterinario.nombre}
                    onChange={setVeterinario("nombre")}
                    aria-invalid={Boolean(errores.nombre)}
                    aria-describedby={
                      errores.nombre ? "err-vet-nombre" : undefined
                    }
                  />
                  {errores.nombre && (
                    <span id="err-vet-nombre" className="campo-error">
                      {errores.nombre}
                    </span>
                  )}
                </label>
                <label>
                  Especialidad
                  <input
                    required
                    placeholder="Medicina general, cirugía, exóticos…"
                    value={form.veterinario.especialidad}
                    onChange={setVeterinario("especialidad")}
                    aria-invalid={Boolean(errores.especialidad)}
                    aria-describedby={
                      errores.especialidad ? "err-vet-especialidad" : undefined
                    }
                  />
                  {errores.especialidad && (
                    <span id="err-vet-especialidad" className="campo-error">
                      {errores.especialidad}
                    </span>
                  )}
                </label>
              </fieldset>
            )}

            <label>
              Fecha y hora
              <input
                type="datetime-local"
                required
                min={minLocal()}
                value={form.fecha_hora}
                onChange={set("fecha_hora")}
              />
            </label>

            <label>
              Duración
              <select
                value={form.duracion_minutos}
                onChange={set("duracion_minutos")}
              >
                {duraciones.map((d) => (
                  <option key={d} value={d}>
                    {d} minutos
                  </option>
                ))}
              </select>
            </label>

            {error && (
              <p className="msg error" role="alert">
                {error}
              </p>
            )}
            {ok && (
              <p className="msg ok" role="status">
                {ok}
              </p>
            )}

            <button className="primario" type="submit" disabled={enviando}>
              {enviando ? "Agendando…" : "Agendar cita"}
            </button>
          </form>
        </aside>
      </main>
    </div>
  );
}

// ---------------------------------------------------------------------
// Raíz: decide qué mostrar según la sesión
// ---------------------------------------------------------------------
export default function App() {
  const [usuario, setUsuario] = useState(() => {
    try {
      return JSON.parse(sessionStorage.getItem("usuario"));
    } catch {
      return null;
    }
  });

  const entrar = (u) => {
    sessionStorage.setItem("usuario", JSON.stringify(u));
    setUsuario(u);
  };

  const salir = () => {
    sessionStorage.removeItem("usuario");
    setUsuario(null);
  };

  if (!usuario) return <Login onLogin={entrar} />;
  if (usuario.tipo === "admin") return <PanelAdmin onSalir={salir} />;
  return <PanelCliente onSalir={salir} />;
}
