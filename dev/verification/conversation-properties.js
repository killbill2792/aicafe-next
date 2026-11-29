import { always } from "@antithesishq/bombadil";
import {
  actions,
  extract,
  registerCustomAction,
} from "@antithesishq/bombadil/browser";

const layout = extract(({ document, window }) => ({
  width: window.innerWidth,
  contentWidth: document.documentElement.scrollWidth,
  drawerOpen: Boolean(document.querySelector("dialog[open]")),
  drawerFocused: Boolean(document.activeElement?.closest("dialog[open]")),
  composerHeight:
    document.querySelector(".composer")?.getBoundingClientRect().height ?? 0,
  composing: Boolean(document.querySelector(".composer textarea")?.value),
}));

export const fitsViewport = always(
  () => layout.current.contentWidth <= layout.current.width,
);
export const drawerContainsFocus = always(
  () => !layout.current.drawerOpen || layout.current.drawerFocused,
);
export const compactWhenEmpty = always(
  () => layout.current.composing || layout.current.composerHeight <= 56,
);

const signIn = registerCustomAction("signInToFixture", async (document) => {
  const form = document.querySelector(".signin form");
  if (!form) return;
  form.querySelector('input[name="email"]').value = "owner@example.test";
  form.querySelector('input[name="password"]').value = "fixture-only";
  form.requestSubmit();
});

const open = registerCustomAction(
  "openWorkspaceNavigation",
  async (document) => {
    document.querySelector(".mobile-navigation")?.click();
  },
);

const choose = registerCustomAction(
  "selectNavigationItem",
  async (document, index) => {
    const options = document.querySelectorAll("dialog[open] nav button");
    options[index % options.length]?.click();
  },
);

const close = registerCustomAction(
  "closeWorkspaceNavigation",
  async (document) => {
    document
      .querySelector('dialog[open] button[aria-label="Close navigation"]')
      ?.click();
  },
);

const ui = extract(({ document }) => ({
  canSignIn: Boolean(document.querySelector(".signin form")),
  navigation: Boolean(document.querySelector(".mobile-navigation")),
  options: document.querySelectorAll("dialog[open] nav button").length,
}));

export const drive = actions(() => {
  if (ui.current.canSignIn) return [signIn()];
  if (ui.current.options > 0) {
    return [
      close(),
      ...Array.from({ length: ui.current.options }, (_, index) =>
        choose(index),
      ),
    ];
  }
  return ui.current.navigation ? [open()] : [signIn()];
});
