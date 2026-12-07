import en from './en.json';

/** IXDESIGN Law 9: explanatory text is at most 8 words; a plural counts as its "other" branch. */
test('no interface string is longer than 8 words', () => {
  const words = (v: string) => v.replace(/\{\w+, plural,.*?other\{((?:[^{}]|\{\w+\})*)\}\}/g, '$1').trim().split(/\s+/).length;
  const long = Object.entries(en).filter(([, v]) => typeof v === 'string' && words(v) > 8);
  expect(long.map(([k]) => k)).toEqual([]);
});
