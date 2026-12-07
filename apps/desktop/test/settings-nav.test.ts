import { describe, expect, it } from "vitest";
import {
  closeSettings,
  goTo,
  INITIAL_NAV,
  isMounted,
  moveSection,
  openSettings,
  SETTINGS_SECTIONS,
  toggleSettings,
} from "../src/renderer/screens/Settings/settings-nav";

describe("settings navigation", () => {
  it("starts on Studio with only Studio mounted", () => {
    expect(INITIAL_NAV.screen).toBe("studio");
    expect(isMounted(INITIAL_NAV, "studio")).toBe(true);
    expect(isMounted(INITIAL_NAV, "world")).toBe(false);
  });

  it("opening Settings remembers the screen it came from", () => {
    const fromWorld = openSettings(goTo(INITIAL_NAV, "world"));
    expect(fromWorld.screen).toBe("settings");
    expect(fromWorld.previous).toBe("world");
  });

  it("closing Settings returns to the previous screen and marks the return", () => {
    const back = closeSettings(openSettings(goTo(INITIAL_NAV, "world")));
    expect(back.screen).toBe("world");
    expect(back.from).toBe("settings");
  });

  it("keeps a visited screen mounted while Settings shows and after leaving it", () => {
    const s = openSettings(goTo(INITIAL_NAV, "world"));
    expect(isMounted(s, "world")).toBe(true);
    expect(isMounted(s, "studio")).toBe(true);
    expect(isMounted(goTo(closeSettings(s), "studio"), "world")).toBe(true);
  });

  it("toggle opens from a main screen and closes back to it", () => {
    const opened = toggleSettings(INITIAL_NAV);
    expect(opened.screen).toBe("settings");
    expect(toggleSettings(opened).screen).toBe("studio");
  });

  it("opening while already open and closing while closed change nothing", () => {
    const opened = openSettings(INITIAL_NAV);
    expect(openSettings(opened)).toBe(opened);
    expect(closeSettings(INITIAL_NAV)).toBe(INITIAL_NAV);
  });

  it("re-opening Settings never makes Settings its own previous screen", () => {
    const s = openSettings(openSettings(goTo(INITIAL_NAV, "world")));
    expect(closeSettings(s).screen).toBe("world");
  });

  it("picking a main screen from Settings leaves Settings for that screen", () => {
    const s = goTo(openSettings(INITIAL_NAV), "world");
    expect(s.screen).toBe("world");
    expect(s.from).toBe("settings");
  });

  it("a plain tab switch is not marked as a return from Settings", () => {
    expect(goTo(INITIAL_NAV, "world").from).toBe("studio");
  });
});

describe("settings sections", () => {
  it("lists General, Accounts, Roles, Media, About in that order", () => {
    expect(SETTINGS_SECTIONS.map((s) => s.label)).toEqual([
      "General",
      "Accounts",
      "Roles",
      "Media",
      "About",
    ]);
  });

  it("arrow keys move one section and stop at the ends", () => {
    expect(moveSection("general", "ArrowDown")).toBe("accounts");
    expect(moveSection("accounts", "ArrowUp")).toBe("general");
    expect(moveSection("general", "ArrowUp")).toBe("general");
    expect(moveSection("about", "ArrowDown")).toBe("about");
  });

  it("left and right arrows move too (the list is a row when the layout stacks)", () => {
    expect(moveSection("roles", "ArrowRight")).toBe("media");
    expect(moveSection("roles", "ArrowLeft")).toBe("accounts");
  });

  it("Home and End jump to the first and last section", () => {
    expect(moveSection("media", "Home")).toBe("general");
    expect(moveSection("roles", "End")).toBe("about");
  });

  it("other keys leave the section alone", () => {
    expect(moveSection("roles", "Enter")).toBe(null);
  });
});
