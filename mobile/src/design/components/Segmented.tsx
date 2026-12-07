import { RadioCard } from './Radio';

/** Ring has no segmented controls: the same choice is a card of radio rows. Kept under its old name for its callers. */
export function Segmented({ options, selectedIndex, onChange }: { options: string[]; selectedIndex: number; onChange: (i: number) => void }) {
  return <RadioCard options={options.map((label) => ({ label }))} selectedIndex={selectedIndex} onChange={onChange} />;
}
