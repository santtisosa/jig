import type { Project } from "../api";
import { isHooked, useAgent } from "../agent";
import { isBlocked, STATE_LABEL, useAgentState } from "../agentState";
import { describeActivity, elapsed, idleWorkLabel, needText } from "../lib/activity";
import { useNow } from "../lib/time";
import { StateGlyph } from "../ui/StateGlyph";

/** En qué está el agente del proyecto que estás mirando: qué hace, qué pide o por qué falló. */
export function HeaderState({ project }: { project: Project }) {
  const { name } = project;
  const state = useAgentState(name);
  const reason = useAgent((s) => s.reason[name]);
  const failure = useAgent((s) => s.failure[name]);
  const activity = useAgent((s) => s.activity[name]);
  const turnStart = useAgent((s) => s.turnStart[name]);
  const now = useNow();
  const label = STATE_LABEL[state];
  const working = activity ? describeActivity(activity) : idleWorkLabel(isHooked(name));
  const text = isBlocked(state) ? needText(reason) : state === "failed" ? failure : state === "working" ? working : label;
  return (
    // Ocupa el espacio libre del encabezado: sin el atributo en cada parte no se arrastra la ventana.
    <span className={`header-state mono is-${state}`} title={text === label ? label : `${label} · ${text}`} data-tauri-drag-region>
      {state !== "idle" && state !== "closed" && <StateGlyph state={state} />}
      <span className="truncate" data-tauri-drag-region>
        {text}
      </span>
      {state === "working" && turnStart && (
        <span className="header-elapsed tabular" data-tauri-drag-region>
          {elapsed(turnStart, now)}
        </span>
      )}
    </span>
  );
}
