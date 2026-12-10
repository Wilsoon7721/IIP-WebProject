import { Badge } from '@/components/DataTable';
import { AppWindow, Eye, MousePointerClick } from 'lucide-react';

export const timeFormat = new Intl.DateTimeFormat('en-SG', { dateStyle: 'medium', timeStyle: 'medium', timeZone: 'Asia/Singapore' });

/** Time between two timestamps as "45s", "3m 12s" or "2h 5m" */
export const formatDuration = (from, to) => {
  const seconds = Math.max(0, Math.round((new Date(to) - new Date(from)) / 1000));
  if (seconds < 60) return `${seconds}s`;

  return seconds < 3600 ? `${Math.floor(seconds / 60)}m ${seconds % 60}s` : `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60)}m`;
};

/** `ROLE_CREATED` will read as "Role created" */
export const actionLabel = (action) => (action.charAt(0) + action.slice(1).toLowerCase().replaceAll('_', ' ')).replace(/\b(erp|aws|kms|gst|ocr)\b/gi, (word) => word.toUpperCase());

/** The actor's current name; a deleted user keeps their id, since audit rows don't follow user deletion */
export const ActorName = ({ name, id }) => {
  if (name) return name;

  return (
    <span className='text-neutral-400' title={id ?? undefined}>
      {id
        ? (
          <>
            Deleted user <code className='font-mono text-xs'>{id.slice(0, 8)}</code>
          </>
        )
        : 'Anonymous'}
    </span>
  );
};

export const OutcomeBadge = ({ outcome }) => {
  const tones = { success: 'brand', failure: 'warning', denied: 'danger' };
  return <Badge tone={tones[outcome]}>{outcome.charAt(0).toUpperCase() + outcome.slice(1)}</Badge>;
};

export const FlowStatusBadge = ({ status }) => {
  const tones = { open: 'neutral', succeeded: 'brand', failed: 'danger', abandoned: 'warning' };
  return <Badge tone={tones[status]}>{status.charAt(0).toUpperCase() + status.slice(1)}</Badge>;
};

/** One page view, click or dialog open/close in a timeline */
export const ClickRow = ({ click }) => {
  const kinds = {
    PAGE_VIEW: [Eye, `Viewed ${click.metadata?.path ?? 'a page'}`],
    CLICK: [MousePointerClick, `${typeof click.metadata?.checked === 'boolean' ? (click.metadata.checked ? 'Ticked' : 'Unticked') : 'Clicked'} "${click.target_element}"`],
    FLOW_START: [AppWindow, `Opened ${click.metadata?.flow_type ?? 'a dialog'}`],
    FLOW_END: [AppWindow, `Closed (${click.metadata?.status ?? 'unknown'})`]
  };
  const [Icon, text] = kinds[click.event_type] ?? [MousePointerClick, click.event_type];
  return (
    <div className='flex items-start gap-3 py-1.5 text-xs text-neutral-500'>
      <Icon className='mt-0.5 size-3.5 shrink-0 text-neutral-400' />
      <span className='min-w-0 flex-1 break-words'>
        {text}
        {click.event_type === 'CLICK' && click.metadata?.path && <span className='text-neutral-400'>{` on ${click.metadata.path}`}</span>}
      </span>
      <time className='shrink-0 tabular-nums'>{timeFormat.format(click.timestamp)}</time>
    </div>
  );
};
