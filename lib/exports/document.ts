export type ExportCell = string | number | null;

export type ExportColumn = {
  key: string;
  header: string;
  numeric?: boolean;
};

export type ExportTable = {
  title: string;
  columns: ExportColumn[];
  rows: Record<string, ExportCell>[];
  totals?: boolean;
};

export type ExportFilter = {
  label: string;
  value: string;
};

export type ExportDocument = {
  title: string;
  filters: ExportFilter[];
  tables: ExportTable[];
};

export function filterValue(value: string, emptyLabel: string) {
  return value.trim() ? value.trim() : emptyLabel;
}
