import {defineRules,RuleError,mergeCount,mergeEntries,budget} from "/engine/index.js";

export const berries=12;
const players=["first","second"],count=n=>Number.isSafeInteger(n) && n>=0;

// Two people pick the berries of one field into one basket, and eat from it.
export const rules=defineRules({
  initial:()=>({picked:{},basket:0}),
  validate:({picked,basket})=>count(basket) &&
    Object.entries(picked).every(([berry,by])=>/^\d+$/.test(berry) && berry<berries && players.includes(by)),
  apply(state,{pick,eat},player,{base}){
    if(Number.isInteger(pick) && pick>=0 && pick<berries && !state.picked[pick]){state.picked[pick]=player;state.basket++;}
    else if(eat===true){
      // Alone, only your own half and what you have picked since. So the two can always be joined.
      if(budget(state.basket,base?.basket,player)<1)throw new RuleError(base?"The rest is your friend’s share.":"The basket is empty.");
      state.basket--;
    }else return false;
  },
  // Both may have picked the same berry while apart. Each keeps theirs in the basket, and the
  // field shows it picked once.
  reconcile:({base,host,guest})=>({
    picked:mergeEntries(base?.picked,host.picked,guest.picked),
    basket:mergeCount(base?.basket,host.basket,guest.basket)
  })
});
