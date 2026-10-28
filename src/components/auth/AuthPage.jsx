const AuthPage = ({ children }) => (
  <div data-standalone className='grid min-h-dvh flex-1 lg:grid-cols-11'>
    <section className='relative overflow-hidden bg-brand-800 px-6 py-8 text-white sm:px-10 lg:col-span-5 lg:flex lg:flex-col lg:justify-between lg:px-14 lg:py-12'>
      <div className='relative my-auto max-w-lg'>
        <h1 className='text-2xl font-semibold leading-snug sm:text-3xl lg:text-4xl'>Operations & Compliance Resolution Portal</h1>
        <p className='mt-3 text-sm text-brand-100 sm:text-base'>
          A platform for OVOL Singapore's operations team used for reconciling supplier paperwork, generating reports, and keeping procurement records accurate.
        </p>
      </div>

      <p className='relative mt-8 hidden text-xs text-brand-200 lg:block'>For authorised personnel only. Access attempts are logged.</p>
    </section>

    <section className='flex items-center justify-center bg-white px-6 py-10 sm:px-10 lg:col-span-6'>
      <div className='w-full max-w-sm'>{children}</div>
    </section>
  </div>
);

export default AuthPage;
