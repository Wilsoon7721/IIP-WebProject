'use client';

import { useLayoutEffect, useRef, useState } from 'react';

const EDGE = 8;

const Tooltip = ({ text, side = 'top', children }) => {
  const anchor = useRef(null);
  const bubble = useRef(null);
  const [place, setPlace] = useState(null);

  const show = () => {
    const box = anchor.current.getBoundingClientRect();
    setPlace({ centre: box.left + box.width / 2, y: side === 'top' ? box.top - EDGE : box.bottom + EDGE, left: null });
  };
  const hide = () => setPlace(null);

  useLayoutEffect(() => {
    if (!place || place.left != null) return;

    const width = bubble.current.offsetWidth;
    setPlace({ ...place, left: Math.min(Math.max(place.centre - width / 2, EDGE), window.innerWidth - width - EDGE) });
  }, [place]);

  return (
    <span ref={anchor} onMouseEnter={show} onMouseLeave={hide} onFocus={show} onBlur={hide} className='inline-flex'>
      {children}
      {place && (
        <span
          ref={bubble}
          role='tooltip'
          style={{ left: place.left ?? 0, top: place.y, visibility: place.left == null ? 'hidden' : 'visible' }}
          className={`pointer-events-none fixed z-50 rounded-md bg-neutral-900 px-2.5 py-1.5 text-xs font-normal whitespace-nowrap text-white shadow-lg ${side === 'top' ? '-translate-y-full' : ''}`}>
          {text}
          <span style={{ left: place.centre - (place.left ?? 0) }} className={`absolute size-2 -translate-x-1/2 rotate-45 bg-neutral-900 ${side === 'top' ? '-bottom-1' : '-top-1'}`} />
        </span>
      )}
    </span>
  );
};

export default Tooltip;
