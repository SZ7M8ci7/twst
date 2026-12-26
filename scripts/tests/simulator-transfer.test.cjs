const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/exam-runtime.cjs');

// The isolated module has no window or browser storage.
const { createSimulatorTransfer, loadSimulatorTransfer, INLINE_SIMULATOR_TRANSFER } = load('src/storage/simulatorStorage.ts');
const read = (target, hash) => loadSimulatorTransfer(target, INLINE_SIMULATOR_TRANSFER, hash);
const card = {
  name: 'azul_dormitory', level: 120, totsu: 4, hp: 12345, atk: 6789,
  magic1Lv: 9, magic2Lv: 10, magic3Lv: 7, buddy1Lv: 5, buddy2Lv: 7, buddy3Lv: 10,
  isM1Selected: false, isM2Selected: true, isM3Selected: true,
};
const state = { mode: 'deck', selectedAttribute: '対全', deckCharacters: [card, {}, {}, {}, {}] };

test('independent links preserve slot order and result effects without browser storage', () => {
  const original = createSimulatorTransfer(state);
  const result = {
    ...state, mode: 'result', selectedAttribute: '対水',
    deckCharacters: [{}, {}, {}, {}, {
      ...card, magic2Power: 'デュオ', suppressBuddyGeneratedBuffs: true, resultSnapshot: true,
      buffs: [
        { magicOption: 'M2', buffOption: 'ダメージDOWN', powerOption: '中', levelOption: 10,
          rateOverride: -12.5, isManuallyAdded: true, isResultSnapshot: true },
        { magicOption: 'M3', buffOption: '継続回復', powerOption: '小', levelOption: 7,
          isBuddyGenerated: true, isResultSnapshot: true },
      ],
    }],
  };
  const snapshot = createSimulatorTransfer(result);
  assert.deepEqual(structuredClone(read('deck', snapshot)), result);
  assert.deepEqual(structuredClone(read('deck', original)), state);
  assert.equal(read('exam', snapshot), null);
  const reverse = createSimulatorTransfer({ ...state, mode: 'exam' });
  assert.equal(read('exam', reverse).deckCharacters[0].level, 120);
  assert.equal(read('deck', reverse), null);
});

test('invalid links never load a different deck', () => {
  const hash = createSimulatorTransfer(state);
  for (const invalid of ['', '#unrelated', hash.slice(0, -20), hash.replace('-v1-', '-v2-'),
    createSimulatorTransfer({ ...state, mode: 'unknown' }),
    createSimulatorTransfer({ ...state, deckCharacters: [card] }),
    createSimulatorTransfer({ ...state, selectedAttribute: 'invalid' }),
    ...[null, 'bad', { ...card, totsu: -1 }, { ...card, level: null }, { ...card, buffs: [null] }]
      .map(value => createSimulatorTransfer({ ...state, deckCharacters: [card, {}, value, {}, {}] })),
  ]) assert.equal(read('deck', invalid), null);
});
