import { describe, expect, it } from "vitest";
import type {
  CommandCenterContribution,
  CommandCenterIconProps,
  CommandCenterRegistrationOwner,
} from "./contributions";
import { createCommandCenterRegistry } from "./registry";

const NOOP = () => undefined;
function IconA(_props: CommandCenterIconProps) {
  return null;
}
function IconB(_props: CommandCenterIconProps) {
  return null;
}

type ActionPresentation = Extract<CommandCenterContribution["presentation"], { kind: "action" }>;
type ChoicePresentation = Extract<CommandCenterContribution["presentation"], { kind: "choice" }>;
type ContributionOverrides = Partial<Omit<CommandCenterContribution, "presentation">>;

function action(
  id: string,
  rank: number,
  overrides: ContributionOverrides & { presentation?: ActionPresentation } = {},
): CommandCenterContribution {
  const { presentation, ...rest } = overrides;
  return {
    id,
    group: "actions",
    groupRank: 0,
    rank,
    keywords: [],
    visibility: "always",
    run: NOOP,
    ...rest,
    presentation: presentation ?? { kind: "action", title: id },
  };
}

function choice(
  id: string,
  rank: number,
  overrides: ContributionOverrides & {
    presentation?: Partial<Omit<ChoicePresentation, "kind">>;
  } = {},
): CommandCenterContribution {
  const { presentation, ...rest } = overrides;
  const path: ChoicePresentation["path"] = ["Theme", id];
  return {
    id,
    group: "choices",
    groupRank: 1,
    rank,
    keywords: [],
    visibility: "always",
    run: NOOP,
    ...rest,
    presentation: {
      kind: "choice",
      path,
      selected: false,
      ...presentation,
    },
  };
}

function owner(sourceId: string): CommandCenterRegistrationOwner {
  return { sourceId, token: Symbol(sourceId) };
}

describe("Command Center registry", () => {
  it("atomically replaces a source and preserves a no-op snapshot", () => {
    const registry = createCommandCenterRegistry();
    const source = owner("root");
    const first = [action("first", 0)];
    let notifications = 0;
    registry.subscribe(() => {
      notifications += 1;
    });

    registry.replace({ owner: source, contributions: first });
    const snapshot = registry.getSnapshot();
    registry.replace({ owner: source, contributions: first });
    expect(registry.getSnapshot()).toBe(snapshot);
    expect(notifications).toBe(1);

    registry.replace({ owner: source, contributions: [action("second", 0)] });
    expect(registry.getSnapshot().contributions.map((item) => item.id)).toEqual(["root:second"]);
    expect(notifications).toBe(2);
  });

  it("preserves snapshot identity when equivalent contributions use fresh objects", () => {
    const registry = createCommandCenterRegistry();
    const sourceA = owner("a");
    const sourceB = owner("b");
    let notifications = 0;
    registry.subscribe(() => {
      notifications += 1;
    });

    const makeItems = () => [
      action("first", 0, {
        keywords: ["alpha", "beta"],
        presentation: {
          kind: "action",
          title: "First",
          subtitle: "Sub",
          sectionTitle: "Sec",
          icon: IconA,
          shortcutKeys: [
            ["mod", "p"],
            ["g", "f"],
          ],
        },
      }),
      choice("theme", 2, {
        presentation: { path: ["Theme", "Dark"], icon: IconA, selected: true, testId: "dark" },
      }),
    ];

    registry.replace({ owner: sourceA, contributions: makeItems() });
    registry.replace({ owner: sourceB, contributions: [action("other", 0)] });
    const snapshot = registry.getSnapshot();
    const notificationsBefore = notifications;

    // Replacing with equivalent fresh objects/arrays must not publish or reallocate.
    registry.replace({ owner: sourceA, contributions: makeItems() });
    expect(registry.getSnapshot()).toBe(snapshot);
    expect(notifications).toBe(notificationsBefore);
  });

  it("publishes when any single contribution field, callback, or order changes", () => {
    const basePresentation: ActionPresentation = {
      kind: "action",
      title: "Title",
      subtitle: "Subtitle",
      sectionTitle: "Section",
      icon: IconA,
      shortcutKeys: [["mod", "a"]],
    };
    const base = action("item", 0, {
      keywords: ["one", "two"],
      presentation: basePresentation,
    });
    const baseChoicePresentation: ChoicePresentation = {
      kind: "choice",
      path: ["A", "B"],
      icon: IconA,
      selected: false,
      testId: "c1",
    };
    const baseChoice = choice("c", 0, { presentation: baseChoicePresentation });

    const assertSingleFieldPublishes = (
      baseline: CommandCenterContribution,
      next: CommandCenterContribution,
    ) => {
      const registry = createCommandCenterRegistry();
      const source = owner("root");
      let notifications = 0;
      registry.subscribe(() => {
        notifications += 1;
      });
      registry.replace({ owner: source, contributions: [baseline] });
      const prevSnapshot = registry.getSnapshot();

      registry.replace({ owner: source, contributions: [next] });
      expect(notifications).toBe(2);
      expect(registry.getSnapshot()).not.toBe(prevSnapshot);
    };

    const variants: Array<[CommandCenterContribution, CommandCenterContribution]> = [
      [base, { ...base, group: "other" }],
      [base, { ...base, groupRank: 2 }],
      [base, { ...base, rank: 3 }],
      [base, { ...base, keywords: ["two", "one"] }],
      [base, { ...base, keywords: ["one"] }],
      [base, { ...base, visibility: "query" }],
      [base, { ...base, run: () => undefined }],
      [base, { ...base, presentation: { ...basePresentation, title: "Changed" } }],
      [base, { ...base, presentation: { ...basePresentation, subtitle: "Changed" } }],
      [base, { ...base, presentation: { ...basePresentation, sectionTitle: "Other" } }],
      [base, { ...base, presentation: { ...basePresentation, icon: IconB } }],
      [base, { ...base, presentation: { ...basePresentation, shortcutKeys: [["mod", "b"]] } }],
      [base, baseChoice],
      [
        baseChoice,
        { ...baseChoice, presentation: { ...baseChoicePresentation, path: ["A", "C"] } },
      ],
      [baseChoice, { ...baseChoice, presentation: { ...baseChoicePresentation, icon: IconB } }],
      [baseChoice, { ...baseChoice, presentation: { ...baseChoicePresentation, selected: true } }],
      [baseChoice, { ...baseChoice, presentation: { ...baseChoicePresentation, testId: "c2" } }],
    ];

    for (const [baseline, next] of variants) {
      assertSingleFieldPublishes(baseline, next);
    }
  });

  it("does not let stale cleanup remove a replacement owner", () => {
    const registry = createCommandCenterRegistry();
    const stale = owner("draft:tab");
    const current = owner("draft:tab");
    registry.replace({ owner: stale, contributions: [action("old", 0)] });
    registry.replace({ owner: current, contributions: [action("new", 0)] });

    registry.remove(stale);
    expect(registry.getSnapshot().contributions.map((item) => item.id)).toEqual(["draft:tab:new"]);
    registry.remove(current);
    expect(registry.getSnapshot().contributions).toEqual([]);
  });

  it("orders independently of registration order and rejects duplicate active ids", () => {
    const registry = createCommandCenterRegistry();
    registry.replace({ owner: owner("later"), contributions: [action("z", 2)] });
    registry.replace({ owner: owner("earlier"), contributions: [action("a", 1)] });
    expect(registry.getSnapshot().contributions.map((item) => item.id)).toEqual([
      "earlier:a",
      "later:z",
    ]);

    const duplicateOwner = owner("duplicate");
    expect(() =>
      registry.replace({
        owner: duplicateOwner,
        contributions: [action("same", 0), action("same", 1)],
      }),
    ).toThrow("Duplicate Command Center contribution id: duplicate:same");
  });
});
