import { errorText, readFile } from "../api";

/** Lo que dice macOS cuando el archivo no está. */
const MISSING = /No such file|os error 2\b/i;

/**
 * El archivo en disco, o `null` si no existe. Cualquier otro error (binario, más de 1 MB, sin
 * permiso) se propaga: tomarlo por borrado invitaba a "volver a crearlo" y pisar el de verdad.
 */
export async function readDisk(path: string): Promise<string | null> {
  try {
    return await readFile(path);
  } catch (e) {
    if (MISSING.test(errorText(e))) return null;
    throw e;
  }
}
