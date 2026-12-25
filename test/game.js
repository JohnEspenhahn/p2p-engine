import assert from "node:assert/strict";
import {defineGame} from "../src/index.js";
export const game=defineGame({name:"test-game",version:3,endpoint:"/test-pair",large:{host:["state"],guest:["hello"]}});
export const issueRelay=async()=>assert.fail("no relay was expected");
