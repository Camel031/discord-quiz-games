// The host secret of a public room comes in the host link as #host=<secret>. The host may share
// this page's screen, so the shell takes the secret out of the address bar and keeps it in
// sessionStorage (this tab only) under a key naming the room, where a reload finds it again.
// storage is window.sessionStorage, or null when the browser does not allow it.

export const hostSecretKey = (code) => `quiz-host-secret:${code}`;

/** The host secret for the room, or null for a viewer. Moves a #host= fragment into storage. */
export function takeHostSecret(code, { location, history, storage }) {
  const fromLink = new URLSearchParams(location.hash.slice(1)).get('host');
  if (fromLink) {
    if (storage) {
      try {
        storage.setItem(hostSecretKey(code), fromLink);
      } catch (err) {
        console.error('[shell] cannot keep the host secret for a reload', err);
      }
    }
    history.replaceState(history.state, '', `${location.pathname}${location.search}`);
    return fromLink;
  }
  if (!storage) return null;
  try {
    return storage.getItem(hostSecretKey(code));
  } catch (err) {
    console.error('[shell] cannot read the stored host secret', err);
    return null;
  }
}

/** Drop the stored secret, after the room refused it (close 4003). */
export function forgetHostSecret(code, storage) {
  if (!storage) return;
  try {
    storage.removeItem(hostSecretKey(code));
  } catch (err) {
    console.error('[shell] cannot remove the stored host secret', err);
  }
}
