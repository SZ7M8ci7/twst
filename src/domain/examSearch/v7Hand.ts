import type { Catalog } from './candidateGenerator';
import type { Candidate, PolicyKind, SearchInput } from './types';
import hand from '../../assets/examModels/hand-v7.json';

type Branch = { split: number; threshold: number; left: PolicyKind[]; right: PolicyKind[] };
export type HandModel = { models: Record<string, Branch> };

// All features are available before the first hand. Card names only match
// partners and fetch public data. They never become identifiers in the model.
export function v7HandFeatures(input: Pick<SearchInput, 'preset'>, catalog: Catalog, c: Candidate): number[] {
  let duo = 0, m3 = 0, multi = 0, partners = 0, level = 0, attack = 0, hp = 0, advantage = 0;
  const beats: Record<string,string> = { 火:'木', 木:'水', 水:'火' };
  const { preset } = input;
  const chars = c.cards.map(card => catalog[card.name].chara);
  for (let i=0;i<c.cards.length;i++) {
    const card = c.cards[i], data = catalog[card.name];
    const ratio = card.level/100;
    level += card.level;
    attack += (+data.atk || 0)*ratio;
    hp += (+data.hp || 0)*ratio;
    if (data.rare==='SSR' && card.selectedMagic.includes(2) && card.magicLevels[1]>=5 &&
      chars.some((name,j)=>j!==i && name===data.duo)) duo++;
    for (let j=1;j<=3;j++) if (chars.includes(data['buddy'+j+'c'])) partners++;
    for (const m of card.selectedMagic) {
      const key = 'magic'+m, element = data[key+'atr'];
      if (m===3) m3++;
      if (String(data[key+'pow']).includes('連')) multi++;
      if (beats[element]===preset.enemyElement) advantage++;
      if (beats[preset.enemyElement]===element) advantage--;
    }
  }
  return [duo,m3,multi,partners,level,attack/Math.max(1,preset.enemyHp),hp,advantage];
}

// The first policy maximizes mean clipped tournament reward. Subsequent
// policies are ordered by the upside still uncovered by the preceding ones.
export function v7Hand(input: SearchInput, catalog: Catalog, candidate: Candidate,
  model: HandModel = hand as unknown as HandModel): PolicyKind[] {
  const key = (candidate.cards.some(c=>c.support)?'unified/':'normal/')+input.preset.kind;
  const rule = model.models[key];
  if (!rule) return [candidate.policy];
  if (rule.split < 0) return rule.left.slice();
  const x = v7HandFeatures(input,catalog,candidate)[rule.split];
  return (x<=rule.threshold?rule.left:rule.right).slice();
}
