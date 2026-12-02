/** Local, non-secret id for a transfer journal entry. [prefix] tells the kind apart (`u` upload, `d` download). */
export const newTransferId = (prefix: string) => `${prefix}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

const ID_TIME = /^[a-z]([0-9a-z]{8})/;

/** The time a transfer id was made, in ms since the epoch, read from the base-36 part after the kind letter; NaN for an id without it (photo backup ids). */
export const timeOfTransferId = (id: string): number => {
  const m = ID_TIME.exec(id);
  return m ? parseInt(m[1], 36) : NaN;
};
