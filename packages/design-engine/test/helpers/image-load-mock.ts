/**
 * jsdom does not perform real network image loads: setting
 * `HTMLImageElement.src` to a non-empty string never fires `load`/`error`
 * by default, which would leave `fabric.util.loadImage` (used by
 * `FabricImage.setSrc` and by `loadFromJSON`) pending forever in tests.
 *
 * This patches `HTMLImageElement.prototype.src` for the duration of a test
 * so every assignment resolves on a microtask, simulating a successful
 * load — good enough for tests that assert on *which URL* got loaded, not
 * on real pixel content. Call the returned restore function in `afterEach`.
 */
export function installImageLoadMock(): () => void {
  const descriptor =
    Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src') ??
    Object.getOwnPropertyDescriptor(
      Object.getPrototypeOf(HTMLImageElement.prototype) as object,
      'src',
    );
  if (!descriptor || !descriptor.get || !descriptor.set) {
    throw new Error(
      'installImageLoadMock: HTMLImageElement.prototype.src has no accessor descriptor in this jsdom build',
    );
  }
  const originalGet = descriptor.get;
  const originalSet = descriptor.set;

  Object.defineProperty(HTMLImageElement.prototype, 'src', {
    configurable: true,
    enumerable: descriptor.enumerable,
    get(this: HTMLImageElement) {
      return originalGet.call(this) as string;
    },
    set(this: HTMLImageElement, value: string) {
      originalSet.call(this, value);
      if (!value) return; // fabric's loadImage resolves synchronously for an empty src.
      queueMicrotask(() => {
        this.dispatchEvent(new Event('load'));
      });
    },
  });

  return () => {
    Object.defineProperty(HTMLImageElement.prototype, 'src', descriptor);
  };
}
