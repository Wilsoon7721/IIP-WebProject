import BackgroundTasks from '@/components/BackgroundTasks';
import Clickstream from '@/components/Clickstream';
import Sidebar from '@/components/Sidebar';
import { getCurrentUser } from '@/lib/auth';
import { getUser } from '@/lib/permissions';
import { Poppins } from 'next/font/google';
import { Suspense } from 'react';
import './globals.css';

const SessionSidebar = async () => {
  const [user, access] = await Promise.all([getCurrentUser(), getUser()]);
  return <Sidebar user={user} permissions={access?.permissions ?? []} />;
};

const poppins = Poppins({
  variable: '--font-poppins',
  subsets: ['latin'],
  weight: ['300', '400', '500', '600', '700']
});

export const metadata = {
  title: { default: 'Operations & Compliance Resolution Portal | OVOL SG', template: '%s | Operations & Compliance Resolution Portal | OVOL SG' },
  description: 'Internal operations portal for OVOL Singapore.'
};

const RootLayout = ({ children }) => {
  return (
    <html lang='en' className={`${poppins.variable} h-full antialiased`}>
      <body className={`${poppins.className} group/body min-h-full flex flex-col bg-background text-foreground`}>
        <Suspense>
          <Clickstream />
        </Suspense>
        <div className='contents group-has-[[data-standalone]]/body:hidden'>
          <Suspense fallback={<Sidebar pending />}>
            <SessionSidebar />
          </Suspense>
        </div>
        <main className='flex flex-1 flex-col lg:pl-64 has-[[data-standalone]]:lg:pl-0'>
          <Suspense>
            <BackgroundTasks />
          </Suspense>
          <div className='flex w-full flex-1 flex-col px-4 py-6 sm:px-6 lg:px-8 lg:py-10 2xl:px-12 has-[[data-standalone]]:p-0'>{children}</div>
        </main>
      </body>
    </html>
  );
};

export default RootLayout;
