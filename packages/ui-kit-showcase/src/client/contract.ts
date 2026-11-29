// Types only: what the showcase's registration hands its React component.

/** What the registration's `inject` factory hands over. Built once in `apply`. */
export interface ShowcaseInjected {
  /** Put dsh on its light or dark theme. */
  setScheme(this: void, scheme: "light" | "dark"): void;
}
