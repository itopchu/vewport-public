import { Minus, Plus } from './icons';

interface QtyStepperProps {
  quantity: number;
  onChange: (next: number) => void;
  min?: number;
  label?: string;
}

/** A − [n] + touch stepper. At `min` (default 0) the minus removes the line. */
export function QtyStepper({
  quantity,
  onChange,
  min = 0,
  label = 'Quantity',
}: QtyStepperProps): JSX.Element {
  return (
    <div className="k-stepper" role="group" aria-label={label}>
      <button
        type="button"
        className="k-stepper-btn"
        aria-label="Decrease"
        onClick={() => onChange(Math.max(min, quantity - 1))}
      >
        <Minus />
      </button>
      <span className="k-stepper-n" aria-live="polite">
        {quantity}
      </span>
      <button
        type="button"
        className="k-stepper-btn"
        aria-label="Increase"
        onClick={() => onChange(quantity + 1)}
      >
        <Plus />
      </button>
    </div>
  );
}
