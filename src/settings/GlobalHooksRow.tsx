import { useCallback, useEffect, useState } from "react";

import { errorText, globalHooksInstall, globalHooksStatus, globalHooksUninstall } from "../api";
import { useJig } from "../store";
import { toast } from "../ui/toast";
import { SettingRow, Toggle } from "./controls";
import { GlobalHooksDialog } from "./GlobalHooksDialog";

const HELP =
  "Los Claude que herdr restaura al reiniciar, o que escribís a mano, arrancan sin los hooks de Jig y se ven «Sin señal». Con esto, Jig agrega sus hooks a tu ~/.claude/settings.json (solo actúan dentro de Jig).";
const HELP_NO_BRIDGE = "Necesita el «Puente con Claude» prendido.";

/** Ajustes → Claude Code: instalar o sacar los hooks globales de Jig (global_hooks.rs). */
export function GlobalHooksRow() {
  const isBridgeOn = useJig((s) => s.prefs.claudeBridge);
  // null = todavía no se leyó el archivo.
  const [isOn, setIsOn] = useState<boolean | null>(null);
  const [isAsking, setIsAsking] = useState(false);
  const [isBusy, setIsBusy] = useState(false);

  useEffect(() => {
    globalHooksStatus()
      .then(setIsOn)
      .catch((e: unknown) => {
        setIsOn(false);
        toast.error("No pude leer tu settings.json", errorText(e));
      });
  }, []);

  const install = useCallback(() => {
    setIsBusy(true);
    globalHooksInstall()
      .then(() => {
        setIsOn(true);
        setIsAsking(false);
      })
      .catch((e: unknown) => toast.error("No pude instalar los hooks", errorText(e)))
      .finally(() => setIsBusy(false));
  }, []);

  const uninstall = useCallback(() => {
    globalHooksUninstall()
      .then(() => setIsOn(false))
      .catch((e: unknown) => toast.error("No pude sacar los hooks", errorText(e)));
  }, []);

  const cancel = useCallback(() => setIsAsking(false), []);

  return (
    <SettingRow title="Avisos de cualquier Claude" help={isBridgeOn ? HELP : `${HELP} ${HELP_NO_BRIDGE}`}>
      {/* Sin puente no se instala, pero si ya estaban se pueden sacar. */}
      {isOn !== null && (isBridgeOn || isOn) && (
        <Toggle label="Avisos de cualquier Claude" isOn={isOn} onChange={(v) => (v ? setIsAsking(true) : uninstall())} />
      )}
      {isAsking && <GlobalHooksDialog isBusy={isBusy} onConfirm={install} onCancel={cancel} />}
    </SettingRow>
  );
}
