import { useEffect, useRef, useState } from 'react';
import { Check, ChevronUp } from 'lucide-react';
import type { ModelChoice } from '@/utils/aiModelChoice';
import styles from './ModelChip.module.css';

interface ModelChipProps {
  choice: ModelChoice;
  /** Writes a setting (the choice's modelKey / effortKey). */
  onChange: (key: string, value: string) => void;
  /** Called after a pick so typing can carry on in the composer. */
  onDone?: () => void;
}

/**
 * The composer's model chip: what will answer ("Sonnet 4.6 · High") and, on
 * click, a menu to change either without opening Settings. The menu opens
 * upward because the composer sits at the bottom of the window.
 */
export function ModelChip({ choice, onChange, onDone }: ModelChipProps) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); onDone?.(); }
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [open, onDone]);

  if (!choice.supported || !choice.modelLabel) return null;

  const pick = (key: string, value: string) => {
    onChange(key, value);
    setOpen(false);
    onDone?.();
  };

  const title = `Model: ${choice.modelLabel}${choice.effortLabel ? ` · Effort: ${choice.effortLabel}` : ''} (click to change)`;

  return (
    <div ref={ref} className={styles.wrap}>
      <button
        type="button"
        className={`${styles.chip} ${open ? styles.chipOpen : ''}`}
        onClick={() => setOpen(v => !v)}
        title={title}
        aria-haspopup="menu"
        aria-expanded={open}
        data-model-chip
      >
        <span className={styles.model}>{choice.modelLabel}</span>
        {choice.effortLabel && (
          <>
            <span className={styles.sep} aria-hidden="true">·</span>
            <span className={styles.effort} data-effort>{choice.effortLabel}</span>
          </>
        )}
        <ChevronUp size={10} className={styles.chev} />
      </button>
      {open && (
        <div className={styles.menu} role="menu">
          <Section label="Model" options={choice.models} value={choice.model} onPick={v => pick(choice.modelKey, v)} />
          {choice.efforts.length > 0 && (
            <Section label="Effort" options={choice.efforts} value={choice.effort} onPick={v => pick(choice.effortKey, v)} />
          )}
        </div>
      )}
    </div>
  );
}

function Section({ label, options, value, onPick }: {
  label: string;
  options: { value: string; label: string }[];
  value: string;
  onPick: (value: string) => void;
}) {
  return (
    <div className={styles.section} data-section={label.toLowerCase()}>
      <div className={styles.sectionLabel}>{label}</div>
      {options.map(o => (
        <button
          key={o.value || '__default'}
          type="button"
          role="menuitemradio"
          aria-checked={o.value === value}
          className={`${styles.option} ${o.value === value ? styles.optionActive : ''}`}
          onClick={() => onPick(o.value)}
        >
          <span className={styles.check}>{o.value === value && <Check size={11} />}</span>
          {o.label}
        </button>
      ))}
    </div>
  );
}
