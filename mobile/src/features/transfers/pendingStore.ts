import { keyValue } from '../../services';
import { PendingChanges } from './pendingChanges';

/** The app's one queue of file changes waiting for their computers. */
export const pendingChanges = new PendingChanges({
  get: (k) => keyValue.get(k),
  set: (k, v) => keyValue.set(k, v),
  remove: (k) => keyValue.remove(k),
});
