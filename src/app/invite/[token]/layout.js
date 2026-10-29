// The invite token is in the URL, so never send it to other sites as a referrer
export const metadata = { referrer: 'no-referrer' };

const InviteLayout = ({ children }) => children;

export default InviteLayout;
