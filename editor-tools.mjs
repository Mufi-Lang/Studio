// Project navigation: quick open, commands, search, symbols and rename.
export function initEditorTools({ editor, files, names, active, open, rename }) {
  const reveal = (from, to = from) => {
    editor.focus();
    editor.setSelectionRange(from, to);
  };

  // One picker serves quick open, commands, search, symbols and rename.
  const picker = document.createElement("dialog");
  picker.id = "picker";
  picker.innerHTML = `<form><input aria-label="Picker"><p role="status"></p><ul></ul></form>`;
  document.body.append(picker);
  const [form, input, status, list] = picker.querySelectorAll("form, input, p, ul");
  const show = (placeholder, search, submit, initial = "") => {
    if (document.querySelector("dialog[open]")) return;
    input.placeholder = placeholder;
    input.value = initial;
    const update = () => {
      status.textContent = "";
      list.replaceChildren(...search(input.value).slice(0, 50).map(([label, run]) => {
        const item = document.createElement("li");
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = label;
        button.onclick = () => { picker.close(); run(); };
        item.append(button);
        return item;
      }));
    };
    input.oninput = update;
    form.onsubmit = (event) => {
      event.preventDefault();
      if (!submit) return list.querySelector("button")?.click();
      try {
        submit(input.value);
        picker.close();
      } catch (error) {
        status.textContent = error.message;
      }
    };
    update();
    picker.showModal();
    input.select();
  };
  const has = (text, q) => text.toLowerCase().includes(q.toLowerCase());

  const quickOpen = () => show("Open file", (q) =>
    names().filter((n) => has(n, q)).map((n) => [n, () => open(n)]));
  const commands = () => show("Run a command", (q) => [
    ["Run", "#run"], ["Stop", "#stop"], ["Build docs", "#build-docs"],
    ["Format project", "#format-project"], ["New file", "#new-file"],
    ["New project", "#new-project"], ["Toggle output", "#toggle-dock"],
    ["Settings", "#settings"],
  ].filter(([n]) => has(n, q))
    .map(([n, id]) => [n, () => document.querySelector(id).click()])
    .concat([["Rename or move file", renameFile], ["Search in project", searchAll],
      ["Go to symbol", symbols]].filter(([n]) => has(n, q))));
  const searchAll = () => show("Search in project", (q) => !q ? [] :
    names().flatMap((name) => {
      let offset = 0;
      return files().get(name).split("\n").flatMap((line, i) => {
        const start = offset;
        offset += line.length + 1;
        const column = line.toLowerCase().indexOf(q.toLowerCase());
        return column < 0 ? [] : [[`${name}:${i + 1}  ${line.trim()}`, () => {
          open(name);
          reveal(start + column, start + column + q.length);
        }]];
      });
    }));
  const symbols = () => show("Go to symbol", (q) =>
    [...editor.value.matchAll(/^[ \t]*(?:pub\s+)?(?:fun|class)\s+(\w+)/gm)]
      .filter((m) => has(m[1], q))
      .map((m) => [m[1], () => reveal(m.index + m[0].length - m[1].length, m.index + m[0].length)]));
  const renameFile = () => {
    const from = active();
    if (from) setTimeout(() => show("New path, then Enter", () => [], (to) => rename(from, to), from));
  };

  document.addEventListener("keydown", (event) => {
    const mod = event.ctrlKey || event.metaKey;
    const key = event.key.toLowerCase();
    const action = event.key === "F2" ? renameFile
      : !mod || event.altKey ? null
      : event.shiftKey ? { p: commands, h: searchAll, o: symbols }[key]
      : { p: quickOpen }[key];
    if (!action || document.querySelector("dialog[open]")) return;
    event.preventDefault();
    action();
  });
  return { show };
}
