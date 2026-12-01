import { useEffect, useState } from "react";
import { api } from "./api.js";
import { etiquetaRol } from "./util.js";

const usuarioVacio = { tipo: "recepcion", rut: "", password: "" };

// ---------------------------------------------------------------------
// Administración (solo admin): usuarios.
// ---------------------------------------------------------------------
export default function Administracion() {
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
