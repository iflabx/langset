export function saveFile(filename: string, body: Blob) {
  const url = URL.createObjectURL(body),
    a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 3000);
}
export function csvBlob(rows: string[][]) {
  const cell = (s: string) =>
    '"' + (/^[\s]*[=+@-]|^[\t\r\n]/.test(s) ? "'" : "") + s.replaceAll('"', '""') + '"';
  return new Blob(["\uFEFF" + rows.map((r) => r.map(cell).join(",")).join("\r\n")], {
    type: "text/csv;charset=utf-8",
  });
}
