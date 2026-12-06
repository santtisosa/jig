#!/bin/sh
# statusline v2: 2 filas. 1 jq + 1 git por render.
input=$(cat)
eval "$(printf '%s' "$input" | jq -r '
  def n: . // "" ;
  @sh "DIR=\(.workspace.current_dir // .cwd | n)",
  @sh "MODEL=\(.model.display_name | n)",
  @sh "EFFORT=\(.effort.level | n)",
  @sh "CTX=\(.context_window.used_percentage // "" | tostring)",
  @sh "CTXTOK=\((.context_window.total_input_tokens // 0) | tostring)",
  @sh "CTXMAX=\((.context_window.context_window_size // 0) | tostring)",
  @sh "COST=\(.cost.total_cost_usd // "" | tostring)",
  @sh "DUR=\((.cost.total_duration_ms // 0) | tostring)",
  @sh "H5=\(.rate_limits.five_hour.used_percentage // "" | tostring)",
  @sh "H5R=\(.rate_limits.five_hour.resets_at // "" | tostring)",
  @sh "D7=\(.rate_limits.seven_day.used_percentage // "" | tostring)",
  @sh "D7R=\(.rate_limits.seven_day.resets_at // "" | tostring)",
  @sh "PRN=\(.pr.number // "" | tostring)",
  @sh "PRS=\(.pr.review_state | n)",
  @sh "WT=\(.worktree.name // .workspace.git_worktree | n)",
  @sh "WARM=\(.prompt_cache.warm // "" | tostring)",
  @sh "HIT=\(.prompt_cache.hit_ratio // "" | tostring)"
' 2>/dev/null)"
[ -z "$DIR" ] && DIR=$PWD
R='\033[0m'; D='\033[2m'; C='\033[36m'; Y='\033[33m'; M='\033[35m'; G='\033[32m'; E='\033[31m'
S=" ${D}·${R} "
NOW=$(date +%s)
bar() { awk -v p="$1" -v w="$2" 'BEGIN{f=int(p/100*w+.5); if(f>w)f=w; b="";
    for(i=0;i<w;i++) b=b (i<f?"▰":"▱");
    c=(p>=90?"31":(p>=70?"33":"32")); printf "\033[%sm%s\033[0m %d%%", c, b, p}'; }
left() { s=$(( $1 - NOW )); [ "$s" -lt 0 ] && s=0
  if [ "$s" -ge 86400 ]; then printf '%dd%dh' $((s/86400)) $((s%86400/3600))
  else printf '%dh%02dm' $((s/3600)) $((s%3600/60)); fi; }
L1="${C}$(basename "$DIR")${R}"
GS=$(git --no-optional-locks -C "$DIR" status --porcelain=v2 --branch 2>/dev/null)
if [ -n "$GS" ]; then
  BR=$(printf '%s\n' "$GS" | sed -n 's/^# branch.head //p')
  AB=$(printf '%s\n' "$GS" | sed -n 's/^# branch.ab +\([0-9]*\) -\([0-9]*\)/\1 \2/p')
  DIRTY=$(printf '%s\n' "$GS" | grep -vc '^#')
  L1="$L1$S${Y}${BR}${R}"
  [ "$DIRTY" -gt 0 ] && L1="$L1 ${E}±${DIRTY}${R}"
  set -- $AB; [ "${1:-0}" -gt 0 ] && L1="$L1 ${D}↑$1${R}"; [ "${2:-0}" -gt 0 ] && L1="$L1 ${D}↓$2${R}"
fi
[ -n "$WT" ] && L1="$L1$S${D}wt${R} $WT"
if [ -n "$PRN" ]; then
  case "$PRS" in approved) PC=$G;; changes_requested) PC=$E;; *) PC=$D;; esac
  L1="$L1$S${PC}PR #$PRN${PRS:+ $PRS}${R}"
fi
[ -n "$MODEL" ] && L1="$L1$S${M}${MODEL}${R}${EFFORT:+ ${D}$EFFORT${R}}"
L2=""
[ -n "$CTX" ] && L2="${D}ctx${R} $(bar "$CTX" 8) ${D}$((CTXTOK/1000))k/$((CTXMAX/1000))k${R}"
[ -n "$H5" ] && L2="$L2$S${D}5h${R} $(bar "$H5" 5)${H5R:+ ${D}↻$(left "$H5R")${R}}"
[ -n "$D7" ] && L2="$L2$S${D}7d${R} $(bar "$D7" 5)${D7R:+ ${D}↻$(left "$D7R")${R}}"
[ -n "$COST" ] && L2="$L2$S${G}$(printf '$%.2f' "$COST")${R} ${D}$((DUR/60000))m${R}"
[ "$WARM" = true ] && L2="$L2$S${G}●${R} ${D}cache $(awk -v h="$HIT" 'BEGIN{printf "%d%%", h*100}')${R}"
[ "$WARM" = false ] && L2="$L2$S${D}○ cache frío${R}"
printf '%b\n' "$L1"
[ -z "$L2" ] || printf '%b\n' "$L2"
exit 0
