// A one-step policy chooses a complete legal loadout from a slate of proposals.
// The reward for each training action comes from the ordinary battle simulator.
export const training = { candidates: 128, battles: 12, slate: 8, epochs: 32, rate: 0.045 };
export const experiment = { initialCandidates: 24, initialValidation: 64, extraMs: 5000, sideBattles: 10,
  nominations: 6, selectionBattles: 96, finalists: 3, auditBattles: 768, attempts: 30, target: 40000 };

export function eventOf(id) {
  const event = /^(第\d+回統一|\d{4}\/\d{2}-\d+)/u.exec(id)?.[1];
  if (!event) throw new Error('Unrecognized exam period: ' + id);
  return event;
}

export function hash(s) {
  let value = 2166136261;
  for (const c of s) value = Math.imul(value ^ c.charCodeAt(0), 16777619);
  return value >>> 0;
}
export function random(seed) {
  let state = hash(seed);
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let v = Math.imul(state ^ (state >>> 15), state | 1);
    v ^= v + Math.imul(v ^ (v >>> 7), v | 61);
    return ((v ^ (v >>> 14)) >>> 0) / 4294967296;
  };
}
const elements = ['火', '水', '木', '無'];
const beats = { 火: '木', 木: '水', 水: '火' };
const featureNames = ['attack', 'hp', 'element', 'spellPower', 'bestHit', 'healing', 'duos', 'buddies',
  'finisher', 'elementDefense', 'damageBuff', 'mitigation'];
const contexts = ['shared', 'basic', 'attack', 'defence', 'enemyHp', 'enemyDamage', 'interference', 'support'];
export const features = contexts.flatMap(context => featureNames.map(name => context + '.' + name));

export function makeSpace(input, catalog, api) {
  const {preset} = input;
  const actions = preset.enemies.flatMap(enemy => enemy.actions);
  const frequency = Object.fromEntries(elements.map(element => [element, 0]));
  for (const action of actions) {
    const element = action.element ?? preset.enemyElement;
    if (element === '全') for (const e of elements) frequency[e] += 0.25;
    else frequency[element]++;
  }
  const challenges = (preset.specialChallenges ?? []).filter(c => input.challengeLocks[c.id] !== 'off');
  const effects = challenges.flatMap(c => c.effects);
  const avgDamage = actions.reduce((sum, a) => sum + a.estimatedDamage, 0) / Math.max(1, actions.length);
  const adjustedHp = effects.reduce((hp,e) => e.kind === 'enemyMaxHp' && e.value>0 ? e.value : hp,preset.enemyHp);
  const disruptions = actions.filter(a => ['curse','freeze','evasion','blind','heal','continueHeal'].includes(a.effectKind)).length / Math.max(1,actions.length)
    + effects.filter(e => ['enemyEvasion','playerFreeze','playerCurse','playerBlind','enemyContinueHeal'].includes(e.kind)).length / 5;
  const support = api.examUsesSupport(preset);
  const context = [1, +(preset.kind === 'BASIC'), +(preset.kind === 'ATTACK'), +(preset.kind === 'DEFENCE'),
    Math.min(2, adjustedHp / 100000) - 1, avgDamage / 7500 - 1, disruptions, +support];
  function options(roster, borrowed) {
    return roster.flatMap(card => {
      const raw = catalog[card.name];
      const atk = api.recalculateATK(raw,card.level,card.totsu === 4)/7000;
      const hp = api.recalculateHP(raw,card.level,card.totsu === 4)/15000;
      return api.cardVariants(card,raw.rare,borrowed).map(variant => {
        let element = 0, power = 0, healing = 0, best = 0, buff = 0, mitigation = 0;
        for (const slot of variant.selectedMagic) {
          const attr = raw['magic'+slot+'atr'];
          const edge = ((frequency[beats[attr]] ?? 0) - (elements.reduce((s,e) => s + (beats[e] === attr ? frequency[e] : 0),0))) / Math.max(1,actions.length);
          const strength = raw['magic'+slot+'pow'];
          const ratio = (api.magicDict[strength+'Lv'+card.magicLevels[slot-1]] ?? 1) * (strength.includes('連') ? 2 : 1);
          const damage = atk * ratio * (1 + 0.5*edge);
          element += edge; power += damage; best = Math.max(best, damage);
          healing += raw['magic'+slot+'heal'] ? 1 : 0;
          const descriptions = (raw.etc ?? '').split(/<br\s*\/?\s*>/i).filter(v => v.includes('(M'+slot+')'));
          buff += Number(descriptions.some(v => /ATKUP|ダメージUP|クリティカル/.test(v)));
          mitigation += Number(descriptions.some(v => /DOWN|回避|暗闇|ガッツ|無効/.test(v)));
        }
        return {variant,raw,atk,hp,element,power,healing,best,buff,mitigation};
      });
    });
  }
  const owned = options(input.roster,false), borrowed = support ? options(input.supports,true) : [];
  if (new Set(input.roster.map(c=>c.name)).size < (support ? 4 : 5) || (support && !borrowed.length))
    throw new Error('Insufficient benchmark roster');
  const policy = {BASIC:'effects-finish-4', ATTACK:'effects-score', DEFENCE:'effects-score'}[preset.kind];
  function draw(rng) {
    const team = [], seen = new Set();
    while (team.length < (support ? 4 : 5)) {
      const option = owned[Math.floor(rng()*owned.length)];
      if (!seen.has(option.variant.name)) { team.push(option); seen.add(option.variant.name); }
    }
    if (support) team.push(borrowed[Math.floor(rng()*borrowed.length)]);
    const sum = key => team.reduce((total,card) => total+card[key],0);
    let duos = 0, buddies = 0;
    for (const card of team) {
      const peers = new Set(team.filter(other => other !== card).map(other => other.raw.chara));
      duos += Number(card.variant.selectedMagic.includes(2) && peers.has(card.raw.duo));
      buddies += [1,2,3].filter(slot => peers.has(card.raw['buddy'+slot+'c'])).length;
    }
    const base = [sum('atk')/5, sum('hp')/5, sum('element')/10, sum('power')/10, Math.max(...team.map(c=>c.best)),
      sum('healing')/3, duos/3, buddies/7, Math.max(...team.map(c=>c.atk)), sum('element')*sum('hp')/50, sum('buff')/4, sum('mitigation')/4];
    const cards = team.map(c=>c.variant);
    const candidate = api.withPolicy({cards,cost:0,estimate:0,challengeIds:challenges.map(c=>c.id)},policy);
    return {candidate,base};
  }
  return {draw,context};
}

function dot(a,b) { let sum=0; for(let i=0;i<a.length;i++) sum+=a[i]*b[i]; return sum; }
function localWeights(weights,context) {
  return featureNames.map((_,j) => context.reduce((v,c,k)=>v+c*weights[k*featureNames.length+j],0));
}
export function proposalPolicy(model,space,rng) {
  const weights = localWeights(model.weights,space.context);
  return () => {
    const slate = Array.from({length:training.slate},()=>space.draw(rng));
    const scores = slate.map(row=>dot(row.base,weights));
    return slate[scores.indexOf(Math.max(...scores))].candidate;
  };
}

export function fit(groups, heldOut) {
  if (!groups.length || groups.some(g=>g.event===heldOut)) throw new Error('Invalid training split');
  const weights = Array(features.length).fill(0);
  // Each update is the exact categorical policy gradient on one simulated slate.
  // Centering by the slate's expected reward reduces variance. No labels or elite decks.
  const slates = groups.flatMap(g=>{
    const result=[];
    for(let i=0;i<g.rows.length;i+=training.slate) result.push({ctx:g.context, rows:g.rows.slice(i,i+training.slate)});
    return result;
  });
  const rng = random('policy-gradient-v1');
  for(let epoch=0;epoch<training.epochs;epoch++) {
    for(let i=slates.length-1;i>0;i--) {
      const k=Math.floor(rng()*(i+1)); [slates[i],slates[k]]=[slates[k],slates[i]];
    }
    for(const {ctx,rows} of slates) {
      const local=localWeights(weights,ctx), logits=rows.map(r=>dot(r.base,local)), max=Math.max(...logits);
      const exp=logits.map(x=>Math.exp(x-max)), total=exp.reduce((s,v)=>s+v,0);
      const prob=exp.map(v=>v/total), mean=rows.reduce((s,r,i)=>s+prob[i]*r.reward,0);
      const grad=Array(featureNames.length).fill(0);
      for(let i=0;i<rows.length;i++) {
        const advantage=prob[i]*(rows[i].reward-mean);
        for(let j=0;j<grad.length;j++) grad[j]+=advantage*rows[i].base[j];
      }
      for(let k=0;k<ctx.length;k++) for(let j=0;j<grad.length;j++) {
        const n=k*grad.length+j;
        weights[n]+=training.rate*(ctx[k]*grad[j]-0.00015*weights[n]);
      }
    }
  }
  if(!weights.every(Number.isFinite) || weights.every(v=>v===0)) throw new Error('Degenerate policy');
  return {schema:1, features, weights, trainExams:groups.map(g=>g.id), trainEvents:[...new Set(groups.map(g=>g.event))], heldOut};
}
