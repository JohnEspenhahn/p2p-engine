# Guide for coding agents

You are adding multiplayer for two to a browser game with this package, or deploying its server. `README.md` says what the
package is. This file is the order to work in, the decisions that belong to your user, and what to tell them about cost.

## Before you write code

Check these first. Each one can rule the package out.

- **Two players per game.** Not three, and no public lobbies.
- **The page must be allowed to use WebRTC and to call your server.** Sandboxed previews and artifact viewers often block
  both. Try it where the game will really be hosted.
- **There is a server to run**, though a small one, and it needs accounts at up to three providers.

Then settle these with your user, in plain words:

1. Can the players play while apart? If so, what happens when both did? See "Playing apart".
2. Where will the page be hosted, and who owns the accounts?
3. What may it cost, at most? See "What to tell your user about cost".

## Rules

- **Never commit an address, key or token to this repository**, which is public. Endpoints and secrets belong to the game.
- **Secrets stay in the server's environment.** Never put them in `public/`, in a commit or in your chat.
- **Don't edit the copies** of the engine inside a game. Change it here, run the tests, commit, and copy again.
- **Ask before anything that creates an account, accepts terms, adds a payment method or deploys.** Give the cost first.
- **Everything from the other device is untrusted.** `validate` must check every field that is used.

## Add it to a game

1. **Copy it in.** For Vercel: `node scripts/add-vercel.js <project>`. It adds `public/p2p-engine`, `lib/p2p-engine`,
   `public/multiplayer.js`, `api/pair.js`, `vercel.json` and `env.example`, and leaves any file that's already there.
   Elsewhere: `node scripts/copy-into.js <page folder> <server folder>`, and answer the endpoint with `pairingHandler`.
2. **Name the game** in `public/multiplayer.js`. The name is for good: changing it forgets saves and paired devices.
3. **Write the rules** with `defineRules`. Copy the shape of `example/rules.js`.
   - The state is plain JSON, small, and holds only what must be kept or agreed on. A position that changes every frame is
     presence, not state. The state is copied, checked and saved at each change, so aim for under 100 KB; about 250 KB is
     the most that can always be exchanged after time apart.
   - A world made from a seed is not state. Keep the seed and what the players changed.
   - `apply` is the only way to change the state. It must not read the clock, chance or the page. Put those in the command.
4. **Open it.** `const session=new SharedSession(game,key,rules); await session.open();` starts or reopens the saved game.
   `key` is a random secret of 48 hex digits that you keep in this browser.
   - `session.act(command)` does something in the game. Draw from `onChange(state)`.
   - `session.invite()` makes a code, then it's in `session.link.ticket.code`. `session.join(code)` uses one.
   - `session.resume()` looks for the other player's device again. Call it after `open()`.
   - Show `session.link.error` from `onStatus`, and what `onRejoined(outcome)` says.
   - If `session.saves.persistent` is false, tell the player that the game won't be kept. `session.saves.keep()` asks the
     browser not to clear it.
5. **Show the other player** with `MotionSender`, `MotionPlayer` and `receivePresence`, as in `example/main.js`.
6. **Try it in two separate browser profiles**, through a real relay. Two tabs of one profile are one player.

If the game already saves itself, move that save into the state instead of keeping two. If it needs none of this, extend
`PeerSession` and send your own messages.

## Playing apart

Every change is saved on the device before it counts, so a game opens and plays with no connection. The host is whoever made
the code. When the two devices meet, by themselves or with a code:

| What happened | What the engine does |
| --- | --- |
| Nobody, or only one, played on | Both continue from the newer copy |
| Both played on | Calls your `reconcile({base,host,guest})`, once, on the host's device |
| Both played on and there is no `reconcile` | Can't happen: only the host can play alone, and the guest's game waits |

`base` is the last copy they shared. It is null if that isn't known, for example after one device lost its save. The engine
also makes sure that nothing is joined twice when a connection drops halfway. **What is right for your game it can't know, so
decide this with your user before writing the state.** Go through it field by field:

| Kind of thing | Joining it | Helper |
| --- | --- | --- |
| A total: coins, wood | Add what each gained and spent since the base | `mergeCount` |
| Things by id: picked fruit, buildings | Take each one's changes; settle the ones both changed | `mergeEntries` |
| Finds, badges | Keep all | `mergeEntries` |
| Only one can exist: a unique item, one plot | Pick a winner, and give the other something back | `mergeEntries` with `conflict` |
| One value: the weather, the current quest | Take the host's | |
| A total that follows from others | Don't store it. Work it out | |

**Better than settling conflicts is making them impossible.** Shared spending is the classic case. If a team has 100 coins and
both players spend 80 while apart, no merge is right. So let each spend only their own half while apart, and whatever they
earned since:

```js
apply(state,{buy},player,{base}){                    // base is null while they are together
  if(prices[buy]>budget(state.coins,base?.coins,player))throw new RuleError("The rest is your friend’s share.");
  state.coins-=prices[buy];
}
reconcile:({base,host,guest})=>({coins:mergeCount(base?.coins,host.coins,guest.coins), /* ... */})
```

`budget` splits the base in two, so the joined total can't go below zero. The same idea works for land, turns and tools: give
each player a part that is theirs while apart. If both bought the same unique item, keep one and refund the other.

Then check these:

- Joining must not lose anything a player earned. Test it with random play apart, as `test/shared-session.test.js` does.
- Two devices' clocks disagree. Don't let the later time win unless a wrong winner is harmless.
- Say what happened. `onRejoined("both")` is the moment to tell the players that their games were joined.
- Raise `version` when the shape of the state changes, and add `migrate(state,version)`, or old saves won't open.
- Browsers can clear a save, some after weeks without a visit. The other player's device then has the only copy, and gives
  it back when they meet. Offer an export if losing a game would hurt.
- A game can be open in one tab at a time. `open()` rejects with a sentence to show.

## Deploy the pairing server to Vercel

What runs where: Vercel serves the page and `api/pair.js`. A Redis database holds each code for ten minutes. A TURN relay
carries the play. Do these in order, and stop for your user's yes where it says so.

1. **Say what it will cost and get a yes.** See the next section.
2. **Link the project.** Your user signs in with `vercel login`. Then `vercel link` in the game's folder.
3. **Add the database.** Ask first: it installs an integration and accepts its terms.
   `vercel integration add upstash/upstash-kv` in a terminal, with the free plan. Check the product's name and plans with
   `vercel integration add upstash --help`. It sets `KV_REST_API_URL` and `KV_REST_API_TOKEN`.
4. **Create the relay key.** Your user does this. At Cloudflare it is under Realtime, TURN Server. The secret is shown once.
   Set `TURN_ISSUER_URL`, the address ending in `credentials/generate-ice-servers` in
   [Cloudflare's instructions](https://developers.cloudflare.com/realtime/turn/generate-credentials/) with the key's id
   filled in, and `TURN_ISSUER_TOKEN`, the secret. Use `vercel env add <name> production`, which prompts for the value, and
   let your user type the secret.
5. **Set the budget**, with the variables in the next section, and the limits in `api/pair.js`.
6. **Deploy** with `vercel deploy --prod`, after a yes. Variables only reach deployments made after they were set.
7. **Check it:** `node scripts/check-server.js <the deployment's address>/api/pair <the game's name>`. A 401 means that Vercel
   asks visitors to sign in: see Deployment Protection in the project's settings. Previews usually do, so test with the
   production address.
8. **Play it** on two phones, one of them on mobile data.

If the page is hosted elsewhere, deploy only the server, put the endpoint's full address in the page's `multiplayer.js`, and
set `GAME_ORIGINS` to the page's exact origin.

For another host, keep the same three parts. `localPairingStore()` replaces Redis when there is a single server process.
Set `clientAddress` to whatever that host promises can't be forged, or the limits per network don't work.

## Limit what it can cost

The relay is the only part that can become expensive. Anyone who finds the endpoint can use the game's relay, because players
have no accounts, and **a script can pair with itself**. The engine gives out relay access only after a second player has used
the code, and then counts it:

```js
export default pairingHandler({
  // ...
  budgetLeft:usageBudget({...}),       // what was really used this month. The only real protection
  revoke:turnRevoker(relay),           // ends what is still in use once the budget is spent
  limits:{perHour:20,perDay:100},      // relay credentials. Two for each time two players connect
  stun:env.STUN_URLS?.split(",")       // optional: what happens past a limit
});
```

- **Budget.** `usageBudget` reads the month's traffic from Cloudflare's
  [TURN analytics](https://developers.cloudflare.com/realtime/turn/analytics/). Past `gigabytes`, no more relay access is given
  out and the credentials still in use are revoked. The template sets it up from `TURN_USAGE_URL` (Cloudflare's GraphQL
  address), `TURN_USAGE_TOKEN`, `TURN_ACCOUNT_ID`, `TURN_KEY_ID` and `TURN_BUDGET_GB`, and warns in the log without them.
  Your user makes the token, which should only be able to read account analytics. For another provider, pass any async
  function that returns false once the budget is spent.
- **What the budget can miss.** It is looked at when somebody connects or asks for a code, at most every five minutes, and
  Cloudflare's figures come with a delay it doesn't state. Whoever is connected goes on until then, or until the credential
  expires after an hour. So set it below what your user can afford. To look more often, call `withinBudget(options)` from a
  scheduled job. If the check fails, play goes on. `usageBudget` and `turnRevoker` follow Cloudflare's documentation and were
  tested against stand-ins only, so watch the log after the first deployment.
- **Limits** slow an abuser down, and don't bound the cost. `addressPerHour` (20) holds for one network, `perHour` (20) and
  `perDay` (100) for the whole game. They are counted in the shared store, so they hold across all of Vercel's servers.
  Previews count apart from production.
- **Never call the limits a maximum price.** One credential can open many connections from many computers, and Cloudflare
  names no limit for that. For scale only: a single connection at 100 Mbit/s moves about 45 GB in the credential's hour,
  which is $2.25 once the free amount is used up.
- **Past a limit** new connections are refused until it resets. With `STUN_URLS` set to your provider's STUN address, players
  connect directly instead. That's free, but they can then see each other's network address, and it fails on some mobile and
  office networks. Ask your user which they want.
- **Lifetime.** A credential lasts an hour (`ttl` in `turnIssuer`). At Cloudflare the connection ends soon after, and nothing
  more is billed. The engine then reconnects the players, which takes a few seconds and two more credentials.
- **Cloudflare can't stop the spending itself.** Its spending limits cover other products, not TURN (December 2026), and its
  [budget alerts](https://developers.cloudflare.com/billing/manage/budget-alerts/) only send an email. Set one up anyway.
- **Vercel's firewall** can turn away a flood before it reaches the function. On every plan, one
  [rate limiting rule](https://vercel.com/docs/vercel-firewall/vercel-waf/rate-limiting) for the path `/api/pair`, by IP, 120
  requests in 60 seconds, returning 429. It counts each region separately, so it adds to the limits above and doesn't
  replace them.

## What to tell your user about cost

Prices below were read on 25 December 2026. **Open the linked pages and check them before you quote them.**

| Part | Free each month | After that |
| --- | --- | --- |
| [Vercel Hobby](https://vercel.com/docs/plans/hobby) | 1 million function calls, 100 GB of page traffic | Stops until the 30 days are over. Personal, non-commercial use only |
| [Vercel Pro](https://vercel.com/docs/plans/pro-plan) | $20 of usage is in the price | $20 a month for each person who deploys, then $0.60 per million calls and computing time |
| [Upstash Redis](https://upstash.com/pricing/redis) | 500,000 commands | $0.20 per 100,000 commands, only if a card was added |
| [Cloudflare TURN](https://developers.cloudflare.com/realtime/turn/faq/) | 1,000 GB, shared with its SFU | $0.05 per GB |

What the engine uses, measured with `example/`:

| Activity | Relay traffic | Function calls | Redis commands |
| --- | --- | --- | --- |
| Two players walking about all the time | 25 MB an hour | 0 | 0 |
| Two players standing still | 2 MB an hour | 0 | 0 |
| Connecting once, by code | almost none | about 11 | about 60 |
| A code on the screen, not used yet | none | 40 a minute | 40 a minute |
| A page looking for the other player | none | 300 to 600 an hour | 1,200 to 2,500 an hour |

So 1,000 GB is about 40,000 hours of play, and **the first limit a small game meets is Redis, through pages left open looking
for someone**: 500,000 commands are 200 to 400 such hours. Call `session.stopAutomatic()` after some minutes or when the page
is hidden, and `session.resume()` when the player is back. Measure your own game if it sends more than a position.

Tell your user, before any account is made, in this shape:

> Playing together needs three small services: Vercel for the page, a database for the codes and a relay for the connection.
> For you and a friend, all three should stay in their free plans, so I expect **$0 a month**. The free database is the first
> to run out, at roughly 200 hours a month of pages waiting for a player. Vercel's free plan is for non-commercial use; a game
> that earns money needs Pro at $20 a month.
>
> The risk is someone abusing the relay, which costs $0.05 per GB past the free 1,000 GB a month. The server checks the month's
> use and shuts the relay off at 900 GB. The figures come late, so a determined abuser could still go past that before it
> notices, and I can't give you a guaranteed maximum. Cloudflare can send you an alert but can't stop the spending itself. For
> the check I need you to make a token that can only read your usage. Should I set it up like this, or not at all?

Keep to these when you adapt it:

- Say the expected cost, what isn't capped and what happens at each limit. Never say "free" without the limit.
- Work it out from your user's own numbers of players and hours, and say which numbers you guessed.
- Say which provider wants a card, and that adding one can turn a limit into a bill.
- Name anything you didn't check, such as prices you couldn't open.

## Change the engine itself

`npm test` runs in seconds. `npm install --no-save playwright node-turn && node test/browser.mjs` plays the example in two
browsers. Before you push, look through the files and the commit messages for addresses, keys and names of private projects;
`test/configuration.test.js` checks the files only.
