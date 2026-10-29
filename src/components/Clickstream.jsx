'use client';

import { usePathname } from 'next/navigation';
import { useEffect } from 'react';

const UNTRACKED = /^\/(login|invite)(\/|$)/;
const CLICKABLE = 'a, button, summary, [role="button"], input[type="checkbox"], input[type="radio"]';
const queue = [];
const flows = [];
let timer = null;
let lastPageView = null;

let inflight = null;

const drain = async () => {
  while (queue.length) {
    const batch = queue.splice(0, 100);
    const sent = await fetch('/api/clickstream', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ events: batch }), keepalive: true }).then((response) => response.ok, () => false);
    if (!sent) return queue.unshift(...batch);
  }
};

/** Sends queued events now; calls share one in-flight drain so batches arrive in order */
export const flush = () => {
  clearTimeout(timer);
  timer = null;
  inflight ??= drain().finally(() => (inflight = null));
  return inflight;
};

export const track = (type, { target = null, metadata = null, flowId = flows.at(-1)?.id ?? null } = {}) => {
  if (UNTRACKED.test(window.location.pathname)) return;

  queue.push({ type, target, flowId, at: new Date().toISOString(), metadata: { path: window.location.pathname, ...metadata } });
  if (queue.length >= 50) flush();
  else timer ??= setTimeout(flush, 10000);
};

/** The open client flow, sent as X-Flow-ID so server flows can use the same ID */
export const currentFlowId = () => flows.at(-1)?.id ?? null;
export const openFlow = (type) => {
  const flow = { id: crypto.randomUUID(), status: 'abandoned' };
  flows.push(flow);
  track('FLOW_START', { metadata: { flow_type: type } });
  return flow.id;
};

export const settleFlow = (status) => {
  if (flows.length) flows.at(-1).status = status;
};

export const closeFlow = (id) => {
  const index = flows.findIndex((flow) => flow.id === id);
  if (index === -1) return;

  track('FLOW_END', { flowId: id, metadata: { status: flows[index].status } });
  flows.splice(index, 1);
};

// Records page views and clicks
const Clickstream = () => {
  const pathname = usePathname();

  useEffect(() => {
    // Strict Mode runs effects twice in development; a refresh keeps the same path
    if (pathname === lastPageView) return;

    lastPageView = pathname;
    track('PAGE_VIEW');
  }, [pathname]);

  useEffect(() => {
    const onClick = (event) => {
      const element = event.target.closest?.(CLICKABLE);
      if (!element) return;

      const tag = element.tagName.toLowerCase();
      const text = element.closest('[data-private]') ? '' : (tag === 'input' ? element.closest('label') : element)?.innerText;
      track('CLICK', {
        target: element.dataset.track ?? (text?.trim().replace(/\s+/g, ' ').slice(0, 100) || tag),
        metadata: { element: tag, ...(tag === 'a' && { href: element.getAttribute('href') }), ...(tag === 'input' && { checked: element.checked }) }
      });
    };
    const onHide = () => document.visibilityState === 'hidden' && flush();

    document.addEventListener('click', onClick, true);
    document.addEventListener('visibilitychange', onHide);
    return () => {
      document.removeEventListener('click', onClick, true);
      document.removeEventListener('visibilitychange', onHide);
    };
  }, []);

  return null;
};

export default Clickstream;
