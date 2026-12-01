import { useEffect, useState } from "react";
import { api, leerSesion } from "./api.js";
import {
  ERROR_PASSWORD,
  ERROR_RUT,
  LARGO_MINIMO_PASSWORD,
  etiquetaRol,
  normalizarRut,
  rutValido,
  validarCuenta,
  validarVeterinario,
} from "./util.js";
import { CamposCuenta, FormDueno, duenoVacio } from "./Pacientes.jsx";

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
// Cambiar el RUT o asignar una contraseña nueva a un usuario
// campo: "rut" | "password"
// ---------------------------------------------------------------------
function EditarUsuario({ usuario, campo, onListo, onCancelar }) {
  const [valor, setValor] = useState("");
  const [error, setError] = useState("");
  const [enviando, setEnviando] = useState(false);
  const esRut = campo === "rut";

  const guardar = async (e) => {
    e.preventDefault();
    setError("");
    const rut = normalizarRut(valor);
    if (esRut && !rutValido(rut)) {
      setError(ERROR_RUT);
      return;
    }
    if (!esRut && valor.length < LARGO_MINIMO_PASSWORD) {
      setError(ERROR_PASSWORD);
      return;
    }
    setEnviando(true);
    try {
      await api(`/api/usuarios/${usuario.id}/${esRut ? "rut" : "password"}`, {
        method: "PATCH",
        body: esRut ? { rut } : { password: valor },
      });
      onListo(
        esRut
          ? `RUT cambiado a ${rut}.`
          : `Contraseña nueva asignada a ${usuario.rut}.`,
      );
    } catch (err) {
      setError(
        err.status === 409 ? "Ya existe un usuario con ese RUT." : err.message,
      );
      setEnviando(false);
    }
  };

  return (
    <form onSubmit={guardar} className="simple gestion" noValidate>
      <input
        aria-label={esRut ? "RUT nuevo" : "Contraseña nueva"}
        type={esRut ? "text" : "password"}
        placeholder={esRut ? "12345678-5" : "Contraseña nueva"}
        autoComplete={esRut ? "off" : "new-password"}
        value={valor}
        onChange={(e) => setValor(e.target.value)}
        autoFocus
      />
      <button className="primario" type="submit" disabled={enviando}>
        Guardar
      </button>
      <button type="button" className="link" onClick={onCancelar}>
        Cancelar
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
// Eliminar un dueño, veterinario o administrador (cascada, irreversible).
// Muestra qué se borrará y pide la contraseña del admin que elimina.
// ---------------------------------------------------------------------
const plural = (n, singular, pluralTexto) =>
  `${n} ${n === 1 ? singular : pluralTexto}`;

function rutaEliminacion(usuario) {
  if (usuario.tipo === "dueno") return `/api/duenos/${usuario.dueno_id}`;
  if (usuario.tipo === "veterinario")
    return `/api/veterinarios/${usuario.veterinario_id}`;
  return `/api/usuarios/${usuario.id}`;
}

function mensajeEliminado(usuario, e) {
  const quien = usuario.nombre ?? usuario.rut;
  if (usuario.tipo === "dueno") {
    return (
      `Dueño ${quien} eliminado junto con ${plural(e.mascotas, "mascota", "mascotas")}, ` +
      `${plural(e.citas, "cita", "citas")}, ${plural(e.antecedentes, "antecedente", "antecedentes")} ` +
      `y ${plural(e.registros_preventivos, "registro", "registros")}.`
    );
  }
  if (usuario.tipo === "veterinario") {
    return `Veterinario ${quien} eliminado junto con ${plural(e.citas, "cita", "citas")}.`;
  }
  return `Administrador ${usuario.rut} eliminado.`;
}

function ConfirmarEliminacion({ usuario, onListo, onCancelar }) {
  const ruta = rutaEliminacion(usuario);
  const esAdmin = usuario.tipo === "admin";
  const [resumen, setResumen] = useState(null);
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [enviando, setEnviando] = useState(false);

  useEffect(() => {
    if (esAdmin) return;
    api(`${ruta}/resumen-eliminacion`)
      .then(setResumen)
      .catch((err) => setError(err.message));
  }, [ruta, esAdmin]);

  const eliminar = async (e) => {
    e.preventDefault();
    if (!password) return;
    setError("");
    setEnviando(true);
    try {
      const { eliminado } = await api(`${ruta}/eliminar`, {
        method: "POST",
        body: { password },
      });
      onListo(mensajeEliminado(usuario, eliminado));
    } catch (err) {
      // Contraseña incorrecta u otro error: el panel sigue abierto.
      setError(err.message);
      setEnviando(false);
    }
  };

  const cargando = !esAdmin && !resumen;
  const n = (k) => (resumen ? resumen[k] : "…");

  return (
    <div
      className="modal-fondo"
      onKeyDown={(e) => e.key === "Escape" && !enviando && onCancelar()}
    >
      <form
        className="simple modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="titulo-eliminar"
        onSubmit={eliminar}
        noValidate
      >
        <h2 id="titulo-eliminar" className="peligro">
          Eliminar {etiquetaRol[usuario.tipo]?.toLowerCase() ?? usuario.tipo}
        </h2>
        <div className="peligro">
          <p>
            <strong>{usuario.nombre ?? "Administrador"}</strong> · RUT{" "}
            {usuario.rut}
          </p>
          {usuario.tipo === "dueno" && (
            <p>
              Se eliminará su cuenta de usuario y{" "}
              {resumen?.mascotas === 1 ? "su" : "sus"} {n("mascotas")}{" "}
              {resumen?.mascotas === 1 ? "mascota" : "mascotas"} y todas sus
              citas ({n("citas")}), antecedentes ({n("antecedentes")}) y
              registros ({n("registros_preventivos")}).
            </p>
          )}
          {usuario.tipo === "veterinario" && (
            <p>
              Se eliminará su cuenta de usuario y{" "}
              {resumen?.citas === 1 ? "su" : "sus"} {n("citas")}{" "}
              {resumen?.citas === 1 ? "cita" : "citas"}. Los antecedentes y
              registros que escribió se conservan, sin autor.
            </p>
          )}
          {esAdmin && <p>Se eliminará su cuenta de administrador.</p>}
          <p>
            <strong>Esta acción es IRREVERSIBLE y no se puede deshacer.</strong>
          </p>
        </div>
        <label>
          Ingresa tu contraseña para confirmar
          <input
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoFocus
          />
        </label>
        {error && (
          <p className="msg error" role="alert">
            {error}
          </p>
        )}
        <div className="modal-botones">
          <button type="button" onClick={onCancelar} disabled={enviando}>
            Cancelar
          </button>
          <button
            className="boton-peligro"
            type="submit"
            disabled={!password || enviando || cargando}
          >
            {enviando ? "Eliminando…" : "Eliminar definitivamente"}
          </button>
        </div>
      </form>
    </div>
  );
}

// ---------------------------------------------------------------------
// Alta de veterinario (con su cuenta)
// ---------------------------------------------------------------------
const veterinarioVacio = { nombre: "", especialidad: "", rut: "", password: "" };

function FormVeterinario({ onGuardado }) {
  const [form, setForm] = useState(veterinarioVacio);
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
    const nuevos = { ...validarVeterinario(form), ...validarCuenta(form) };
    if (Object.keys(nuevos).length > 0) {
      setErrores(nuevos);
      return;
    }
    setEnviando(true);
    try {
      await api("/api/veterinarios", {
        method: "POST",
        body: {
          nombre: form.nombre.trim(),
          especialidad: form.especialidad.trim(),
          rut: normalizarRut(form.rut),
          password: form.password,
        },
      });
      setForm(veterinarioVacio);
      onGuardado(`Veterinario ${form.nombre.trim()} creado.`);
    } catch (err) {
      setError(
        err.status === 409 ? "Ya existe un usuario con ese RUT." : err.message,
      );
    } finally {
      setEnviando(false);
    }
  };

  return (
    <form onSubmit={guardar} noValidate>
      <h2>Nuevo veterinario</h2>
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
        Especialidad
        <input
          required
          placeholder="Medicina general, cirugía, exóticos…"
          value={form.especialidad}
          onChange={set("especialidad")}
          aria-invalid={Boolean(errores.especialidad)}
        />
        {errores.especialidad && (
          <span className="campo-error">{errores.especialidad}</span>
        )}
      </label>
      <CamposCuenta form={form} errores={errores} set={set} />
      {error && (
        <p className="msg error" role="alert">
          {error}
        </p>
      )}
      <button className="primario" type="submit" disabled={enviando}>
        {enviando ? "Creando…" : "Crear veterinario"}
      </button>
    </form>
  );
}

// ---------------------------------------------------------------------
// Alta de otro administrador
// ---------------------------------------------------------------------
const cuentaVacia = { rut: "", password: "" };

function FormAdmin({ onGuardado }) {
  const [form, setForm] = useState(cuentaVacia);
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
    const nuevos = validarCuenta(form);
    if (Object.keys(nuevos).length > 0) {
      setErrores(nuevos);
      return;
    }
    setEnviando(true);
    try {
      const creado = await api("/api/usuarios", {
        method: "POST",
        body: { rut: normalizarRut(form.rut), password: form.password },
      });
      setForm(cuentaVacia);
      onGuardado(`Administrador ${creado.rut} creado.`);
    } catch (err) {
      setError(
        err.status === 409 ? "Ya existe un usuario con ese RUT." : err.message,
      );
    } finally {
      setEnviando(false);
    }
  };

  return (
    <form onSubmit={guardar} noValidate>
      <h2>Nuevo administrador</h2>
      <CamposCuenta form={form} errores={errores} set={set} />
      {error && (
        <p className="msg error" role="alert">
          {error}
        </p>
      )}
      <button className="primario" type="submit" disabled={enviando}>
        {enviando ? "Creando…" : "Crear administrador"}
      </button>
    </form>
  );
}

// ---------------------------------------------------------------------
// Administración (solo admin): usuarios, altas, respaldo y restauración.
// ---------------------------------------------------------------------
export default function Administracion({ onSalir }) {
  const [usuarios, setUsuarios] = useState([]);
  const [error, setError] = useState("");
  const [ok, setOk] = useState("");
  // null | { id, campo: "rut" | "password" }
  const [editando, setEditando] = useState(null);
  const [alta, setAlta] = useState("veterinario");
  // Usuario cuya eliminación se está confirmando (o null).
  const [eliminando, setEliminando] = useState(null);
  const yo = leerSesion()?.id;

  const cargar = () =>
    api("/api/usuarios")
      .then((u) => {
        setUsuarios(u);
        setError("");
      })
      .catch((err) => setError(err.message));

  useEffect(() => {
    cargar();
  }, []);

  const listo = (mensaje) => {
    setEditando(null);
    setOk(mensaje);
    cargar();
  };

  const editar = (id, campo) => {
    setOk("");
    setEditando({ id, campo });
  };

  return (
    <main>
      <section aria-label="Usuarios">
        <h2>Usuarios</h2>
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
        <table className="tabla">
          <thead>
            <tr>
              <th>RUT</th>
              <th>Perfil</th>
              <th>Nombre</th>
              <th>Acciones</th>
            </tr>
          </thead>
          <tbody>
            {usuarios.map((u) => (
              <tr key={u.id}>
                <td>
                  {u.rut}
                  {u.rut_provisorio && (
                    <span className="campo-error"> (provisorio)</span>
                  )}
                </td>
                <td>{etiquetaRol[u.tipo] ?? u.tipo}</td>
                <td>{u.nombre ?? "—"}</td>
                <td>
                  {editando?.id === u.id ? (
                    <EditarUsuario
                      key={editando.campo}
                      usuario={u}
                      campo={editando.campo}
                      onListo={listo}
                      onCancelar={() => setEditando(null)}
                    />
                  ) : (
                    <>
                      <button
                        className="link"
                        onClick={() => editar(u.id, "rut")}
                      >
                        Cambiar RUT
                      </button>
                      <button
                        className="link"
                        onClick={() => editar(u.id, "password")}
                      >
                        Nueva contraseña
                      </button>
                      {u.id !== yo && (
                        <button
                          className="link"
                          onClick={() => {
                            setOk("");
                            setEditando(null);
                            setEliminando(u);
                          }}
                        >
                          Eliminar
                        </button>
                      )}
                    </>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>

        <Respaldo onSalir={onSalir} />
      </section>

      <aside>
        <form className="simple" onSubmit={(e) => e.preventDefault()}>
          <label>
            Crear
            <select
              value={alta}
              onChange={(e) => {
                setOk("");
                setAlta(e.target.value);
              }}
            >
              <option value="veterinario">Veterinario</option>
              <option value="dueno">Dueño</option>
              <option value="admin">Administrador</option>
            </select>
          </label>
        </form>
        {alta === "veterinario" && <FormVeterinario onGuardado={listo} />}
        {alta === "dueno" && (
          <FormDueno inicial={duenoVacio} onGuardado={listo} />
        )}
        {alta === "admin" && <FormAdmin onGuardado={listo} />}
      </aside>

      {eliminando && (
        <ConfirmarEliminacion
          usuario={eliminando}
          onListo={(mensaje) => {
            setEliminando(null);
            listo(mensaje);
          }}
          onCancelar={() => setEliminando(null)}
        />
      )}
    </main>
  );
}
