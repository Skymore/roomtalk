import { createElement } from 'react';

// HeroUI can reference the field itself as well as its label. This can repeat
// the label or include prefilled textarea content in the computed name.
export function visibleFieldLabel(id: string, text: string) {
  return { label: createElement('span', { id, className: 'pointer-events-auto' }, text), 'aria-labelledby': id };
}

// Existing fields use this to suppress HeroUI's mirrored aria-label. Chromium
// can still name a self-referencing field twice, so prefer visibleFieldLabel.
export const HEROUI_VISIBLE_LABEL_ARIA_OVERRIDE = ' ';
