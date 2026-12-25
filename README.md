# p2p-engine

The connection between two players of a browser game. One player reads out an eight-letter code, the other types it in, and
their browsers talk to each other over WebRTC. It is plain JavaScript modules with no dependencies and no build step.

What it does:

- **Pairing.** A code lasts ten minutes and works once. A small server of yours swaps the two browsers' connection details,
  and never sees the game.
- **Two channels.** One is ordered and reliable, for the rules of the game. The other is fast and may lose messages, for
  movement.
- **Finding each other again.** Two devices that have played together can reconnect after a reload or a dropped
  connection, without a code. Each proves who it is with a key that stays in its browser.
- **Shared state.** Only what changed is sent, and a copy that has gone wrong is found and repaired by its checksums.
- **Saving, and playing apart.** The game is saved on each device at every change and works offline. When the players meet
  again, their copies are brought together, by a rule of yours if both had played on.
- **Smooth movement.** The other player walks evenly even when packets come late, in bursts or not at all.

**If you are a coding agent, or have one, start with [AGENTS.md](AGENTS.md).** It covers adding this to a game, deciding how
two saves are joined, deploying to Vercel, and what that costs.

What it does not do: a room is for **two players**, a host and a guest. The host's browser holds the real copy of the game
and applies the rules. The engine draws nothing and has no opinion about your game.

## What you must supply

This repository holds no addresses, keys or accounts, and has no defaults for them. Configure these in your own game:

| What | Where | Without it |
| --- | --- | --- |
| The address of your pairing endpoint | `defineGame({endpoint})` | `defineGame` throws |
| A TURN relay | `issueRelay`, on the server | `turnIssuer` and `pairingHandler` throw |
| A store that all your server processes share | `store`, on the server | `pairingHandler` throws |

All play goes through the relay, so that players never learn each other's network address, unless you allow direct connections
past the relay limit. Any TURN provider will do. The pairing server is trusted when two players first meet: whoever runs it
could connect them to someone else. Later meetings are signed by the devices themselves.

## Set it up

Describe the game once, in a file that both the page and the server import.

```js
import {defineGame} from "./p2p-engine/index.js";

export const game=defineGame({
  name:"berries",              // names storage and channels, so don't change it later
  version:1,                   // raise it when an older page can't understand a newer one
  endpoint:"/pair",            // your own server
  large:{host:["welcome"]},    // message types that may be over 8 KB
  messages:{unreachable:"Couldn’t find your friend."}   // any sentence from src/messages.js
});
```

On the server, answer that endpoint. Keep the relay's address and token in the server's environment.

```js
import {pairingHandler,redisPairingStore,turnIssuer} from "p2p-engine/server";

export default pairingHandler({
  game,
  store:redisPairingStore(runRedisCommand,"berries:pair:"),   // or localPairingStore() for one process
  issueRelay:turnIssuer({url:process.env.RELAY_ISSUER_URL,token:process.env.RELAY_ISSUER_TOKEN}),
  clientAddress:req=>req.headers["x-real-ip"]                 // only if your own proxy sets it
});
```

`turnIssuer` suits a provider that answers a POST with `{iceServers}`. For any other, pass an async function that returns
fresh ICE servers with temporary credentials.

**For Vercel this is ready to use:** `node scripts/add-vercel.js <project>` adds the endpoint and its settings to a project,
new or existing. `node scripts/check-server.js <endpoint> <name>` then checks a server that is running.

Relayed data costs money past the provider's free amount, and anyone who finds the endpoint can use the relay. Give the server
a `budgetLeft` check, which shuts the relay off when the month's budget is spent. It also gives out access only when two
players have met, at most 20 times an hour and 100 times a day. Read "Limit what it can cost" in AGENTS.md.

On the page, write the rules of the game and open it.

```js
import {SharedSession,defineRules,mergeCount} from "./p2p-engine/index.js";

const rules=defineRules({
  initial:()=>({berries:0}),
  validate:({berries})=>Number.isSafeInteger(berries) && berries>=0,
  apply(state,command,player){if(command.pick)state.berries++;else return false;},
  reconcile:({base,host,guest})=>({berries:mergeCount(base?.berries,host.berries,guest.berries)})
});
const session=new SharedSession(game,secretKeptByThisBrowser,rules);
session.onChange=state=>draw(state);
await session.open();                    // the saved game, or a new one
await session.act({pick:true});          // alone or together
await session.invite();                  // host: session.link.ticket.code is the code
await session.join("ABCDWXYZ");          // guest
```

`src/shared-session.js` describes each rule and callback. `example/` is a whole game in which two people pick berries off one
field, together or apart: `rules.js` has its rules and `main.js` the page.

To keep your own state, or none, extend `PeerSession` instead and send your own messages. `src/session.js` lists every method
to override.

## Copy it into a game

For a game with no build step, copy the code in and commit it:

```sh
node scripts/copy-into.js ../my-game/public/p2p-engine ../my-game/lib/p2p-engine
```

The first folder is for the page and the second, which you can leave out, for the server. `VERSION.txt` in each says which
commit it came from. Change the engine here and copy again, never in the copies.

## Test it

```sh
npm test
npm install --no-save playwright node-turn && node test/browser.mjs
```

The second plays the example in two real browsers through a relay on your own computer. `npm run example` starts the example
by itself; `example/server.js` says which variables it needs.
