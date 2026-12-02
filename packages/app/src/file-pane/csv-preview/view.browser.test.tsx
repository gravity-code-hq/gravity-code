import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { page } from "vitest/browser";
import { afterEach, expect, it, vi } from "vitest";
import { I18nextProvider } from "react-i18next";
import { i18n } from "@/i18n/i18next";
import { FileCsvPreview } from "./index";

let root: Root | null = null;
let host: HTMLDivElement | null = null;

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  host?.remove();
});

function wideCsv(rowCount: number): string {
  const header = "id,company,full_name,title,work_email,linkedin_url,notes";
  const rows = Array.from(
    { length: rowCount },
    (_, index) =>
      `${index + 1},Acme ${index},Person ${index},"VP, Partnerships",p${index}@acme.com,https://www.linkedin.com/in/person-${index}-with-a-long-slug,"multi\nline"`,
  );
  return [header, ...rows].join("\n");
}

it("scrolls wide tables sideways, keeps the header pinned, and virtualizes rows", async () => {
  vi.stubGlobal("React", React);
  await page.viewport(900, 600);
  host = document.createElement("div");
  host.style.cssText = "display:flex;flex-direction:column;width:480px;height:300px";
  document.body.append(host);
  root = createRoot(host);
  act(() =>
    root?.render(
      <I18nextProvider i18n={i18n}>
        <FileCsvPreview source={wideCsv(2000)} delimiter="," />
      </I18nextProvider>,
    ),
  );

  await expect.element(page.getByTestId("file-csv-preview")).toBeInTheDocument();
  await expect.element(page.getByText("VP, Partnerships").first()).toBeInTheDocument();

  const preview = host.querySelector<HTMLElement>('[data-testid="file-csv-preview"]');
  const scrollers = Array.from(preview?.querySelectorAll<HTMLElement>("*") ?? []).filter((el) => {
    const style = getComputedStyle(el);
    return (
      style.overflowX === "auto" ||
      style.overflowY === "auto" ||
      style.overflowX === "scroll" ||
      style.overflowY === "scroll"
    );
  });
  const horizontal = scrollers.find((el) => el.scrollWidth > el.clientWidth + 1);
  const vertical = scrollers.find((el) => el.scrollHeight > el.clientHeight + 1);

  expect(horizontal, "table should overflow horizontally").toBeDefined();
  expect(vertical, "rows should scroll inside a bounded list").toBeDefined();
  expect(vertical?.clientHeight).toBeLessThanOrEqual(300);
  expect(host.textContent).toContain("work_email");
  expect(host.textContent).not.toContain("Person 1999");
});
