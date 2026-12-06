# Statusline v2 para Claude Code (para instalar a mano)

Dos filas con lo que importa mientras trabajás, en vez de lo de ahora (que repite el contexto y muestra
"agents N", que en realidad cuenta archivos de definición, no agentes corriendo):

```
jig · feat/terminal-spike ±3 ↑2 · wt foo · PR #42 approved · Opus 5.5 high
ctx ▰▰▰▱▱▱▱▱ 42% 84k/1000k · 5h ▰▰▰▰▱ 73% ↻1h11m · 7d ▰▱▱▱▱ 21% ↻3d11h · $1.84 43m · ● cache 92%
```

- **Fila 1:** carpeta, rama con cambios (±) y commits adelante/atrás, worktree, PR y su revisión, modelo y effort.
- **Fila 2:** contexto, límites de 5 horas y de la semana con cuenta regresiva al reset, costo y duración de la
  sesión, y si la caché está caliente.
- Las barras pasan de verde a amarillo (70%) y a rojo (90%).
- Cuesta ~30 ms por render (1 `jq` + 1 `git`). Sin datos imprime solo la carpeta.

Probado con `printf '{}' | sh statusline-v2.sh` y con un JSON de ejemplo; **no está instalado**.

## Instalar

```sh
cp ~/.claude/statusline-command.sh ~/.claude/statusline-command.sh.bak
cp ~/Documents/jig/scripts/claude-setup/statusline-v2.sh ~/.claude/statusline-command.sh
```

Y en `~/.claude/settings.json`, para que las cuentas regresivas avancen aunque no haya actividad:

```json
"statusLine": {
  "type": "command",
  "command": "/bin/sh '/Users/<vos>/.claude/statusline-command.sh'",
  "refreshInterval": 30
}
```

Jig sigue funcionando igual: su puente guarda el JSON y después muestra tu statusline.

**Volver atrás:** `cp ~/.claude/statusline-command.sh.bak ~/.claude/statusline-command.sh`.

## Ordenar lo que se repite (opcional, según el informe de mods)

El contexto hoy aparece en hasta cuatro lugares y los límites en uno solo. Con la statusline v2:

- **Flightdeck:** dejalo (es el mejor para ver subagentes), pero con `statusLine: false` en su config para que
  no repita el contexto.
- **replay-theater:** apagable; Jig ya muestra los diffs y `/diff` es nativo.
- **plan-limits:** sobra si usás esta statusline.
- **Notificación doble al terminar:** revisá si el `osascript` del hook Stop y `stop:desktop-notify` de ecc
  avisan los dos.
- En `~/.claude/plugins/cache` quedaron dos carpetas `temp_git_*` huérfanas.

Informe completo: `~/.claude/specs/ide-personal/research-2026-12-05/research-mods.md`.
