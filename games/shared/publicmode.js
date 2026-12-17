// Whether a page belongs to the public site or to the single-machine mode, and what it says when
// loading fails. Viewers of the public site have no bot to check, so they only get told to reload.

export const PUBLIC_PATH = /^\/r\/([a-z0-9]{10})\/?$/;
export const PUBLIC_LOAD_ERROR = '載入失敗，請稍後重新整理頁面。';
export const LOCAL_HOSTS = ['127.0.0.1', 'localhost', '[::1]'];

const inRoom = (win) => PUBLIC_PATH.test(win.location.pathname);

// A game page in a public room has its own path; the room is in the path of the shell that frames
// it. A page without a frame is its own parent.
function parentInRoom(win) {
  try {
    return inRoom(win.parent);
  } catch {
    return false; // a page of another origin, so not the shell
  }
}

/** True in a public room, and on any host that is not this machine. */
export function isPublicSite(win = window) {
  return inRoom(win) || parentInRoom(win) || !LOCAL_HOSTS.includes(win.location.hostname);
}

/** What a game page shows when its data cannot be loaded. */
export function loadErrorText(err, win = window) {
  if (isPublicSite(win)) return PUBLIC_LOAD_ERROR;
  return `載入失敗：${err.message}。請確認 bot 正在執行，並透過 http://127.0.0.1:8766/ 開啟這個頁面。`;
}
