# Revisión: estados reales y teclado de la terminal

Rama `fix/estados-reales-y-teclado`, creada desde `fix/clics-terminal` (`b1a6d06`). Doce commits de
código en la primera pasada y diez en la segunda, más este documento. Nada se pusheó ni se mergeó.

Cómo se probó cada cosa está al final de cada commit. Resumen de lo que **no** pude probar: la app
real (Tauri + WKWebView). Las pruebas de teclado corrieron en Chromium con el backend de mentira
(`npm run dev`) y contra un herdr real en una sesión aparte (`jigkeytest`, ya detenida; la sesión
`jig` no se tocó).

## Por qué a veces no te podías mover en los menús

No era la codificación de las teclas: xterm.js traduce flechas, Home/End, Tab, Esc y Ctrl+letra
como cualquier terminal, y `hotkeys.ts` solo intercepta ⌘algo, Ctrl+Tab y (fuera del workspace) Esc.
Eran cuatro cosas distintas:

1. **El foco quedaba en un divisor.** Después de arrastrar cualquier divisor, las flechas lo movían
   a él. Los divisores horizontales (entre splits, o el panel de terminales extra) se comían ↑/↓:
   justo las del menú de Claude.
2. **El foco quedaba en nada.** En el WebView de macOS (WebKit) un clic en un botón no enfoca el
   botón: deja el foco en `<body>`. Lo mismo al cerrar la paleta (⌘K, Esc) o al volver de
   Agentes/Harness/Ajustes al mismo proyecto. Las teclas no iban a ningún lado hasta hacer clic en
   la terminal.
3. **herdr no traduce las flechas** para programas que piden "teclas de cursor de aplicación"
   (htop, nano, cualquier menú de ncurses). Como tenés herdr instalado, todas tus terminales con
   identidad pasan por `herdr agent attach`.
4. **herdr retiene Ctrl+B** (su prefijo) hasta la tecla siguiente.

El menú de Claude Code que probé (el de "¿confiás en esta carpeta?") acepta las flechas en los dos
formatos; los demás (permisos, `/model`) usan el mismo lector de teclas, pero no los probé uno por
uno. En ellos los culpables son 1 y 2.

---

## Commits

### `1d14180` fix(ui): arrastrar un divisor no se lleva el foco de la terminal

**Qué pasaba.** `Splitter` (`src/ui/primitives.tsx:98`) tiene `tabIndex={0}` para poder moverse con
el teclado, y su `onKeyDown` (`:83-90`) hace `preventDefault` sobre las flechas de su eje. Un
elemento con `tabIndex` toma el foco al hacerle clic, así que después de arrastrarlo las flechas
redimensionaban el panel (16 px por tecla) en vez de llegar a la terminal.

**Qué cambió.** Una línea: `onMouseDown={(e) => e.preventDefault()}` (`primitives.tsx:102`).

**Lo no obvio.** Cancelar `mousedown` es lo que evita el cambio de foco; no afecta a los eventos
`pointer*` con los que se arrastra. Con Tab el divisor se sigue pudiendo enfocar y mover con flechas.

**Cómo verificar.** Con Claude mostrando un menú, arrastrá el divisor del panel de código (o el de
un split) y apretá ↑/↓: se mueve el menú, no el panel.

### `0a4c6a3` fix(terminal): las teclas sin dueño van a la terminal

**Qué pasaba.** El foco solo volvía a la terminal cuando cambiaba `isVisible`
(`TerminalPane.tsx`, efecto de WebGL/foco): es decir, al cambiar de proyecto. No volvía al cerrar
la paleta (`CommandPalette.tsx`: el `<input autoFocus>` se desmonta y el foco cae en `<body>`), al
volver de otra vista al mismo proyecto (`App.tsx`: `.main-area` solo se oculta), ni tras un clic en
cualquier botón de Jig.

**Qué cambió.** Archivo nuevo `src/terminal/keyFallback.ts` y una llamada en `hotkeys.ts:55`. En el
listener global de teclado (que ya existía, en captura), si la tecla no tiene dueño se le da a la
última terminal enfocada.

**Lo no obvio.**
- `keyRoute` es la decisión pura (con test en `keyFallback.test.ts`). No actúa si: no estás en el
  workspace, la paleta está abierta, algo tiene el foco (un input, Monaco, la terminal misma), hay
  un diálogo o menú abierto (`.sheet-backdrop`, `[role="dialog"]`, `[role="menu"]`), la tecla
  lleva ⌘ (⌘C tiene que seguir copiando una selección del panel de código) o es un modificador suelto.
- Dos caminos. **`focus`** para texto: alcanza con enfocar la terminal, porque el carácter llega
  después por `keypress`/`input` al elemento enfocado en ese momento. **`redispatch`** para
  flechas, Esc, Tab, Enter y Ctrl+letra: xterm los resuelve en `keydown`, y ese evento ya salió
  hacia `<body>`; se cancela el original y se le manda una copia al textarea de xterm.
- Por qué no redespachar todo: xterm deja a propósito las mayúsculas, los acentos y Option+2 (= @
  en teclado español) para `keypress`; con una copia sintética no habría `keypress` y se perderían.
- `trackTerminalFocus` recuerda la última terminal enfocada (sirve también para splits y terminales
  extra). `getClientRects().length > 0` descarta una que quedó oculta; en ese caso va a la de Claude
  del proyecto activo.
- Efecto buscado: con el foco en nada, Tab ya no recorre la interfaz, va a la terminal (Shift+Tab
  cambia el modo de Claude). Dentro de un panel, Tab sigue funcionando normal.

**Cómo verificar.** (a) ⌘K, Esc, y sin hacer clic ↑/↓: llegan a Claude. (b) ⌘⇧A, ⌘⇧A, ↑/↓: llegan.
(c) Clic en cualquier botón del encabezado y escribir: escribe en la terminal. (d) Con un popover
abierto (ramas), Esc lo cierra y **no** le llega a Claude. (e) Seleccionar texto en un diff y ⌘C:
copia ese texto.

Probado en Chromium con el backend de mentira: desde `<body>`, ↑ ↓ Esc Shift+Tab Ctrl+C Enter,
"hola" y "A" llegan una sola vez cada una; con la paleta abierta o en Agentes no llega nada.
**Falta probar en la app real** (WKWebView), los dos caminos: `focus` depende de que WebKit entregue
el `keypress` al elemento recién enfocado, y `redispatch` de que un `KeyboardEvent` creado a mano
lleve `keyCode` (xterm lo lee). Si alguno fallara, se perdería solo la primera tecla: el foco igual
vuelve a la terminal y la segunda ya llega.

El commit `709b2ce` agrega una condición (`hotkeys.ts:54-55`):
con la pestaña Actividad o Configuración de un bot abierta, la terminal está tapada pero no oculta,
y un Enter sin dueño habría confirmado un diálogo de Claude que no estás viendo.

### `8962df6` fix(terminal): las flechas andan en htop, nano y menús de ncurses dentro de herdr

**Qué pasaba.** Un programa de ncurses pide `ESC[?1h` (DECCKM) y espera las flechas como `ESC O A`.
`herdr agent attach` no reenvía ese pedido a la terminal de afuera (xterm) ni traduce las teclas:
xterm manda `ESC [ A`, herdr lo pasa tal cual, y el programa ve tres teclas sueltas. Medido con un
script de curses dentro de un panel de herdr 0.9.1: `ESC[A` → `^[`, `[`, `A`; `ESC O A` → `KEY_UP`.
Lo medí de las dos formas: con el programa abierto antes de adjuntarse y abriéndolo ya adjunto. En
ninguna herdr manda `?1h` hacia afuera.

**Qué cambió.** `TerminalPane.tsx:89` (`APP_CURSOR_KEYS`) y `:308`: si la terminal vive en herdr,
xterm queda con ese modo prendido y manda siempre `ESC O A`. En `:261` cada lanzamiento arranca con
`ESC[?1l` para que un relanzamiento fuera de herdr no herede el modo.

**Lo no obvio.**
- `agentId !== id` es la forma que ya usaba el archivo para saber "esto es herdr".
- Es un rodeo a un bug de herdr, marcado con `ponytail:`. Lo comprobé contra lo que usás: zsh, bash
  y el REPL de Python recuperan el historial con `ESC O A`, y el menú de confianza de Claude Code
  se mueve con `ESC O A` y con `ESC [ A`. Un programa que solo entienda `ESC [ A` dejaría de recibir
  flechas; no encontré ninguno.
- Inicio/Fin también cambian de formato (`ESC O H`/`ESC O F`). ncurses los entiende; bash también.
  En tu zsh la tecla Inicio no funciona con ninguno de los dos formatos (ni antes ni ahora): le
  falta el `bindkey` en tu `.zshrc`, no es de Jig.

**Cómo verificar.** En una terminal de Jig: `htop` o `nano` y mover con flechas. Después, flecha
arriba en zsh trae el historial y los menús de Claude se mueven.

### `3f97d21` fix(terminal): si la terminal no pudo abrir, Enter vuelve a intentar

**Qué pasaba.** El `.catch` de `pty_spawn` solo escribía el error en rojo. `hasExited` quedaba en
`false`, así que el Enter que relanza (`term.onData`) nunca aplicaba: terminal muerta hasta reiniciar.

**Qué cambió.** `TerminalPane.tsx:333-338`: `hasExited = true` y el mismo mensaje de "Apretá Enter".

**Cómo verificar.** Difícil de provocar a mano (carpeta del proyecto borrada con Jig abierto y
reiniciar Claude): aparece el error y Enter reintenta. Solo verificado por lectura y `tsc`.

### `0bb476d` fix(terminal): Ctrl+B llega al instante en terminales de herdr

**Qué pasaba.** Ctrl+B es el prefijo de herdr. En `agent attach` lo retiene hasta la tecla
siguiente y recién ahí pasa las dos. En Claude Code, Ctrl+B ("pasar a segundo plano") no hacía nada
hasta tocar otra cosa. Medido: `^B` + 3 s de espera + `↑` llegaban juntos.

**Qué cambió.** `herdr.rs:47` `prefix_byte()` lee `[keys] prefix` de `~/.config/herdr/config.toml`
(por defecto `ctrl+b`). `pty.rs:388` `escape_prefix`: si lo que se escribe es exactamente ese byte,
se manda dos veces; herdr deja pasar uno al instante (como `C-b C-b` en tmux; medido).

**Lo no obvio.**
- `letter & 0x1f`: Ctrl+letra es la letra con los bits altos apagados (`b` = 0x62 → 0x02).
- Solo el byte suelto: un `^B` dentro de un pegado no se toca.
- Si tu prefijo no es `ctrl+letra`, devuelve `None` y no se hace nada.
- Se lee al abrir cada terminal; si cambiás el prefijo de herdr, reiniciá la terminal.

**Cómo verificar.** En Claude, con un comando largo corriendo, Ctrl+B lo manda a segundo plano sin
tocar otra tecla. Tests: `cargo test prefix`.

### `116e1f1` fix(git): el watcher ve push, fetch y commits hechos fuera del working tree

Tres causas en `src-tauri/src/watch.rs`:

1. **Refs.** `is_relevant` solo dejaba pasar `.git/HEAD` e `index`. Un `git push` o `fetch` desde
   la terminal mueve `refs/remotes/...` y nada más: "N para subir" quedaba viejo. Ahora
   `is_git_state` (`:34`) acepta también `refs/**`, `packed-refs`, `FETCH_HEAD` y `ORIG_HEAD`.
2. **`.git` fuera de la carpeta.** Si el proyecto es una subcarpeta de un monorepo, o un worktree
   enlazado (los de `.claude/worktrees` y los del Harness), su HEAD e index viven fuera de la
   carpeta vigilada. `outer_git_dir` (`:66`) encuentra ese `.git`; se vigila (`:150`) y cada cambio
   relevante ahí se avisa además como `<proyecto>/.git/HEAD` (`outer_git_aliases`, `:80`).
3. **Ruido medido en la ruta absoluta.** Un proyecto en `~/build/app` tenía todos sus eventos
   descartados por el `build` de más arriba. `is_relevant` (`:47`) mira ahora la ruta dentro de la raíz.

**Lo no obvio.**
- Por qué una ruta inventada (`<proyecto>/.git/HEAD`): es lo que el frontend ya entiende.
  `refreshTouched` (`gitStore.ts`) refresca por prefijo de carpeta, y `FileEditor`/`DiffView`
  releen HEAD si alguna ruta contiene `/.git/`. Así no hubo que tocar el frontend.
- `[dir, .., last] if dir == "refs"` descarta los `*.lock`: git escribe el lock y después renombra.
- `outer` se calcula antes de `dedupe`: un worktree anidado en otro proyecto desaparece de las
  raíces deduplicadas, pero igual necesita su alias.
- En un worktree enlazado, `.git` es un archivo `gitdir: …/.git/worktrees/<n>`; se sube hasta el
  ancestro llamado `.git` (el común) porque las refs viven ahí.
- Un `.git` de afuera que ya cae dentro de otra raíz vigilada no se vigila dos veces.

**Cómo verificar.** (a) Con commits sin subir, `git push` en la terminal: el contador baja solo.
(b) En un proyecto-worktree, `git commit`: Cambios se vacía solo. (c) `cargo test watch`.
Los tests cubren el filtro y la búsqueda del `.git`; el watcher real (FSEvents) **no** se probó.

### `c659054` fix(código): el diff se recarga cuando cambia HEAD

**Qué pasaba.** `DiffView.tsx:51` recargaba solo si cambiaba su propio archivo. Tras un commit o un
checkout seguía comparando contra el HEAD viejo. `FileEditor.tsx:142` ya lo hacía bien.

**Qué cambió.** `DiffView.tsx:53`: también recarga si alguna ruta del lote contiene `/.git/`.

**Cómo verificar.** Abrí el diff de un archivo modificado y commitealo desde la terminal: el diff
queda sin diferencias.

### `ca0832c` fix(puertos): un link público que murió deja de figurar

**Qué pasaba.** `useTunnels.sync()` corría una vez al abrir (`hotkeys.ts`). Si ngrok moría, el
puerto seguía marcado como público; el backend ya limpiaba la lista, nadie se la volvía a pedir.

**Qué cambió.** `ports.ts:112-117`: el sondeo de puertos (cada 5 s, solo con la ventana visible)
también sincroniza los túneles, si hay alguno.

**Lo no obvio.** `pending.length === 0`: mientras uno está arrancando todavía no figura en el
backend, y sincronizar ahí lo borraría de la vista unos segundos.

**Cómo verificar.** Compartí un puerto, `pkill ngrok`: en unos segundos deja de figurar público.

### `863f44d` fix(git): al volver a la ventana se vuelve a leer el estado de git

**Qué pasaba.** No había ninguna reconciliación: si FSEvents perdía un aviso (suspensión, disco
externo), el estado quedaba viejo hasta el próximo cambio en ese proyecto.

**Qué cambió.** `gitStore.ts`: `refreshGitOnFocus`, un `git status` por proyecto al enfocar la
ventana, como mucho cada 5 s. `refresh` ya evitaba consultas duplicadas en vuelo. La conexión está
en `hotkeys.ts:131` (quedó en el commit siguiente, por error mío al separar).

**Cómo verificar.** Cambiá de rama desde otra terminal y volvé a Jig.

### `ff66511` fix(agentes): el estado de Claude sale de lo que pasa de verdad

Cuatro causas en `src/agent.ts`:

1. **Lo repetido se tomaba como nuevo.** Con herdr, al reabrir Jig `bridge_replay` devuelve el
   último evento escrito y se procesaba como recién ocurrido: un `stop` de ayer ponía "Te espera" y
   mandaba la notificación "Claude terminó" en cada arranque; un `prompt` de un Claude ya muerto
   quedaba en "Trabajando" para siempre (el reloj de silencio solo se arma con salida, en `reportActivity`).
   Ahora `onEvent(..., isReplay)` (`:375`): `stop` repetido = reposo, sin aviso ni hora; `prompt`
   repetido arma `watchSilence` (`:403`); `notification` repetida se ignora (`:408`), porque si el
   diálogo sigue en pantalla lo detecta `reportScreen`.
2. **Claude muerto figuraba vivo.** `live` solo se apagaba con el hook `SessionEnd` o al cerrarse
   la PTY. Un `kill` o un crash dejan el shell vivo y no disparan nada. `reconcileAgent` (`:485`)
   pregunta el proceso en primer plano de la terminal (`pty_foreground`, que ya existía) y, si no
   es Claude, emite el `end`. Se llama tras el replay (`TerminalPane.tsx:317`), cuando vence el
   silencio en pleno turno (`:170`) y al volver a la ventana (`hotkeys.ts:133`).
3. **Contexto y costo de una conversación cerrada.** En `end` ahora se borra `meter` (`:387`).
4. **"Te espera" falso.** Un permiso pedido mientras mirabas quedaba en `pendingWhileWatching`
   aunque lo aprobaras; al cambiar de ventana se levantaba el aviso. Ahora se limpia cuando Claude
   vuelve a usar herramientas (`:434`) o el diálogo desaparece de la pantalla (`:198`).

**Lo no obvio.**
- `claudeForeground` (`registry.ts`) devuelve `null` si no se sabe (terminal todavía no registrada):
  `null` no toca nada, solo un `false` explícito termina la sesión.
- El doble `hooked.has` en `reconcileAgent`: la consulta es asíncrona y la sesión pudo terminar sola.
- Si la detección se equivocara, se cura sola: el próximo hook o statusline vuelve a marcarlo vivo.
- Comprobado contra herdr real: con Claude corriendo, `process-info` da `claude.exe` (entra en la
  regex `/claude|node/`); sin él, `zsh`.
- Depende del commit siguiente: sin él, un Claude con un proceso hijo podía leerse como "no es Claude".

### `929d70a` fix(herdr): el proceso en primer plano es el líder del grupo, no un hijo`

**Qué pasaba.** `herdr::foreground` (`herdr.rs`) tomaba `foreground_processes[0]`. herdr lista el
grupo entero, hijos incluidos, sin orden fijo: medido con un Python que lanza un `sleep`, la lista
fue `[sleep, Python]`. Con Claude corriendo un hijo en su grupo, Jig podía leer que no había Claude:
"Mencionar en Claude" y los pedidos entre agentes fallaban, y la reconciliación nueva lo habría
dado por terminado.

**Qué cambió.** `group_leader_name`: se elige el proceso cuyo `pid` es
`foreground_process_group_id`. Es lo mismo que ya hacía la PTY directa (`process_group_leader`).

**Cómo verificar.** `cargo test foreground`.

**Cómo verificar.** (a) Con herdr: cerrá Jig con Claude en reposo y reabrilo: ni notificación ni
"Te espera". (b) `pkill -9 -f claude` con Claude trabajando: a los ~12 s pasa a reposo y el bot deja
de figurar "Libre". (c) `/exit`: el medidor de contexto desaparece. (d) `npx vitest run src/agent`.

---

## Segunda pasada

Arreglos de la lista "no arreglado" que no cambian trabajo en curso ni tocan las decisiones
abiertas (diez commits; tres corrigen a otro de esta misma pasada y están anotados junto a él), y
una revisión más a fondo de la terminal contra herdr real.

### `fb3246b` fix(código): no se pierde un lote del watcher si llegan dos seguidos

**Qué pasaba.** El store guarda solo el último lote (`store.ts:446`, `pushFsChanges`) y
`useFsChange` lo leía dentro de un efecto de React disparado por `fsSeq`. Si llegaban dos lotes
antes de que React corriera el efecto, el efecto corría una vez y leía el segundo: el primero se
perdía y ese archivo quedaba viejo en el árbol, el editor o el diff.

**Qué cambió.** `src/code/useFsChange.ts` entero (15 líneas): se suscribe al store con
`useJig.subscribe`, que avisa de forma síncrona en cada `set`.

**Lo no obvio.** `callback.current = onChange` en cada render: la suscripción se crea una vez, pero
siempre llama a la función del último render (que cierra sobre el `path` actual). Como efecto
lateral, los avisos ahora llegan en el momento, sin esperar a un render.

**Cómo verificar.** `npx vitest run src/store` (dos lotes seguidos llegan los dos). A mano: que un
agente escriba muchos archivos seguidos y el árbol quede completo sin tocar nada.

### `71fadd3` fix(agentes): los límites de la cuenta no muestran un porcentaje ya vencido

**Qué pasaba.** `limits` (`agent.ts`) se actualiza solo con la statusline de Claude. Pasada la hora
de renovación de la ventana de 5 horas, el encabezado (`HeaderIndicators.tsx`) y Agentes
(`AgentsView.tsx`) seguían mostrando el porcentaje viejo hasta la próxima respuesta.

**Qué cambió.** `freshLimits(limits, now)` en `agent.ts`: una ventana cuya hora de renovación ya
pasó queda sin porcentaje y se muestra "—". Las dos vistas la usan.

**Lo no obvio.** Se muestra "—" y no 0 %: no sabemos cuánto se usó desde la renovación (puede
haberse usado desde otra máquina). En Agentes, `?? 0` mostraba "0%" cuando no había dato;
ahora también es "—" (`pctText`).

**Corrección `1646260`.** La primera versión calculaba con `Date.now()` al dibujar; con Claude
quieto nada volvía a dibujar el medidor cuando pasaba la hora. Ahora usa `useNow()` (`lib/time.ts`,
el reloj de un segundo que ya usaba Agentes).

**Cómo verificar.** `npx vitest run src/agent` cubre la función. A mano: dejar pasar la hora de
renovación sin usar Claude; el porcentaje pasa a "—" solo. El redibujo por reloj no lo probé en la app.

### `2f03636` fix(harness): el tablero dice cuándo no pudo leer las tareas y no pisa avisos con la foto inicial

**Qué pasaba.** (1) Si `harness_watch` fallaba, `harness/store.ts` ponía `isReady: true` con la
lista vacía y `HarnessView.tsx:101` mostraba "Nada corriendo". (2) La respuesta de `harness_watch`
(la foto de todas las tareas) reemplazaba la lista entera; un aviso que hubiera llegado antes por el
canal —una tarea que terminó justo al abrir— quedaba pisado por la foto, más vieja.

**Qué cambió.** `error` en el store, que el tablero muestra en lugar del texto de vacío; y
`mergeSnapshot`: para una misma tarea gana lo que llegó por el canal.

**Cómo verificar.** `npx vitest run src/harness`. El caso real de la carrera es angosto y no lo pude
provocar.

### `d33272c` fix(github): el PR se actualiza en todas las pestañas que comparten repo y rama

**Qué pasaba.** `startPrWatcher` (`github.ts`) agrupa las pestañas por repo+rama para no llamar a
`gh` varias veces, pero guardaba la respuesta solo bajo el nombre de la primera. Las demás pestañas
del monorepo se quedaban con lo que habían cargado la última vez que las miraste (por ejemplo,
"abierto" después del merge).

**Qué cambió.** `prGroups` arma los grupos (primera pestaña + `siblings`) y `loadPr` escribe la
misma respuesta en todas.

**Corrección `30b191d`.** La pestaña que estás mirando refresca su PR sola (`ProjectHeader.tsx:119`),
así que el vigía la encontraba al día, salía antes de consultar y las hermanas no recibían nada.
Ahora en esa salida temprana también se les copia lo que ya se sabe (`withSiblings`).

**Cómo verificar.** `npx vitest run src/lib` (`prGroups`, `withSiblings` y el caso de la entrada
fresca). A mano: dos proyectos del mismo monorepo y rama; mergeá el PR y esperá 5 minutos sin abrir
el segundo.

### `500afcc` + `3318a92` fix(sidebar): un bot sin señal de Claude lo dice

**Qué pasaba.** `ProjectRow.tsx:192` mostraba "Arrancando…" siempre que no había señal de Claude,
también después de un `/exit` o un crash. Era una suposición.

**Qué cambió.** El texto. Primero puse "Claude no corre" (`500afcc`) y lo corregí (`3318a92`): `live`
solo se prende con hooks o statusline, así que con el puente apagado en Ajustes un Claude que sí
corre no da señal. Quedó "Sin señal de Claude", que es lo único que Jig sabe. Si preferís otro
texto, es esa línea.

### `350485e` fix(código): el árbol filtrado se actualiza cuando cambian los archivos

**Qué pasaba.** `FilterResults` (`FileTree.tsx`) pedía la lista de archivos una vez, al escribir el
filtro. Un archivo que Claude creaba o borraba después no entraba ni salía de los resultados.

**Qué cambió.** Escucha al watcher (`useFsChange`) y vuelve a listar si el cambio cae en el proyecto.

**Cómo verificar.** Con un filtro escrito, `touch nuevo-archivo.ts` en la terminal: aparece.
No probado en la app.

### `17618dd` fix: si el watcher no arranca, Jig lo avisa

**Qué pasaba.** El fallo de `watch_start` quedaba en la consola (`boot.ts`) y la interfaz seguía
mostrando datos que ya no se iban a actualizar solos.

**Qué cambió.** Un aviso de error en la app. No se puede provocar fácil a mano; solo `tsc`.

### Lo que revisé de la terminal y está bien

Medido contra herdr 0.9.1 real (sesión aparte, ya detenida), escribiéndole a herdr directamente.
Esto prueba el tramo herdr → programa; **no** el tramo de Jig (xterm, `onPaste`, el retardo del
re-medido), que solo leí:

- **Pegado.** Con el programa en modo "bracketed paste" las marcas llegan intactas; sin ese modo
  herdr las saca (no aparece `^[[200~` en programas que no lo entienden). Un pegado de 120 000 bytes
  llega completo y en orden (mismo hash).
- **Acentos y emoji tipeados** (`áéíóú ñ ¿¡ 😀 日本`): llegan byte a byte iguales.
- **Cambio de tamaño.** El programa ve cada tamaño nuevo y termina en el correcto, también con
  varios cambios seguidos (arrastrar un divisor).
- **Rueda y clic** antes de una tecla no dejan a herdr en un estado que se coma las flechas.

No revisados (ni medidos ni leídos a fondo): ⌘K como "limpiar pantalla" (en Jig ⌘K abre la paleta,
no hay limpiar), los links dentro de herdr (OSC 8 y URLs sueltas) y copiar una selección dentro de
herdr más allá de lo que ya cubre `mouseOverride.ts`.

En el arranque leí `store.ts` (qué se guarda y cómo se mezcla), `terminal/herdr.ts` (la limpieza
de paneles) y `keys.ts`: no encontré estado falso. Un caso límite: los splits se guardan con retardo;
si abrís un split y cerrás Jig en ese instante, al reabrir la limpieza cierra su panel de herdr.

Leído en el código, sin poder probarlo en la app: Option+letra para acentos (xterm lo deja pasar
como composición mientras "Option es Meta" esté apagado en Ajustes), el pegado de archivos e
imágenes (`TerminalPane.tsx`, `onPaste`) y la selección con el mouse.

---

## Tercera pasada

Las decisiones abiertas, aplicadas con los valores que elegiste. Una por commit. Al final de esta
sección está qué quedó sin hacer y qué no pude probar.

### `639a9ee` fix(terminal): Esc sin dueño ya no se reenvía a la terminal (decisión 3)

**Causa.** `keyRoute` (`src/terminal/keyFallback.ts:38`) reenviaba a la terminal cualquier tecla
especial que llegara sin foco en nada, Esc incluido. Esc corta el turno de Claude: un Esc apretado
para cerrar otra cosa podía interrumpirlo.

**Cambio.** Una condición antes del resto: `if (e.key === "Escape") return "none"`. Tab, Enter,
flechas y Ctrl+letra siguen igual. El test que afirmaba `Escape → redispatch` ahora afirma `none`.

**Cómo verlo.** Cerrá la paleta (el foco queda en la nada) y apretá Esc con Claude trabajando: no
se corta. Hacé clic en la terminal y Esc vuelve a cortar.

### `e6ac9de` feat(terminal): ⌘V sin nada enfocado pega en la última terminal (decisión 8)

**Causa.** Las teclas con ⌘ no se redirigían, así que ⌘V con el foco en `<body>` no pegaba en
ningún lado.

**Cambio.** `keyRoute` (`keyFallback.ts:34`) devuelve `"focus"` para ⌘V exacto (sin Shift, Ctrl ni Option). No se lee
el portapapeles ni se escribe en la PTY a mano: se enfoca la terminal en el `keydown` y el evento
`paste` nativo, que llega después, cae en el textarea de xterm.

**Líneas no obvias.** Por ir por el pegado de xterm, valen el bracketed paste y el `onPaste` de
`TerminalPane` (rutas de archivos copiados en Finder). ⌘⇧V no se toca.

**Cómo verlo.** Copiá un texto de dos líneas, cerrá la paleta y ⌘V: aparece en la terminal sin
ejecutarse (Claude y zsh lo reciben como pegado).

### `aed7e52` perf(git): al volver a la ventana se relee solo el proyecto activo (decisión 4)

**Causa.** `refreshGitOnFocus` (`src/gitStore.ts`) lanzaba un `git status` por proyecto en cada
foco de la ventana.

**Cambio.** Pasa a llamarse `reconcileActiveGit` (`gitStore.ts:64`, conectado en
`hotkeys.ts:133`): relee el proyecto activo al volver a la ventana
(con el mismo margen de 5 s) y cada vez que cambiás de proyecto. Los demás siguen al día por el
watcher y se releen cuando los abrís.

**Cómo verlo.** Con Jig en segundo plano hacé `git commit` en dos proyectos; al volver, el activo
se actualiza al instante y el otro al cambiar a su pestaña.

### `566e578` + `5291896` feat(ajustes): «Usar herdr» (decisión 2)

**Cambio.** Preferencia nueva `useHerdr` (prendida por defecto, como hasta ahora) con su `Toggle`
en Configuración → Claude Code (`ClaudeSection.tsx:280`), igual que «Puente con Claude».
`TerminalPane` la pasa a `pty_spawn` (`herdr: Option<bool>`); apagada, `pty.rs:379` no busca el binario de herdr y abre la PTY
directa. El texto dice que apagado las terminales no sobreviven a cerrar o reiniciar Jig.

**Líneas no obvias.** `herdr.unwrap_or(true)`: un frontend que no manda el campo se comporta como
antes. Las preferencias guardadas se mezclan con los defaults (`merge` en `store.ts`), así que
una instalación existente arranca con `useHerdr: true`.

**Corrección (`5291896`).** La primera versión cerraba al reabrir Jig todo lo que quedara en herdr
con el ajuste apagado. Lo saqué: cierra Claudes trabajando, no se puede deshacer y no era parte
del pedido. Ahora lo que ya corre en herdr sigue ahí; al volver a prender el ajuste se reconecta.

**Cómo verlo.** Apagá el ajuste, abrí un split y corré `htop`: flechas, Ctrl+B y PgUp van directo.
Cerrá y abrí Jig: ese split arranca de cero. Prendelo y los splits nuevos vuelven a sobrevivir.

### `08f8324` feat(macos): mantener una tecla apretada la repite (decisión 7)

**Cambio.** `src-tauri/src/macos.rs` (nuevo): al arrancar, `NSUserDefaults.standardUserDefaults()
.registerDefaults({ ApplePressAndHoldEnabled: false })`. No se usa `defaults write`.

**Líneas no obvias.** `registerDefaults` es el valor de último recurso: no se escribe en disco y
un `defaults write dev.jig.ide ApplePressAndHoldEnabled -bool true` tuyo le gana. `objc2` y
`objc2-foundation` ya estaban en `Cargo.lock` (los trae Tauri); se declaran en `Cargo.toml` solo
para macOS y `Cargo.lock` cambió en dos líneas (la lista de dependencias de `jig`).
API verificada en Context7 (docs.rs de `objc2-foundation`).

**Cómo verlo.** En la terminal de Jig mantené apretada la `e`: se repite, no sale el menú de
acentos. Afecta a toda la app (editor e inputs incluidos).

### `c913136` feat(terminal): control de flujo entre la PTY y xterm (decisión 9)

**Causa.** `pump_output` (`pty.rs`) mandaba todo lo que leía y `term.write` lo encolaba sin
límite; xterm descarta lo que pase de 50 MB pendientes.

**Cambio.** El esquema de marcas de agua de la guía de xterm.js (Context7, "Flow control"):

- `src/terminal/flow.ts` (nuevo): cuenta los bytes recibidos y los descuenta en el callback de
  `term.write`. Pasados 400 KB pendientes llama a `pty_flow(id, true)`; por debajo de 50 KB,
  `pty_flow(id, false)`. Solo avisa cuando el estado cambia.
- `pty.rs:41`: `Flow` (un `Mutex<bool>` y un `Condvar`). El hilo que reenvía espera en
  `wait_until_resumed` (`:57`) antes de cada lote; `pty_flow` (`:472`) es el comando.
  `TerminalPane.tsx:265` lo conecta. El canal entre el lector y el reenvío pasa a ser acotado
  (`sync_channel`, 64 lecturas de 8 KB): con el reenvío frenado el lector se bloquea, deja de leer
  la PTY y el kernel frena al programa.

**Líneas no obvias.** `MAX_PAUSE` (5 s): si el frontend no suelta el freno (una recarga del
WebView), la salida sigue sola; ese caso deja el freno sin efecto hasta que xterm se ponga al día.
`pty_kill` suelta el freno para no dejar un hilo esperando. En terminales de herdr lo que se frena
es el `attach`, no el programa: el programa lo frena herdr o no, según su propio buffer.
Medido con herdr real: con `yes` corriendo, un `attach` que deja de leer 6 s sigue conectado y
responde después. Además herdr manda cuadros ya dibujados (unos KB por segundo), así que dentro
de herdr el freno en la práctica no llega a activarse.

**Cómo verlo.** `yes` y Ctrl+C: corta enseguida. `cat` de un archivo de cientos de MB: no se
pierde salida y la app no se cuelga.

### `fb7ec40` fix(harness): Detener corta de verdad y una corrida viva no se da por caída (decisión 5)

**Causa.** `harness_stop` mandaba INT y, a los 5 s, TERM; nunca KILL. Un proceso que ignora las
señales, o un nieto con la salida abierta, dejaba la tarea «corriendo» para siempre (la corrida
termina cuando se cierra su stdout). Y `Harness::load` marcaba como fallida toda corrida en curso
sin mirar si el proceso seguía vivo.

**Cambio.**

- `src-tauri/src/harness_proc.rs:52` (nuevo; `harness.rs` ya tenía 1.011 líneas, por encima del
  tope de 800, y con esto quedó en 1.064: lo nuevo que pude lo puse afuera): `stop_group`
  escala INT → TERM → KILL al grupo, con `KILL_GRACE` (2 s) entre TERM y KILL, y corta la espera
  apenas la corrida termina. `survives(status, pid, is_alive)` decide qué pasa al abrir.
- `HarnessRun.pid` (nuevo, `#[serde(default)]`): se guarda al lanzar y se borra al terminar.
- `Harness::load` (`harness.rs:454`): una corrida «corriendo» sigue así solo si su pid vive **y** sigue siendo una
  corrida del harness (`ps -o command=` contiene `--output-format stream-json`). Si no, queda
  interrumpida como antes.
- `watch_orphans` (`harness.rs:602`, desde `setup` en `lib.rs`): una corrida heredada no se puede volver a leer, así
  que se mira cada 2 s hasta que el proceso termina y recién ahí se cierra y arranca la cola.
- `harness_stop` (`harness.rs:759`) usa el pid guardado si la corrida es heredada.
- `kill_all` (`harness.rs:481`, commit `fe3c45e`): al cerrar Jig también corta las heredadas.
  Seguir y Descartar ya rechazaban una corrida «corriendo», así que una heredada no pierde su
  worktree.

**Líneas no obvias.** Mirar los argumentos y no solo el pid: después de un reinicio los pids se
reusan y Detener le mandaría señales a otro programa. Al cerrar Jig normalmente las corridas se
matan (`RunEvent::Exit`), así que una heredada solo aparece si Jig se cayó; en ese caso `claude`
suele morir solo al no tener quién lea su salida, y la corrida termina como «Jig se cerró mientras
corría y no vio cómo terminó».

**Tests.** `stop_escalates_to_kill_when_signals_are_ignored` lanza un `sh` real que ignora INT y
TERM y verifica que muere por SIGKILL; `a_saved_running_run_survives_only_with_a_live_process`
cubre la decisión de arranque con la verificación de vida inyectada.

### `90ac00d` + `6e9a63d` fix(terminal): un split recién abierto se guarda al momento

**Causa.** La sesión se guarda con 300 ms de pausa (`debouncedStorage`) y al cerrar la ventana por
`pagehide`, que con ⌘Q no está garantizado en WKWebView. Un split sin guardar es una terminal que
`startHerdrPrune` cierra al reabrir.

**Cambio.** `flushSaves()` (`store.ts:217`) y una suscripción: cuando se abre o se cierra un
split, se escribe ya. El `pagehide` que había se queda. No es «al salir», como pedía la tarea:
no encontré un evento de salida confiable para ⌘Q, así que se guarda en el momento del cambio.

**Corrección (`6e9a63d`).** La primera versión escribía ante cualquier cambio de `splits`, y
arrastrar un divisor los cambia en cada cuadro. `splitPanes` (`store.ts:491`) compara solo qué
terminales hay.

**Líneas no obvias.** `queueMicrotask`: `persist` deja el valor pendiente después de avisar a los
suscriptores; escribir en el mismo tick guardaría el estado anterior.

### `7c5502d` fix(github): si gh falla, el PR se muestra como dato viejo y dice por qué

**Causa.** `loadPr` (`src/github.ts:92`) mandaba el error a la consola y dejaba el PR anterior como
si fuera el estado actual.

**Cambio.** La entrada del PR guarda `error` y `okAt` (última respuesta buena). El botón del PR en
el encabezado (`ProjectHeader.tsx:135`) se atenúa, suma un ícono de aviso y el tooltip dice el error y de cuándo es el dato.
Las pestañas hermanas reciben lo mismo. No hay toast.

### `c6e10a8` feat(ci) y `0c84666` + `dfdeb9c` feat(docker): consultar solo mientras se ve (decisión 10)

**Cambio.**

- `src/lib/useVisiblePoll.ts` (nuevo): un intervalo que solo consulta si la ventana está visible y
  el elemento indicado ocupa lugar en pantalla (`getClientRects`). Cubre ventana minimizada, otra
  vista encima y panel cerrado.
- **PR** (`ProjectHeader.tsx:128`): con checks corriendo se pide cada 30 s
  (`PR_PENDING_TTL_MS`); si no, cada 90 s como antes. Solo con el encabezado a la vista.
- **CI** (`CiSection.tsx:47`): con corridas en curso, cada 30 s (antes 20 s) y solo con el tablero a
  la vista.
- **Docker** (`DockerSection.tsx:101`): cada 10 s con la sección a la vista. Antes solo se leía
  al abrir. Solo sondea si el proyecto tiene contenedores (`dfdeb9c`): sin ellos la sección no
  se dibuja, y un contenedor nuevo aparece al reabrir el tablero o con Actualizar.
- **Errores**: `useKeyedLoad` devuelve `loadedAt`; `LoadError` (`shared.tsx:112`) muestra en la sección
  «No pude actualizar (datos de hace 2 min): …». Docker ya no desaparece si falla con contenedores
  a la vista. El botón Actualizar del CI dice de cuándo son los datos.

**Sin cambios a propósito.** El vigía de PRs en segundo plano (cada 5 min, todos los proyectos) y
`ciWatch.ts` (tras un `git push` de Claude, cada 20 s hasta 45 min) siguen igual: existen para
avisarte con la ventana en segundo plano, y atarlos a la visibilidad los rompería.

### Lo que no hice en la tercera pasada

- **⌘K para limpiar el scrollback**: choca. ⌘K abre la paleta (`src/hotkeys.ts`) desde cualquier
  lado, terminal incluida. No lo toqué; si lo querés, hay que elegir otro atajo o mover la paleta.
- **PR base** (decisión 6): sin tocar, lo decidís vos.
- **Cola de pedidos entre agentes**: sin tocar, como pediste.
- **Reporte a herdr**: escrito en `docs/herdr-bug-report.md`, sin enviar.

### Verificado y sin verificar (tercera pasada)

| Qué | Cómo | Resultado |
|---|---|---|
| Esc sin foco no llega a la PTY; con foco sí | Chromium + backend de mentira | como se esperaba |
| ⌘V sin foco pega una vez, por xterm | Chromium + backend de mentira | `pty_write("hola jig")`, una vez |
| Flecha sin foco sigue llegando | Chromium + backend de mentira | `ESC [ A`, una vez |
| Marcas de agua del control de flujo | `flow.test.ts` | pasa |
| Freno en el backend | `paused_flow_holds_output_until_resumed` | pasa |
| `attach` de herdr sin leer 6 s con `yes` corriendo | herdr real, sesión aparte | sigue conectado y responde |
| KILL a un proceso que ignora INT y TERM | proceso real en el test | muere por SIGKILL |
| Decisión de arranque del harness | test con vida inyectada | pasa |
| `registerDefaults` se lee como apagado | test en `macos.rs` | pasa |
| PR con error de gh | `lib.test.ts` | pasa |

**Sin verificar, porque necesitan la app real:**

- ⌘V en WKWebView: el ítem Pegar del menú nativo podría actuar antes de que el `keydown` mueva
  el foco. En Chromium anda.
- Que AppKit respete `ApplePressAndHoldEnabled` registrado así (el test solo prueba que el valor
  se lee).
- El control de flujo con un volcado real, y cómo se siente dentro de herdr.
- El ajuste «Usar herdr» de punta a punta, y que ⌘Q dispare o no `pagehide`.
- Recuperar una corrida del harness tras una caída real de Jig.
- El sondeo de CI, Docker y PR con `gh` y Docker reales (los intervalos y la visibilidad no tienen
  test automático).

## Verificación corrida

| Qué | Resultado |
|---|---|
| `npx tsc --noEmit` | sin errores |
| `npx vitest run` | 17 archivos, 89 tests, todos pasan (tercera pasada incluida) |
| `npm run build` | compila (en la tercera pasada lo corrí al final y tras los cambios de CI y Docker, no después de cada commit) |
| `cargo test` (en `src-tauri`) | 90 pasan, 14 ignorados (los `real_*` y `herdr_roundtrip`, no los corrí) |
| `cargo clippy --all-targets` | 1 aviso, anterior a esta rama (`git.rs:250`, `collapsible_if`) |
| Teclado en Chromium + backend de mentira | 16 casos, todos como se esperaba |
| herdr real (sesión aparte) | flechas, DECCKM, Ctrl+B, PgUp, rueda, nombre del proceso |

**Sin probar: todo lo que necesita la app real.** Sobre todo el punto 2 en WKWebView y el watcher
con FSEvents de verdad.

Context7: consultado para `attachCustomKeyEventHandler` de xterm.js y `Debouncer::watch` de
notify-debouncer-full. No había documentación de xterm 6.0.0 para esa consulta (respondió la del
sitio); el detalle de `_keyDown`/`keypress` lo leí del código en `node_modules/@xterm/xterm/src`.

## Encontrado pero no arreglado

**Terminal**

- **PgUp/PgDn en la pantalla normal los toma herdr** para su propio scrollback: no le llegan al
  programa (sí le llegan en pantalla alternativa o con DECCKM). Es de herdr.
- **Shift+Enter, ⌥←/⌥→ y ⌘←/⌘→ se traducen siempre** (`macKeys.ts`), también dentro de vim o htop,
  donde `ESC b` no significa "palabra anterior". Es el mismo criterio que "natural text editing"
  de iTerm; lo dejé.
- **Ctrl+Tab** nunca llega a la terminal (cambia de proyecto). Es a propósito.
- Al cambiar de proyecto el foco va siempre a la terminal de Claude, no al último split enfocado.
- La selección con el mouse sigue las reglas de `mouseOverride.ts` (commit `4843269`): a la app solo
  le llegan clics simples y rueda, no arrastres. No lo toqué.

**Estados** (de la auditoría; cada uno con su lugar)

- El árbol de archivos y los archivos abiertos no se reconcilian al volver a la ventana (git sí).
- `Timeline`, `BranchPicker` y `SearchView` cargan al abrirse y no escuchan al watcher.
- ~~`github.ts`: si `gh` falla, el PR viejo se sigue mostrando sin indicar el error.~~ Arreglado
  en la tercera pasada (`7c5502d`).
- ~~`harness.rs`: corridas marcadas fallidas sin mirar el proceso; detener nunca manda KILL.~~
  Arreglado en la tercera pasada (`fb7ec40`).
- `git.rs:328`: un repo cuyo `git status` falla desaparece de la lista sin aviso.
- ~~`DockerSection.tsx`: no se refresca solo y con error la sección desaparece.~~ Arreglado en
  la tercera pasada (`0c84666`).
- `CiSection.tsx:47`: sin corridas en curso no sondea; un push desde la terminal no aparece solo.
- `peers.ts`: la cola de pedidos entre agentes vive en memoria y el archivo se borra al leerlo
  (`claude_bridge.rs`, `read_peer`): una recarga del WebView los pierde. Un turno cortado con Esc
  se marca "hecho" (`:219`).
- `CommitBox.tsx:59`: el commit rápido agrega la lista de archivos de la última foto, no `git add -A`.

**Terminal (segunda pasada)**

- **La búsqueda (⌘F) y el scrollback de xterm no sirven dentro de herdr.** herdr dibuja en pantalla
  alternativa, así que xterm no guarda historial: ⌘F solo encuentra lo que está en pantalla, y el
  historial es el de herdr (rueda o PgUp). Viene con usar herdr.
- **Sin control de flujo** (arreglado en la tercera pasada, `c913136`). `pump_output` (`pty.rs`) manda todo lo que lee y `term.write` lo
  encola; xterm descarta lo que pase de 50 MB pendientes (`DISCARD_WATERMARK` en su `WriteBuffer.ts`). Con un `cat` de un archivo enorme podría
  perderse salida. Arreglarlo necesita pausar la lectura en el backend.
- ~~**⌘V sin foco en nada no pega en la terminal.**~~ Arreglado en la tercera pasada (`e6ac9de`).
- **Eventos de foco (`CSI ?1004`)**: medido: aunque el programa de adentro los pida, herdr no los
  pide a la terminal de afuera, así que xterm nunca los manda. Es de herdr y no rompe nada.
- **Ancho de emoji**: Jig usa Unicode 11 en xterm; dentro de herdr el ancho lo calcula herdr. Si
  no coinciden, una línea con emoji nuevos puede quedar corrida una celda. No lo pude medir.

**Estados (segunda pasada)**

- **No hechos de la lista que me pasaron**, y por qué: *CI* (`CiSection.tsx:47` no sondea sin
  corridas en curso) y *Docker* (`DockerSection.tsx`, no se refresca y oculta el error) necesitan
  decidir cada cuánto sondear y dónde mostrar el error (decisión 10). *Cola de pedidos entre agentes*
  (`peers.ts`): persistirla cambia qué pasa con pedidos en curso tras una recarga (¿se reenvían?),
  así que es trabajo en curso y no lo toqué.
- `ciWatch.ts`: ante el primer error de `ciRuns`, o a los 45 minutos, deja de mirar sin decir nada:
  la notificación prometida no llega.
- `claude_bridge.rs` (`bridge_replay`) ignora el `ts` del evento; con el arreglo de la primera
  pasada ya no avisa ni fecha, pero "hace cuánto terminó" no se muestra tras reabrir.

No encontré datos de relleno mostrados como reales: `mockBackend` solo se carga fuera de Tauri y en
modo desarrollo (`main.tsx:6-14`).

## Decisiones abiertas

Estado después de la tercera pasada. Solo la 6 sigue abierta.

1. **Rodeo de DECCKM** — resuelta: queda. El reporte para herdr está escrito en
   `docs/herdr-bug-report.md` y no se envió.
2. **Ajuste «Usar herdr»** — resuelta (`566e578`, `5291896`): prendido por defecto; apagado, PTY
   directa.
3. **Tab, Enter y Esc sin foco** — resuelta (`639a9ee`): Tab, Enter y flechas van a la terminal;
   Esc no.
4. **Reconciliar al volver a la ventana** — resuelta (`aed7e52`): solo el proyecto activo; los
   demás al cambiar a ellos.
5. **Harness** — resuelta (`fb7ec40`): escala a KILL y al abrir mira si el proceso vive.
6. **PR base** — **abierta.** La rama sale de `fix/clics-terminal`; `CONTRIBUTING.md` pide PRs
   contra `main`.
7. **Mantener una tecla apretada** — resuelta (`08f8324`): apagado desde el arranque con
   `registerDefaults`.
8. **⌘V sin foco** — resuelta (`e6ac9de`).
9. **Control de flujo** — resuelta (`c913136`).
10. **Errores de `gh`, Docker y CI** — resuelta (`7c5502d`, `c6e10a8`, `0c84666`): en la sección
    que tiene el dato, con la hora; sondeo solo mientras se ve.

Quedan dos preguntas nuevas, menores:

- **Terminales que quedan en herdr con el ajuste apagado.** Hoy siguen corriendo hasta que lo
  vuelvas a prender o uses «Detener todos los agentes». Si preferís que se cierren solas, es una
  línea en `startHerdrPrune`, pero corta lo que esté trabajando.
- **⌘K para limpiar la terminal** necesita otro atajo: ⌘K es la paleta.
