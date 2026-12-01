import { useEffect, useState } from "react";
import { api } from "./api.js";
import { etiquetaRol } from "./util.js";

const usuarioVacio = { tipo: "recepcion", rut: "", password: "" };

// ---------------------------------------------------------------------
// Respaldo y restauración
// ---------------------------------------------------------------------
function Respaldo({ onSalir }) {
  const [archivo, setArchivo] = useState(null);
  const [confirmacion, setConfirmacion] = useState("");
  const [error, setError] = useState("");
  const [ok, setOk] = useState("");
  const [trabajando, setTrabajando] = useState(false);

  const descargar = async () => {
    setError("");
    setOk("");
    setTrabajando(true);
    try {
      const datos = await api("/api/respaldo");
      const blob = new Blob([JSON.stringify(datos, null, 2)], {
        type: "application/json",
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `respaldo-veterinaria-${datos.generado_en.slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      setOk("Respaldo descargado.");
    } catch (err) {
      setError(err.message);
    } finally {
      setTrabajando(false);
    }
  };

  const restaurar = async (e) => {
    e.preventDefault();
    setError("");
    setOk("");
    if (!archivo) {
      setError("Elige el archivo de respaldo.");
      return;
    }
    if (confirmacion !== "RESTAURAR") {
      setError('Escribe "RESTAURAR" para confirmar.');
      return;
    }
    let respaldo;
    try {
      respaldo = JSON.parse(await archivo.text());
    } catch {
      setError("El archivo no es un JSON válido.");
      return;
    }
    if (
      !confirm(
        "Se reemplazarán TODOS los datos actuales por los del respaldo y se cerrarán todas las sesiones. ¿Continuar?",
      )
    ) {
      return;
    }
    setTrabajando(true);
    try {
      await api("/api/restaurar", {
        method: "POST",
        body: { confirmar: confirmacion, respaldo },
      });
      // La restauración borra las sesiones: hay que volver a entrar.
      onSalir("Restauración completada. Inicia sesión de nuevo.");
    } catch (err) {
      setError(err.message);
      setTrabajando(false);
    }
  };

  return (
    <div className="respaldo">
      <h2>Respaldo</h2>
      <p>
        <button
          className="primario"
          type="button"
          onClick={descargar}
          disabled={trabajando}
        >
          Descargar respaldo
        </button>
      </p>
      <form onSubmit={restaurar} className="simple" noValidate>
        <h2>Restaurar desde archivo</h2>
        <p className="meta">
          Reemplaza todos los datos (incluidos los usuarios) por los del
          archivo. Esta acción no se puede deshacer.
        </p>
        <label>
          Archivo de respaldo (.json)
          <input
            type="file"
            accept="application/json,.json"
            onChange={(e) => setArchivo(e.target.files[0] ?? null)}
          />
        </label>
        <label>
          Escribe RESTAURAR para confirmar
          <input
            value={confirmacion}
            onChange={(e) => setConfirmacion(e.target.value)}
            autoComplete="off"
          />
        </label>
        <button className="primario" type="submit" disabled={trabajando}>
          {trabajando ? "Procesando…" : "Restaurar"}
        </button>
      </form>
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
    </div>
  );
}

// ---------------------------------------------------------------------
// Administración (solo admin): usuarios, respaldo y restauración.
// ---------------------------------------------------------------------
export default function Administracion({ onSalir }) {
  const [usuarios, setUsuarios] = useState([]);
  const [form, setForm] = useState(usuarioVacio);
  const [error, setError] = useState("");
  const [ok, setOk] = useState("");
  const [enviando, setEnviando] = useState(false);

  const cargar = () =>
    api("/api/usuarios")
      .then(setUsuarios)
      .catch((err) => setError(err.message));

  useEffect(() => {
    cargar();
  }, []);

  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));

  const crear = async (e) => {
    e.preventDefault();
    setError("");
    setOk("");
    setEnviando(true);
    try {
      const creado = await api("/api/usuarios", {
        method: "POST",
        body: { ...form, rut: form.rut.trim() },
      });
      setOk(`Usuario ${creado.rut} creado.`);
      setForm(usuarioVacio);
      cargar();
    } catch (err) {
      setError(err.status === 409 ? "Ya existe un usuario con ese RUT." : err.message);
    } finally {
      setEnviando(false);
    }
  };

  return (
    <main>
      <section aria-label="Usuarios">
        <h2>Usuarios</h2>
        <table className="tabla">
          <thead>
            <tr>
              <th>RUT</th>
              <th>Rol</th>
            </tr>
          </thead>
          <tbody>
            {usuarios.map((u) => (
              <tr key={u.id}>
                <td>{u.rut}</td>
                <td>{etiquetaRol[u.tipo] ?? u.tipo}</td>
              </tr>
            ))}
          </tbody>
        </table>

        <Respaldo onSalir={onSalir} />
      </section>

      <aside>
        <form onSubmit={crear} className="simple">
          <h2>Crear usuario</h2>
          <label>
            Rol
            <select value={form.tipo} onChange={set("tipo")}>
              <option value="recepcion">Recepción</option>
              <option value="veterinario">Veterinario</option>
              <option value="admin">Administración</option>
            </select>
          </label>
          <label>
            RUT
            <input
              required
              placeholder="12345678-9"
              pattern="[0-9]{7,8}-[0-9Kk]"
              value={form.rut}
              onChange={set("rut")}
            />
          </label>
          <label>
            Contraseña
            <input
              type="password"
              required
              minLength={8}
              autoComplete="new-password"
              value={form.password}
              onChange={set("password")}
            />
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
            {enviando ? "Creando…" : "Crear usuario"}
          </button>
        </form>
      </aside>
    </main>
  );
}
