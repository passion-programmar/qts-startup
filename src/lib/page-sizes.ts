/** The "per page" choices every table offers, and the one it starts on. */
export const tablePageSizes = [10, 25, 50, 100, 200, 500, 1000] as const;
export const defaultTablePageSize = 100;

/** A size from the URL when it is one of the choices, else the default. */
export function tablePageSize(value: number): number {
  return (tablePageSizes as readonly number[]).includes(value) ? value : defaultTablePageSize;
}
