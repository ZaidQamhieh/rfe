/** Times and dates as the backup pages write them. */
export const clockTime = (at: number): string => {
  const d = new Date(at);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

export const monthName = (d: Date): string => d.toLocaleDateString('en', { month: 'long' });
export const shortDate = (d: Date): string => d.toLocaleDateString('en', { day: 'numeric', month: 'long' });
