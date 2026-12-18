import { afterEach, describe, expect, it } from "vitest";
import { SIDEBAR_SECTIONS, itemsText, loadFolded, saveFolded, toggleFolded } from "./sidebarSections";

describe("folded Sidebar sections (localStorage sidebar-folded)", () => {
  const g = globalThis as unknown as { localStorage?: unknown };
  const memory = () => {
    const store = new Map<string, string>();
    g.localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
    return store;
  };
  afterEach(() => { delete g.localStorage; });

  it("is empty (every section open) with no storage, a blocked store, or nothing saved", () => {
    delete g.localStorage;
    expect(loadFolded()).toEqual([]);
    g.localStorage = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } };
    expect(loadFolded()).toEqual([]);
    memory();
    expect(loadFolded()).toEqual([]);
  });
  it("reads corrupt or non-array values as empty", () => {
    const store = memory();
    for (const bad of ["{not json", "{\"a\":1}", "\"Helm\"", "7", "null"]) {
      store.set("sidebar-folded", bad);
      expect(loadFolded()).toEqual([]);
    }
  });
  it("drops unknown names, repeats and non-strings, and keeps Sidebar order", () => {
    const store = memory();
    store.set("sidebar-folded", JSON.stringify(["Helm", "Nope", "Networking", "Helm", 3, null]));
    expect(loadFolded()).toEqual(["Networking", "Helm"]);
  });
  it("saves and reads back", () => {
    const store = memory();
    saveFolded(["Networking", "GitOps"]);
    expect(store.get("sidebar-folded")).toBe("[\"Networking\",\"GitOps\"]");
    expect(loadFolded()).toEqual(["Networking", "GitOps"]);
    saveFolded([]);
    expect(loadFolded()).toEqual([]);
  });
  it("does not throw when the write is blocked or there is no storage", () => {
    g.localStorage = { getItem: () => null, setItem: () => { throw new Error("quota"); } };
    expect(() => saveFolded(["Helm"])).not.toThrow();
    delete g.localStorage;
    expect(() => saveFolded(["Helm"])).not.toThrow();
  });
});

describe("toggleFolded", () => {
  it("folds an open section and opens a folded one, without touching the input", () => {
    const before = ["Helm"] as const;
    expect(toggleFolded(before, "Networking")).toEqual(["Helm", "Networking"]);
    expect(toggleFolded(before, "Helm")).toEqual([]);
    expect(before).toEqual(["Helm"]);
  });
});

describe("itemsText", () => {
  it("says item for one and items otherwise", () => {
    expect(itemsText(1)).toBe("1 item");
    expect(itemsText(7)).toBe("7 items");
    expect(itemsText(0)).toBe("0 items");
  });
});

describe("SIDEBAR_SECTIONS", () => {
  it("names every section once", () => {
    expect(new Set(SIDEBAR_SECTIONS).size).toBe(SIDEBAR_SECTIONS.length);
    expect(SIDEBAR_SECTIONS).toContain("Service mesh");
  });
});
