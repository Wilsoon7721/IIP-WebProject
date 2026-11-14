import { findSessionUserId, SESSION_COOKIE } from '@/lib/auth';
import { NextResponse } from 'next/server';

const PUBLIC = [/^\/login$/, /^\/invite\/[^/]+$/, /^\/api\/auth\//, /^\/api\/reports\/aws-events$/, /^\/api\/reports\/textract-events$/];

function isCrossOrigin(request) {
  const origin = request.headers.get('origin');
  if (!origin) return false;

  try {
    return new URL(origin).host !== request.headers.get('host');
  } catch {
    return true;
  }
}

/** Sends visitors without a valid session to /login or 401 for API */
export async function proxy(request) {
  const { pathname, search } = request.nextUrl;
  const isApi = pathname.startsWith('/api/');

  if (
    isApi
    && !['GET', 'HEAD', 'OPTIONS'].includes(request.method)
    && isCrossOrigin(request)
  )
    return Response.json(
      { error: 'Cross-origin request blocked' },
      { status: 403 }
    );

  const isPublic = PUBLIC.some((route) => route.test(pathname));
  if (pathname.startsWith('/invite/')) return NextResponse.next({ headers: { 'Referrer-Policy': 'no-referrer' } });
  if (isPublic && pathname !== '/login') return NextResponse.next();

  const userId = await findSessionUserId(request.cookies.get(SESSION_COOKIE)?.value);
  if (pathname === '/login')
    return userId ? NextResponse.redirect(new URL('/', request.url)) : NextResponse.next();
  if (userId) return NextResponse.next();
  if (isApi)
    return Response.json({ error: 'Authentication required' }, { status: 401 });

  const login = new URL('/login', request.url);
  if (pathname !== '/') login.searchParams.set('next', `${pathname}${search}`);

  return NextResponse.redirect(login);
}

export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico|.*\\.(?:png|jpg|jpeg|gif|svg|webp|ico)$).*)'
  ]
};
