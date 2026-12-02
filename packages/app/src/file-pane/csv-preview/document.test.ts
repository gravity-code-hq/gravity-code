import { describe, expect, it } from "vitest";
import {
  csvDelimiterForPath,
  estimateColumnWidths,
  parseCsvPreviewDocument,
  parseDelimitedRows,
} from "./document";

describe("parseDelimitedRows", () => {
  it("splits plain rows and ignores the trailing newline", () => {
    expect(parseDelimitedRows("a,b,c\n1,2,3\n", ",")).toEqual([
      ["a", "b", "c"],
      ["1", "2", "3"],
    ]);
  });

  it("keeps delimiters, newlines and escaped quotes inside quoted fields", () => {
    expect(
      parseDelimitedRows('name,title\nChris,"VP, GovCon"\nJo,"line\none ""quoted"""\n', ","),
    ).toEqual([
      ["name", "title"],
      ["Chris", "VP, GovCon"],
      ["Jo", 'line\none "quoted"'],
    ]);
  });

  it("handles CRLF, a BOM, empty fields and blank lines", () => {
    expect(parseDelimitedRows("﻿a,b\r\n,,\r\n\r\nx,\r\n", ",")).toEqual([
      ["a", "b"],
      ["", "", ""],
      ["x", ""],
    ]);
  });

  it("reads a stray quote mid-field as text", () => {
    expect(parseDelimitedRows('a,5" screen,c', ",")).toEqual([["a", '5" screen', "c"]]);
  });

  it("parses tab-separated values", () => {
    expect(parseDelimitedRows("a\tb, c\n1\t2", "\t")).toEqual([
      ["a", "b, c"],
      ["1", "2"],
    ]);
  });
});

describe("parseCsvPreviewDocument", () => {
  it("separates the header and widens to the longest row", () => {
    expect(
      parseCsvPreviewDocument({ source: "a,b\n1,2,3\n4\n", delimiter: ",", maxRows: 10 }),
    ).toEqual({
      header: ["a", "b"],
      rows: [["1", "2", "3"], ["4"]],
      columnCount: 3,
      truncatedRowCount: 0,
    });
  });

  it("caps rows and reports how many were dropped", () => {
    const document = parseCsvPreviewDocument({
      source: "h\n1\n2\n3\n",
      delimiter: ",",
      maxRows: 2,
    });
    expect(document.rows).toEqual([["1"], ["2"]]);
    expect(document.truncatedRowCount).toBe(1);
  });
});

describe("estimateColumnWidths", () => {
  it("sizes each column to its longest sampled cell within the clamp", () => {
    const document = parseCsvPreviewDocument({
      source: `id,url\n1,${"x".repeat(200)}\n`,
      delimiter: ",",
      maxRows: 10,
    });
    expect(estimateColumnWidths({ document, minChars: 4, maxChars: 48, sampleRows: 10 })).toEqual([
      4, 48,
    ]);
  });
});

describe("csvDelimiterForPath", () => {
  it("uses tabs for .tsv and commas otherwise", () => {
    expect(csvDelimiterForPath("export.TSV")).toBe("\t");
    expect(csvDelimiterForPath("leads.csv")).toBe(",");
  });
});
