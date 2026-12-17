# Borrador de reporte para herdr (sin enviar)

Borrador para abrir upstream cuando quieras. **No se envió a ningún lado.** Está en inglés porque
es para el repo de herdr; son tres problemas separados y conviene abrirlos como tres issues.

Contexto común: herdr 0.9.1 en macOS (arm64). Jig corre `herdr --session <s> agent attach <pane>`
dentro de su propia PTY y lo dibuja con xterm.js 6. Lo mismo se reproduce con un script de Python
que abre una PTY y corre el `attach` adentro, sin Jig ni xterm de por medio.

---

## 1. `agent attach` does not relay DECCKM, and does not re-encode cursor keys

**Summary.** When the program inside a pane enables application cursor keys (`CSI ? 1 h`), herdr
neither forwards that mode to the outer terminal nor translates the arrows it receives. The outer
terminal keeps sending `ESC [ A`, the inner program expects `ESC O A`, and arrow keys stop working
in curses programs.

**Steps.**

1. Attach to a pane: `herdr --session test agent attach <pane>`.
2. In the pane run a curses program that calls `keypad(True)` (htop, nano, `dialog`, or a
   ten-line Python `curses` script that prints the bytes it reads).
3. Press the arrow keys.

**Expected.** One of:

- herdr forwards `CSI ? 1 h` / `CSI ? 1 l` to the outer terminal, so the outer terminal sends
  `ESC O A`; or
- herdr tracks the pane's DECCKM state and rewrites `ESC [ A` ⇄ `ESC O A` on the way in.

**Actual.** The outer terminal never receives `CSI ? 1 h` (checked by logging everything `attach`
writes). The inner program receives `ESC [ A` verbatim; curses does not recognise it as `KEY_UP`
and reports `ESC`, `[`, `A` as three keys. Same result whether the program starts before or after
the attach.

**Notes.** zsh, bash and the Python REPL accepted both encodings in our tests, so the bug only
showed in full-screen programs. Home/End were not measured without the workaround.

**Workaround we ship.** After attaching, Jig turns on application cursor keys in its own terminal
(`CSI ? 1 h`) so xterm always sends `ESC O A`. That works in zsh, bash, the Python REPL, Claude
Code and curses, but it is a guess about the pane's mode, not the real state.

---

## 2. The prefix key (Ctrl+B) is held until the next key arrives

**Summary.** With the default `[keys] prefix = "ctrl+b"`, a lone `0x02` typed in an attached pane is
not delivered until another key is pressed. Programs that bind Ctrl+B (readline "back one char",
vim page-up, Claude Code "run in background") feel like they dropped the key.

**Steps.**

1. Attach to a pane running `cat -v` (or anything that echoes control bytes).
2. Press Ctrl+B once and wait.

**Expected.** Either `^B` shows up after a short prefix timeout, or the documentation says the
prefix must be doubled and there is a way to disable the prefix for `agent attach` clients, which
have no use for it (an attach client shows a single pane).

**Actual.** Nothing arrives until the next keypress. Sending `0x02 0x02` delivers exactly one `^B`
immediately.

**Workaround we ship.** Jig reads `[keys] prefix` from the herdr config and doubles that byte when
it is typed alone.

**Request.** A flag or config key to disable the prefix for attach clients (for example
`agent attach --no-prefix`), or a prefix timeout.

---

## 3. PgUp / PgDn are consumed on the primary screen

**Summary.** On the primary screen herdr uses PgUp/PgDn for its own scrollback and does not pass
them to the program. They do reach the program on the alternate screen.

**Steps.**

1. Attach to a pane running a program that reads keys on the primary screen (for example
   `cat -v`, or a REPL that binds PgUp to history search).
2. Press PgUp.

**Expected.** The program receives `ESC [ 5 ~`, or there is a setting to choose between "herdr
scrollback" and "pass through".

**Actual.** herdr scrolls its own history; the program receives nothing.

**Notes.** This one is arguably by design. It matters for embedders because the outer terminal
(xterm.js) has no scrollback of its own while herdr draws on the alternate screen, so there is no
other way to give the key to the program. A config switch would be enough.

---

## What works (so it is not suspected)

Measured in the same setup: every other key is forwarded byte for byte, bracketed paste is handled
correctly (a 120 KB paste arrives intact), UTF-8 is intact, resize propagates, and mouse wheel and
clicks do not disturb the keyboard afterwards. An attach client that stops reading for 6 s while
the pane floods output (`yes`) stays connected and responsive afterwards.
