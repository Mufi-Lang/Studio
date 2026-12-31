import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { liveDiagnosticReport, parseDiagnostics } from "../diagnostics.mjs";
import { quickFixes } from "../language.mjs";
import { runMufi } from "../runtime.mjs";
import { readStdlib, runLanguageServer } from "../lsp-session.mjs";

const module = await WebAssembly.compile(
  await readFile(new URL("../compilers/0.13.0/mufiz.wasm", import.meta.url)),
);

test("WASM language server checks unsaved files and follows imports", async () => {
  const active = "src/main.mufi";
  const files = {
    [active]: 'import "helper #1.mufi" as helper;\nprint "😀"; print helper.twice(3);\nvar incomplete =;\nwhile (true) {}',
    "src/helper #1.mufi": "\n\npub fun twice(value) { return value * 2; }",
  };

  const result = await runLanguageServer(module, {
    files, active, position: { line: 1, character: 26 },
  });
  assert.equal(result.diagnostics[0].range.start.line, 2);
  assert.equal(result.diagnostics[0].code, undefined);
  assert.equal(result.diagnostics[0].data.code, "EXPECTED_EXPRESSION");
  assert.equal(result.definition?.path, "src/helper #1.mufi");
  assert.deepEqual(result.definition.range.start, { line: 2, character: 8 });

  const clean = await runLanguageServer(module, {
    files: { [active]: 'print "😀"; while (true) {}' }, active,
  });
  assert.deepEqual(clean.diagnostics, []);
});


test("live and run errors carry the same source span and compiler suggestions", async () => {
  const active = "src/main.mufi";
  const source = 'print "😀";\nvar value =';
  const files = { [active]: source };
  const live = liveDiagnosticReport(await runLanguageServer(module, { files, active }), active, source);
  const result = await runMufi(module, {
    args: [active, "--diagnostics=json"], files,
  });
  const compiler = parseDiagnostics(result.stderr);
  assert.ok(live.diagnostics.length > 0);
  assert.ok(live.diagnostics[0].suggestions.length > 0);
  assert.deepEqual(live.diagnostics, compiler.diagnostics.map((item) => ({
    code: item.code,
    message: item.message,
    severity: item.severity,
    phase: item.phase,
    primarySpan: item.primarySpan,
    suggestions: item.suggestions.map((suggestion) =>
      Object.fromEntries(Object.entries(suggestion).filter(([, value]) => value !== null))),
  })));
});


test("Studio reads function signatures from the bundled compiler", async () => {
  const entries = await readStdlib(module);
  const input = entries.find(({ name }) => name === "input");
  assert.match(input.signature, /^input\(.*\) -> /);
  assert.ok(input.description);
});

test("the bundled compiler formats nested Mufi files and skips other files", async () => {
  const result = await runMufi(module, {
    args: ["fmt", "src"],
    files: {
      "src/main.mufi": "var x=1;",
      "src/nested/helper.mufi": "var y=2;",
      "src/notes.txt": "var note=3;",
      "outside.mufi": "var z=4;",
    },
  });
  assert.equal(result.code, 0, result.error || result.stderr);
  assert.equal(result.files["src/main.mufi"], "var x = 1;\n");
  assert.equal(result.files["src/nested/helper.mufi"], "var y = 2;\n");
  assert.equal(result.files["src/notes.txt"], "var note=3;");
  assert.equal(result.files["outside.mufi"], "var z=4;");
  const project = await runMufi(module, { args: ["fmt", "."], files: result.files });
  assert.equal(project.code, 0, project.error || project.stderr);
  assert.equal(project.files["outside.mufi"], "var z = 4;\n");
  assert.equal(project.files["src/notes.txt"], "var note=3;");
});

test("Studio requests completions and parameter hints from unsaved project files", async () => {
  const active = "src/main.mufi";
  const files = {
    [active]: 'import "helpers.mufi" as helper;\nprint helper.combine(1, 2);',
    "src/helpers.mufi": "pub fun combine(left, right) { return left + right; }\nfun hidden() {}",
  };
  const completion = await runLanguageServer(module, {
    files, active, feature: "completion", position: { line: 1, character: 13 },
  });
  assert.deepEqual(completion.completion.map(({ label }) => label), ["combine"]);
  const signature = await runLanguageServer(module, {
    files, active, feature: "signatureHelp", position: { line: 1, character: 24 },
  });
  assert.equal(signature.signatureHelp.signatures[0].label, "combine(left, right)");
  assert.equal(signature.signatureHelp.activeParameter, 1);
});

test("live diagnostics preserve lint warning severity and source spans", async () => {
  const active = "src/main.mufi";
  const source = 'import math as unused;\nfun demo() { var ignored = 1; return; print 2; }';
  const outcome = await runLanguageServer(module, { active, files: { [active]: source } });
  assert.equal(outcome.diagnostics.length, 3);
  assert.ok(outcome.diagnostics.every(({ severity }) => severity === 2));

  const report = liveDiagnosticReport(outcome, active, source);
  assert.ok(report.diagnostics.every(({ severity }) => severity === "warning"));
  const byCode = Object.fromEntries(report.diagnostics.map((entry) => [entry.code, entry.primarySpan]));
  assert.equal(source.slice(byCode.UNUSED_IMPORT.startByte, byCode.UNUSED_IMPORT.endByte), "unused");
  assert.equal(source.slice(byCode.UNUSED_VARIABLE.startByte, byCode.UNUSED_VARIABLE.endByte), "ignored");
  assert.equal(source.slice(byCode.UNREACHABLE_CODE.startByte, byCode.UNREACHABLE_CODE.endByte), "print");
});

test("Studio applies lint edits from WASM diagnostics and withholds unsafe edits", async () => {
  const active = "src/main.mufi";
  const check = async (source) => liveDiagnosticReport(
    await runLanguageServer(module, { active, files: { [active]: source } }), active, source,
  ).diagnostics;
  const lines = [
    'from math import sin, cos;',
    'print cos(1);',
    'fun demo() { print "😀"; var unused = 1; }',
  ];
  let source = lines.join("\n");
  for (const [code, expected] of [["UNUSED_VARIABLE", "_unused"], ["UNUSED_IMPORT", ""]]) {
    const diagnostic = (await check(source)).find((entry) => entry.code === code);
    const fixes = quickFixes(source, diagnostic);
    assert.equal(fixes.length, 1);
    const [{ from, to, text }] = fixes;
    assert.equal(text, expected);
    source = source.slice(0, from) + text + source.slice(to);
  }
  assert.ok(source.includes("from math import cos;"));
  assert.ok(source.includes('print "😀"; var _unused'));
  assert.deepEqual(await check(source), []);

  source = [
    'import "setup.mufi" as setup;',
    'from math import tan;',
    'from math import sin, /# keep #/ cos;',
    'print cos(1);',
    'fun demo() { var collision = 1; var _collision = 2; var written = 1; written = 2; }',
  ].join("\n");
  const warnings = await check(source);
  assert.equal(warnings.length, 5);
  for (const warning of warnings) assert.deepEqual(quickFixes(source, warning), []);
});
