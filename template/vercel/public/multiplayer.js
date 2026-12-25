import {defineGame} from "./p2p-engine/index.js";

// Read by the page and by api/pair.js.
export const multiplayer=defineGame({
  name:"my-game",          // lowercase letters, digits and dashes. Choose it once: changing it forgets paired devices
  version:1,               // raise it when an older page can't understand a newer one
  endpoint:"/api/pair"     // the full address instead, if the page is on another site than this server
});
