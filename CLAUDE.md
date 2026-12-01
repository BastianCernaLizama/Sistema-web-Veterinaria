# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project

Veterinary clinic scheduler ("Clínica veterinaria") with three profiles: admin, veterinario and dueño. Code, identifiers, comments, UI text and error messages are in Spanish — keep new code consistent with that.

- `client/` — React 18 + Vite SPA. `src/App.jsx` (login, tabs per profile), `api.js` (fetch wrapper + session), `util.js` (validation incl. RUT, dates, labels), one file per view: `Agenda.jsx`, `Pacientes.jsx` (also exports `FormDueno`, `CamposCuenta`), `FichaMascota.jsx`, `Vencimientos.jsx`, `Administracion.jsx`, `Dueno.jsx` (`MisMascotas`, `MisCitas`).
- `server/` — Express API (single file: `server/index.js`), ES modules, `pg` driver. Tests in `server/tests/api.test.js`.
- `database/schema.sql` — full PostgreSQL schema for a fresh install (tables, constraints, triggers, stored procedures). PostgreSQL 13+. Hosted on Supabase in production.
- `database/migracion-funcionalidades.sql`, then `database/migracion-perfiles.sql`, then `database/migracion-borrado.sql` — idempotent, single-transaction scripts that bring an older database up to date. Applied by hand; the Supabase database is production and shared: never run SQL against it.

## Commands

No linters configured.

```bash
# Database (local)
createdb -U postgres veterinaria
psql -U postgres -d veterinaria -f database/schema.sql
# then create the first admin by hand, e.g.:
# INSERT INTO usuarios (tipo, rut, password_hash) VALUES ('admin', '11111111-1', 'clave-inicial');
# (plain-text passwords are hashed with scrypt on first login)

# API on :3001 (needs server/.env, see server/.env.example)
cd server && npm install && npm run dev     # node --watch
cd server && npm start                      # production

# Tests: HTTP tests against a running API. They create data and RESTORE a
# backup, so TEST_API_URL must point to an API on a TEST database. They
# abort if TEST_API_URL / TEST_ADMIN_RUT / TEST_ADMIN_PASSWORD are unset.
cd server && TEST_API_URL=http://localhost:3001 TEST_ADMIN_RUT=11111111-1 TEST_ADMIN_PASSWORD=... npm test

# Client on :5173 (Vite proxies /api -> http://localhost:3001)
cd client && npm install && npm run dev
cd client && npm run build                  # outputs client/dist
```

`server/.env` holds real credentials — do not read, print or copy it. The server connects with `ssl: { rejectUnauthorized: false }`, so a local database must accept SSL.

## Environment variables

- Server: `DATABASE_URL`, `PORT` (default 3001), `CORS_ORIGIN` (comma-separated allowed origins; unset = allow all).
- Client: `VITE_API_URL` (base URL of the API, baked in at build time; unset = relative `/api/...` paths through the Vite dev proxy).

Deployment target: server on Render (root `server`), client on Vercel (root `client`, output `dist`).

## Architecture

**All data access goes through stored procedures, not ad-hoc SQL.** Most entities have one `sp_crud_<entidad>` procedure (duenos, veterinarios, mascotas, citas, usuarios, sesiones, antecedentes, registros_preventivos, avisos) that takes an operation code as its first argument: `C` create, `R` read/list, `U` update, `D` delete (`L` = lookup: usuarios by RUT for login — the only op returning `password_hash` — and sesiones by token hash). Reads return rows via an `INOUT refcursor` (always the last param); creates return the new id via `INOUT p_id`. Other procedures: `sp_alta_dueno` / `sp_alta_veterinario` (create the person **and** its user account in one transaction), `sp_eliminar_dueno` / `sp_eliminar_veterinario` / `sp_eliminar_usuario_admin` and `sp_resumen_eliminacion` (see Deletion), `sp_generar_avisos`, `sp_respaldo`, `sp_restaurar`.

On the server, every call goes through `ejecutarProcedimiento(procedimiento, parametros, leer)` in `server/index.js`. It:
- Looks up the procedure's parameter type signature in the `tipos` map and casts each placeholder (`$1::char(1)`, …) so PostgreSQL can resolve the overload. **If you change a procedure's parameters in `schema.sql`, update its entry in `tipos` too** — a length mismatch throws `Firma incorrecta`. In migrations, `DROP PROCEDURE IF EXISTS <old signature>` before creating one with a new signature.
- Runs `CALL` inside a transaction; when `leer` is true it does `FETCH ALL FROM "api_cursor"` (the cursor name passed as the last param is always `CURSOR`).

Route handlers are wrapped in `h(...)`, which maps Postgres error codes to HTTP responses: `23P01`/`23505` → 409 (schedule overlap / duplicate, e.g. RUT), `23503` → 400 (FK), `P0002` → 404, `23514` → 400 (own `RAISE ... check_violation` messages pass through), date/number format errors → 400.

**Profiles and data filtering (server side).** `usuarios.tipo` is `admin`, `veterinario` or `dueno`. A `dueno` account is linked to `duenos` via `usuarios.dueno_id`, a `veterinario` account to `veterinarios` via `usuarios.veterinario_id` (both unique FKs; `usuarios_vinculo_check` enforces coherence; admin has neither). `rut_provisorio` marks accounts created by the migration with a generated RUT (70000000 + id for vets, 80000000 + id for owners); it is cleared when the admin changes the RUT.
- Role gating: `permitir(...roles)` → 403. Row filtering: the `R` operations of `sp_crud_duenos`, `sp_crud_mascotas`, `sp_crud_citas` (`p_filtro_dueno_id`, `p_filtro_veterinario_id`) and `sp_crud_avisos` (`p_filtro_dueno_id`) take filters that the API fills **only** from the session via `alcance(req.usuario)` — never from client input. `[null, null]` = admin (everything).
- Veterinario: own citas; patients = mascotas with at least one cita with them (any date/state) and those mascotas' dueños. Reads and writes antecedentes / registros preventivos only for their patients. Cannot create or modify citas, dueños or mascotas; no avisos, usuarios or respaldo.
- Dueño: read-only — own dueño row, own mascotas, all citas of those mascotas, their antecedentes / registros preventivos (without staff RUTs) and their avisos (without the responsible user).
- Admin: everything (agenda, dueños, mascotas, avisos, usuarios, respaldo); reads but never writes clinical data.
- Per-resource routes (`/api/mascotas/:id/antecedentes|preventivos`) check `mascotaVisible()` and answer **404** (not 403) for something that is not the user's, so existence is not revealed. Hiding tabs in the UI is not a security boundary.

**Business rules live in the database.** Double-booking is prevented by the `citas_sin_solapamiento_veterinario` EXCLUDE constraint (btree_gist) over `(veterinario_id, periodo)`, applied only to active states (`programada`, `confirmada`, `en_curso`). `periodo` is a `tstzrange` maintained by the `citas_calcular_periodo_trg` trigger from `fecha_hora` + `duracion_minutos` — never write it directly. Cita states: programada, confirmada, en_curso, completada, cancelada, no_asistio. Antecedentes are append-only (no U/D). A registro preventivo's `fecha` cannot be in the future (trigger, Chile time) and `proxima_fecha > fecha`. One aviso per registro preventivo (`registro_id UNIQUE`); `sp_generar_avisos` runs at startup and every 24 h. Authorship columns (`antecedentes.autor_id`, `registros_preventivos.profesional_id`, `avisos.responsable_id`) are nullable with `ON DELETE SET NULL`: clinical history survives the deletion of its author, and the API returns `autor_rut` / `profesional_rut` / `responsable_rut` as `null` (the UI shows "autor eliminado" / "responsable eliminado").

**Auth.** Login with Chilean RUT + password. RUTs are normalized (no dots/spaces, uppercase K, `12345678-9`) and new or changed RUTs must have a valid módulo-11 check digit (`rutValido` in `server/index.js` and `client/src/util.js`; SQL helper `rut_digito_verificador`). Passwords are stored as `scrypt$<salt>$<hash>`; plain-text values (old or provisional) are accepted once and re-hashed on login. Login returns a random token; only its SHA-256 is stored in `sesiones` (8 h). The client keeps `{ token, id, tipo, rut, nombre }` in `sessionStorage` and sends `Authorization: Bearer <token>`; every `/api` route except `POST /api/login` requires it (401 otherwise). Only the admin creates accounts (owners and vets together with the person, other admins via `POST /api/usuarios`), changes RUTs and sets passwords; there is no self-service password change.

**Backup.** `GET /api/respaldo` returns JSON `version: 2` with every table (usuarios include `dueno_id`, `veterinario_id`, `rut_provisorio`; sesiones are not included). `POST /api/restaurar` (body `{ confirmar: "RESTAURAR", respaldo }`) replaces all data in one transaction, inserting usuarios after duenos and veterinarios, and closes all sessions. Format 1 (pre-profiles) is rejected.

**Deletion (admin only, cascade, irreversible).** `POST /api/duenos/:id/eliminar`, `POST /api/veterinarios/:id/eliminar` and `POST /api/usuarios/:id/eliminar` (only `tipo = admin` accounts; others → 404) take `{ password }` in the JSON body — the password of the admin in the **session**, checked with `verificarPassword` like the login (wrong → 403, missing → 400; never in the URL, never logged). Responses: 200 `{ ok, eliminado: {...counts} }`, 404 if the id does not exist (P0002). An admin cannot delete themself (400) and `sp_eliminar_usuario_admin` refuses to delete the last admin (locks all admin rows first). Cascade, done explicitly inside each procedure (table FKs stay `RESTRICT`): dueño → avisos, registros preventivos, antecedentes and citas of their mascotas, the mascotas, the user account, the dueño; veterinario → user account (their authorship becomes NULL) and all their citas; admin → only the account. Deleting a usuario cascades to its `sesiones`, so the deleted user's token stops working immediately. `GET /api/duenos|veterinarios/:id/resumen-eliminacion` returns the counts shown in the confirmation panel of Administración (`ConfirmarEliminacion`).
