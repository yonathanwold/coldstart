/** What every page of the app has in common. */

export interface View {
  /** For the browser's tab. */
  title: string;
  element: HTMLElement;
  /** Buttons that go in the bar at the top. */
  actions?: HTMLElement[];
  /** There is more to show. */
  changed?(): void;
  /** The window has another size, or the letters do. */
  resized?(): void;
  /** Draws a frame. `step` is the seconds since the last one. */
  frame?(step: number): void;
  key?(event: KeyboardEvent): void;
  leave?(): void;
}
