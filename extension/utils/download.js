export async function downloadBlob(blob, fileName) {
  const url = URL.createObjectURL(blob);

  try {
    if (globalThis.chrome?.downloads?.download) {
      await chrome.downloads.download({
        url,
        filename: fileName,
        saveAs: false
      });
    } else {
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = fileName;
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
    }
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }
}
