import Sidebar from '@/components/Sidebar';
import { Poppins } from 'next/font/google';
import './globals.css';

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
      <body className={`${poppins.className} min-h-full flex flex-col`}>
        <Sidebar />
        <main className='flex flex-1 flex-col lg:pl-64'>
          <div className='mx-auto flex w-full max-w-6xl flex-1 flex-col px-4 py-6 sm:px-6 lg:px-8 lg:py-10'>{children}</div>
        </main>
      </body>
    </html>
  );
};

export default RootLayout;
