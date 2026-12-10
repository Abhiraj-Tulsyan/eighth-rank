/** Bundled data that is loaded the first time it is needed, then kept. */
export interface DataLoader<T> {
  (): Promise<T>;
  /** The data, if it has already been loaded. */
  current(): T | null;
}

export function loadOnce<T>(load: () => Promise<T>): DataLoader<T> {
  let promise: Promise<T> | null = null;
  let value: T | null = null;
  const get = (() => {
    promise ??= load().then((loaded) => {
      value = loaded;
      return loaded;
    });
    return promise;
  }) as DataLoader<T>;
  get.current = () => value;
  return get;
}
