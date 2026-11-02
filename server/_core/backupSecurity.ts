export function safeZipSegment(value: string): string {
  if (value === "") return "%EMPTY";
  if (value === "." || value === "..") return value.replace(/\./g, "%2E");
  return encodeURIComponent(value).replace(/[!'()*]/g, char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
}
