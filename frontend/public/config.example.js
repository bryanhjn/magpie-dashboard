// Copy this file to config.js and replace the placeholders.
// config.js is ignored by Git and must not contain committed secrets.
window.WATCH_CONFIG = {
  baseUrl: "auto",
  local: {
    baseUrl: "http://127.0.0.1:3480",
    token: "replace-with-your-watch-token",
  },
  remote: {
    baseUrl: "https://watch.example.com",
    token: "replace-with-your-watch-token",
  },
};
