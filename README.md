<!-- No cambiar el orden de las fuentes: con el celular primero, GitHub fijo en oscuro lo estira en escritorio. -->
<picture>
  <source media="(min-width: 601px) and (prefers-color-scheme: dark)" srcset="docs/readme/banner-oscuro.png">
  <source media="(prefers-color-scheme: dark)" srcset="docs/readme/banner-celular-oscuro.png">
  <source media="(max-width: 600px)" srcset="docs/readme/banner-celular-claro.png">
  <img src="docs/readme/banner-claro.png" width="100%" alt="Jig. Te esperan: 2 agentes. Trabajando: 2.">
</picture>

**Jig es un ADE (Agentic Development Environment) para Claude Code.**<br>
Un IDE está pensado para que escribas código. Jig, para dirigir a los agentes que lo escriben: sus terminales, sus diffs y sus tareas en segundo plano, de todos tus proyectos, en una sola ventana. Y siempre ves cuál te espera.

macOS · código abierto (MIT) · Tauri, Rust y React

<picture>
  <source media="(max-width: 600px)" srcset="docs/readme/proyecto-celular.png">
  <img src="docs/readme/proyecto.png" width="100%" alt="Un proyecto en Jig: a la izquierda los agentes que te esperan, en el medio la terminal de Claude y a la derecha el diff">
</picture>

## Compilarla

```sh
git clone https://github.com/santtisosa/jig.git
cd jig
npm install
npm run tauri build -- --bundles app
```

La app queda en `src-tauri/target/release/bundle/macos/`. Necesitás macOS, [Rust](https://rustup.rs) estable, Node 20+ y [Claude Code](https://code.claude.com/docs/en/setup) con la sesión iniciada. Para actualizar: cerrá Jig, `git pull` y compilá de nuevo.

Opcionales, se usan solo si están instalados: `gh`, `docker`, `ngrok`, `herdr` y Google Chrome (capturas).

## Leé el diff mientras trabaja

Los cambios aparecen al lado de la terminal a medida que Claude edita. Jig guarda un checkpoint antes de cada turno, así podés volver atrás.

## Contestale al que te espera

Si un agente pide permiso o tiene una pregunta, pasa arriba de todo. <kbd>⌘</kbd> <kbd>⇧</kbd> <kbd>J</kbd> te lleva a su terminal.

<picture>
  <source media="(max-width: 600px)" srcset="docs/readme/agentes-celular.png">
  <img src="docs/readme/agentes.png" width="100%" alt="Pantalla Agentes: dos te esperan, uno terminó y tres están trabajando">
</picture>

## Dejá tareas en segundo plano

Cada tarea corre en su propio worktree y con un tope en dólares. Al terminar te deja un resumen, los riesgos y los tests que corrió. Vos revisás el diff y decidís si se mergea.

<picture>
  <source media="(max-width: 600px)" srcset="docs/readme/tareas-celular.png">
  <img src="docs/readme/tareas.png" width="100%" alt="Tablero de tareas: dos en curso, tres para revisar y una lista, cada una con su gasto y su tope">
</picture>

**No es un sandbox.** Jig nunca usa `bypassPermissions`: le pasa a Claude Code una lista de lo que puede hacer (leer, editar y los comandos comunes de test, lint y build) y otra de lo que no (`git push`, `git merge`, `git reset --hard`, `rm -rf`). Los tests y los builds corren con tus permisos de usuario, y un worktree no aísla bases de datos, puertos ni credenciales. No lo uses con código en el que no confiás.

El tope es el `--max-budget-usd` de Claude Code, que trabaja con un gasto estimado. Tomalo como un freno, no como una factura.

## Privacidad

Sin cuenta y sin analytics. Las métricas de uso llegan a un receptor en tu Mac (`127.0.0.1`). Jig usa herramientas que ya tenés (`claude`, `gh`, `docker`, `ngrok`), y esas sí hablan con sus servicios. Si lo aceptás, Jig agrega hooks al `settings.json` de Claude Code para saber cuándo una sesión te espera.

## Límites

- Solo macOS y solo Claude Code.
- No hay app para descargar: se compila.
- La interfaz está en español.
- Los costos son estimados a precio de API, a partir de los registros locales. Con un plan Pro o Max no es lo que pagás, y el total puede dar cerca de 16 % de más, porque algunos mensajes figuran en más de un archivo.

<br>

<details>
<summary><b>Todo lo demás</b></summary>

- Uso y costo por día y modelo, y en vivo por skill, agente y MCP.
- Límites de 5 horas y de la semana.
- CI, issues, servidores locales, contenedores de Docker y conversaciones pasadas.
- Splits de terminal, búsqueda en el código y bots con un rol fijo.

</details>

<details>
<summary><b>Desarrollo</b></summary>

`npm run tauri dev` corre la app. `npm run dev` abre la interfaz en `localhost:1420` con datos de prueba, sin backend.

```sh
npx vitest run
cd src-tauri && cargo test
```

Más en [CONTRIBUTING.md](CONTRIBUTING.md).

</details>

## Estado

Proyecto personal en desarrollo activo. No está afiliado a Anthropic.

[MIT](LICENSE)
