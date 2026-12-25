import {pairingHandler,redisPairingStore,turnIssuer,turnRevoker,upstashRedis,usageBudget} from "../lib/p2p-engine/index.js";
import {multiplayer} from "../public/multiplayer.js";

const {env}=process;
function setting(...names){
  const name=names.find(name=>env[name]);
  if(!name)throw Error("Set "+names.join(" or ")+" in this Vercel project, then deploy again.");
  return env[name];
}
// The Marketplace's Redis sets the KV_ names. A database added by hand has the UPSTASH_ ones.
const redis=upstashRedis({
  url:setting("KV_REST_API_URL","UPSTASH_REDIS_REST_URL"),
  token:setting("KV_REST_API_TOKEN","UPSTASH_REDIS_REST_TOKEN")
});

const relay={url:setting("TURN_ISSUER_URL"),token:setting("TURN_ISSUER_TOKEN")};
// Without this, nothing limits what the relay can cost.
const budgetLeft=env.TURN_USAGE_TOKEN?usageBudget({
  url:setting("TURN_USAGE_URL"),token:env.TURN_USAGE_TOKEN,account:setting("TURN_ACCOUNT_ID"),key:setting("TURN_KEY_ID"),
  gigabytes:Number(env.TURN_BUDGET_GB??900)
}):undefined;
if(!budgetLeft)console.warn("No relay budget is set, so the relay's cost has no limit. See TURN_USAGE_TOKEN in env.example.");

export default pairingHandler({
  game:multiplayer,
  // Previews share the database but not the codes, and count their limits apart. The budget covers both.
  store:redisPairingStore(redis,`${multiplayer.name}:${env.VERCEL_ENV??"local"}:pair:`),
  issueRelay:turnIssuer(relay),revoke:turnRevoker(relay),budgetLeft,
  // How often the relay may be used, two for each time two players connect. See
  // "Limit what it can cost" in the engine's AGENTS.md before raising it.
  limits:{perHour:20,perDay:100},
  // Past a limit: connect players directly, or refuse them if this isn't set.
  stun:env.STUN_URLS?.split(",").map(url=>url.trim()),
  // Vercel sets this header itself, so a player can't forge it.
  clientAddress:req=>req.headers["x-real-ip"],
  // Only for a game whose page is on another site.
  origins:env.GAME_ORIGINS?.split(",").map(origin=>origin.trim())
});
