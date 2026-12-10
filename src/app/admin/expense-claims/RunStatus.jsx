import { Badge } from '@/components/DataTable';

export const RUN_STATUSES = {
  NEEDS_REVIEW: ['Needs review', 'danger'],
  READING: ['Reading', 'warning'],
  CLEARED: ['Cleared', 'brand'],
  CLOSED: ['Closed', 'neutral']
};

export const ROUTES = {
  pdf_text: ['PDF text', 'brand', 'Read from the PDF text layer, free'],
  textract: ['Textract', 'warning', 'Read with Textract AnalyzeExpense, paid']
};

const RunStatus = ({ status }) => {
  const [label, tone] = RUN_STATUSES[status] ?? [status, 'neutral'];
  return <Badge tone={tone}>{label}</Badge>;
};

export default RunStatus;
