import { useEffect, useState } from "react";
import { api } from "./api.js";
import { fechaHora } from "./util.js";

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
    </main>
  );
}
