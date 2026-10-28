import StatusPage from '@/components/StatusPage';
import { LogIn } from 'lucide-react';

export const metadata = { title: 'Sign in required' };

const Unauthorized = () => <StatusPage code='401' icon={LogIn} title='Hold on!' message='You will need to sign in to access this page.' action={{ href: '/login', label: 'Sign In' }} />;

export default Unauthorized;
