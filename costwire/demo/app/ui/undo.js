// Who pays for what can always be put back. Every change says so for a moment, and the list of
// changes keeps it for later.
import { post, refresh } from '../lib/api.js';
import { say } from './overlay.js';

async function turn(id, way) {
  try {
    await post(`/mapping/changes/${id}/${way}`);
    await refresh();
    say(way === 'undo' ? 'Undone' : 'Done again', { text: way === 'undo' ? 'Do it again' : 'Undo', run: () => turn(id, way === 'undo' ? 'redo' : 'undo') });
  } catch (error) {
    say(error.message);
  }
}
export const undo = (id) => turn(id, 'undo');
export const redo = (id) => turn(id, 'redo');

/** Say what happened to a change, with a way back. */
export const sayDone = (text, change) => say(text, change ? { text: 'Undo', run: () => undo(change) } : null);
