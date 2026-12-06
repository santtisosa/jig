<p align="center">
  <img src="docs/icon.png" width="128" alt="Jig" />
</p>

```
                    ██╗██╗ ██████╗
                    ██║██║██╔════╝
                    ██║██║██║  ███╗
               ██   ██║██║██║   ██║
               ╚█████╔╝██║╚██████╔╝
                ╚════╝ ╚═╝ ╚═════╝
```

<p align="center">
  <b>Un entorno de desarrollo para trabajar con muchos agentes de Claude Code a la vez.</b><br/>
  macOS · Tauri v2 (Rust) · React · TypeScript
</p>

---

Jig junta en una ventana lo que antes eran diez: una terminal con `claude` por proyecto, el diff en vivo de lo que el agente está tocando, el estado de cada agente, tareas en segundo plano con presupuesto, CI, puertos, Docker y cuánto estás gastando. Estética de terminal: ASCII, tramado y movimiento sutil.

![Espacio de trabajo](docs/screenshots/workspace.png)

## Qué hace

**Proyectos y terminales**
- Pestañas de terminal agrupadas por proyecto, cada una con `claude` corriendo en una PTY real (xterm.js).
- Panel de código al lado: cambios de git en vivo, árbol de archivos, búsqueda y un modo "seguir al agente" que abre cada archivo que Claude edita.
- Checkpoints por turno: volvé al estado de antes de cualquier turno de Claude.
- Vista de proyecto: servidores locales, CI, issues, dependencias, contenedores de Docker y conversaciones pasadas.

**Harness: agentes en segundo plano**
- Pedile una tarea a un agente headless: trabaja solo en su propio worktree, con turnos y presupuesto en dólares acotados.
- Tablero En curso / Para revisar / Listas; al terminar deja un cierre estructurado (resumen, riesgos, tests, próximos pasos) y vos decidís si mergear.
- Permisos cerrados: nunca corre con `bypassPermissions`, y los comandos de git que escriben fuera del worktree están bloqueados.

![Harness](docs/screenshots/harness.png)

**Agentes**
- En qué está cada Claude en todos tus proyectos: quién te espera, quién trabaja, subagentes y sesiones en segundo plano fuera de Jig.
- Límites de la cuenta (5 horas y semana) a la vista.

![Agentes](docs/screenshots/agents.png)

**Claude: uso y costo**
- Gasto por día, por modelo y por subagente, a partir de los registros locales de Claude Code.
- **En vivo**: telemetría OpenTelemetry que llega a un receptor local (no sale de tu Mac): costo por skill, agente y MCP, y tiempo por herramienta.

![Claude](docs/screenshots/claude.png)

**Integraciones sin claves**
- **Puertos**: detecta los dev servers de cada proyecto; compartilos con un link público vía `ngrok` (con confirmación) o sacá una captura y pasásela a Claude.
- **Docker**: contenedores del proyecto, arrancar/frenar/reiniciar y mandar sus logs a Claude.
- **GitHub**: vigía de CI después de cada `git push`, con aviso cuando termina.

## Requisitos

- macOS (Apple Silicon o Intel)
- [Rust](https://rustup.rs) estable y Node 20+
- [Claude Code](https://docs.claude.com/claude-code) (`claude`) instalado y con sesión iniciada

Opcionales, se activan solos si están: `gh`, `docker`, `ngrok`, Google Chrome (capturas).

## Correrlo

```sh
npm install
npm run tauri dev       # desarrollo
npm run tauri build     # genera Jig.app en src-tauri/target/release/bundle/macos/
```

Para probar la interfaz sin backend, `npm run dev` abre `localhost:1420` con datos de prueba.

## Tests

```sh
npx vitest run                    # frontend
cd src-tauri && cargo test        # Rust (los tests "real_*" están ignorados: usan claude, docker, etc.)
```

## Estado

Proyecto personal en desarrollo activo. La interfaz está en español.

## Licencia

[MIT](LICENSE)
