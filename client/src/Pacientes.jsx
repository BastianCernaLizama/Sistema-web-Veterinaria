import { useEffect, useState } from "react";
import { api } from "./api.js";
import {
  especies,
  limpiarTelefono,
  normalizarRut,
  validarCuenta,
  validarDueno,
} from "./util.js";
import FichaMascota from "./FichaMascota.jsx";

export const duenoVacio = {
  nombre: "",
  telefono: "",
  correo: "",
  acepta_avisos: false,
};
const mascotaVacia = {
  nombre: "",
  especie: "Perro",
  raza: "",
  fecha_nacimiento: "",
};

// ---------------------------------------------------------------------
// RUT y contraseña inicial de una cuenta nueva (form: { rut, password })
// ---------------------------------------------------------------------
export function CamposCuenta({ form, errores, set }) {
  return (
    <fieldset>
      <legend>Cuenta de acceso</legend>
      <label>
        RUT
        <input
          required
          placeholder="12345678-5"
          value={form.rut}
          onChange={set("rut")}
          aria-invalid={Boolean(errores.rut)}
          autoComplete="off"
        />
        {errores.rut && <span className="campo-error">{errores.rut}</span>}
      </label>
      <label>
        Contraseña inicial
        <input
          type="password"
          required
          minLength={8}
          autoComplete="new-password"
          value={form.password}
          onChange={set("password")}
          aria-invalid={Boolean(errores.password)}
        />
        {errores.password && (
          <span className="campo-error">{errores.password}</span>
        )}
      </label>
    </fieldset>
  );
}

// ---------------------------------------------------------------------
// Formulario de dueño. Alta (con su cuenta: RUT y contraseña inicial)
// y edición de los datos de contacto.
// ---------------------------------------------------------------------
export function FormDueno({ inicial, onGuardado, onCancelar }) {
  const esNuevo = !inicial.id;
  const [form, setForm] = useState({
    nombre: inicial.nombre ?? "",
    telefono: inicial.telefono ?? "",
    correo: inicial.correo ?? "",
    acepta_avisos: Boolean(inicial.acepta_avisos),
    rut: "",
    password: "",
  });
  const [errores, setErrores] = useState({});
  const [error, setError] = useState("");
  const [enviando, setEnviando] = useState(false);

  const set = (k) => (e) => {
    const valor = e.target.value;
    setForm((f) => ({ ...f, [k]: valor }));
    setErrores((er) => ({ ...er, [k]: undefined }));
  };

  const guardar = async (e) => {
    e.preventDefault();
    setError("");
    const nuevos = {
      ...validarDueno(form),
      ...(esNuevo ? validarCuenta(form) : {}),
    };
    if (!form.nombre.trim()) nuevos.nombre = "Escribe el nombre del dueño.";
    if (Object.keys(nuevos).length > 0) {
      setErrores(nuevos);
      return;
    }
    setEnviando(true);
    try {
      await api(esNuevo ? "/api/duenos" : `/api/duenos/${inicial.id}`, {
        method: esNuevo ? "POST" : "PUT",
        body: {
          nombre: form.nombre.trim(),
          telefono: form.telefono.trim() ? limpiarTelefono(form.telefono) : null,
          correo: form.correo.trim() || null,
          acepta_avisos: form.acepta_avisos,
          ...(esNuevo && {
            rut: normalizarRut(form.rut),
            password: form.password,
          }),
        },
      });
      if (esNuevo) setForm({ ...duenoVacio, rut: "", password: "" });
      onGuardado(`Dueño ${form.nombre.trim()} guardado.`);
    } catch (err) {
      setError(
        err.status === 409
          ? "Ya existe un usuario con ese RUT o un dueño con ese correo."
          : err.message,
      );
    } finally {
      setEnviando(false);
    }
  };

  return (
    <form onSubmit={guardar} noValidate>
      <h2>{inicial.id ? "Editar dueño" : "Nuevo dueño"}</h2>
      <label>
        Nombre
        <input
          required
          value={form.nombre}
          onChange={set("nombre")}
          aria-invalid={Boolean(errores.nombre)}
        />
        {errores.nombre && (
          <span className="campo-error">{errores.nombre}</span>
        )}
      </label>
      <label>
        Teléfono
        <input
          type="tel"
          placeholder="+56912345678 o 912345678"
          value={form.telefono}
          onChange={set("telefono")}
          aria-invalid={Boolean(errores.telefono)}
        />
        {errores.telefono && (
          <span className="campo-error">{errores.telefono}</span>
        )}
      </label>
      <label>
        Correo
        <input
          type="email"
          placeholder="nombre@dominio.cl"
          value={form.correo}
          onChange={set("correo")}
          aria-invalid={Boolean(errores.correo)}
        />
        {errores.correo && (
          <span className="campo-error">{errores.correo}</span>
        )}
      </label>
      <label className="check">
        <input
          type="checkbox"
          checked={form.acepta_avisos}
          onChange={(e) => {
            const valor = e.target.checked;
            setForm((f) => ({ ...f, acepta_avisos: valor }));
          }}
        />
        Autoriza recibir avisos
      </label>
      {esNuevo && <CamposCuenta form={form} errores={errores} set={set} />}
      {error && (
        <p className="msg error" role="alert">
          {error}
        </p>
      )}
      <button className="primario" type="submit" disabled={enviando}>
        {enviando ? "Guardando…" : "Guardar"}
      </button>
      {onCancelar && (
        <button type="button" className="link" onClick={onCancelar}>
          Cancelar
        </button>
      )}
    </form>
  );
}

// ---------------------------------------------------------------------
// Formulario de mascota (alta y edición)
// ---------------------------------------------------------------------
function FormMascota({ inicial, duenos, onGuardado, onCancelar }) {
  const [form, setForm] = useState({
    dueno_id: String(inicial.dueno_id ?? ""),
    nombre: inicial.nombre ?? "",
    especie: inicial.especie ?? "Perro",
    raza: inicial.raza ?? "",
    fecha_nacimiento: inicial.fecha_nacimiento ?? "",
  });
  const [error, setError] = useState("");
  const [enviando, setEnviando] = useState(false);

  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));

  // Si la especie guardada no está en la lista, se agrega como opción.
  const opcionesEspecie = especies.includes(form.especie)
    ? especies
    : [...especies, form.especie];

  const guardar = async (e) => {
    e.preventDefault();
    setError("");
    if (!form.nombre.trim() || !form.dueno_id) {
      setError("El dueño y el nombre de la mascota son obligatorios.");
      return;
    }
    setEnviando(true);
    try {
      await api(inicial.id ? `/api/mascotas/${inicial.id}` : "/api/mascotas", {
        method: inicial.id ? "PUT" : "POST",
        body: {
          dueno_id: Number(form.dueno_id),
          nombre: form.nombre.trim(),
          especie: form.especie,
          raza: form.raza.trim() || null,
          fecha_nacimiento: form.fecha_nacimiento || null,
        },
      });
      onGuardado(`Mascota ${form.nombre.trim()} guardada.`);
    } catch (err) {
      setError(err.message);
    } finally {
      setEnviando(false);
    }
  };

  return (
    <form onSubmit={guardar} noValidate>
      <h2>{inicial.id ? "Editar mascota" : "Nueva mascota"}</h2>
      <label>
        Dueño
        <select required value={form.dueno_id} onChange={set("dueno_id")}>
          <option value="">Elige un dueño</option>
          {duenos.map((d) => (
            <option key={d.id} value={d.id}>
              {d.nombre}
            </option>
          ))}
        </select>
      </label>
      <label>
        Nombre
        <input required value={form.nombre} onChange={set("nombre")} />
      </label>
      <label>
        Especie
        <select value={form.especie} onChange={set("especie")}>
          {opcionesEspecie.map((s) => (
            <option key={s}>{s}</option>
          ))}
        </select>
      </label>
      <label>
        Raza
        <input value={form.raza} onChange={set("raza")} />
      </label>
      <label>
        Fecha de nacimiento
        <input
          type="date"
          value={form.fecha_nacimiento}
          onChange={set("fecha_nacimiento")}
        />
      </label>
      {error && (
        <p className="msg error" role="alert">
          {error}
        </p>
      )}
      <button className="primario" type="submit" disabled={enviando}>
        {enviando ? "Guardando…" : "Guardar"}
      </button>
      <button type="button" className="link" onClick={onCancelar}>
        Cancelar
      </button>
    </form>
  );
}

// ---------------------------------------------------------------------
// Pacientes: búsqueda, lista de dueños con sus mascotas y edición.
// puedeEditar: solo admin. El veterinario solo consulta (y la API le
// devuelve solo sus pacientes y los dueños de esos pacientes).
// puedeVerFicha: veterinario y admin (datos clínicos).
// puedeEscribirFicha: solo el veterinario.
// ---------------------------------------------------------------------
export default function Pacientes({
  puedeEditar,
  puedeVerFicha,
  puedeEscribirFicha,
}) {
  const [q, setQ] = useState("");
  const [duenos, setDuenos] = useState([]);
  const [todos, setTodos] = useState([]);
  const [mascotas, setMascotas] = useState([]);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState("");
  const [ok, setOk] = useState("");
  // null | { tipo: "dueno" | "mascota", datos }
  const [editor, setEditor] = useState(null);
  // Mascota cuya ficha clínica se está mostrando.
  const [ficha, setFicha] = useState(null);

  const cargar = async (texto = q) => {
    setCargando(true);
    try {
      const [encontrados, lista, m] = await Promise.all([
        api(`/api/duenos?q=${encodeURIComponent(texto.trim())}`),
        api("/api/duenos"),
        api("/api/mascotas"),
      ]);
      setDuenos(encontrados);
      setTodos(lista);
      setMascotas(m);
      setError("");
    } catch (err) {
      setError(err.message);
    } finally {
      setCargando(false);
    }
  };

  useEffect(() => {
    cargar("");
  }, []);

  const buscar = (e) => {
    e.preventDefault();
    setOk("");
    cargar();
  };

  const guardado = (mensaje) => {
    setEditor(null);
    setOk(mensaje);
    cargar();
  };

  const mascotasDe = (duenoId) => mascotas.filter((m) => m.dueno_id === duenoId);

  if (ficha) {
    return (
      <FichaMascota
        mascota={ficha}
        puedeEscribir={puedeEscribirFicha}
        onVolver={() => setFicha(null)}
      />
    );
  }

  return (
    <main>
      <section aria-label="Pacientes" className={editor ? "" : "ancho"}>
        <form onSubmit={buscar} className="simple buscador" role="search">
          <label>
            Buscar por dueño, mascota, correo o teléfono
            <input
              type="search"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Ej.: Pérez, Firulais, 912345678"
            />
          </label>
          <button className="primario" type="submit">
            Buscar
          </button>
        </form>

        {puedeEditar && (
          <p>
            <button
              className="link"
              onClick={() => setEditor({ tipo: "dueno", datos: duenoVacio })}
            >
              + Nuevo dueño
            </button>
          </p>
        )}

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
        {cargando && <p className="vacio">Cargando pacientes…</p>}
        {!cargando && !error && duenos.length === 0 && (
          <p className="vacio">No se encontraron dueños ni mascotas.</p>
        )}

        {!cargando &&
          duenos.map((d) => (
            <article className="cita paciente" key={d.id}>
              <div className="info">
                <strong>{d.nombre}</strong>
                <span className="meta">
                  {[d.telefono, d.correo].filter(Boolean).join(" · ") ||
                    "Sin datos de contacto"}{" "}
                  · {d.acepta_avisos ? "Autoriza avisos" : "No autoriza avisos"}
                </span>
                <ul className="mascotas">
                  {mascotasDe(d.id).map((m) => (
                    <li key={m.id}>
                      {m.nombre} <span className="especie">{m.especie}</span>
                      {m.raza && <span className="meta"> · {m.raza}</span>}
                      {puedeVerFicha && (
                        <button className="link" onClick={() => setFicha(m)}>
                          Ver ficha
                        </button>
                      )}
                      {puedeEditar && (
                        <button
                          className="link"
                          onClick={() =>
                            setEditor({ tipo: "mascota", datos: m })
                          }
                        >
                          Editar
                        </button>
                      )}
                    </li>
                  ))}
                  {mascotasDe(d.id).length === 0 && (
                    <li className="meta">Sin mascotas registradas.</li>
                  )}
                </ul>
              </div>
              {puedeEditar && (
                <div className="acciones">
                  <button
                    className="link"
                    onClick={() => setEditor({ tipo: "dueno", datos: d })}
                  >
                    Editar
                  </button>
                  <button
                    className="link"
                    onClick={() =>
                      setEditor({
                        tipo: "mascota",
                        datos: { ...mascotaVacia, dueno_id: d.id },
                      })
                    }
                  >
                    + Mascota
                  </button>
                </div>
              )}
            </article>
          ))}
      </section>

      {editor && (
        <aside>
          {editor.tipo === "dueno" ? (
            <FormDueno
              key={editor.datos.id ?? "nuevo"}
              inicial={editor.datos}
              onGuardado={guardado}
              onCancelar={() => setEditor(null)}
            />
          ) : (
            <FormMascota
              key={`${editor.datos.id ?? "nueva"}-${editor.datos.dueno_id}`}
              inicial={editor.datos}
              duenos={todos}
              onGuardado={guardado}
              onCancelar={() => setEditor(null)}
            />
          )}
        </aside>
      )}
    </main>
  );
}
