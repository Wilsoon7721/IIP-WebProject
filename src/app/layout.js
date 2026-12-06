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

const SessionTasks = async () => {
  const access = await getUser();
  return <BackgroundTasks userId={access?.id ?? null} />;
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
  const isStaging = process.env.PROJECT_ENV === 'staging';

  return (
    <html lang='en' className={`${poppins.variable} h-full antialiased`}>
      <body className={`${poppins.className} group/body min-h-full flex flex-col bg-background text-foreground ${isStaging ? 'pb-8' : ''}`}>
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
            <SessionTasks />
          </Suspense>
          <div className='flex w-full flex-1 flex-col px-4 py-6 sm:px-6 lg:px-8 lg:py-10 2xl:px-12 has-[[data-standalone]]:p-0'>{children}</div>
        </main>
        {isStaging && (
          <div role='status' className='fixed inset-x-0 bottom-0 z-50 flex h-8 items-center justify-center border-t border-amber-300 bg-amber-100 px-4 text-xs font-medium text-amber-900'>
            <span>
              This is a staging environment. Version: {process.env.GIT_COMMIT_SHA
                ? (
                  <a href={`https://github.com/Wilsoon7721/IIP-WebProject/commit/${process.env.GIT_COMMIT_SHA}`} target='_blank' rel='noopener noreferrer' className='cursor-pointer font-mono underline underline-offset-2 hover:text-amber-700'>
                    {process.env.GIT_COMMIT_SHA.slice(0, 7)}
                  </a>
                )
                : (
                  'unknown'
                )} on {process.env.GIT_COMMIT_REF || 'unknown'}, authored by {process.env.GIT_COMMIT_AUTHOR || 'unknown'}.
            </span>
          </div>
        )}
      </body>
    </html>
  );
};

export default RootLayout;
