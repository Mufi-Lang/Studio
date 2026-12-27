// Right-click menu and drag-to-move for the file tree. Folders end in "/".
export function initFileTree({ tree, newFile, rename, remove, move, openSide, report }) {
  const menu = document.createElement("div");
  menu.id = "tree-menu";
  menu.setAttribute("role", "menu");
  menu.hidden = true;
  document.body.append(menu);
  const pathOf = (element) => element?.dataset.path;
  const folderOf = (path = "") => path.slice(0, path.lastIndexOf("/") + 1);

  tree.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    const path = pathOf(event.target.closest("[data-path]"));
    const actions = [["New file here", () => newFile(folderOf(path))]];
    if (path && !path.endsWith("/")) actions.unshift(["Open to the side", () => openSide(path)]);
    if (path) actions.push(["Rename or move", () => rename(path)], ["Delete", () => remove(path)]);
    menu.replaceChildren(...actions.map(([label, run]) => {
      const button = document.createElement("button");
      button.type = "button";
      button.setAttribute("role", "menuitem");
      button.textContent = label;
      button.onclick = () => { menu.hidden = true; run(); };
      return button;
    }));
    menu.hidden = false;
    menu.style.left = `${Math.min(event.clientX, innerWidth - menu.offsetWidth - 8)}px`;
    menu.style.top = `${Math.min(event.clientY, innerHeight - menu.offsetHeight - 8)}px`;
  });
  document.addEventListener("pointerdown", (event) => {
    if (!menu.contains(event.target)) menu.hidden = true;
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") menu.hidden = true;
  });

  let dragged;
  tree.addEventListener("dragstart", (event) => {
    dragged = pathOf(event.target.closest("[data-path]"));
    event.dataTransfer.setData("text/plain", dragged ?? "");
  });
  tree.addEventListener("dragend", () => { dragged = undefined; });
  tree.addEventListener("dragover", (event) => { if (dragged) event.preventDefault(); });
  tree.addEventListener("drop", (event) => {
    if (!dragged) return;
    event.preventDefault();
    // Dropping on a folder or anything inside it moves there; elsewhere means the root.
    const summary = event.target.closest("details")?.querySelector(":scope > summary");
    const target = summary?.dataset.path ?? "";
    const folder = dragged.endsWith("/");
    const name = dragged.replace(/\/$/, "").split("/").at(-1);
    try {
      move(dragged, target + name + (folder ? "/" : ""));
    } catch (error) {
      report(error.message);
    }
  });
}
