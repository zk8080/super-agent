import React from 'react';

type Variant = 'num' | 'op' | 'fn' | 'eq';

type Props = {
  label: string;
  onClick: () => void;
  variant?: Variant;
  active?: boolean;
  wide?: boolean;
  ariaLabel?: string;
};

export function Button({
  label,
  onClick,
  variant = 'num',
  active = false,
  wide = false,
  ariaLabel,
}: Props) {
  return (
    <button
      type="button"
      className={`key key-${variant}${active ? ' is-active' : ''}${wide ? ' key-wide' : ''}`}
      onClick={onClick}
      aria-label={ariaLabel || label}
    >
      {label}
    </button>
  );
}
