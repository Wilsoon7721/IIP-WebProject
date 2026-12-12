# Plan 05: Error handling and recovery

Shipped with PR #31, as seven commits after the claims work.

## Goal

Make every failure path show what went wrong and how to recover, instead of crashing the app or failing silently. Where trying again makes sense, give a retry button.

## Survey

The assistant read the bundled Next.js 16.4 docs (`01-getting-started/10-error-handling.md` and the `error.js` file convention) before changing anything. In this version an error boundary receives `retry()`, which fetches and renders the segment again, as well as `reset()`. The app had no `error.js` or `global-error.js` at all, so a failed database query on any page replaced the whole screen with Next's default error page.

Error boundaries don't catch errors in event handlers or async code. So the second half of the survey went through every client `fetch` in both sections and the shared components, looking for failures that were swallowed or shown as the wrong message.

## Decisions

1. **One shared fallback**, `src/components/ErrorState.jsx`: an icon, title, message, a **Try again** button that calls `retry()`, a way back, and the error's reference digest so it can be matched to the server logs. It's a client component, and the error is logged to the console.
2. **Boundaries at three levels:**
   - `src/app/error.js` covers any page and keeps the sidebar.
   - `exception-reports/error.js` and `expense-claims/error.js` link back to their section's list.
   - `src/app/global-error.js` replaces the root layout if the layout itself fails, so it brings its own `<html>`, `<body>` and global styles.
3. **API routes didn't need changing.** Unexpected errors already came back as 500s, and every client caller turned those into a readable message.

## Steps

| Commit                                                                          | Change                                                                                                                                                                               |
| ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `feat: error screens with a retry when a page fails to load`                    | `ErrorState` and the four boundaries.                                                                                                                                                |
| `fix(reports): offer a retry when a document can't be drawn`                    | The side-by-side page offered only "open the file". It now has Try again as well.                                                                                                    |
| `fix(claims): offer a retry when a receipt preview can't be shown`              | The receipt viewer, the same way.                                                                                                                                                    |
| `fix: say when background tasks can't reach the server`                         | The task bar polled silently through an outage. After 3 misses in a row (about 12 seconds) it says it can't reach the server and is still trying, and the message clears on success. |
| `fix(auth): tell an unreachable invite apart from an invalid one, with a retry` | A network error used to show "This invite link can't be used", which sent people to an administrator for nothing.                                                                    |
| `fix: show when signing out fails`                                              | A failed sign-out just re-enabled the button. It now says so.                                                                                                                        |
| `style: shorten the section error messages`                                     | Copy edits.                                                                                                                                                                          |

## Verification

- A temporary page that always throws was added and loaded in the browser. The error screen appeared with the sidebar still in place, and clicking Try again fetched the page again (a new reference digest appeared). The temporary page was removed afterwards.
- `wlint --check` and `next build`.
- The client-side changes passed the build but weren't each clicked through, since some screens need a signed-in session.
