export function pageAddress(value: string) {
  try {
    const url = new URL(value);
    if (/^https?:$/.test(url.protocol)) return url.origin + url.pathname;
  } catch {
    /* Never share an invalid raw address. */
  }
  return "";
}
