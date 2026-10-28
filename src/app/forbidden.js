import StatusPage from '@/components/StatusPage';
import { XCircle } from 'lucide-react';

export const metadata = { title: 'Access denied' };

const Forbidden = () => <StatusPage code='403' icon={XCircle} title='Access Denied' message='You do not have the permission this page needs. Contact an administrator if you think you should have it.' />;

export default Forbidden;
