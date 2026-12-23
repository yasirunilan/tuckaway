import { isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { EMPTY_DRAFT, INITIAL_SAVE_STATE, type ChosenImage, type SaveState } from "@/lib/save/state";

// The add form's part in letting image previews go (USE-43): every preview it
// makes is handed to the shared keeper, and removing the image lets that one
// go. The keeper's rules are tested in src/lib/save/previews.test.ts; this
// fails if the form stops calling it.
//
// There is no browser here, so the components are called as plain functions:
// React is mocked so that state is its first value, a ref starts empty and an
// effect runs at once. The form's own handlers are then called as the file
// picker and the Remove button would call them.

const save = vi.hoisted(() => ({
  state: null as unknown as SaveState,
  previews: { track: vi.fn(), release: vi.fn(), ownerIs: vi.fn() },
  shrunk: null as { blob: Blob; contentType: "image/webp"; width: number; height: number } | null,
}));

vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useState: (initial: unknown) => [typeof initial === "function" ? (initial as () => unknown)() : initial, () => {}],
  useRef: (initial: unknown) => ({ current: initial }),
  useEffect: (effect: () => void) => void effect(),
  useLayoutEffect: (effect: () => void) => void effect(),
  useEffectEvent: (event: unknown) => event,
  // The clock the limit messages read (USE-102): the browser's value.
  useSyncExternalStore: (_subscribe: unknown, browser: () => unknown) => browser(),
}));
vi.mock("./save-provider", () => ({ useSave: () => ({ state: save.state, dispatch: vi.fn(), previews: save.previews }) }));
vi.mock("@/lib/save/shrink", () => ({ shrinkImage: async () => save.shrunk }));

const { AddControl } = await import("./add-control");

type Element = ReactElement<Record<string, unknown>>;

/** The first element in a tree that passes `test`, looking through children without rendering anything. */
function find(node: ReactNode, test: (element: Element) => boolean): Element | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = find(child, test);
      if (found) return found;
    }
    return null;
  }
  if (!isValidElement(node)) return null;
  const element = node as Element;
  if (test(element)) return element;
  return find(element.props.children as ReactNode, test);
}

/** The add form as the sheet draws it for the current state. */
function form(): ReactNode {
  const sheet = find(AddControl(), (element) => typeof element.props.onDraft === "function");
  expect(sheet).not.toBeNull();
  return (sheet!.type as (props: Record<string, unknown>) => ReactNode)(sheet!.props);
}

const PREVIEW = "blob:made-for-this-draft";

beforeEach(() => {
  save.state = { ...INITIAL_SAVE_STATE, owner: "11111111-1111-4111-8111-111111111111", open: true };
  save.previews.track.mockClear();
  save.previews.release.mockClear();
  save.shrunk = { blob: new Blob(["x"], { type: "image/webp" }), contentType: "image/webp", width: 10, height: 10 };
  vi.spyOn(URL, "createObjectURL").mockReturnValue(PREVIEW);
});

afterEach(() => {
  vi.restoreAllMocks();
});

async function chooseFile() {
  const picker = find(form(), (element) => element.type === "input" && element.props.type === "file");
  expect(picker).not.toBeNull();
  (picker!.props.onChange as (event: unknown) => void)({ target: { files: [new File(["x"], "photo.jpg", { type: "image/jpeg" })], value: "photo.jpg" } });
  // The image is shrunk first, which takes a turn of the event loop.
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("the add form", () => {
  it("hands the keeper the preview it makes for a chosen image", async () => {
    await chooseFile();
    expect(URL.createObjectURL).toHaveBeenCalledOnce();
    expect(save.previews.track.mock.calls).toEqual([[PREVIEW]]);
  });

  it("makes no preview, and hands over none, for a file that cannot be used", async () => {
    save.shrunk = null;
    await chooseFile();
    expect(URL.createObjectURL).not.toHaveBeenCalled();
    expect(save.previews.track).not.toHaveBeenCalled();
  });

  it("lets go of the image's preview when the image is removed", () => {
    const image: ChosenImage = { blob: new Blob(["x"]), contentType: "image/webp", width: 10, height: 10, small: null, previewUrl: PREVIEW };
    save.state = { ...save.state, draft: { ...EMPTY_DRAFT, image } };
    const remove = find(form(), (element) => element.props.children === "Remove");
    expect(remove).not.toBeNull();
    (remove!.props.onClick as () => void)();
    expect(save.previews.release.mock.calls).toEqual([[PREVIEW]]);
  });
});
