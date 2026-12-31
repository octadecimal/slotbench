/** One file of the package, which is a ustar archive. */
export function entry(archive: Buffer, name: string): string {
  const field = (from: number, length: number) =>
    archive
      .subarray(from, from + length)
      .toString("utf8")
      .split("\0", 1)[0] ?? "";
  for (let header = 0; header + 512 <= archive.length;) {
    const size = Number.parseInt(field(header + 124, 12), 8);
    const body = header + 512;
    if (field(header, 100) === name) {
      return archive.subarray(body, body + size).toString("utf8");
    }
    header = body + Math.ceil(size / 512) * 512;
  }
  throw new Error(`the package has no ${name}`);
}
