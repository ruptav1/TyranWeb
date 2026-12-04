// Window-wide state shared by shell modules.
export const S = {
  winId: 0,
  private: false,
  settings: null,
  shortcuts: null,
  engines: null,
  partition: null, // (the profile in use: its sign-ins and site data)
  bookmarks: { folders: [], items: [] },
  downloads: new Map(),
  window: { maximized: false, fullscreen: false, focused: true },
  zen: false,
  otherAudio: false, // something else makes sound (main/othersound.js)
  musicStopped: false, // ...and so the wallpaper's music stopped, until it is turned on again (sidebar.js)
  musicMeant: false, // the wallpaper has music and its sound is on (sidebar.js)
};
