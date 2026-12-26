export const studioThemes = [
  { id: "system", label: "System", scheme: "system" },
  { id: "light", label: "Light", scheme: "light" },
  { id: "dark", label: "Dark", scheme: "dark" },
  { id: "midnight", label: "Midnight", scheme: "dark" },
  { id: "github-light", label: "GitHub Light", scheme: "light" },
  { id: "github-dark", label: "GitHub Dark", scheme: "dark" },
  { id: "one-dark", label: "One Dark", scheme: "dark" },
  { id: "dracula", label: "Dracula", scheme: "dark" },
  { id: "nord", label: "Nord", scheme: "dark" },
  { id: "tokyo-night", label: "Tokyo Night", scheme: "dark" },
  { id: "catppuccin-latte", label: "Catppuccin Latte", scheme: "light" },
  { id: "catppuccin-mocha", label: "Catppuccin Mocha", scheme: "dark" },
  { id: "gruvbox-dark", label: "Gruvbox Dark", scheme: "dark" },
  { id: "solarized-light", label: "Solarized Light", scheme: "light" },
  { id: "solarized-dark", label: "Solarized Dark", scheme: "dark" },
  { id: "monokai", label: "Monokai", scheme: "dark" },
];

export const preferenceDefaults = Object.freeze({
  theme: "dark",
  fontSize: 13,
  indentStyle: "spaces",
  indentWidth: 4,
  lineNumbers: true,
  autocomplete: true,
  signatureHelp: true,
  liveDiagnostics: true,
  formatOnSave: false,
  wordWrap: false,
  activeLine: true,
  closeBrackets: true,
  codeFolding: true,
  highlightMatches: true,
  compilerVersion: "0.12.0",
});

export function normalizePreferences(saved) {
  const defaults = preferenceDefaults;
  const value = saved ?? {};
  return {
    theme: studioThemes.some((theme) => theme.id === value.theme) ? value.theme : defaults.theme,
    fontSize: Number.isInteger(value.fontSize) && value.fontSize >= 10 && value.fontSize <= 24
      ? value.fontSize : defaults.fontSize,
    indentStyle: value.indentStyle === "tabs" ? "tabs" : defaults.indentStyle,
    indentWidth: [2, 4, 8].includes(value.indentWidth) ? value.indentWidth : defaults.indentWidth,
    lineNumbers: typeof value.lineNumbers === "boolean" ? value.lineNumbers : defaults.lineNumbers,
    autocomplete: typeof value.autocomplete === "boolean" ? value.autocomplete : defaults.autocomplete,
    signatureHelp: typeof value.signatureHelp === "boolean" ? value.signatureHelp : defaults.signatureHelp,
    liveDiagnostics: typeof value.liveDiagnostics === "boolean" ? value.liveDiagnostics : defaults.liveDiagnostics,
    ...Object.fromEntries(
      ["wordWrap", "activeLine", "closeBrackets", "codeFolding", "highlightMatches", "formatOnSave"].map((key) =>
        [key, typeof value[key] === "boolean" ? value[key] : defaults[key]])),
    compilerVersion: /^\d+\.\d+\.\d+$/.test(value.compilerVersion)
      ? value.compilerVersion : defaults.compilerVersion,
  };
}
