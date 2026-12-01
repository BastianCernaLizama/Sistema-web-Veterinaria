import { useEffect, useState } from "react";
import { api } from "./api.js";
import { dia, etiquetaEstado, rangoHoras } from "./util.js";
import FichaMascota from "./FichaMascota.jsx";

// Vistas del dueño, solo lectura. La API ya devuelve únicamente sus
// datos, sus mascotas y las citas de sus mascotas.

// ---------------------------------------------------------------------
// Mis mascotas: sus datos y sus mascotas, cada una con su ficha
// ---------------------------------------------------------------------
export function MisMascotas() {
  const [yo, setYo] = useState(null);
  const [mascotas, setMascotas] = useState([]);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState("");
  const [ficha, setFicha] = useState(null);

  useEffect(() => {
    Promise.all([api("/api/duenos"), api("/api/mascotas")])
      .then(([duenos, m]) => {
        setYo(duenos[0] ?? null);
        setMascotas(m);
      })
      .catch((err) => setError(err.message))
      .finally(() => setCargando(false));
  }, []);

  if (ficha) {
    return (
      <FichaMascota
        mascota={ficha}
        puedeEscribir={false}
        mostrarAvisos
        textoVolver="← Volver a mis mascotas"
        onVolver={() => setFicha(null)}
      />
    );
  }

  return (
    <main>
      <section aria-label="Mis mascotas" className="ancho">
        {yo && (
          <p className="meta">
            {yo.nombre} ·{" "}
            {[yo.telefono, yo.correo].filter(Boolean).join(" · ") ||
              "Sin datos de contacto"}{" "}
            · {yo.acepta_avisos ? "Autoriza avisos" : "No autoriza avisos"}
          </p>
        )}
        {error && (
          <p className="msg error" role="alert">
            {error}
          </p>
        )}
        {cargando && <p className="vacio">Cargando mascotas…</p>}
        {!cargando && !error && mascotas.length === 0 && (
          <p className="vacio">No tienes mascotas registradas.</p>
        )}
        {mascotas.map((m) => (
          <article className="cita paciente" key={m.id}>
            <div className="info">
              <strong>
                {m.nombre} <span className="especie">{m.especie}</span>
              </strong>
              <span className="meta">
                {[m.raza, m.fecha_nacimiento && `Nacimiento: ${m.fecha_nacimiento}`]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            </div>
            <div className="acciones">
              <button className="link" onClick={() => setFicha(m)}>
                Ver ficha
              </button>
            </div>
          </article>
        ))}
      </section>
    </main>
  );
}

// ---------------------------------------------------------------------
// Mis citas: todas las citas de sus mascotas, próximas y anteriores
// ---------------------------------------------------------------------
function ListaCitas({ citas }) {
  const porDia = citas.reduce((acc, c) => {
    (acc[dia(c.fecha_hora)] ||= []).push(c);
    return acc;
  }, {});

  return Object.entries(porDia).map(([d, lista]) => (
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
              {c.veterinario} · {etiquetaEstado[c.estado] ?? c.estado} ·{" "}
              {new Date(c.fecha_hora).getFullYear()}
            </span>
          </div>
        </article>
      ))}
    </div>
  ));
}

export function MisCitas() {
  const [citas, setCitas] = useState([]);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    api("/api/citas")
      .then(setCitas)
      .catch((err) => setError(err.message))
      .finally(() => setCargando(false));
  }, []);

  const ahora = new Date();
  const proximas = citas.filter((c) => new Date(c.fecha_hora) >= ahora);
  // Las anteriores, de la más reciente a la más antigua.
  const anteriores = citas
    .filter((c) => new Date(c.fecha_hora) < ahora)
    .reverse();

  return (
    <main>
      <section aria-label="Mis citas" className="ancho">
        {error && (
          <p className="msg error" role="alert">
            {error}
          </p>
        )}
        {cargando && <p className="vacio">Cargando citas…</p>}

        {!cargando && !error && (
          <>
            <h2>Próximas citas</h2>
            {proximas.length === 0 ? (
              <p className="vacio">No tienes citas próximas.</p>
            ) : (
              <ListaCitas citas={proximas} />
            )}

            <h2 className="titulo-seccion">Citas anteriores</h2>
            {anteriores.length === 0 ? (
              <p className="vacio">No hay citas anteriores.</p>
            ) : (
              <ListaCitas citas={anteriores} />
            )}
          </>
        )}
      </section>
    </main>
  );
}
