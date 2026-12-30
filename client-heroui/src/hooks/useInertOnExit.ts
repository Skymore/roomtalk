import {useLayoutEffect, useRef} from 'react';

// HeroUI keeps the last controls mounted during the closing animation.
// Make them unfocusable and unclickable as soon as the dialog closes.
export function useInertOnExit(open: boolean) {
  const ref = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (ref.current) ref.current.inert = !open;
  }, [open]);
  return ref;
}
