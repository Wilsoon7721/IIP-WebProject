import { Badge } from '@/components/DataTable';

export const ORDER_STATUSES = {
  EXCEPTIONS: ['Exceptions', 'danger'],
  AWAITING_SC: ['Awaiting SC', 'warning'],
  CLEARED: ['Cleared', 'brand'],
  SENT_TO_ERP: ['Sent to ERP', 'neutral']
};

const OrderStatus = ({ status }) => {
  const [label, tone] = ORDER_STATUSES[status] ?? [status, 'neutral'];
  return <Badge tone={tone}>{label}</Badge>;
};

export default OrderStatus;
