import { lazy, type ComponentProps, type ComponentType, type LazyExoticComponent } from "react";

/** How to start over each part whose download failed. */
const failed = new Set<() => void>();

/**
 * Lets every part loaded with `lazyRetry` whose download failed download again on its next
 * render. Called by "Try again" (`LoadBoundary`); never automatically, so a failure while
 * offline does not turn into repeated downloads.
 */
export function retryFailedLoads() {
  for (const reset of failed) reset();
  failed.clear();
}

/**
 * `React.lazy`, except that a failed download can be tried again. `lazy` keeps the rejected
 * promise forever, so after one failure (offline with no service worker, spec 007) the part
 * could never load in that tab.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the same bound as React.lazy
export function lazyRetry<T extends ComponentType<any>>(load: () => Promise<{ default: T }>): ComponentType<ComponentProps<T>> {
  const make = (): LazyExoticComponent<T> =>
    lazy(() =>
      load().catch((error: unknown): never => {
        failed.add(reset);
        throw error;
      }),
    );
  let current = make();
  function reset() {
    current = make();
  }
  return function LazyRetry(props: ComponentProps<T>) {
    const Current = current as unknown as ComponentType<ComponentProps<T>>;
    return <Current {...props} />;
  };
}
