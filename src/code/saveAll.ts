import { errorText, readFile, writeFile } from "../api";
import { basename } from "../lib/paths";
import { useJig } from "../store";
import { toast } from "../ui/toast";
import { useDrafts, type Draft } from "./drafts";

/** Guarda un borrador. Si el disco cambió desde que empezaste a editar no lo pisa: error. */
async function saveDraft(path: string, draft: Draft): Promise<void> {
  if ((await readFile(path)) !== draft.base) throw new Error("cambió en el disco: abrilo para elegir qué versión queda");
  await writeFile(path, draft.text);
  // Si seguiste escribiendo mientras se guardaba, lo nuevo sigue sin guardar.
  const { drafts, setDraft } = useDrafts.getState();
  if (drafts[path] === draft) setDraft(path, null);
}

/** Guarda los cambios sin guardar de todos los proyectos y dice cuáles no se pudieron. */
export async function saveAllDrafts(): Promise<void> {
  const entries = Object.entries(useDrafts.getState().drafts);
  const results = await Promise.allSettled(entries.map(([path, draft]) => saveDraft(path, draft)));
  const saved = entries.filter((_, i) => results[i].status === "fulfilled").map(([path]) => path);
  // Los editores abiertos se enteran por acá: releen el disco y quedan limpios.
  if (saved.length > 0) useJig.getState().pushFsChanges(saved);
  const failed = results.flatMap((r, i) =>
    r.status === "rejected" ? [`${basename(entries[i][0])}: ${errorText(r.reason)}`] : [],
  );
  if (failed.length > 0) {
    toast.error(failed.length === 1 ? "Un archivo quedó sin guardar" : `${failed.length} archivos quedaron sin guardar`, failed.join("\n"));
  } else {
    toast.ok(saved.length === 1 ? `${basename(saved[0])} guardado` : `${saved.length} archivos guardados`);
  }
}
