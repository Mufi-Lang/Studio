import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

import { parseDiagnostics } from "../diagnostics.mjs";
import { startRepl } from "../runtime.mjs";

test("WASI REPL retains its session and reports source locations after failures", async () => {
  const bytes = await readFile(new URL("../compilers/0.13.0/repl.wasm", import.meta.url));
  const evaluate = await startRepl(await WebAssembly.compile(bytes));
  let files = { "broken.mufi": "var broken = ;" };

  function run(source, status, error, stdin = "") {
    const result = evaluate({ source, files, stdin });
    const report = parseDiagnostics(result.stderr);
    assert.equal(result.code, status, result.stderr || result.error);
    assert.equal(report?.error, error, result.stderr);
    assert.equal(result.stdout, "");
    files = result.files;
    return report.diagnostics;
  }

  run('var values = [7];\nfun invalidIndex() {\n print(values[1]);\n}', 0, null);
  const [syntax] = run("var answer = 42", 1, "SyntaxError");
  assert.equal(syntax.suggestions[0].fix, ";");
  assert.deepEqual(syntax.suggestions[0].edit, { start: 15, end: 15 });
  assert.equal(syntax.primarySpan.startByte, 15);
  assert.equal(syntax.primarySpan.path, "<repl:2>");

  const [runtime] = run('print("before");\ninvalidIndex();', 2, "IndexOutOfBounds");
  assert.equal(runtime.code, "INDEX_OUT_OF_BOUNDS");
  assert.match(runtime.suggestions[0].message, /0 to 0/);
  assert.equal(runtime.primarySpan.path, "<repl:1>");
  assert.equal(runtime.primarySpan.line, 3);
  assert.equal(runtime.stack.at(-1).path, "<repl:3>");

  const [unknownName] = run("print(valus);", 2, "UndefinedVariable");
  assert.equal(unknownName.suggestions[0].fix, "values");

  const [imported] = run('import "broken.mufi";', 2, "SyntaxError");
  assert.equal(imported.primarySpan.path, "broken.mufi");
  assert.equal(imported.primarySpan.startByte, 13);
  assert.equal(imported.primarySpan.endByte, 14);
  assert.equal(imported.importSites[0].path, "<repl:5>");

  assert.deepEqual(run("print(values[0]);", 0, null), []);
  assert.equal(files["log.txt"], "before\n7\n");
  const [namedImport] = run("from math import sqqrt;", 2, "ModuleMemberNotFound");
  assert.equal(namedImport.suggestions[0].fix, "sqrt");
  run("from math import sqrt; print(sqrt(4));", 0, null);
  assert.equal(files["log.txt"], "before\n7\n2\n");

  const closure = "fun outer(counter) { fun inner() { return countr; } return inner; } var callback = outer(42);";
  run(closure, 0, null);
  const [captured] = run("callback();", 2, "UndefinedVariable");
  assert.equal(captured.primarySpan.path, "<repl:9>");
  assert.equal(captured.suggestions[0].fix, "counter");
  const { start, end } = captured.suggestions[0].edit;
  assert.equal(closure.slice(start, end), "countr");

  const [conversion] = run('print(int("bad"));', 2, "InvalidConversion");
  assert.equal(conversion.code, "INVALID_CONVERSION");
  run("print(input());", 0, null, "recovered\n");
  assert.match(files["log.txt"], /recovered\n$/);
});

test("typed JSON errors leave the WASI REPL usable and null round-trips", async () => {
  const bytes = await readFile(new URL("../compilers/0.13.0/repl.wasm", import.meta.url));
  const evaluate = await startRepl(await WebAssembly.compile(bytes));
  const malformed = evaluate({ source: 'from serde import serde_from_json, serde_to_json; serde_from_json("null trailing");', files: {}, stdin: "" });
  assert.equal(malformed.code, 2);
  assert.equal(parseDiagnostics(malformed.stderr).error, "InvalidJson");

  const valid = evaluate({
    source: 'var value = serde_from_json("null"); print(value == nil); print(value == 0); print(serde_to_json(value));',
    files: malformed.files,
    stdin: "",
  });
  assert.equal(valid.code, 0);
  assert.equal(parseDiagnostics(valid.stderr).error, null);
  assert.equal(valid.files["log.txt"], "true\nfalse\nnull\n");
});

test("a rejected tensor write preserves the value and keeps the REPL usable", async () => {
  const bytes = await readFile(new URL("../compilers/0.13.0/repl.wasm", import.meta.url));
  const evaluate = await startRepl(await WebAssembly.compile(bytes));
  const created = evaluate({ source: "from tensor import tensor_eye, tensor_set_2d, tensor_get_2d; var savedTensor = tensor_eye(2);", files: {}, stdin: "" });
  assert.equal(created.code, 0);

  const invalid = evaluate({
    source: "tensor_set_2d(savedTensor, 0, 2, 5.0);",
    files: created.files,
    stdin: "",
  });
  assert.equal(invalid.code, 2);
  assert.equal(parseDiagnostics(invalid.stderr).error, "IndexOutOfBounds");

  const recovered = evaluate({
    source: "print(tensor_get_2d(savedTensor, 0, 0));",
    files: invalid.files,
    stdin: "",
  });
  assert.equal(recovered.code, 0);
  assert.equal(recovered.files["log.txt"], "1\n");
});

test("scanner failures and runtime unwinding leave captured values usable", async () => {
  const bytes = await readFile(new URL("../compilers/0.13.0/repl.wasm", import.meta.url));
  const evaluate = await startRepl(await WebAssembly.compile(bytes));
  const invalid = evaluate({ source: 'var text = "open', files: {}, stdin: "" });
  assert.equal(invalid.code, 1);
  const syntax = parseDiagnostics(invalid.stderr);
  assert.equal(syntax.diagnostics[0].code, "UNTERMINATED_STRING");
  assert.equal(syntax.diagnostics[0].suggestions[0].fix, '"');

  const failed = evaluate({
    source: "var saved = nil; fun setup() { var captured = 7; fun read() { return captured; } saved = read; missingvalue; } setup();",
    files: invalid.files,
    stdin: "",
  });
  assert.equal(failed.code, 2);
  assert.equal(parseDiagnostics(failed.stderr).error, "UndefinedVariable");

  const recovered = evaluate({
    source: "fun overwrite() { var replacement = 99; return replacement; } overwrite(); print(saved());",
    files: failed.files,
    stdin: "",
  });
  assert.equal(recovered.code, 0);
  assert.equal(recovered.files["log.txt"], "7\n");
});
