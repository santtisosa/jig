import type { Project } from "../api";
import { isBlocked, useAgentStates } from "../agentState";
import { StateGlyph } from "../ui/StateGlyph";

/** Grupo plegado con alguien frenado adentro: su glifo sube al título para que no se pierda. */
export function GroupAlarm({ members }: { members: Project[] }) {
  const stateOf = useAgentStates();
  const state = members.map((p) => stateOf(p.name)).find(isBlocked);
  return state ? <StateGlyph state={state} /> : null;
}
