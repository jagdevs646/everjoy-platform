import { useLayoutEffect, type RefObject } from 'react';

// In-memory positions only. Never persist route parameters, account details or table data.
const positions = new Map<string, [number, number]>();
export function clearPositions() { positions.clear(); }

export function usePosition(page: string, box?: RefObject<HTMLElement|null>) {
  useLayoutEffect(() => {
    const node = box?.current;
    if (box && !node) return;
    const target = node ?? window;
    const key = JSON.stringify([location.pathname, location.hash.split('?')[0], page]);
    const [x,y] = positions.get(key) ?? [0,0];
    const remember = () => {
      positions.delete(key);
      if (positions.size >= 80) positions.delete(positions.keys().next().value!);
      positions.set(key, node ? [node.scrollLeft,node.scrollTop] : [window.scrollX,window.scrollY]);
    };
    // Returning to a list may require waiting for its API response and layout.
    const observer = new ResizeObserver(restore);
    function restore() {
      target.scrollTo(x,y);
      if ((node ? node.scrollTop : window.scrollY) >= y-1 &&
          (node ? node.scrollLeft : window.scrollX) >= x-1) observer.disconnect();
    }
    const stop = () => observer.disconnect();
    observer.observe(node?.querySelector('table') ?? node ?? document.body);
    restore();
    const timer = setTimeout(stop, 8000);
    target.addEventListener('scroll', remember, {passive:true});
    for (const event of ['wheel','touchstart','pointerdown','keydown']) target.addEventListener(event,stop);
    return () => {
      clearTimeout(timer);
      stop();
      target.removeEventListener('scroll', remember);
      for (const event of ['wheel','touchstart','pointerdown','keydown']) target.removeEventListener(event,stop);
    };
  }, [page,box]);
}
