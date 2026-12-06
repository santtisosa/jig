import { Minus, Plus } from "lucide-react";

import { clamp, LIMITS } from "../store";

interface StepperProps {
  label: string;
  value: number;
  onChange: (v: number) => void;
  step?: number;
  range?: readonly [number, number];
  format?: (v: number) => string;
}

export function Stepper({ label, value, onChange, step = 1, range = LIMITS.fontSize, format = (v) => `${v} px` }: StepperProps) {
  // Redondeo: 1.25 + 0.05 no debe quedar en 1.3000000000000003.
  const set = (v: number) => onChange(Math.round(clamp(v, range) * 100) / 100);
  return (
    <div className="stepper" role="group" aria-label={label}>
      <button type="button" aria-label={`Bajar ${label}`} onClick={() => set(value - step)} disabled={value <= range[0]}>
        <Minus size={13} strokeWidth={2} aria-hidden />
      </button>
      <span className="stepper-value tabular" aria-live="polite">
        {format(value)}
      </span>
      <button type="button" aria-label={`Subir ${label}`} onClick={() => set(value + step)} disabled={value >= range[1]}>
        <Plus size={13} strokeWidth={2} aria-hidden />
      </button>
    </div>
  );
}

/** Muestra de la terminal con el formato elegido, antes de mirarla de verdad. */
/** Flechas dentro de un grupo de radios: mueven la selección (patrón ARIA radiogroup). */
export function radioKeys<T>(options: readonly T[], value: T, onChange: (v: T) => void) {
  return (e: React.KeyboardEvent<HTMLElement>) => {
    const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const next = options[(options.indexOf(value) + step + options.length) % options.length];
    onChange(next);
    // El foco sigue a la opción elegida.
    requestAnimationFrame(() =>
      (e.currentTarget.querySelector('[aria-checked="true"]') as HTMLElement | null)?.focus(),
    );
  };
}

export function ChoiceGroup<T extends string>({ label, value, options, onChange }: {
  label: string;
  value: T;
  options: Array<[T, string]>;
  onChange: (v: T) => void;
}) {
  return (
    <div
      className="segmented"
      role="radiogroup"
      aria-label={label}
      onKeyDown={radioKeys(options.map(([id]) => id), value, onChange)}
    >
      {options.map(([id, text]) => (
        <button
          key={id}
          type="button"
          role="radio"
          aria-checked={value === id}
          tabIndex={value === id ? 0 : -1}
          className={value === id ? "is-on" : ""}
          onClick={() => onChange(id)}
        >
          {text}
        </button>
      ))}
    </div>
  );
}

export function Toggle({ label, isOn, onChange }: { label: string; isOn: boolean; onChange: (v: boolean) => void }) {
  return (
    <button type="button" role="switch" aria-checked={isOn} aria-label={label} className="toggle" onClick={() => onChange(!isOn)}>
      <span className="toggle-thumb" />
    </button>
  );
}

export function SettingRow({ title, help, children }: { title: string; help?: string; children: React.ReactNode }) {
  return (
    <div className="setting-row">
      <div className="setting-text">
        <span className="setting-title">{title}</span>
        {help && <span className="setting-help">{help}</span>}
      </div>
      <div className="setting-control">{children}</div>
    </div>
  );
}

