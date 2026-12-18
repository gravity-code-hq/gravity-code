import { defineLanguageFacet, Language, StreamLanguage } from "@codemirror/language";
import type { StreamParser } from "@codemirror/language";
import { dart } from "@codemirror/legacy-modes/mode/clike";
import { dockerFile } from "@codemirror/legacy-modes/mode/dockerfile";
import { shell } from "@codemirror/legacy-modes/mode/shell";
import { swift } from "@codemirror/legacy-modes/mode/swift";
import { parser as jsParser } from "@lezer/javascript";
import { parser as jsonParser } from "@lezer/json";
import { parser as cssParser } from "@lezer/css";
import { parser as cppParser } from "@lezer/cpp";
import { parser as goParser } from "@lezer/go";
import { parser as htmlParser } from "@lezer/html";
import { parser as javaParser } from "@lezer/java";
import { parser as pythonParser } from "@lezer/python";
import { parser as markdownParser } from "@lezer/markdown";
import { parser as phpParser } from "@lezer/php";
import { parser as rustParser } from "@lezer/rust";
import { parser as xmlParser } from "@lezer/xml";
import { parser as yamlParser } from "@lezer/yaml";
import { parser as elixirParser } from "lezer-elixir";
import type { Parser } from "@lezer/common";
import { csharpLanguage } from "./csharp/language.js";
import { astroParser } from "./astro/parser.js";
import { vueParser } from "./vue/parser.js";
import { nixLanguage } from "./nix/language.js";
import { parser as svelteBaseParser } from "./svelte/parser.js";
import { configureNesting, defaultNesting } from "./svelte/nesting.js";
import { createLanguageRegistry, once } from "./language-registry.js";

/**
 * Every grammar is built on first use. The imports above stay static, but nothing at module scope
 * touches them: a bundler that inlines requires (Metro with `inlineRequires`) then evaluates a
 * grammar package only when a file of that language is first highlighted. Node evaluates all of
 * them at import, as before.
 */
type LazyLanguage = () => Language;

function lezer(parser: () => Parser): LazyLanguage {
  return once(() => new Language(defineLanguageFacet(), parser()));
}

function legacy(mode: () => StreamParser<unknown>): LazyLanguage {
  return once(() => StreamLanguage.define(mode()));
}

const javascript = lezer(() => jsParser);
const jsx = lezer(() => jsParser.configure({ dialect: "jsx" }));
const typescript = lezer(() => jsParser.configure({ dialect: "ts" }));
const tsx = lezer(() => jsParser.configure({ dialect: "ts jsx" }));
const cpp = lezer(() => cppParser);
const json = lezer(() => jsonParser);
const css = lezer(() => cssParser);
const html = lezer(() => htmlParser);
const svelte = lezer(() => svelteBaseParser.configure({ wrap: configureNesting(defaultNesting) }));
const astro = lezer(() => astroParser);
const vue = lezer(() => vueParser);
const xml = lezer(() => xmlParser);
const java = lezer(() => javaParser);
const python = lezer(() => pythonParser);
const go = lezer(() => goParser);
const php = lezer(() => phpParser);
const yaml = lezer(() => yamlParser);
const rust = lezer(() => rustParser);
const elixir = lezer(() => elixirParser);
const markdown = lezer(() => markdownParser);
const csharp = once(() => csharpLanguage);
const nix = once(() => nixLanguage);

const shellLanguage = legacy(() => shell);
const dockerfileLanguage = legacy(() => dockerFile);
const swiftLanguage = legacy(() => swift);
const dartLanguage = legacy(() => dart);

const byExtension: Record<string, LazyLanguage> = {
  // JavaScript/TypeScript
  js: javascript,
  jsx: jsx,
  ts: typescript,
  tsx: tsx,
  mjs: javascript,
  cjs: javascript,
  // C / C++ / Objective-C
  c: cpp,
  h: cpp,
  cc: cpp,
  cpp: cpp,
  cxx: cpp,
  hpp: cpp,
  hxx: cpp,
  m: cpp,
  mm: cpp,
  // JSON
  json: json,
  // CSS
  css: css,
  scss: css,
  // HTML
  html: html,
  htm: html,
  // Svelte
  svelte: svelte,
  // Astro
  astro: astro,
  // Vue
  vue: vue,
  // XML
  xml: xml,
  // Java
  java: java,
  // Python
  py: python,
  // Go
  go: go,
  // PHP
  php: php,
  // YAML
  yaml: yaml,
  yml: yaml,
  // Rust
  rs: rust,
  // Shell
  sh: shellLanguage,
  bash: shellLanguage,
  zsh: shellLanguage,
  // Docker
  dockerfile: dockerfileLanguage,
  // Swift
  swift: swiftLanguage,
  // Dart
  dart: dartLanguage,
  // C#
  cs: csharp,
  // Nix
  nix: nix,
  // Elixir
  ex: elixir,
  exs: elixir,
  // Markdown
  md: markdown,
  mdx: markdown,
};

const registry = createLanguageRegistry({
  byExtension,
  byFilename: {},
  byFilenameIgnoringCase: { dockerfile: dockerfileLanguage },
});

export function getLanguageForFile(filename: string): Language | null {
  return registry.find(filename);
}

export function getParserForFile(filename: string): Parser | null {
  return getLanguageForFile(filename)?.parser ?? null;
}

export function isLanguageSupported(filename: string): boolean {
  return registry.supports(filename);
}

export function getSupportedExtensions(): string[] {
  return registry.extensions();
}
