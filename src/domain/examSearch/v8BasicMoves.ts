import type { Candidate, PolicyKind, SearchInput } from './types';
import type { Catalog } from './candidateGenerator';
import type { BasicSpace } from './v8Basic';
import { candidateSatisfiesConstraints, withPlan, withPolicy } from './variants';

type Loadout = BasicSpace['own'][number];
type Team = Loadout[];

// Each card activating M2 normally has just one other spell to accompany
// somebody's DUO. Mutual DUOs use a single pair, leaving both other spells
// free. A card without a usable DUO offers two slots. Count capacity by
// character so a borrowed copy can genuinely absorb additional partners.
export function duoAdjustment(team:Team) {
  let active = 0, mutual = 0, used = 0;
  for(let i=0;i<5;i++) {
    const a = team[i];
    if(a.partner<0)continue;
    for(let j=0;j<5;j++) {
      if(i === j || a.partner !== team[j].who)continue;
      active |= 1<<i;
      if(team[j].partner === a.who && !(used & ((1<<i)|(1<<j)))) {
        mutual++;
        used |= (1<<i)|(1<<j);
      }
    }
  }
  let missing = 0;
  for(let i=0;i<5;i++) {
    const who = team[i].who;
    let demand = 0, room = 0;
    for(let j=0;j<5;j++) {
      if(team[j].who === who) {
        if(j<i) { demand = 0; break; }
        room += active&(1<<j) ? 1 : 2;
      }
      if(team[j].partner === who && !(used & (1<<j)))demand++;
    }
    missing += Math.max(0,demand-room);
  }
  // The additive prior already credited all nominal DUOs. Remove impossible
  // ones and prefer mutual pairs for their compactness, not double points.
  return 1.7*mutual-3*missing;
}

function state(a:Loadout, team:Team) {
  let mask = 0;
  for(const b of team)if(a!==b)mask |= a.bits[b.who];
  return a.strength[mask];
}

interface Route {
  value:number;
  duos:number;
  firstKO:boolean;
  plan:[string,string][];
}

// The generating worker knows its preferred finisher. A team arriving from
// another worker need not have one. Search both directions of the last pair
// and allow the first spell alone to end the battle, especially on enemy-first
// turns. None of these priority lists can play a card that is not in hand.
export function routes(space:BasicSpace, team:Team, stop:()=>boolean):Route[] {
  const {e,hit} = space;
  const stats = team.map(a=>state(a,team));
  const hp = stats.reduce((s,a)=>s+a.hp,0);
  const spells = team.flatMap(a=>a.spells);
  const ids = spells.map((s,i)=>(i>>1)+'-M'+s.m);
  const duo = (i:number,j:number) => spells[i].m===2 && team[i>>1].partner===team[j>>1].who;
  const power = (i:number,j:number,second:boolean,tail:boolean,helper?:number) =>
    hit(e,stats[i>>1],team[i>>1].spells,i&1,duo(i,j),tail,second ? spells[j] : undefined,
      helper===undefined ? undefined : spells[i^1],helper===undefined ? undefined : spells[helper],(i>>1)===(j>>1));
  const bonus = (i:number,j:number) => .4955+1.5*spells[i].edge+3*Number(duo(i,j));
  const pairs = ids.map((_,i)=>ids.map((_,j)=>{
    const first = power(i,j,false,false);
    const edge = spells[i].edge+spells[j].edge;
    const duos = Number(duo(i,j))+Number(duo(j,i));
    return {i,j,first,edge,duos,damage:first+power(j,i,true,false),bonus:bonus(i,j)+bonus(j,i),
      relief:spells[i].sustain+spells[j].sustain};
  }));
  type Pair = typeof pairs[number][number];
  // Keep two options per finisher. Choosing M1 versus M2 of the same
  // partner frees a different spell for the earlier turns.
  const ends = [];
  for(let i=0;i<10;i++) {
    const options = [];
    for(let j=0;j<10;j++)if(i!==j) {
      const plain = power(i,j,true,true);
      const prepared = j===(i^1) ? plain :
        hit(e,stats[i>>1],team[i>>1].spells,i&1,duo(i,j),true,spells[j],spells[i^1]);
      options.push({i,j,value:Math.max(plain,prepared)+pairs[j][i].bonus});
    }
    options.sort((a,b)=>b.value-a.value);
    ends.push(options[0],options[1]);
  }
  ends.sort((a,b)=>b.value-a.value);
  const winners:(Route|undefined)[] = [];
  let chain = -Infinity;
  const prior:Pair[] = [];
  for(const {i,j} of ends.slice(0,8)) {
    if(stop())return [];
    const late = pairs[j][i], early = pairs[i][j];
    const finish = (helper?:number) => ({
      early:power(i,j,false,true,helper),
      late:power(i,j,true,true,helper),
    });
    const alone = finish();
    const setup = ids.map((_,k)=>finish(k));
    const open = ids.map((_,k)=>k).filter(k=>k!==i && k!==j);
    function evaluate(damage:number,edge:number,relief:number,points:number,duos:number) {
      const n = prior.length, turn = n+1;
      const goal = e.hp+(2*n-1)*e.recover;
      let helper = -1, last = -1;
      for(let k=0;k<n;k++) {
        const p = prior[k];
        if(p.i===(i^1) || p.j===(i^1)) {
          const h = p.i===(i^1) ? p.j : p.i;
          if(setup[h].late>alone.late || setup[h].early>alone.early) {
            helper = h;
            last = k;
            damage += pairs[h][i^1].damage-p.damage;
          }
        }
      }
      const burst = helper>=0 ? setup[helper] : alone;
      // Keep a lasting boost adjacent to its target. In the opening choose
      // which two pairs will absorb temporary damage penalties.
      let reduced = 0, firstTwo = 0;
      if(n===2)reduced = damage;
      else if(e.early<1) {
        let best = Infinity;
        for(let a=0;a<n;a++)for(let b=a+1;b<n;b++) {
          if(a===last || b===last)continue;
          const amount = prior[a].damage+prior[b].damage;
          const gap = Math.abs(goal-late.first-damage+(1-e.early)*amount);
          if(gap<best) { best = gap; reduced = amount; firstTwo = (1<<a)|(1<<b); }
        }
      }
      const before = damage-(1-e.early)*reduced;
      for(let second=0;second<2;second++) {
        const end = second ? late : early;
        const peak = second ? burst.late : burst.early;
        const moves = second + Number(turn%2===0);
        const exposed = edge+(moves ? spells[end.i].edge : 0)+(moves===2 ? spells[end.j].edge : 0);
        const risk = e.incoming*(2*n+moves-.5*exposed);
        const shortfall = goal-before-(second ? late.first : 0);
        const miss = Math.max(0,shortfall-.035*goal)+.7*Math.max(0,-shortfall-.04*goal);
        const bonusEnd = second ? late.bonus : bonus(i,j);
        const count = duos+(second ? late.duos : Number(duo(i,j)));
        const value = (goal+peak+points+bonusEnd-miss)*(1-.04*turn)
          -.55*Math.max(0,risk-hp-.65*relief)-Math.max(0,shortfall-peak);
        const index = 2*(n-2)+second;
        const better = value>(winners[index]?.value ?? -Infinity);
        // Keep an additional DUO-rich option. Damage varies, and a nominally
        // stronger single hit can end the battle before the next DUO fires.
        const chainValue = value+3*count;
        if(!better && chainValue<=chain)continue;
        const list = prior.filter((_,k)=>k!==last && (firstTwo&(1<<k)));
        for(let k=0;k<n;k++)if(k!==last && !(firstTwo&(1<<k)))list.push(prior[k]);
        if(helper>=0)list.push(pairs[helper][i^1]);
        list.push(end);
        const route = {value,duos:count,firstKO:!second,plan:list.map((p):[string,string]=>[ids[p.i],ids[p.j]])};
        if(better)winners[index] = route;
        if(chainValue>chain) { chain = chainValue; winners[6] = route; }
      }
    }
    function match(bits:number,damage:number,edge:number,relief:number,points:number,duos:number) {
      for(let a=7;a>0;a--)if(bits&(1<<a)) {
        bits ^= 1<<a;
        for(let b=0;b<a;b++)if(bits&(1<<b)) {
          const x = open[a], y = open[b];
          const p = pairs[x][y].damage>=pairs[y][x].damage ? pairs[x][y] : pairs[y][x];
          prior.push(p);
          const d = damage+p.damage, r = relief+p.relief, t = points+p.bonus, u = edge+p.edge;
          if(prior.length>=2)evaluate(d,u,r,t,duos+p.duos);
          if(prior.length<4)match(bits^(1<<b),d,u,r,t,duos+p.duos);
          prior.pop();
        }
      }
    }
    match(255,0,0,0,0,0);
  }
  return [...new Set(winners.filter((p):p is Route=>!!p))].sort((a,b)=>b.value-a.value);
}

// A second order for the same DUO graph. If two different DUOs draw on
// one companion, its spells are interchangeable as triggers. Separate
// those pairs to reduce pressure on the opening hand. Never move a required
// setup out of its window, or change the finishing pair.
function alternateOrder(team:Team, plan:Route['plan'], urgent:boolean):Route['plan'] {
  const card = (id:string)=>team[Number(id[0])];
  const spell = (id:string)=>card(id).spells.find(m=>m.m===Number(id[3]))!;
  const duo = (a:string,b:string)=>Number(spell(a).m===2 && card(a).partner===card(b).who);
  const end = plan[plan.length-1];
  const open = plan.slice(0,-1).map(([a,b]):[string,string]=>[a,b]);
  if(open.some(p=>p.some(id=>spell(id).boosts.some(b=>b.lasting && (b.shared || end.some(t=>card(t)===card(id)))))))return plan;
  let split = false;
  for(let i=0;i<open.length && !split;i++)for(let j=i+1;j<open.length && !split;j++) {
    const a = open[i], b = open[j];
    if(duo(...a)+duo(a[1],a[0])!==1 || duo(...b)+duo(b[1],b[0])!==1)continue;
    const x = duo(...a), y = duo(...b);
    if(card(a[x])!==card(b[y]))continue;
    [a[x],b[y]] = [b[y],a[x]];
    open.splice(j,1);
    open.push(b);
    split = true;
  }
  if(!urgent && !split)return plan;
  if(urgent) {
    const priority = ([a,b]:[string,string])=>3*(duo(a,b)+duo(b,a))+spell(a).edge+spell(b).edge;
    open.sort((a,b)=>priority(b)-priority(a));
  }
  const order = (a:string,b:string)=>{
    const helps = spell(a).boosts.some(t=>t.shared && (!t.attr || t.attr===spell(b).attr));
    return 3*Number(helps)+duo(a,b)+.05*spell(a).sustain+.01*card(a).strength[0].atk;
  };
  for(const pair of open)if(order(pair[1],pair[0])>order(...pair))pair.reverse();
  return [...open,end];
}

// Reuse the card profiles in the formation worker. Only the handful of best
// neighbours are expanded into concrete hand plans. All scores here remain
// selection heuristics. The session screens and verifies them from scratch.
function neighbours(input:SearchInput, catalog:Catalog, stop:()=>boolean, space:BasicSpace) {
  const {e,own,borrowed,hit} = space;
  const owned = new Map<string,Team>(), guest = new Map<string,Team>();
  const variants = (a:Loadout) => (a.card.support ? guest : owned).get(a.card.name)!;
  const keys = new Map<Loadout,number>();
  const bySource = new Map<number,Team>();
  for(const a of [...own,...borrowed]) {
    keys.set(a,keys.size);
    const group = a.card.support ? guest : owned;
    if(!group.has(a.card.name))group.set(a.card.name,[]);
    group.get(a.card.name)!.push(a);
    if(a.partner<0)continue;
    if(!bySource.has(a.who))bySource.set(a.who,[]);
    bySource.get(a.who)!.push(a);
  }
  const mutual:[Loadout,Loadout][] = [], mutualGuest:[Loadout,Loadout][] = [];
  for(const a of own)for(const b of bySource.get(a.partner) ?? []) {
    if(a.who!==b.partner)continue;
    if(b.card.support)mutualGuest.push([a,b]);
    else if(keys.get(a)!<keys.get(b)! && a.card.name!==b.card.name)mutual.push([a,b]);
  }
  const key = (team:Team) => team.map(a=>keys.get(a)!).sort((a,b)=>a-b).join('.');
  const routeCache = new Map<string,Route[]>();
  const plans = (team:Team) => {
    // Ordered key because hand instructions refer to deck positions.
    const k = team.map(a=>keys.get(a)!).join('.');
    const prior = routeCache.get(k);
    if(prior)return prior;
    const result = routes(space,team,stop);
    if(routeCache.size>=96)routeCache.clear();
    routeCache.set(k,result);
    return result;
  };
  const peaks = new WeakMap<Loadout['strength'][number],number>();
  function exposed(team:Team) {
    let life = 0, edge = 0;
    for(const a of team) {
      const s = state(a,team);
      life += s.hp+s.sustain;
      edge += a.spells[0].edge+a.spells[1].edge;
    }
    return e.incoming*(7.8-.4*edge)>life;
  }
  function value(team:Team,style:number) {
    let life = 0, bonus = 0, damage = 0, peak = 0, edge = 0;
    for(const a of team) {
      const s = state(a,team);
      life += s.hp+s.sustain;
      bonus += s.bonus;
      damage += s.total;
      edge += a.spells[0].edge+a.spells[1].edge;
      let end = peaks.get(s);
      if(end===undefined) {
        end = Math.max(...a.spells.map((m,i)=>hit(e,s,a.spells,i,s.duo && m.m===2,true,undefined,a.spells[1-i])));
        peaks.set(s,end);
      }
      peak = Math.max(peak,end);
    }
    const available = (damage-.86*peak)*(.5+.43*e.early);
    const miss = Math.max(0,e.hp-available);
    const pressure = Math.max(0,e.incoming*(7.4-.37*edge)-life);
    return peak+.048*damage+(bonus+duoAdjustment(team))*(style===0 ? 1.55 : 1)
      -miss*(style===1 ? 1.32 : .84)-pressure*(style===2 ? 1.32 : .88);
  }
  interface Move { team:Team; value:number; key:string }
  return (base:Candidate,round:number):Candidate[] => {
    if(stop() || base.cost || base.cards.length!==5 || !candidateSatisfiesConstraints(input,base,catalog))return [];
    const active:Team = [];
    for(const card of base.cards) {
      const a = (card.support ? guest : owned).get(card.name)?.find(b=>
        b.card.level===card.level && b.card.totsu===card.totsu &&
        b.card.selectedMagic.join()===card.selectedMagic.join());
      if(!a)return [];
      active.push(a);
    }
    const single:Move[] = [], linked:Move[] = [], gear:Move[] = [];
    const initial = key(active), candidate = active.slice();
    const consider = (bucket:Move[]) => {
      const rank = value(candidate,round%3);
      if(bucket.length>=4 && rank<=bucket[3].value)return;
      const k = key(candidate);
      if(k===initial || bucket.some(row=>row.key===k))return;
      if(!candidateSatisfiesConstraints(input,{cards:candidate.map(a=>a.card)},catalog))return;
      bucket.push({team:candidate.slice(),value:rank,key:k});
      bucket.sort((a,b)=>b.value-a.value);
      if(bucket.length>4)bucket.pop();
    };
    function tune(team:Team,k:number,bucket:Move[]) {
      if(k===5) { consider(bucket); return; }
      for(const a of variants(team[k])) {
        candidate[k] = a;
        tune(team,k+1,bucket);
      }
      candidate[k] = active[k];
    }
    tune(active,0,gear);
    // Search both sides of a mutual DUO at once. Neither substitution is
    // necessarily competitive on its own, especially in a support slot.
    let visits = 0;
    for(let i=0;i<5;i++) {
      if(stop())return [];
      const a = active[i];
      for(const t of a.card.support ? borrowed : own) {
        if(++visits%256===0 && stop())return [];
        if(t.card.name===a.card.name)continue;
        if(!t.card.support && active.some(b=>!b.card.support && b.card.name===t.card.name))continue;
        candidate[i] = t;
        consider(single);
      }
      candidate[i] = a;
      if(a.card.support)continue;
      for(let j=0;j<5;j++) {
        if(!active[j].card.support && j<=i)continue;
        for(const [left,right] of active[j].card.support ? mutualGuest : mutual) {
          if(++visits%256===0 && stop())return [];
          if(active.some((b,k)=>k!==i && k!==j && !b.card.support &&
            (b.card.name===left.card.name || (!right.card.support && b.card.name===right.card.name))))continue;
          candidate[i] = left;
          candidate[j] = right;
          consider(linked);
        }
        candidate[i] = active[i];
        candidate[j] = active[j];
      }
    }
    // M2 of an unchanged card may become useful only after a replacement.
    // Re-optimise the entire legal spell loadout around the best moves.
    for(const bucket of [single,linked])if(bucket[0])tune(bucket[0].team,0,bucket);
    const teams = [active];
    const seen = new Set([initial]);
    const buckets = round%2===0 ? [linked,single,gear] : [single,linked,gear];
    for(const bucket of buckets) {
      const pick = bucket.find(row=>!seen.has(row.key));
      if(pick) { seen.add(pick.key); teams.push(pick.team); }
    }
    const extra = buckets.flat().filter(r=>!seen.has(r.key));
    if(extra.length)teams.push(extra[round%extra.length].team);
    const main:Candidate[] = [], alternate:Candidate[] = [], free:Candidate[] = [];
    for(const team of teams) {
      if(stop())break;
      const ranked = plans(team);
      if(!ranked.length)continue;
      const cards = team.map(a=>a.card);
      const flow:PolicyKind = round%2===0 ? 'effects-score' : 'effects-tail';
      const chain = ranked.reduce((a,b)=>a.value+3*a.duos>=b.value+3*b.duos ? a : b);
      // Finishing in the first slot saves an incoming attack but can give
      // up the last DUO. Prefer it only if the roster needs that protection.
      const urgent = exposed(team);
      const preferred = ranked.find(r=>r.firstKO===urgent && r.value>=ranked[0].value-6);
      const best = round%3===0 ? chain : preferred ?? ranked[0];
      const second = ranked.find(r=>r!==best) ?? best;
      const fixed = (r:Route):PolicyKind => r.plan.length===3 ? 'effects-finish-3' :
        r.plan.length===4 ? 'effects-finish-4' : 'effects-finish-5';
      const c = withPolicy({...base,cards,estimate:best.value},flow);
      if(e.mixed && team!==active && round%3!==1) {
        // Seeing the next element can matter more than following a script.
        main.push(withPolicy(c,round%2===0 ? 'learned-hand-v3' : 'effects-tail'));
        alternate.push(withPlan(c,best.plan,'flexible'));
        free.push(withPolicy(c,'effects-score'));
      } else {
        const policy = e.incoming && !urgent && round%3===1 ? fixed(best) : flow;
        const order = round%3===2 ? alternateOrder(team,best.plan,urgent) : best.plan;
        main.push(withPlan(withPolicy(c,policy),order,'flexible'));
        alternate.push(withPlan(withPolicy({...c,estimate:second.value},fixed(second)),second.plan,'flexible'));
        if(team!==active)free.push(withPolicy(c,round%2===0 ? 'learned-hand-v3' : 'effects-score'));
      }
    }
    const queue = [...main.slice(0,2),...alternate.slice(0,1),...main.slice(2,3),...alternate.slice(1,2),
      ...main.slice(3),...free,...alternate.slice(2)];
    const unique = new Map(queue.map(c=>[c.id,c]));
    unique.delete(base.id);
    return [...unique.values()].slice(0,12);
  };
}

export function buildBasicMoves(input:SearchInput,catalog:Catalog,stop:()=>boolean,
  spaceFor:(ids:string[])=>BasicSpace|undefined) {
  let previous:BasicSpace|undefined;
  let move:ReturnType<typeof neighbours>|undefined;
  return (base:Candidate,round:number):Candidate[] => {
    if(input.preset.kind!=='BASIC' || stop())return [];
    const space = spaceFor(base.challengeIds);
    if(!space || stop())return [];
    if(!move || previous!==space) {
      previous = space;
      move = neighbours(input,catalog,stop,space);
    }
    return move(base,round);
  };
}
