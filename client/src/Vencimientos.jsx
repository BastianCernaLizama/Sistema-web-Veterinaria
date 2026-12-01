import { useEffect, useState } from "react";
import { api } from "./api.js";
import { etiquetaPreventivo, fechaCorta, fechaHora, hoyLocal } from "./util.js";

const etiquetaEstadoAviso = {
  pendiente: "Pendiente",
  gestionado: "Gestionado",
  cerrado: "Cerrado",
};

const etiquetaResultado = {
  confirmado: "Confirmado",
  sin_respuesta: "Sin respuesta",
  rechazado: "Rechazado",
};

// ---------------------------------------------------------------------
// Registro del resultado de un aviso pendiente
// ---------------------------------------------------------------------
function GestionAviso({ aviso, onGuardado }) {
  const [resultado, setResultado] = useState("confirmado");
  const [fechaRevision, setFechaRevision] = useState("");
  const [error, setError] = useState("");
  const [enviando, setEnviando] = useState(false);

  const guardar = async (e) => {
    e.preventDefault();
    setError("");
    if (
      resultado === "sin_respuesta" &&
      (!fechaRevision || fechaRevision <= hoyLocal())
    ) {
      setError("Indica una fecha de revisión futura.");
      return;
    }
    setEnviando(true);
    try {
      await api(`/api/avisos/${aviso.id}/resultado`, {
        method: "PATCH",
        body: {
          resultado,
          fecha_revision: resultado === "sin_respuesta" ? fechaRevision : null,
        },
      });
      onGuardado();
    } catch (err) {
      setError(err.message);
    } finally {
      setEnviando(false);
    }
  };

  return (
    <form onSubmit={guardar} className="simple gestion" noValidate>
      <select
        aria-label="Resultado"
        value={resultado}
        onChange={(e) => setResultado(e.target.value)}
      >
        <option value="confirmado">Confirmado</option>
        <option value="sin_respuesta">Sin respuesta</option>
        <option value="rechazado">Rechazado</option>
      </select>
      {resultado === "sin_respuesta" && (
        <input
          type="date"
          aria-label="Fecha de revisión"
          min={hoyLocal()}
          value={fechaRevision}
          onChange={(e) => setFechaRevision(e.target.value)}
        />
      )}
      <button className="primario" type="submit" disabled={enviando}>
        Registrar
      </button>
      {error && (
        <span className="campo-error" role="alert">
          {error}
        </span>
      )}
    </form>
  );
}

// ---------------------------------------------------------------------
// Vencimientos: avisos de vacunas y desparasitación (admin y recepción)
// ---------------------------------------------------------------------
export default function Vencimientos() {
  const [avisos, setAvisos] = useState([]);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState("");
  const [ok, setOk] = useState("");

  const cargar = () =>
    api("/api/avisos")
      .then((a) => {
        setAvisos(a);
        setError("");
      })
      .catch((err) => setError(err.message))
      .finally(() => setCargando(false));

  useEffect(() => {
    cargar();
  }, []);

  const generar = async () => {
    setOk("");
    setError("");
    try {
      const { creados } = await api("/api/avisos/generar", { method: "POST" });
      setOk(
        creados === 1
          ? "Se creó 1 aviso nuevo."
          : `Se crearon ${creados} avisos nuevos.`,
      );
      cargar();
    } catch (err) {
      setError(err.message);
    }
  };

  const hoy = hoyLocal();

  return (
    <main>
      <section aria-label="Vencimientos" className="ancho">
        <h2>Vencimientos y avisos</h2>
        <p className="meta">
          Se crea un aviso por cada vacuna o desparasitación que vence en los
          próximos 30 días (o ya venció), si el dueño autorizó avisos y tiene
          teléfono o correo. Se generan solos cada 24 horas.{" "}
          <button className="link" onClick={generar}>
            Generar avisos ahora
          </button>
        </p>
        {ok && (
          <p className="msg ok" role="status">
            {ok}
          </p>
        )}
        {error && (
          <p className="msg error" role="alert">
            {error}
          </p>
        )}
        {cargando && <p className="vacio">Cargando avisos…</p>}
        {!cargando && !error && avisos.length === 0 && (
          <p className="vacio">No hay avisos.</p>
        )}
        {avisos.length > 0 && (
          <table className="tabla">
            <thead>
              <tr>
                <th>Vence</th>
                <th>Mascota</th>
                <th>Dueño y contacto</th>
                <th>Estado</th>
                <th>Gestión</th>
              </tr>
            </thead>
            <tbody>
              {avisos.map((a) => (
                <tr key={a.id}>
                  <td>
                    {fechaCorta(a.proxima_fecha)}
                    {a.proxima_fecha < hoy && (
                      <span className="campo-error"> (vencido)</span>
                    )}
                    <br />
                    <span className="meta">
                      {etiquetaPreventivo[a.tipo] ?? a.tipo}
                    </span>
                  </td>
                  <td>{a.mascota}</td>
                  <td>
                    {a.dueno}
                    <br />
                    <span className="meta">
                      {[a.telefono, a.correo].filter(Boolean).join(" · ")}
                    </span>
                  </td>
                  <td>
                    {etiquetaEstadoAviso[a.estado] ?? a.estado}
                    {a.resultado && (
                      <>
                        <br />
                        <span className="meta">
                          {etiquetaResultado[a.resultado] ?? a.resultado}
                          {a.fecha_revision &&
                            ` · revisar el ${fechaCorta(a.fecha_revision)}`}
                        </span>
                      </>
                    )}
                    {a.responsable_rut && (
                      <>
                        <br />
                        <span className="meta">
                          {a.responsable_rut} · {fechaHora(a.gestionado_en)}
                        </span>
                      </>
                    )}
                  </td>
                  <td>
                    {a.estado === "pendiente" ? (
                      <GestionAviso aviso={a} onGuardado={cargar} />
                    ) : (
                      <span className="meta">—</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </main>
  );
}
