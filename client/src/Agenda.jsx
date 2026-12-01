import { useEffect, useMemo, useState } from "react";
import { api } from "./api.js";
import {
  ESTADOS_ACTIVOS,
  NUEVO,
  dia,
  duraciones,
  especies,
  etiquetaEstado,
  inicioDeHoy,
  minLocal,
  rangoHoras,
} from "./util.js";

const formVacio = {
  duenoId: "",
  mascotaId: "",
  mascota: { nombre: "", especie: "Perro", raza: "", fecha_nacimiento: "" },
  veterinario_id: "",
  fecha_hora: "",
  duracion_minutos: 30,
  motivo: "",
};

// ---------------------------------------------------------------------
// Agenda. Con puedeEditar (admin) se agendan, cancelan y marcan citas;
// sin él (veterinario) es solo lectura y la API devuelve solo sus citas.
// Los dueños y veterinarios nuevos se crean en Pacientes y en
// Administración (requieren RUT y cuenta); aquí solo se elige uno.
// ---------------------------------------------------------------------
export default function Agenda({ puedeEditar }) {
  const [citas, setCitas] = useState([]);
  const [vets, setVets] = useState([]);
  const [duenos, setDuenos] = useState([]);
  const [mascotas, setMascotas] = useState([]);
  const [form, setForm] = useState(formVacio);
  const [error, setError] = useState("");
  const [errorCarga, setErrorCarga] = useState("");
  const [ok, setOk] = useState("");
  const [cargando, setCargando] = useState(true);
  const [enviando, setEnviando] = useState(false);

  const cargar = async () => {
    try {
      const desde = `/api/citas?desde=${encodeURIComponent(inicioDeHoy())}`;
      if (puedeEditar) {
        const [c, v, d, m] = await Promise.all([
          api(desde),
          api("/api/veterinarios"),
          api("/api/duenos"),
          api("/api/mascotas"),
        ]);
        setCitas(c);
        setVets(v);
        setDuenos(d);
        setMascotas(m);
      } else {
        setCitas(await api(desde));
      }
      setErrorCarga("");
    } catch {
      setErrorCarga(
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

  const setMascota = (k) => (e) =>
    setForm((f) => ({ ...f, mascota: { ...f.mascota, [k]: e.target.value } }));

  const cambiarDueno = (e) =>
    setForm((f) => ({ ...f, duenoId: e.target.value, mascotaId: "" }));

  const agendar = async (e) => {
    e.preventDefault();
    setError("");
    setOk("");
    setEnviando(true);

    const duenoId = form.duenoId;
    let mascotaId = form.mascotaId;
    const vetId = form.veterinario_id;

    try {
      // 1. Mascota nueva.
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

      // 2. La cita.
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

  const nuevaMascota = form.mascotaId === NUEVO;

  return (
    <main>
      <section aria-label="Agenda" className={puedeEditar ? "" : "ancho"}>
        <p className="meta">
          {citas.length}{" "}
          {citas.length === 1
            ? "cita de hoy en adelante"
            : "citas de hoy en adelante"}
        </p>
        {cargando && <p className="vacio">Cargando citas…</p>}
        {errorCarga && (
          <p className="msg error" role="alert">
            {errorCarga}
          </p>
        )}
        {!cargando && !errorCarga && citas.length === 0 && (
          <p className="vacio">
            No hay citas para hoy ni próximas.
            {puedeEditar && " Agenda la primera con el formulario."}
          </p>
        )}
        {Object.entries(porDia).map(([d, lista]) => (
          <div className="dia" key={d}>
            <h2>{d}</h2>
            {lista.map((c) => {
              const yaEmpezo = new Date(c.fecha_hora) <= new Date();
              const puedeMarcar =
                puedeEditar && yaEmpezo && c.estado !== "cancelada";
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
                  {puedeEditar && ESTADOS_ACTIVOS.includes(c.estado) && (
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

      {puedeEditar && (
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
              </select>
            </label>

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
              </select>
            </label>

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
      )}
    </main>
  );
}
