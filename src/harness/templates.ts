/** Plantillas de tareas para el día a día: un clic llena el pedido. */
export interface Template {
  id: string;
  label: string;
  title: string;
  prompt: string;
  mode: "edit" | "plan";
  model: "haiku" | "sonnet" | "opus";
}

export const TEMPLATES: Template[] = [
  {
    id: "fix-tests",
    label: "Arreglar tests",
    title: "Arreglar los tests que fallan",
    prompt:
      "Corré la suite de tests del proyecto. Si algo falla, encontrá la causa y arreglala con el cambio más chico posible (en el código, no en el test, salvo que el test esté mal). Volvé a correr los tests hasta que pasen.",
    mode: "edit",
    model: "sonnet",
  },
  {
    id: "add-tests",
    label: "Escribir tests",
    title: "Tests para lo que cambió",
    prompt:
      "Mirá qué cambió respecto de main (git diff main...HEAD y los cambios sin commitear) y escribí tests que cubran ese comportamiento: casos normales, bordes y errores. Seguí el estilo de tests que ya usa el proyecto y corrélos.",
    mode: "edit",
    model: "sonnet",
  },
  {
    id: "review",
    label: "Revisar cambios",
    title: "Revisión de los cambios",
    prompt:
      "Revisá los cambios sin commitear y los de esta rama contra main. Buscá bugs, casos borde, problemas de seguridad y código que sobra. Para cada hallazgo: archivo:línea, qué pasa, escenario que lo dispara y la corrección mínima.",
    mode: "plan",
    model: "opus",
  },
  {
    id: "explain",
    label: "Explicar",
    title: "Explicar cómo funciona…",
    prompt: "Explicame cómo funciona … en este proyecto: el flujo de punta a punta, los archivos clave (archivo:línea) y lo que conviene saber antes de tocarlo.",
    mode: "plan",
    model: "sonnet",
  },
  {
    id: "deps",
    label: "Actualizar dependencias",
    title: "Actualizar dependencias (parches y menores)",
    prompt:
      "Actualizá las dependencias a sus versiones de parche y menores (no las mayores). Después corré build y tests y arreglá lo que se rompa. Listá al final qué actualizaste y qué mayores quedaron pendientes.",
    mode: "edit",
    model: "sonnet",
  },
  {
    id: "lint",
    label: "Limpiar lint",
    title: "Arreglar lint y tipos",
    prompt: "Corré el linter y el chequeo de tipos del proyecto y arreglá todos los errores sin cambiar comportamiento. Volvé a correrlos hasta que pasen limpios.",
    mode: "edit",
    model: "haiku",
  },
];
