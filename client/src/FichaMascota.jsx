import { useEffect, useState } from "react";
import { api } from "./api.js";
import {
  etiquetaPreventivo,
  fechaCorta,
  fechaHora,
  hoyLocal,
} from "./util.js";

// ---------------------------------------------------------------------
// Antecedentes: historial clínico, más reciente primero.
// Solo el veterinario agrega notas; el admin solo las lee.
// ---------------------------------------------------------------------
function Antecedentes({ mascotaId, puedeEscribir }) {
  const [lista, setLista] = useState([]);
  const [nota, setNota] = useState("");
  const [error, setError] = useState("");
  const [enviando, setEnviando] = useState(false);

  const cargar = () =>
    api(`/api/mascotas/${mascotaId}/antecedentes`)
      .then(setLista)
      .catch((err) => setError(err.message));

  useEffect(() => {
    cargar();
  }, [mascotaId]);

  const agregar = async (e) => {
    e.preventDefault();
    setError("");
    if (!nota.trim()) {
      setError("Escribe la nota antes de guardarla.");
      return;
    }
    setEnviando(true);
    try {
      await api(`/api/mascotas/${mascotaId}/antecedentes`, {
        method: "POST",
        body: { nota: nota.trim() },
      });
      setNota("");
      cargar();
    } catch (err) {
      setError(err.message);
    } finally {
      setEnviando(false);
    }
  };

  return (
    <section aria-label="Antecedentes">
      <h2>Antecedentes</h2>
      {puedeEscribir && (
        <form onSubmit={agregar} className="simple" noValidate>
          <label>
            Nueva nota
            <textarea
              rows={3}
              value={nota}
              onChange={(e) => setNota(e.target.value)}
            />
          </label>
          <button className="primario" type="submit" disabled={enviando}>
            {enviando ? "Guardando…" : "Agregar nota"}
          </button>
        </form>
      )}
      {error && (
        <p className="msg error" role="alert">
          {error}
        </p>
      )}
      {lista.length === 0 && !error && (
        <p className="vacio">Sin antecedentes registrados.</p>
      )}
      {lista.map((a) => (
        <article className="nota" key={a.id}>
          <p>{a.nota}</p>
          <span className="meta">
            {fechaHora(a.creado_en)} · {a.autor_rut}
          </span>
        </article>
      ))}
    </section>
  );
}

// ---------------------------------------------------------------------
// Vacunas y desparasitación. Solo el veterinario registra.
// ---------------------------------------------------------------------
const preventivoVacio = { tipo: "vacuna", fecha: "", proxima_fecha: "" };

function Preventivos({ mascotaId, puedeEscribir }) {
  const [lista, setLista] = useState([]);
  const [form, setForm] = useState(preventivoVacio);
  const [error, setError] = useState("");
  const [enviando, setEnviando] = useState(false);

  const cargar = () =>
    api(`/api/mascotas/${mascotaId}/preventivos`)
      .then(setLista)
      .catch((err) => setError(err.message));

  useEffect(() => {
    cargar();
  }, [mascotaId]);

  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));

  const agregar = async (e) => {
    e.preventDefault();
    setError("");
    if (!form.fecha || !form.proxima_fecha) {
      setError("Indica la fecha de aplicación y la próxima fecha.");
      return;
    }
    if (form.fecha > hoyLocal()) {
      setError("La fecha de aplicación no puede ser futura.");
      return;
    }
    if (form.proxima_fecha <= form.fecha) {
      setError("La próxima fecha debe ser posterior a la fecha de aplicación.");
      return;
    }
    setEnviando(true);
    try {
      await api(`/api/mascotas/${mascotaId}/preventivos`, {
        method: "POST",
        body: form,
      });
      setForm(preventivoVacio);
      cargar();
    } catch (err) {
      setError(err.message);
    } finally {
      setEnviando(false);
    }
  };

  return (
    <aside aria-label="Vacunas y desparasitación">
      <h2>Vacunas y desparasitación</h2>
      {puedeEscribir && (
        <form onSubmit={agregar} className="simple" noValidate>
          <label>
            Tipo
            <select value={form.tipo} onChange={set("tipo")}>
              <option value="vacuna">Vacuna</option>
              <option value="desparasitacion">Desparasitación</option>
            </select>
          </label>
          <label>
            Fecha de aplicación
            <input
              type="date"
              required
              max={hoyLocal()}
              value={form.fecha}
              onChange={set("fecha")}
            />
          </label>
          <label>
            Próxima fecha
            <input
              type="date"
              required
              min={form.fecha || undefined}
              value={form.proxima_fecha}
              onChange={set("proxima_fecha")}
            />
          </label>
          <button className="primario" type="submit" disabled={enviando}>
            {enviando ? "Guardando…" : "Registrar"}
          </button>
        </form>
      )}
      {error && (
        <p className="msg error" role="alert">
          {error}
        </p>
      )}
      {lista.length === 0 && !error && (
        <p className="vacio">Sin registros.</p>
      )}
      {lista.map((r) => (
        <article className="nota" key={r.id}>
          <p>
            <strong>{etiquetaPreventivo[r.tipo] ?? r.tipo}</strong> ·{" "}
            {fechaCorta(r.fecha)}
          </p>
          <span className="meta">
            Próxima: {fechaCorta(r.proxima_fecha)} · {r.profesional_rut}
          </span>
        </article>
      ))}
    </aside>
  );
}

// ---------------------------------------------------------------------
// Ficha de la mascota (veterinario y admin)
// ---------------------------------------------------------------------
export default function FichaMascota({ mascota, puedeEscribir, onVolver }) {
  return (
    <main>
      <div className="ancho">
        <button className="link" onClick={onVolver}>
          ← Volver a pacientes
        </button>
        <h2 className="titulo-ficha">
          {mascota.nombre} <span className="especie">{mascota.especie}</span>
        </h2>
        <p className="meta">
          Dueño: {mascota.dueno}
          {mascota.raza && ` · Raza: ${mascota.raza}`}
          {mascota.fecha_nacimiento &&
            ` · Nacimiento: ${mascota.fecha_nacimiento}`}
        </p>
      </div>
      <Antecedentes mascotaId={mascota.id} puedeEscribir={puedeEscribir} />
      <Preventivos mascotaId={mascota.id} puedeEscribir={puedeEscribir} />
    </main>
  );
}
