import StatusPage from '@/components/StatusPage';
import { FileQuestion } from 'lucide-react';

export const metadata = { title: 'Page not found' };

const NotFound = () => <StatusPage code='404' icon={FileQuestion} title='You seem lost...' message="This page doesn't exist, or it may have been moved or deleted." />;

export default NotFound;
