import {withPolicy,withPlan} from './variants';
import type {Candidate,PolicyKind,SearchInput,SearchResult} from './types';
import {emptySamples} from './types';
import {expectedBestScore} from './statistics';
import type {Focus9} from './v9Focus';

type Plan=NonNullable<Candidate['preferredPlan']>;
export interface Play9 {score:number;plan:Plan}

const bits=new Uint8Array(1024);
for(let m=1;m<1024;m++)bits[m]=bits[m>>1]+(m&1);
const choices:number[][]=Array.from({length:1024},()=>[]);
for(let m=1;m<1024;m++){
  if(bits[m]%2)continue;
  for(let x=m;x;x&=x-1)for(let y=m^(x&-x);y;y&=y-1){
    const i=31-Math.clz32(x&-x),j=31-Math.clz32(y&-y);
    choices[m].push(10*i+j,m^(x&-x)^(y&-y));
  }
}

// Reward-weighted spell assignments from successful development games
// played by this worker. No evaluation trajectory or future hand is passed
// to the policy. The output is a preference list, never a forced draw.
export function consensus9(c:Candidate,plays:Play9[],concentrate=false):Plan{
  const ids=c.cards.flatMap((a,i)=>a.selectedMagic.map(m=>i+'-M'+m));
  if(ids.length!==10||!plays.length)return [];
  const index=new Map(ids.map((id,i)=>[id,i]));
  const best=plays.filter(p=>p.score>0&&p.plan.length).sort((a,b)=>b.score-a.score);
  if(!best.length)return [];
  const length=Math.min(10,best[0].plan.length);
  const end=best.filter(p=>p.plan.length===length).slice(0,concentrate?6:16);
  const out:Plan=[];
  for(let from=0;from<length;from+=5){
    const turns=Math.min(5,length-from);
    const placement=new Float64Array(500);
    const fixed=new Float64Array(500);
    const reward=new Float64Array(100);
    const ordered=new Float64Array(100);
    const location=new Float64Array(50);
    for(let u=0;u<end.length;u++){
      const row=end[u];
      const w=Math.exp(-u/(concentrate?2.2:6.4));
      for(let j=0;j<turns;j++){
        const [first,second]=row.plan[from+j];
        const x=index.get(first),y=index.get(second);
        if(x===undefined||y===undefined||x===y)continue;
        const code=10*x+y,reverse=10*y+x;
        const important=j===turns-1?1.2:1;
        reward[code]+=w*important;reward[reverse]+=w*important;
        ordered[code]+=w;
        fixed[100*j+code]+=w;fixed[100*j+reverse]+=.6*w;
        for(let i=0;i<turns;i++){
          const benefit=w*(i===j?1:Math.abs(i-j)===1?.43:.08);
          location[i*10+x]+=benefit;
          location[i*10+y]+=benefit;
        }
      }
    }
    for(let t=0;t<turns;t++)for(let j=0;j<100;j++){
      const both=location[10*t+Math.floor(j/10)]+location[10*t+j%10];
      placement[100*t+j]=both+(concentrate?1.1:.72)*reward[j]+.28*ordered[j]+fixed[100*t+j]*.64;
    }
    const dp=new Float64Array(1024),pick=new Uint16Array(1024);
    for(let mask=1;mask<1024;mask++){
      if(bits[mask]%2)continue;
      const t=5-bits[mask]/2;
      if(t>=turns)continue;
      const moves=choices[mask];
      let high=-Infinity;
      for(let j=0;j<moves.length;j+=2){
        const score=placement[t*100+moves[j]]+dp[moves[j+1]];
        if(score>high){high=score;pick[mask]=j;}
      }
      dp[mask]=high;
    }
    let left=1023;
    for(let t=0;t<turns;t++){
      const j=pick[left],code=choices[left][j];
      out.push([ids[Math.floor(code/10)],ids[code%10]]);
      left=choices[left][j+1];
    }
  }
  return out;
}

export function suggestions9(input:SearchInput,parent:Candidate,rows:Play9[]){
  const sorted=rows.filter(x=>x.score>0&&x.plan.length).sort((a,b)=>b.score-a.score);
  if(!sorted.length)return [];
  const winner=sorted[0].plan;
  const plans=[consensus9(parent,sorted),winner,consensus9(parent,sorted,true)];
  const df=input.preset.kind==='DEFENCE',bs=input.preset.kind==='BASIC';
  const guest=input.supports.length>0;
  const suggestions=new Map<string,Candidate>();
  const suggest=(p:PolicyKind,list:Plan,mode:Candidate['preferredPlanMode'])=>{
    const c=withPlan(withPolicy(parent,p),list,mode??'turn');
    if(c.id!==parent.id)suggestions.set(c.id,c);
  };
  const seen=new Set<string>();
  // Make the final two lead-in turns less vulnerable to an incoming debuff.
  // Swap action order only. Both spells still have to be in the drawn hand.
  if(df&&guest&&parent.preferredPlan?.length)plans.unshift(parent.preferredPlan);
  for(const list of plans){
    if(!list.length||seen.has(list.flat().join()))continue;
    seen.add(list.flat().join());
    if(bs){
      if(list.length<3||list.length>5)continue;
      const p=list.length===3?'effects-finish-3':list.length===4?'effects-finish-4':'effects-finish-5';
      suggest(p,list,'flexible');
      suggest('learned-hand-v9-aim',list,'flexible');
      suggest('effects-score',list,'flexible');
      if(list.length>=4){
        const swapped=[list[1],list[0],...list.slice(2)];
        suggest(p,swapped,'flexible');
      }
    }else if(df){
      if(guest&&list.length>=3){
        const flip:Plan=list.map(([a,b],k)=>k>=list.length-3&&k<list.length-1?[b,a]:[a,b]);
        suggest('learned-hand-v9-rush',flip,'priority');
        suggest('learned-hand-v9-rush',list,'priority');
        if(seen.size===1)suggest('learned-hand-v9-cover',list,'turn');
      }
      suggest(guest?'learned-hand-v9-tail':'learned-hand-v9',list,'turn');
      if(guest)suggest('learned-hand-v9-window',list,'priority');
      suggest(guest?'effects-score':'learned-hand-v9-save',list,'priority');
    }else{
      suggest('learned-hand-v9-tail',list,'turn');
      suggest(guest?'learned-hand-v9-save':'learned-hand-v9-aim',list,'turn');
      suggest(guest?'learned-hand-v9-flow':'learned-hand-v9-surge',list,'turn');
      if(!guest)suggest('effects-duo',list,'turn');
    }
  }
  return Array.from(suggestions.values());
}

// Ask a single worker to study the leading deck once the other searches
// have had time to supply a competitive parent. Mining, screening and final
// validation use separate seed streams. A missing or retired play is never
// treated as evidence for an order, but still counts in scoring the policy.
type Teacher9=Pick<Focus9,'input'|'nonce'|'engine'|'s'|'prepare'|'pause'|'stop'|'accept'|'fresh'|'draw'|'verify'>;
export async function rehearse9(parent:Candidate,ctx:Teacher9){
  const {s,input,engine,nonce,stop,pause,draw}=ctx;
  const kind=input.preset.kind,attack=kind==='ATTACK',sparse=attack&&!!input.supports.length;
  const plays:Play9[]=[];
  const samples=sparse?320:192;
  const prefix=nonce+'/orders/'+(++s.round)+'/';
  await ctx.prepare(parent);
  for(let k=0;k<samples;k++){
    if(stop())return;
    s.trialSerial++;
    const t=engine.trial(prefix+k,parent.policy,false,true);
    if(!t.retired&&t.plan?.length&&t.score>0)plays.push({score:t.score,plan:t.plan});
    if((k&15)===15)await pause();
  }
  const options=suggestions9(input,parent,plays).filter(ctx.fresh).slice(0,sparse?9:13);
  if(!options.length||stop())return;
  const rows:SearchResult[]=[];
  const control:SearchResult={candidate:parent,development:emptySamples(),validation:emptySamples(),validationTarget:0};
  // All proposals in this round see the same initial hands as the parent.
  const order=(rows:SearchResult[],n:number)=>rows.map(r=>({r,u:expectedBestScore(r.development,n)}))
    .sort((a,b)=>b.u-a.u);
  const width=sparse?116:64;
  for(const c of options){
    if(stop())return;
    const r=ctx.accept(c);
    if(!await draw(r,'development',width))return;
    if(r.developmentBest?.score)rows.push(r);
  }
  if(!rows.length)return;
  const contenders=order(rows,width*2).slice(0,3).map(x=>x.r);
  const n=sparse?336:196;
  for(const r of contenders)if(!await draw(r,'development',n))return;
  if(!await draw(control,'development',n,false))return;
  const poll=order([...contenders,control],input.attempts);
  const target=poll.find(x=>x.r!==control)!;
  const slack=sparse?680:attack?6:kind==='BASIC'?150:65;
  if(target.u>0&&poll[0].u-target.u<=slack)await ctx.verify(target.r,sparse?2112:attack?1344:1152,true);
}
