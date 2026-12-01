import { useEffect, useState } from "react";
import { api, borrarSesion, guardarSesion, leerSesion } from "./api.js";
import { etiquetaRol } from "./util.js";
import Agenda from "./Agenda.jsx";
import Administracion from "./Administracion.jsx";
import { MisCitas, MisMascotas } from "./Dueno.jsx";
import Pacientes from "./Pacientes.jsx";
import Vencimientos from "./Vencimientos.jsx";

// ---------------------------------------------------------------------
// Pestañas de cada perfil. Esconder pestañas no protege nada: la API
// filtra por la cuenta de la sesión y responde 403/404 a lo ajeno.
// ---------------------------------------------------------------------
const PESTANAS = [
  // Admin
  {
    id: "agenda",
    titulo: "Agenda",
    roles: ["admin"],
    vista: () => <Agenda puedeEditar />,
  },
  {
    id: "pacientes",
    titulo: "Pacientes",
    roles: ["admin"],
    vista: () => <Pacientes puedeEditar puedeVerFicha />,
  },
  {
    id: "vencimientos",
    titulo: "Vencimientos",
    roles: ["admin"],
    vista: () => <Vencimientos />,
  },
  {
    id: "administracion",
    titulo: "Administración",
    roles: ["admin"],
    vista: (salir) => <Administracion onSalir={salir} />,
  },
  // Veterinario
  {
    id: "mi-agenda",
    titulo: "Mi agenda",
    roles: ["veterinario"],
    vista: () => <Agenda puedeEditar={false} />,
  },
  {
    id: "mis-pacientes",
    titulo: "Mis pacientes",
    roles: ["veterinario"],
    vista: () => <Pacientes puedeVerFicha puedeEscribirFicha />,
  },
  // Dueño
  {
    id: "mis-mascotas",
    titulo: "Mis mascotas",
    roles: ["dueno"],
    vista: () => <MisMascotas />,
  },
  {
    id: "mis-citas",
    titulo: "Mis citas",
    roles: ["dueno"],
    vista: () => <MisCitas />,
  },
];

// ---------------------------------------------------------------------
// Login
// ---------------------------------------------------------------------
function Login({ onLogin, aviso }) {
  const [rut, setRut] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [enviando, setEnviando] = useState(false);

  const entrar = async (e) => {
    e.preventDefault();
    setError("");
    setEnviando(true);
    try {
      const sesion = await api("/api/login", {
        method: "POST",
        body: { rut, password },
      });
      onLogin(sesion);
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
          {aviso && (
            <p className="msg error" role="status">
              {aviso}
            </p>
          )}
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
// Raíz: decide qué mostrar según la sesión y el rol
// ---------------------------------------------------------------------
export default function App() {
  const [usuario, setUsuario] = useState(leerSesion);
  const [aviso, setAviso] = useState("");
  // null = la primera pestaña del perfil.
  const [pestana, setPestana] = useState(null);

  // api() avisa cuando el servidor responde 401 (sesión vencida).
  useEffect(() => {
    const expirada = () => {
      setUsuario(null);
      setAviso("Tu sesión expiró. Inicia sesión de nuevo.");
    };
    window.addEventListener("sesion-expirada", expirada);
    return () => window.removeEventListener("sesion-expirada", expirada);
  }, []);

  const entrar = (sesion) => {
    guardarSesion(sesion);
    setAviso("");
    setPestana(null);
    setUsuario(sesion);
  };

  const salir = async (mensaje = "") => {
    try {
      await api("/api/logout", { method: "POST" });
    } catch {
      // Si la sesión ya no existe en el servidor, igual se sale.
    }
    borrarSesion();
    setAviso(mensaje);
    setUsuario(null);
  };

  if (!usuario) return <Login onLogin={entrar} aviso={aviso} />;

  const visibles = PESTANAS.filter((p) => p.roles.includes(usuario.tipo));
  const actual = visibles.find((p) => p.id === pestana) ?? visibles[0];

  return (
    <div className="page">
      <header>
        <h1>Clínica veterinaria</h1>
        <p>
          {usuario.nombre || usuario.rut} ·{" "}
          {etiquetaRol[usuario.tipo] ?? usuario.tipo} ·{" "}
          <button className="link" onClick={() => salir()}>
            Cerrar sesión
          </button>
        </p>
      </header>

      {visibles.length === 0 ? (
        <p className="msg error" role="alert">
          Tu perfil no tiene acceso a esta aplicación.
        </p>
      ) : (
        <>
          <nav className="tabs" aria-label="Secciones">
            {visibles.map((p) => (
              <button
                key={p.id}
                aria-current={p.id === actual.id ? "page" : undefined}
                onClick={() => setPestana(p.id)}
              >
                {p.titulo}
              </button>
            ))}
          </nav>
          {/* key: al cambiar de pestaña se vuelve a montar y recarga datos */}
          <div key={actual.id}>{actual.vista(salir)}</div>
        </>
      )}
    </div>
  );
}
