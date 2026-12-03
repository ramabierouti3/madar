/*
 * save.js: every export goes through Save.file(), which opens a "Save as" window so you choose the folder
 * and the file name (Chrome and Edge on a computer). The window opens first, straight from the click,
 * and the file is made afterwards, so slow files (3dm, PDF, high-resolution PNG) still get the window.
 *
 * Browsers without that window (Safari, Firefox, phones) download the file as before; there the
 * browser's own setting decides whether it asks where to save.
 */
const Save = (() => {
  const TYPES = {
    dxf: ["DXF drawing", "application/dxf"], "3dm": ["Rhino model", "application/octet-stream"], csv: ["CSV table", "text/csv"],
    png: ["PNG image", "image/png"], svg: ["SVG vector drawing", "image/svg+xml"], pdf: ["PDF document", "application/pdf"],
  };
  const canPick = typeof window !== "undefined" && typeof window.showSaveFilePicker === "function";

  const toBlob = (data, mime) => (data instanceof Blob ? data : new Blob([data], { type: mime }));
  function plainDownload(name, blob) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = name;
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  /**
   * Save a file. `make` returns the content (Blob, string or bytes), or a promise of it.
   * Resolves to "saved", "downloaded" or "cancelled".
   */
  async function file(name, make) {
    const ext = name.split(".").pop().toLowerCase();
    const [description, mime] = TYPES[ext] || ["File", "application/octet-stream"];
    if (canPick) {
      let handle;
      try {
        handle = await window.showSaveFilePicker({ suggestedName: name, types: [{ description, accept: { [mime]: [`.${ext}`] } }] });
      } catch (err) {
        if (err && err.name === "AbortError") return "cancelled";
        handle = null; // the window isn't allowed here (e.g. opened from a file:// page): fall back
      }
      if (handle) {
        const data = await make();
        const w = await handle.createWritable();
        await w.write(toBlob(data, mime));
        await w.close();
        return "saved";
      }
    }
    plainDownload(name, toBlob(await make(), mime));
    return "downloaded";
  }

  return { file, canPick };
})();
