import { readVersionedStorage, writeVersionedStorage } from '@/storage/versionedStorage';
import { isSimulatorTargetAttribute } from '@/utils/simulatorAttributes';
import LZString from 'lz-string';

const STORAGE_VERSION = 1;
const SIMULATOR_STATE_KEY = 'twstSimulatorState';
const EXAM_SIMULATOR_IMPORT_KEY = 'twstExamSimulatorImport';
const DECK_SIMULATOR_IMPORT_KEY = 'twstDeckSimulatorImport';
const SAVED_DECKS_KEY = 'twst_saved_decks';
const AUTO_SAVE_KEY = 'twst_autosave_deck';

export interface SimulatorWindowState {
  deckCharacters: any[];
  selectedAttribute: string;
  selectedOpponentAttribute?: string;
}

interface SimulatorTransfer {
  mode: 'deck' | 'result' | 'exam';
  deckCharacters: any[];
  selectedAttribute: string;
}

type LegacyImport = Partial<SimulatorTransfer> & { id: string };
const TRANSFER_PREFIX = '#simulator-inline-v1-';
// Bound decompression of links supplied from outside the app.
const MAX_TRANSFER_LENGTH = 16 * 1024;
export const INLINE_SIMULATOR_TRANSFER = 'inline';

export function loadSimulatorWindowState() {
  return readVersionedStorage<SimulatorWindowState>(SIMULATOR_STATE_KEY, STORAGE_VERSION);
}

export function saveSimulatorWindowState(state: SimulatorWindowState) {
  writeVersionedStorage(SIMULATOR_STATE_KEY, STORAGE_VERSION, state);
}

// Keep each tab's snapshot in its own fragment, even when browser storage is full.
export function createSimulatorTransfer(state: SimulatorTransfer): string {
  return TRANSFER_PREFIX + LZString.compressToEncodedURIComponent(JSON.stringify(state));
}

function validTransferCard(card: any): boolean {
  if (!card || typeof card !== 'object' || Array.isArray(card)) return false;
  if (Object.keys(card).length === 0) return true; // Empty slot
  if (typeof card.name !== 'string' || !card.name || !Number.isFinite(card.level)
    || !Number.isInteger(card.totsu) || card.totsu < 0 || card.totsu > 4) return false;
  for (const key of ['hp', 'atk', 'originalMaxHP', 'originalMaxATK', 'buddy1Lv', 'buddy2Lv', 'buddy3Lv']) {
    if (card[key] !== undefined && !Number.isFinite(card[key])) return false;
  }
  for (const i of [1, 2, 3]) {
    if (typeof card[`isM${i}Selected`] !== 'boolean' || !Number.isFinite(card[`magic${i}Lv`])) return false;
  }
  return card.buffs === undefined || (Array.isArray(card.buffs) && card.buffs.every((buff: any) =>
    typeof buff?.magicOption === 'string' && typeof buff.buffOption === 'string'
    && typeof buff.powerOption === 'string' && Number.isFinite(buff.levelOption)
    && (buff.rateOverride === undefined || Number.isFinite(buff.rateOverride))));
}

export function loadSimulatorTransfer(target: 'deck' | 'exam', id: string, hash: string): SimulatorTransfer | null {
  try {
    if (id === INLINE_SIMULATOR_TRANSFER) {
      if (!hash.startsWith(TRANSFER_PREFIX) || hash.length > MAX_TRANSFER_LENGTH) return null;
      const raw = LZString.decompressFromEncodedURIComponent(hash.slice(TRANSFER_PREFIX.length));
      if (!raw) return null;
      const state = JSON.parse(raw) as SimulatorTransfer;
      if (target === 'exam' ? state?.mode !== 'exam' : state?.mode !== 'deck' && state?.mode !== 'result') return null;
      if (state.selectedAttribute !== '対全' && !isSimulatorTargetAttribute(state.selectedAttribute)) return null;
      if (!Array.isArray(state.deckCharacters) || state.deckCharacters.length !== 5
        || !state.deckCharacters.every(validTransferCard)) return null;
      return state;
    }

    // Old ID links referenced either a single snapshot or a map of recent imports.
    const key = target === 'exam' ? EXAM_SIMULATOR_IMPORT_KEY : DECK_SIMULATOR_IMPORT_KEY;
    const stored = readVersionedStorage<LegacyImport | { imports: Record<string, LegacyImport> }>(key, STORAGE_VERSION);
    if (!stored) return null;
    const state = 'imports' in stored ? stored.imports[id] : stored;
    if (state?.id !== id || !Array.isArray(state.deckCharacters)) return null;
    return {
      mode: target === 'exam' ? 'exam' : state.mode === 'result' ? 'result' : 'deck',
      deckCharacters: state.deckCharacters,
      selectedAttribute: state.selectedAttribute || '対全',
    };
  } catch {
    return null;
  }
}

export function loadStoredSavedDecks<T>() {
  return readVersionedStorage<T[]>(SAVED_DECKS_KEY, STORAGE_VERSION) ?? [];
}

export function saveStoredSavedDecks<T>(decks: T[]) {
  writeVersionedStorage(SAVED_DECKS_KEY, STORAGE_VERSION, decks);
}

export function loadStoredAutoSaveDeck<T>() {
  return readVersionedStorage<T>(AUTO_SAVE_KEY, STORAGE_VERSION);
}

export function saveStoredAutoSaveDeck<T>(deck: T) {
  writeVersionedStorage(AUTO_SAVE_KEY, STORAGE_VERSION, deck);
}
