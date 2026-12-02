import type { StringKey } from '../../i18n';

export type SortField = 'name' | 'size' | 'date' | 'type';
/** The i18n key of each sort field's visible name. */
export const sortFieldLabelKey: Record<SortField, StringKey> = { name: 'sortFieldName', size: 'sortFieldSize', date: 'sortFieldDate', type: 'sortFieldType' };
export type SortOrder = { field: SortField; ascending: boolean };
export const defaultSort = (): SortOrder => ({ field: 'name', ascending: true });
export type EntryDensity = 'comfortable' | 'compact';
