# Noche Raycast (2026-12-17 → 18)

Rama `feat/raycast-noche` (worktree `.claude/worktrees/raycast-noche`), sobre `ea5b1c1`.
El merge con `origin/feat/terminal-spike` no se hizo: Git dice que las historias no tienen
ancestro común. Los atajos ⌘←/⌥⌫ de main ya están en esta rama (`b79554c`).

Cada feature es un commit propio: para deshacer una, `git revert <hash>`.

## Estado

| # | Feature | Estado | Commit |
|---|---|---|---|
| 0 | Íconos de bots (sin imágenes) | Hecho, visto en el navegador | `d6d9579` |
| 3 | Paleta con frecency + «Recientes» | Hecho, visto en el navegador | `a3e0b96` |
| 4 | Avisos: progreso, acciones, notificación en segundo plano | Hecho, visto en el navegador | `2734e53` |
| 5 | Carga sin parpadeo: barra fina en la paleta, caché vieja visible | Hecho, visto en el navegador | `472c039` |
| 8 | Chips de contexto en la tarea del Harness | Hecho, visto en el navegador | `479c965` |
| 2+9 | Panel de acciones (⌘K en la paleta), ⌘↵ secundaria, pie de teclas, atajos comunes en Ajustes | Hecho, visto en el navegador | `6368889` |
| 1 | Cierre en «Para revisar»: Mergear / Abrir PR / Commitear + estado del PR | Hecho. Commit y merge probados con repos descartables; PR y su estado solo con mock (no contra GitHub real) | `bb683f3`, `c78d668` |
| 6 | Revisor con agente + «Arreglar seleccionados» (P1–P3) | Hecho. Probado con mock; el revisor real (claude) no se corrió | `6ba66e3`, `81220be` |
| 7 | Automatizaciones programadas | Hecho. Lógica con tests; lanzamiento probado con mock | `5c3194d`, `81220be` |
| — | Diseño hacia Raycast | Ver abajo | `b3d7d5f` |

## Cómo se usa lo nuevo

- **Bots**: cada bot muestra un ícono (Builder martillo, Designer pincel, Researcher telescopio,
  Content lapicera, Officer maletín, Revisor lupa). Se cambia en Configurar bot → Ícono.
- **Búsqueda (⌘K)**: con la búsqueda vacía aparece «Recientes». Sobre un ítem: ↵ acción principal,
  ⌘↵ secundaria, ⌘K abre el panel de acciones (copiar ruta, Finder, duplicar, quitar…). Lo
  peligroso va al final y pide ↵ dos veces. Los atajos están en Ajustes → General.
- **Harness, tarea en «Para revisar»**: Mergear (pide un segundo clic; mergea en la rama donde
  está tu repo, solo si está limpio, y si hay conflicto deja todo como estaba), Abrir PR (push +
  `gh pr create`, después muestra «PR abierto / mergeado / cerrado»), Commitear (solo commit en la
  rama de la tarea), Revisar con agente (un revisor de solo lectura, US$ 1 máx.).
- **Revisión terminada**: lista de hallazgos P1–P3 con P1 y P2 marcados; «Arreglar seleccionados»
  se los pide a la tarea original con «Seguir», en su misma rama. Nunca commitea ni mergea solo.
- **Automatizaciones**: en «Nueva tarea», Repetir → «Programar». Corren mientras Jig está abierto;
  si estaba cerrado a la hora, una vez al abrir. Máx. US$ 2 por corrida; si la anterior sigue
  trabajando, saltea ese horario. Se pausan o borran en la tarjeta «Automatizaciones».

## Decisiones que tomé sin preguntarte

- Íconos: lucide (ya estaba en el proyecto). Tus `logo.png` en `~/.config/jig/bots/*/` quedaron
  en disco sin usarse; se pueden borrar a mano.
- Commitear respeta los hooks del repo (sin `--no-verify`), igual que el commit de Cambios.
- El commit de una tarea nunca incluye `.env*`, `node_modules`, symlinks ni lo listado en
  `.worktreeinclude` (lo que Jig copia o enlaza al crear el worktree).
- Mergear es en tu rama actual del repo (la que tengas en ese momento), con `--no-ff`.
- Automatizaciones en localStorage, no en `config.json`: si se borra la caché del webview, se
  pierden. El tope de US$ 2 está solo en el frontend.
- Diseño: Jig ya cumplía lo verificado de Raycast (cursor de flecha en todo, la paleta mueve la
  selección con el mouse en vez de un hover aparte). Solo quedaba un cursor de mano. No toqué los
  hovers de la barra lateral ni inventé tipografías o animaciones: los cambios «a lo Raycast» de
  esta noche son de comportamiento (panel de acciones, pie de teclas, chips, avisos, frecency).

## Lo que NO se probó de verdad

- Abrir PR y su estado contra GitHub real (solo mock y tests de argumentos).
- El revisor con `claude` real (solo mock): el formato `P1 archivo:línea — …` depende de que el
  modelo lo respete; si no pone prioridad, el hallazgo sale sin etiqueta al final.
- Automatizaciones dentro de la app empaquetada (el arranque espera config y tablero; se probó en
  el navegador con mock).
- Nada de esto se vio en la app nativa: todo lo visual es del navegador con backend simulado.

## Seguridad

Dos revisiones con el agente security-reviewer (de `bb683f3` y de `6ba66e3`…`c78d668`). Sin
hallazgos críticos. Arreglado (`6ba66e3`, `36be3d2`):
- El commit de la tarea se llevaba el symlink de `node_modules` (y podía llevarse un `.env`).
- Rutas con `..`, ramas que serían refspec (`jig/x:main`), carpeta de la tarea fuera del worktree.
- Carrera entre «Seguir» y commit/merge/PR: ahora comparten un lock por tarea.
- `reset` con pathspecs literales; `.worktreeinclude` se lee de tu repo.

Quedó anotado, sin cambiar:
- El tope de US$ 2 de las automatizaciones es del frontend (el backend acepta hasta 50). Solo
  algo que ya corre como vos puede escribir ese localStorage.
- El revisor corre con `--setting-sources project,local`: si el agente editor escribió
  `.claude/settings*.json` en el worktree, sus hooks corren en la revisión. No verifiqué si
  Claude Code bloquea esas escrituras con acceptEdits.
- El filtro de `.env` evita accidentes, no a un agente malicioso (puede copiar el contenido a otro
  archivo): lo que protege es que revises el diff antes de mergear o abrir el PR.

## Pendiente conocido

- `cargo clippy` avisa un `if` colapsable en `src-tauri/src/git.rs:250` (código de antes).

## Instalar la app de esta noche

Build en `~/Jig-noche.app` (versión 0.2.0, firma ad hoc), compilado desde `a389641`: incluye el pase de diseño. `/Applications/Jig.app` no se tocó.
Con Jig cerrado:

```sh
mv /Applications/Jig.app ~/.Trash/Jig-anterior.app && mv ~/Jig-noche.app /Applications/Jig.app && open /Applications/Jig.app
```

Para volver atrás: `mv /Applications/Jig.app ~/.Trash/Jig-noche.app && mv ~/.Trash/Jig-anterior.app /Applications/Jig.app`.

La prueba de humo se cortó a los pocos segundos. La app nueva sí arrancó: corrió el backend y
reescribió los archivos del puente de Claude en `~/.config/jig/claude/` a las 23:17. Al mismo
tiempo se cerró la sesión de Claude que corría dentro de tu Jig, y no sé si fue por eso. Si los
estados de los agentes se ven raros, reiniciá Jig. La app quedó re-firmada ad hoc
(`codesign --verify` OK). Abrila vos la primera vez.
