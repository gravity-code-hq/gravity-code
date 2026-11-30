import React, { act, useCallback, useMemo, useRef, useState, type FormEvent } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";
import { useComposerHeight } from "./height.web";

it("keeps height measurement bounded when editing a long multiline draft", () => {
  function Composer() {
    const textarea = useRef<HTMLTextAreaElement>(null);
    const [value, setValue] = useState("");
    const sizing = useComposerHeight({
      value,
      textareaRef: textarea,
      minHeight: 24,
      maxHeight: 96,
    });
    if (sizing.mode !== "measured") throw new Error("Expected web height measurement");

    const { onTextChange } = sizing;
    const edit = useCallback(
      (event: FormEvent<HTMLTextAreaElement>) => {
        const next = event.currentTarget.value;
        onTextChange("", next);
        setValue(next);
      },
      [onTextChange],
    );
    const style = useMemo(
      () => ({ height: Number(sizing.style.height), width: 400, lineHeight: "20px" }),
      [sizing.style.height],
    );

    return <textarea ref={textarea} onInput={edit} style={style} />;
  }

  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    act(() => root.render(<Composer />));
    const editor = container.querySelector("textarea")!;
    const draft = "Review the resulting change.\n".repeat(9_000);

    function replaceText(text: string) {
      act(() => {
        editor.value = text;
        editor.dispatchEvent(new InputEvent("input", { bubbles: true }));
      });
    }

    replaceText(draft);
    replaceText(draft + "x");

    expect(editor.value).toBe(draft + "x");
    expect(editor.style.height).toBe("96px");
    const measurement = document.querySelector<HTMLTextAreaElement>(
      'textarea[aria-hidden="true"]',
    )!;
    expect(measurement.value.length).toBeLessThan(400);

    replaceText("Short draft");
    expect(editor.style.height).toBe("24px");
  } finally {
    act(() => root.unmount());
    container.remove();
  }
});
